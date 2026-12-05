import { createHash, randomUUID } from 'node:crypto';
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  realpathSync,
} from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AgentError, type AgentRuntime } from '@kite-ai/agent';
import {
  ConfigurationError,
  type createCredentialVault,
  deriveMcpSourceReadSet,
  type ManagedPluginMcpSource,
  type McpSourceApproval,
  type McpSourceCredentialBinding,
  type McpSourceDecisionProof,
  type McpSourceOptions,
  type McpSourceReadSet,
  type McpSourceScope,
  type McpSourceServer,
  mcpCanonical,
  type NamedConfiguration,
  type OwnedCredentialScope,
  readMcpSources,
  registryApplicationStageVariable,
  writeMcpSourceMetadata,
} from '@kite-ai/agent/config';
import type {
  ActionContext,
  AuthorizationRequest,
  Extension,
  Json,
  ReadContext,
  ToolContext,
  ToolResult,
} from '@kite-ai/agent/extensions';
import {
  createMcpAdapter,
  createMcpCredentialBroker,
  createMcpOAuthProvider,
  createMcpStdioTransportPort,
  McpAdapterError,
  type McpCredentialIdentity,
  type McpLifecycleTransportPort,
  type McpOAuthVault,
  type McpScopedSourcePort,
  type McpScopedSourceResolution,
  type McpStdioPortOptions,
  type McpTransportConfiguration,
  mcpSourceConnectionJobId,
  registryLocalStartupFailure,
} from '@kite-ai/agent/mcp';
import { createMcpSourceCapabilityDescription } from '@kite-ai/agent/permissions';
import type { ProfileSelection } from '@kite-ai/agent/profile';
import type { WorkspaceSerialLocks } from '@kite-ai/agent/resources';
import type { ContextSources } from '@kite-ai/agent/sources';
import type {
  CommandRecord,
  ExecutionRecord,
  RunRecord,
  SessionRecord,
  WorkspaceRecord,
} from '@kite-ai/agent/storage';
import type { PluginConnectionCheck } from './agent-plugin-store';
import { readHostState } from './host-read';
import {
  conversationMcpRegistrationConflict,
  prepareConversationMcpRegistration,
  type RegistrationQuestion,
} from './mcp-conversation-registration';
import { createMcpHttpTransportPort, type McpHttpPortOptions } from './mcp-http-port';
import {
  type McpEnvironmentReader,
  mcpHttpHeaders,
  mcpStdioEnvironment,
} from './mcp-launch-configuration';
import { createMcpOAuthActions, type McpOAuthTarget } from './mcp-oauth-actions';
import { openMcpOAuthBrowser } from './mcp-oauth-browser';
import {
  createMcpOAuthSession,
  McpOAuthSessionError,
  type McpOAuthSessionOptions,
} from './mcp-oauth-session';
import { createMcpSourceEntryMutations } from './mcp-source-entry-mutations';
import { createMcpSourceResultQuery } from './mcp-source-result';
import {
  createRegistryMcpCredentials,
  type RegistryMcpCredentialLookup,
  type RegistryMcpCredentialPort,
} from './registry-mcp-credentials';
import {
  createRegistryPackageConfiguration,
  type RegistryPackageConfigurationPort,
  type RegistryPackageConfigurationTarget,
} from './registry-mcp-package-config';
import {
  createRegistryPackageEnvironment,
  type RegistryEnvironmentHead,
  type RegistryEnvironmentTarget,
} from './registry-package-environment';
import type { RegistryPythonPort, RegistryRuntime } from './registry-python-runtime';
import { acquireUserMcpOAuth, userMcpOAuthScope } from './user-mcp-credentials';

export const mcpSourcesExtensionId = 'builtin.mcp.sources';
export const mcpSourceRegistrationToolId = 'mcp.source.register';
export const mcpSourcesDirectoryToolId = 'mcp.sources.list';
const hash = (value: unknown) => createHash('sha256').update(mcpCanonical(value)).digest('hex');
const object = (value: unknown): Record<string, Json> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, Json>)
    : {};
function seal<T>(value: T): T {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) seal(child);
    Object.freeze(value);
  }
  return value;
}
type Host = Pick<
  AgentRuntime,
  | 'submitCommand'
  | 'invokeActionFromTool'
  | 'getMetadata'
  | 'getSession'
  | 'getWorkspace'
  | 'getExecution'
  | 'getRun'
  | 'getView'
  | 'getCommand'
  | 'getInteraction'
  | 'beginHostMutation'
  | 'finishHostMutation'
  | 'getHostMutation'
>;
export interface McpSourceSelectionInput {
  present: boolean;
  configurations: readonly NamedConfiguration[];
  /** Only trusted user configuration supplies these default exclusions, never project authority. */
  disabledUserServerIds?: readonly string[];
  toolIds?: readonly string[];
}
export interface McpSourceCapture {
  version: 1;
  scope: McpSourceScope;
  scopeDigest: string;
  readSet: McpSourceReadSet;
  registryRevision: string;
  servers: readonly (McpSourceServer & { configDigest: string | null })[];
}
export interface McpSelectedSourceSnapshot {
  version: 1;
  scope: McpSourceScope;
  scopeDigest: string;
  selection: { present: boolean; serverIds: readonly string[] };
  servers: McpSourceCapture['servers'];
  /** No selected source means ordinary cold recovery does not depend on raw MCP files. */
  readSet: McpSourceReadSet | null;
  inheritance?: McpChildSourceInheritance;
}
export interface McpChildSourceInheritance {
  version: 1;
  parentExecutionId: string;
  parentExecutionDigest: string;
  parentRunId: string | null;
  parentSessionId: string;
  rootSessionId: string;
  rootWorkCommandId: string;
  rootWorkSeq: string;
  parentSnapshotDigest: string;
  parentSnapshot: McpSelectedSourceSnapshot;
}
export interface McpChildSourceInput {
  parentExecution: ExecutionRecord;
  parentRun: RunRecord | null;
  parentSession: SessionRecord;
  workspace: WorkspaceRecord;
  command: CommandRecord;
}
/** The public default role wrapper has one fixed payload layer. Never walk arbitrary
 * configuration-shaped input or accept a competing flattened MCP marker.
 */
function selectedSourceSnapshot(configuration: unknown): McpSelectedSourceSnapshot | undefined {
  const snapshot = object(object(configuration).snapshot);
  if (
    ['roleId', 'roleVersion', 'roleModelId', 'roleToolIds'].some((key) =>
      Object.hasOwn(snapshot, key),
    )
  ) {
    if (
      Object.keys(snapshot).some(
        (key) =>
          ![
            'skillSelection',
            'roleId',
            'roleVersion',
            'roleModelId',
            'roleToolIds',
            'configuration',
          ].includes(key),
      ) ||
      typeof snapshot.roleId !== 'string' ||
      !snapshot.roleId ||
      typeof snapshot.roleVersion !== 'string' ||
      !snapshot.roleVersion ||
      (snapshot.roleModelId !== null && typeof snapshot.roleModelId !== 'string') ||
      (snapshot.roleToolIds !== null &&
        (!Array.isArray(snapshot.roleToolIds) ||
          snapshot.roleToolIds.some((id) => typeof id !== 'string'))) ||
      !snapshot.configuration ||
      typeof snapshot.configuration !== 'object' ||
      Array.isArray(snapshot.configuration)
    )
      throw new McpAdapterError('mcp_source_capture_unavailable');
    return object(object(snapshot.configuration).mcp).sources as unknown as
      | McpSelectedSourceSnapshot
      | undefined;
  }
  return object(snapshot.mcp).sources as unknown as McpSelectedSourceSnapshot | undefined;
}
export interface McpSourceConfigurationOptions {
  /** Actual HTTP observer identity supplied only by trusted composition. */
  observerSubjectId?: string;
  profile: ProfileSelection;
  runtime: () => Host;
  credentialVault: { resolve(ref: string): Promise<string> } & Partial<
    McpOAuthVault & Pick<ReturnType<typeof createCredentialVault>, 'withOwnedValue' | 'removeOwned'>
  >;
  variables?: () => Readonly<Record<string, string>>;
  environment?: McpEnvironmentReader;
  /** Current general JSONC overlay; absent defaults to enabled raw source set, empty selects none. */
  selection?: (scope: Readonly<McpSourceScope>, workspacePath: string) => McpSourceSelectionInput;
  programmaticServerIds?: readonly string[];
  /** Only enabled exact installed package entries for this real Workspace. */
  pluginMcpSources?: (workspaceId: string) => readonly ManagedPluginMcpSource[];
  registryPluginCredential?: RegistryMcpCredentialLookup;
  registryPackageConfiguration?: (
    workspaceId: string,
    pluginId: string,
    serverId: string,
  ) => RegistryPackageConfigurationTarget | undefined;
  writeRegistryPackageConfiguration?: (
    workspaceId: string,
    pluginId: string,
    serverId: string,
    expectedSourceRevision: string,
    values: Readonly<Record<string, string>>,
  ) => RegistryPackageConfigurationTarget;
  publishRegistryPackageEnvironment?: (
    workspaceId: string,
    pluginId: string,
    serverId: string,
    revision: string,
    head: RegistryEnvironmentHead,
  ) => RegistryPackageConfigurationTarget;
  registryPackageEnvironment?: (
    workspaceId: string,
    pluginId: string,
    serverId: string,
    revision: string,
  ) => RegistryEnvironmentTarget | undefined;
  registryRuntime?: RegistryRuntime;
  registryPluginPythonRevision?: ReturnType<
    typeof import('./agent-plugin-store').createAgentPluginStore
  >['registryPythonRevision'];
  preparePluginStdio?: ReturnType<
    typeof import('./agent-plugin-store').createAgentPluginStore
  >['prepareStdio'];
  isRegistryStdioSource?: ReturnType<
    typeof import('./agent-plugin-store').createAgentPluginStore
  >['isRegistryStdioSource'];
  pluginConnectionChecks?: Pick<
    ReturnType<typeof import('./agent-plugin-store').createAgentPluginStore>,
    'readConnectionCheck' | 'recordConnectionCheck'
  >;
  http?: Pick<
    McpHttpPortOptions,
    'resolveAddresses' | 'allowLoopbackForTests' | 'trustedTestCertificate' | 'limits'
  >;
  /** Trusted packaged manifest assets supplied by the host; never source fallback. */
  stdio?: Pick<
    McpStdioPortOptions,
    'guardianPath' | 'bunExecutable' | 'limits' | 'controlBase' | 'linux'
  >;
  oauth?: Partial<
    Pick<McpOAuthSessionOptions, 'openBrowser' | 'network' | 'callbackTimeoutMs' | 'now'>
  > & {
    /** Actual host coordinator, shared with Agent resources; never selected by raw JSON. */
    serialLocks?: () => WorkspaceSerialLocks | undefined;
  };
}
const pageSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    afterId: { type: 'string', maxLength: 128 },
    limit: { type: 'integer', minimum: 1, maximum: 100 },
  },
};
const sourceReadSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['identity', 'etag', 'error'],
  properties: {
    identity: {
      type: 'object',
      additionalProperties: false,
      required: ['kind', 'pathDigest', 'rootIdentity'],
      properties: {
        kind: { type: 'string', enum: ['user', 'workspace'] },
        pathDigest: { type: 'string', pattern: '^[a-f0-9]{64}$' },
        rootIdentity: { type: 'string', pattern: '^[a-f0-9]{64}$' },
      },
    },
    etag: { type: ['string', 'null'], pattern: '^[a-f0-9]{64}$' },
    error: { type: ['string', 'null'] },
  },
};
const readSetSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['scopeDigest', 'user', 'workspace', 'approvalEtag', 'bindingEtag', 'variablesDigest'],
  properties: {
    scopeDigest: { type: 'string', pattern: '^[a-f0-9]{64}$' },
    variablesDigest: { type: 'string', pattern: '^[a-f0-9]{64}$' },
    user: sourceReadSchema,
    workspace: { anyOf: [sourceReadSchema, { type: 'null' }] },
    approvalEtag: { type: ['string', 'null'], pattern: '^[a-f0-9]{64}$' },
    bindingEtag: { type: ['string', 'null'], pattern: '^[a-f0-9]{64}$' },
  },
};

/** A per-assembly Linux asset seal. Every freshness boundary rereads all bytes;
 * this is neither a stat cache nor a replacement for the candidate's use lease. */
const unclosedStdioAssets = new Map<
  string,
  { readonly fd: number; readonly error: AggregateError }[]
>();
/** Internal Service drain fence; never retries an uncertain descriptor number. */
export function assertMcpSourceStdioAssetsClosed(profileAccessKey: string): void {
  const pending = unclosedStdioAssets.get(profileAccessKey);
  if (pending?.length) throw pending[0]!.error;
}
function linuxStdioAsset(profileAccessKey: string, path: string) {
  assertMcpSourceStdioAssetsClosed(profileAccessKey);
  const canonical = realpathSync(path);
  if (canonical !== path) throw new McpAdapterError('mcp_stdio_asset_unavailable');
  const before = lstatSync(path, { bigint: true });
  if (
    !before.isFile() ||
    before.isSymbolicLink() ||
    before.nlink !== 1n ||
    !(before.mode & 0o111n) ||
    before.size < 1n ||
    before.size > 256n * 1024n * 1024n
  )
    throw new McpAdapterError('mcp_stdio_asset_unavailable');
  const stamp = (stat: typeof before) =>
    [stat.dev, stat.ino, stat.mode, stat.nlink, stat.size, stat.mtimeNs, stat.ctimeNs].join(':');
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  let failure: unknown;
  let result: { path: string; identity: string; sha256: string } | undefined;
  try {
    if (stamp(fstatSync(fd, { bigint: true })) !== stamp(before))
      throw new McpAdapterError('mcp_stdio_asset_changed');
    const digest = createHash('sha256'),
      scratch = Buffer.allocUnsafe(1024 * 1024);
    let count = 0;
    for (;;) {
      const read = readSync(fd, scratch, 0, scratch.length, null);
      if (!read) break;
      count += read;
      if (BigInt(count) > before.size) throw new McpAdapterError('mcp_stdio_asset_changed');
      digest.update(scratch.subarray(0, read));
    }
    if (
      BigInt(count) !== before.size ||
      realpathSync(path) !== canonical ||
      stamp(fstatSync(fd, { bigint: true })) !== stamp(before) ||
      stamp(lstatSync(path, { bigint: true })) !== stamp(before)
    )
      throw new McpAdapterError('mcp_stdio_asset_changed');
    result = { path: canonical, identity: stamp(before), sha256: digest.digest('hex') };
  } catch (error) {
    failure = error;
  }
  try {
    closeSync(fd);
  } catch (error) {
    const unknown = new AggregateError(
      failure ? [failure, error] : [error],
      'mcp_stdio_asset_close_unknown',
    );
    const retained = Object.freeze({ fd, error: unknown });
    const pending = unclosedStdioAssets.get(profileAccessKey) ?? [];
    pending.push(retained);
    unclosedStdioAssets.set(profileAccessKey, pending);
    throw unknown;
  }
  if (failure) throw failure;
  return result!;
}
/** Late host composition: only explicitly supplied Linux assets are read here; sources, vault and transport remain lazy. */
export function createMcpSourceConfiguration(options: McpSourceConfigurationOptions) {
  const linuxAssets =
    options.stdio?.linux && process.platform === 'linux'
      ? [options.stdio.linux.initExecutable, options.stdio.linux.bubblewrapPath].map((path) =>
          linuxStdioAsset(options.profile.profileAccessKey, path),
        )
      : undefined;
  const assertLinuxAssets = () => {
    if (!linuxAssets) return;
    for (const original of linuxAssets) {
      const current = linuxStdioAsset(options.profile.profileAccessKey, original.path);
      if (mcpCanonical(current) !== mcpCanonical(original))
        throw new McpAdapterError('mcp_stdio_asset_changed');
    }
  };

  const runtime = options.runtime;
  const profile = Object.freeze({ ...options.profile });
  const broker = createMcpCredentialBroker({
    vault: options.credentialVault,
    ...(options.oauth?.now ? { now: options.oauth.now } : {}),
  });
  const programmatic = new Set(options.programmaticServerIds ?? []);
  // A finite trusted resolution association, not an execution/approval permit. Pending
  // bindings are never evicted; a new factory is required after the bound is reached.
  const replacements = new Map<
    string,
    {
      sessionId: string;
      originStoreId: string;
      serverId: string;
      configDigest: string;
      parentInputDigest: string;
      captureDigest: string;
    }
  >();
  function replacementAdmission(request: AuthorizationRequest): boolean {
    if (
      request.kind !== 'job' ||
      request.definitionId !== mcpSourceConnectionJobId ||
      request.definitionVersion !== '1'
    )
      return false;
    const value = object(request.input);
    if (
      !closedKeys(value, [
        'serverId',
        'configDigest',
        'originStoreId',
        'key',
        'bootstrapId',
        'captureDigest',
        'parentExecutionId',
        'parentInputDigest',
      ]) ||
      typeof value.parentExecutionId !== 'string' ||
      typeof value.key !== 'string' ||
      typeof value.bootstrapId !== 'string' ||
      !value.bootstrapId
    )
      return false;
    const binding = replacements.get(value.parentExecutionId);
    return (
      !!binding &&
      request.sessionId === binding.sessionId &&
      value.originStoreId === binding.originStoreId &&
      value.serverId === binding.serverId &&
      value.configDigest === binding.configDigest &&
      value.captureDigest === binding.captureDigest &&
      value.parentInputDigest === binding.parentInputDigest
    );
  }

  function workspaceScope(
    host: Host,
    workspace: WorkspaceRecord,
    storeId: string,
    sessionId: string,
  ) {
    const uri = new URL(workspace.rootUri);
    if (uri.protocol !== 'file:' || (uri.hostname && uri.hostname !== 'localhost'))
      throw new AgentError('workspace_configuration_unavailable');
    const lexical = resolve(fileURLToPath(uri)),
      stat = lstatSync(lexical),
      root = realpathSync(lexical),
      canonicalStat = lstatSync(root);
    // macOS /var ancestors may alias /private/var. Bind the actual canonical root/inode;
    // reject a symlink at the Workspace directory itself rather than supported ancestor aliases.
    if (
      !stat.isDirectory() ||
      stat.isSymbolicLink() ||
      !canonicalStat.isDirectory() ||
      canonicalStat.isSymbolicLink() ||
      canonicalStat.dev !== stat.dev ||
      canonicalStat.ino !== stat.ino
    )
      throw new AgentError('workspace_configuration_unavailable');
    const identity = hash({ root, dev: stat.dev, ino: stat.ino });
    const sourceScope: McpSourceScope = {
      profileId: profile.profileAccessKey,
      storeId,
      sessionId,
      workspaceId: workspace.id,
    };
    const sourceOptions: McpSourceOptions = {
      profilePath: profile.profilePath,
      workspacePath: root,
      scope: sourceScope,
      variables: options.variables?.() ?? {},
      managedPluginSources: () => options.pluginMcpSources?.(workspace.id) ?? [],
    };
    return { host, workspace, root, identity, sourceScope, sourceOptions };
  }
  async function scope(sessionId: string) {
    const host = runtime();
    const [metadata, session] = await Promise.all([host.getMetadata(), host.getSession(sessionId)]);
    if (!session || session.deletedAt !== null) throw new AgentError('session_not_found');
    const workspace = await host.getWorkspace(session.workspaceId);
    if (!workspace) throw new AgentError('workspace_missing');
    return { ...workspaceScope(host, workspace, metadata.storeId, session.id), session };
  }
  function configuration(
    entry: ReturnType<typeof readMcpSources>['entries'][number],
    root: string,
  ): McpTransportConfiguration | null {
    const transport = entry.transport;
    if (!transport) return null;
    if (transport.type === 'http') return { type: 'http', url: String(transport.url) };
    if (transport.type === 'stdio')
      return {
        type: 'stdio',
        command: String(transport.command),
        cwd: typeof transport.cwd === 'string' ? transport.cwd : root,
        args: transport.args as string[],
        env: transport.env as Record<string, string>,
      };
    return null;
  }
  function observe(
    source: Pick<Awaited<ReturnType<typeof scope>>, 'root' | 'sourceScope' | 'sourceOptions'>,
  ) {
    const state = readMcpSources({
      ...source.sourceOptions,
      variables: options.variables?.() ?? {},
    });
    const servers = state.entries.map((entry) => {
      const transport = configuration(entry, source.root);
      let server = {
        ...entry.server,
        configDigest: transport
          ? createMcpAdapter({ id: entry.server.id, transport }).getCatalogue().configDigest
          : null,
      };
      if (programmatic.has(server.id))
        server = { ...server, admitted: false, reason: 'mcp_registration_conflict' };
      else if (transport?.type === 'stdio' && !options.stdio)
        server = { ...server, admitted: false, reason: 'mcp_stdio_asset_unavailable' };
      return server;
    });
    const capture: McpSourceCapture = seal({
      version: 1,
      scope: structuredClone(source.sourceScope),
      scopeDigest: state.readSet.scopeDigest,
      readSet: state.readSet,
      registryRevision: hash({ revision: state.registry.revision, servers }),
      servers,
    });
    return { state, capture };
  }
  type SourceEntry = ReturnType<typeof readMcpSources>['entries'][number];
  const registryCredentials = createRegistryMcpCredentials(
    profile.profileAccessKey,
    options.credentialVault,
  );
  function registryCredential(source: ReturnType<typeof workspaceScope>, entry: SourceEntry) {
    if (!entry.registryCredentialHeader) return;
    const plugin = entry.managedPlugin;
    const target =
      plugin &&
      options.registryPluginCredential?.(
        source.workspace.id,
        plugin.pluginId,
        entry.server.id,
        plugin.revision,
      );
    if (
      !plugin ||
      !target ||
      target.revision !== plugin.revision ||
      entry.transport?.type !== 'http' ||
      target.endpoint !== entry.transport.url ||
      mcpCanonical(target.header) !== mcpCanonical(entry.registryCredentialHeader)
    )
      throw new McpAdapterError('mcp_registry_credential_scope_changed');
    return {
      target,
      identity: {
        storeId: source.sourceScope.storeId,
        pluginId: plugin.pluginId,
        serverId: entry.server.id,
      },
    };
  }
  const manageRegistryMcpCredential: RegistryMcpCredentialPort = async (input, signal) => {
    const source = await scope(input.sessionId);
    if (source.sourceScope.storeId !== input.expectedStoreId)
      throw new AgentError('store_identity_mismatch');
    if (source.workspace.id !== input.workspaceId)
      throw new AgentError('mcp_registry_credential_scope_changed');
    const selected = () => {
      const latest = workspaceScope(
        source.host,
        source.workspace,
        input.expectedStoreId,
        input.sessionId,
      );
      if (latest.identity !== source.identity)
        throw new AgentError('mcp_registry_credential_scope_changed');
      const entry = observe(latest).state.entries.find(
        ({ server, managedPlugin }) =>
          server.id === input.serverId && managedPlugin?.pluginId === input.pluginId,
      );
      const credential = entry && registryCredential(latest, entry);
      if (!credential) throw new AgentError('mcp_registry_credential_scope_changed');
      return credential.target;
    };
    const target = selected();
    return registryCredentials.manage(input, target, {
      workspaceIdentity: source.identity,
      signal,
      async confirmSession() {
        const latest = await scope(input.sessionId);
        if (
          latest.sourceScope.storeId !== input.expectedStoreId ||
          latest.workspace.id !== input.workspaceId ||
          latest.identity !== source.identity
        )
          throw new AgentError('mcp_registry_credential_scope_changed');
      },
      assertCurrent() {
        if (mcpCanonical(selected()) !== mcpCanonical(target))
          throw new AgentError('mcp_registry_credential_scope_changed');
      },
    });
  };
  const packageConfiguration = createRegistryPackageConfiguration();
  const registryEnvironment = createRegistryPackageEnvironment(
    profile.profileAccessKey,
    options.credentialVault,
  );
  const manageRegistryPackageConfiguration: RegistryPackageConfigurationPort = async (
    input,
    signal,
  ) => {
    const lookup = options.registryPackageConfiguration;
    const write = options.writeRegistryPackageConfiguration;
    if (!lookup || !write) throw new AgentError('mcp_registry_package_config_unavailable');
    const source = await scope(input.sessionId);
    if (source.sourceScope.storeId !== input.expectedStoreId)
      throw new AgentError('store_identity_mismatch');
    const key = [input.workspaceId, input.pluginId, input.serverId] as const;
    const confirmWorkspace = (latest: ReturnType<typeof workspaceScope>) => {
      signal.throwIfAborted();
      if (
        latest.sourceScope.storeId !== input.expectedStoreId ||
        latest.workspace.id !== input.workspaceId ||
        latest.identity !== source.identity
      )
        throw new AgentError('mcp_registry_package_config_scope_changed');
    };
    const assertWorkspace = () =>
      confirmWorkspace(
        workspaceScope(source.host, source.workspace, input.expectedStoreId, input.sessionId),
      );
    assertWorkspace();
    return packageConfiguration.manage(input, {
      workspaceIdentity: source.identity,
      read() {
        assertWorkspace();
        const target = lookup(...key);
        if (!target) throw new AgentError('mcp_registry_package_config_scope_changed');
        return target;
      },
      write(expectedSourceRevision, values) {
        assertWorkspace();
        return write(...key, expectedSourceRevision, values);
      },
      async writeEnvironment(target, values, assertCurrent) {
        const publish = options.publishRegistryPackageEnvironment;
        const environment = target.environment;
        if (!publish || !environment)
          throw new AgentError('mcp_registry_package_config_unavailable');
        const owner = {
          storeId: input.expectedStoreId,
          pluginId: input.pluginId,
          serverId: input.serverId,
          instance: environment.instance,
          content: environment.content,
        };
        return registryEnvironment.write(
          owner,
          environment,
          values,
          async () => {
            confirmWorkspace(await scope(input.sessionId));
            assertCurrent();
          },
          (head) => publish(...key, target.revision, head),
        );
      },
      async confirmSession() {
        confirmWorkspace(await scope(input.sessionId));
      },
      signal,
    });
  };
  const manageRegistryPython: RegistryPythonPort = async (input, signal) => {
    if (!options.registryRuntime || !options.registryPluginPythonRevision)
      throw new AgentError('mcp_registry_python_unavailable');
    const source = await scope(input.sessionId);
    if (source.sourceScope.storeId !== input.expectedStoreId)
      throw new AgentError('store_identity_mismatch');
    if (source.workspace.id !== input.workspaceId)
      throw new AgentError('mcp_registry_python_scope_changed');
    const currentRevision = () =>
      options.registryPluginPythonRevision!(input.workspaceId, input.pluginId, input.serverId);
    const pluginRevision = currentRevision();
    if (!pluginRevision) throw new AgentError('mcp_registry_python_scope_changed');
    const { expectedStoreId, workspaceId, sessionId, pluginId, serverId } = input;
    return options.registryRuntime.manage(
      input,
      { expectedStoreId, workspaceId, sessionId, pluginId, serverId, pluginRevision },
      signal,
      async () => {
        const latest = await scope(sessionId);
        if (
          latest.sourceScope.storeId !== expectedStoreId ||
          latest.workspace.id !== workspaceId ||
          latest.identity !== source.identity ||
          currentRevision() !== pluginRevision
        )
          throw new AgentError('mcp_registry_python_scope_changed');
      },
    );
  };
  function connectionCheck(
    source: ReturnType<typeof workspaceScope>,
    entry: SourceEntry,
    registryMaterialRevision?: string,
  ) {
    if (!entry.managedPlugin || !entry.binding || !options.pluginConnectionChecks) return;
    const { pluginId } = entry.managedPlugin;
    const slot = hash([source.workspace.id, entry.server.id]);
    const binding = hash(
      registryMaterialRevision ? [entry.binding, registryMaterialRevision] : entry.binding,
    );
    const checks = options.pluginConnectionChecks;
    return {
      slot,
      read: () => checks.readConnectionCheck(pluginId, slot, binding),
      record: (status: PluginConnectionCheck) => {
        try {
          checks.recordConnectionCheck(pluginId, slot, binding, status);
        } catch {
          // Source authorization and execution must not depend on presentation evidence.
        }
      },
    };
  }
  // The latest opening owns the result for a local slot; no unbounded attempt history.
  const openingChecks = new Map<string, symbol>();
  // Real 401 observations only. Cold resume reads the owned material and never opens a browser.
  const oauthChallenges = new Map<
    string,
    {
      status: 'login_required' | 'reauth_required';
      resourceMetadataUrl?: string;
      scopes?: readonly string[];
    }
  >();
  const oauthPolicy = (entry: ReturnType<typeof readMcpSources>['entries'][number]) =>
    entry.transport?.type === 'http' &&
    object(entry.transport.auth).type !== 'environment' &&
    (object(entry.transport.auth).type === 'oauth' || !Object.hasOwn(object(entry.raw), 'auth'))
      ? object(entry.transport.auth).type === 'oauth'
        ? ('oauth' as const)
        : ('auto' as const)
      : null;
  function oauthTarget(
    source: ReturnType<typeof workspaceScope>,
    entry: ReturnType<typeof readMcpSources>['entries'][number],
    readSet: McpSourceReadSet,
    owner: 'workspace' | 'user' = 'workspace',
  ): McpOAuthTarget & {
    ownedScope: OwnedCredentialScope;
    provider(signal: AbortSignal): ReturnType<typeof createMcpOAuthProvider>;
    credentialUsable(signal: AbortSignal): Promise<boolean>;
  } {
    const policy = oauthPolicy(entry),
      auth = object(entry.transport?.auth);
    if (!policy || !entry.transport || typeof entry.transport.url !== 'string')
      throw new McpOAuthSessionError('mcp_oauth_not_available');
    const selectedVault = options.credentialVault;
    if (
      ['readOwned', 'writeOwned', 'removeOwned', 'statusOwned'].some(
        (key) => typeof selectedVault[key as keyof McpOAuthVault] !== 'function',
      )
    )
      throw new McpOAuthSessionError('mcp_credential_store_unavailable');
    const vault = selectedVault as McpOAuthVault;
    const ownedScope: OwnedCredentialScope = Object.freeze(
      owner === 'user'
        ? userMcpOAuthScope(profile.profileAccessKey, source.sourceScope.storeId, entry)
        : {
            namespace: 'mcp.oauth',
            ownerDigest: hash({
              domain: 'kite-mcp-oauth-owner-v1',
              profile: profile.profileAccessKey,
              originalStoreId: source.sourceScope.storeId,
              workspaceId: source.workspace.id,
              workspaceIdentity: source.identity,
              source: entry.server.source,
              serverId: entry.server.id,
              rawEntryDigest: entry.server.rawEntryDigest,
              transportDigest: entry.server.transportDigest,
              authProfile: auth.profile ?? 'oauth',
            }),
          },
    );
    const assertFresh = (signal: AbortSignal) => {
      signal.throwIfAborted();
      const lexical = resolve(fileURLToPath(new URL(source.workspace.rootUri))),
        stat = lstatSync(lexical),
        root = realpathSync(lexical),
        canonical = lstatSync(root);
      if (
        !stat.isDirectory() ||
        stat.isSymbolicLink() ||
        !canonical.isDirectory() ||
        canonical.isSymbolicLink() ||
        stat.dev !== canonical.dev ||
        stat.ino !== canonical.ino ||
        hash({ root, dev: stat.dev, ino: stat.ino }) !== source.identity
      )
        throw new McpOAuthSessionError('mcp_oauth_scope_changed');
      const current = observe(source),
        actual = current.state.entries.find((value) => value.server.id === entry.server.id);
      if (
        mcpCanonical(current.capture.readSet) !== mcpCanonical(readSet) ||
        !actual ||
        mcpCanonical(actual.binding) !== mcpCanonical(entry.binding) ||
        oauthPolicy(actual) !== policy
      )
        throw new McpOAuthSessionError('mcp_oauth_scope_changed');
    };
    const provider = (signal: AbortSignal) =>
      createMcpOAuthProvider({
        vault,
        scope: ownedScope,
        redirectUrl: new URL('http://127.0.0.1/oauth/callback'),
        signal,
        assertFresh: () => assertFresh(signal),
        ...(typeof auth.clientId === 'string' ? { clientId: auth.clientId } : {}),
        ...(typeof auth.clientSecretRef === 'string'
          ? { clientSecretRef: auth.clientSecretRef }
          : {}),
        ...(Array.isArray(auth.scopes) && auth.scopes.length
          ? { scopes: auth.scopes as string[] }
          : {}),
        ...(options.oauth?.now ? { now: options.oauth.now } : {}),
      });
    return {
      workspaceId: source.workspace.id,
      ownedScope,
      provider,
      loginAllowed:
        entry.server.enabled &&
        entry.server.admitted &&
        (policy === 'oauth' || oauthChallenges.has(ownedScope.ownerDigest)),
      assertFresh,
      async acquire(signal) {
        assertFresh(signal);
        if (owner === 'user') {
          const release = await acquireUserMcpOAuth(ownedScope, signal);
          try {
            assertFresh(signal);
            return release;
          } catch (error) {
            release();
            throw error;
          }
        }
        const locks = options.oauth?.serialLocks?.();
        if (!locks) throw new McpOAuthSessionError('mcp_oauth_serial_unavailable');
        const release = await locks.acquire(
          { workspaceId: source.workspace.id, key: `mcp.oauth:${ownedScope.ownerDigest}` },
          signal,
        );
        try {
          assertFresh(signal);
          return release;
        } catch (error) {
          release();
          throw error;
        }
      },
      session(signal) {
        const challenge = oauthChallenges.get(ownedScope.ownerDigest);
        return createMcpOAuthSession({
          vault,
          scope: ownedScope,
          serverUrl: String(entry.transport!.url),
          signal,
          assertFresh: () => assertFresh(signal),
          openBrowser: options.oauth?.openBrowser ?? openMcpOAuthBrowser,
          ...(Array.isArray(auth.scopes) && auth.scopes.length
            ? { scopes: auth.scopes as string[] }
            : challenge?.scopes
              ? { scopes: challenge.scopes }
              : {}),
          ...(challenge?.resourceMetadataUrl
            ? { resourceMetadataUrl: challenge.resourceMetadataUrl }
            : {}),
          ...(typeof auth.clientId === 'string' ? { clientId: auth.clientId } : {}),
          ...(typeof auth.clientSecretRef === 'string'
            ? { clientSecretRef: auth.clientSecretRef }
            : {}),
          ...(options.oauth?.network ? { network: options.oauth.network } : {}),
          ...(options.oauth?.callbackTimeoutMs
            ? { callbackTimeoutMs: options.oauth.callbackTimeoutMs }
            : {}),
          ...(options.oauth?.now ? { now: options.oauth.now } : {}),
        });
      },
      async credentialUsable(signal) {
        assertFresh(signal);
        if ((await vault.statusOwned(ownedScope)) !== 'available') return false;
        const current = provider(signal);
        try {
          const usable = await current.hasUsableToken();
          assertFresh(signal);
          return usable;
        } finally {
          current.cancel();
        }
      },
      async status(signal) {
        assertFresh(signal);
        const status = await vault.statusOwned(ownedScope);
        assertFresh(signal);
        let credentialPresent = false;
        if (status === 'available') {
          const current = provider(signal);
          try {
            credentialPresent = (await current.getTokenState()).present;
          } finally {
            current.cancel();
          }
        }
        return { policy, status, credentialPresent };
      },
    };
  }
  const selection = (sourceScope: McpSourceScope, workspacePath: string) =>
    options.selection?.(sourceScope, workspacePath) ?? { present: false, configurations: [] };
  async function acceptsRegistrationApproval(
    source: ReturnType<typeof workspaceScope>,
    entry: ReturnType<typeof readMcpSources>['entries'][number],
    proof: McpSourceDecisionProof,
    actual: Awaited<ReturnType<Host['getInteraction']>>,
  ) {
    const { host } = source;
    const question = object(actual?.request);
    const owner = object(question.owner);
    const raw = object(entry.raw);
    const marker = object(raw._kiteSourceCreation);
    if (
      !actual ||
      actual.kind !== 'question' ||
      actual.state !== 'answered' ||
      actual.originStoreId !== source.sourceScope.storeId ||
      proof.storeId !== actual.originStoreId ||
      actual.sessionId !== proof.sessionId ||
      actual.subjectId !== proof.subjectId ||
      actual.acceptedDecisionRevision !== proof.acceptedRevision ||
      proof.decisionId !== `${actual.id}@${proof.acceptedRevision}` ||
      proof.requestDigest !== hash(actual.request) ||
      actual.definitionId !== mcpSourceRegistrationToolId ||
      actual.definitionVersion !== '1' ||
      actual.answer?.kind !== 'question' ||
      object(actual.answer.answers).decision !== 'approved' ||
      question.kind !== 'mcp_source_registration' ||
      question.scope !== 'workspace' ||
      question.allowConnection !== true ||
      owner.storeId !== actual.originStoreId ||
      owner.sessionId !== actual.sessionId ||
      owner.subjectId !== actual.subjectId ||
      owner.executionId !== actual.executionId ||
      owner.runId !== actual.runId ||
      owner.workspaceId !== source.workspace.id ||
      entry.server.source.kind !== 'workspace' ||
      question.name !== entry.server.name ||
      typeof question.url !== 'string' ||
      typeof marker.operationId !== 'string' ||
      hash(raw) !==
        hash({
          type: 'http',
          url: question.url,
          _kiteSourceCreation: { version: 1, operationId: marker.operationId },
        })
    )
      return false;
    const commandId = 'mcp-register-' + hash([owner, actual.id, proof.acceptedRevision]);
    const [command, child] = await Promise.all([
      host.getCommand(commandId),
      host.getExecution(marker.operationId),
    ]);
    const request = object(command?.request);
    const input = object(request.input);
    const receipt = object(object(object(child?.result).details).receipt);
    return (
      !!command &&
      command.originStoreId === actual.originStoreId &&
      command.sessionId === actual.sessionId &&
      command.subjectId === actual.subjectId &&
      command.status === 'applied' &&
      object(command.receipt).executionId === marker.operationId &&
      request.kind === 'extension.invoke' &&
      request.extensionId === mcpSourcesExtensionId &&
      request.actionId === 'mcp.source.add' &&
      request.definitionVersion === '1' &&
      input.scope === 'workspace' &&
      input.name === question.name &&
      hash(input.entry) === hash({ type: 'http', url: question.url }) &&
      input.expectedReadSet !== undefined &&
      hash(input.expectedReadSet) === question.readSetDigest &&
      !!child &&
      child.parentExecutionId === actual.executionId &&
      child.originCommandId === command.id &&
      child.originStoreId === actual.originStoreId &&
      child.sessionId === actual.sessionId &&
      child.definitionId === mcpSourcesExtensionId + '/mcp.source.add' &&
      child.definitionVersion === '1' &&
      child.status === 'succeeded' &&
      receipt.operationId === marker.operationId &&
      receipt.kind === 'add' &&
      object(receipt.target).rawEntryDigest === entry.server.rawEntryDigest &&
      hash(object(receipt.target).source) === hash(entry.server.source)
    );
  }
  async function acceptedMetadata(
    source: ReturnType<typeof workspaceScope>,
    state: ReturnType<typeof readMcpSources>,
    entry: ReturnType<typeof readMcpSources>['entries'][number],
  ) {
    const verify = async (
      saved: McpSourceApproval | McpSourceCredentialBinding,
      kind: 'approval' | 'credential',
    ) => {
      const proof = saved.proof;
      const actual = await source.host.getInteraction({
        expectedStoreId: source.sourceScope.storeId,
        sessionId: proof.sessionId,
        interactionId: proof.interactionId,
      });
      if (kind === 'approval' && actual?.definitionId === mcpSourceRegistrationToolId) {
        if (
          (saved as McpSourceApproval).decision !== 'approved' ||
          !(await acceptsRegistrationApproval(source, entry, proof, actual))
        )
          throw new McpAdapterError('mcp_source_decision_invalid');
        return;
      }
      const request = object(actual?.request),
        server = object(request.server),
        answer = object(actual?.answer);
      if (
        !actual ||
        actual.originStoreId !== source.sourceScope.storeId ||
        actual.sessionId !== proof.sessionId ||
        actual.kind !== 'question' ||
        actual.state !== 'answered' ||
        actual.acceptedDecisionRevision !== proof.acceptedRevision ||
        actual.subjectId !== proof.subjectId ||
        actual.definitionVersion !== '1' ||
        actual.definitionId !==
          `${mcpSourcesExtensionId}/${kind === 'approval' ? 'mcp.source.approve' : 'mcp.credential.bind'}` ||
        proof.decisionId !== `${actual.id}@${proof.acceptedRevision}` ||
        hash(actual.request) !== proof.requestDigest ||
        request.executionId !== actual.executionId ||
        request.originalStoreId !== actual.originStoreId ||
        request.sessionId !== actual.sessionId ||
        server.id !== entry.server.id ||
        server.rawEntryDigest !== entry.server.rawEntryDigest ||
        server.transportDigest !== entry.server.transportDigest ||
        hash(server.source) !== saved.sourceDigest ||
        mcpCanonical(request.managedPlugin ?? null) !==
          mcpCanonical(kind === 'approval' ? (entry.managedPlugin ?? null) : null) ||
        answer.kind !== 'question' ||
        object(answer.answers).decision !==
          (kind === 'approval'
            ? (saved as McpSourceApproval).decision
            : (saved as McpSourceCredentialBinding).revoked
              ? 'revoke'
              : 'bind')
      )
        throw new McpAdapterError('mcp_source_decision_invalid');
      if (
        kind === 'credential' &&
        (request.authProfileDigest !== hash((saved as McpSourceCredentialBinding).authProfile) ||
          request.credentialReferenceDigest !==
            hash((saved as McpSourceCredentialBinding).vaultRef) ||
          request.expiresAt !== (saved as McpSourceCredentialBinding).expiresAt)
      )
        throw new McpAdapterError('mcp_source_decision_invalid');
    };
    if (entry.server.source.kind === 'workspace') {
      const approvals = object(state.approvals.value?.records);
      const saved = approvals[hash(entry.binding)] as unknown as McpSourceApproval | undefined;
      if (saved) await verify(saved, 'approval');
      else if (!entry.managedPlugin) throw new McpAdapterError('mcp_source_decision_invalid');
    }
    if (entry.credentialBinding) await verify(entry.credentialBinding, 'credential');
    if (entry.userCredentialBinding) {
      const saved = entry.userCredentialBinding,
        proof = saved.proof;
      const actual = await source.host.getHostMutation({
        expectedStoreId: source.sourceScope.storeId,
        subjectId: proof.subjectId,
        commandId: proof.commandId,
      });
      const marker = object(object(actual?.safeRequest).mcpSettings),
        operation = object(marker.operation);
      if (
        entry.server.source.kind !== 'user' ||
        proof.storeId !== source.sourceScope.storeId ||
        !actual ||
        actual.originStoreId !== proof.storeId ||
        actual.subjectId !== proof.subjectId ||
        actual.requestDigest !== proof.requestDigest ||
        actual.kind !== 'config.user.write' ||
        actual.scope !== 'user' ||
        actual.state !== 'applied' ||
        operation.kind !== 'bind' ||
        operation.serverId !== entry.server.id ||
        operation.expiresAt !== saved.expiresAt ||
        object(actual.receipt).credentialBindingDigest !== hash(saved)
      )
        throw new McpAdapterError('mcp_source_decision_invalid');
    }
  }
  function select(capture: McpSourceCapture, input: McpSourceSelectionInput) {
    const available = new Map(capture.servers.map((server) => [server.id, server]));
    const chosen = new Map<string, McpSourceCapture['servers'][number]>();
    if (!input.present) {
      const disabled = new Set(input.disabledUserServerIds ?? []);
      for (const server of capture.servers)
        if (
          server.enabled &&
          server.admitted &&
          !(server.source.kind === 'user' && disabled.has(server.id))
        )
          chosen.set(server.id, server);
    } else
      for (const item of input.configurations) {
        if (!available.has(item.id)) continue; // programmatic registrations are selected by their original owner
        if (
          Object.keys(item).some(
            (key) => !['id', 'enabled', 'configDigest', 'definitionVersion'].includes(key),
          )
        )
          throw new AgentError('mcp_configuration_not_host_selected');
        if (item.enabled === false) continue;
        const server = available.get(item.id)!;
        if (!server.admitted || !server.enabled) continue; // a named selector cannot grant source admission
        if (
          (item.configDigest !== undefined && item.configDigest !== server.configDigest) ||
          (item.definitionVersion !== undefined && item.definitionVersion !== server.configDigest)
        )
          throw new AgentError('mcp_definition_version_unavailable');
        chosen.set(server.id, server);
      }
    const servers = [...chosen.values()].sort((a, b) => a.id.localeCompare(b.id));
    const snapshot: McpSelectedSourceSnapshot = seal({
      version: 1,
      scope: structuredClone(capture.scope),
      scopeDigest: capture.scopeDigest,
      selection: { present: input.present, serverIds: servers.map((server) => server.id) },
      servers,
      readSet: servers.length ? capture.readSet : null,
    });
    const sources: ContextSources = {
      async capture(request) {
        if (
          !servers.length ||
          request.sessionId !== capture.scope.sessionId ||
          request.workspaceId !== capture.scope.workspaceId
        )
          return [];
        const payload = {
          source: 'local_mcp_metadata',
          scopeDigest: capture.scopeDigest,
          items: servers.slice(0, 20),
          total: servers.length,
          nextAfterId: servers.length > 20 ? servers[19]!.id : null,
          directoryTool: mcpSourcesDirectoryToolId,
          authority: 'Metadata does not grant connection, Tool or credential permission.',
        };
        return [
          {
            id: `${mcpSourcesExtensionId}:selected`,
            kind: 'mcp_metadata',
            scope: String(capture.scope.workspaceId),
            digest: hash(payload),
            content: JSON.stringify(payload),
            role: 'user',
          },
        ];
      },
    };
    return {
      snapshot,
      servers,
      directoryToolId: mcpSourcesDirectoryToolId,
      sources,
      admissionError(request: AuthorizationRequest, resolvedInput: Json = request.input) {
        const raw = object(resolvedInput),
          binding = object(raw.binding);
        const id =
          typeof raw.serverId === 'string'
            ? raw.serverId
            : typeof binding.serverId === 'string'
              ? binding.serverId
              : null;
        const configured = id && available.get(id);
        if (!id || !configured) return null;
        const server = chosen.get(id);
        if (!server)
          return configured.reason === 'mcp_registry_package_config_required'
            ? configured.reason
            : 'mcp_server_not_selected';
        const supplied = raw.configDigest ?? binding.configDigest;
        if (
          supplied !== undefined &&
          supplied !== server.configDigest &&
          !replacementAdmission(request)
        )
          return 'mcp_definition_version_unavailable';
        return null;
      },
    };
  }
  async function capture(input: {
    command: CommandRecord;
    session: SessionRecord;
    workspace: WorkspaceRecord;
  }) {
    const source = await scope(input.session.id);
    if (
      input.command.originStoreId !== source.sourceScope.storeId ||
      input.command.sessionId !== source.session.id ||
      input.workspace.id !== source.workspace.id ||
      input.session.workspaceId !== source.workspace.id
    )
      throw new AgentError('mcp_source_scope_invalid');
    const observed = await readHostState(() => observe(source));
    const servers = await Promise.all(
      observed.capture.servers.map(async (server) => {
        if (!server.admitted) return server;
        try {
          await acceptedMetadata(
            source,
            observed.state,
            observed.state.entries.find((entry) => entry.server.id === server.id)!,
          );
          return server;
        } catch {
          return { ...server, admitted: false, reason: 'mcp_source_decision_invalid' };
        }
      }),
    );
    return seal({
      ...observed.capture,
      servers,
      registryRevision:
        mcpCanonical(servers) === mcpCanonical(observed.capture.servers)
          ? observed.capture.registryRevision
          : hash({ revision: observed.capture.registryRevision, servers }),
    });
  }
  async function deriveChildSelection(
    input: McpChildSourceInput,
    narrowing: McpSourceSelectionInput,
  ) {
    if (!input.parentRun) {
      const empty = unboundSelection({
        command: input.command,
        session: input.parentSession,
        workspace: input.workspace,
      });
      const parent = await scope(input.parentSession.id);
      const [execution, command] = await Promise.all([
        parent.host.getExecution(input.parentExecution.id),
        parent.host.getCommand(input.command.id),
      ]);
      if (
        !execution ||
        !command ||
        execution.originCommandId !== command.id ||
        execution.sessionId !== parent.session.id ||
        execution.originStoreId !== parent.sourceScope.storeId ||
        command.sessionId !== parent.session.id ||
        command.originStoreId !== parent.sourceScope.storeId ||
        command.subjectId !== input.command.subjectId ||
        command.requestDigest !== input.command.requestDigest ||
        hash(command.request) !== hash(input.command.request) ||
        hash(execution.input) !== hash(input.parentExecution.input) ||
        execution.rootWorkCommandId !== command.rootWorkCommandId ||
        execution.rootWorkSeq !== command.rootWorkSeq ||
        input.workspace.id !== parent.workspace.id
      )
        throw new McpAdapterError('mcp_source_scope_invalid');
      // Omitting a real parent Run still yields no MCP authority, but cannot
      // manufacture the runless lineage needed by another generation.
      if (!(await runlessAncestry(parent.host, execution, command)))
        return { ...empty, async assertExecutionScope(_request: AuthorizationRequest) {} };
      const snapshot: McpSelectedSourceSnapshot = seal({
        ...empty.snapshot,
        inheritance: {
          version: 1,
          parentExecutionId: execution.id,
          parentExecutionDigest: hash(execution.input),
          parentRunId: null,
          parentSessionId: parent.session.id,
          rootSessionId: parent.session.rootSessionId,
          rootWorkCommandId: execution.rootWorkCommandId,
          rootWorkSeq: execution.rootWorkSeq,
          parentSnapshotDigest: hash(empty.snapshot),
          parentSnapshot: empty.snapshot,
        },
      });
      const validate = async (sessionId: string, runId?: string) => {
        const child = await scope(sessionId);
        const run = runId
          ? await parent.host.getRun(runId)
          : (await parent.host.getView(sessionId)).runs.find((value) => value.isActive);
        const candidate = run && selectedSourceSnapshot(run.configuration);
        let ancestor = candidate;
        for (let depth = 0; ancestor && depth < 32; depth++) {
          if (hash(ancestor) === hash(snapshot)) {
            await inherited(child, run!, candidate!);
            return;
          }
          ancestor = ancestor.inheritance?.parentSnapshot;
        }
        throw new McpAdapterError('mcp_source_scope_invalid');
      };
      return {
        ...empty,
        snapshot,
        async assertExecutionScope(request: AuthorizationRequest) {
          const own = await parent.host.getExecution(request.executionId);
          if (
            !own ||
            own.sessionId !== request.sessionId ||
            own.runId !== request.runId ||
            own.originStoreId !== parent.sourceScope.storeId
          )
            throw new McpAdapterError('mcp_source_scope_invalid');
          await validate(request.sessionId, request.runId ?? undefined);
        },
        sources: {
          async capture(request: Parameters<ContextSources['capture']>[0]) {
            if (request.workspaceId !== parent.workspace.id)
              throw new McpAdapterError('mcp_source_scope_invalid');
            await validate(request.sessionId);
            return [];
          },
        },
      };
    }
    const parent = await scope(input.parentSession.id);
    const actualRun = await parent.host.getRun(input.parentRun.id);
    const actualExecution = await parent.host.getExecution(input.parentExecution.id);
    if (
      !actualRun ||
      !actualExecution ||
      !(await belongsToRun(parent.host, actualExecution, actualRun)) ||
      actualExecution.sessionId !== parent.session.id ||
      actualRun.sessionId !== parent.session.id ||
      actualExecution.originStoreId !== parent.sourceScope.storeId ||
      actualRun.originStoreId !== parent.sourceScope.storeId ||
      input.command.sessionId !== parent.session.id ||
      input.command.originStoreId !== parent.sourceScope.storeId ||
      actualExecution.originCommandId !== input.command.id ||
      input.workspace.id !== parent.workspace.id ||
      hash(actualRun.configuration) !== hash(input.parentRun.configuration) ||
      hash(actualExecution.input) !== hash(input.parentExecution.input) ||
      actualExecution.rootWorkCommandId !== input.command.rootWorkCommandId ||
      actualExecution.rootWorkSeq !== input.command.rootWorkSeq
    )
      throw new McpAdapterError('mcp_source_scope_invalid');
    const saved = selectedSourceSnapshot(actualRun.configuration);
    if (!saved)
      return {
        ...unboundSelection({
          command: input.command,
          session: input.parentSession,
          workspace: input.workspace,
        }),
        async assertExecutionScope(_request: AuthorizationRequest) {},
      };
    if (
      saved.version !== 1 ||
      !Array.isArray(saved.servers) ||
      !Array.isArray(saved.selection?.serverIds)
    )
      throw new McpAdapterError('mcp_source_capture_unavailable');
    const picked = select({ ...observe(parent).capture, servers: saved.servers }, narrowing);
    const empty = picked.servers.length === 0;
    const state =
      empty && saved.inheritance
        ? await inherited(parent, actualRun, saved, 0, true)
        : await original(parent, actualExecution, actualRun);
    if (!empty)
      for (const id of state.snapshot.selection.serverIds)
        assertSnapshot(
          parent,
          state.snapshot,
          id,
          new AbortController().signal,
          'derivations' in state && Array.isArray(state.derivations) ? state.derivations : [],
        );
    // Empty selections still carry their exact parent derivation. A later nested
    // child must not interpret the parent's scope digest as its own capture.
    const snapshot: McpSelectedSourceSnapshot = seal({
      ...picked.snapshot,
      scope: saved.scope,
      scopeDigest: saved.scopeDigest,
      readSet: empty ? picked.snapshot.readSet : saved.readSet,
      inheritance: {
        version: 1,
        parentExecutionId: actualExecution.id,
        parentExecutionDigest: hash(actualExecution.input),
        parentRunId: actualRun.id,
        parentSessionId: parent.session.id,
        rootSessionId: parent.session.rootSessionId,
        rootWorkCommandId: actualExecution.rootWorkCommandId,
        rootWorkSeq: actualExecution.rootWorkSeq,
        parentSnapshotDigest: hash(saved),
        parentSnapshot: structuredClone(saved),
      },
    });
    const validate = async (sessionId: string, runId?: string, descendant = false) => {
      if (!snapshot.servers.length) return null;
      const [child, knownRun] = await Promise.all([
        scope(sessionId),
        runId ? parent.host.getRun(runId) : null,
      ]);
      const view = runId ? null : await child.host.getView(sessionId);
      const active = runId ?? view!.runs.find((run) => run.isActive)?.id;
      const run = knownRun ?? (active ? await child.host.getRun(active) : null);
      const candidate = run ? selectedSourceSnapshot(run.configuration) : undefined;
      let exact = !!candidate && hash(candidate) === hash(snapshot);
      let ancestor = candidate;
      if (descendant)
        for (let depth = 0; !exact && ancestor?.inheritance && depth < 32; depth++) {
          ancestor = ancestor.inheritance.parentSnapshot;
          exact = hash(ancestor) === hash(snapshot);
        }
      if (
        !run ||
        !candidate ||
        !exact ||
        candidate.selection.serverIds.some((id) => !snapshot.selection.serverIds.includes(id))
      )
        throw new McpAdapterError('mcp_source_scope_invalid');
      return inherited(child, run, candidate);
    };
    return {
      ...picked,
      snapshot,
      async assertExecutionScope(request: AuthorizationRequest) {
        const [own] = await Promise.all([
          parent.host.getExecution(request.executionId),
          validate(request.sessionId, request.runId ?? undefined, true),
        ]);
        if (
          !own ||
          own.sessionId !== request.sessionId ||
          own.runId !== request.runId ||
          own.originStoreId !== parent.sourceScope.storeId
        )
          throw new McpAdapterError('mcp_source_scope_invalid');
      },
      sources: {
        async capture(request: Parameters<ContextSources['capture']>[0]) {
          if (!snapshot.servers.length) return [];
          const state = await validate(request.sessionId);
          if (!state || request.workspaceId !== state.capture.scope.workspaceId)
            throw new McpAdapterError('mcp_source_scope_invalid');
          return select(
            { ...state.capture, servers: snapshot.servers },
            { present: true, configurations: snapshot.servers.map(({ id }) => ({ id })) },
          ).sources.capture(request);
        },
      },
    };
  }
  async function original(
    source: Awaited<ReturnType<typeof scope>>,
    own: Awaited<ReturnType<Host['getExecution']>>,
    nearestRun?: RunRecord,
  ) {
    const { current, selected } = await readHostState(() => {
      const current = observe(source);
      return {
        current,
        selected: select(current.capture, selection(source.sourceScope, source.root)).snapshot,
      };
    });
    if (!own?.runId && !nearestRun) return { ...current, snapshot: selected };
    const run = nearestRun ?? (own?.runId ? await source.host.getRun(own.runId) : null);
    if (
      !run ||
      run.originStoreId !== source.sourceScope.storeId ||
      run.sessionId !== source.session.id
    )
      throw new McpAdapterError('mcp_source_scope_invalid');
    const saved = selectedSourceSnapshot(run.configuration);
    if (saved?.inheritance) return inherited(source, run, saved);
    if (
      saved?.version !== 1 ||
      saved.scopeDigest !== current.capture.scopeDigest ||
      !Array.isArray(saved.servers) ||
      !Array.isArray(saved.selection?.serverIds)
    )
      throw new McpAdapterError('mcp_source_capture_unavailable');
    return { ...current, snapshot: seal(structuredClone(saved)) };
  }
  type Derivation = {
    parent: McpSourceOptions;
    readSet: McpSourceReadSet;
    child: McpSourceOptions;
  };
  async function belongsToRun(host: Host, execution: ExecutionRecord, run: RunRecord) {
    let ancestor: ExecutionRecord | null = execution;
    const seen = new Set<string>();
    while (ancestor && seen.size < 64) {
      if (
        seen.has(ancestor.id) ||
        ancestor.sessionId !== run.sessionId ||
        ancestor.originStoreId !== run.originStoreId ||
        ancestor.rootWorkCommandId !== run.rootWorkCommandId ||
        ancestor.rootWorkSeq !== run.rootWorkSeq
      )
        return false;
      seen.add(ancestor.id);
      if (ancestor.runId) return ancestor.runId === run.id;
      ancestor = ancestor.parentExecutionId
        ? await host.getExecution(ancestor.parentExecutionId)
        : null;
    }
    return false;
  }
  async function runlessAncestry(host: Host, execution: ExecutionRecord, command: CommandRecord) {
    let ancestor: ExecutionRecord | null = execution;
    const seen = new Set<string>();
    while (ancestor && seen.size < 64) {
      if (
        seen.has(ancestor.id) ||
        ancestor.runId !== null ||
        ancestor.sessionId !== execution.sessionId ||
        ancestor.originStoreId !== execution.originStoreId ||
        ancestor.rootWorkCommandId !== execution.rootWorkCommandId ||
        ancestor.rootWorkSeq !== execution.rootWorkSeq
      )
        return false;
      seen.add(ancestor.id);
      const origin = await host.getCommand(ancestor.originCommandId);
      if (
        !origin ||
        origin.originStoreId !== execution.originStoreId ||
        origin.sessionId !== execution.sessionId ||
        origin.subjectId !== command.subjectId ||
        origin.rootWorkCommandId !== execution.rootWorkCommandId ||
        origin.rootWorkSeq !== execution.rootWorkSeq ||
        hash(origin.request) !== origin.requestDigest
      )
        return false;
      const request = object(origin.request);
      if (origin.kind === 'extension.invoke') {
        const decision = object(ancestor.decisionSource);
        if (
          request.kind !== 'extension.invoke' ||
          ancestor.kind !== 'job' ||
          ancestor.definitionId !== `${request.extensionId}/${request.actionId}` ||
          ancestor.definitionVersion !== request.definitionVersion ||
          object(origin.receipt).executionId !== ancestor.id ||
          decision.kind !== 'action_decision' ||
          decision.commandId !== origin.id ||
          decision.extensionId !== request.extensionId ||
          decision.actionId !== request.actionId ||
          decision.definitionVersion !== request.definitionVersion ||
          decision.preparedDigest !== hash(ancestor.input)
        )
          return false;
        if (!ancestor.parentExecutionId) return true;
      } else if (
        !ancestor.parentExecutionId ||
        request.kind !== `operation.${ancestor.kind}` ||
        request.parentExecutionId !== ancestor.parentExecutionId ||
        request.definitionId !== ancestor.definitionId ||
        request.definitionVersion !== ancestor.definitionVersion ||
        hash(request.input) !== hash(ancestor.input) ||
        object(origin.receipt).executionId !== ancestor.id
      )
        return false;
      ancestor = await host.getExecution(ancestor.parentExecutionId);
    }
    return false;
  }
  async function inherited(
    source: Awaited<ReturnType<typeof scope>>,
    run: RunRecord,
    saved: McpSelectedSourceSnapshot,
    depth = 0,
    lineageOnly = false,
  ): Promise<
    ReturnType<typeof observe> & { snapshot: McpSelectedSourceSnapshot; derivations: Derivation[] }
  > {
    const proof = saved.inheritance;
    if (
      !proof ||
      depth >= 32 ||
      proof.version !== 1 ||
      saved.version !== 1 ||
      !Array.isArray(saved.servers) ||
      !Array.isArray(saved.selection?.serverIds) ||
      !proof.parentSnapshot ||
      proof.parentSnapshot.version !== 1 ||
      !Array.isArray(proof.parentSnapshot.selection?.serverIds) ||
      hash(proof.parentSnapshot) !== proof.parentSnapshotDigest
    )
      throw new McpAdapterError('mcp_source_capture_unavailable');
    const [parent, origin, parentRun, parentExecution] = await Promise.all([
      scope(proof.parentSessionId),
      source.host.getCommand(run.originCommandId),
      proof.parentRunId === null ? null : source.host.getRun(proof.parentRunId),
      source.host.getExecution(proof.parentExecutionId),
    ]);
    // Initial starts name the carrier directly. Follow-ups use the Store's verified
    // carrier/predecessor projection instead of assuming every child Run is child.start.
    const originRequest = object(origin?.request);
    const followUp = origin?.kind === 'input.follow_up' && originRequest.kind === 'input.follow_up';
    const carrierId =
      origin?.kind === 'child.start' &&
      originRequest.kind === 'child.start' &&
      typeof originRequest.parentExecutionId === 'string'
        ? originRequest.parentExecutionId
        : followUp
          ? (run.carrierExecutionId ?? null)
          : null;
    const [parentCommand, carrier] = await Promise.all([
      parentExecution ? source.host.getCommand(parentExecution.originCommandId) : null,
      carrierId ? parent.host.getExecution(carrierId) : null,
    ]);
    const role = object(object(run.configuration).snapshot);
    const runless = proof.parentRunId === null;
    const { inheritance: _inheritance, ...ownSnapshot } = saved;
    const parentSnapshot =
      runless && parentCommand
        ? unboundSelection({
            command: parentCommand,
            session: parent.session,
            workspace: parent.workspace,
          }).snapshot
        : parentRun
          ? selectedSourceSnapshot(parentRun.configuration)
          : undefined;
    if (
      !origin ||
      (!runless && !parentRun) ||
      !parentExecution ||
      !parentCommand ||
      !carrier ||
      run.originCommandId !== `child-start-${carrier.id}` ||
      source.session.parentSessionId !== parent.session.id ||
      source.session.rootSessionId !== proof.rootSessionId ||
      parent.session.rootSessionId !== proof.rootSessionId ||
      source.workspace.id !== parent.workspace.id ||
      source.identity !== parent.identity ||
      run.sessionId !== source.session.id ||
      run.originStoreId !== source.sourceScope.storeId ||
      origin.sessionId !== source.session.id ||
      origin.originStoreId !== run.originStoreId ||
      (runless && hash(origin.request) !== origin.requestDigest) ||
      origin.subjectId !== parentCommand.subjectId ||
      parentCommand.originStoreId !== run.originStoreId ||
      parentCommand.sessionId !== parent.session.id ||
      (parentRun &&
        (parentRun.sessionId !== parent.session.id ||
          parentRun.originStoreId !== run.originStoreId)) ||
      parentExecution.sessionId !== parent.session.id ||
      parentExecution.originStoreId !== run.originStoreId ||
      (runless
        ? !(await runlessAncestry(parent.host, parentExecution, parentCommand))
        : !(await belongsToRun(parent.host, parentExecution, parentRun!))) ||
      hash(parentExecution.input) !== proof.parentExecutionDigest ||
      carrier.kind !== 'job' ||
      carrier.sessionId !== parent.session.id ||
      carrier.originStoreId !== run.originStoreId ||
      carrier.childSessionId !== source.session.id ||
      carrier.parentExecutionId !== parentExecution.id ||
      !carrier.childConfiguration ||
      (!followUp &&
        (originRequest.configurationId !== carrier.childConfiguration.id ||
          originRequest.configurationVersion !== carrier.childConfiguration.version)) ||
      (followUp &&
        (run.carrierExecutionId !== carrier.id ||
          carrier.definitionId !== `agent/${carrier.childConfiguration.id}` ||
          carrier.definitionVersion !== carrier.childConfiguration.version)) ||
      (role.roleId !== undefined &&
        (carrier.childConfiguration.id !== role.roleId ||
          carrier.childConfiguration.version !== role.roleVersion)) ||
      hash(carrier.childConfiguration.snapshot) !== hash(run.configuration) ||
      [
        run,
        origin,
        ...(parentRun ? [parentRun] : []),
        parentExecution,
        carrier,
        parentCommand,
      ].some(
        (fact) =>
          fact.rootWorkCommandId !== proof.rootWorkCommandId ||
          fact.rootWorkSeq !== proof.rootWorkSeq,
      ) ||
      hash(parentSnapshot) !== proof.parentSnapshotDigest ||
      (runless &&
        (hash(ownSnapshot) !== hash(parentSnapshot) ||
          saved.servers.length !== 0 ||
          saved.selection.serverIds.length !== 0 ||
          saved.readSet !== null))
    )
      throw new McpAdapterError('mcp_source_scope_invalid');
    if (runless) {
      const carrierCommand = await source.host.getCommand(carrier.originCommandId);
      const request = object(carrierCommand?.request);
      if (
        carrierCommand?.kind !== 'operation.agent' ||
        carrierCommand.subjectId !== parentCommand.subjectId ||
        carrierCommand.sessionId !== parent.session.id ||
        carrierCommand.originStoreId !== run.originStoreId ||
        carrierCommand.rootWorkCommandId !== proof.rootWorkCommandId ||
        carrierCommand.rootWorkSeq !== proof.rootWorkSeq ||
        hash(carrierCommand.request) !== carrierCommand.requestDigest ||
        request.parentExecutionId !== parentExecution.id ||
        hash(request.childConfiguration) !== hash(carrier.childConfiguration)
      )
        throw new McpAdapterError('mcp_source_scope_invalid');
      const now = observe(source);
      return {
        ...now,
        snapshot: seal({
          ...proof.parentSnapshot,
          scope: now.capture.scope,
          scopeDigest: now.capture.scopeDigest,
        }),
        derivations: [],
      };
    }
    if (
      lineageOnly ||
      (saved.servers.length === 0 &&
        saved.selection.serverIds.length === 0 &&
        saved.readSet === null)
    ) {
      // An empty descendant needs the sealed ancestry, never its ancestors' raw
      // source bytes or read-set authority. Validate every persisted link first.
      if (proof.parentSnapshot.inheritance)
        await inherited(parent, parentRun!, proof.parentSnapshot, depth + 1, true);
      else if (proof.parentSnapshot.scopeDigest !== observe(parent).capture.scopeDigest)
        throw new McpAdapterError('mcp_source_capture_unavailable');
      const now = observe(source);
      return {
        ...now,
        snapshot: seal({
          version: 1,
          scope: now.capture.scope,
          scopeDigest: now.capture.scopeDigest,
          selection: { present: saved.selection.present, serverIds: [] },
          servers: [],
          readSet: null,
        }),
        derivations: [],
      };
    }
    const boundParent = proof.parentSnapshot.inheritance
      ? await inherited(parent, parentRun!, proof.parentSnapshot, depth + 1)
      : { ...observe(parent), snapshot: proof.parentSnapshot, derivations: [] as Derivation[] };
    if (
      boundParent.snapshot.scopeDigest !== observe(parent).capture.scopeDigest ||
      (!boundParent.snapshot.readSet && saved.servers.length)
    )
      throw new McpAdapterError('mcp_source_capture_unavailable');
    if (!boundParent.snapshot.readSet) {
      // There is no raw-source capability to inherit. Retain the verified lineage,
      // but bind the empty observation to this actual child scope without inventing a read-set.
      const now = observe(source);
      return {
        ...now,
        snapshot: seal({
          version: 1,
          scope: now.capture.scope,
          scopeDigest: now.capture.scopeDigest,
          selection: saved.selection,
          servers: [],
          readSet: null,
        }),
        derivations: boundParent.derivations,
      };
    }
    const derivation = {
      parent: parent.sourceOptions,
      readSet: boundParent.snapshot.readSet,
      child: source.sourceOptions,
    };
    deriveMcpSourceReadSet(derivation.parent, derivation.readSet, derivation.child);
    const now = observe(source);
    for (const server of saved.servers) {
      if (
        !proof.parentSnapshot.selection.serverIds.includes(server.id) ||
        mcpCanonical(now.capture.servers.find((value) => value.id === server.id)) !==
          mcpCanonical(server)
      )
        throw new McpAdapterError('mcp_source_stale');
    }
    return {
      ...now,
      snapshot: seal({
        version: 1,
        scope: now.capture.scope,
        scopeDigest: now.capture.scopeDigest,
        selection: saved.selection,
        servers: saved.servers,
        readSet: now.capture.readSet,
      }),
      derivations: [...boundParent.derivations, derivation],
    };
  }
  function assertSnapshot(
    source: Awaited<ReturnType<typeof scope>>,
    expected: McpSelectedSourceSnapshot,
    serverId: string,
    signal: AbortSignal,
    derivations: readonly Derivation[] = [],
    allowUserEtagDrift = false,
  ) {
    signal.throwIfAborted();
    for (const value of derivations)
      deriveMcpSourceReadSet(value.parent, value.readSet, value.child);
    const now = observe(source),
      { readSet } = now.capture;
    // Only receipt settlement may tolerate an unrelated change to a valid user document.
    // Never mask a read error, another read-set member, or the exact target check below.
    const observedReadSet =
      allowUserEtagDrift &&
      expected.readSet?.user.etag &&
      expected.readSet.user.error === null &&
      now.state.user.exists &&
      now.state.registry.errors.user === null &&
      now.state.registry.errors.approval === null &&
      now.state.registry.errors.binding === null
        ? { ...readSet, user: { ...readSet.user, etag: expected.readSet.user.etag } }
        : readSet;
    if (
      !expected.selection.serverIds.includes(serverId) ||
      mcpCanonical(observedReadSet) !== mcpCanonical(expected.readSet)
    )
      throw new McpAdapterError('mcp_source_stale');
    const server = now.capture.servers.find((server) => server.id === serverId),
      prior = expected.servers.find((server) => server.id === serverId);
    if (
      !server?.admitted ||
      !prior ||
      mcpCanonical(server) !== mcpCanonical(prior) ||
      !select(
        now.capture,
        selection(source.sourceScope, source.root),
      ).snapshot.selection.serverIds.includes(serverId)
    )
      throw new McpAdapterError('mcp_source_stale');
    return now;
  }
  type Replacement = { expectedConfigDigest: string; expectedReadSet: McpSourceReadSet };
  const closedKeys = (value: unknown, keys: readonly string[]) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
    const actual = Object.keys(value);
    return actual.length === keys.length && actual.every((key) => keys.includes(key));
  };
  async function verifyReplacementParent(
    source: Awaited<ReturnType<typeof scope>>,
    own: ExecutionRecord,
    input: { serverId: string; sessionId: string; executionId: string },
    replacement: Replacement,
  ) {
    const value = object(own.input),
      next = object(value.replacement),
      target = object(value.target),
      ref = object(target.operationRef);
    const validId = (v: unknown, max = 128) =>
      typeof v === 'string' && new RegExp(`^[A-Za-z0-9_-]{1,${max}}$`).test(v);
    const validDigest = (v: unknown) => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
    const refKey = typeof ref.key === 'string' ? ref.key : '';
    const refSuffix = refKey.slice(`connection/${input.serverId}/`.length);
    const command = own.originCommandId ? await source.host.getCommand(own.originCommandId) : null;
    const request = object(command?.request);
    if (
      !options.observerSubjectId ||
      !command ||
      command.id !== own.originCommandId ||
      command.kind !== 'extension.invoke' ||
      command.originStoreId !== source.sourceScope.storeId ||
      command.sessionId !== source.session.id ||
      command.subjectId !== options.observerSubjectId ||
      command.cancelRequestedAt !== null ||
      own.cancelRequestedAt !== null ||
      !['dispatching', 'running'].includes(own.status) ||
      command.rootWorkCommandId !== own.rootWorkCommandId ||
      command.rootWorkSeq !== own.rootWorkSeq ||
      !closedKeys(request, ['kind', 'extensionId', 'actionId', 'definitionVersion', 'input']) ||
      request.kind !== 'extension.invoke' ||
      request.extensionId !== 'builtin.mcp' ||
      request.actionId !== 'mcp.reconnect' ||
      request.definitionVersion !== '1' ||
      hash(command.request) !== command.requestDigest ||
      hash(request.input) !== hash(own.input) ||
      mcpCanonical(request.input) !== mcpCanonical(own.input) ||
      own.id !== input.executionId ||
      own.kind !== 'job' ||
      own.definitionId !== 'builtin.mcp/mcp.reconnect' ||
      own.definitionVersion !== '1' ||
      own.originStoreId !== source.sourceScope.storeId ||
      own.sessionId !== input.sessionId ||
      input.sessionId !== source.session.id ||
      !closedKeys(value, ['serverId', 'key', 'target', 'replacement']) ||
      value.serverId !== input.serverId ||
      !validId(value.serverId) ||
      !validId(value.key, 64) ||
      !validId(target.carrierExecutionId) ||
      !validId(target.carrierKey, 64) ||
      !validId(target.connectionExecutionId) ||
      !validDigest(target.configDigest) ||
      !Number.isSafeInteger(target.currentGeneration) ||
      Number(target.currentGeneration) < 1 ||
      !validId(ref.commandId) ||
      !validId(ref.executionId) ||
      ref.extensionId !== 'builtin.mcp' ||
      ref.originStoreId !== source.sourceScope.storeId ||
      ref.sessionId !== source.session.id ||
      ref.executionId !== target.connectionExecutionId ||
      !refKey.startsWith(`connection/${input.serverId}/`) ||
      !validId(refSuffix, 64) ||
      value.key === target.carrierKey ||
      value.key === refSuffix ||
      ref.commandId === command.id ||
      !validDigest(next.expectedConfigDigest) ||
      !closedKeys(target, [
        'carrierExecutionId',
        'carrierKey',
        'operationRef',
        'connectionExecutionId',
        'configDigest',
        'currentGeneration',
      ]) ||
      !closedKeys(target.operationRef, [
        'commandId',
        'sessionId',
        'originStoreId',
        'extensionId',
        'key',
        'executionId',
      ]) ||
      !closedKeys(next, ['kind', 'expectedConfigDigest', 'expectedReadSet']) ||
      next.kind !== 'source' ||
      next.expectedConfigDigest !== replacement.expectedConfigDigest ||
      mcpCanonical(next.expectedReadSet) !== mcpCanonical(replacement.expectedReadSet)
    )
      throw new McpAdapterError('operation_unverifiable');
  }
  async function resolveSource(
    input: { serverId: string; sessionId: string; executionId: string },
    { signal }: { signal: AbortSignal },
    replacement?: Replacement,
  ): Promise<McpScopedSourceResolution> {
    const source = await scope(input.sessionId);
    const own = await source.host.getExecution(input.executionId);
    if (
      !own ||
      own.originStoreId !== source.sourceScope.storeId ||
      own.sessionId !== source.session.id ||
      own.definitionVersion !== '1' ||
      !(replacement
        ? own.kind === 'job' && own.definitionId === 'builtin.mcp/mcp.reconnect'
        : ['mcp.connect', 'builtin.mcp/mcp.connect'].includes(own.definitionId))
    )
      throw new McpAdapterError('operation_unverifiable');
    const current = replacement ? observe(source) : null;
    const state: ReturnType<typeof observe> & {
      snapshot: McpSelectedSourceSnapshot;
      derivations?: readonly Derivation[];
    } = current
      ? {
          ...current,
          snapshot: select(current.capture, selection(source.sourceScope, source.root)).snapshot,
        }
      : await original(source, own);
    const expected = state.snapshot;
    if (replacement) await verifyReplacementParent(source, own, input, replacement);
    else if (
      !expected.selection.serverIds.includes(input.serverId) &&
      state.capture.servers.some(
        (server) =>
          server.id === input.serverId && server.reason === 'mcp_registry_package_config_required',
      )
    )
      throw new McpAdapterError('mcp_registry_package_config_required');

    let pinnedRegistry: Awaited<ReturnType<typeof registryCredentials.pin>> | undefined;
    let pinnedEnvironment: (() => void) | undefined;
    const assertCredentialFresh = () => {
      pinnedRegistry?.assertStoredCurrent();
      try {
        pinnedEnvironment?.();
      } catch {
        throw new McpAdapterError('mcp_registry_package_config_changed');
      }
    };
    const fresh = ({ signal }: { signal: AbortSignal }) => {
      assertSnapshot(source, expected, input.serverId, signal, state.derivations ?? []);
      assertCredentialFresh();
    };
    const now = assertSnapshot(source, expected, input.serverId, signal, state.derivations ?? []);
    const entry = now.state.entries.find((entry) => entry.server.id === input.serverId)!;
    const transport = configuration(entry, source.root)!;
    const configDigest = createMcpAdapter({ id: input.serverId, transport }).getCatalogue()
      .configDigest;
    if (
      replacement &&
      (configDigest !== replacement.expectedConfigDigest ||
        mcpCanonical(expected.readSet) !== mcpCanonical(replacement.expectedReadSet))
    )
      throw new McpAdapterError('mcp_source_stale');
    await acceptedMetadata(source, now.state, entry);
    fresh({ signal });
    const snapshotDigest = hash({ snapshot: expected, serverId: input.serverId });
    const captureDigest = replacement
      ? hash({ snapshot: expected, serverId: input.serverId, parentInputDigest: hash(own.input) })
      : snapshotDigest;
    const admit = async (
      binding: Parameters<McpLifecycleTransportPort['open']>[0],
      { signal }: { signal: AbortSignal },
    ) => {
      signal.throwIfAborted();
      const job = await source.host.getExecution(binding.executionId);
      if (
        job?.kind !== 'job' ||
        job.definitionId !== mcpSourceConnectionJobId ||
        job.definitionVersion !== '1' ||
        job.originStoreId !== source.sourceScope.storeId ||
        job.sessionId !== source.session.id ||
        !['dispatching', 'running'].includes(job.status) ||
        binding.originalStoreId !== job.originStoreId ||
        binding.sessionId !== job.sessionId ||
        binding.serverId !== input.serverId ||
        binding.configDigest !== configDigest ||
        object(job.input).parentExecutionId !== own.id ||
        object(job.input).parentInputDigest !== hash(own.input) ||
        object(job.input).captureDigest !== captureDigest ||
        object(job.input).configDigest !== configDigest ||
        object(job.input).originStoreId !== job.originStoreId ||
        !object(job.input).bootstrapId
      )
        throw new McpAdapterError('operation_unverifiable');
      if (replacement) {
        if (
          job.parentExecutionId !== own.id ||
          job.runId !== own.runId ||
          job.rootWorkCommandId !== own.rootWorkCommandId ||
          job.rootWorkSeq !== own.rootWorkSeq ||
          !closedKeys(job.input, [
            'serverId',
            'configDigest',
            'originStoreId',
            'key',
            'bootstrapId',
            'captureDigest',
            'parentExecutionId',
            'parentInputDigest',
          ]) ||
          typeof object(job.input).bootstrapId !== 'string' ||
          typeof object(job.input).key !== 'string' ||
          object(job.input).serverId !== input.serverId
        )
          throw new McpAdapterError('operation_unverifiable');
        const currentParent = await source.host.getExecution(own.id);
        if (!currentParent || hash(currentParent.input) !== hash(own.input))
          throw new McpAdapterError('operation_unverifiable');
        await verifyReplacementParent(source, currentParent, input, replacement);
      }
      fresh({ signal });
      const current = observe(source);
      await acceptedMetadata(
        source,
        current.state,
        current.state.entries.find((entry) => entry.server.id === input.serverId)!,
      );
      fresh({ signal });
    };
    const registry = registryCredential(source, entry);
    const check = connectionCheck(source, entry);
    let authenticated = false;
    let authorizationRevision = 0;
    let observeOpening: McpScopedSourceResolution['observeOpening'];
    if (check) {
      observeOpening = () => {
        const token = Symbol();
        if (openingChecks.size >= 512 && !openingChecks.has(check.slot)) return () => {};
        openingChecks.set(check.slot, token);
        return (result) => {
          if (openingChecks.get(check.slot) !== token) return;
          openingChecks.delete(check.slot);
          if (result === 'cancelled') return;
          const actualCheck = pinnedRegistry
            ? connectionCheck(source, entry, pinnedRegistry.revision)
            : check;
          actualCheck?.record(
            result === 'ready' ? (authenticated ? 'authenticated' : 'public') : 'blocked',
          );
        };
      };
    }
    let port: McpLifecycleTransportPort;
    if (transport.type === 'http') {
      const savedBinding = entry.userCredentialBinding ?? entry.credentialBinding;
      const policy = oauthPolicy(entry);
      let useUserOAuth = false;
      if (
        policy &&
        entry.server.source.kind === 'user' &&
        typeof options.credentialVault.readOwned === 'function'
      ) {
        try {
          useUserOAuth =
            (await options.credentialVault.readOwned(
              userMcpOAuthScope(profile.profileAccessKey, source.sourceScope.storeId, entry),
            )) !== null;
        } catch {
          /* The original target still reports unavailable/locked without widening authority. */
        }
      }
      // A temporary/manual-only host cannot silently become an OAuth authority.
      const oauth =
        policy && typeof options.credentialVault.readOwned === 'function'
          ? oauthTarget(source, entry, expected.readSet!, useUserOAuth ? 'user' : 'workspace')
          : null;
      port = createMcpHttpTransportPort({
        ...options.http,
        servers: [
          {
            id: input.serverId,
            url: transport.url,
            ...(registry
              ? {
                  registryCredential: {
                    header: registry.target.header,
                    async withHeaders(consume) {
                      if (!pinnedRegistry)
                        throw new McpAdapterError('mcp_registry_credential_required');
                      return pinnedRegistry.use(consume);
                    },
                    onUnauthorized() {
                      if (pinnedRegistry)
                        connectionCheck(source, entry, pinnedRegistry.revision)?.record('blocked');
                    },
                  },
                }
              : mcpHttpHeaders(entry.transport!, options.environment)),
            ...(savedBinding
              ? {
                  credential: {
                    broker,
                    async bind(binding, { signal }) {
                      await admit(binding, { signal });
                      fresh({ signal });
                      const identity: McpCredentialIdentity = {
                        profileId: profile.profileAccessKey,
                        originalStoreId: source.sourceScope.storeId,
                        workspaceId: source.workspace.id,
                        workspaceIdentity: source.identity,
                        sessionId: source.session.id,
                        connectionExecutionId: binding.executionId,
                        source: {
                          kind: entry.server.source.kind,
                          id: entry.server.source.pathDigest,
                          revision: entry.server.rawEntryDigest,
                        },
                        serverId: input.serverId,
                        configDigest,
                        authProfileId: savedBinding.authProfile,
                        policyRevision: hash(savedBinding),
                      };
                      const issued = broker.issue({
                        identity,
                        purpose: 'mcp.http',
                        credentialRef: savedBinding.vaultRef,
                        expiresAt: savedBinding.expiresAt,
                        revocationRevision: 0,
                      });
                      fresh({ signal });
                      return { ref: issued, identity, revocationRevision: 0 };
                    },
                  },
                }
              : oauth
                ? {
                    credential: {
                      broker,
                      canWriteOwned: true,
                      ...(!useUserOAuth
                        ? { authorizationRevision: () => authorizationRevision }
                        : {}),
                      async bind(binding, { signal }) {
                        await admit(binding, { signal });
                        fresh({ signal });
                        const status = await oauth.status(signal);
                        // An absent-auth server can still be unauthenticated. An unavailable vault is not permission to use a token.
                        if (status.status !== 'available') {
                          if (policy === 'auto') return null;
                          throw new McpAdapterError(
                            status.status === 'locked'
                              ? 'mcp_credential_store_locked'
                              : 'mcp_credential_store_unavailable',
                          );
                        }
                        if (!status.credentialPresent) return null;
                        const release = await oauth.acquire(signal);
                        let credential: Awaited<
                          ReturnType<ReturnType<typeof createMcpOAuthSession>['credential']>
                        > = null;
                        let failed = false;
                        let failure: unknown;
                        try {
                          credential = await oauth.session(signal).credential();
                        } catch (error) {
                          failed = true;
                          failure = error;
                        } finally {
                          try {
                            release();
                          } catch {
                            failed = true;
                            failure = new McpAdapterError('mcp_oauth_cleanup_unknown');
                          }
                        }
                        if (failed) throw failure;
                        if (!credential) return null;
                        fresh({ signal });
                        authenticated = true;
                        const identity: McpCredentialIdentity = {
                          profileId: profile.profileAccessKey,
                          originalStoreId: source.sourceScope.storeId,
                          workspaceId: source.workspace.id,
                          workspaceIdentity: source.identity,
                          sessionId: source.session.id,
                          connectionExecutionId: binding.executionId,
                          source: {
                            kind: entry.server.source.kind,
                            id: entry.server.source.pathDigest,
                            revision: entry.server.rawEntryDigest,
                          },
                          serverId: input.serverId,
                          configDigest,
                          authProfileId: String(object(entry.transport?.auth).profile ?? 'oauth'),
                          policyRevision: hash({
                            ownerDigest: oauth.ownedScope.ownerDigest,
                            tokenRevision: credential.tokenRevision,
                          }),
                        };
                        const originalRevision = credential.tokenRevision;
                        const issued = broker.issueOwned({
                          identity,
                          purpose: 'mcp.http',
                          expiresAt:
                            credential.expiresAt ??
                            (options.oauth?.now?.() ?? Date.now()) + 3600000,
                          revocationRevision: 0,
                          async resolve(signal) {
                            fresh({ signal });
                            const current = oauth.provider(signal);
                            try {
                              const token = await current.readAccessToken(originalRevision);
                              fresh({ signal });
                              return token;
                            } finally {
                              current.cancel();
                            }
                          },
                        });
                        return { ref: issued, identity, revocationRevision: 0 };
                      },
                    },
                  }
                : {}),
            ...(oauth
              ? {
                  onUnauthorized(_binding, { signal, authenticated, resourceMetadataUrl, scopes }) {
                    fresh({ signal });
                    if (
                      !oauthChallenges.has(oauth.ownedScope.ownerDigest) &&
                      oauthChallenges.size >= 512
                    )
                      throw new McpAdapterError('mcp_scope_limit');
                    check?.record('blocked');
                    oauthChallenges.set(oauth.ownedScope.ownerDigest, {
                      status: authenticated ? 'reauth_required' : 'login_required',
                      ...(resourceMetadataUrl ? { resourceMetadataUrl } : {}),
                      ...(scopes ? { scopes: [...scopes] } : {}),
                    });
                  },
                }
              : {}),
          },
        ],
        admit,
        assertFresh: (_binding, { signal }) => fresh({ signal }),
      });
    } else {
      if (!options.stdio) throw new McpAdapterError('mcp_stdio_asset_unavailable');
      assertLinuxAssets();
      const stdioEnvironment = mcpStdioEnvironment(entry.transport!, options.environment);
      const managed = entry.managedPlugin;
      const application =
        managed &&
        options.registryPackageEnvironment?.(
          source.workspace.id,
          managed.pluginId,
          input.serverId,
          managed.revision,
        );
      const appOwner = application &&
        managed && {
          storeId: source.sourceScope.storeId,
          pluginId: managed.pluginId,
          serverId: input.serverId,
          instance: application.instance,
          content: application.content,
        };
      const stdio = options.stdio;
      const wireName = (name: string) => (process.platform === 'win32' ? name.toUpperCase() : name);
      const makePort = (ownStage?: () => string) =>
        createMcpStdioTransportPort({
          ...stdio,
          controlBase: stdio.controlBase ?? profile.coordinationPath,
          servers: [
            {
              id: input.serverId,
              configuration: { ...transport, args: [...transport.args], env: { ...transport.env } },
              ...(entry.server.source.kind === 'user' || entry.managedPlugin
                ? {
                    environment:
                      application && appOwner && ownStage
                        ? {
                            names: [
                              ...stdioEnvironment.names,
                              ...application.fields.map(({ name }) => wireName(name)),
                              registryApplicationStageVariable,
                            ],
                            async resolve(_binding, context) {
                              const base = stdioEnvironment.resolve();
                              return registryEnvironment.read(
                                appOwner,
                                application,
                                (values, verify) => {
                                  fresh({ signal: context.signal });
                                  verify();
                                  pinnedEnvironment = verify;
                                  return {
                                    ...base,
                                    ...Object.fromEntries(
                                      Object.entries(values).map(([name, value]) => [
                                        wireName(name),
                                        value,
                                      ]),
                                    ),
                                    [registryApplicationStageVariable]: ownStage(),
                                  };
                                },
                              );
                            },
                          }
                        : stdioEnvironment,
                  }
                : {}),
            },
          ],
          allowedEnvNames: Object.keys(transport.env),
          async admit(binding, options) {
            await admit(binding, options);
            assertLinuxAssets();
          },
          assertFresh: (_binding, { signal }) => {
            fresh({ signal });
            assertLinuxAssets();
          },
        });
      if (application) {
        const registryRuntime = options.registryRuntime;
        if (!registryRuntime || !appOwner) throw new McpAdapterError('mcp_stdio_asset_unavailable');
        port = {
          async open(binding, context) {
            let stage: ReturnType<RegistryRuntime['ownApplicationStage']> | undefined;
            const owned = await makePort(() => {
              stage = registryRuntime.ownApplicationStage();
              return stage.name;
            }).open(binding, context);
            return {
              ...owned,
              readStartupFailure() {
                const evidence = owned.readProcessEvidence?.();
                if (!evidence) return;
                let exit: number | null | undefined;
                if (evidence.coverage === 'windows-job-members') exit = evidence.server?.exitCode;
                else if (evidence.coverage === 'mcp-owned-pid-namespace')
                  exit = evidence.process.namespace?.root?.waitReceipt?.code;
                else exit = evidence.server?.exit?.code;
                const failure = Object.values(registryLocalStartupFailure).find(
                  (candidate) => candidate.exit === exit,
                );
                return failure ? new McpAdapterError(failure.code) : undefined;
              },
              stopped: owned.stopped.then((proof) => {
                if (proof.supervision === 'ended') {
                  try {
                    stage?.reclaim();
                  } catch {
                    // Filesystem cleanup can fail independently of the exact process stop proof.
                  }
                }
                return proof;
              }),
            };
          },
        };
      } else port = makePort();
    }
    if (replacement) {
      fresh({ signal });
      const binding = {
        sessionId: source.session.id,
        originStoreId: own.originStoreId,
        serverId: input.serverId,
        configDigest,
        parentInputDigest: hash(own.input),
        captureDigest,
      };
      const prior = replacements.get(own.id);
      if (
        (prior && mcpCanonical(prior) !== mcpCanonical(binding)) ||
        (!prior && replacements.size >= 512)
      )
        throw new McpAdapterError('mcp_scope_limit');
      replacements.set(own.id, Object.freeze(binding));
    }
    return Object.freeze({
      label: entry.server.name,
      ...(entry.managedPlugin
        ? {
            managedPublicationSource: Object.freeze({
              pluginId: entry.managedPlugin.pluginId,
              workspaceId: source.workspace.id,
              revision: entry.managedPlugin.revision,
            }),
          }
        : {}),
      async loginAfterToolFailure(
        toolContext: import('@kite-ai/agent/extensions').ToolContext,
      ): Promise<Json> {
        fresh({ signal: toolContext.signal });
        const actualTool = await source.host.getExecution(toolContext.executionId);
        const actualRun = actualTool?.runId ? await source.host.getRun(actualTool.runId) : null;
        const actor = actualRun ? await source.host.getCommand(actualRun.originCommandId) : null;
        if (
          actualTool?.kind !== 'tool' ||
          actualTool.originStoreId !== source.sourceScope.storeId ||
          actualTool.sessionId !== source.session.id ||
          toolContext.sessionId !== source.session.id ||
          !actualRun ||
          !actor ||
          actor.subjectId !== options.observerSubjectId ||
          !['dispatching', 'running'].includes(actualTool.status) ||
          actualTool.cancelRequestedAt !== null
        )
          throw new McpAdapterError('mcp_provider_action_scope_invalid');
        const authSource = await scope(toolContext.sessionId);
        const observed = observe(authSource);
        const configured = observed.capture.servers.find((server) => server.id === input.serverId);
        if (!configured?.admitted || configured.configDigest !== configDigest)
          throw new McpAdapterError('mcp_provider_action_source_changed');
        const target = oauthTarget(
          authSource,
          observed.state.entries.find((entry) => entry.server.id === input.serverId)!,
          observed.capture.readSet,
        );
        if (!target?.loginAllowed) throw new McpAdapterError('mcp_oauth_login_unavailable');
        const authCommand = await source.host.invokeActionFromTool({
          parentExecutionId: toolContext.executionId,
          expectedStoreId: source.sourceScope.storeId,
          commandId: randomUUID(),
          sessionId: source.session.id,
          subjectId: actor.subjectId,
          request: {
            kind: 'extension.invoke',
            extensionId: mcpSourcesExtensionId,
            actionId: 'mcp.auth.login',
            definitionVersion: '1',
            input: {
              serverId: input.serverId,
              expectedReadSet: observed.capture.readSet as unknown as Json,
            },
          },
        });
        const deadline = Date.now() + 180000;
        while (Date.now() < deadline) {
          toolContext.signal.throwIfAborted();
          const current = await source.host.getCommand(authCommand.id);
          const executionId = object(current?.receipt).executionId;
          if (typeof executionId === 'string') {
            const execution = await source.host.getExecution(executionId);
            if (
              execution &&
              execution.kind === 'job' &&
              execution.parentExecutionId === actualTool.id &&
              execution.originStoreId === source.sourceScope.storeId &&
              execution.sessionId === source.session.id &&
              execution.definitionId === `${mcpSourcesExtensionId}/mcp.auth.login` &&
              execution.definitionVersion === '1' &&
              ['succeeded', 'failed', 'cancelled', 'outcome_unknown'].includes(execution.status)
            ) {
              const detail = object(object(execution.result).details);
              if (execution.status === 'succeeded' && detail.code === 'mcp_oauth_authenticated') {
                fresh({ signal: toolContext.signal });
                // The owned login completed and published material before this receipt.
                // Preserve the failed RPC; only later requests may rebind.
                authorizationRevision++;
              }
              const approvalDenied =
                execution.status === 'failed' &&
                execution.authorization?.dispatched === false &&
                execution.authorization.human?.state === 'answered' &&
                execution.authorization.human.decision === 'deny' &&
                detail.adapterAttempted === false &&
                detail.code === 'approval_denied';
              return {
                commandId: authCommand.id,
                executionId,
                status: execution.status,
                ...(approvalDenied ? { approvalDenied: true } : {}),
                ...(execution.status === 'failed' &&
                !approvalDenied &&
                typeof detail.code === 'string'
                  ? { failureCode: detail.code }
                  : {}),
              };
            }
          }
          await new Promise<void>((resolve, reject) => {
            const abort = () => {
              clearTimeout(timer);
              reject(toolContext.signal.reason);
            };
            const timer = setTimeout(() => {
              toolContext.signal.removeEventListener('abort', abort);
              resolve();
            }, 100);
            if (toolContext.signal.aborted) abort();
            else toolContext.signal.addEventListener('abort', abort, { once: true });
          });
        }
        return { commandId: authCommand.id, status: 'outcome_unknown' };
      },
      server: seal({
        id: input.serverId,
        transport,
        ...(typeof entry.transport?.timeout === 'number'
          ? { limits: { timeoutMs: entry.transport.timeout } }
          : {}),
      }),
      captureDigest,
      snapshotDigest,
      transportPort: port,
      ...(transport.type === 'stdio' &&
      entry.managedPlugin &&
      options.isRegistryStdioSource?.(source.workspace.id, entry.managedPlugin, input.serverId)
        ? { startupTimeoutMs: 60_000 }
        : {}),
      ...(registry
        ? {
            assertCredentialFresh,
            async prepareOpening(
              ...[binding, context]: Parameters<McpLifecycleTransportPort['open']>
            ) {
              await admit(binding, context);
              pinnedRegistry = await registryCredentials.pin(
                registry.identity,
                registry.target,
                () => {
                  fresh({ signal: context.signal });
                  const current = registryCredential(source, entry);
                  if (!current || mcpCanonical(current.target) !== mcpCanonical(registry.target))
                    throw new McpAdapterError('mcp_registry_credential_scope_changed');
                },
              );
              authenticated = true;
            },
          }
        : transport.type === 'stdio' && entry.managedPlugin
          ? {
              async prepareOpening(
                ...[binding, context]: Parameters<McpLifecycleTransportPort['open']>
              ) {
                await admit(binding, context);
                try {
                  if (!options.preparePluginStdio) throw Error('plugin_mcp_source_unavailable');
                  await options.preparePluginStdio(
                    source.workspace.id,
                    entry.managedPlugin!,
                    input.serverId,
                    context.signal,
                  );
                } catch (error) {
                  context.signal.throwIfAborted();
                  if (
                    error instanceof Error &&
                    error.message === 'mcp_registry_python_verification_failed'
                  )
                    throw new McpAdapterError('mcp_registry_python_verification_failed');
                  throw new McpAdapterError('plugin_mcp_stdio_preparation_failed');
                }
                fresh({ signal: context.signal });
              },
            }
          : {}),
      ...(observeOpening ? { observeOpening } : {}),
      assertFresh: fresh,
      ...(!replacement &&
      source.session.parentSessionId === null &&
      !expected.inheritance &&
      !state.derivations?.length &&
      entry.server.source.kind === 'user' &&
      transport.type === 'stdio'
        ? {
            assertToolResultFresh: ({ signal }: { signal: AbortSignal }) => {
              assertSnapshot(source, expected, input.serverId, signal, [], true);
            },
          }
        : {}),
    });
  }
  const sourcePort: McpScopedSourcePort = {
    resolve: (input, options) => resolveSource(input, options),
    resolveReplacement: (input, options) => resolveSource(input, options, input),
  };
  function page(servers: McpSourceCapture['servers'], input: Json) {
    const request = object(input),
      limit = Number(request.limit ?? 100);
    const remaining = [...servers]
      .sort((a, b) => a.id.localeCompare(b.id))
      .filter((server) => !request.afterId || server.id > String(request.afterId));
    const items = remaining.slice(0, limit);
    return { items, nextAfterId: remaining.length > limit ? items.at(-1)!.id : null };
  }
  async function directory(input: Json, context: ActionContext): Promise<ToolResult> {
    try {
      const source = await scope(context.sessionId),
        own = await source.host.getExecution(context.executionId);
      if (
        !own ||
        own.originStoreId !== source.sourceScope.storeId ||
        own.sessionId !== context.sessionId ||
        own.definitionId !== mcpSourcesDirectoryToolId ||
        own.definitionVersion !== '1'
      )
        throw new McpAdapterError('operation_unverifiable');
      const state = await original(source, own);
      for (const id of state.snapshot.selection.serverIds)
        assertSnapshot(
          source,
          state.snapshot,
          id,
          context.signal,
          'derivations' in state && Array.isArray(state.derivations) ? state.derivations : [],
        );
      return {
        outcome: 'succeeded',
        content: JSON.stringify({
          source: 'local_mcp_metadata',
          ...(() => {
            const request = object(input),
              cursor = request.cursor;
            let afterId: string | undefined;
            if (cursor !== undefined) {
              if (typeof cursor !== 'string' || cursor.length > 4096)
                throw new McpAdapterError('mcp_source_cursor_invalid');
              const bytes = Buffer.from(cursor, 'base64url'),
                position = JSON.parse(bytes.toString('utf8'));
              if (
                bytes.toString('base64url') !== cursor ||
                !Array.isArray(position) ||
                position.length !== 3 ||
                position[0] !== context.sessionId ||
                position[1] !== state.snapshot.scopeDigest ||
                typeof position[2] !== 'string'
              )
                throw new McpAdapterError('mcp_source_cursor_invalid');
              afterId = position[2];
            }
            const { items, nextAfterId } = page(state.snapshot.servers, {
              ...(afterId ? { afterId } : {}),
              ...(request.limit === undefined ? {} : { limit: request.limit }),
            });
            return {
              items,
              next_cursor:
                nextAfterId === null
                  ? null
                  : Buffer.from(
                      JSON.stringify([context.sessionId, state.snapshot.scopeDigest, nextAfterId]),
                    ).toString('base64url'),
            };
          })(),
          scopeDigest: state.snapshot.scopeDigest,
        }),
        details: { connectionAttempted: false, credentialLookupAttempted: false },
      };
    } catch (error) {
      return {
        outcome: context.signal.aborted ? 'cancelled' : 'failed',
        content:
          error instanceof AgentError ||
          error instanceof McpAdapterError ||
          error instanceof ConfigurationError
            ? error.message
            : 'mcp_source_unavailable',
        details: { connectionAttempted: false, credentialLookupAttempted: false },
      };
    }
  }
  async function saveMetadata(
    kind: 'approval' | 'credential',
    input: Json,
    context: ActionContext,
  ): Promise<ToolResult> {
    let mutation:
      | { commandId: string; expectedStoreId: string; subjectId: string; requestDigest: string }
      | undefined;
    let published = false;
    const failure = (code: string): ToolResult => ({
      outcome: context.signal.aborted ? 'cancelled' : 'failed',
      content: code,
      details: { effectAttempted: false },
    });
    try {
      const request = object(input),
        source = await scope(context.sessionId),
        host = source.host;
      const own = await host.getExecution(context.executionId);
      const command = own?.originCommandId ? await host.getCommand(own.originCommandId) : null;
      const actionId = kind === 'approval' ? 'mcp.source.approve' : 'mcp.credential.bind';
      if (
        !own ||
        !command ||
        own.originStoreId !== source.sourceScope.storeId ||
        own.sessionId !== context.sessionId ||
        own.definitionId !== `${mcpSourcesExtensionId}/${actionId}` ||
        own.definitionVersion !== '1' ||
        command.originStoreId !== source.sourceScope.storeId ||
        command.sessionId !== context.sessionId
      )
        return failure('operation_unverifiable');
      const observed = observe(source),
        entry = observed.state.entries.find((entry) => entry.server.id === request.serverId);
      if (
        kind === 'approval' &&
        entry?.server.reason === 'mcp_registry_package_config_required' &&
        mcpCanonical(observed.capture.readSet) === mcpCanonical(request.expectedReadSet)
      )
        return failure('mcp_registry_package_config_required');
      if (
        !entry?.binding ||
        !entry.transport ||
        mcpCanonical(observed.capture.readSet) !== mcpCanonical(request.expectedReadSet)
      )
        return failure('mcp_source_conflict');
      if (kind === 'approval' && entry.server.source.kind !== 'workspace')
        return failure('mcp_source_approval_not_required');
      const auth = object(entry.transport.auth);
      if (kind === 'credential' && auth.type !== 'credential')
        return failure('mcp_auth_unavailable');
      if (!context.requestInteractionWithReceipt) return failure('mcp_source_decision_unavailable');
      context.signal.throwIfAborted();
      const question: Json = {
        kind: kind === 'approval' ? 'mcp_source_approval' : 'mcp_credential_binding',
        executionId: own.id,
        originalStoreId: source.sourceScope.storeId,
        sessionId: context.sessionId,
        server: entry.server as unknown as Json,
        readSet: observed.capture.readSet as unknown as Json,
        ...(kind === 'approval' && entry.managedPlugin
          ? { managedPlugin: entry.managedPlugin as unknown as Json }
          : {}),
        ...(kind === 'credential'
          ? {
              authProfileDigest: hash(auth.profile),
              credentialReferenceDigest: hash(auth.credentialRef),
              expiresAt: request.expiresAt!,
              choices: ['bind', 'revoke', 'cancel'],
            }
          : {
              choices: ['approved', 'rejected', 'cancel'],
              schema: {
                type: 'object',
                additionalProperties: false,
                required: ['decision'],
                properties: {
                  decision: { type: 'string', enum: ['approved', 'rejected', 'cancel'] },
                },
              },
            }),
        instruction:
          'Decide this exact private configured source fingerprint. This does not connect or grant any Tool permission.',
      };
      const accepted = await context.requestInteractionWithReceipt({
        kind: 'question',
        request: question,
      });
      context.signal.throwIfAborted();
      const actual = await host.getInteraction({
        expectedStoreId: source.sourceScope.storeId,
        sessionId: context.sessionId,
        interactionId: accepted.interactionId,
      });
      if (
        actual?.kind !== 'question' ||
        actual.state !== 'answered' ||
        actual.originStoreId !== source.sourceScope.storeId ||
        actual.sessionId !== context.sessionId ||
        actual.executionId !== own.id ||
        actual.runId !== own.runId ||
        actual.subjectId !== command.subjectId ||
        actual.definitionId !== own.definitionId ||
        actual.definitionVersion !== '1' ||
        actual.acceptedDecisionRevision !== accepted.decisionRevision ||
        accepted.originStoreId !== actual.originStoreId ||
        accepted.sessionId !== actual.sessionId ||
        accepted.runId !== actual.runId ||
        accepted.executionId !== actual.executionId ||
        mcpCanonical(actual.request) !== mcpCanonical(question) ||
        mcpCanonical(accepted.request) !== mcpCanonical(question) ||
        mcpCanonical(actual.answer) !== mcpCanonical(accepted.answer) ||
        accepted.answer.kind !== 'question'
      )
        return failure('mcp_source_decision_invalid');
      const decision = String(object(accepted.answer.answers).decision ?? '');
      const proof = {
        decisionId: `${actual.id}@${accepted.decisionRevision}`,
        storeId: actual.originStoreId,
        sessionId: actual.sessionId,
        interactionId: actual.id,
        acceptedRevision: accepted.decisionRevision,
        subjectId: actual.subjectId,
        requestDigest: hash(question),
        recordedAt: Date.now(),
      };
      if (decision === 'cancel')
        return {
          outcome: 'cancelled',
          content: 'mcp_source_decision_cancelled',
          details: {
            effectAttempted: false,
            ...(kind === 'approval' ? { decision: 'cancel', proof: proof as unknown as Json } : {}),
          },
        };
      if (
        !(kind === 'approval' ? ['approved', 'rejected'] : ['bind', 'revoke']).includes(
          String(decision),
        )
      )
        return failure('mcp_source_decision_invalid');
      const value: McpSourceApproval | McpSourceCredentialBinding =
        kind === 'approval'
          ? {
              ...entry.binding,
              kind: 'mcp_source_approval',
              decision: decision as 'approved' | 'rejected',
              proof,
            }
          : {
              ...entry.binding,
              kind: 'mcp_credential_binding',
              authProfile: String(auth.profile),
              purpose: 'mcp.http',
              vaultRef: String(auth.credentialRef),
              expiresAt: Number(request.expiresAt),
              revoked: decision === 'revoke',
              proof,
            };
      mutation = {
        commandId: `mcp-source-${own.id}`,
        expectedStoreId: source.sourceScope.storeId,
        subjectId: command.subjectId,
        requestDigest: hash({ executionId: own.id, inputDigest: hash(own.input), value }),
      };
      const target = kind === 'approval' ? observed.state.approvals : observed.state.bindings;
      const begun = await host.beginHostMutation({
        ...mutation,
        kind: 'config.user.write',
        scope: 'user',
        safeRequest: { scope: 'user', ifMatch: target.etag!, operationCount: 1 },
      });
      if (!begun.created)
        return {
          outcome:
            begun.record.state === 'applied'
              ? 'succeeded'
              : begun.record.state === 'failed'
                ? 'failed'
                : 'outcome_unknown',
          content: `mcp_source_mutation_${begun.record.state}`,
          details: { mutation: begun.record as unknown as Json },
        };
      context.signal.throwIfAborted();
      const receipt = writeMcpSourceMetadata({
        ...source.sourceOptions,
        variables: options.variables?.() ?? {},
        expectedReadSet: request.expectedReadSet as unknown as McpSourceReadSet,
        value,
        validateDecision: (saved, binding) => {
          context.signal.throwIfAborted();
          return (
            mcpCanonical(saved) === mcpCanonical(proof) &&
            mcpCanonical(binding) === mcpCanonical(entry.binding)
          );
        },
        afterPublication: () => {
          published = true;
        },
      });
      try {
        const record = await host.finishHostMutation({
          ...mutation,
          state: 'applied',
          receipt: { status: 'applied', etag: receipt.etag },
        });
        return {
          outcome: 'succeeded',
          content:
            kind === 'approval'
              ? 'Exact MCP source decision saved; no connection or Tool grant created'
              : 'Exact credential binding metadata saved; no vault lookup or connection created',
          details: {
            mutation: record as unknown as Json,
            recordKey: receipt.recordKey,
            decision,
            proof: proof as unknown as Json,
            connectionAttempted: false,
            credentialLookupAttempted: false,
          },
        };
      } catch {
        return {
          outcome: 'outcome_unknown',
          content: 'mutation_outcome_unknown',
          details: { mutationId: mutation.commandId },
        };
      }
    } catch (error) {
      const code =
        error instanceof AgentError ||
        error instanceof McpAdapterError ||
        error instanceof ConfigurationError
          ? error.message
          : 'mcp_source_unavailable';
      if (mutation) {
        const uncertain = published || code === 'mcp_source_publication_unknown';
        try {
          await runtime().finishHostMutation({
            ...mutation,
            state: uncertain ? 'outcome_unknown' : 'failed',
            receipt: { status: uncertain ? 'outcome_unknown' : 'failed', code },
          });
        } catch {
          return {
            outcome: 'outcome_unknown',
            content: 'mutation_outcome_unknown',
            details: { mutationId: mutation.commandId },
          };
        }
        if (uncertain)
          return {
            outcome: 'outcome_unknown',
            content: code,
            details: { mutationId: mutation.commandId },
          };
      }
      return failure(code);
    }
  }
  // Private, single-flight admission for this operation only. Recovery cannot
  // recreate an authorization signal or retry an action with an uncertain effect.
  const registrationAdmissions = new Map<
    string,
    {
      parent: string;
      store: string;
      session: string;
      subject: string;
      digest: string;
    }
  >();
  async function registerFromConversation(input: Json, context: ToolContext): Promise<ToolResult> {
    const failed = (content: string): ToolResult => ({ outcome: 'failed', content });
    const source = await scope(context.sessionId);
    const host = source.host;
    const parent = await host.getExecution(context.executionId);
    const run = context.runId && (await host.getRun(context.runId));
    const actor = run && (await host.getCommand(run.originCommandId));
    const subject = options.observerSubjectId;
    if (
      !subject ||
      !parent ||
      !run ||
      !run.isActive ||
      !actor ||
      actor.subjectId !== subject ||
      actor.cancelRequestedAt !== null ||
      parent.kind !== 'tool' ||
      parent.definitionId !== mcpSourceRegistrationToolId ||
      parent.definitionVersion !== '1' ||
      parent.runId !== run.id ||
      parent.sessionId !== source.session.id ||
      parent.originStoreId !== source.sourceScope.storeId ||
      parent.cancelRequestedAt !== null ||
      !['dispatching', 'running'].includes(parent.status) ||
      !context.requestInteractionWithReceipt
    )
      return failed('mcp_source_registration_unavailable');
    const ask = context.requestInteractionWithReceipt;
    const owner = {
      storeId: source.sourceScope.storeId,
      sessionId: source.session.id,
      workspaceId: source.workspace.id,
      runId: run.id,
      executionId: parent.id,
      subjectId: subject,
    };
    const prepared = await prepareConversationMcpRegistration(input, owner, context.signal, {
      async observe(_, proposed) {
        const fresh = await scope(owner.sessionId);
        if (
          fresh.sourceScope.storeId !== owner.storeId ||
          fresh.workspace.id !== owner.workspaceId ||
          hash(fresh.identity) !== hash(source.identity)
        )
          throw new AgentError('mcp_source_scope_invalid');
        const current = observe(fresh);
        const { readSet } = current.capture;
        const conflict = conversationMcpRegistrationConflict(
          proposed,
          current.state.entries.map(({ server, transport }) => ({
            name: server.name,
            source: server.source.kind,
            ...(transport?.type === 'http' && typeof transport.url === 'string'
              ? { url: transport.url }
              : {}),
          })),
        );
        return { readSet, digest: hash(readSet), ...(conflict ? { conflict } : {}) };
      },
      async ask(question) {
        const request = {
          ...question,
          title: '添加 MCP 服务',
          schema: {
            title: '添加 MCP 服务',
            description: `${question.name} · ${question.url}\n仅作用于当前工作区，不会立即连接或登录。`,
            type: 'object',
            additionalProperties: false,
            required: ['decision'],
            properties: {
              decision: {
                title: '添加到当前工作区并允许连接？',
                oneOf: [
                  { const: 'approved', title: '添加并允许连接' },
                  { const: 'rejected', title: '拒绝' },
                  { const: 'cancel', title: '取消' },
                ],
              },
            },
          },
        } as unknown as Json;
        const accepted = await ask({ kind: 'question', request });
        return { id: accepted.interactionId, revision: accepted.decisionRevision };
      },
      async accepted(_, id) {
        const actual = await host.getInteraction({
          expectedStoreId: owner.storeId,
          sessionId: owner.sessionId,
          interactionId: id,
        });
        if (
          !actual ||
          actual.kind !== 'question' ||
          actual.state !== 'answered' ||
          actual.originStoreId !== owner.storeId ||
          actual.sessionId !== owner.sessionId ||
          actual.runId !== owner.runId ||
          actual.executionId !== owner.executionId ||
          actual.subjectId !== subject ||
          actual.definitionId !== parent.definitionId ||
          actual.definitionVersion !== '1' ||
          actual.answer?.kind !== 'question' ||
          !actual.acceptedDecisionRevision
        )
          return null;
        const decision = object(actual.answer.answers).decision;
        if (decision !== 'approved' && decision !== 'rejected' && decision !== 'cancel')
          return null;
        return {
          id: actual.id,
          revision: actual.acceptedDecisionRevision,
          decision,
          question: actual.request as unknown as RegistrationQuestion,
        };
      },
    });
    if (prepared.status === 'conflict')
      return failed(
        {
          workspace_name_exists:
            'MCP source name already exists in this workspace. No source was added. Choose a different name.',
          user_name_exists:
            'A user-level MCP source already uses this name. No source was added. Choose a different name to avoid hiding the existing source.',
          workspace_endpoint_exists:
            'This MCP endpoint already exists in this workspace. No duplicate was added.',
        }[prepared.conflict],
      );
    if (prepared.status !== 'prepared') return failed('mcp_source_registration_' + prepared.status);
    const commandId =
      'mcp-register-' + hash([owner, prepared.interactionId, prepared.decisionRevision]);
    const request = {
      ...prepared.action,
      input: {
        ...prepared.action.input,
        expectedReadSet: prepared.action.input.expectedReadSet as unknown as Json,
      },
    };
    if (registrationAdmissions.has(commandId))
      return { outcome: 'outcome_unknown', content: 'mcp_source_registration_already_submitted' };
    registrationAdmissions.set(commandId, {
      parent: parent.id,
      store: owner.storeId,
      session: owner.sessionId,
      subject,
      digest: hash(request),
    });
    try {
      context.signal.throwIfAborted();
      const command = await host.invokeActionFromTool({
        parentExecutionId: parent.id,
        expectedStoreId: owner.storeId,
        sessionId: owner.sessionId,
        subjectId: subject,
        commandId,
        request,
      });
      const childId = object(command.receipt).executionId;
      const child = typeof childId === 'string' ? await host.getExecution(childId) : null;
      if (
        child?.parentExecutionId === parent.id &&
        child.originCommandId === commandId &&
        child.originStoreId === owner.storeId &&
        child.sessionId === owner.sessionId &&
        child.definitionVersion === '1' &&
        child.definitionId === mcpSourcesExtensionId + '/mcp.source.add'
      ) {
        if (child.status === 'succeeded') {
          // The clicked registration question also approves this exact newly written source.
          // Publish no approval until the existing add Action has a settled receipt.
          const incomplete: ToolResult = {
            outcome: 'outcome_unknown',
            content:
              'MCP source was saved, but permission to connect could not be confirmed. No connection was made.',
          };
          try {
            context.signal.throwIfAborted();
            const fresh = await scope(owner.sessionId);
            if (
              fresh.sourceScope.storeId !== owner.storeId ||
              fresh.workspace.id !== owner.workspaceId ||
              hash(fresh.identity) !== hash(source.identity)
            )
              return incomplete;
            const current = observe(fresh);
            const entry = current.state.entries.find(
              (item) => item.server.name === request.input.name,
            );
            const question = await host.getInteraction({
              expectedStoreId: owner.storeId,
              sessionId: owner.sessionId,
              interactionId: prepared.interactionId,
            });
            if (!entry?.binding || !question) return incomplete;
            const proof: McpSourceDecisionProof = {
              decisionId: `${question.id}@${prepared.decisionRevision}`,
              storeId: owner.storeId,
              sessionId: owner.sessionId,
              interactionId: question.id,
              acceptedRevision: prepared.decisionRevision,
              subjectId: owner.subjectId,
              requestDigest: hash(question.request),
              recordedAt: Date.now(),
            };
            if (!(await acceptsRegistrationApproval(fresh, entry, proof, question)))
              return incomplete;
            const binding = entry.binding;
            context.signal.throwIfAborted();
            writeMcpSourceMetadata({
              ...fresh.sourceOptions,
              expectedReadSet: current.capture.readSet,
              value: { ...binding, kind: 'mcp_source_approval', decision: 'approved', proof },
              validateDecision(saved, selected) {
                context.signal.throwIfAborted();
                return hash(saved) === hash(proof) && hash(selected) === hash(binding);
              },
            });
            return {
              outcome: 'succeeded',
              content:
                'MCP source added to this workspace and approved for a later connection. No connection or login was attempted.',
            };
          } catch {
            return incomplete;
          }
        }
        if (child.status === 'failed' || child.status === 'cancelled')
          return { outcome: child.status, content: 'mcp_source_registration_' + child.status };
      }
      return { outcome: 'outcome_unknown', content: 'mcp_source_registration_outcome_unknown' };
    } catch {
      return { outcome: 'outcome_unknown', content: 'mcp_source_registration_outcome_unknown' };
    } finally {
      registrationAdmissions.delete(commandId);
    }
  }
  const entryMutations = createMcpSourceEntryMutations({
    runtime,
    profileAccessKey: profile.profileAccessKey,
    observerSubjectId: options.observerSubjectId,
    readSetSchema,
    registrationParent(command, execution) {
      const admission = registrationAdmissions.get(command.id);
      if (
        admission &&
        execution.parentExecutionId === admission.parent &&
        command.originStoreId === admission.store &&
        command.sessionId === admission.session &&
        command.subjectId === admission.subject &&
        command.requestDigest === admission.digest
      )
        return admission.parent;
      return undefined;
    },
    async scope(sessionId) {
      const source = await scope(sessionId);
      return {
        workspaceId: source.workspace.id,
        sourceOptions: () => ({ ...source.sourceOptions, variables: options.variables?.() ?? {} }),
        async prepareRemoval(serverId, readSet, signal) {
          const current = observe(source),
            entry = current.state.entries.find((value) => value.server.id === serverId);
          if (!entry || mcpCanonical(current.capture.readSet) !== mcpCanonical(readSet))
            throw new McpOAuthSessionError('mcp_oauth_scope_changed');
          if (!oauthPolicy(entry)) return null;
          if (
            typeof options.credentialVault.readOwned !== 'function' &&
            oauthPolicy(entry) === 'auto'
          )
            return null;
          const target = oauthTarget(source, entry, readSet),
            release = await target.acquire(signal),
            vault = options.credentialVault as McpOAuthVault;
          return {
            release,
            async present() {
              target.assertFresh(signal);
              const status = await vault.statusOwned(target.ownedScope);
              target.assertFresh(signal);
              if (status !== 'available')
                throw new McpOAuthSessionError(
                  status === 'locked'
                    ? 'mcp_credential_store_locked'
                    : 'mcp_credential_store_unavailable',
                );
              const present = (await vault.readOwned(target.ownedScope)) !== null;
              target.assertFresh(signal);
              return present;
            },
            async clear(receipt) {
              const expected: McpSourceReadSet = {
                ...readSet,
                ...(receipt.target.source.kind === 'user'
                  ? { user: { ...readSet.user, etag: receipt.newEtag } }
                  : { workspace: { ...readSet.workspace!, etag: receipt.newEtag } }),
              };
              const afterFresh = () => {
                signal.throwIfAborted();
                const lexical = resolve(fileURLToPath(new URL(source.workspace.rootUri))),
                  stat = lstatSync(lexical),
                  root = realpathSync(lexical),
                  canonical = lstatSync(root);
                if (
                  !stat.isDirectory() ||
                  stat.isSymbolicLink() ||
                  !canonical.isDirectory() ||
                  canonical.isSymbolicLink() ||
                  stat.dev !== canonical.dev ||
                  stat.ino !== canonical.ino ||
                  hash({ root, dev: stat.dev, ino: stat.ino }) !== source.identity ||
                  mcpCanonical(observe(source).capture.readSet) !== mcpCanonical(expected)
                )
                  throw new McpOAuthSessionError('mcp_oauth_scope_changed');
              };
              if (
                receipt.kind !== 'remove' ||
                receipt.target.serverId !== serverId ||
                receipt.target.rawEntryDigest !== entry.server.rawEntryDigest ||
                mcpCanonical(receipt.target.source) !== mcpCanonical(entry.server.source)
              )
                throw new McpOAuthSessionError('mcp_oauth_scope_changed');
              const session = createMcpOAuthSession({
                vault,
                scope: target.ownedScope,
                serverUrl: String(entry.transport!.url),
                signal,
                assertFresh: afterFresh,
                openBrowser: options.oauth?.openBrowser ?? openMcpOAuthBrowser,
              });
              await session.clear();
            },
          };
        },
        validatePublication() {
          const lexical = resolve(fileURLToPath(new URL(source.workspace.rootUri)));
          const stat = lstatSync(lexical),
            root = realpathSync(lexical),
            canonical = lstatSync(root);
          if (
            !stat.isDirectory() ||
            stat.isSymbolicLink() ||
            !canonical.isDirectory() ||
            canonical.isSymbolicLink() ||
            stat.dev !== canonical.dev ||
            stat.ino !== canonical.ino ||
            root !== source.root ||
            hash({ root, dev: stat.dev, ino: stat.ino }) !== source.identity
          )
            throw new AgentError('workspace_configuration_unavailable');
        },
      };
    },
  });
  const oauthActions = createMcpOAuthActions({
    runtime,
    observerSubjectId: options.observerSubjectId,
    readSetSchema,
    async resolve(sessionId, serverId, readSet) {
      const source = await scope(sessionId),
        current = observe(source);
      if (mcpCanonical(current.capture.readSet) !== mcpCanonical(readSet))
        throw new McpOAuthSessionError('mcp_oauth_scope_changed');
      const entry = current.state.entries.find((value) => value.server.id === serverId);
      if (!entry) throw new McpOAuthSessionError('mcp_oauth_not_available');
      await acceptedMetadata(source, current.state, entry);
      const target = oauthTarget(source, entry, readSet);
      target.assertFresh(new AbortController().signal);
      return target;
    },
  });
  const extension: Extension = {
    id: mcpSourcesExtensionId,
    version: '1',
    apiMajor: 1,
    tools: [
      {
        id: mcpSourceRegistrationToolId,
        version: '1',
        model: { name: 'propose_mcp_source', snakeCase: true },
        description:
          'Propose adding a user-supplied remote HTTPS MCP endpoint to the current workspace. Requires explicit user confirmation. Does not connect or grant trust.',
        inputSchema: {
          type: 'object',
          additionalProperties: false,
          required: ['name', 'url'],
          properties: {
            name: { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$' },
            url: { type: 'string', minLength: 9, maxLength: 2048 },
          },
        },
        execute: registerFromConversation,
      },
      {
        id: mcpSourcesDirectoryToolId,
        version: '1',
        model: { name: 'list_mcp_sources', snakeCase: true, resultVersion: '1' },
        description:
          'List selected MCP servers before connecting. Copy the exact server_id into connect_mcp_server; name is only a display name. This read does not connect or authorize tools.',
        formatModelResult({ result, body }) {
          if (result.outcome !== 'succeeded' || body !== undefined) return;
          const value = object(JSON.parse(result.content));
          if (
            value.source !== 'local_mcp_metadata' ||
            !Array.isArray(value.items) ||
            value.items.some((item) => typeof object(item).id !== 'string')
          )
            return;
          const { items, ...metadata } = value;
          return JSON.stringify({
            ...metadata,
            items: items.map((item) => {
              const { id, ...server } = object(item);
              return { ...server, server_id: id };
            }),
          });
        },
        inputSchema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            cursor: { type: 'string', minLength: 1, maxLength: 4096 },
            limit: { type: 'integer', minimum: 1, maximum: 100 },
          },
        },
        execute: directory,
      },
    ],
    queries: [
      ...entryMutations.queries,
      ...oauthActions.queries,
      createMcpSourceResultQuery({
        runtime,
        profileAccessKey: options.profile.profileAccessKey,
        observerSubjectId: options.observerSubjectId,
      }),
      {
        id: 'mcp.sources',
        version: '1',
        description: 'Read current safe source metadata without connecting or vault lookup',
        inputSchema: pageSchema,
        outputSchema: { type: 'array' },
        async execute(input, context) {
          let payload: Json;
          try {
            const source = await scope(context.sessionId),
              current = observe(source);
            payload = {
              ...page(current.capture.servers, input),
              readSet: current.capture.readSet,
              registryRevision: current.capture.registryRevision,
              errors: current.state.registry.errors,
            } as unknown as Json;
          } catch (error) {
            const code =
              error instanceof AgentError || error instanceof ConfigurationError
                ? error.code
                : 'mcp_source_unavailable';
            // A unavailable source remains observable local metadata, never a reconnect/retry signal.
            payload = {
              items: [],
              nextAfterId: null,
              readSet: null,
              registryRevision: null,
              errors: [code],
            };
          }
          return [
            {
              extensionId: mcpSourcesExtensionId,
              contentType: 'builtin.mcp.sources',
              contentVersion: 1,
              summary: 'Local MCP source metadata; source admission is not execution permission',
              payload,
              artifactRefs: [],
              actions: [],
            },
          ];
        },
      },
    ],
    actions: [
      ...entryMutations.actions,
      ...oauthActions.actions,
      {
        id: 'mcp.source.approve',
        version: '1',
        description:
          'Ask the user to approve or reject the exact project source; no connection or Tool grant',
        inputSchema: {
          type: 'object',
          additionalProperties: false,
          required: ['serverId', 'expectedReadSet'],
          properties: {
            serverId: { type: 'string', pattern: '^mcp-[a-f0-9]{64}$' },
            expectedReadSet: readSetSchema,
          },
        },
        prepare: async (input: Json, _context: ReadContext) => structuredClone(input),
        execute: (input, context) => saveMetadata('approval', input, context),
      },
      {
        id: 'mcp.credential.bind',
        version: '1',
        description:
          'Ask the user to bind or revoke the exact configured opaque Bearer reference; metadata only',
        inputSchema: {
          type: 'object',
          additionalProperties: false,
          required: ['serverId', 'expectedReadSet', 'expiresAt'],
          properties: {
            serverId: { type: 'string', pattern: '^mcp-[a-f0-9]{64}$' },
            expectedReadSet: readSetSchema,
            expiresAt: { type: 'integer', minimum: 1 },
          },
        },
        prepare: async (input: Json, _context: ReadContext) => structuredClone(input),
        execute: (input, context) => saveMetadata('credential', input, context),
      },
    ],
  };
  const describeSource = createMcpSourceCapabilityDescription({
    extensionId: mcpSourcesExtensionId,
    directoryToolId: mcpSourcesDirectoryToolId,
    connectionJobId: mcpSourceConnectionJobId,
  });
  const describe = (request: AuthorizationRequest) =>
    request.kind === 'tool' &&
    request.definitionId === mcpSourceRegistrationToolId &&
    request.definitionVersion === '1'
      ? ({
          kind: 'tool',
          definitionId: request.definitionId,
          definitionVersion: '1',
          revision: 'mcp-source-registration-1',
          effects: ['read'],
          hardAllowed: true,
          safeRead: true,
        } as const)
      : describeSource(request);
  function unboundSelection(
    input: {
      command: Pick<CommandRecord, 'originStoreId' | 'sessionId'>;
      session: Pick<SessionRecord, 'id' | 'workspaceId'>;
      workspace: Pick<WorkspaceRecord, 'id'>;
    },
    choice: McpSourceSelectionInput = { present: false, configurations: [] },
  ) {
    if (
      input.command.sessionId !== input.session.id ||
      input.session.workspaceId !== input.workspace.id
    )
      throw new AgentError('mcp_source_scope_invalid');
    const scope: McpSourceScope = {
      profileId: profile.profileAccessKey,
      storeId: input.command.originStoreId,
      sessionId: input.session.id,
      workspaceId: input.workspace.id,
    };
    const snapshot: McpSelectedSourceSnapshot = seal({
      version: 1,
      scope,
      scopeDigest: hash({ scope, host: 'unbound' }),
      selection: { present: choice.present, serverIds: [] },
      servers: [],
      readSet: null,
    });
    return {
      snapshot,
      servers: snapshot.servers,
      directoryToolId: mcpSourcesDirectoryToolId,
      sources: {
        async capture() {
          return [];
        },
      } satisfies ContextSources,
      admissionError(request: AuthorizationRequest, resolvedInput: Json = request.input) {
        const value = object(resolvedInput),
          binding = object(value.binding);
        const serverId = value.serverId ?? binding.serverId;
        return request.definitionId === mcpSourceConnectionJobId ||
          (typeof serverId === 'string' &&
            /^mcp-[a-f0-9]{64}$/.test(serverId) &&
            !programmatic.has(serverId))
          ? 'mcp_source_host_unbound'
          : null;
      },
    };
  }
  return {
    deriveChildSelection,
    sourcePort,
    extension,
    capture,
    select,
    unboundSelection,
    describe,
    manageRegistryMcpCredential,
    manageRegistryPackageConfiguration,
    manageRegistryPython,
    /** Local workspace projection; no Jobs, transport calls, journal writes or browser login. */
    async readyPluginMcp(storeId: string, workspace: WorkspaceRecord, signal: AbortSignal) {
      const source = workspaceScope(runtime(), workspace, storeId, 'plugin-readiness');
      const { state, capture } = observe(source);
      const selected = new Set(
        select(capture, selection(source.sourceScope, source.root)).snapshot.selection.serverIds,
      );
      const ready: { id: string; assertCurrent?: () => void }[] = [];
      for (const entry of state.entries) {
        signal.throwIfAborted();
        if (!entry.managedPlugin || !selected.has(entry.server.id)) continue;
        try {
          const registry = registryCredential(source, entry);
          const credential =
            registry &&
            (await registryCredentials.readRevision(registry.identity, registry.target));
          if (registry && !credential) continue;
          const check = connectionCheck(source, entry, credential?.revision);
          const observed = check?.read();
          if (!observed || observed === 'blocked') continue;
          await acceptedMetadata(source, state, entry);
          if (observed === 'authenticated' && !registry) {
            if (!(await oauthTarget(source, entry, capture.readSet).credentialUsable(signal)))
              continue;
          }
          if (check?.read() === observed)
            ready.push({ id: entry.server.id, assertCurrent: credential?.assertStoredCurrent });
        } catch {
          // One stale/unavailable source never blocks other candidates.
        }
      }
      signal.throwIfAborted();
      // Don't project a stale selection after asynchronous local evidence reads.
      const latest = workspaceScope(source.host, workspace, storeId, 'plugin-readiness');
      if (latest.identity !== source.identity) return [];
      const current = observe(latest).capture;
      const enabled = select(current, selection(latest.sourceScope, latest.root)).snapshot.selection
        .serverIds;
      if (mcpCanonical(current.readSet) !== mcpCanonical(capture.readSet)) return [];
      return ready.flatMap(({ id, assertCurrent }) => {
        try {
          assertCurrent?.();
          return enabled.includes(id) ? [id] : [];
        } catch {
          return [];
        }
      });
    },
    registry(sourceScope: {
      storeId: string;
      sessionId: string;
      workspaceId: string;
      workspacePath: string;
    }) {
      const sourceOptions: McpSourceOptions = {
        profilePath: profile.profilePath,
        workspacePath: sourceScope.workspacePath,
        scope: {
          profileId: profile.profileAccessKey,
          storeId: sourceScope.storeId,
          sessionId: sourceScope.sessionId,
          workspaceId: sourceScope.workspaceId,
        },
        variables: options.variables?.() ?? {},
        managedPluginSources: () => options.pluginMcpSources?.(sourceScope.workspaceId) ?? [],
      };
      const current = observe({
        root: sourceScope.workspacePath,
        sourceScope: sourceOptions.scope as McpSourceScope,
        sourceOptions,
      });
      return {
        revision: current.capture.registryRevision,
        servers: current.capture.servers
          .filter((server) => server.configDigest !== null)
          .map((server) => ({
            id: server.id,
            configDigest: server.configDigest!,
            transport: server.transport!,
            source: {
              kind: server.source.kind,
              id: server.source.pathDigest,
              revision: server.rawEntryDigest,
            },
            admitted: server.admitted,
          })),
      };
    },
    listCapabilities() {
      return [
        describe({
          kind: 'tool',
          definitionId: mcpSourceRegistrationToolId,
          definitionVersion: '1',
        } as AuthorizationRequest)!,
        describe({
          kind: 'tool',
          definitionId: mcpSourcesDirectoryToolId,
          definitionVersion: '1',
        } as AuthorizationRequest)!,
        describe({
          kind: 'job',
          definitionId: mcpSourceConnectionJobId,
          definitionVersion: '1',
        } as AuthorizationRequest)!,
        ...extension.actions!.map(
          (action) =>
            describe({
              kind: 'job',
              definitionId: `${extension.id}/${action.id}`,
              definitionVersion: action.version,
            } as AuthorizationRequest)!,
        ),
      ];
    },
  };
}
