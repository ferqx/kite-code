import { type DesktopEditor, isDesktopEditor } from './file-changes-bridge';
import type { NativeUserMcpSubmission } from './mcp-bridge';
import type {
  NativeModelSettingsSubmission,
  NativeProviderSubmission,
  NativeReply,
  NativeRequest,
  NativeResult,
  NativeSettingsCommit,
  NativeSettingsSelection,
  NativeThemePreference,
} from './native-bridge';
import {
  isNativePluginPythonPreparation,
  isNativePluginRequest,
  isNativeRegistryPackageConfiguration,
  type NativePluginProgress,
} from './plugin-bridge';
import { storageGroups, treeStates } from './storage-usage';

export const nativeSettingsPresentChannel = 'kite:native:settings-present';
export const nativeSettingsPrewarmChannel = 'kite:native:settings-prewarm';
export const nativeSettingsCloseChannel = 'kite:native:settings-close';
export const nativeSettingsActionChannel = 'kite:native:settings-action';
export const nativeSettingsReplyChannel = 'kite:native:settings-reply';
export const nativeSettingsStateChannel = 'kite:native:settings-state';
export const nativeSettingsOverlayEventChannel = 'kite:native:settings-event';
export const nativeSettingsOverlayRequestChannel = 'kite:native:settings-request';
export const nativeSettingsActiveChannel = 'kite:native:settings-active';
export const nativeSettingsPresentedChannel = 'kite:native:settings-presented';

export type { NativeSettingsSelection } from './native-bridge';

export type NativeSettingsState = {
  readonly instanceId: string;
  readonly generation: number;
  readonly storeId?: string;
  readonly workspaceId?: string;
  readonly pluginMcpSessionId?: string;
  readonly selection?: NativeSettingsSelection;
  readonly webSearchSessionId?: string;
  readonly canReadWebSearch: boolean;
  readonly windowsShell: boolean;
  readonly canConfigureWorktrees?: boolean;
  readonly archiveRevision?: number;
  readonly editor: DesktopEditor;
  readonly appearance: NativeThemePreference;
  readonly theme: 'light' | 'dark';
  readonly userMcpSubmissions?: readonly NativeUserMcpSubmission[];
  readonly providerSubmissions?: readonly NativeProviderSubmission[];
  readonly modelSubmissions?: readonly NativeModelSettingsSubmission[];
};

export type NativeSettingsPluginSession = {
  generation: number;
  expectedStoreId: string;
  workspaceId: string;
  sessionId: string;
};

// Built-in installation is pinned by the Main-owned inspection. The app's
// credentials are pinned by installation, never by the selected project.
export function isProfilePluginRequest(request: NativeSettingsRequest) {
  return (
    request.method === 'settings.plugins.publicTools' ||
    request.method === 'settings.plugins.account' ||
    ((request.method === 'settings.plugins.marketplace.inspect' ||
      request.method === 'settings.plugins.marketplace.registration' ||
      request.method === 'settings.plugins.install') &&
      request.workspaceId === undefined)
  );
}

export type NativeSettingsIntent =
  | { type: 'close' }
  | { type: 'saved'; commit?: NativeSettingsCommit }
  | { type: 'editor'; editor: DesktopEditor }
  | { type: 'theme'; theme: NativeThemePreference };
export type NativeSettingsAction = { instanceId: string } & (
  | NativeSettingsIntent
  | { type: 'unavailable' | 'retired' }
  | { type: 'request'; requestId: string; request: NativeRequest }
);

export interface NativeSettingsBridge {
  prewarm(): void;
  present(state: NativeSettingsState, opening: boolean): void;
  close(instanceId: string): void;
  watchActions(listener: (action: NativeSettingsAction) => void): () => void;
  reply(instanceId: string, requestId: string, result: NativeReply): void;
}
export interface NativeSettingsOverlayBridge {
  watch(listener: (state: NativeSettingsState | null) => void): () => void;
  watchProgress(
    listener: (
      event: NativePluginProgress | import('./native-bridge').NativeTreeRemovalStarted,
    ) => void,
  ): () => void;
  ready(): void;
  presented(instanceId: string): void;
  request(instanceId: string, request: NativeRequest): Promise<NativeResult>;
  action(instanceId: string, intent: NativeSettingsIntent): void;
}

declare global {
  interface Window {
    kiteNativeSettings?: NativeSettingsBridge;
    kiteSettingsOverlay?: NativeSettingsOverlayBridge;
  }
}

const methodNames = [
  'state',
  'settings.archive.read',
  'settings.archive.restore',
  'settings.archive.delete',
  'settings.general.fileApplications.read',
  'settings.storage.trees',
  'settings.storage.inspect',
  'settings.storage.deleteChats',
  'settings.storage.deleteTrees',
  'settings.storage.read',
  'settings.general.mcpTls.read',
  'settings.general.mcpTls.save',
  'settings.general.shell.read',
  'settings.general.shell.save',
  'settings.general.worktree.read',
  'settings.general.worktree.pick',
  'settings.general.worktree.save',
  'settings.providers.read',
  'settings.providers.close',
  'settings.providers.remove.confirm',
  'settings.providers.discover',
  'settings.providers.discover.cancel',
  'settings.providers.save',
  'settings.providers.lookup',
  'settings.models.read',
  'settings.models.close',
  'settings.models.enabled',
  'settings.models.contextWindow',
  'settings.models.providerEfforts',
  'settings.models.lookup',
  'settings.userMcp.read',
  'settings.userMcp.close',
  'settings.userMcp.submit',
  'settings.userMcp.lookup',
  'settings.userMcp.cancel',
  'settings.userMcp.clear',
  'settings.userMcp.tools',
  'settings.plugins.publicTools',
  'settings.plugins.account',
  'settings.plugins.mcp.read',
  'settings.plugins.mcp.tools',
  'settings.plugins.mcp.skills',
  'settings.plugins.mcp.skill',
  'settings.plugins.skill.preview',
  'settings.plugins.skill.document',
  'settings.plugins.mcp.submit',
  'settings.plugins.mcp.credential',
  'settings.plugins.mcp.packageConfiguration',
  'settings.plugins.mcp.python',
  'settings.plugins.mcp.lookup',
  'settings.plugins.mcp.cancel',
  'settings.plugins.list',
  'settings.plugins.registration',
  'settings.plugins.marketplace.inspect',
  'settings.plugins.marketplace.registration',
  'settings.plugins.close',
  'settings.plugins.inspect',
  'settings.plugins.install',
  'settings.plugins.checkUpdate',
  'settings.plugins.update',
  'settings.plugins.setEnabled',
  'settings.plugins.setComponentEnabled',
  'settings.plugins.rollback',
  'settings.plugins.remove',
  'settings.plugins.skill.register',
  'settings.skills.projects',
  'settings.skills.open',
  'settings.skills.next',
  'settings.skills.close',
  'settings.skills.document',
  'settings.skills.document.close',
  'settings.skills.setEnabled',
  'settings.skills.openFile',
  'settings.skills.reveal',
  'settings.skills.uninstall',
  'webSearch.settings.read',
  'webSearch.settings.save',
  'webSearch.settings.test',
] as const;
export type NativeSettingsRequest = NativeRequest & { readonly generation: number };
const methods: ReadonlySet<string> = new Set(methodNames);
const releaseMethods: ReadonlySet<string> = new Set([
  'settings.plugins.close',
  'settings.providers.close',
  'settings.providers.discover.cancel',
  'settings.models.close',
  'settings.userMcp.close',
  'settings.skills.close',
  'settings.skills.document.close',
]);
const resultKinds: ReadonlySet<string> = new Set([
  'settings.archive',
  'settings.archive.restored',
  'settings.archive.deletion',
  'settings.general.fileApplications',
  'settings.storage.trees',
  'settings.storage.deletion',
  'settings.storage',
  'settings.general.mcpTls',
  'settings.general.shell',
  'settings.general.worktree',
  'settings.general.worktree.picked',
  'settings.providers',
  'settings.providers.remove.confirmed',
  'settings.providers.directory',
  'settings.providers.submission',
  'settings.models',
  'settings.models.submission',
  'settings.userMcp',
  'settings.userMcp.submission',
  'settings.userMcp.tools',
  'settings.plugins.list',
  'settings.plugins.registration',
  'settings.plugins.inspection',
  'settings.plugins.account',
  'settings.plugins.mcp',
  'settings.plugins.mcp.tools',
  'settings.plugins.mcp.skills',
  'settings.plugins.mcp.skill',
  'settings.plugins.skill.preview',
  'settings.plugins.skill.document',
  'settings.plugins.mcp.credential',
  'settings.plugins.mcp.packageConfiguration',
  'settings.plugins.mcp.python',
  'settings.plugins.mcp.submission',
  'settings.plugins.skill.registered',
  'settings.skills.projects',
  'settings.skills.page',
  'settings.skills.document',
  'settings.skills.uninstall',
  'webSearch.settings',
  'webSearch.test',
]);
const record = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype;
const keys = (v: Record<string, unknown>, allowed: readonly string[]) =>
  Reflect.ownKeys(v).every(
    (key) =>
      typeof key === 'string' &&
      allowed.includes(key) &&
      'value' in Object.getOwnPropertyDescriptor(v, key)!,
  );
const count = (v: unknown): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const text = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 4096;
const theme = (v: unknown) => v === 'dark' || v === 'light' || v === 'system';
export const nativeSettingsId = (v: unknown): v is string =>
  typeof v === 'string' && /^[a-z0-9-]{1,128}$/u.test(v);

/** Reject extra object capabilities/getters and bound aggregate payload before relaying. */
function data(value: unknown, limit: number) {
  let remaining = limit;
  const check = (v: unknown, depth: number): boolean => {
    if (--remaining < 0 || depth > 20) return false;
    if (v === null || v === undefined || typeof v === 'boolean') return true;
    if (typeof v === 'number') return Number.isFinite(v);
    if (typeof v === 'string') {
      remaining -= v.length;
      return remaining >= 0;
    }
    if (Array.isArray(v)) return v.length <= 16_384 && v.every((x) => check(x, depth + 1));
    if (!record(v)) return false;
    const own = Reflect.ownKeys(v);
    return (
      own.length <= 256 &&
      own.every((key) => {
        if (
          typeof key !== 'string' ||
          key === '__proto__' ||
          key === 'constructor' ||
          key.length > 256
        )
          return false;
        const prop = Object.getOwnPropertyDescriptor(v, key);
        remaining -= key.length;
        return !!prop && 'value' in prop && check(prop.value, depth + 1);
      })
    );
  };
  return check(value, 0);
}
const scopeId = (v: unknown) => typeof v === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(v);
const selection = (v: unknown) =>
  record(v) &&
  keys(v, ['storeId', 'session', 'viewSelection']) &&
  text(v.storeId) &&
  record(v.session) &&
  keys(v.session, ['id']) &&
  text(v.session.id) &&
  (v.viewSelection === undefined || count(v.viewSelection));
const submissions = (v: unknown, storeId: unknown, kind: string) =>
  v === undefined ||
  (Array.isArray(v) &&
    v.length <= 512 &&
    v.every(
      (entry) =>
        record(entry) && entry.kind === kind && entry.storeId === storeId && text(entry.commandId),
    ));

/**
 * Existing MCP journals may retain the arguments and inline headers of the original add.
 * The settings UI uses only kind/name for pending add facts. Do not copy those original
 * configuration bytes to the narrowly scoped overlay. This is display data, never replayed.
 */
function mcpDisplaySubmission(row: NativeUserMcpSubmission): NativeUserMcpSubmission {
  const { operation } = row;
  if (operation.kind !== 'add') return row;
  return {
    ...row,
    operation: {
      kind: 'add',
      name: operation.name,
      entry:
        operation.entry.type === 'http'
          ? { type: 'http', url: '' }
          : { type: 'stdio', command: '' },
    },
  };
}
function isMcpDisplaySubmission(value: unknown) {
  if (!record(value) || !record(value.operation)) return false;
  const { operation } = value;
  if (operation.kind !== 'add') return true;
  if (!keys(operation, ['kind', 'name', 'entry']) || !record(operation.entry)) return false;
  return operation.entry.type === 'http'
    ? keys(operation.entry, ['type', 'url']) && operation.entry.url === ''
    : operation.entry.type === 'stdio' &&
        keys(operation.entry, ['type', 'command']) &&
        operation.entry.command === '';
}
export function projectNativeSettingsState(state: NativeSettingsState): NativeSettingsState {
  return {
    ...state,
    userMcpSubmissions: state.userMcpSubmissions
      ?.filter((row) => row.storeId === state.storeId)
      .slice(-512)
      .map(mcpDisplaySubmission),
    providerSubmissions: state.providerSubmissions
      ?.filter((row) => row.storeId === state.storeId)
      .slice(-512),
    modelSubmissions: state.modelSubmissions
      ?.filter((row) => row.storeId === state.storeId)
      .slice(-512),
  };
}
export function projectNativeSettingsReply(reply: NativeReply): NativeReply {
  const value = reply.ok && reply.value;
  if (value && 'kind' in value && value.kind === 'settings.userMcp.submission') {
    if (!('operation' in value) || !('association' in value))
      return { ok: false, code: 'invalid_native_settings_reply' };
    return { ok: true, value: mcpDisplaySubmission(value as NativeUserMcpSubmission) };
  }
  return reply;
}

export function isNativeSettingsState(v: unknown): v is NativeSettingsState {
  return (
    record(v) &&
    keys(v, [
      'instanceId',
      'generation',
      'storeId',
      'workspaceId',
      'pluginMcpSessionId',
      'selection',
      'webSearchSessionId',
      'canReadWebSearch',
      'windowsShell',
      'canConfigureWorktrees',
      'archiveRevision',
      'editor',
      'appearance',
      'theme',
      'userMcpSubmissions',
      'providerSubmissions',
      'modelSubmissions',
    ]) &&
    data(v, 1_048_576) &&
    nativeSettingsId(v.instanceId) &&
    count(v.generation) &&
    (v.storeId === undefined || text(v.storeId)) &&
    (v.workspaceId === undefined || (text(v.storeId) && text(v.workspaceId))) &&
    (v.selection === undefined ||
      (selection(v.selection) && (v.selection as NativeSettingsSelection).storeId === v.storeId)) &&
    (v.pluginMcpSessionId === undefined ||
      (text(v.pluginMcpSessionId) &&
        text(v.workspaceId) &&
        (v.selection as NativeSettingsSelection | undefined)?.session.id ===
          v.pluginMcpSessionId)) &&
    (v.webSearchSessionId === undefined ||
      (text(v.webSearchSessionId) &&
        (v.selection as NativeSettingsSelection | undefined)?.session.id ===
          v.webSearchSessionId)) &&
    typeof v.canReadWebSearch === 'boolean' &&
    typeof v.windowsShell === 'boolean' &&
    (v.canConfigureWorktrees === undefined || typeof v.canConfigureWorktrees === 'boolean') &&
    (v.archiveRevision === undefined || (scopeId(v.storeId) && count(v.archiveRevision))) &&
    isDesktopEditor(v.editor) &&
    theme(v.appearance) &&
    (v.theme === 'light' || v.theme === 'dark') &&
    submissions(v.userMcpSubmissions, v.storeId, 'settings.userMcp.submission') &&
    (!Array.isArray(v.userMcpSubmissions) || v.userMcpSubmissions.every(isMcpDisplaySubmission)) &&
    submissions(v.providerSubmissions, v.storeId, 'settings.providers.submission') &&
    submissions(v.modelSubmissions, v.storeId, 'settings.models.submission')
  );
}

const treeCursor = (value: unknown) =>
  typeof value === 'string' && /^(0|[1-9][0-9]{0,18}|disk-[1-9][0-9]{0,9})$/.test(value);
const treeFingerprint = (value: unknown) =>
  typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
function storageRequest(value: Record<string, unknown>) {
  const common = ['method', 'generation', 'expectedStoreId'];
  if (!scopeId(value.expectedStoreId)) return false;
  switch (value.method) {
    case 'settings.storage.read':
      return keys(value, common);
    case 'settings.storage.trees':
      return keys(value, [...common, 'afterSeq']) && treeCursor(value.afterSeq);
    case 'settings.storage.inspect':
      return keys(value, [...common, 'commandId']) && scopeId(value.commandId);
    case 'settings.storage.deleteChats':
    case 'settings.storage.deleteTrees': {
      const chats = value.method === 'settings.storage.deleteChats';
      const targets = value.targets;
      return (
        keys(value, [...common, 'targets', ...(chats ? ['revision'] : [])]) &&
        (!chats || count(value.revision)) &&
        Array.isArray(targets) &&
        targets.length > 0 &&
        targets.length <= 50 &&
        targets.every(
          (t) =>
            record(t) &&
            scopeId(t.id) &&
            (chats
              ? keys(t, ['id'])
              : keys(t, ['id', 'fingerprint']) && treeFingerprint(t.fingerprint)),
        ) &&
        new Set(targets.map((t) => t.id)).size === targets.length
      );
    }
    default:
      return false;
  }
}
function storageTrees(value: Record<string, unknown>) {
  return (
    keys(value, ['kind', 'storeId', 'rows', 'next']) &&
    scopeId(value.storeId) &&
    (value.next === undefined || treeCursor(value.next)) &&
    Array.isArray(value.rows) &&
    value.rows.length <= 50 &&
    value.rows.every(
      (r) =>
        record(r) &&
        keys(r, [
          'commandId',
          'path',
          'status',
          'fingerprint',
          'workspaceId',
          'project',
          'title',
        ]) &&
        (r.workspaceId === undefined || scopeId(r.workspaceId)) &&
        (r.project === undefined || (typeof r.project === 'string' && r.project.length <= 4096)) &&
        (r.title === undefined || (typeof r.title === 'string' && r.title.length <= 4096)) &&
        scopeId(r.commandId) &&
        typeof r.path === 'string' &&
        r.path.length > 0 &&
        r.path.length <= 16384 &&
        treeStates.some((s) => s === r.status) &&
        (r.status === 'ready' ? treeFingerprint(r.fingerprint) : r.fingerprint === undefined),
    )
  );
}
function storageDeletion(value: Record<string, unknown>) {
  return (
    keys(value, ['kind', 'storeId', 'applied', 'phase']) &&
    scopeId(value.storeId) &&
    Array.isArray(value.applied) &&
    value.applied.length <= 50 &&
    value.applied.every(scopeId) &&
    ['applied', 'failed', 'unknown', 'cancelled', 'running'].some((p) => p === value.phase)
  );
}

export function isNativeSettingsRequest(value: unknown): value is NativeSettingsRequest {
  return (
    record(value) &&
    data(value, 262_144) &&
    text(value.method) &&
    methods.has(value.method) &&
    count(value.generation) &&
    (value.method !== 'settings.archive.read' ||
      (keys(value, ['method', 'generation', 'expectedStoreId', 'offset', 'revision']) &&
        scopeId(value.expectedStoreId) &&
        count(value.offset) &&
        ((value.offset === 0 && value.revision === undefined) || count(value.revision)))) &&
    ((value.method !== 'settings.archive.restore' && value.method !== 'settings.archive.delete') ||
      (keys(value, ['method', 'generation', 'expectedStoreId', 'sessionId', 'revision']) &&
        scopeId(value.expectedStoreId) &&
        scopeId(value.sessionId) &&
        count(value.revision))) &&
    ((value.method !== 'state' &&
      value.method !== 'settings.general.worktree.pick' &&
      value.method !== 'settings.general.fileApplications.read') ||
      keys(value, ['method', 'generation'])) &&
    (!value.method.startsWith('settings.storage.') || storageRequest(value)) &&
    (value.method !== 'settings.general.mcpTls.read' ||
      (keys(value, ['method', 'generation', 'expectedStoreId']) &&
        scopeId(value.expectedStoreId))) &&
    (value.method !== 'settings.general.mcpTls.save' ||
      (keys(value, ['method', 'generation', 'expectedStoreId', 'enabled']) &&
        scopeId(value.expectedStoreId) &&
        typeof value.enabled === 'boolean')) &&
    (!value.method.startsWith('settings.plugins.') || isNativePluginRequest(value))
  );
}
export const isNativeSettingsRelease = (request: NativeRequest) =>
  releaseMethods.has(request.method);
export function isNativeSettingsIntent(v: unknown): v is NativeSettingsIntent {
  return (
    record(v) &&
    ((keys(v, ['type']) && v.type === 'close') ||
      (keys(v, ['type', 'commit']) &&
        v.type === 'saved' &&
        (v.commit === undefined ||
          (record(v.commit) &&
            keys(v.commit, ['generation', 'storeId', 'commandIds']) &&
            count(v.commit.generation) &&
            scopeId(v.commit.storeId) &&
            Array.isArray(v.commit.commandIds) &&
            v.commit.commandIds.length > 0 &&
            v.commit.commandIds.length <= 1024 &&
            v.commit.commandIds.every(
              (id) => typeof id === 'string' && /^[A-Za-z0-9_.-]{1,128}$/.test(id),
            )))) ||
      (keys(v, ['type', 'editor']) && v.type === 'editor' && isDesktopEditor(v.editor)) ||
      (keys(v, ['type', 'theme']) && v.type === 'theme' && theme(v.theme)))
  );
}
export function isNativeSettingsAction(v: unknown): v is NativeSettingsAction {
  if (!record(v) || !data(v, 262_400) || !nativeSettingsId(v.instanceId)) return false;
  const { instanceId: _, ...body } = v;
  return (
    isNativeSettingsIntent(body) ||
    (keys(body, ['type']) && (body.type === 'retired' || body.type === 'unavailable')) ||
    (keys(body, ['type', 'requestId', 'request']) &&
      body.type === 'request' &&
      nativeSettingsId(body.requestId) &&
      isNativeSettingsRequest(body.request))
  );
}

const empty = (v: unknown) => Array.isArray(v) && v.length === 0;
function recovery(v: Record<string, unknown>) {
  if (
    !keys(v, [
      'generation',
      'directory',
      'selection',
      'providerSettingsSubmissions',
      'modelSettingsSubmissions',
      'creationSubmissions',
      'inputSubmissions',
      'permissionSubmissions',
      'interactionSubmissions',
    ])
  )
    return false;
  const dir = v.directory;
  const sel = v.selection;
  const store = record(dir) ? dir.storeId : record(sel) ? sel.storeId : undefined;
  return (
    count(v.generation) &&
    empty(v.creationSubmissions) &&
    empty(v.inputSubmissions) &&
    empty(v.permissionSubmissions) &&
    empty(v.interactionSubmissions) &&
    (dir === undefined ||
      (record(dir) &&
        keys(dir, ['storeId', 'workspaces', 'sessions']) &&
        text(dir.storeId) &&
        empty(dir.workspaces) &&
        empty(dir.sessions))) &&
    (sel === undefined ||
      (record(sel) && keys(sel, ['storeId']) && text(sel.storeId) && sel.storeId === store)) &&
    submissions(v.providerSettingsSubmissions, store, 'settings.providers.submission') &&
    submissions(v.modelSettingsSubmissions, store, 'settings.models.submission')
  );
}

export function isNativeSettingsReply(v: unknown): v is NativeReply {
  if (!record(v) || !data(v, 4_194_304)) return false;
  if (v.ok === false)
    return (
      keys(v, ['ok', 'code']) &&
      typeof v.code === 'string' &&
      /^[a-z][a-z0-9_]{0,100}$/u.test(v.code)
    );
  if (v.ok !== true || !keys(v, ['ok', 'value'])) return false;
  if (v.value === null) return true;
  if (!record(v.value)) return false;
  return typeof v.value.kind === 'string'
    ? resultKinds.has(v.value.kind) &&
        (v.value.kind !== 'settings.storage.trees' || storageTrees(v.value)) &&
        (v.value.kind !== 'settings.storage.deletion' || storageDeletion(v.value)) &&
        (v.value.kind !== 'settings.storage' || storageReply(v.value)) &&
        (v.value.kind !== 'settings.archive' || archivePage(v.value)) &&
        (v.value.kind !== 'settings.archive.deletion' ||
          (keys(v.value, ['kind', 'storeId', 'sessionId', 'phase']) &&
            scopeId(v.value.storeId) &&
            scopeId(v.value.sessionId) &&
            (v.value.phase === 'cancelled' ||
              v.value.phase === 'applied' ||
              v.value.phase === 'unknown'))) &&
        (v.value.kind !== 'settings.archive.restored' ||
          (keys(v.value, ['kind', 'storeId', 'revision', 'sessionId']) &&
            scopeId(v.value.storeId) &&
            count(v.value.revision) &&
            scopeId(v.value.sessionId))) &&
        (v.value.kind !== 'settings.general.fileApplications' || fileApplicationsReply(v.value)) &&
        (v.value.kind !== 'settings.general.worktree.picked' ||
          (keys(v.value, ['kind', 'directoryPath']) && text(v.value.directoryPath))) &&
        (v.value.kind !== 'settings.plugins.mcp' ||
          v.value.python === undefined ||
          isNativePluginPythonPreparation(v.value.python)) &&
        (v.value.kind !== 'settings.plugins.mcp' ||
          v.value.packageConfiguration === undefined ||
          isNativeRegistryPackageConfiguration(v.value.packageConfiguration)) &&
        (v.value.kind !== 'settings.plugins.mcp.credential' ||
          (keys(v.value, ['kind', 'credentialPresent']) &&
            typeof v.value.credentialPresent === 'boolean')) &&
        (v.value.kind !== 'settings.plugins.mcp.packageConfiguration' ||
          (keys(v.value, ['kind', 'configured']) && typeof v.value.configured === 'boolean')) &&
        (v.value.kind !== 'settings.plugins.mcp.python' ||
          (keys(v.value, ['kind', 'serverId', 'python']) &&
            scopeId(v.value.serverId) &&
            isNativePluginPythonPreparation(v.value.python))) &&
        (v.value.kind !== 'settings.userMcp.submission' || isMcpDisplaySubmission(v.value))
    : recovery(v.value);
}

function storageReply(value: Record<string, unknown>) {
  const { sizes } = value;
  return (
    keys(value, ['kind', 'storeId', 'sizes', 'incompleteWorktrees']) &&
    (value.incompleteWorktrees === undefined || typeof value.incompleteWorktrees === 'boolean') &&
    scopeId(value.storeId) &&
    record(sizes) &&
    keys(sizes, [...storageGroups]) &&
    storageGroups.every((key) => count(sizes[key]))
  );
}

function archivePage(value: Record<string, unknown>) {
  return (
    keys(value, ['kind', 'storeId', 'revision', 'canDelete', 'rows', 'nextOffset']) &&
    typeof value.canDelete === 'boolean' &&
    scopeId(value.storeId) &&
    count(value.revision) &&
    (value.nextOffset === undefined || count(value.nextOffset)) &&
    Array.isArray(value.rows) &&
    value.rows.length <= 50 &&
    value.rows.every(
      (row) =>
        record(row) &&
        keys(row, ['id', 'workspaceId', 'project', 'title', 'updatedAt']) &&
        scopeId(row.id) &&
        scopeId(row.workspaceId) &&
        text(row.project) &&
        typeof row.title === 'string' &&
        row.title.length <= 4096 &&
        (row.updatedAt === undefined || count(row.updatedAt)),
    )
  );
}

function fileApplicationsReply(value: Record<string, unknown>) {
  return (
    keys(value, ['kind', 'applications', 'preferred', 'incomplete']) &&
    typeof value.incomplete === 'boolean' &&
    Array.isArray(value.applications) &&
    value.applications.length <= 516 &&
    value.applications.every(
      (app) =>
        record(app) &&
        keys(app, ['id', 'label', 'icon']) &&
        isDesktopEditor(app.id) &&
        app.id !== 'auto' &&
        typeof app.label === 'string' &&
        app.label.length > 0 &&
        app.label.length <= 160 &&
        (app.icon === undefined ||
          (typeof app.icon === 'string' &&
            app.icon.length <= 11000 &&
            /^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/u.test(app.icon))),
    ) &&
    value.applications.some((app) => app.id === 'system-default') &&
    value.applications.some((app) => app.id === value.preferred) &&
    new Set(value.applications.map((app) => app.id)).size === value.applications.length
  );
}
