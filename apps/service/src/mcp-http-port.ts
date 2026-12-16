import { lookup } from 'node:dns/promises';
import { type ClientRequest, Agent as HttpAgent, request as httpRequest } from 'node:http';
import { Agent as HttpsAgent, request as httpsRequest } from 'node:https';
import { isIP, type Socket } from 'node:net';
import * as tls from 'node:tls';
import {
  createMcpAdapter,
  McpAdapterError,
  type McpCredentialBroker,
  McpCredentialError,
  type McpCredentialIdentity,
  type McpCredentialRef,
  McpCredentialUnavailableBeforeRequest,
  type McpHostTransportBinding,
  type McpHostTransportPort,
  McpHttpAuthRejection,
  McpHttpPreWireError,
  type McpLifecycleTransportPort,
  type McpSessionTransportBinding,
  type McpUserTransportBinding,
  userMcpMessageAllowed,
  validMcpTransportOwner,
} from '@kite-ai/agent/mcp';
import {
  isMcpRegistryCredential,
  isMcpRegistryCredentialHeader,
  type McpRegistryCredential,
} from '@kite-ai/agent/mcp-entry';
import { openProxyTunnel } from '@kite-ai/agent/web-fetch';
import {
  type KnowledgeApp,
  knowledgeEndpoints,
  memosCredential,
  obsidianMcpEndpoint,
  tencentDocsMcpEndpoint,
  yuqueApiEndpoint,
  zoteroLocalGrant,
} from '@kite-ai/plugins/releases';
import {
  extractWWWAuthenticateParams,
  type FetchLike,
  StreamableHTTPClientTransport,
} from '@modelcontextprotocol/client';
import { McpOAuthGrantRejected } from './mcp-oauth-session';
import { allowedMcpDestinationAddress } from './mcp-public-address';
import { mcpTestCertificate } from './mcp-test-certificate';
import { type NetworkPolicy, proxyForNetworkPolicy } from './network-policy';
import { siyuanRequest } from './siyuan-mcp';
import { handleYuqueMcpRequest } from './yuque-readonly';

export class McpHttpPortError extends Error {
  readonly code: string;
  constructor(code: string) {
    super(code);
    this.code = code;
    this.name = 'McpHttpPortError';
  }
}
// A catalogue read is scoped to the paired desktop installation. It cannot be
// supplied to a Session or user-settings port, and never owns an execution.
type AppCatalogueBinding = {
  owner: 'app-catalogue';
  originalStoreId: string;
  pluginId: string;
  installation: string;
  serverId: string;
  configDigest: string;
  configuration: { type: 'http'; url: string };
};
type ProfileAppBinding = Omit<AppCatalogueBinding, 'owner'> & { owner: 'profile-app' };
type Binding = McpHostTransportBinding | AppCatalogueBinding | ProfileAppBinding;
type HttpPort<B extends Binding> = {
  open(binding: B, options: { signal: AbortSignal }): ReturnType<McpLifecycleTransportPort['open']>;
};
function validOwner(binding: Binding, owner: 'session' | 'user' | 'app-catalogue' | 'profile-app') {
  if ('owner' in binding && (binding.owner === 'app-catalogue' || binding.owner === 'profile-app'))
    return (
      owner === binding.owner &&
      !!binding.originalStoreId &&
      /^plugin-[0-9a-f]{64}$/.test(binding.pluginId) &&
      /^mcp-[0-9a-f]{64}$/.test(binding.serverId) &&
      /^[0-9a-f]{64}$/.test(binding.installation) &&
      Object.keys(binding).sort().join(',') ===
        'configDigest,configuration,installation,originalStoreId,owner,pluginId,serverId'
    );
  return (
    owner === ('owner' in binding ? binding.owner : 'session') && validMcpTransportOwner(binding)
  );
}
const catalogueMethods = new Set([
  'server/discover',
  'initialize',
  'notifications/initialized',
  'notifications/cancelled',
  'tools/list',
]);
export interface McpHttpPortOptions<B extends Binding = McpSessionTransportBinding> {
  servers: readonly {
    id: string;
    url: string;
    headers?: Readonly<Record<string, string>>;
    /** Explicit source environment names, resolved only after this original connection is admitted. */
    resolveHeaders?: (
      binding: B,
      options: { signal: AbortSignal },
    ) => Record<string, string> | Promise<Record<string, string>>;
    /** Host resolves from the admitted SQL Job and canonical Workspace/source, never HTTP payload. */
    credential?: {
      broker: McpCredentialBroker;
      /** Private owned OAuth resume may publish tokens; never detach it on a read timeout. */
      canWriteOwned?: true;
      /** Advances only after the host confirms OAuth for this exact connection owner. */
      authorizationRevision?: () => number;
      bind(
        binding: B,
        options: { signal: AbortSignal },
      ): Promise<{
        ref: McpCredentialRef;
        identity: McpCredentialIdentity;
        revocationRevision: number;
      } | null>;
    };
    /** Actual 401 only; observes the failed request and never grants a retry. */
    onUnauthorized?(
      binding: B,
      options: {
        signal: AbortSignal;
        authenticated: boolean;
        resourceMetadataUrl?: string;
        scopes?: readonly string[];
      },
    ): void;
    /** User settings and paired app catalogue readers only. No Session credential binding. */
    managementCredential?: (binding: B, options: { signal: AbortSignal }) => Promise<string | null>;
    /** Registry material is pinned to the original Job or to the verified app installation. */
    registryCredential?: {
      header: McpRegistryCredential;
      tencentDocsAuthorization?: true;
      knowledgeApp?: KnowledgeApp;
      obsidianLocal?: true;
      yuqueReadOnlyAdapter?: true;
      withHeaders<T>(request: (headers: Record<string, string>) => Promise<T>): Promise<T>;
      onUnauthorized?(): void;
    };
  }[];
  /** Actual host checks the original durable Job/Store identity; never remote self-report. */
  admit(binding: B, options: { signal: AbortSignal }): Promise<void>;
  /** Host-only synchronous check after async admission/lookup and immediately before socket IO. */
  assertFresh?(binding: B, options: { signal: AbortSignal }): void;
  /** Trusted Desktop host option; never selected by the source or its server. */
  networkPolicy?: () => Promise<NetworkPolicy>;
  resolveAddresses?: (hostname: string) => Promise<readonly { address: string; family: 4 | 6 }[]>;
  /** Explicit localhost test qualification, never read from configuration/environment. */
  allowLoopbackForTests?: boolean;
  /** Baked trusted fixture certificate; unavailable to source files and ordinary callers. */
  trustedTestCertificate?: string;
  limits?: {
    requestBytes?: number;
    responseBytes?: number;
    timeoutMs?: number;
    maxSockets?: number;
  };
}
/** Explicit host port. Factory/import does no DNS/network; owned Job open is the only admission point. */
export function createMcpHttpTransportPort(options: McpHttpPortOptions): McpLifecycleTransportPort {
  return createHostMcpHttpTransportPort(options, 'session');
}
export function createUserMcpHttpTransportPort(
  options: McpHttpPortOptions<McpUserTransportBinding>,
): McpHostTransportPort<McpUserTransportBinding> {
  return createHostMcpHttpTransportPort(options, 'user');
}
export function openAppCatalogueTransport(
  options: Omit<McpHttpPortOptions<AppCatalogueBinding>, 'servers'> & {
    publicAccessDenied?: () => void;
    server: Pick<
      McpHttpPortOptions<AppCatalogueBinding>['servers'][number],
      'id' | 'url' | 'managementCredential' | 'registryCredential' | 'onUnauthorized'
    >;
  },
  scope: Pick<AppCatalogueBinding, 'originalStoreId' | 'pluginId' | 'installation'>,
  signal: AbortSignal,
) {
  const { server, publicAccessDenied, ...rest } = options;
  if (
    publicAccessDenied
      ? server.managementCredential || server.registryCredential || server.onUnauthorized
      : !server.managementCredential && server.registryCredential?.header !== 'authorization'
  )
    throw new McpHttpPortError('mcp_http_credential_unavailable');
  const configuration = { type: 'http' as const, url: server.url };
  const configDigest = createMcpAdapter({ id: server.id, transport: configuration }).getCatalogue()
    .configDigest;
  const port = createHostMcpHttpTransportPort<AppCatalogueBinding>(
    { ...rest, servers: [publicAccessDenied ? { id: server.id, url: server.url } : server] },
    'app-catalogue',
    publicAccessDenied,
  );
  return port.open(
    { ...scope, owner: 'app-catalogue', serverId: server.id, configDigest, configuration },
    { signal },
  );
}
// Only the Service's installed-app owner creates this port. Unlike public and
// account previews it serves the SDK adapter's approved tool calls.
export function openProfileAppTransport(
  options: Omit<McpHttpPortOptions<ProfileAppBinding>, 'servers'> & {
    server: Pick<
      McpHttpPortOptions<ProfileAppBinding>['servers'][number],
      'id' | 'url' | 'managementCredential' | 'registryCredential' | 'onUnauthorized'
    >;
  },
  scope: Pick<ProfileAppBinding, 'originalStoreId' | 'pluginId' | 'installation'>,
  signal: AbortSignal,
) {
  const { server, ...rest } = options;
  if (!server.managementCredential && server.registryCredential?.header !== 'authorization')
    throw new McpHttpPortError('mcp_http_credential_unavailable');
  const configuration = { type: 'http' as const, url: server.url };
  const configDigest = createMcpAdapter({ id: server.id, transport: configuration }).getCatalogue()
    .configDigest;
  return createHostMcpHttpTransportPort<ProfileAppBinding>(
    { ...rest, servers: [server] },
    'profile-app',
  ).open(
    { ...scope, owner: 'profile-app', serverId: server.id, configDigest, configuration },
    { signal },
  );
}
function createHostMcpHttpTransportPort<B extends Binding>(
  options: McpHttpPortOptions<B>,
  owner: 'session' | 'user' | 'app-catalogue' | 'profile-app',
  publicAccessDenied?: () => void,
): HttpPort<B> {
  const assertFresh = options.assertFresh;
  const requestLimit = options.limits?.requestBytes ?? 1024 * 1024,
    responseLimit = options.limits?.responseBytes ?? 1024 * 1024,
    timeout = options.limits?.timeoutMs ?? 10000,
    maxSockets = options.limits?.maxSockets ?? 4;
  if (
    [requestLimit, responseLimit, timeout, maxSockets].some(
      (x) => !Number.isSafeInteger(x) || x < 1,
    ) ||
    requestLimit > 64 * 1024 * 1024 ||
    responseLimit > 64 * 1024 * 1024 ||
    timeout > 60000 ||
    maxSockets > 32 ||
    options.servers.length > 32
  )
    throw new McpHttpPortError('mcp_http_configuration_invalid');
  const servers = new Map(
    options.servers.map((server) => {
      let url: URL;
      try {
        url = new URL(server.url);
      } catch {
        throw new McpHttpPortError('mcp_http_configuration_invalid');
      }
      if (
        !/^[A-Za-z0-9_-]{1,128}$/.test(server.id) ||
        !['http:', 'https:'].includes(url.protocol) ||
        ((owner === 'app-catalogue' || owner === 'profile-app') &&
          url.protocol !== 'https:' &&
          !options.allowLoopbackForTests) ||
        url.username ||
        url.password ||
        url.search ||
        url.hash ||
        url.href.length > 8192 ||
        ['metadata.google.internal', 'instance-data.ec2.internal'].includes(
          url.hostname.toLowerCase(),
        )
      )
        throw new McpHttpPortError('mcp_http_configuration_invalid');
      let headers: Headers;
      try {
        headers = new Headers(server.headers);
      } catch {
        throw new McpHttpPortError('mcp_http_configuration_invalid');
      }
      if (
        [...headers].length > 64 ||
        [...headers].some(
          ([name, value]) =>
            [
              'host',
              'content-length',
              'proxy-authorization',
              'proxy-connection',
              'connection',
              'transfer-encoding',
            ].includes(name) || name.length + value.length > 8192,
        )
      )
        throw new McpHttpPortError('mcp_http_configuration_invalid');
      const configDigest = createMcpAdapter({
        id: server.id,
        transport: { type: 'http', url: server.url },
      }).getCatalogue().configDigest;
      if (server.credential && (headers.has('authorization') || headers.has('cookie')))
        throw new McpHttpPortError('mcp_http_configuration_invalid');
      if (
        server.registryCredential &&
        (owner === 'user' ||
          url.protocol !== 'https:' ||
          !isMcpRegistryCredential(server.registryCredential.header) ||
          (server.registryCredential.tencentDocsAuthorization &&
            (server.registryCredential.header !== 'authorization' ||
              server.url !== tencentDocsMcpEndpoint)) ||
          (server.registryCredential.knowledgeApp &&
            (server.registryCredential.header !== 'authorization' ||
              server.url !== knowledgeEndpoints[server.registryCredential.knowledgeApp])) ||
          (server.registryCredential.obsidianLocal &&
            (server.registryCredential.header !== 'authorization' ||
              server.url !== obsidianMcpEndpoint)) ||
          (server.registryCredential.yuqueReadOnlyAdapter &&
            (server.registryCredential.header !== 'authorization' ||
              server.url !== yuqueApiEndpoint)) ||
          server.credential ||
          server.resolveHeaders ||
          server.managementCredential ||
          server.onUnauthorized ||
          [...headers].length > 0)
      )
        throw new McpHttpPortError('mcp_http_configuration_invalid');
      return [
        server.id,
        {
          url,
          rawUrl: server.url,
          headers,
          resolveHeaders: server.resolveHeaders,
          configDigest,
          credential: server.credential
            ? {
                broker: server.credential.broker,
                bind: server.credential.bind,
                canWriteOwned: server.credential.canWriteOwned,
                authorizationRevision: server.credential.authorizationRevision,
              }
            : undefined,
          onUnauthorized: server.onUnauthorized,
          managementCredential: server.managementCredential,
          registryCredential: server.registryCredential,
        },
      ];
    }),
  );
  if (servers.size !== options.servers.length)
    throw new McpHttpPortError('mcp_http_configuration_invalid');
  const resolveAddresses =
    options.resolveAddresses ??
    (async (hostname) =>
      (await lookup(hostname, { all: true, verbatim: true })).map((x) => ({
        address: x.address,
        family: x.family as 4 | 6,
      })));
  const admit = options.admit,
    allowLoopback = options.allowLoopbackForTests === true;
  const testCertificate = mcpTestCertificate(options.trustedTestCertificate, allowLoopback);
  async function bounded<T>(work: () => Promise<T>, signal: AbortSignal): Promise<T> {
    if (signal.aborted) throw new McpHttpPortError('mcp_http_request_aborted');
    let timer: ReturnType<typeof setTimeout> | undefined;
    let abort!: () => void;
    try {
      return await Promise.race([
        work(),
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => reject(new McpHttpPortError('mcp_http_timeout')), timeout);
          abort = () => reject(new McpHttpPortError('mcp_http_request_aborted'));
          signal.addEventListener('abort', abort, { once: true });
          if (signal.aborted) abort();
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
      if (abort) signal.removeEventListener('abort', abort);
    }
  }
  return {
    async open(binding, { signal }) {
      binding = Object.freeze({
        ...binding,
        configuration: Object.freeze(structuredClone(binding.configuration)),
      }) as B;
      const server = servers.get(binding.serverId);
      if (
        !server ||
        binding.configuration.type !== 'http' ||
        binding.configuration.url !== server.rawUrl ||
        Object.keys(binding.configuration).some((k) => !['type', 'url'].includes(k)) ||
        binding.configDigest !== server.configDigest ||
        !validOwner(binding, owner) ||
        ('owner' in binding ? !!server.credential : !!server.managementCredential)
      )
        throw new McpHttpPortError('mcp_http_binding_invalid');
      if (signal.aborted) throw new McpHttpPortError('mcp_http_request_aborted');
      try {
        await bounded(() => admit(binding, { signal }), signal);
      } catch {
        throw new McpHttpPortError('mcp_http_admission_denied');
      }
      if (signal.aborted) throw new McpHttpPortError('mcp_http_request_aborted');
      assertFresh?.(binding, { signal });
      const bindCredential = async (signal: AbortSignal, opening = false) => {
        assertFresh?.(binding, { signal });
        let credential:
          | Exclude<Awaited<ReturnType<NonNullable<typeof server.credential>['bind']>>, null>
          | undefined;
        if (server.credential) {
          try {
            if (server.credential.canWriteOwned) {
              const deadline = new AbortController(),
                ownedSignal = AbortSignal.any([signal, deadline.signal]);
              let timedOut = false;
              const timer = setTimeout(() => {
                timedOut = true;
                deadline.abort();
              }, timeout);
              try {
                // A native write already in progress cannot be atomically cancelled. Its lease stays owned until it settles.
                credential =
                  (await server.credential.bind(binding, { signal: ownedSignal })) ?? undefined;
                if (timedOut) throw new McpAdapterError('mcp_oauth_publication_unknown');
              } catch (error) {
                if (
                  timedOut &&
                  !(
                    (error instanceof McpCredentialError || error instanceof McpAdapterError) &&
                    error.code.endsWith('_unknown')
                  )
                )
                  throw new McpAdapterError('mcp_oauth_publication_unknown');
                throw error;
              } finally {
                clearTimeout(timer);
              }
            } else
              credential =
                (await bounded(() => server.credential!.bind(binding, { signal }), signal)) ??
                undefined;
          } catch (error) {
            // Only the initial owned bind can prove there is no MCP transport.
            // The refresh and its cleanup have both settled at this point.
            if (
              opening &&
              owner === 'session' &&
              !signal.aborted &&
              server.credential.canWriteOwned &&
              error instanceof McpOAuthGrantRejected
            )
              throw new McpHttpPreWireError('mcp_oauth_reauth_required');
            if (
              (error instanceof McpAdapterError || error instanceof McpCredentialError) &&
              [
                'mcp_credential_store_locked',
                'mcp_credential_store_unavailable',
                'mcp_oauth_reauth_required',
                'mcp_oauth_scope_changed',
                'mcp_oauth_publication_unknown',
                'mcp_oauth_cleanup_unknown',
              ].includes(error.code)
            )
              throw new McpAdapterError(error.code);
            throw new McpHttpPortError('mcp_http_credential_unavailable');
          }
          if (credential) {
            const identity = credential.identity;
            if (
              identity.originalStoreId !== binding.originalStoreId ||
              'owner' in binding ||
              identity.sessionId !== binding.sessionId ||
              identity.connectionExecutionId !== binding.executionId ||
              identity.serverId !== binding.serverId ||
              identity.configDigest !== binding.configDigest
            )
              throw new McpHttpPortError('mcp_http_credential_binding_invalid');
            if (signal.aborted) throw new McpHttpPortError('mcp_http_request_aborted');
            credential = {
              ref: Object.freeze({ ...credential.ref }),
              identity: structuredClone(identity),
              revocationRevision: credential.revocationRevision,
            };
          }
        }
        assertFresh?.(binding, { signal });
        return credential;
      };
      let boundRevision = server.credential?.authorizationRevision?.();
      let credential = await bindCredential(signal, true);
      const app = server.registryCredential?.knowledgeApp;
      const localApp = app && app !== 'memos';
      let destination = server.url;
      if (app === 'memos') {
        const endpoint = await bounded(
          () =>
            server.registryCredential!.withHeaders(
              async (headers) => memosCredential(headers.authorization?.slice(7) ?? '')?.endpoint,
            ),
          signal,
        );
        if (!endpoint) throw new McpHttpPortError('mcp_http_configuration_invalid');
        destination = new URL(endpoint);
      } else if (localApp) {
        destination = new URL(
          {
            joplin: 'http://127.0.0.1:41184/mcp',
            zotero: 'http://127.0.0.1:23120/mcp',
            siyuan: 'http://127.0.0.1:6806/',
          }[app],
        );
      }
      const hostname = destination.hostname.replace(/^\[|\]$/g, '');
      const destinationFailure = (
        code: 'mcp_http_dns_unavailable' | 'mcp_http_destination_denied',
      ) => (owner === 'session' ? new McpHttpPreWireError(code) : new McpHttpPortError(code));
      let addresses: readonly { address: string; family: 4 | 6 }[];
      try {
        addresses = isIP(hostname)
          ? [{ address: hostname, family: isIP(hostname) as 4 | 6 }]
          : await bounded(() => resolveAddresses(hostname), signal);
      } catch {
        if (owner === 'session' && signal.aborted)
          throw new McpHttpPortError('mcp_http_request_aborted');
        throw destinationFailure('mcp_http_dns_unavailable');
      }
      if (signal.aborted) throw new McpHttpPortError('mcp_http_request_aborted');
      assertFresh?.(binding, { signal });
      // Only the verified built-in binding can reach this literal loopback endpoint.
      const obsidianLocal = server.registryCredential?.obsidianLocal === true;
      const directLocal = obsidianLocal || !!localApp;
      if (
        !addresses.length ||
        addresses.length > 64 ||
        addresses.some(
          (x) =>
            isIP(x.address) !== x.family ||
            !allowedMcpDestinationAddress(x.address, allowLoopback || directLocal),
        )
      )
        throw destinationFailure('mcp_http_destination_denied');
      const policy =
        !directLocal && options.networkPolicy
          ? await bounded(options.networkPolicy, signal).catch(() => {
              throw new McpHttpPortError('mcp_http_network_policy_unavailable');
            })
          : undefined;
      assertFresh?.(binding, { signal });
      const gateway = directLocal ? undefined : proxyForNetworkPolicy(policy, destination);
      if (gateway && destination.protocol !== 'https:')
        throw new McpHttpPortError('mcp_http_proxy_requires_https');
      const agentOptions = { keepAlive: true, maxSockets, proxyEnv: {} };
      const pinned = Object.freeze({ ...addresses[0]! }),
        agent =
          destination.protocol === 'https:'
            ? new HttpsAgent({
                ...agentOptions,
                ca:
                  testCertificate ??
                  (obsidianLocal && tls.getCACertificates
                    ? [...tls.getCACertificates('default'), ...tls.getCACertificates('system')]
                    : undefined),
              })
            : new HttpAgent(agentOptions);
      const sockets = new Set<Socket>(),
        requests = new Set<ClientRequest>();
      let closed = false;
      let connecting = 0;
      const lifetime = new AbortController();
      let ended!: (x: { supervision: 'ended' }) => void;
      const stopped = new Promise<{ supervision: 'ended' }>((resolve) => (ended = resolve));
      const endIfClosed = () => {
        if (closed && !sockets.size && !requests.size && !connecting)
          ended({ supervision: 'ended' });
      };
      const fetchPinned: FetchLike = async (input, init) => {
        if (closed) throw new McpHttpPortError('mcp_http_transport_closed');
        const target = new URL(String(input));
        if (target.href !== destination.href)
          throw new McpHttpPortError('mcp_http_endpoint_changed');
        const requestSignal = AbortSignal.any([
          signal,
          lifetime.signal,
          AbortSignal.timeout(timeout),
          ...(init?.signal ? [init.signal] : []),
        ]);
        if (requestSignal?.aborted) throw new McpHttpPortError('mcp_http_request_aborted');
        assertFresh?.(binding, { signal: requestSignal });
        const authorizationRevision = server.credential?.authorizationRevision?.();
        if (authorizationRevision !== boundRevision) {
          // Only a subsequent request can acquire the newly published binding.
          // The request that received the 401 is never replayed by the transport.
          const updated = await bindCredential(requestSignal);
          if (
            requestSignal.aborted ||
            authorizationRevision !== server.credential?.authorizationRevision?.() ||
            !updated
          )
            throw new McpHttpPortError('mcp_http_credential_unavailable');
          credential = updated;
          boundRevision = authorizationRevision;
        }
        // Do not let a concurrent login swap the credential of an already admitted request.
        const requestCredential = credential;
        const body = init?.body;
        if (owner === 'app-catalogue') {
          // Do not subscribe to an event stream or leave a long-running session.
          if (init?.method === 'GET') return new Response(null, { status: 405 });
          if (init?.method !== 'POST' || !body)
            throw new McpHttpPortError('mcp_settings_method_denied');
        }
        let bytes: Uint8Array | undefined;
        if (body !== undefined && body !== null) {
          if (typeof body === 'string') bytes = new TextEncoder().encode(body);
          else if (body instanceof Uint8Array) bytes = new Uint8Array(body as Uint8Array);
          else throw new McpHttpPortError('mcp_http_body_unsupported');
          if (bytes.byteLength > requestLimit)
            throw new McpHttpPortError('mcp_http_request_too_large');
          if ('owner' in binding && binding.owner !== 'profile-app') {
            let rpc: unknown;
            try {
              rpc = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
            } catch {
              throw new McpHttpPortError('mcp_http_body_unsupported');
            }
            const allowed =
              binding.owner === 'app-catalogue'
                ? !!rpc &&
                  typeof rpc === 'object' &&
                  'method' in rpc &&
                  typeof rpc.method === 'string' &&
                  catalogueMethods.has(rpc.method)
                : userMcpMessageAllowed(binding, rpc);
            if (!allowed) throw new McpHttpPortError('mcp_settings_method_denied');
          }
        }
        const headers = new Headers(init?.headers);
        for (const name of [
          'host',
          'authorization',
          'cookie',
          'proxy-authorization',
          'proxy-connection',
          'connection',
          'content-length',
          'transfer-encoding',
        ])
          headers.delete(name);
        for (const [name, value] of server.headers) headers.set(name, value);
        headers.set('host', destination.host);
        let authorizationFailure: string | undefined,
          managementAuthenticated = false;
        const send = async (
          requestUrl = destination,
          method = init?.method ?? 'GET',
          requestHeaders = headers,
          requestBody = bytes,
        ) => {
          let proxySocket: Socket | undefined;
          let proxyAgent: HttpsAgent | undefined;
          if (gateway) {
            if (sockets.size + connecting >= maxSockets)
              throw new McpHttpPortError('mcp_http_proxy_connection_limit');
            connecting++;
            try {
              requestSignal.throwIfAborted();
              assertFresh?.(binding, { signal: requestSignal });
              proxySocket = await openProxyTunnel(
                gateway,
                destination,
                pinned.address,
                requestSignal,
                testCertificate,
              ).catch(() => {
                throw new McpHttpPortError('mcp_http_proxy_connect_failed');
              });
              sockets.add(proxySocket);
              proxySocket.once('close', () => {
                sockets.delete(proxySocket!);
                endIfClosed();
              });
              requestSignal.throwIfAborted();
              assertFresh?.(binding, { signal: requestSignal });
              proxyAgent = new HttpsAgent({ keepAlive: false, maxSockets: 1, proxyEnv: {} });
              proxyAgent.createConnection = () => proxySocket!;
            } catch (error) {
              proxySocket?.destroy();
              throw error;
            } finally {
              connecting--;
              endIfClosed();
            }
          }
          return new Promise<Response>((resolve, reject) => {
            try {
              requestSignal.throwIfAborted();
              assertFresh?.(binding, { signal: requestSignal });
            } catch (error) {
              proxySocket?.destroy();
              proxyAgent?.destroy();
              reject(error);
              return;
            }
            const request = (destination.protocol === 'https:' ? httpsRequest : httpRequest)(
              requestUrl,
              {
                agent: proxyAgent ?? agent,
                method,
                headers: Object.fromEntries(requestHeaders),
                servername: isIP(hostname) ? undefined : hostname,
                rejectUnauthorized: true,
                lookup: (_host, lookupOptions, callback) => {
                  if (lookupOptions.all)
                    (
                      callback as unknown as (
                        error: Error | null,
                        addresses: { address: string; family: number }[],
                      ) => void
                    )(null, [pinned]);
                  else callback(null, pinned.address, pinned.family);
                },
              },
              (incoming) => {
                if (
                  publicAccessDenied &&
                  (incoming.statusCode === 401 || incoming.statusCode === 403)
                ) {
                  publicAccessDenied();
                  incoming.destroy();
                  request.destroy();
                  reject(new McpAdapterError('mcp_oauth_login_required'));
                  return;
                }
                if (incoming.statusCode === 401 && server.registryCredential) {
                  let code = 'mcp_registry_credential_rejected';
                  try {
                    assertFresh?.(binding, { signal: requestSignal });
                    server.registryCredential.onUnauthorized?.();
                  } catch {
                    code = 'mcp_source_stale';
                  }
                  incoming.destroy();
                  request.destroy();
                  reject(new McpAdapterError(code));
                  return;
                }
                if (incoming.statusCode === 401 && server.onUnauthorized) {
                  let code =
                    requestCredential || managementAuthenticated
                      ? 'mcp_oauth_reauth_required'
                      : 'mcp_oauth_login_required';
                  try {
                    assertFresh?.(binding, { signal: requestSignal });
                    const header = String(incoming.headers['www-authenticate'] ?? '');
                    const challenge = extractWWWAuthenticateParams(
                      new Response(null, {
                        status: 401,
                        // SDK v2 also understands DPoP challenges. Kite only sends Bearer tokens.
                        headers:
                          header.length <= 8192 && /^Bearer /i.test(header)
                            ? { 'www-authenticate': header }
                            : {},
                      }),
                    );
                    const scopes = challenge.scope?.split(' ');
                    const validScopes =
                      scopes &&
                      scopes.length <= 128 &&
                      scopes.every(
                        (scope) =>
                          scope.length > 0 &&
                          scope.length <= 256 &&
                          /^[\x21\x23-\x5b\x5d-\x7e]+$/.test(scope),
                      );
                    server.onUnauthorized(binding, {
                      signal: requestSignal,
                      authenticated: !!requestCredential || managementAuthenticated,
                      ...(challenge.resourceMetadataUrl
                        ? { resourceMetadataUrl: challenge.resourceMetadataUrl.href }
                        : {}),
                      ...(validScopes ? { scopes } : {}),
                    });
                  } catch {
                    code = 'mcp_oauth_scope_changed';
                  }
                  authorizationFailure = code;
                  let rpc: Record<string, unknown> | undefined;
                  try {
                    const parsed = bytes ? JSON.parse(new TextDecoder().decode(bytes)) : null;
                    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed))
                      rpc = parsed;
                  } catch {
                    /* No qualified RPC identity: preserve ordinary uncertainty. */
                  }
                  const negative =
                    !('owner' in binding) &&
                    code !== 'mcp_oauth_scope_changed' &&
                    init?.method === 'POST' &&
                    rpc?.jsonrpc === '2.0' &&
                    rpc.method === 'tools/call' &&
                    (typeof rpc.id === 'string' ||
                      (typeof rpc.id === 'number' && Number.isSafeInteger(rpc.id)));
                  reject(
                    negative
                      ? new McpHttpAuthRejection(
                          code as 'mcp_oauth_login_required' | 'mcp_oauth_reauth_required',
                          {
                            httpStatus: 401,
                            rpcMethod: 'tools/call',
                            requestId: rpc!.id as string | number,
                            serverId: binding.serverId,
                            connectionExecutionId: (binding as McpSessionTransportBinding)
                              .executionId,
                            originalStoreId: binding.originalStoreId,
                            sessionId: (binding as McpSessionTransportBinding).sessionId,
                            configDigest: binding.configDigest,
                          },
                        )
                      : new McpAdapterError(code),
                  );
                  incoming.destroy();
                  request.destroy();
                  return;
                }
                if ((incoming.statusCode ?? 500) >= 300 && (incoming.statusCode ?? 500) < 400) {
                  incoming.destroy();
                  request.destroy();
                  reject(new McpHttpPortError('mcp_http_redirect_denied'));
                  return;
                }
                let size = 0;
                let finished = false;
                const responseHeaders = new Headers();
                for (let i = 0; i < incoming.rawHeaders.length; i += 2)
                  responseHeaders.append(incoming.rawHeaders[i]!, incoming.rawHeaders[i + 1]!);
                const stream = new ReadableStream<Uint8Array>({
                  start(controller) {
                    incoming.on('data', (chunk: Buffer) => {
                      if (finished) return;
                      size += chunk.byteLength;
                      if (size > responseLimit) {
                        finished = true;
                        incoming.destroy();
                        request.destroy();
                        controller.error(new McpHttpPortError('mcp_http_response_too_large'));
                        return;
                      }
                      controller.enqueue(new Uint8Array(chunk));
                      if ((controller.desiredSize ?? 0) <= 0) incoming.pause();
                    });
                    incoming.once('end', () => {
                      if (!finished) {
                        finished = true;
                        controller.close();
                      }
                    });
                    incoming.once('error', () => {
                      if (!finished) {
                        finished = true;
                        controller.error(new McpHttpPortError('mcp_http_response_failed'));
                      }
                    });
                    incoming.once('aborted', () => {
                      if (!finished) {
                        finished = true;
                        controller.error(new McpHttpPortError('mcp_http_response_failed'));
                      }
                    });
                  },
                  pull() {
                    incoming.resume();
                  },
                  cancel() {
                    finished = true;
                    incoming.destroy();
                    request.destroy();
                  },
                });
                resolve(
                  new Response(
                    incoming.statusCode === 204 || incoming.statusCode === 304 ? null : stream,
                    { status: incoming.statusCode ?? 500, headers: responseHeaders },
                  ),
                );
              },
            );
            requests.add(request);
            request.once('socket', (socket) => {
              sockets.add(socket);
              socket.once('close', () => {
                sockets.delete(socket);
                endIfClosed();
              });
              if (closed) socket.destroy();
            });
            const abort = () => request.destroy(new McpHttpPortError('mcp_http_request_aborted'));
            requestSignal?.addEventListener('abort', abort, { once: true });
            const timer = setTimeout(
              () => request.destroy(new McpHttpPortError('mcp_http_timeout')),
              timeout,
            );
            request.once('error', () => reject(new McpHttpPortError('mcp_http_request_failed')));
            request.once('close', () => {
              clearTimeout(timer);
              requestSignal?.removeEventListener('abort', abort);
              requests.delete(request);
              proxyAgent?.destroy();
              endIfClosed();
            });
            if (closed || requestSignal?.aborted) abort();
            else request.end(requestBody);
          });
        };
        if (server.registryCredential) {
          const scope = server.registryCredential;
          const expected = typeof scope.header === 'string' ? [scope.header] : scope.header;
          let requestStarted = false;
          try {
            return await scope.withHeaders((material) => {
              const values = Object.entries(material);
              if (
                values.length !== expected.length ||
                values.some(([name, value]) => {
                  const format =
                    name === 'authorization' && !scope.tencentDocsAuthorization
                      ? /^Bearer [!-~]{1,4096}$/u
                      : /^[!-~]{1,4096}$/u;
                  return (
                    !isMcpRegistryCredentialHeader(name) ||
                    !expected.includes(name) ||
                    headers.has(name) ||
                    typeof value !== 'string' ||
                    !format.test(value)
                  );
                })
              )
                throw new McpHttpPortError('mcp_http_credential_unavailable');
              if (app) {
                const secret = material.authorization!.slice(7);
                const url = new URL(destination);
                if (app === 'memos') {
                  const saved = memosCredential(secret);
                  if (!saved || saved.endpoint !== url.href)
                    throw new McpHttpPortError('mcp_http_endpoint_changed');
                  headers.set('authorization', 'Bearer ' + saved.token);
                } else if (app === 'joplin') {
                  url.searchParams.set('token', secret);
                } else if (app === 'zotero' && secret !== zoteroLocalGrant) {
                  throw new McpHttpPortError('mcp_http_credential_unavailable');
                }
                assertFresh?.(binding, { signal: requestSignal });
                requestStarted = true;
                if (app === 'siyuan')
                  return siyuanRequest(
                    init?.method,
                    bytes,
                    owner !== 'app-catalogue',
                    async (path, args) => {
                      const target = new URL(path, destination);
                      if (target.origin !== destination.origin)
                        throw new McpHttpPortError('mcp_http_endpoint_changed');
                      const kernelHeaders = new Headers({
                        host: destination.host,
                        authorization: 'Token ' + secret,
                        'content-type': 'application/json',
                      });
                      return send(
                        target,
                        'POST',
                        kernelHeaders,
                        new TextEncoder().encode(JSON.stringify(args)),
                      );
                    },
                  );
                return send(url);
              }
              if (scope.yuqueReadOnlyAdapter) {
                const token = material.authorization!.slice('Bearer '.length);
                return handleYuqueMcpRequest({
                  method: init?.method,
                  body: bytes,
                  allowToolCalls: owner !== 'app-catalogue',
                  async read(url) {
                    if (url.origin !== destination.origin || !url.pathname.startsWith('/api/v2/'))
                      throw new McpHttpPortError('mcp_http_endpoint_changed');
                    const yuqueHeaders = new Headers({
                      accept: 'application/json',
                      host: destination.host,
                      'user-agent': 'Kite',
                      'x-auth-token': token,
                    });
                    assertFresh?.(binding, { signal: requestSignal });
                    requestStarted = true;
                    return send(url, 'GET', yuqueHeaders, new Uint8Array());
                  },
                });
              }
              for (const [name, value] of values) headers.set(name, value);
              assertFresh?.(binding, { signal: requestSignal });
              const pending = send();
              requestStarted = true;
              return pending;
            });
          } catch (error) {
            if (!requestStarted && !requestSignal.aborted)
              throw new McpCredentialUnavailableBeforeRequest();
            throw error;
          }
        }
        if (server.resolveHeaders) {
          const extra = new Headers(
            await server.resolveHeaders(binding, { signal: requestSignal }),
          );
          if (
            [...extra].length > 64 ||
            [...extra].some(
              ([name, value]) =>
                /^(?:host|content-length|content-type|accept|connection|transfer-encoding|proxy-.*|mcp-.*)$/i.test(
                  name,
                ) ||
                name.length + value.length > 8192 ||
                headers.has(name),
            )
          )
            throw new McpHttpPortError('mcp_http_configuration_invalid');
          for (const [name, value] of extra) headers.set(name, value);
          assertFresh?.(binding, { signal: requestSignal });
        }
        if (server.managementCredential) {
          if (!('owner' in binding)) throw new McpHttpPortError('mcp_http_binding_invalid');
          const secret = await server.managementCredential(binding, { signal: requestSignal });
          if ((owner === 'app-catalogue' || owner === 'profile-app') && secret === null)
            throw new McpHttpPortError('mcp_http_credential_unavailable');
          if (secret !== null) {
            if (
              !secret ||
              secret.length > 65536 ||
              Array.from(secret).some(
                (character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127,
              )
            )
              throw new McpHttpPortError('mcp_http_credential_unavailable');
            headers.set('authorization', `Bearer ${secret}`);
            managementAuthenticated = true;
          }
          assertFresh?.(binding, { signal: requestSignal });
          return send();
        }
        if (requestCredential && server.credential) {
          let requestStarted = false;
          try {
            assertFresh?.(binding, { signal: requestSignal });
            return await server.credential.broker.withHeaders(
              requestCredential.ref,
              {
                identity: requestCredential.identity,
                purpose: 'mcp.http',
                revocationRevision: requestCredential.revocationRevision,
                signal: requestSignal,
              },
              (material) => {
                if (closed || requestSignal.aborted)
                  throw new McpHttpPortError('mcp_http_request_aborted');
                headers.set('authorization', material.authorization);
                requestStarted = true;
                return send();
              },
            );
          } catch (error) {
            if (authorizationFailure) throw new McpAdapterError(authorizationFailure);
            if (
              error instanceof McpHttpPortError &&
              (error.code === 'mcp_http_proxy_connect_failed' ||
                error.code === 'mcp_http_proxy_connection_limit')
            )
              throw error;
            if (!requestStarted && !requestSignal.aborted)
              throw new McpCredentialUnavailableBeforeRequest();
            throw new McpHttpPortError('mcp_http_credential_unavailable');
          }
        }
        return send();
      };
      const transport = new StreamableHTTPClientTransport(destination, {
        fetch: fetchPinned,
        reconnectionOptions: {
          maxRetries: 0,
          initialReconnectionDelay: 1,
          maxReconnectionDelay: 1,
          reconnectionDelayGrowFactor: 1,
        },
      });
      const originalClose = transport.close.bind(transport);
      let closing: Promise<void> | undefined;
      const close = () =>
        (closing ??= (async () => {
          closed = true;
          lifetime.abort();
          for (const request of requests) request.destroy();
          agent.destroy();
          for (const socket of sockets) socket.destroy();
          await originalClose();
          endIfClosed();
        })());
      transport.close = close;
      const abort = () => {
        void close();
      };
      signal.addEventListener('abort', abort, { once: true });
      if (signal.aborted) await close();
      return {
        transport,
        stopped,
        async stop() {
          await close();
          signal.removeEventListener('abort', abort);
          let timer: ReturnType<typeof setTimeout> | undefined;
          try {
            return await Promise.race([
              stopped.then(() => ({ status: 'stopped' as const })),
              new Promise<{ status: 'unknown' }>((resolve) => {
                timer = setTimeout(() => resolve({ status: 'unknown' }), timeout);
              }),
            ]);
          } finally {
            if (timer) clearTimeout(timer);
          }
        },
      };
    },
  };
}
