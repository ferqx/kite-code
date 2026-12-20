import { createHash } from 'node:crypto';
import { AgentError } from '@kite-ai/agent/storage';
import { WebFetchError } from '@kite-ai/agent/web-fetch';
import { Agent, type Dispatcher, ProxyAgent } from 'undici';
import { bypassed, type NetworkPolicy, proxyForNetworkPolicy } from './network-routing';
import { systemWebProxy } from './web-fetch-proxy';

type Proxy = Awaited<ReturnType<typeof systemWebProxy>>;
type Environment = Readonly<Record<string, string | undefined>>;

/** A trusted model binding owns its network choice; never mutate process.env. */
export async function resolveModelTransport(
  inputs: {
    env?: Environment;
    systemProxy?: () => Promise<Proxy>;
    fetch?: typeof fetch;
    networkPolicy?: NetworkPolicy;
  } = {},
) {
  const env = inputs.networkPolicy ? {} : (inputs.env ?? { ...process.env });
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
  let proxy: Proxy = inputs.networkPolicy ? { ...inputs.networkPolicy.proxy } : {};
  if (!explicit && !inputs.networkPolicy)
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
      ...(inputs.networkPolicy ? { networkPolicy: inputs.networkPolicy } : {}),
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
          const endpoint = inputs.networkPolicy
            ? proxyForNetworkPolicy(inputs.networkPolicy, target)
            : bypassed(target, bypass)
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
        const endpoint = inputs.networkPolicy
          ? proxyForNetworkPolicy(inputs.networkPolicy, target)
          : bypassed(target, bypass)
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

const openCodeGoBaseURL = 'https://opencode.ai/inference/go/openai/v1';

/** OpenCode Go requires a stable conversation identifier on its current inference route. */
export function providerModelFetch(baseURL: string, sessionId: string, transport: typeof fetch) {
  if (baseURL.replace(/\/$/, '') !== openCodeGoBaseURL) return transport;
  const session = `ses_${createHash('sha256').update(sessionId).digest('hex')}`;
  return Object.assign(
    (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (
        url.href !== `${openCodeGoBaseURL}/chat/completions` &&
        url.href !== `${openCodeGoBaseURL}/responses`
      )
        return Promise.reject(new AgentError('invalid_provider_endpoint'));
      const headers = new Headers(
        init?.headers ?? (input instanceof Request ? input.headers : undefined),
      );
      headers.set('user-agent', 'Kite-Code');
      headers.set('x-opencode-session', session);
      return transport(input, { ...init, headers, redirect: 'manual' });
    },
    { preconnect: transport.preconnect },
  );
}
