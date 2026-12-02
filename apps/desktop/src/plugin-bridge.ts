import type { NativeMcpPhase } from './mcp-bridge';

export type NativePluginTransport = 'streamable-http' | 'stdio' | 'sse';

export type NativePluginDetails = {
  source: string;
  revision: string;
  manifest: {
    name: string;
    version?: string;
    description?: string;
    author?: { name?: string };
  };
  skills: readonly { name: string; description: string; path: string }[];
  mcp: readonly {
    name: string;
    transport: NativePluginTransport;
    available: boolean;
    endpoint?: string;
    serverId?: string;
  }[];
  diagnostics: readonly { code: string; component?: string }[];
};

export type NativePluginInspection = NativePluginDetails & { inspectionId: string };
export type NativeInstalledPlugin = NativePluginDetails & {
  pluginId: string;
  enabled: boolean;
  ref?: string | null;
};

export type NativePluginMcpOperation = 'approve' | 'connect' | 'login';
export type NativePluginMcpSubmission = {
  commandId: string;
  phase: NativeMcpPhase;
  operation: NativePluginMcpOperation;
  error?: string;
  summary?: string;
};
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
      reason?: string;
      /** Bounded display of a package-declared executable and arguments; no environment or resolved paths. */
      launch?: string;
      submissions: readonly NativePluginMcpSubmission[];
    }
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
        | { method: 'settings.plugins.installPreset'; presetId: string; progressId?: string }
        | {
            method: 'settings.plugins.install' | 'settings.plugins.update';
            inspectionId: string;
            progressId?: string;
          }
        | {
            method: 'settings.plugins.checkUpdate' | 'settings.plugins.remove';
            pluginId: string;
            progressId?: string;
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
  | NativePluginMcpResult;

const mcpFields = ['expectedStoreId', 'workspaceId', 'sessionId', 'pluginId', 'serverId'] as const;
export const nativePluginFields = {
  'settings.plugins.mcp.read': mcpFields,
  'settings.plugins.mcp.submit': [...mcpFields, 'observationId', 'operation'],
  'settings.plugins.mcp.lookup': [...mcpFields, 'commandId'],
  'settings.plugins.list': ['expectedStoreId', 'workspaceId'],
  'settings.plugins.close': ['expectedStoreId', 'workspaceId'],
  'settings.plugins.inspect': ['expectedStoreId', 'workspaceId', 'repository', 'ref', 'progressId'],
  'settings.plugins.registration': ['expectedStoreId', 'workspaceId', 'repository'],
  'settings.plugins.install': ['expectedStoreId', 'workspaceId', 'inspectionId', 'progressId'],
  'settings.plugins.installPreset': ['expectedStoreId', 'workspaceId', 'presetId', 'progressId'],
  'settings.plugins.update': ['expectedStoreId', 'workspaceId', 'inspectionId', 'progressId'],
  'settings.plugins.checkUpdate': ['expectedStoreId', 'workspaceId', 'pluginId', 'progressId'],
  'settings.plugins.remove': ['expectedStoreId', 'workspaceId', 'pluginId'],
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
    case 'settings.plugins.inspect':
      return text(v.repository, 512) && (v.ref === undefined || text(v.ref, 256));
    case 'settings.plugins.registration':
      return (
        typeof v.repository === 'string' &&
        /^[A-Za-z\d][A-Za-z\d-]{0,38}\/[A-Za-z\d_.-]{1,100}$/u.test(v.repository)
      );
    case 'settings.plugins.installPreset':
      return id(v.presetId);
    case 'settings.plugins.install':
    case 'settings.plugins.update':
      return id(v.inspectionId);
    case 'settings.plugins.remove':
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
