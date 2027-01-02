import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash, randomUUID } from 'node:crypto';
import { dirname } from 'node:path';
import { AgentError, type AgentRuntime } from '@kite-ai/agent';
import {
  type createCredentialVault,
  type McpPrivateSourceEntry,
  type McpSourceOptions,
  mcpCanonical,
  type ResourceSelector,
  readConfigurationFile,
  readMcpSources,
  resourceSelectionEdit,
  selectedSources,
  updateConfigurationFile,
  userMcpSourceBinding,
  validateMcpSourceEntry,
  writeMcpSourceEntry,
  writeUserMcpSourceCredentialBinding,
} from '@kite-ai/agent/config';
import type { Json } from '@kite-ai/agent/extensions';
import {
  authorizeMcpBusinessTransport,
  createMcpAdapter,
  createUserMcpStdioTransportPort,
  McpCredentialUnavailableBeforeRequest,
  type McpHostTransportPort,
  type McpStdioPortOptions,
  type McpTransportConfiguration,
  type McpUserTransportBinding,
} from '@kite-ai/agent/mcp';
import { fileServerId } from '@kite-ai/agent/mcp-entry';
import type { ProfileSelection } from '@kite-ai/agent/profile';
import type { HostMutationRecord } from '@kite-ai/agent/storage';
import { SdkError, SdkErrorCode, SdkHttpError } from '@modelcontextprotocol/client';
import { userSettings } from './configuration-document';
import {
  type UserMcpOperationResult,
  UserMcpOperationResultSchema,
  type UserMcpSettingsOperation,
  UserMcpSettingsOperationSchema,
  type UserMcpSettingsView,
  UserMcpSettingsViewSchema,
  type UserMcpToolsPage,
  UserMcpToolsPageSchema,
} from './http/schema/user-mcp';
import {
  connectionProvider,
  McpConnectionManager,
  sourceAuthPolicy as policy,
  retryEndedMcp,
  startMcp,
} from './mcp-connection-manager';
import {
  createUserMcpHttpTransportPort,
  type McpHttpPortOptions,
  mcpHttpStatusCode,
} from './mcp-http-port';
import {
  type McpEnvironmentReader,
  mcpHttpHeaders,
  mcpLaunchTransport,
  mcpStdioEnvironment,
  resolveMcpLaunchEntry,
} from './mcp-launch-configuration';
import { openMcpOAuthBrowser } from './mcp-oauth-browser';
import { createMcpOAuthSession, type McpOAuthSessionOptions } from './mcp-oauth-session';
import type { Active } from './profile-app-connections';
import { acquireUserMcpOAuth, userMcpOAuthScope } from './user-mcp-credentials';

export interface UserMcpIdentity {
  expectedStoreId: string;
  subjectId: string;
}
export interface UserMcpOperationIdentity extends UserMcpIdentity {
  commandId: string;
}
export interface UserMcpSettingsInput extends UserMcpOperationIdentity {
  expectedReadSet: string;
  operation: UserMcpSettingsOperation;
}
export interface UserMcpManagementOptions {
  profile: ProfileSelection;
  manager?: McpConnectionManager;
  runtime: () => AgentRuntime;
  credentialVault: ReturnType<typeof createCredentialVault>;
  /** Trusted complete user configuration path, for its existing MCP enabled selection. */
  userConfigurationPath: string;
  subjectId?: string;
  variables?: () => Readonly<Record<string, string>>;
  environment?: McpEnvironmentReader;
  http?: Pick<
    McpHttpPortOptions,
    | 'trustProfile'
    | 'resolveAddresses'
    | 'allowLoopbackForTests'
    | 'trustedTestCertificate'
    | 'limits'
    | 'networkPolicy'
  >;
  stdio?: Pick<McpStdioPortOptions, 'guardianPath' | 'bunExecutable' | 'limits' | 'controlBase'>;
  oauth?: Partial<
    Pick<McpOAuthSessionOptions, 'openBrowser' | 'network' | 'callbackTimeoutMs' | 'now'>
  >;
}
type PendingSource = { name: string; raw: Record<string, Json> };
export interface UserMcpManagementPort {
  start?(storeId: string): Promise<void>;
  selected?(
    expectedStoreId: string,
    ids: readonly string[],
    subjectId: string,
    selectedSources: ReadonlyMap<string, { rawEntryDigest: string; configDigest: string | null }>,
  ): Active[];
  withPendingSource?(
    identity: UserMcpIdentity,
    source: PendingSource,
    work: (serverId: string) => Promise<void>,
  ): Promise<void>;
  read(input: UserMcpIdentity): Promise<UserMcpSettingsView>;
  mutate(input: UserMcpSettingsInput): Promise<UserMcpOperationResult>;
  lookup(input: UserMcpOperationIdentity): Promise<UserMcpOperationResult>;
  cancel(input: UserMcpOperationIdentity): Promise<UserMcpOperationResult>;
  tools(
    input: UserMcpIdentity & { serverId: string; generation: number; afterIndex?: number },
  ): Promise<UserMcpToolsPage>;
  close(): Promise<void>;
}

const hash = (value: unknown) => createHash('sha256').update(mcpCanonical(value)).digest('hex');
const obj = (value: unknown): Record<string, Json> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, Json>)
    : {};
type Receipt = UserMcpOperationResult['receipt'];
type Auth = UserMcpSettingsView['sources'][number]['authentication'];
type ConnectionState = UserMcpSettingsView['sources'][number]['connection'];
const emptyReceipt = (): Receipt => ({
  code: null,
  cancelled: false,
  configuration: 'unchanged',
  authentication: null,
  connection: null,
  revocation: null,
});
const disconnected = (): ConnectionState => ({
  state: 'disconnected',
  generation: null,
  toolCount: null,
});
function safeCode(error: unknown, fallback = 'mcp_settings_unavailable'): string {
  if (error instanceof SdkError && error.code === SdkErrorCode.RequestTimeout)
    return 'mcp_connection_timeout';
  // Preserve only finite HTTP categories, never the remote response body or SDK message.
  if (error instanceof SdkHttpError) return mcpHttpStatusCode(error.status);
  const value = error && typeof error === 'object' && 'code' in error ? error.code : null;
  return typeof value === 'string' && /^[a-z0-9_]{1,128}$/.test(value) ? value : fallback;
}

// The approval links the authenticated settings operation to what was actually
// published, including the resolved launcher and effective transport.
function sourceDecision(entry: McpPrivateSourceEntry) {
  const { id, source, rawEntryDigest, transportDigest } = entry.server;
  return { serverId: id, digest: hash({ source, rawEntryDigest, transportDigest }) };
}

type Owned = Awaited<ReturnType<McpHostTransportPort<McpUserTransportBinding>['open']>>;
export type UserMcpConnection = {
  active: Active;
  assertCredential?: () => void;
  published: boolean;
  owned: Owned;
  controller: AbortController;
  configuration: McpTransportConfiguration;
  entry: McpPrivateSourceEntry;
  generation: number;
  tools: ReturnType<Active['adapter']['getToolsMetadata']>['tools'];
  state: ConnectionState['state'];
  commandId: string;
  subjectId: string;
  requestDigest: string;
};

/** Settings RPCs manage connections. Only the host can select their business scopes. */
export function createUserMcpManagement(options: UserMcpManagementOptions): UserMcpManagementPort {
  const { profile, credentialVault: vault } = options;
  let storeId: string | undefined,
    subjectId = options.subjectId,
    closed = false;
  const { users: connections } = options.manager ?? new McpConnectionManager();
  const opening = new Map<
    string,
    { controller: AbortController; task: Promise<void>; entry: McpPrivateSourceEntry }
  >();

  const previews = new AsyncLocalStorage<PendingSource>();
  const pendingSources = new Map<string, PendingSource>();
  // Transport callbacks may outlive the first connection. Fall back to the published source then.
  function preview() {
    const value = previews.getStore();
    return value && pendingSources.get(value.name) === value ? value : undefined;
  }
  const connectionFacts = new Map<string, ConnectionState>();
  const challenges = new Map<
    string,
    { resourceMetadataUrl?: string; scopes?: readonly string[] }
  >();
  const tasks = new Map<
    string,
    {
      controller: AbortController;
      done: Promise<void>;
      serverId: string;
      kind: UserMcpSettingsOperation['kind'];
    }
  >();
  let generation = 0;
  let closeTask: Promise<void> | undefined;
  function heldSources(exclude: ReadonlySet<string>): UserMcpSettingsView['sources'] {
    return [...connections.entries()]
      .filter(
        ([id, connection]) => !exclude.has(id) && !pendingSources.has(connection.entry.server.name),
      )
      .map(([id, connection]) => ({
        id,
        name: connection.entry.server.name,
        transport: connection.entry.server.transport,
        address:
          connection.configuration.type === 'http'
            ? connection.configuration.url
            : connection.configuration.command,
        enabled: false,
        configured: false,
        diagnostics: ['mcp_source_entry_missing'],
        authentication: {
          policy: policy(connection.entry),
          status: 'unknown',
          loginAllowed: false,
        },
        connection: {
          state: connection.state === 'outcome_unknown' ? 'outcome_unknown' : 'failed',
          generation: null,
          toolCount: null,
        },
      }));
  }
  function cleanupReadSet() {
    return connections.size
      ? hash({
          domain: 'kite-user-mcp-cleanup-read-v1',
          storeId,
          subjectId,
          owners: [...connections.entries()]
            .map(([serverId, connection]) => ({
              serverId,
              commandId: connection.commandId,
              requestDigest: connection.requestDigest,
            }))
            .sort((a, b) => a.serverId.localeCompare(b.serverId)),
        })
      : null;
  }
  const key = (input: UserMcpOperationIdentity) =>
    JSON.stringify([input.expectedStoreId, input.subjectId, input.commandId]);
  async function identify(input: UserMcpIdentity, allowClosed = false) {
    if ((!allowClosed && closed) || !input.subjectId || input.subjectId.length > 256)
      throw new AgentError('mcp_settings_unavailable');
    const host = options.runtime(),
      metadata = await host.getMetadata();
    if (
      metadata.storeId !== input.expectedStoreId ||
      (storeId !== undefined && storeId !== metadata.storeId)
    )
      throw new AgentError('store_mismatch');
    if (subjectId !== undefined && subjectId !== input.subjectId)
      throw new AgentError('mcp_settings_subject_mismatch');
    storeId = metadata.storeId;
    subjectId ??= input.subjectId;
    return host;
  }
  function sourceOptions(): McpSourceOptions {
    if (!storeId) throw new AgentError('store_unavailable');
    return {
      userRoot: dirname(options.userConfigurationPath),
      profilePath: profile.profilePath,
      scope: {
        mode: 'user',
        profileId: profile.profileAccessKey,
        storeId,
        sessionId: null,
        workspaceId: null,
      },
      variables: options.variables?.() ?? {},
    };
  }
  function observe() {
    const source = sourceOptions(),
      pending = preview(),
      state = readMcpSources(source, pending);
    const user = readConfigurationFile({
      path: options.userConfigurationPath,
      windowsPathPolicy: 'private',
    });
    let selection: ResourceSelector | undefined;
    try {
      selection = userSettings(user.value).agent?.mcp;
    } catch {
      throw new AgentError('mcp_configuration_unavailable');
    }
    return {
      source,
      state,
      selection,
      user,
      readSet: hash({
        source: state.readSet,
        userEtag: user.etag,
        ...(pending ? { preview: state.registry.revision } : {}),
      }),
    };
  }
  function selected(observed: ReturnType<typeof observe>, entry: McpPrivateSourceEntry) {
    if (!entry.server.enabled) return false;
    return selectedSources([entry.server], observed.selection).has(entry.server);
  }
  function active(observed: ReturnType<typeof observe>, entry: McpPrivateSourceEntry) {
    return preview()?.name === entry.server.name || selected(observed, entry);
  }
  function assertEntry(
    original: McpPrivateSourceEntry,
    enabled: boolean,
    signal: AbortSignal,
    snapshot?: ReturnType<typeof observe>,
  ) {
    signal.throwIfAborted();
    if (closed) throw new AgentError('mcp_settings_unavailable');
    const current = snapshot ?? observe(),
      entry = current.state.entries.find((row) => row.server.id === original.server.id);
    if (
      entry?.server.source.kind !== 'user' ||
      !sameEntry(original, entry) ||
      (enabled && !active(current, entry))
    )
      throw new AgentError('mcp_source_conflict');
  }
  function sameEntry(original: McpPrivateSourceEntry, current: McpPrivateSourceEntry) {
    return (
      hash(original.server.source) === hash(current.server.source) &&
      original.server.rawEntryDigest === current.server.rawEntryDigest &&
      original.server.transportDigest === current.server.transportDigest &&
      hash(original.userCredentialBinding ?? null) === hash(current.userCredentialBinding ?? null)
    );
  }
  async function acceptedCredential(entry: McpPrivateSourceEntry) {
    const saved = entry.userCredentialBinding;
    if (!saved || saved.revoked || saved.expiresAt <= Date.now())
      throw new AgentError('mcp_credential_binding_required');
    const proof = saved.proof,
      actual = await options.runtime().getHostMutation({
        expectedStoreId: storeId!,
        subjectId: proof.subjectId,
        commandId: proof.commandId,
      });
    const operation = obj(obj(obj(actual?.safeRequest).mcpSettings).operation);
    if (
      actual?.kind !== 'config.user.write' ||
      actual.scope !== 'user' ||
      actual.state !== 'applied' ||
      actual.originStoreId !== storeId ||
      actual.subjectId !== proof.subjectId ||
      actual.requestDigest !== proof.requestDigest ||
      operation.kind !== 'bind' ||
      operation.serverId !== entry.server.id ||
      operation.expiresAt !== saved.expiresAt ||
      obj(actual.receipt).credentialBindingDigest !== hash(saved)
    )
      throw new AgentError('mcp_source_decision_invalid');
    return saved;
  }
  async function authentication(
    entry: McpPrivateSourceEntry,
    signal = new AbortController().signal,
  ): Promise<Auth> {
    const kind = policy(entry);
    if (kind === 'environment') return { policy: kind, status: 'unknown', loginAllowed: false };
    if (kind === 'none') return { policy: kind, status: 'none', loginAllowed: false };
    if (kind === 'credential') {
      if (!entry.userCredentialBinding)
        return { policy: kind, status: 'missing', loginAllowed: false };
      try {
        const binding = await acceptedCredential(entry);
        const secret = await vault.resolve(binding.vaultRef);
        return { policy: kind, status: secret ? 'present' : 'missing', loginAllowed: false };
      } catch {
        return { policy: kind, status: 'unavailable', loginAllowed: false };
      }
    }
    const scope = userMcpOAuthScope(profile.profileAccessKey, storeId!, entry),
      status = await vault.statusOwned(scope);
    const loginAllowed =
      entry.server.enabled && (kind === 'oauth' || challenges.has(scope.ownerDigest));
    if (status !== 'available') return { policy: kind, status, loginAllowed };
    const provider = connectionProvider({
      vault,
      scope,
      signal,
      assertFresh: () => signal.throwIfAborted(),
      ...(options.oauth?.now ? { now: options.oauth.now } : {}),
    });
    try {
      return {
        policy: kind,
        status: (await provider.getTokenState()).present ? 'present' : 'missing',
        loginAllowed,
      };
    } catch {
      return { policy: kind, status: 'unknown', loginAllowed };
    } finally {
      provider.cancel();
    }
  }
  async function oauth(
    entry: McpPrivateSourceEntry,
    signal: AbortSignal,
    action: 'login' | 'authRefresh' | 'clear' | 'revoke' | 'credential',
    checkRevision?: (revision: string, grantId: string) => void,
  ) {
    const scope = userMcpOAuthScope(profile.profileAccessKey, storeId!, entry);
    const release = await acquireUserMcpOAuth(scope, signal);
    try {
      assertEntry(entry, false, signal);
      const auth = obj(entry.transport?.auth),
        challenge = challenges.get(scope.ownerDigest);
      const session = createMcpOAuthSession({
        vault,
        scope,
        serverUrl: String(entry.transport!.url),
        signal,
        assertFresh: () => assertEntry(entry, false, signal),
        openBrowser: options.oauth?.openBrowser ?? openMcpOAuthBrowser,
        ...(options.oauth?.network ? { network: options.oauth.network } : {}),
        ...(options.oauth?.callbackTimeoutMs
          ? { callbackTimeoutMs: options.oauth.callbackTimeoutMs }
          : {}),
        ...(options.oauth?.now ? { now: options.oauth.now } : {}),
        ...(typeof auth.clientId === 'string' ? { clientId: auth.clientId } : {}),
        ...(typeof auth.clientSecretRef === 'string'
          ? { clientSecretRef: auth.clientSecretRef }
          : {}),
        ...(Array.isArray(auth.scopes)
          ? { scopes: auth.scopes as string[] }
          : challenge?.scopes
            ? { scopes: challenge.scopes }
            : {}),
        ...(challenge?.resourceMetadataUrl
          ? { resourceMetadataUrl: challenge.resourceMetadataUrl }
          : {}),
      });
      if (action === 'login') {
        if (!(await authentication(entry, signal)).loginAllowed)
          throw new AgentError('mcp_oauth_login_unavailable');
        await session.login();
        return null;
      }
      if (action === 'authRefresh') {
        await session.refresh();
        return null;
      }
      if (action === 'clear') {
        await session.clear();
        return null;
      }
      if (action === 'revoke') return session.revoke();
      const current = await session.credential();
      if (!current) throw new McpCredentialUnavailableBeforeRequest();
      checkRevision?.(current.tokenRevision, current.grantId);
      const provider = connectionProvider({
        vault,
        scope,
        signal,
        assertFresh: () => assertEntry(entry, true, signal),
      });
      try {
        const token = await provider.readAccessToken(current.tokenRevision);
        if (!token) throw new McpCredentialUnavailableBeforeRequest();
        return token;
      } finally {
        provider.cancel();
      }
    } finally {
      release();
    }
  }
  async function prepareOAuthRemoval(entry: McpPrivateSourceEntry, signal: AbortSignal) {
    const scope = userMcpOAuthScope(profile.profileAccessKey, storeId!, entry);
    const release = await acquireUserMcpOAuth(scope, signal);
    try {
      assertEntry(entry, false, signal);
      const status = await vault.statusOwned(scope);
      assertEntry(entry, false, signal);
      if (status !== 'available')
        throw new AgentError(
          status === 'locked' ? 'mcp_credential_store_locked' : 'mcp_credential_store_unavailable',
        );
      const present = (await vault.readOwned(scope)) !== null;
      assertEntry(entry, false, signal);
      return {
        release,
        async clear(assertFresh: () => void) {
          if (!present) return;
          await createMcpOAuthSession({
            vault,
            scope,
            serverUrl: String(entry.transport!.url),
            signal,
            assertFresh,
            openBrowser: options.oauth?.openBrowser ?? openMcpOAuthBrowser,
          }).clear();
        },
      };
    } catch (error) {
      release();
      throw error;
    }
  }
  async function stop(serverId: string): Promise<void> {
    const connection = connections.get(serverId);
    if (!connection) {
      if (connectionFacts.get(serverId)?.state === 'outcome_unknown')
        throw new AgentError('mcp_connection_stop_unknown');
      connectionFacts.set(serverId, disconnected());
      return;
    }
    return connections.retire(serverId, connection, async () => {
      const result = await Promise.allSettled([
        connection.owned.stop(),
        connection.active.adapter.close(),
      ]);
      const proof = result[0];
      if (
        proof.status === 'rejected' ||
        result[1].status === 'rejected' ||
        !['stopped', 'already_finished'].includes(proof.value.status)
      ) {
        connection.state = 'outcome_unknown';
        connectionFacts.set(serverId, {
          state: 'outcome_unknown',
          generation: null,
          toolCount: null,
        });
        throw new AgentError('mcp_connection_stop_unknown');
      }
      connectionFacts.set(serverId, disconnected());
    });
  }
  async function readCatalogue(connection: UserMcpConnection, signal: AbortSignal) {
    const id = connection.entry.server.id;
    const { scope } = connection.active;
    await connections.discover(
      id,
      connection,
      async () => {
        if (connection.state === 'ready') await scope.currentTools(signal, true);
        else await scope.snapshotTools();
      },
      () => assertEntry(connection.entry, true, signal),
    );
    updateCatalogue(connection);
  }
  function updateCatalogue(connection: UserMcpConnection) {
    const id = connection.entry.server.id;
    const tools = connection.active.adapter.getToolsMetadata().tools;
    connection.tools = tools;
    connection.generation = ++generation;
    connection.state = 'ready';
    connectionFacts.set(id, {
      state: 'ready',
      generation: connection.generation,
      toolCount: tools.length,
    });
  }
  async function cancelOpening(serverId: string) {
    const attempt = opening.get(serverId);
    if (attempt) {
      attempt.controller.abort();
      await attempt.task.catch(() => {});
    }
  }
  function connect(
    input: UserMcpOperationIdentity,
    record: HostMutationRecord,
    entry: McpPrivateSourceEntry,
    signal?: AbortSignal,
    recovering = false,
  ) {
    const id = entry.server.id;
    const current = opening.get(id);
    if (current) {
      if (!sameEntry(current.entry, entry)) throw new AgentError('mcp_source_conflict');
      return current.task;
    }
    const live = connections.get(id);
    if (live?.state === 'ready' && sameEntry(live.entry, entry)) {
      live.active.assertFresh();
      return Promise.resolve();
    }
    const controller = new AbortController();
    const startSignal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
    if (!live && connectionFacts.get(id)?.state !== 'outcome_unknown')
      connectionFacts.set(id, { state: 'connecting', generation: null, toolCount: null });
    const task = startMcp(startSignal, async () => {
      if (
        record.state === 'applied' &&
        policy(entry) === 'oauth' &&
        (await authentication(entry, startSignal)).status !== 'present'
      ) {
        connectionFacts.set(id, disconnected());
        return;
      }
      await open(input, record, entry, startSignal, recovering);
    })
      .catch((error) => {
        if (!connections.has(id) && connectionFacts.get(id)?.state !== 'outcome_unknown')
          connectionFacts.set(id, { state: 'failed', generation: null, toolCount: null });
        throw error;
      })
      .finally(() => opening.delete(id));
    opening.set(id, { controller, task, entry });
    return task;
  }
  async function open(
    input: UserMcpOperationIdentity,
    record: HostMutationRecord,
    entry: McpPrivateSourceEntry,
    signal: AbortSignal,
    recovering: boolean,
  ) {
    if (
      connections.has(entry.server.id) &&
      connections.get(entry.server.id)!.state === 'disconnected'
    )
      await stop(entry.server.id);
    if (
      connections.has(entry.server.id) ||
      connectionFacts.get(entry.server.id)?.state === 'outcome_unknown'
    )
      throw new AgentError('mcp_connection_exists');
    if (!entry.server.admitted)
      throw new AgentError(entry.server.reason ?? 'mcp_server_not_admitted');
    assertEntry(entry, true, signal);
    const configuration = mcpLaunchTransport(entry, profile.profilePath);
    if (!configuration) throw new AgentError('mcp_transport_unavailable');
    const configDigest = createMcpAdapter({
      id: entry.server.id,
      transport: configuration,
    }).getCatalogue().configDigest;
    const controller = new AbortController(),
      lifetimeSignal = controller.signal;
    const cancelled = () => controller.abort();
    signal.addEventListener('abort', cancelled, { once: true });
    const binding: McpUserTransportBinding = {
      owner: 'user',
      originalStoreId: input.expectedStoreId,
      subjectId: input.subjectId,
      commandId: input.commandId,
      requestDigest: record.requestDigest,
      serverId: entry.server.id,
      scopeId: JSON.stringify(['user', input.expectedStoreId, input.subjectId, entry.server.id]),
      configDigest,
      configuration,
    };
    const admit = async () => {
      const host = await identify(input),
        original = await host.getHostMutation(input);
      if (
        !original ||
        original.requestDigest !== record.requestDigest ||
        !(
          original.state === 'applied' ||
          (record.state === 'pending' && original.state === 'pending')
        )
      )
        throw new AgentError('operation_unverifiable');
      assertEntry(entry, true, lifetimeSignal);
    };
    let credentialCurrent: (() => void) | undefined;
    const assertFresh = () => {
      assertEntry(entry, true, lifetimeSignal);
      credentialCurrent?.();
    };
    let port: McpHostTransportPort<McpUserTransportBinding>;
    let wireFailure: string | undefined;
    let grantId: string | null = null;
    let environmentId: string | null = null;
    if (configuration.type === 'http') {
      const kind = policy(entry);
      let tokenRevision: string | null | undefined;
      const bindRevision = (revision: string | null, grant: string | null = null) => {
        if (tokenRevision !== undefined && tokenRevision !== revision) {
          // The old RPC belongs to the previous private catalogue. Retire it
          // before fetching a new catalogue, without replaying the operation.
          const id = entry.server.id;
          if (connection?.state === 'ready' && connections.get(id) === connection) {
            connection.published = false;
            connection.active.adapter.invalidateCatalogue();
            void stop(id)
              .then(() => (revision === null ? undefined : restore(id)))
              .catch(() => {});
          }
          throw new McpCredentialUnavailableBeforeRequest();
        }
        tokenRevision = revision;
        grantId = grant;
      };
      port = createUserMcpHttpTransportPort({
        ...options.http,
        onPostResult: (code) => {
          wireFailure = code;
        },
        admit,
        assertFresh,
        servers: [
          {
            id: entry.server.id,
            url: configuration.url,
            ...mcpHttpHeaders(entry.transport!, options.environment, (headers) => {
              const digest = hash(headers);
              if (environmentId && environmentId !== digest)
                throw new McpCredentialUnavailableBeforeRequest();
              environmentId = digest;
            }),
            ...(kind === 'none' || kind === 'environment'
              ? {}
              : {
                  managementCredential: async () => {
                    await admit();
                    if (kind === 'credential') {
                      const binding = await acceptedCredential(entry);
                      return vault.resolve(binding.vaultRef);
                    }
                    const auth = await authentication(entry, lifetimeSignal);
                    if (auth.status !== 'present') {
                      bindRevision(null);
                      if (kind === 'oauth') throw new McpCredentialUnavailableBeforeRequest();
                      return null;
                    }
                    const token = await oauth(entry, lifetimeSignal, 'credential', bindRevision);
                    if (!credentialCurrent) {
                      const scope = userMcpOAuthScope(profile.profileAccessKey, storeId!, entry);
                      credentialCurrent = await vault.withOwnedValue(scope, (_, check) => check);
                    }
                    return token;
                  },
                }),
            ...(kind === 'oauth' || kind === 'auto'
              ? {
                  onUnauthorized: (_binding, challenge) => {
                    assertFresh();
                    const scope = userMcpOAuthScope(profile.profileAccessKey, storeId!, entry);
                    challenges.set(scope.ownerDigest, {
                      ...(challenge.resourceMetadataUrl
                        ? { resourceMetadataUrl: challenge.resourceMetadataUrl }
                        : {}),
                      ...(challenge.scopes ? { scopes: challenge.scopes } : {}),
                    });
                  },
                }
              : {}),
          },
        ],
      });
    } else {
      if (!options.stdio) throw new AgentError('mcp_stdio_asset_unavailable');
      port = createUserMcpStdioTransportPort({
        ...options.stdio,
        controlBase: options.stdio.controlBase ?? profile.coordinationPath,
        servers: [
          {
            id: entry.server.id,
            configuration: {
              ...configuration,
              args: [...configuration.args],
              env: { ...configuration.env },
            },
            environment: mcpStdioEnvironment(entry.transport!, options.environment, (values) => {
              environmentId = hash(values);
            }),
          },
        ],
        allowedEnvNames: Object.keys(configuration.env),
        admit,
        assertFresh,
      });
    }
    connectionFacts.set(entry.server.id, {
      state: 'connecting',
      generation: null,
      toolCount: null,
    });
    let owned: Owned | undefined, connection: UserMcpConnection | undefined;
    try {
      const businessTransport = authorizeMcpBusinessTransport(binding);
      owned = await port.open(binding, { signal: lifetimeSignal });
      const channel = owned;
      const identity = randomUUID();
      const adapter = createMcpAdapter({
        id: entry.server.id,
        transport: configuration,
        businessTransport,
        shared: true,
        skillDiscovery: true,
        assertFresh,
        admitToolCall: async () => {
          if (!connection?.published || connection.state !== 'ready')
            throw new AgentError('mcp_source_decision_invalid');
          await admit();
        },
        ...(configuration.type === 'stdio' ? { initializeTimeoutMs: 60000 } : {}),
        limits: { maxPages: 64, maxItems: 4096, maxFrameBytes: 8 * 1024 * 1024 },
        createTransport: async () => {
          assertFresh();
          return channel.transport;
        },
      });
      connection = {
        active: {
          serverId: entry.server.id,
          label: entry.server.name,
          sourceAuthorized: true,
          identity,
          adapter,
          scope: adapter.scope(identity),
          assertFresh,
        },
        published: false,
        owned,
        controller,
        configuration,
        entry,
        generation: 0,
        tools: [],
        state: 'connecting',
        commandId: input.commandId,
        subjectId: input.subjectId,
        requestDigest: record.requestDigest,
      };
      connections.publish(entry.server.id, connection);
      await readCatalogue(connection, signal);
      connection.assertCredential = credentialCurrent;
      connection.active.authorizationId = hash([
        binding.scopeId,
        sourceDecision(entry).digest,
        configDigest,
        entry.userCredentialBinding ?? null,
        grantId,
        environmentId,
      ]);
      connection.published = record.state === 'applied';
      const readyAt = performance.now();
      const live = connection;
      void owned.stopped
        .then((proof) => {
          const id = entry.server.id;
          if (connections.get(id) !== live) return;
          live.state = proof.supervision === 'ended' ? 'disconnected' : 'outcome_unknown';
          connectionFacts.set(id, { state: live.state, generation: null, toolCount: null });
          if (live.state === 'disconnected' && live.published)
            retryEndedMcp(lifetimeSignal, recovering, readyAt, () => restore(id, live));
        })
        .catch(() => {
          if (connections.get(entry.server.id) === live) {
            live.state = 'outcome_unknown';
            connectionFacts.set(entry.server.id, {
              state: 'outcome_unknown',
              generation: null,
              toolCount: null,
            });
          }
        });
    } catch (error) {
      if (connection) await stop(entry.server.id);
      else if (owned && !['stopped', 'already_finished'].includes((await owned.stop()).status))
        throw new AgentError('mcp_connection_stop_unknown');
      connectionFacts.set(entry.server.id, { state: 'failed', generation: null, toolCount: null });
      if (wireFailure && !signal.aborted) throw new AgentError(wireFailure);
      throw error;
    } finally {
      signal.removeEventListener('abort', cancelled);
    }
  }
  function publicResult(record: HostMutationRecord, orphan = false): UserMcpOperationResult {
    const request = obj(obj(record.safeRequest).mcpSettings);
    if (
      record.kind !== 'config.user.write' ||
      record.scope !== 'user' ||
      typeof request.expectedReadSet !== 'string'
    )
      throw new AgentError('mcp_operation_not_found');
    const receipt =
      record.state === 'pending'
        ? emptyReceipt()
        : Object.fromEntries(
            [
              'code',
              'cancelled',
              'configuration',
              'authentication',
              'connection',
              'revocation',
            ].map((field) => [field, obj(record.receipt)[field]]),
          );
    return UserMcpOperationResultSchema.parse({
      scope: 'user',
      storeId: record.originStoreId,
      commandId: record.id,
      expectedReadSet: request.expectedReadSet,
      operation: request.operation,
      state: orphan ? 'outcome_unknown' : record.state,
      receipt: orphan
        ? {
            ...emptyReceipt(),
            configuration: ['add', 'remove', 'enabled', 'bind', 'clear', 'revoke'].includes(
              String(obj(request.operation).kind),
            )
              ? 'outcome_unknown'
              : 'unchanged',
            code: 'mcp_operation_owner_unavailable',
          }
        : receipt,
    });
  }
  async function lookup(input: UserMcpOperationIdentity) {
    const host = await identify(input, true),
      record = await host.getHostMutation(input);
    if (!record) throw new AgentError('mcp_operation_not_found');
    return publicResult(record, record.state === 'pending' && !tasks.has(key(input)));
  }
  async function perform(
    input: UserMcpSettingsInput,
    record: HostMutationRecord,
    controller: AbortController,
  ) {
    const receipt = emptyReceipt(),
      signal = controller.signal;
    let credentialBindingDigest: string | undefined;
    let decision: ReturnType<typeof sourceDecision> | undefined;
    let state: UserMcpOperationResult['state'] = 'applied';
    try {
      if (input.operation.kind === 'disconnect') {
        const serverId = input.operation.serverId;
        signal.throwIfAborted();
        if (!connections.has(serverId) && !connectionFacts.has(serverId) && !opening.has(serverId))
          throw new AgentError('mcp_connection_unavailable');
        // The stop intent is already durable. Invalidate dispatch now, before
        // joining any earlier settings operation that may still be settling.
        connections.get(serverId)?.controller.abort();
        const originalTasks = [...tasks.entries()]
          .filter(
            ([taskKey, task]) =>
              taskKey !== key(input) && task.serverId === serverId && task.kind !== 'disconnect',
          )
          .map(([, task]) => task);
        for (const task of originalTasks) task.controller.abort();
        await cancelOpening(serverId);
        await Promise.all(originalTasks.map((task) => task.done));
        await stop(serverId);
        receipt.connection = connectionFacts.get(serverId) ?? disconnected();
      } else {
        const observed = observe();
        if (observed.readSet !== input.expectedReadSet)
          throw new AgentError('configuration_read_set_conflict');
        signal.throwIfAborted();
        const op = input.operation,
          entry =
            'serverId' in op
              ? observed.state.entries.find((row) => row.server.id === op.serverId)
              : undefined;
        if (op.kind !== 'add' && !entry) throw new AgentError('mcp_source_entry_conflict');
        if (op.kind === 'add') {
          const written = writeMcpSourceEntry({
            ...observed.source,
            expectedReadSet: observed.state.readSet,
            operationId: input.commandId,
            allowResolvedCommandTarget: true,
            mutation: {
              ...op,
              entry: resolveMcpLaunchEntry(op.entry, options.environment),
              scope: 'user',
            },
            validatePublication: () => {
              signal.throwIfAborted();
              if (observe().readSet !== input.expectedReadSet)
                throw new AgentError('configuration_read_set_conflict');
            },
          });
          receipt.configuration = 'published';
          const added = observe().state.entries.find(
            (row) => row.server.id === written.target.serverId,
          );
          if (!added || added.server.rawEntryDigest !== written.target.rawEntryDigest)
            throw new AgentError('mcp_source_conflict');
          decision = sourceDecision(added);
        } else if (op.kind === 'remove' || op.kind === 'enabled') {
          if (op.kind !== 'enabled' || !op.enabled || preview()?.name !== entry!.server.name) {
            await cancelOpening(entry!.server.id);
            await stop(entry!.server.id);
          }
          if (op.kind === 'remove' || (op.enabled && !entry!.server.enabled)) {
            const cleanup =
              op.kind === 'remove' && ['oauth', 'auto'].includes(policy(entry!))
                ? await prepareOAuthRemoval(entry!, signal)
                : undefined;
            try {
              const written = writeMcpSourceEntry({
                ...observed.source,
                expectedReadSet: observed.state.readSet,
                operationId: input.commandId,
                mutation:
                  op.kind === 'remove'
                    ? {
                        kind: 'remove',
                        scope: 'user',
                        serverId: op.serverId,
                        expectedRawEntryDigest: entry!.server.rawEntryDigest,
                      }
                    : {
                        kind: 'enabled',
                        scope: 'user',
                        serverId: op.serverId,
                        expectedRawEntryDigest: entry!.server.rawEntryDigest,
                        enabled: op.enabled,
                      },
                validatePublication: () => {
                  signal.throwIfAborted();
                  if (observe().readSet !== input.expectedReadSet)
                    throw new AgentError('configuration_read_set_conflict');
                },
              });
              receipt.configuration = 'published';
              try {
                await cleanup?.clear(() => {
                  signal.throwIfAborted();
                  if (closed) throw new AgentError('mcp_settings_unavailable');
                  const current = observe();
                  if (
                    current.user.etag !== observed.user.etag ||
                    hash(current.state.readSet) !==
                      hash({
                        ...observed.state.readSet,
                        user: { ...observed.state.readSet.user, etag: written.newEtag },
                      })
                  )
                    throw new AgentError('mcp_source_conflict');
                });
              } catch (error) {
                throw new AgentError(
                  safeCode(error).endsWith('_unknown')
                    ? 'mcp_source_removed_credential_cleanup_unknown'
                    : 'mcp_source_removed_credential_cleanup_failed',
                );
              }
            } finally {
              cleanup?.release();
            }
          }
          if (op.kind === 'enabled') {
            const current = observe();
            const next = resourceSelectionEdit(
              'mcp',
              current.selection,
              entry!.server.name,
              op.enabled,
              'global:' + entry!.server.name,
            );
            updateConfigurationFile({
              path: options.userConfigurationPath,
              windowsPathPolicy: 'private',
              ifMatch: observed.user.etag,
              operations: [next],
              validatePublication: () => {
                signal.throwIfAborted();
                if (hash(readMcpSources(current.source).readSet) !== hash(current.state.readSet))
                  throw new AgentError('mcp_source_conflict');
              },
            });
            receipt.configuration = 'published';
            if (op.enabled) {
              const enabled = current.state.entries.find((row) => row.server.id === op.serverId);
              if (
                !enabled ||
                hash(obj(enabled.raw)) !==
                  hash(
                    entry!.server.enabled ? obj(entry!.raw) : { ...obj(entry!.raw), enabled: true },
                  )
              )
                throw new AgentError('mcp_source_conflict');
              decision = sourceDecision(enabled);
            }
          }
          receipt.connection = connectionFacts.get(entry!.server.id) ?? disconnected();
        } else if (op.kind === 'connect') await connect(input, record, entry!, signal);
        else if (op.kind === 'reconnect') {
          await cancelOpening(op.serverId);
          await stop(op.serverId);
          await connect(input, record, entry!, signal);
        } else if (op.kind === 'refresh') {
          const connection = connections.get(op.serverId);
          if (connection?.state !== 'ready') throw new AgentError('mcp_connection_unavailable');
          await readCatalogue(connection, signal);
        } else if (
          op.kind === 'bind' ||
          ((op.kind === 'clear' || op.kind === 'revoke') && policy(entry!) === 'credential')
        ) {
          await cancelOpening(entry!.server.id);
          await stop(entry!.server.id);
          const auth = obj(entry!.transport?.auth),
            binding = userMcpSourceBinding(observed.source, entry!);
          if (
            !binding ||
            auth.type !== 'credential' ||
            typeof auth.credentialRef !== 'string' ||
            typeof auth.profile !== 'string'
          )
            throw new AgentError('mcp_credential_binding_required');
          if (op.kind === 'bind') {
            if (op.expiresAt <= Date.now()) throw new AgentError('mcp_credential_binding_expired');
            await vault.resolve(auth.credentialRef);
          }
          const current = observe();
          if (current.readSet !== input.expectedReadSet)
            throw new AgentError('configuration_read_set_conflict');
          const value = {
            ...binding,
            kind: 'mcp_user_credential_binding' as const,
            authProfile: auth.profile,
            purpose: 'mcp.http' as const,
            vaultRef: auth.credentialRef,
            expiresAt: op.kind === 'bind' ? op.expiresAt : Date.now(),
            revoked: op.kind !== 'bind',
            proof: {
              kind: 'host_mutation' as const,
              storeId: input.expectedStoreId,
              subjectId: input.subjectId,
              commandId: input.commandId,
              requestDigest: record.requestDigest,
              recordedAt: Date.now(),
            },
          };
          writeUserMcpSourceCredentialBinding({
            ...current.source,
            expectedReadSet: current.state.readSet,
            value,
            validateUserDecision: (proof) =>
              !signal.aborted &&
              proof.commandId === record.id &&
              proof.requestDigest === record.requestDigest &&
              observe().readSet === input.expectedReadSet,
          });
          credentialBindingDigest = hash(value);
          receipt.configuration = 'published';
          if (op.kind === 'revoke') {
            await vault.revoke(auth.credentialRef);
            receipt.revocation = 'completed';
          }
        } else if (op.kind !== 'authStatus') {
          if (!['oauth', 'auto'].includes(policy(entry!)))
            throw new AgentError('mcp_oauth_not_available');
          if (
            op.kind === 'clear' ||
            op.kind === 'revoke' ||
            op.kind === 'login' ||
            op.kind === 'authRefresh'
          ) {
            await cancelOpening(entry!.server.id);
            await stop(entry!.server.id);
            const result = await oauth(entry!, signal, op.kind);
            if (op.kind === 'revoke') receipt.revocation = result as 'completed' | 'not_supported';
          }
        }
        if (entry) {
          if (op.kind === 'connect' || op.kind === 'reconnect') decision = sourceDecision(entry);
          const current = observe().state.entries.find((row) => row.server.id === entry.server.id);
          if (current)
            receipt.authentication =
              op.kind === 'bind'
                ? { policy: 'credential', status: 'present', loginAllowed: false }
                : await authentication(current, signal);
          receipt.connection = connectionFacts.get(entry.server.id) ?? disconnected();
        }
      }
    } catch (error) {
      const code = safeCode(
        error,
        signal.aborted ? 'mcp_operation_cancelled' : 'mcp_settings_unavailable',
      );
      const unknown =
        code.endsWith('_unknown') ||
        code === 'configuration_publication_uncertain' ||
        receipt.configuration === 'published';
      state = unknown ? 'outcome_unknown' : 'failed';
      receipt.code = code;
      receipt.cancelled = signal.aborted;
      if (code.includes('publication') || code === 'configuration_publication_uncertain')
        receipt.configuration = 'outcome_unknown';
    }
    try {
      const finished = await options.runtime().finishHostMutation({
        ...input,
        requestDigest: record.requestDigest,
        state,
        receipt: {
          ...receipt,
          ...(credentialBindingDigest ? { credentialBindingDigest } : {}),
          ...(decision && state === 'applied' ? { sourceDecision: decision } : {}),
        } as unknown as Json,
      });
      if (finished.state === 'applied') {
        const op = input.operation;
        if (op.kind === 'connect' || op.kind === 'reconnect') {
          const live = connections.get(op.serverId);
          if (live && live.commandId === input.commandId) live.published = true;
        } else if (decision) {
          void resume(finished).catch(() => {});
        } else if (op.kind === 'bind' || op.kind === 'login' || op.kind === 'authRefresh') {
          await restore(op.serverId).catch(() => {
            connectionFacts.set(op.serverId, {
              state: 'failed',
              generation: null,
              toolCount: null,
            });
          });
        }
      }
    } catch {
      // Publication uncertainty never leaves a newly established catalogue owner running
      // after its original durable completion could not be observed.
      if (
        'serverId' in input.operation &&
        connections.get(input.operation.serverId)?.commandId === input.commandId
      ) {
        try {
          await stop(input.operation.serverId);
        } catch {
          /* Keep the exact unknown owner retained. */
        }
      }
    }
  }
  async function resume(record: HostMutationRecord, observed = observe(), recovering = false) {
    const proof = obj(obj(record.receipt).sourceDecision);
    const entry = observed.state.entries.find((row) => row.server.id === proof.serverId);
    if (
      !entry?.server.admitted ||
      !selected(observed, entry) ||
      sourceDecision(entry).digest !== proof.digest ||
      pendingSources.has(entry.server.name)
    )
      return;
    const id = entry.server.id;
    if (
      closed ||
      [...tasks.values()].some(
        (task) =>
          task.serverId === id && ['disconnect', 'remove', 'clear', 'revoke'].includes(task.kind),
      )
    )
      return;
    await connect(
      { expectedStoreId: record.originStoreId, subjectId: record.subjectId, commandId: record.id },
      record,
      entry,
      undefined,
      recovering,
    );
  }
  async function restore(only?: string, previous?: UserMcpConnection) {
    const records = await options
      .runtime()
      .readUserMcpDecisions({ expectedStoreId: storeId!, subjectId: subjectId! });
    if (
      previous &&
      (previous.controller.signal.aborted || connections.get(previous.entry.server.id) !== previous)
    )
      return;
    const observed = observe();
    const openingAll = Promise.allSettled(
      records
        .filter((record) => !only || obj(obj(record.receipt).sourceDecision).serverId === only)
        .map((record) => resume(record, observed, !!previous)),
    );
    if (!only) await openingAll;
  }
  return {
    async start(expectedStoreId) {
      if (!subjectId) return;
      await identify({ expectedStoreId, subjectId });
      await restore();
    },
    selected(expectedStoreId, ids, consumer, selection) {
      if (closed || storeId !== expectedStoreId || consumer !== subjectId) return [];
      // One synchronous selection sees one source snapshot. RPC admission
      // still observes the current source after every wait.
      let snapshot: ReturnType<typeof observe> | undefined;
      return ids.flatMap((id) => {
        const live = connections.get(id),
          current = selection.get(id);
        if (
          !live?.published ||
          live.state !== 'ready' ||
          pendingSources.has(live.entry.server.name) ||
          current?.rawEntryDigest !== live.entry.server.rawEntryDigest ||
          current.configDigest !== live.active.adapter.getCatalogue().configDigest
        )
          return [];
        try {
          snapshot ??= observe();
          assertEntry(live.entry, true, live.controller.signal, snapshot);
          live.assertCredential?.();
          return live.active.adapter.isConnected() ? [live.active] : [];
        } catch {
          return [];
        }
      });
    },
    async withPendingSource(identity, source, work) {
      await identify(identity);
      if (pendingSources.has(source.name)) throw new AgentError('mcp_operation_busy');
      pendingSources.set(source.name, source);
      try {
        await previews.run(source, async () => {
          const entry = observe().state.entries.find((item) => item.server.name === source.name);
          if (!entry?.server.admitted || connections.has(entry.server.id))
            throw new AgentError('mcp_source_conflict');
          try {
            await work(entry.server.id);
          } catch (error) {
            if (connections.has(entry.server.id)) await stop(entry.server.id);
            throw error;
          }
        });
      } finally {
        pendingSources.delete(source.name);
      }
    },
    async read(input) {
      await identify(input);
      try {
        const observed = observe(),
          sources: UserMcpSettingsView['sources'] = [];
        for (const entry of observed.state.entries) {
          const diagnostics = entry.server.reason ? [entry.server.reason] : [];
          const live = connections.get(entry.server.id);
          const stale = live && (!sameEntry(live.entry, entry) || !active(observed, entry));
          if (stale) diagnostics.push('mcp_source_conflict');
          else if (live?.state === 'ready') {
            const metadata = live.active.adapter.getToolsMetadata();
            if (metadata.available && live.tools !== metadata.tools) updateCatalogue(live);
          }
          if (entry.server.transport === 'stdio' && !options.stdio)
            diagnostics.push('mcp_stdio_asset_unavailable');
          sources.push({
            id: entry.server.id,
            name: entry.server.name,
            transport: entry.server.transport,
            address:
              typeof entry.transport?.url === 'string'
                ? entry.transport.url
                : typeof entry.transport?.command === 'string'
                  ? entry.transport.command
                  : null,
            enabled: selected(observed, entry),
            configured: true,
            diagnostics,
            authentication: await authentication(entry),
            connection: stale
              ? { state: 'failed', generation: null, toolCount: null }
              : (connectionFacts.get(entry.server.id) ?? disconnected()),
          });
        }
        sources.push(
          ...heldSources(new Set(observed.state.entries.map((entry) => entry.server.id))),
        );
        return UserMcpSettingsViewSchema.parse({
          scope: 'user',
          storeId: input.expectedStoreId,
          readSet: observed.readSet,
          sources,
          errors: [
            observed.state.registry.errors.user,
            observed.state.registry.errors.binding,
          ].filter(Boolean),
        });
      } catch (error) {
        return {
          scope: 'user',
          storeId: input.expectedStoreId,
          readSet: cleanupReadSet(),
          sources: heldSources(new Set()),
          errors: [safeCode(error)],
        };
      }
    },
    async mutate(input) {
      const host = await identify(input);
      const operation = UserMcpSettingsOperationSchema.parse(input.operation);
      if (!/^[a-f0-9]{64}$/.test(input.expectedReadSet))
        throw new AgentError('invalid_host_mutation');
      if (operation.kind === 'add')
        validateMcpSourceEntry(operation.entry, { allowLaunchNames: true });
      input = { ...input, operation };
      const requestDigest = hash({
        domain: 'kite-user-mcp-settings-v1',
        storeId: input.expectedStoreId,
        subjectId: input.subjectId,
        commandId: input.commandId,
        expectedReadSet: input.expectedReadSet,
        operation,
      });
      const accepted = await host.beginHostMutation({
        ...input,
        kind: 'config.user.write',
        scope: 'user',
        requestDigest,
        safeRequest: {
          scope: 'user',
          ifMatch: input.expectedReadSet,
          operationCount: 1,
          mcpSettings: { expectedReadSet: input.expectedReadSet, operation },
        },
      });
      if (!accepted.created)
        return publicResult(
          accepted.record,
          accepted.record.state === 'pending' && !tasks.has(key(input)),
        );
      const controller = new AbortController(),
        taskKey = key(input),
        server =
          operation.kind === 'add' ? fileServerId(operation.name, 'user') : operation.serverId;
      const entry = {
        controller,
        done: Promise.resolve(),
        kind: operation.kind,
        serverId: server,
      };
      tasks.set(taskKey, entry);
      entry.done = Promise.resolve()
        .then(async () => {
          try {
            if (
              [...tasks.entries()].some(
                ([otherKey, task]) =>
                  otherKey !== taskKey &&
                  task.serverId === server &&
                  (operation.kind !== 'disconnect' || task.kind === 'disconnect'),
              )
            ) {
              await host.finishHostMutation({
                ...input,
                requestDigest,
                state: 'failed',
                receipt: { ...emptyReceipt(), code: 'mcp_operation_busy' },
              });
            } else await perform(input, accepted.record, controller);
          } finally {
            tasks.delete(taskKey);
          }
        })
        .catch(() => {
          tasks.delete(taskKey);
        });
      if (['add', 'remove', 'enabled', 'bind', 'authStatus'].includes(operation.kind)) {
        await entry.done;
        return lookup(input);
      }
      return publicResult(accepted.record);
    },
    lookup,
    async cancel(input) {
      await identify(input, true);
      const task = tasks.get(key(input));
      if (task) {
        task.controller.abort();
        await task.done;
      }
      return lookup(input);
    },
    async tools(input) {
      await identify(input);
      const connection = connections.get(input.serverId);
      if (connection?.state !== 'ready' || connection.generation !== input.generation)
        throw new AgentError('mcp_tools_snapshot_stale');
      connection.active.assertFresh();
      if (input.afterIndex === undefined) await connection.active.scope.currentTools();
      const metadata = connection.active.adapter.getToolsMetadata();
      if (!metadata.available) throw new AgentError('mcp_tools_snapshot_stale');
      if (connection.tools !== metadata.tools) updateCatalogue(connection);
      if (connection.generation !== input.generation)
        throw new AgentError('mcp_tools_snapshot_stale');
      const after = input.afterIndex === undefined ? 0 : input.afterIndex + 1;
      if (!Number.isSafeInteger(after) || after < 0 || after > connection.tools.length)
        throw new AgentError('mcp_tools_cursor_invalid');
      const entries: UserMcpToolsPage['entries'] = [];
      let bytes = 0,
        index = after;
      for (; index < connection.tools.length && entries.length < 32; index++) {
        const { descriptor, definitionId, definitionVersion } = connection.tools[index]!,
          size = Buffer.byteLength(JSON.stringify(descriptor));
        if (size > 1024 * 1024) throw new AgentError('mcp_tools_metadata_limit');
        if (entries.length && bytes + size > 1024 * 1024) break;
        entries.push({
          index,
          definitionId,
          definitionVersion,
          descriptor: descriptor as Json,
        });
        bytes += size;
      }
      return UserMcpToolsPageSchema.parse({
        scope: 'user',
        storeId: input.expectedStoreId,
        serverId: input.serverId,
        generation: input.generation,
        entries,
        nextAfterIndex: index < connection.tools.length ? index - 1 : null,
        complete: index === connection.tools.length,
      });
    },
    close() {
      if (closeTask) return closeTask;
      closeTask = (async () => {
        closed = true;
        for (const task of tasks.values()) task.controller.abort();
        await Promise.all([...opening.keys()].map(cancelOpening));
        await Promise.all([...tasks.values()].map((task) => task.done));
        const result = await Promise.allSettled([...connections.keys()].map(stop));
        if (result.some((row) => row.status === 'rejected'))
          throw new AgentError('mcp_connection_stop_unknown');
      })();
      return closeTask;
    },
  };
}
