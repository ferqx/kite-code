import { createHash } from 'node:crypto';
import { BlockList, isIP } from 'node:net';
import { AgentError } from '@kite-ai/agent';
import { WebFetchError } from '@kite-ai/agent/web-fetch';
import { Agent, type Dispatcher, ProxyAgent } from 'undici';
import { systemWebProxy } from './web-fetch-proxy';

type Proxy = Awaited<ReturnType<typeof systemWebProxy>>;
type Environment = Readonly<Record<string, string | undefined>>;

/** Windows/macOS bypass entries also permit host wildcards and <local>. */
function bypassed(target: URL, entries: string | undefined): boolean {
  const host = target.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  const port = target.port || (target.protocol === 'https:' ? '443' : '80');
  return (entries ?? '').split(/[;,\s]+/).some((raw) => {
    const entry = raw.toLowerCase();
    if (!entry) return false;
    if (entry === '*' || (entry === '<local>' && !/[.:]/.test(host))) return true;
    if (entry.includes('/')) {
      const [network, bits, rest] = entry.split('/');
      const family = isIP(host);
      if (!network || !bits || rest || (family !== 4 && family !== 6) || isIP(network) !== family)
        return false;
      const addressType = family === 4 ? 'ipv4' : 'ipv6';
      const block = new BlockList();
      try {
        block.addSubnet(network, Number(bits), addressType);
        return block.check(host, addressType);
      } catch {
        return false;
      }
    }
    const match = /^(\[[^\]]+\]|[^:]+)(?::(\d+))?$/.exec(entry);
    if (!match || (match[2] && match[2] !== port)) return false;
    const name = match[1]!.replace(/^\[|\]$/g, '');
    if (name.startsWith('.')) return host === name.slice(1) || host.endsWith(name);
    const pattern = name
      .split('*')
      .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
      .join('.*');
    return new RegExp(`^${pattern}$`).test(host);
  });
}

/** A trusted model binding owns its network choice; never mutate process.env. */
export async function resolveModelTransport(
  inputs: { env?: Environment; systemProxy?: () => Promise<Proxy>; fetch?: typeof fetch } = {},
) {
  const env = inputs.env ?? { ...process.env };
  const environment = Object.fromEntries(
    [
      'http_proxy',
      'HTTP_PROXY',
      'https_proxy',
      'HTTPS_PROXY',
      'no_proxy',
      'NO_PROXY',
      'all_proxy',
      'ALL_PROXY',
    ].map((key) => [key, env[key] ?? null]),
  );
  // Preserve Bun's existing environment semantics, including authenticated proxies,
  // NO_PROXY/CIDR and explicit values. Only absent proxy environment uses the OS.
  const explicit = [
    'http_proxy',
    'HTTP_PROXY',
    'https_proxy',
    'HTTPS_PROXY',
    'all_proxy',
    'ALL_PROXY',
  ].some((key) => !!env[key]);
  let proxy: Proxy = {};
  if (!explicit)
    try {
      proxy = { ...(await (inputs.systemProxy ?? systemWebProxy)()) };
    } catch (error) {
      if (!(error instanceof WebFetchError)) throw error;
      throw new AgentError(error.code.replace(/^web_/, 'model_'));
    }
  const snapshot = {
    digest: createHash('sha256').update(JSON.stringify({ environment, proxy })).digest('hex'),
  };
  const bypass = env.no_proxy ?? env.NO_PROXY ?? proxy.noProxy;
  let session: Bun.FetchSession | undefined;
  const dispatchers = new Map<string, Dispatcher>();
  const pool = { keepAliveTimeout: 30000 };
  const proxyFromEnv = (https: boolean) =>
    (https ? (env.https_proxy ?? env.HTTPS_PROXY) : (env.http_proxy ?? env.HTTP_PROXY)) ||
    env.all_proxy ||
    env.ALL_PROXY;
  function dispatch(endpoint: string | undefined): Dispatcher {
    const key = endpoint ?? '';
    let dispatcher = dispatchers.get(key);
    if (!dispatcher) {
      dispatcher = endpoint
        ? new ProxyAgent({ ...pool, uri: endpoint, proxyTunnel: false })
        : new Agent(pool);
      dispatchers.set(key, dispatcher);
    }
    return dispatcher;
  }
  let closed = false;
  let closing: Promise<void> | undefined;
  return {
    snapshot,
    workerBinding: {
      environment: Object.fromEntries(
        Object.entries(environment).map(([key, value]) => [key, value ?? undefined]),
      ),
      proxy,
    },
    close() {
      closed = true;
      // Run disposal happens after Model settlement; aborting active requests remains
      // the original caller Signal's job. Retain the same cleanup result on retries.
      closing ??= Promise.resolve()
        .then(() =>
          Promise.all([
            session?.close(),
            ...[...dispatchers.values()].map((agent) => agent.close()),
          ]),
        )
        .then(() => {});
      return closing;
    },
    fetch: Object.assign(
      (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
        if (closed) return Promise.reject(new AgentError('model_transport_closed'));
        let transportFetch: Bun.FetchSession['fetch'] | undefined = inputs.fetch;
        const target = new URL(input instanceof Request ? input.url : String(input));
        const https = target.protocol === 'https:';
        if (!transportFetch && !process.versions.bun) {
          const endpoint = bypassed(target, bypass)
            ? undefined
            : explicit
              ? proxyFromEnv(https)
              : https
                ? proxy.https
                : proxy.http;
          return globalThis.fetch(input, {
            ...init,
            dispatcher: dispatch(endpoint),
          } as RequestInit);
        }
        if (!transportFetch) {
          session ??= new Bun.FetchSession({
            keepAlive: { idleTimeout: 30, maxIdleSockets: 8 },
          });
          transportFetch = session.fetch;
        }
        // An explicit environment keeps Bun's original proxy/NO_PROXY interpretation.
        if (explicit) return transportFetch(input, init);
        const endpoint = bypassed(target, bypass)
          ? undefined
          : target.protocol === 'https:'
            ? proxy.https
            : proxy.http;
        return transportFetch(input, { ...init, proxy: endpoint ?? false } as RequestInit);
      },
      { preconnect: (inputs.fetch ?? globalThis.fetch).preconnect },
    ),
  };
}
