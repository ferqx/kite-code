import { lookup } from 'node:dns/promises';
import { Agent, request } from 'node:https';
import { isIP } from 'node:net';
import { openProxyTunnel } from '@kite-ai/agent/web-fetch';
import { allowedMcpDestinationAddress } from './mcp-public-address';
import { type NetworkPolicy, proxyForNetworkPolicy } from './network-policy';

type Address = { address: string; family: number };
type Options = {
  networkPolicy?: () => Promise<NetworkPolicy>;
  resolveAddresses?: (hostname: string) => Promise<readonly Address[]>;
};
const maxRequest = 750 * 1024;
const maxResponse = 64 * 1024;
const error = (code: string) => Error(code);

async function bounded<T>(operation: () => Promise<T>, signal: AbortSignal) {
  signal.throwIfAborted();
  let cancel: () => void;
  const stop = new Promise<never>((_resolve, reject) => {
    cancel = () => reject(error('wordpress_network_aborted'));
    signal.addEventListener('abort', cancel, { once: true });
  });
  try {
    return await Promise.race([operation(), stop]);
  } finally {
    signal.removeEventListener('abort', cancel!);
  }
}

/** Approved connector egress only. The connector selects the site and the closed REST paths;
 * this port never resolves a second destination or dispatches user/model-provided headers. */
export function createWordPressPublicFetch(options: Options = {}) {
  return async (site: string, url: URL, init: RequestInit): Promise<Response> => {
    const base = new URL(site);
    const target = new URL(url.href);
    const route = target.pathname.slice(base.pathname.length);
    const hostname = target.hostname.replace(/^\[|\]$/g, '');
    const method = init.method;
    const body = init.body;
    if (
      base.href !== site ||
      base.username ||
      base.password ||
      base.search ||
      base.hash ||
      !base.pathname.endsWith('/') ||
      !target.pathname.startsWith(base.pathname) ||
      target.origin !== base.origin ||
      target.protocol !== 'https:' ||
      target.username ||
      target.password ||
      target.hash ||
      target.href.length > 4096 ||
      (target.port && target.port !== '443') ||
      !/^wp-json\/wp\/v2\/(?:users\/me(?:\/application-passwords\/introspect)?|posts)$/u.test(
        route,
      ) ||
      (method !== 'GET' && method !== 'POST') ||
      (method === 'POST'
        ? !target.pathname.endsWith('/posts') ||
          typeof body !== 'string' ||
          Buffer.byteLength(body) > maxRequest
        : body != null || route.endsWith('/posts')) ||
      init.redirect !== 'manual'
    )
      throw error('wordpress_network_destination_denied');

    const sourceHeaders = new Headers(init.headers);
    const authorization = sourceHeaders.get('authorization');
    if (!authorization || !/^Basic [A-Za-z0-9+/=]{1,512}$/u.test(authorization))
      throw error('wordpress_network_credential_invalid');
    const deadline = AbortSignal.timeout(12000);
    const signal = init.signal ? AbortSignal.any([init.signal, deadline]) : deadline;
    const addresses = isIP(hostname)
      ? [{ address: hostname, family: isIP(hostname) }]
      : await bounded(
          () =>
            options.resolveAddresses?.(hostname) ?? lookup(hostname, { all: true, verbatim: true }),
          signal,
        );
    if (
      addresses.length < 1 ||
      addresses.length > 64 ||
      addresses.some(
        ({ address, family }) =>
          isIP(address) !== family || !allowedMcpDestinationAddress(address, false),
      )
    )
      throw error('wordpress_network_destination_denied');

    const destination = addresses[0]!;
    const policy = options.networkPolicy && (await bounded(options.networkPolicy, signal));
    const proxy = proxyForNetworkPolicy(policy, target);
    const socket = proxy
      ? await openProxyTunnel(proxy, target, destination.address, signal)
      : undefined;
    const agent = new Agent({ keepAlive: false, maxSockets: 1, proxyEnv: {} });
    if (socket) agent.createConnection = () => socket;
    try {
      signal.throwIfAborted();
      return await new Promise<Response>((resolve, reject) => {
        const fail = () => reject(error('wordpress_network_failed'));
        const outgoing = request(
          target,
          {
            method,
            signal,
            agent,
            rejectUnauthorized: true,
            servername: isIP(hostname) ? undefined : hostname,
            headers: {
              accept: 'application/json',
              authorization,
              ...(method === 'POST' ? { 'content-type': 'application/json' } : {}),
            },
            lookup: (_host, flags, callback) => {
              if (flags.all)
                (callback as unknown as (err: null, addresses: Address[]) => void)(null, [
                  destination,
                ]);
              else callback(null, destination.address, destination.family);
            },
          },
          (incoming) => {
            const value = incoming.statusCode;
            const status = value && value >= 200 && value <= 599 ? value : 502;
            if (status >= 300 && status < 400) {
              incoming.destroy();
              resolve(new Response(null, { status }));
              return;
            }
            let bytes = 0;
            const chunks: Buffer[] = [];
            incoming.on('data', (chunk: Buffer) => {
              bytes += chunk.byteLength;
              if (bytes > maxResponse) {
                incoming.destroy();
                fail();
              } else chunks.push(chunk);
            });
            incoming.once('error', fail);
            incoming.once('aborted', fail);
            incoming.once('end', () => {
              resolve(
                new Response(
                  status === 204 || status === 205
                    ? null
                    : new Uint8Array(Buffer.concat(chunks, bytes)),
                  {
                    status,
                    headers: { 'content-type': incoming.headers['content-type'] ?? '' },
                  },
                ),
              );
            });
          },
        );
        outgoing.once('error', fail);
        outgoing.end(typeof body === 'string' ? body : undefined);
      });
    } finally {
      agent.destroy();
      socket?.destroy();
    }
  };
}
