import { lookup } from 'node:dns/promises';
import { type ClientRequest, Agent as HttpAgent, request as httpRequest } from 'node:http';
import { Agent as HttpsAgent, request as httpsRequest } from 'node:https';
import { isIP, type Socket } from 'node:net';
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
  type McpWorkspaceTransportBinding,
  userMcpMessageAllowed,
  validMcpTransportOwner,
} from '@kite-ai/agent/mcp';
import { isMcpRegistryCredential } from '@kite-ai/agent/mcp-entry';
import { openProxyTunnel } from '@kite-ai/agent/web-fetch';
import { joplinMcpEndpoint, localAppAddress } from '@kite-ai/plugins/releases';
import {
  extractWWWAuthenticateParams,
  type FetchLike,
  StreamableHTTPClientTransport,
} from '@modelcontextprotocol/client';
import { skipMcpCertificateVerification } from './mcp-certificate-trust';
import { recoverMcpDns } from './mcp-dns';
import { McpOAuthGrantRejected } from './mcp-oauth-session';
import { allowedMcpDestinationAddress } from './mcp-public-address';
import {
  type AppCredential,
  McpHttpPortError,
  sendWithRegistryCredential,
} from './mcp-registry-headers';
import { mcpTestCertificate } from './mcp-test-certificate';
import { type NetworkPolicy, proxyForNetworkPolicy } from './network-policy';

export { McpHttpPortError };

export function mcpHttpStatusCode(status: number) {
  if (status === 404) return 'mcp_http_not_found';
  if ([400, 405, 406, 415].includes(status)) return 'mcp_http_endpoint_unsupported';
  if (status === 401) return 'mcp_http_unauthorized';
  if (status === 403) return 'mcp_http_forbidden';
  if (status === 408 || status === 504) return 'mcp_http_timeout';
  if (status === 429) return 'mcp_http_rate_limited';
  if (status >= 500 && status < 600) return 'mcp_http_server_error';
  return 'mcp_http_response_failed';
}

function requestError(error: NodeJS.ErrnoException) {
  if (error instanceof McpHttpPortError) return error;
  const code = error.code ?? '';
  if (code === 'ECONNREFUSED') return new McpHttpPortError('mcp_http_connection_refused');
  if (code === 'ETIMEDOUT') return new McpHttpPortError('mcp_http_timeout');
  if (/CERT|SELF_SIGNED|ISSUER|UNSPECIFIED/.test(code))
    return new McpHttpPortError('mcp_certificate_invalid');
  return new McpHttpPortError('mcp_http_request_failed');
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
function validOwner(
  binding: Binding,
  owner: 'session' | 'user' | 'workspace' | 'app-catalogue' | 'profile-app',
) {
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
const credentialControlMethods = new Set(['server/discover', 'tools/list']);
const catalogueMethods = new Set(['server/discover', 'notifications/cancelled', 'tools/list']);
export interface McpHttpPortOptions<B extends Binding = McpSessionTransportBinding> {
  trustProfile?: string;
  /** A stateful peer cannot back a connection borrowed across Sessions. No values leave this port. */
  onSessionState?: () => void;
  /** Trusted stateless HTTP adapter. Isolate each response before SDK routing. */
  isolatedRequests?: boolean;
  /** Profile discovery only. The SDK can wrap transport errors. */
  onPostResult?: (failure?: string) => void;
  /** Receipt for a matched read-only MCP RPC response on this exact transport. */
  onMetadataResult?: (rpcMethod: string) => void;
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
    /** Managed Service sources and paired app catalogue readers only. No Session credential binding. */
    managementCredential?: (binding: B, options: { signal: AbortSignal }) => Promise<string | null>;
    /** Registry material is pinned to the original Job or to the verified app installation. */
    registryCredential?: AppCredential;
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
export function createWorkspaceMcpHttpTransportPort(
  options: McpHttpPortOptions<McpWorkspaceTransportBinding>,
): McpHostTransportPort<McpWorkspaceTransportBinding> {
  return createHostMcpHttpTransportPort(options, 'workspace');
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
type ProfileAppTransportOptions = Omit<McpHttpPortOptions<ProfileAppBinding>, 'servers'> & {
  // Selected by the bundled release, never by a user URL, SDK, or remote server.
  authorizationRoute?: 'login-query';
  server: { anonymous?: true } & Pick<
    McpHttpPortOptions<ProfileAppBinding>['servers'][number],
    'id' | 'url' | 'managementCredential' | 'registryCredential' | 'onUnauthorized'
  >;
};
type ProfileAppScope = Pick<ProfileAppBinding, 'originalStoreId' | 'pluginId' | 'installation'>;

// Only the Service's installed-app owner creates this port. Unlike public and
// account previews it serves the SDK adapter's approved tool calls.
export function openProfileAppTransport(
  options: ProfileAppTransportOptions,
  scope: ProfileAppScope,
  signal: AbortSignal,
) {
  const { server, authorizationRoute, ...rest } = options;
  if (
    server.anonymous
      ? server.managementCredential || server.registryCredential
      : !server.managementCredential && server.registryCredential?.header !== 'authorization'
  )
    throw new McpHttpPortError('mcp_http_credential_unavailable');
  const configuration = { type: 'http' as const, url: server.url };
  const configDigest = createMcpAdapter({ id: server.id, transport: configuration }).getCatalogue()
    .configDigest;
  return createHostMcpHttpTransportPort<ProfileAppBinding>(
    { ...rest, servers: [server] },
    'profile-app',
    undefined,
    undefined,
    authorizationRoute,
  ).open(
    { ...scope, owner: 'profile-app', serverId: server.id, configDigest, configuration },
    { signal },
  );
}
// A separate read-only control must not load or send app credentials. The
// authenticated installation still owns admission and all freshness checks.
export function openProfileAppCredentialControl(
  options: ProfileAppTransportOptions & { onAccessDenied?: (method: string) => void },
  scope: ProfileAppScope,
  signal: AbortSignal,
) {
  const {
    server,
    authorizationRoute,
    onAccessDenied,
    onMetadataResult: _onMetadataResult,
    ...rest
  } = options;
  const registry = server.registryCredential;
  const mode = registry?.appMode;
  if (
    server.anonymous ||
    !!server.managementCredential === !!registry ||
    (registry && (registry.header !== 'authorization' || mode === 'none' || server.onUnauthorized))
  )
    throw new McpHttpPortError('mcp_http_credential_unavailable');
  let url: URL;
  try {
    url = new URL(server.url);
  } catch {
    throw new McpHttpPortError('mcp_http_configuration_invalid');
  }
  const local = !!mode && localAppAddress(url);
  if (
    (mode === 'joplinToken' && !joplinMcpEndpoint(url)) ||
    (!local && url.protocol !== 'https:' && !rest.allowLoopbackForTests)
  )
    throw new McpHttpPortError('mcp_http_configuration_invalid');
  const configuration = { type: 'http' as const, url: server.url };
  const configDigest = createMcpAdapter({ id: server.id, transport: configuration }).getCatalogue()
    .configDigest;
  return createHostMcpHttpTransportPort<ProfileAppBinding>(
    { ...rest, servers: [{ id: server.id, url: server.url }] },
    'profile-app',
    (method) => {
      if (method) onAccessDenied?.(method);
    },
    { local },
    authorizationRoute,
  ).open(
    { ...scope, owner: 'profile-app', serverId: server.id, configDigest, configuration },
    { signal },
  );
}
function createHostMcpHttpTransportPort<B extends Binding>(
  options: McpHttpPortOptions<B>,
  owner: 'session' | 'user' | 'workspace' | 'app-catalogue' | 'profile-app',
  publicAccessDenied?: (rpcMethod?: string) => void,
  credentialControl?: { local: boolean },
  authorizationRoute?: ProfileAppTransportOptions['authorizationRoute'],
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
      const appOwner = owner === 'app-catalogue' || owner === 'profile-app';
      const local =
        appOwner &&
        (credentialControl?.local || !!server.registryCredential?.appMode) &&
        localAppAddress(url);
      const joplinQueryAuth = server.registryCredential?.appMode === 'joplinToken';
      if (
        (authorizationRoute &&
          (owner !== 'profile-app' || local || joplinQueryAuth || url.protocol !== 'https:')) ||
        (joplinQueryAuth && (!local || !joplinMcpEndpoint(url)))
      )
        throw new McpHttpPortError('mcp_http_configuration_invalid');
      if (
        !/^[A-Za-z0-9_-]{1,128}$/.test(server.id) ||
        !['http:', 'https:'].includes(url.protocol) ||
        (appOwner && !local && url.protocol !== 'https:' && !options.allowLoopbackForTests) ||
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
          (!local && url.protocol !== 'https:') ||
          (!appOwner && !!server.registryCredential.appMode) ||
          !isMcpRegistryCredential(server.registryCredential.header) ||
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
          local,
          joplinQueryAuth,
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
      const originalBinding = binding;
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
      const skipEnabled = () =>
        !!options.trustProfile &&
        skipMcpCertificateVerification(options.trustProfile, binding.originalStoreId);
      const destination = server.url;
      const skipVerification = destination.protocol === 'https:' && skipEnabled();
      const hostname = destination.hostname.replace(/^\[|\]$/g, '');
      const destinationFailure = (
        code: 'mcp_http_dns_unavailable' | 'mcp_http_destination_denied',
      ) => (owner === 'session' ? new McpHttpPreWireError(code) : new McpHttpPortError(code));
      let pendingPolicy: Promise<NetworkPolicy> | undefined;
      const loadPolicy = async () => {
        if (server.local || !options.networkPolicy) return;
        pendingPolicy ??= bounded(options.networkPolicy, signal).catch(() => {
          throw new McpHttpPortError('mcp_http_network_policy_unavailable');
        });
        return pendingPolicy;
      };
      let addresses: readonly { address: string; family: 4 | 6 }[];
      try {
        addresses = isIP(hostname)
          ? [{ address: hostname, family: isIP(hostname) as 4 | 6 }]
          : await bounded(() => resolveAddresses(hostname), signal);
        if (!server.local)
          addresses = await recoverMcpDns(
            hostname,
            addresses,
            AbortSignal.any([signal, AbortSignal.timeout(timeout)]),
            loadPolicy,
          );
      } catch (error) {
        if (
          error instanceof McpHttpPortError &&
          error.code === 'mcp_http_network_policy_unavailable'
        )
          throw error;
        if (owner === 'session' && signal.aborted)
          throw new McpHttpPortError('mcp_http_request_aborted');
        throw destinationFailure('mcp_http_dns_unavailable');
      }
      if (signal.aborted) throw new McpHttpPortError('mcp_http_request_aborted');
      assertFresh?.(binding, { signal });
      // Only the verified built-in binding can reach this literal loopback endpoint.

      if (
        !addresses.length ||
        addresses.length > 64 ||
        addresses.some(
          (x) =>
            isIP(x.address) !== x.family ||
            !allowedMcpDestinationAddress(x.address, allowLoopback || server.local),
        )
      )
        throw destinationFailure('mcp_http_destination_denied');
      const policy = await loadPolicy();
      assertFresh?.(binding, { signal });
      const gateway = server.local ? undefined : proxyForNetworkPolicy(policy, destination);
      if (gateway && destination.protocol !== 'https:')
        throw new McpHttpPortError('mcp_http_proxy_requires_https');
      const agentOptions = { keepAlive: true, maxSockets, proxyEnv: {} };
      const pinned = Object.freeze({ ...addresses[0]! }),
        agent =
          destination.protocol === 'https:'
            ? new HttpsAgent({
                ...agentOptions,
                rejectUnauthorized: !skipVerification,
                ca: testCertificate,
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
        if (owner === 'app-catalogue' || credentialControl) {
          // Do not subscribe to an event stream or leave a long-running session.
          if (init?.method === 'GET') return new Response(null, { status: 405 });
          if (init?.method !== 'POST' || !body)
            throw new McpHttpPortError('mcp_settings_method_denied');
        }
        let bytes: Uint8Array | undefined;
        let credentialControlMethod: string | undefined;
        if (body !== undefined && body !== null) {
          if (typeof body === 'string') bytes = new TextEncoder().encode(body);
          else if (body instanceof Uint8Array) bytes = new Uint8Array(body as Uint8Array);
          else throw new McpHttpPortError('mcp_http_body_unsupported');
          if (bytes.byteLength > requestLimit)
            throw new McpHttpPortError('mcp_http_request_too_large');
          if ('owner' in binding && (binding.owner !== 'profile-app' || credentialControl)) {
            let rpc: unknown;
            try {
              rpc = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
            } catch {
              throw new McpHttpPortError('mcp_http_body_unsupported');
            }
            const allowed =
              binding.owner === 'app-catalogue' || credentialControl
                ? !!rpc &&
                  typeof rpc === 'object' &&
                  'method' in rpc &&
                  typeof rpc.method === 'string' &&
                  catalogueMethods.has(rpc.method)
                : 'owner' in originalBinding &&
                  (originalBinding.owner === 'user' || originalBinding.owner === 'workspace') &&
                  userMcpMessageAllowed(originalBinding, rpc);
            if (!allowed) throw new McpHttpPortError('mcp_settings_method_denied');
            if (
              credentialControl &&
              init?.method === 'POST' &&
              rpc &&
              typeof rpc === 'object' &&
              'method' in rpc &&
              typeof rpc.method === 'string' &&
              credentialControlMethods.has(rpc.method) &&
              'id' in rpc &&
              (typeof rpc.id === 'string' ||
                (typeof rpc.id === 'number' && Number.isSafeInteger(rpc.id)))
            )
              credentialControlMethod = rpc.method;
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
        const send = async (queryToken?: string) => {
          // Joplin's Web Clipper requires query auth. Keep the configured/SDK URL
          // secret-free and attach the credential only to the pinned socket request.
          if (
            server.joplinQueryAuth !== (queryToken !== undefined) ||
            (queryToken !== undefined && (gateway || pinned.address !== hostname))
          )
            throw new McpHttpPortError('mcp_http_credential_unavailable');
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
                testCertificate,
                undefined,
                skipVerification,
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
              if (skipVerification && !skipEnabled())
                throw new McpHttpPortError('mcp_http_configuration_invalid');
            } catch (error) {
              proxySocket?.destroy();
              proxyAgent?.destroy();
              reject(error);
              return;
            }
            const request = (destination.protocol === 'https:' ? httpsRequest : httpRequest)(
              destination,
              {
                agent: proxyAgent ?? agent,
                ...(queryToken !== undefined
                  ? { path: `/mcp?${new URLSearchParams({ token: queryToken })}` }
                  : authorizationRoute === 'login-query'
                    ? { path: `${destination.pathname}?login` }
                    : {}),
                method: init?.method ?? 'GET',
                headers: Object.fromEntries(headers),
                servername: isIP(hostname) ? undefined : hostname,
                rejectUnauthorized: !skipVerification,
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
                  incoming.headers['mcp-session-id'] !== undefined ||
                  incoming.headers['set-cookie'] !== undefined
                )
                  options.onSessionState?.();
                if (
                  publicAccessDenied &&
                  (!credentialControl || credentialControlMethod) &&
                  (incoming.statusCode === 401 || incoming.statusCode === 403)
                ) {
                  incoming.destroy();
                  request.destroy();
                  try {
                    if (credentialControl) assertFresh?.(binding, { signal: requestSignal });
                    publicAccessDenied(credentialControlMethod);
                  } catch {
                    reject(new McpAdapterError('mcp_source_stale'));
                    return;
                  }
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
                if (server.joplinQueryAuth && (incoming.statusCode ?? 500) >= 400) {
                  // Local error pages may echo the request target, including the token.
                  incoming.destroy();
                  request.destroy();
                  resolve(new Response(null, { status: incoming.statusCode ?? 500 }));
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
            const abort = () =>
              request.destroy(
                new McpHttpPortError(
                  owner === 'profile-app' && requestSignal.reason?.name === 'TimeoutError'
                    ? 'mcp_http_timeout'
                    : 'mcp_http_request_aborted',
                ),
              );
            requestSignal?.addEventListener('abort', abort, { once: true });
            const timer = setTimeout(
              () => request.destroy(new McpHttpPortError('mcp_http_timeout')),
              timeout,
            );
            request.once('error', (error) =>
              reject(
                owner === 'profile-app'
                  ? requestError(error)
                  : new McpHttpPortError('mcp_http_request_failed'),
              ),
            );
            request.once('close', () => {
              clearTimeout(timer);
              requestSignal?.removeEventListener('abort', abort);
              requests.delete(request);
              proxyAgent?.destroy();
              endIfClosed();
            });
            if (closed || requestSignal?.aborted) abort();
            else request.end(bytes);
          });
        };
        if (server.registryCredential)
          return sendWithRegistryCredential(
            server.registryCredential,
            headers,
            requestSignal,
            () => assertFresh?.(binding, { signal: requestSignal }),
            send,
          );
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
      const exchange: FetchLike = async (url, init) => {
        if (!options.isolatedRequests) return fetchPinned(url, init);
        if (init?.method === 'GET') return new Response(null, { status: 405 });
        if (init?.method !== 'POST') throw new McpHttpPortError('mcp_http_request_failed');
        const raw = init.body;
        const body =
          typeof raw === 'string'
            ? raw
            : raw instanceof Uint8Array
              ? new TextDecoder().decode(raw)
              : '';
        const request = JSON.parse(body);
        if (request?.jsonrpc !== '2.0' || typeof request.method !== 'string')
          throw new McpHttpPortError('mcp_http_request_failed');
        const response = await fetchPinned(url, init);
        if (!response.ok) return response;
        // A shared SDK transport otherwise routes replies by connection-wide
        // id. Only deliver the one response for this exact POST, never a peer
        // callback, a stream, a batch or a reply belonging to another reader.
        if (request.id === undefined && (response.status === 202 || response.status === 204)) {
          await response.body?.cancel();
          return new Response(null, { status: response.status });
        }
        if (
          request.id === undefined ||
          response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !==
            'application/json'
        ) {
          await response.body?.cancel();
          throw new McpHttpPortError('mcp_http_response_failed');
        }
        const text = await response.text();
        let reply: Record<string, unknown> | null;
        try {
          reply = JSON.parse(text);
        } catch {
          throw new McpHttpPortError('mcp_http_response_failed');
        }
        if (
          reply?.jsonrpc !== '2.0' ||
          reply.id !== request.id ||
          'method' in reply ||
          Object.hasOwn(reply, 'result') === Object.hasOwn(reply, 'error')
        )
          throw new McpHttpPortError('mcp_http_response_failed');
        return new Response(text, { status: response.status, headers: response.headers });
      };
      const transport = new StreamableHTTPClientTransport(destination, {
        fetch: async (url, init) => {
          if (!options.onPostResult || init?.method !== 'POST') return exchange(url, init);
          try {
            const response = await exchange(url, init);
            options.onPostResult(response.ok ? undefined : mcpHttpStatusCode(response.status));
            return response;
          } catch (error) {
            if (error instanceof McpHttpPortError || error instanceof McpAdapterError)
              options.onPostResult(error.code);
            else if (
              error instanceof Error &&
              'code' in error &&
              error.code === 'mcp_environment_variable_missing'
            )
              options.onPostResult(error.code);
            throw error;
          }
        },
        reconnectionOptions: {
          maxRetries: 0,
          initialReconnectionDelay: 1,
          maxReconnectionDelay: 1,
          reconnectionDelayGrowFactor: 1,
        },
      });
      if (options.onMetadataResult) {
        const pending = new Map<string | number, string>();
        const sendRpc = transport.send.bind(transport);
        let receive = transport.onmessage;
        const onmessage: NonNullable<typeof receive> = (message) => {
          if (
            'id' in message &&
            (typeof message.id === 'string' || typeof message.id === 'number') &&
            !('method' in message)
          ) {
            const method = pending.get(message.id);
            pending.delete(message.id);
            if (method && 'result' in message && !('error' in message))
              options.onMetadataResult?.(method);
          }
          receive?.(message);
        };
        Object.defineProperty(transport, 'onmessage', {
          get: () => (receive ? onmessage : undefined),
          set: (handler: typeof receive) => {
            receive = handler;
          },
          configurable: true,
        });
        transport.send = async (message, sendOptions) => {
          const id =
            'id' in message &&
            'method' in message &&
            (typeof message.id === 'number' || typeof message.id === 'string') &&
            credentialControlMethods.has(message.method) &&
            pending.size < 8
              ? message.id
              : undefined;
          if (id !== undefined && 'method' in message) pending.set(id, message.method);
          try {
            await sendRpc(message, sendOptions);
          } catch (error) {
            if (id !== undefined) pending.delete(id);
            throw error;
          }
        };
      }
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
