import { createHash } from 'node:crypto';
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  realpathSync,
} from 'node:fs';
import type { AgentRuntime } from '@kite-ai/agent';
import {
  type createCredentialVault,
  type ManagedPluginMcpSource,
  type McpSourceOptions,
  type McpSourceReadSet,
  type McpSourceScope,
  type McpSourceServer,
  mcpCanonical,
  type NamedConfiguration,
  type readMcpSources,
} from '@kite-ai/agent/config';
import type { Json } from '@kite-ai/agent/extensions';
import { McpAdapterError, type McpOAuthVault, type McpStdioPortOptions } from '@kite-ai/agent/mcp';
import type { ProfileSelection } from '@kite-ai/agent/profile';
import type { WorkspaceSerialLocks } from '@kite-ai/agent/resources';
import type {
  CommandRecord,
  ExecutionRecord,
  RunRecord,
  SessionRecord,
  WorkspaceRecord,
} from '@kite-ai/agent/storage';
import type { McpHttpPortOptions } from '../mcp-http-port';
import type { McpEnvironmentReader } from '../mcp-launch-configuration';
import type { McpOAuthSessionOptions } from '../mcp-oauth-session';
import type { RegistryMcpCredentialLookup } from '../registry-mcp-credentials';
import type { RegistryPackageConfigurationTarget } from '../registry-mcp-package-config';
import type {
  RegistryEnvironmentHead,
  RegistryEnvironmentTarget,
} from '../registry-package-environment';
import type { RegistryRuntime } from '../registry-python-runtime';

export const mcpSourcesExtensionId = 'builtin.mcp.sources';
export const mcpSourceRegistrationToolId = 'mcp.source.register';
export const mcpSourcesDirectoryToolId = 'mcp.sources.list';
export const hash = (value: unknown) =>
  createHash('sha256').update(mcpCanonical(value)).digest('hex');
export const object = (value: unknown): Record<string, Json> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, Json>)
    : {};
export function seal<T>(value: T): T {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) seal(child);
    Object.freeze(value);
  }
  return value;
}
export type Host = Pick<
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
  userSelection?: import('@kite-ai/agent/config').ResourceSelector;
  workspaceSelection?: import('@kite-ai/agent/config').ResourceSelector;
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
  servers: readonly (McpSourceServer & { pluginId?: string; configDigest: string | null })[];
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
export function selectedSourceSnapshot(
  configuration: unknown,
): McpSelectedSourceSnapshot | undefined {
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
  userRoot: string;
  runtime: () => Host;
  credentialVault: { resolve(ref: string): Promise<string> } & Partial<
    McpOAuthVault &
      Pick<
        ReturnType<typeof createCredentialVault>,
        'withOwnedValue' | 'removeOwned' | 'writeOwned'
      >
  >;
  variables?: () => Readonly<Record<string, string>>;
  environment?: McpEnvironmentReader;
  /** Current general JSONC overlay; absent defaults to enabled raw source set, empty selects none. */
  selection?: (scope: Readonly<McpSourceScope>, workspacePath: string) => McpSourceSelectionInput;
  programmaticServerIds?: readonly string[];
  /** Only enabled exact installed package entries for this real Workspace. */
  pluginMcpSources?: (workspaceId: string) => readonly ManagedPluginMcpSource[];
  pluginDescriptions?: (workspaceId: string) => ReadonlyMap<string, string>;
  profileApps?: () => readonly {
    appId?: string;
    pluginId: string;
    serverId: string;
    name: string;
  }[];
  pluginAccountBinding?: ReturnType<
    typeof import('../agent-plugin-store').createAgentPluginStore
  >['pluginAccountBinding'];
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
    typeof import('../agent-plugin-store').createAgentPluginStore
  >['registryPythonRevision'];
  preparePluginStdio?: ReturnType<
    typeof import('../agent-plugin-store').createAgentPluginStore
  >['prepareStdio'];
  isRegistryStdioSource?: ReturnType<
    typeof import('../agent-plugin-store').createAgentPluginStore
  >['isRegistryStdioSource'];
  pluginConnectionChecks?: Pick<
    ReturnType<typeof import('../agent-plugin-store').createAgentPluginStore>,
    'readConnectionCheck' | 'recordConnectionCheck' | 'recordAppInstallationConnected'
  >;
  http?: Pick<
    McpHttpPortOptions,
    | 'trustProfile'
    | 'resolveAddresses'
    | 'allowLoopbackForTests'
    | 'trustedTestCertificate'
    | 'limits'
    | 'networkPolicy'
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
export const pageSchema = {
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
export const readSetSchema = {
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
export function linuxStdioAsset(profileAccessKey: string, path: string) {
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

export type SourceEntry = ReturnType<typeof readMcpSources>['entries'][number];

export type Derivation = {
  parent: McpSourceOptions;
  readSet: McpSourceReadSet;
  child: McpSourceOptions;
};

export type Replacement = { expectedConfigDigest: string; expectedReadSet: McpSourceReadSet };

export const closedKeys = (value: unknown, keys: readonly string[]) => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const actual = Object.keys(value);
  return actual.length === keys.length && actual.every((key) => keys.includes(key));
};
