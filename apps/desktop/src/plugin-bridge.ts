import type { NativeMcpPhase } from './mcp-bridge';
export type NativePluginTransport = 'streamable-http' | 'stdio' | 'sse';
export type NativeRegistryCredentialHeader =
  | 'authorization'
  | 'api-key'
  | `x-${string}`
  | 'cf-access-client-id'
  | 'cf-access-client-secret';
type NativeRegistryCredential =
  | NativeRegistryCredentialHeader
  | readonly NativeRegistryCredentialHeader[];
export type NativeRegistryCredentialUpdate =
  | { operation: 'save'; secret: string; secrets?: never }
  | { operation: 'save'; secrets: Record<string, string>; secret?: never }
  | { operation: 'clear' };

export type NativeRegistryPackageArgumentField = {
  id: string;
  name?: string;
  valueHint?: string;
  format: 'string' | 'number' | 'boolean';
  choices?: readonly string[];
};
export type NativeRegistryPackageConfiguration = {
  fields: readonly NativeRegistryPackageArgumentField[];
  configured: boolean;
  values: Readonly<Record<string, string>>;
  canWrite: boolean;
  environment?: {
    fields: readonly { name: string; secret: boolean }[];
    configured: boolean;
    canWrite: boolean;
  };
};
export type NativeRegistryPackageUpdate =
  | { operation: 'save'; values: Record<string, string> }
  | { operation: 'saveEnvironment'; values: Record<string, string> }
  | { operation: 'clear' | 'clearEnvironment' };

export type NativePluginDetails = {
  source: string;
  revision: string;
  manifest: {
    name: string;
    version?: string;
    description?: string;
    author?: { name?: string };
  };
  skills: readonly {
    name: string;
    description: string;
    path: string;
  }[];
  mcp: readonly {
    name: string;
    transport: NativePluginTransport;
    available: boolean;
    endpoint?: string;
    serverId?: string;
    registryCredential?: NativeRegistryCredential;
  }[];
  diagnostics: readonly { code: string; component?: string }[];
};

export type NativeMarketplaceOption = {
  id: string;
  kind: 'streamable-http' | 'npm' | 'pypi' | 'other';
  status: 'ready' | 'needs-config' | 'unsupported';
  reason?: string;
  credentialRequired?: true;
  configurationRequired?: true;
};
export type NativePluginMcpChange = {
  name: string;
  before?: NativePluginTransport;
  after?: NativePluginTransport;
  credentialRequirementChanged?: true;
};
export type NativePluginInspection = NativePluginDetails & {
  inspectionId: string;
  marketplaceVersion?: string;
  marketplaceOptions?: readonly NativeMarketplaceOption[];
  marketplaceOptionId?: string;
  marketplaceInstallable?: boolean;
  mcpChanges?: readonly NativePluginMcpChange[];
};
export type NativeInstalledPlugin = NativePluginDetails & {
  pluginId: string;
  enabled: boolean;
  disabledComponents?: Partial<Record<'mcp' | 'skill', readonly string[]>>;
  ref?: string | null;
  marketplaceEntryId?: string;
  rollbackAvailable?: true;
  rollbackRevision?: string;
};
export type NativePluginComponentToggle = {
  pluginId: string;
  revision: string;
  component: 'mcp' | 'skill';
  name: string;
  enabled: boolean;
};

export type NativeMarketplaceQuery = {
  sourceId?: string;
  category?: string;
  search?: string;
  component?: 'mcp' | 'skill';
  offset?: number;
};
export type NativeMarketplaceComponent = {
  name: string;
  status: 'supported' | 'unsupported' | 'configuration' | 'unknown';
  description?: string;
  reason?: string;
};

export type NativeMarketplaceDetail = {
  listingUrl?: string;
  entryId: string;
  author?: string;
  examples?: readonly string[];
  components?: {
    mcp: readonly (NativeMarketplaceComponent | string)[];
    skills: readonly (NativeMarketplaceComponent | string)[];
    partial?: boolean;
  };
  name: string;
  version?: string;
  registryVersions?: readonly string[];
  description?: string;
  componentTypes?: readonly ('mcp' | 'skill' | 'extension')[];
};
export type NativeMarketplaceResult = {
  categories?: readonly string[];
  moreRemote?: boolean;
  kind: 'settings.plugins.marketplace';
  sources: readonly {
    id: string;
    name: string;
    type?: 'codex' | 'claude' | 'mcp-registry' | 'clawhub' | 'skills-sh';
    builtin: boolean;
    enabled: boolean;
    lastSyncedAt?: number;
  }[];
  entries: readonly {
    id: string;
    sourceId: string;
    name: string;
    displayName?: string;
    description?: string;
    version?: string;
    category?: string;
    componentTypes?: readonly ('mcp' | 'skill' | 'extension')[];
    components?: NativeMarketplaceDetail['components'];
    compatibility?: 'compatible' | 'partial' | 'unsupported' | 'unknown';
    installedPluginId?: string;
  }[];
  failures: readonly { sourceId: string; code: string }[];
  total: number;
  nextOffset?: number;
};

export type NativePluginMcpOperation = 'approve' | 'connect' | 'login';
const runtimeConnectionFailures = new Set([
  'mcp_connection_failed',
  'mcp_connection_timeout',
  'mcp_ready_timeout',
  'mcp_command_not_found',
  'mcp_stdio_asset_unavailable',
  'plugin_mcp_stdio_preparation_failed',
  'mcp_registry_dependencies_failed',
  'mcp_registry_entry_invalid',
  'mcp_http_not_found',
  'mcp_http_endpoint_unsupported',
  'mcp_http_timeout',
  'mcp_http_dns_unavailable',
  'mcp_http_destination_denied',
  'mcp_http_request_failed',
  'mcp_http_response_failed',
  'mcp_http_server_error',
]);
export function isPluginConnectionRuntimeFailure(value: unknown): value is string {
  return typeof value === 'string' && runtimeConnectionFailures.has(value);
}

export type NativePluginMcpSubmission = {
  commandId: string;
  phase: NativeMcpPhase;
  operation: NativePluginMcpOperation;
  error?: string;
  summary?: string;
};
export type NativePluginPythonRelease = { version: string; origin: string; sha256: string };
export type NativePluginPythonPreparation =
  | { status: 'unavailable'; error?: string }
  | ({
      release: NativePluginPythonRelease;
      error?: string;
    } & (
      | { status: 'missing' | 'ready' | 'failed' | 'cancelled'; attemptId?: string }
      | { status: 'preparing' | 'outcome_unknown'; attemptId: string }
    ));
export type NativePluginMcpResult =
  | {
      kind: 'settings.plugins.mcp';
      serverId: string;
      observationId: number;
      admitted: boolean;
      canWrite: boolean;
      canConnect: boolean;
      loginAllowed: boolean;
      credentialPresent: boolean;
      registryCredential?: { header: NativeRegistryCredential; canWrite: boolean };
      packageConfiguration?: NativeRegistryPackageConfiguration;
      python?: NativePluginPythonPreparation;
      reason?: string;
      /** Bounded display of a package-declared executable and arguments; no environment or resolved paths. */
      launch?: string;
      submissions: readonly NativePluginMcpSubmission[];
    }
  | { kind: 'settings.plugins.mcp.credential'; credentialPresent: boolean }
  | { kind: 'settings.plugins.mcp.packageConfiguration'; configured: boolean }
  | { kind: 'settings.plugins.mcp.python'; serverId: string; python: NativePluginPythonPreparation }
  | { kind: 'settings.plugins.mcp.submission'; submission: NativePluginMcpSubmission };

type Scope = { generation: number; expectedStoreId: string; workspaceId?: string };
export type PluginProgress =
  | { phase: 'fetch' | 'verify' | 'confirm' }
  | { phase: 'register'; completed?: number; total?: number };
export type NativePluginProgress = Scope & {
  kind: 'settings.plugins.progress';
  progressId: string;
  progress: PluginProgress;
};
type McpScope = Scope & {
  workspaceId: string;
  sessionId: string;
  pluginId: string;
  serverId: string;
};
export type NativePluginMcpRequest = McpScope &
  (
    | { method: 'settings.plugins.mcp.read' }
    | {
        method: 'settings.plugins.mcp.submit';
        observationId: number;
        operation: NativePluginMcpOperation;
      }
    | { method: 'settings.plugins.mcp.lookup'; commandId: string }
    | ({
        method: 'settings.plugins.mcp.credential';
        observationId: number;
      } & NativeRegistryCredentialUpdate)
    | ({
        method: 'settings.plugins.mcp.packageConfiguration';
        observationId: number;
      } & NativeRegistryPackageUpdate)
    | ({ method: 'settings.plugins.mcp.python'; observationId: number } & (
        | { operation: 'prepare' }
        | { operation: 'cancel'; attemptId: string }
      ))
  );
export type NativePluginRequest =
  | NativePluginMcpRequest
  | (Scope &
      (
        | { method: 'settings.plugins.list' | 'settings.plugins.close' }
        | {
            method: 'settings.plugins.inspect';
            repository: string;
            ref?: string;
            progressId?: string;
          }
        | { method: 'settings.plugins.registration'; repository: string }
        | (NativeMarketplaceQuery & { method: 'settings.plugins.marketplace.list' })
        | { method: 'settings.plugins.marketplace.describe'; entryId: string }
        | { method: 'settings.plugins.marketplace.refresh'; sourceId?: string; background?: true }
        | {
            method: 'settings.plugins.marketplace.add';
            repository: string;
            ref?: string;
            indexPath?: string;
            registry?: true;
          }
        | { method: 'settings.plugins.marketplace.remove'; sourceId: string }
        | {
            method: 'settings.plugins.marketplace.setSourceEnabled';
            sourceId: string;
            enabled: boolean;
          }
        | { method: 'settings.plugins.marketplace.registration'; entryId: string }
        | {
            method: 'settings.plugins.marketplace.inspect';
            entryId: string;
            optionId?: string;
            progressId?: string;
          }
        | { method: 'settings.plugins.setEnabled'; pluginId: string; enabled: boolean }
        | ({ method: 'settings.plugins.setComponentEnabled' } & NativePluginComponentToggle)
        | {
            method: 'settings.plugins.rollback';
            pluginId: string;
            revision: string;
            targetRevision?: string;
          }
        | {
            method: 'settings.plugins.install' | 'settings.plugins.update';
            inspectionId: string;
            progressId?: string;
          }
        | {
            method: 'settings.plugins.checkUpdate';
            pluginId: string;
            progressId?: string;
          }
        | {
            method: 'settings.plugins.remove';
            pluginId: string;
            progressId?: string;
            keepData?: boolean;
          }
        | { method: 'settings.plugins.skill.register' }
      ));

export type NativePluginResult =
  | { kind: 'settings.plugins.list'; plugins: readonly NativeInstalledPlugin[] }
  | { kind: 'settings.plugins.inspection'; inspection: NativePluginInspection }
  | {
      kind: 'settings.plugins.registration';
      state: 'absent' | 'pending' | 'damaged' | 'unsupported';
    }
  | { kind: 'settings.plugins.registration'; state: 'installed'; plugin: NativeInstalledPlugin }
  | { kind: 'settings.plugins.skill.registered'; name?: string }
  | NativeMarketplaceResult
  | { kind: 'settings.plugins.marketplace.detail'; detail: NativeMarketplaceDetail }
  | NativePluginMcpResult;

const mcpFields = ['expectedStoreId', 'workspaceId', 'sessionId', 'pluginId', 'serverId'] as const;
export const nativePluginFields = {
  'settings.plugins.mcp.read': mcpFields,
  'settings.plugins.mcp.submit': [...mcpFields, 'observationId', 'operation'],
  'settings.plugins.mcp.lookup': [...mcpFields, 'commandId'],
  'settings.plugins.mcp.credential': [
    ...mcpFields,
    'observationId',
    'operation',
    'secret',
    'secrets',
  ],
  'settings.plugins.mcp.python': [...mcpFields, 'observationId', 'operation', 'attemptId'],
  'settings.plugins.mcp.packageConfiguration': [
    ...mcpFields,
    'observationId',
    'operation',
    'values',
  ],
  'settings.plugins.list': ['expectedStoreId', 'workspaceId'],
  'settings.plugins.close': ['expectedStoreId', 'workspaceId'],
  'settings.plugins.inspect': ['expectedStoreId', 'workspaceId', 'repository', 'ref', 'progressId'],
  'settings.plugins.registration': ['expectedStoreId', 'workspaceId', 'repository'],
  'settings.plugins.marketplace.list': [
    'expectedStoreId',
    'workspaceId',
    'sourceId',
    'search',
    'component',
    'category',
    'offset',
  ],
  'settings.plugins.marketplace.describe': ['expectedStoreId', 'workspaceId', 'entryId'],
  'settings.plugins.marketplace.refresh': [
    'expectedStoreId',
    'workspaceId',
    'sourceId',
    'background',
  ],
  'settings.plugins.marketplace.add': [
    'expectedStoreId',
    'workspaceId',
    'repository',
    'ref',
    'indexPath',
    'registry',
  ],
  'settings.plugins.marketplace.remove': ['expectedStoreId', 'workspaceId', 'sourceId'],
  'settings.plugins.marketplace.setSourceEnabled': [
    'expectedStoreId',
    'workspaceId',
    'sourceId',
    'enabled',
  ],
  'settings.plugins.marketplace.registration': ['expectedStoreId', 'workspaceId', 'entryId'],
  'settings.plugins.marketplace.inspect': [
    'expectedStoreId',
    'workspaceId',
    'entryId',
    'optionId',
    'progressId',
  ],
  'settings.plugins.setEnabled': ['expectedStoreId', 'workspaceId', 'pluginId', 'enabled'],
  'settings.plugins.setComponentEnabled': [
    'expectedStoreId',
    'workspaceId',
    'pluginId',
    'revision',
    'component',
    'name',
    'enabled',
  ],
  'settings.plugins.rollback': [
    'expectedStoreId',
    'workspaceId',
    'pluginId',
    'revision',
    'targetRevision',
  ],
  'settings.plugins.install': ['expectedStoreId', 'workspaceId', 'inspectionId', 'progressId'],
  'settings.plugins.update': ['expectedStoreId', 'workspaceId', 'inspectionId', 'progressId'],
  'settings.plugins.checkUpdate': ['expectedStoreId', 'workspaceId', 'pluginId', 'progressId'],
  'settings.plugins.remove': [
    'expectedStoreId',
    'workspaceId',
    'pluginId',
    'progressId',
    'keepData',
  ],
  'settings.plugins.skill.register': ['expectedStoreId', 'workspaceId'],
} as const satisfies Record<NativePluginRequest['method'], readonly string[]>;

const id = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
const text = (value: unknown, size: number) =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= size &&
  !value.includes(String.fromCharCode(0)) &&
  !/[\r\n]/.test(value);

function safePythonOrigin(value: unknown) {
  if (typeof value !== 'string' || value.length > 512) return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.origin === value;
  } catch {
    return false;
  }
}

const boundedObject = (
  value: unknown,
  fields: readonly string[],
): value is Record<string, unknown> =>
  !!value &&
  typeof value === 'object' &&
  Object.getPrototypeOf(value) === Object.prototype &&
  Reflect.ownKeys(value).every(
    (key) =>
      typeof key === 'string' &&
      fields.includes(key) &&
      'value' in Object.getOwnPropertyDescriptor(value, key)!,
  );

const credentialSecret = (value: unknown): value is string =>
  typeof value === 'string' && /^[!-~]{1,4096}$/u.test(value);

function credentialGroup(value: unknown) {
  if (!value || typeof value !== 'object') return false;
  const keys = Reflect.ownKeys(value);
  return (
    keys.length >= 2 &&
    keys.length <= 8 &&
    keys.every((key) => typeof key === 'string' && /^[a-z][a-z0-9-]{0,63}$/u.test(key)) &&
    boundedObject(value, keys as string[]) &&
    Object.values(value).every(credentialSecret) &&
    JSON.stringify(value).length <= 12 * 1024
  );
}

const argumentId = (value: unknown): value is string =>
  typeof value === 'string' && /^argument-(?:0|[1-9]\d{0,2})$/u.test(value);

function packageArguments(value: unknown): value is Record<string, string> {
  if (!value || typeof value !== 'object') return false;
  const keys = Reflect.ownKeys(value);
  return (
    keys.length <= 64 &&
    keys.every(argumentId) &&
    boundedObject(value, keys) &&
    Object.values(value).every((input) => text(input, 2048)) &&
    new TextEncoder().encode(JSON.stringify(value)).length <= 12 * 1024
  );
}

function packageEnvironmentValues(value: unknown) {
  if (!value || typeof value !== 'object') return false;
  const names = Reflect.ownKeys(value);
  return (
    names.length >= 1 &&
    names.length <= 8 &&
    names.every(
      (name): name is string =>
        typeof name === 'string' && /^[A-Za-z][A-Za-z0-9_]{0,63}$/u.test(name),
    ) &&
    boundedObject(value, names) &&
    Object.values(value).every(
      (value) =>
        typeof value === 'string' &&
        value.length > 0 &&
        value.length <= 4096 &&
        !/[\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(value),
    ) &&
    new TextEncoder().encode(JSON.stringify(value)).length <= 12 * 1024
  );
}

function packageEnvironmentView(value: unknown): boolean {
  return (
    boundedObject(value, ['fields', 'configured', 'canWrite']) &&
    typeof value.configured === 'boolean' &&
    typeof value.canWrite === 'boolean' &&
    Array.isArray(value.fields) &&
    value.fields.length >= 1 &&
    value.fields.length <= 8 &&
    value.fields.every(
      (field) =>
        boundedObject(field, ['name', 'secret']) &&
        typeof field.name === 'string' &&
        /^[A-Za-z][A-Za-z0-9_]{0,63}$/u.test(field.name) &&
        typeof field.secret === 'boolean',
    )
  );
}

export function isNativeRegistryPackageConfiguration(
  value: unknown,
): value is NativeRegistryPackageConfiguration {
  if (
    !boundedObject(value, ['fields', 'configured', 'values', 'canWrite', 'environment']) ||
    typeof value.configured !== 'boolean' ||
    typeof value.canWrite !== 'boolean' ||
    !packageArguments(value.values) ||
    !Array.isArray(value.fields) ||
    (value.fields.length === 0 && value.environment === undefined) ||
    value.fields.length > 64 ||
    (value.environment !== undefined && !packageEnvironmentView(value.environment))
  )
    return false;
  const fields = new Set<string>();
  for (const field of value.fields) {
    if (
      !boundedObject(field, ['id', 'name', 'valueHint', 'format', 'choices']) ||
      !argumentId(field.id) ||
      fields.has(field.id) ||
      (field.name !== undefined && !text(field.name, 128)) ||
      (field.valueHint !== undefined && !text(field.valueHint, 128)) ||
      (field.format !== 'string' && field.format !== 'number' && field.format !== 'boolean') ||
      (field.choices !== undefined &&
        (!Array.isArray(field.choices) ||
          field.choices.length > 64 ||
          !field.choices.every((choice) => text(choice, 2048))))
    )
      return false;
    fields.add(field.id);
  }
  const ids = Object.keys(value.values);
  return value.configured
    ? ids.length === fields.size && ids.every((id) => fields.has(id))
    : ids.length === 0;
}

export function isNativePluginPythonPreparation(
  value: unknown,
): value is NativePluginPythonPreparation {
  if (
    !boundedObject(value, ['status', 'error', 'release', 'attemptId']) ||
    (value.error !== undefined &&
      (typeof value.error !== 'string' || !/^[a-z][a-z0-9_]{0,100}$/u.test(value.error)))
  )
    return false;
  if (value.status === 'unavailable')
    return value.release === undefined && value.attemptId === undefined;
  if (value.status === 'preparing' || value.status === 'outcome_unknown') {
    if (!id(value.attemptId)) return false;
  } else if (
    (value.status !== 'missing' &&
      value.status !== 'ready' &&
      value.status !== 'failed' &&
      value.status !== 'cancelled') ||
    (value.attemptId !== undefined && !id(value.attemptId))
  )
    return false;
  const release = value.release;
  return (
    boundedObject(release, ['version', 'origin', 'sha256']) &&
    typeof release.version === 'string' &&
    /^\d{1,3}\.\d{1,3}\.\d{1,3}$/u.test(release.version) &&
    safePythonOrigin(release.origin) &&
    typeof release.sha256 === 'string' &&
    /^[a-f0-9]{64}$/u.test(release.sha256)
  );
}

export function isNativePluginRequest(value: unknown): value is NativePluginRequest {
  if (!value || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype)
    return false;
  const v = value as Record<string, unknown>;
  if (typeof v.method !== 'string' || !Object.hasOwn(nativePluginFields, v.method)) return false;
  const method = v.method as NativePluginRequest['method'];
  const fields: readonly string[] = nativePluginFields[method];
  if (
    Reflect.ownKeys(v).some(
      (key) =>
        typeof key !== 'string' ||
        (key !== 'generation' && key !== 'method' && !fields.includes(key)) ||
        !('value' in Object.getOwnPropertyDescriptor(v, key)!),
    ) ||
    !Number.isSafeInteger(v.generation) ||
    Number(v.generation) < 1 ||
    !id(v.expectedStoreId) ||
    (v.progressId !== undefined && !id(v.progressId)) ||
    (v.workspaceId !== undefined && !id(v.workspaceId))
  )
    return false;
  if (
    method.startsWith('settings.plugins.mcp.') &&
    (!id(v.workspaceId) || !id(v.sessionId) || !id(v.pluginId) || !id(v.serverId))
  )
    return false;
  switch (method) {
    case 'settings.plugins.mcp.submit':
      return (
        Number.isSafeInteger(v.observationId) &&
        Number(v.observationId) > 0 &&
        (v.operation === 'approve' || v.operation === 'connect' || v.operation === 'login')
      );
    case 'settings.plugins.mcp.lookup':
      return id(v.commandId);
    case 'settings.plugins.mcp.credential':
      return (
        Number.isSafeInteger(v.observationId) &&
        Number(v.observationId) > 0 &&
        (v.operation === 'save'
          ? Object.hasOwn(v, 'secret')
            ? !Object.hasOwn(v, 'secrets') && credentialSecret(v.secret)
            : credentialGroup(v.secrets)
          : v.operation === 'clear' && !Object.hasOwn(v, 'secret') && !Object.hasOwn(v, 'secrets'))
      );
    case 'settings.plugins.mcp.packageConfiguration':
      return (
        Number.isSafeInteger(v.observationId) &&
        Number(v.observationId) > 0 &&
        (v.operation === 'save'
          ? packageArguments(v.values) && Object.keys(v.values).length > 0
          : v.operation === 'saveEnvironment'
            ? packageEnvironmentValues(v.values)
            : (v.operation === 'clear' || v.operation === 'clearEnvironment') &&
              !Object.hasOwn(v, 'values'))
      );
    case 'settings.plugins.mcp.python':
      return (
        Number.isSafeInteger(v.observationId) &&
        Number(v.observationId) > 0 &&
        (v.operation === 'prepare'
          ? !Object.hasOwn(v, 'attemptId')
          : v.operation === 'cancel' && id(v.attemptId))
      );
    case 'settings.plugins.inspect':
      return text(v.repository, 512) && (v.ref === undefined || text(v.ref, 256));
    case 'settings.plugins.registration':
      return (
        typeof v.repository === 'string' &&
        /^[A-Za-z\d][A-Za-z\d-]{0,38}\/[A-Za-z\d_.-]{1,100}$/u.test(v.repository)
      );
    case 'settings.plugins.marketplace.list':
      return (
        (v.sourceId === undefined || id(v.sourceId)) &&
        (v.search === undefined || text(v.search, 256) || v.search === '') &&
        (v.category === undefined || text(v.category, 300)) &&
        (v.component === undefined || v.component === 'mcp' || v.component === 'skill') &&
        (v.offset === undefined ||
          (Number.isSafeInteger(v.offset) && Number(v.offset) >= 0 && Number(v.offset) <= 100_000))
      );
    case 'settings.plugins.marketplace.refresh':
      return (
        (v.sourceId === undefined || id(v.sourceId)) &&
        (v.background === undefined || v.background === true)
      );
    case 'settings.plugins.marketplace.add':
      return (
        text(v.repository, 512) &&
        (v.registry === true
          ? v.ref === undefined && v.indexPath === undefined
          : v.registry === undefined &&
            (v.ref === undefined || text(v.ref, 256)) &&
            (v.indexPath === undefined || text(v.indexPath, 512)))
      );
    case 'settings.plugins.marketplace.remove':
      return id(v.sourceId);
    case 'settings.plugins.marketplace.setSourceEnabled':
      return id(v.sourceId) && typeof v.enabled === 'boolean';
    case 'settings.plugins.marketplace.registration':
    case 'settings.plugins.marketplace.describe':
      return text(v.entryId, 512);
    case 'settings.plugins.marketplace.inspect':
      return text(v.entryId, 512) && (v.optionId === undefined || id(v.optionId));
    case 'settings.plugins.setEnabled':
      return id(v.pluginId) && typeof v.enabled === 'boolean';
    case 'settings.plugins.setComponentEnabled':
      return (
        id(v.pluginId) &&
        typeof v.revision === 'string' &&
        /^[a-f0-9]{40}$/u.test(v.revision) &&
        (v.component === 'mcp' || v.component === 'skill') &&
        text(v.name, 128) &&
        typeof v.enabled === 'boolean'
      );
    case 'settings.plugins.rollback':
      return (
        id(v.pluginId) &&
        typeof v.revision === 'string' &&
        /^[a-f0-9]{40}$/u.test(v.revision) &&
        (v.targetRevision === undefined ||
          (typeof v.targetRevision === 'string' && /^[a-f0-9]{40}$/u.test(v.targetRevision)))
      );
    case 'settings.plugins.install':
    case 'settings.plugins.update':
      return id(v.inspectionId);
    case 'settings.plugins.remove':
      return id(v.pluginId) && (v.keepData === undefined || typeof v.keepData === 'boolean');
    case 'settings.plugins.checkUpdate':
      return id(v.pluginId);
    default:
      return true;
  }
}

export function decodePluginProgress(value: object): NativePluginProgress | undefined {
  const event = value as Partial<NativePluginProgress>;
  if (
    event.kind !== 'settings.plugins.progress' ||
    !id(event.progressId) ||
    !id(event.expectedStoreId) ||
    !Number.isSafeInteger(event.generation) ||
    event.generation! < 1 ||
    (event.workspaceId !== undefined && !id(event.workspaceId))
  )
    return;
  const progress = event.progress;
  if (!progress || typeof progress !== 'object') return;
  const scope = {
    kind: event.kind,
    progressId: event.progressId,
    expectedStoreId: event.expectedStoreId,
    generation: event.generation!,
    ...(event.workspaceId !== undefined ? { workspaceId: event.workspaceId } : {}),
  };
  if (progress.phase === 'fetch' || progress.phase === 'verify')
    return { ...scope, progress: { phase: progress.phase } };
  if (progress.phase !== 'register') return;
  const { completed, total } = progress;
  if (completed === undefined && total === undefined)
    return { ...scope, progress: { phase: 'register' } };
  if (
    typeof completed !== 'number' ||
    typeof total !== 'number' ||
    !Number.isSafeInteger(completed) ||
    !Number.isSafeInteger(total) ||
    completed < 0 ||
    total < 1 ||
    completed > total
  )
    return;
  return { ...scope, progress: { phase: 'register', completed, total } };
}
