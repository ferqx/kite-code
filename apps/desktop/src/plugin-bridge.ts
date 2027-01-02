import { pluginApp } from '@kite-ai/plugins';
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
    skillId?: string;
    name: string;
    description: string;
    path: string;
  }[];
  mcp: readonly {
    name: string;
    transport: NativePluginTransport;
    available: boolean;
    /** Current workspace observation, never a grant or a persisted credential. */
    ready?: boolean;
    endpoint?: string;
    serverId?: string;
    registryCredential?: NativeRegistryCredential;
  }[];
  diagnostics: readonly { code: string; component?: string }[];
};

export type NativePluginMcpChange = {
  name: string;
  before?: NativePluginTransport;
  after?: NativePluginTransport;
  credentialRequirementChanged?: true;
};
export type NativePluginInspection = NativePluginDetails & {
  inspectionId: string;
  marketplaceInstallable?: boolean;
  mcpChanges?: readonly NativePluginMcpChange[];
};
export type PluginAccountState = 'authorized' | 'missing' | 'reauth' | 'unavailable' | 'pending';
export type NativeInstalledPlugin = NativePluginDetails & {
  /** Account state belongs to this installation, independent of any session readiness. */
  account?: PluginAccountState;
  /** An authenticated MCP connection was verified for this app installation. */
  installationComplete?: boolean;
  pluginId: string;
  enabled: boolean;
  disabledComponents?: Partial<Record<'mcp' | 'skill', readonly string[]>>;
  ref?: string | null;
  marketplaceEntryId?: string;
  rollbackAvailable?: true;
  rollbackRevision?: string;
  rollbackVersion?: string;
};
export type NativePluginComponentToggle = {
  pluginId: string;
  revision: string;
  component: 'mcp' | 'skill';
  name: string;
  enabled: boolean;
};

export type NativePluginMcpOperation = 'connect' | 'login' | 'clear' | 'revoke';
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
  cancellable?: true;
  /** Available only for a browser sign-in owned by the paired Service. */
  browserOpened?: boolean;
  callbackReceived?: true;
  revocationUnsupported?: true;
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
export type NativePluginTool = {
  name: string;
  description?: string;
  access: 'read' | 'write' | 'unknown';
};
export type NativePluginToolsPage = {
  kind: 'settings.plugins.mcp.tools';
  serverId: string;
  revision: string;
  snapshot: string | null;
  protocol?: string;
  credentialRefreshed?: true;
  supportsSkills: boolean;
  total: number;
  tools: readonly NativePluginTool[];
  next: number | null;
};
export type NativePluginRemoteSkill = {
  id: string;
  name: string;
  description: string;
  dynamic: boolean;
};
export type NativePluginMcpResult =
  | NativePluginToolsPage
  | {
      kind: 'settings.plugins.mcp.skills';
      serverId: string;
      revision: string;
      snapshot: string;
      skills: readonly NativePluginRemoteSkill[];
      invalid: number;
    }
  | {
      kind: 'settings.plugins.mcp.skill';
      serverId: string;
      revision: string;
      snapshot: string;
      skillId: string;
      body: string;
      verified: boolean;
    }
  | {
      kind: 'settings.plugins.mcp';
      serverId: string;
      observationId: number;
      admitted: boolean;
      canWrite: boolean;
      canConnect: boolean;
      ready?: boolean;
      loginAllowed: boolean;
      directLogin?: true;
      anonymousReady?: true;
      credentialPresent: boolean;
      canClearAuthorization?: boolean;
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
    | { method: 'settings.plugins.mcp.read'; refresh?: true }
    | { method: 'settings.plugins.mcp.tools'; revision: string; snapshot?: string; start?: number }
    | { method: 'settings.plugins.mcp.skills'; revision: string; snapshot: string }
    | { method: 'settings.plugins.mcp.skill'; revision: string; snapshot: string; skillId: string }
    | {
        method: 'settings.plugins.mcp.submit';
        observationId: number;
        operation: NativePluginMcpOperation;
      }
    | { method: 'settings.plugins.mcp.lookup'; commandId: string }
    | { method: 'settings.plugins.mcp.cancel'; commandId: string }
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
export type NativePluginAccountRequest = {
  method: 'settings.plugins.account';
  generation: number;
  expectedStoreId: string;
  pluginId: string;
  serverId: string;
  revision: string;
} & (
  | { operation: 'status' }
  | { operation: 'tools' }
  | { operation: 'login' | 'clear' | 'revoke'; observationId: number }
  | { operation: 'save'; observationId: number; secret: string; attemptId?: string }
  | { operation: 'cancelConnection'; attemptId: string }
  | { operation: 'lookup' | 'cancel'; commandId: string }
);
export type NativePluginAccount = {
  kind: 'settings.plugins.account';
  connectionError?: string;
  anonymousReady?: true;
  serverId: string;
  credentialPresent: boolean;
  requiresLogin: boolean;
  observationId: number;
  submission?: NativePluginMcpSubmission;
};

export type NativePluginRequest =
  | {
      method: 'settings.plugins.publicTools';
      generation: number;
      expectedStoreId: string;
      entryId: string;
    }
  | NativePluginAccountRequest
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
        | { method: 'settings.plugins.marketplace.registration'; entryId: string }
        | {
            method: 'settings.plugins.marketplace.inspect';
            entryId: string;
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
        | {
            method: 'settings.plugins.skill.preview';
            inspectionId: string;
            revision: string;
            name: string;
          }
        | {
            method: 'settings.plugins.skill.document';
            pluginId: string;
            revision: string;
            name: string;
          }
      ));

export type NativePluginResult =
  | { kind: 'settings.plugins.connectionCancelled' }
  | NativePluginAccount
  | {
      kind: 'settings.plugins.list';
      plugins: readonly NativeInstalledPlugin[];
      bundledVersions?: Readonly<Record<string, string>>;
    }
  | { kind: 'settings.plugins.inspection'; inspection: NativePluginInspection }
  | {
      kind: 'settings.plugins.registration';
      state: 'absent' | 'pending' | 'damaged' | 'unsupported';
    }
  | { kind: 'settings.plugins.registration'; state: 'installed'; plugin: NativeInstalledPlugin }
  | { kind: 'settings.plugins.skill.registered'; name?: string }
  | {
      kind: 'settings.plugins.skill.preview';
      inspectionId: string;
      revision: string;
      name: string;
      body: string;
    }
  | {
      kind: 'settings.plugins.skill.document';
      pluginId: string;
      revision: string;
      name: string;
      body: string;
    }
  | NativePluginMcpResult;

const mcpFields = ['expectedStoreId', 'workspaceId', 'sessionId', 'pluginId', 'serverId'] as const;
export const nativePluginFields = {
  'settings.plugins.publicTools': ['expectedStoreId', 'entryId'],
  'settings.plugins.account': [
    'expectedStoreId',
    'pluginId',
    'serverId',
    'revision',
    'operation',
    'observationId',
    'commandId',
    'attemptId',
    'secret',
  ],
  'settings.plugins.mcp.read': [...mcpFields, 'refresh'],
  'settings.plugins.mcp.tools': [...mcpFields, 'revision', 'snapshot', 'start'],
  'settings.plugins.mcp.skills': [...mcpFields, 'revision', 'snapshot'],
  'settings.plugins.mcp.skill': [...mcpFields, 'revision', 'snapshot', 'skillId'],
  'settings.plugins.mcp.submit': [...mcpFields, 'observationId', 'operation'],
  'settings.plugins.mcp.lookup': [...mcpFields, 'commandId'],
  'settings.plugins.mcp.cancel': [...mcpFields, 'commandId'],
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
  'settings.plugins.marketplace.registration': ['expectedStoreId', 'workspaceId', 'entryId'],
  'settings.plugins.marketplace.inspect': [
    'expectedStoreId',
    'workspaceId',
    'entryId',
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
  'settings.plugins.skill.preview': [
    'expectedStoreId',
    'workspaceId',
    'inspectionId',
    'revision',
    'name',
  ],
  'settings.plugins.skill.document': [
    'expectedStoreId',
    'workspaceId',
    'pluginId',
    'revision',
    'name',
  ],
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
    case 'settings.plugins.publicTools':
      return typeof v.entryId === 'string' && /^kite-apps:[a-z][a-z0-9-]{0,63}$/.test(v.entryId);
    case 'settings.plugins.account':
      if (
        typeof v.pluginId !== 'string' ||
        !/^plugin-[0-9a-f]{64}$/.test(v.pluginId) ||
        typeof v.serverId !== 'string' ||
        !/^mcp-[0-9a-f]{64}$/.test(v.serverId) ||
        typeof v.revision !== 'string' ||
        !/^[a-f0-9]{40}$/.test(v.revision)
      )
        return false;
      if (
        'attemptId' in v &&
        (typeof v.attemptId !== 'string' || !/^[0-9a-f-]{36}$/.test(v.attemptId))
      )
        return false;
      if (v.operation === 'cancelConnection')
        return (
          'attemptId' in v && !('secret' in v) && !('commandId' in v) && !('observationId' in v)
        );
      if ('attemptId' in v && v.operation !== 'save') return false;
      if (v.operation === 'status' || v.operation === 'tools')
        return !('observationId' in v) && !('commandId' in v) && !('secret' in v);
      if (v.operation === 'lookup' || v.operation === 'cancel')
        return (
          id(v.commandId) &&
          v.commandId.startsWith('plugin-oauth-') &&
          !('observationId' in v) &&
          !('secret' in v)
        );
      if ('commandId' in v || !Number.isSafeInteger(v.observationId) || Number(v.observationId) < 1)
        return false;
      return v.operation === 'save'
        ? credentialSecret(v.secret)
        : !('secret' in v) &&
            (v.operation === 'login' || v.operation === 'clear' || v.operation === 'revoke');
    case 'settings.plugins.mcp.read':
      return !('refresh' in v) || v.refresh === true;
    case 'settings.plugins.mcp.tools':
      return (
        typeof v.revision === 'string' &&
        /^[a-f0-9]{40}$/u.test(v.revision) &&
        ((v.snapshot === undefined && v.start === undefined) ||
          (typeof v.snapshot === 'string' &&
            /^[a-f0-9]{64}$/u.test(v.snapshot) &&
            Number.isSafeInteger(v.start) &&
            Number(v.start) > 0 &&
            Number(v.start) < 16384))
      );
    case 'settings.plugins.mcp.skills':
    case 'settings.plugins.mcp.skill':
      return (
        typeof v.revision === 'string' &&
        /^[a-f0-9]{40}$/u.test(v.revision) &&
        typeof v.snapshot === 'string' &&
        /^[a-f0-9]{64}$/u.test(v.snapshot) &&
        (method === 'settings.plugins.mcp.skills' ||
          (typeof v.skillId === 'string' && /^[a-f0-9]{64}$/u.test(v.skillId)))
      );
    case 'settings.plugins.skill.preview':
    case 'settings.plugins.skill.document':
      return (
        id(method === 'settings.plugins.skill.preview' ? v.inspectionId : v.pluginId) &&
        typeof v.revision === 'string' &&
        /^[a-f0-9]{40}$/u.test(v.revision) &&
        text(v.name, 128) &&
        !/[/\\]/u.test(String(v.name))
      );
    case 'settings.plugins.mcp.submit':
      return (
        Number.isSafeInteger(v.observationId) &&
        Number(v.observationId) > 0 &&
        (v.operation === 'connect' ||
          v.operation === 'login' ||
          v.operation === 'clear' ||
          v.operation === 'revoke')
      );
    case 'settings.plugins.mcp.lookup':
    case 'settings.plugins.mcp.cancel':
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
    case 'settings.plugins.marketplace.registration':
      return text(v.entryId, 512);
    case 'settings.plugins.marketplace.inspect':
      return typeof v.entryId === 'string' && !!pluginApp(v.entryId);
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
