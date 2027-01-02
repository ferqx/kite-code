import { Database } from 'bun:sqlite';
import { expect } from 'bun:test';
import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { runInNewContext } from 'node:vm';
import type { NativeBrowserTransport } from '@kite-ai/agent/browser';
import type { AgentClient } from '@kite-ai/client';
import type { WebContents } from 'electron';
import type { BrowserGrantScope, NativeBrowserPageHost } from '../../electron/browser-page-host';
import type { DevelopmentServiceReload } from '../../electron/development';
import type { PreviewFileHost } from '../../electron/file-preview-actions';
import { createNativeCallerGenerationOwner, type NativeCaller } from '../../electron/native-caller';
import { assertNativeSender } from '../../electron/native-ipc';
import type { ScheduledTaskClock, ScheduledTaskRunner } from '../../electron/scheduled-task-runner';
import { createScheduledTaskData, scheduledTaskSchemas } from '../../electron/scheduled-tasks';
import type { WindowsProfilePermissionIssue } from '../../electron/windows-access';
import type {
  NativeBridge,
  NativeCreation,
  NativeRequest,
  NativeState,
} from '../../src/native-bridge';
import {
  nativeDraftFlushChannel,
  nativeDraftFlushReadyChannel,
  nativeDraftFlushReplyChannel,
} from '../../src/native-draft-flush-bridge';

type BrowserRegistration = {
  automation?: NativeBrowserPageHost;
  selectedScope?: () => BrowserGrantScope | undefined;
  grantScope?: () => BrowserGrantScope | undefined;
};

export function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

type Barrier = 'launch' | 'profile' | 'creation' | 'none';
type Service = {
  id: number;
  client: AgentClient;
  closed: boolean;
  bootstrap: { storeId: string };
  exited: Promise<number>;
  busy?: boolean;
  busyOnShutdown?: boolean;
  shutdownUnknown?: boolean;
  sealedBeforeAck?: boolean;
  sealed?: boolean;
  statusUnavailableAfterShutdown?: boolean;
  idleShutdownAttempts: number;
  idleShutdownStatus(): Promise<'busy' | 'idle' | 'sealed'>;
  tryShutdownIfIdle(): Promise<boolean>;
  close(): Promise<void>;
};

/** Run the original Main module with finite host ports, not a copied lifecycle implementation.
 * SQLite scheduling and ScheduledTaskRunner are real. Electron, paired process admission and
 * the renderer are controlled ports; this does not establish Electron or OS cleanup qualification.
 */
export async function mainFixture(
  barrier: Barrier,
  holdServiceClose = false,
  rejectServiceClose = false,
  holdRendererLoad = false,
  barrierService = 1,
  holdAppReady = false,
  rendererBarrierService = 0,
  permissionIssue?: WindowsProfilePermissionIssue,
) {
  const root = mkdtempSync(join(tmpdir(), 'kite-main-scheduling-'));
  const mainPath = fileURLToPath(new URL('../../electron/main.ts', import.meta.url));
  const runnerPath = fileURLToPath(
    new URL('../../electron/scheduled-task-runner.ts', import.meta.url),
  );
  const key = `__kiteMainLifecycle_${crypto.randomUUID().replaceAll('-', '')}`;
  const entered = deferred(),
    release = deferred(),
    registered = deferred(),
    exited = deferred<number>();
  const services: Service[] = [],
    runners: ScheduledTaskRunner[] = [];
  const posts: { service: number; kind: 'create' | 'start'; afterClose: boolean }[] = [];
  const resources: { service: number; closed: boolean; close(): void }[] = [];
  const lifecyclePhases: string[] = [],
    exitCodes: number[] = [];
  const rendererEntered = deferred(),
    rendererLoad = deferred(),
    rendererHeld = deferred();
  const appReady = deferred();
  const runnerStopping = deferred();
  const permissionEntered = deferred();
  const permissionResult = deferred<{ response: number; checkboxChecked: boolean }>();
  let pendingPermission = permissionIssue;
  const trace: string[] = [],
    errors: unknown[] = [];
  const dialogs: unknown[][] = [];
  const externalUrls: string[] = [];
  const desktopTargets: string[] = [];
  let previewFileHost: PreviewFileHost | undefined;
  let rejectExternalOpen = false;
  const presentationFailures = new Set<string>();
  let windowOpenHandler!: Parameters<WebContents['setWindowOpenHandler']>[0];
  const windowMessages: string[] = [];
  const flushRequests: unknown[] = [];
  const ipc = Object.assign(new EventEmitter(), {
    handle() {},
  });
  const rendererIpc = new EventEmitter();
  let requestGate: ((request: NativeRequest) => void) | undefined;
  let workInspection: Promise<boolean> | undefined;
  let workspaceDecision: ReturnType<typeof deferred<boolean>> | undefined;
  let confirmWorkspaceRemoval!: (label: string) => Promise<boolean>;
  const browserRegistrations: BrowserRegistration[] = [];
  let callerState = (): NativeState => ({ generation: 1 }) as NativeState;
  let browserScope: NativeCaller['browserScope'] = () => undefined;
  const browserStartups: {
    desktopBrowser?: { endpoint: string; token: string };
    startupTimeoutMs?: number;
    onStartupTiming?: unknown;
  }[] = [];
  let beforeServiceClose: (() => Promise<void>) | undefined;
  let windowDestroyed = false;
  let windowVisible = false;
  let windowMinimized = false;
  const windows: BrowserWindow[] = [];
  const trays: FixtureTray[] = [];
  const appUserModelIds: string[] = [];
  let instanceLocks = 0;
  let dockHides = 0;
  let appHides = 0;
  const clocks = new Map<
    AgentClient,
    { clock: ScheduledTaskClock; timers: Map<unknown, () => void> }
  >();
  let open!: () => Promise<unknown>;
  let reload!: (request: DevelopmentServiceReload) => Promise<false | undefined>;
  let profileCalls = 0;
  const connected = deferred<Socket>(),
    mainConnection = deferred<Socket>(),
    serviceClosing = deferred(),
    releaseServiceClose = deferred();
  const sockets = new Set<Socket>();
  const control = createServer((socket) => {
    sockets.add(socket);
    socket.on('error', (error) => errors.push(error));
    socket.resume();
    connected.resolve(socket);
  });
  await new Promise<void>((resolve) => control.listen(0, '127.0.0.1', resolve));
  const address = control.address();
  if (!address || typeof address === 'string') throw Error('fixture_control_unavailable');
  const app = Object.assign(new EventEmitter(), {
    setName: () => {},
    getLocale: () => 'zh-CN',
    setAppUserModelId: (id: string) => appUserModelIds.push(id),
    requestSingleInstanceLock: () => {
      instanceLocks++;
      return true;
    },
    getAppPath: () => root,
    getPath: (name: string) => {
      if (name !== 'userData') throw Error(`unexpected_app_path: ${name}`);
      return root;
    },
    getVersion: () => 'fixture',
    setAboutPanelOptions: () => {},
    hide: () => {
      appHides += 1;
      if (presentationFailures.has('app')) throw Error('fixture_app_hide_failed');
    },
    dock: {
      setIcon: (path: string) => trace.push(`dock:icon:${path.slice(root.length)}`),
      hide: () => {
        dockHides += 1;
        if (presentationFailures.has('dock')) throw Error('fixture_dock_hide_failed');
      },
    },
    whenReady: async () => {
      if (holdAppReady) await appReady.promise;
    },
    quit() {
      let prevented = false;
      app.emit('before-quit', {
        preventDefault() {
          prevented = true;
        },
      });
      if (!prevented) app.exit(0);
    },
    exit(code: number) {
      exitCodes.push(code);
      for (const closing of windows) if (!closing.isDestroyed()) closing.destroy();
      app.emit('will-quit');
      exited.resolve(code);
    },
  });
  class BrowserWindow extends EventEmitter {
    static getAllWindows() {
      return windows.filter((window) => !window.isDestroyed());
    }
    constructor(..._args: unknown[]) {
      super();
      windows.push(this);
    }
    webContents = Object.assign(new EventEmitter(), {
      ipc,
      mainFrame: { url: 'http://127.0.0.1:43219/' },
      isDestroyed: () => windowDestroyed,
      send: (channel: string, event?: { kind: string; phase: string }) => {
        windowMessages.push(channel);
        rendererIpc.emit(channel, {}, event);
        if (channel === nativeDraftFlushChannel) flushRequests.push(event);
        if (event?.kind === 'lifecycle') lifecyclePhases.push(event.phase);
      },
      setWindowOpenHandler: (handler: typeof windowOpenHandler) => {
        windowOpenHandler = handler;
      },
      setIgnoreMenuShortcuts: () => {},
      session: {
        setPermissionRequestHandler: () => {},
        setPermissionCheckHandler: () => {},
        webRequest: { onHeadersReceived: () => {} },
      },
    });
    isDestroyed() {
      return windowDestroyed;
    }
    show() {
      if (this.isDestroyed()) throw Error('fixture_show_destroyed_window');
      windowVisible = true;
      trace.push('window:show');
    }
    hide() {
      trace.push('window:hide');
      if (presentationFailures.has('window')) throw Error('fixture_window_hide_failed');
      windowVisible = false;
    }
    isMinimized() {
      return windowMinimized;
    }
    restore() {
      windowMinimized = false;
      trace.push('window:restore');
    }
    focus() {
      if (this.isDestroyed()) throw Error('fixture_focus_destroyed_window');
      trace.push('window:focus');
    }
    destroy() {
      if (windowDestroyed) return;
      windowDestroyed = true;
      windowVisible = false;
      trace.push('window:destroy');
      this.emit('closed');
      app.emit('window-all-closed');
    }
    removeMenu() {}
    setMenu() {}
    setMenuBarVisibility() {}
    setBackgroundColor() {}
    setTitleBarOverlay() {}
    async loadURL() {
      rendererEntered.resolve();
      if (
        holdRendererLoad &&
        (rendererBarrierService === 0 || services.length === rendererBarrierService)
      ) {
        rendererHeld.resolve();
        await rendererLoad.promise;
      }
    }
  }
  class FixtureTray extends EventEmitter {
    readonly icon: string;
    destroyed = false;
    tooltip = '';
    menu: { label?: string; click?: () => void }[] = [];
    constructor(icon: string) {
      super();
      this.icon = icon;
      trays.push(this);
    }
    setToolTip(value: string) {
      this.tooltip = value;
    }
    setContextMenu(menu: typeof this.menu) {
      this.menu = menu;
    }
    destroy() {
      trace.push('tray:destroy');
      if (presentationFailures.has('tray')) throw Error('fixture_tray_destroy_failed');
      this.destroyed = true;
    }
  }
  const fixture = {
    assertNativeSender,
    errors,
    observeConnection: (connection: Socket) => mainConnection.resolve(connection),
    electron: {
      app,
      BrowserWindow,
      clipboard: { writeText: () => {} },
      shell: {
        async openExternal(url: string) {
          externalUrls.push(url);
          if (rejectExternalOpen) throw Error('fixture_browser_unavailable');
        },
      },
      dialog: {
        showErrorBox: (...args: unknown[]) => errors.push(args),
        showMessageBox: async (...args: unknown[]) => {
          dialogs.push(args);
          if ((args[0] as { title?: string }).title === 'Kite 数据权限异常') {
            trace.push('permissions:dialog');
            permissionEntered.resolve();
            return permissionResult.promise;
          }
          throw Error('unexpected_fixture_dialog');
        },
      },
      ipcMain: ipc,
      session: {
        fromPartition() {
          throw Error('fixture_marketplace_not_requested');
        },
      },
      Menu: { buildFromTemplate: (template: unknown) => template, setApplicationMenu() {} },
      nativeTheme: Object.assign(new EventEmitter(), { shouldUseDarkColors: false }),
      Tray: FixtureTray,
    },
    async openFromWindowsDesktop(_owner: unknown, target: string) {
      desktopTargets.push(target);
      if (/^https?:\/\//.test(target)) externalUrls.push(target);
      if (rejectExternalOpen) throw Error('fixture_desktop_open_failed');
    },
    selectProfile: () => ({
      dataRoot: root,
      profile: 'profile',
      profilePath: join(root, 'profile'),
    }),
    loadWindowsAccess: () => ({
      profilePermissions() {
        trace.push('permissions:inspect');
        return (
          pendingPermission && {
            ...pendingPermission,
            repair() {
              trace.push('permissions:repair');
              pendingPermission!.repair();
              pendingPermission = undefined;
            },
          }
        );
      },
    }),
    parseNativeAssets: (value: unknown) => value,
    verifyNativeAsset: () => {},
    unused: () => {
      throw Error('unexpected_fixture_port');
    },
    canonicalProtectedPath: (path: string) => path,
    registerNativeIpc: (options: {
      caller: typeof open;
      assertRequestAllowed?: (request: NativeRequest) => void;
      confirmWorkspaceRemoval: typeof confirmWorkspaceRemoval;
      previewFiles: PreviewFileHost;
    }) => {
      previewFileHost = options.previewFiles;
      requestGate = options.assertRequestAllowed;
      open = options.caller;
      confirmWorkspaceRemoval = options.confirmWorkspaceRemoval;
      registered.resolve();
      return () => {};
    },
    register: () => {},
    createNativeGlobalDialogHost() {
      return {
        prewarm() {},
        syncTheme() {},
        active: () => !!workspaceDecision,
        dismiss() {
          trace.push('dialog:dismiss');
          if (presentationFailures.has('dialog')) throw Error('fixture_dialog_dismiss_failed');
          workspaceDecision?.resolve(false);
          workspaceDecision = undefined;
        },
        async confirm(content: { kind: string }) {
          if (content.kind === 'workspace-removal') {
            workspaceDecision = deferred<boolean>();
            return workspaceDecision.promise;
          }
          throw Error('unexpected_fixture_dialog_kind');
        },
      };
    },
    registerNativeBrowserIpc: (options: BrowserRegistration) => {
      browserRegistrations.push(options);
      return () => {};
    },
    parseDesktopDevelopment: (value: unknown) => value,
    desktopContentSecurityPolicy: () => "default-src 'none'",
    guardDevelopmentLogPipes: () => {},
    serveDevelopmentReload: (options: { reload: typeof reload }) => {
      reload = options.reload;
      return () => {};
    },
    async acquireDesktopProfileAccess() {
      if (++profileCalls === barrierService && barrier === 'profile') {
        entered.resolve();
        await release.promise;
      }
      return {
        close() {
          trace.push('profile:close');
        },
      };
    },
    async launchPairedService(options: (typeof browserStartups)[number]) {
      browserStartups.push(options);
      const pinnedSessions = new Set<string>();
      const id = services.length + 1;
      trace.push(`${id}:service:launch`);
      const service: Service = {
        id,
        closed: false,
        bootstrap: { storeId: 'store' },
        exited: Promise.resolve(0),
        idleShutdownAttempts: 0,
        async idleShutdownStatus() {
          if (service.statusUnavailableAfterShutdown && service.idleShutdownAttempts)
            throw Error('fixture_status_unavailable');
          return service.sealed ? 'sealed' : service.busy ? 'busy' : 'idle';
        },
        async tryShutdownIfIdle() {
          service.idleShutdownAttempts++;
          if (service.sealedBeforeAck) service.sealed = true;
          if (service.shutdownUnknown)
            throw Object.assign(Error('network_outcome_unknown'), {
              code: 'network_outcome_unknown',
            });
          return !service.busyOnShutdown;
        },
        client: {
          serverInfo: { storeId: 'store' },
          async createSession(input: NativeCreation['input']) {
            posts.push({ service: id, kind: 'create', afterClose: service.closed });
            if (id === 1 && barrier === 'creation') {
              entered.resolve();
              await release.promise;
            }
            return { id: input.sessionId, workspaceId: input.workspaceId, parentSessionId: null };
          },
          async getPermissionMode(sessionId: string) {
            return {
              storeId: 'store',
              sessionId,
              scopeSessionId: sessionId,
              mode: 'auto',
              revision: '0',
              defaultMode: 'auto',
              defaultRevision: '0',
            };
          },
          async setPermissionMode(
            sessionId: string,
            input: Parameters<AgentClient['setPermissionMode']>[1],
          ) {
            expect(input).toMatchObject({
              expectedStoreId: 'store',
              mode: 'auto',
              ifRevision: '0',
              ifDefaultRevision: '0',
              makeDefault: false,
            });
            pinnedSessions.add(sessionId);
            return { state: 'applied' };
          },
          async startRun(sessionId: string) {
            expect(pinnedSessions.has(sessionId)).toBe(true);
            posts.push({ service: id, kind: 'start', afterClose: service.closed });
            throw Error('fixture_start_not_admitted');
          },
          async getCommand() {
            throw Error('fixture_original_not_found');
          },
        } as unknown as AgentClient,
        async close() {
          trace.push(`${id}:service:closing`);
          serviceClosing.resolve();
          if (holdServiceClose) await releaseServiceClose.promise;
          await beforeServiceClose?.();
          if (rejectServiceClose) throw Error('fixture_service_close_failed');
          service.closed = true;
          trace.push(`${id}:service:close`);
        },
      };
      services.push(service);
      if (id === barrierService && barrier === 'launch') {
        entered.resolve();
        await release.promise;
      }
      return service;
    },
    openPrivateData() {
      const service = services.at(-1)!;
      const db = new Database(':memory:');
      for (const schema of scheduledTaskSchemas) db.exec(schema);
      const data = createScheduledTaskData(() => db as unknown as DatabaseSync);
      const at = Date.UTC(2026, 9, 15, 9);
      data.saveScheduledTask(
        {
          id: 'scheduled',
          name: 'Main lifecycle',
          prompt: 'Finite scheduling fixture',
          storeId: 'store',
          workspaceId: 'workspace',
          modelId: 'fixed',
          enabled: true,
          schedule: { frequency: 'daily', time: '09:00', timeZone: 'UTC' },
        },
        at - 60000,
      );
      const creations = new Map<string, NativeCreation>();
      const resource = {
        service: service.id,
        closed: false,
        close() {
          if (resource.closed) return;
          resource.closed = true;
          trace.push(`${service.id}:database:close`);
          db.close();
        },
      };
      resources.push(resource);
      const timers = new Map<unknown, () => void>();
      const clock: ScheduledTaskClock = {
        now: () => at,
        setTimeout(callback) {
          const handle = {};
          timers.set(handle, callback);
          return handle;
        },
        clearTimeout(handle) {
          timers.delete(handle);
        },
      };
      clocks.set(service.client, { clock, timers });
      return {
        ...data,
        close: resource.close,
        begin(input: NativeCreation['input']) {
          const old = creations.get(input.commandId);
          if (old) return { created: false, value: old };
          const value: NativeCreation = { input: structuredClone(input), phase: 'pending' };
          creations.set(input.commandId, value);
          return { created: true, value };
        },
        finish(id: string, phase: NativeCreation['phase']) {
          const value = creations.get(id)!;
          value.phase = phase;
          trace.push(`${service.id}:creation:${phase}`);
          return value;
        },
      };
    },
    clockFor: (client: AgentClient) => clocks.get(client)!.clock,
    registerRunner: (runner: ScheduledTaskRunner) => runners.push(runner),
    runnerStopping: () => runnerStopping.resolve(),
    createNativeCallerGenerationOwner,
    NativeCaller: class {
      private readonly client: AgentClient;
      constructor(client: AgentClient) {
        this.client = client;
      }
      setScheduledTasks() {}
      state() {
        return callerState();
      }
      browserScope(kind: Parameters<NativeCaller['browserScope']>[0]) {
        return browserScope(kind);
      }
      hasActiveWork() {
        trace.push('work:inspect');
        return workInspection ?? false;
      }
      detach() {}
      async close() {
        trace.push(`${services.find((s) => s.client === this.client)!.id}:caller:close`);
      }
    },
  };
  const global = globalThis as unknown as Record<string, unknown>;
  global[key] = fixture;
  const prefix = `const f = globalThis[${JSON.stringify(key)}];\n`;
  const exports = (names: string[], source = 'f') =>
    prefix + names.map((name) => `export const ${name} = ${source}.${name};`).join('\n');
  const mocks: Record<string, string> = {
    electron: exports(
      [
        'app',
        'BrowserWindow',
        'WebContentsView',
        'clipboard',
        'dialog',
        'ipcMain',
        'session',
        'Menu',
        'nativeTheme',
        'nativeImage',
        'systemPreferences',
        'ClipboardItem',
        'BaseWindow',
        'shell',
        'Tray',
      ],
      'f.electron',
    ),
    '@kite-ai/agent/profile': exports(['selectProfile']),
    '@kite-ai/service/paired':
      exports(['launchPairedService', 'skipMcpCertificateVerification']) +
      '\nexport class PairedServiceError extends Error {}\nexport const formatServiceStartupReport = () => null;',
    './native-assets':
      exports(['parseNativeAssets', 'verifyNativeAsset']) +
      '\nexport const resolveNativeCandidate = f.unused;',
    './development': exports([
      'parseDesktopDevelopment',
      'desktopContentSecurityPolicy',
      'guardDevelopmentLogPipes',
      'serveDevelopmentReload',
    ]),
    './native-caller': exports(['NativeCaller', 'createNativeCallerGenerationOwner']),
    './native-browser': exports(['registerNativeBrowserIpc']),
    './output-preview': `${prefix}export const registerOutputPreviewScheme = f.register;`,
    './trajectory-file-ipc': `${prefix}export const registerNativeTrajectoryFileIpc = f.register;`,
    './trajectory-offline-window': `${prefix}export const createTrajectoryOfflineWindow = f.unused;`,
    './image-display-host': `${prefix}export const createNativeImageDisplayHost = f.register;`,
    './native-image-gallery-host': `${prefix}export const createNativeImageGalleryHost = () => ({prewarm() {}, syncTheme() {}, dismiss() {}, active: () => false});`,
    './native-session-search-host':
      'export const createNativeSessionSearchHost = () => ({ syncTheme() {}, dismiss() {}, active: () => false });',
    './native-settings-host':
      'export const createNativeSettingsHost = () => ({ syncTheme() {}, dismiss() {}, active: () => false });',
    './native-preview-menu-host': `${prefix}export const createNativePreviewMenuHost = f.register;`,
    './native-root-window':
      prefix +
      'export const createNativeRootWindow = (...args) => new f.electron.BrowserWindow(...args); export const onNativeRootReady = (window, receive) => { window.once("ready-to-show", receive); return () => window.off("ready-to-show", receive); }; export const nativeRootWindowMenu = () => [];',
    './private-data': exports(['openPrivateData']),
    './profile-access':
      exports(['acquireDesktopProfileAccess']) +
      '\nexport function prepareDesktopProfile() { throw Error("unexpected_formal_profile_in_development"); }',
    './windows-access': exports(['loadWindowsAccess']),
    './windows-desktop-shell':
      exports(['openFromWindowsDesktop']) + '\nexport const windowsDesktopUrlLimit = 2081;',
    './protected-path': exports(['canonicalProtectedPath']),
    './native-ipc':
      exports(['registerNativeIpc', 'assertNativeSender']) +
      '\nexport const registerNativeStartupIpc = f.register, registerNativeThemeIpc = f.register, registerNativeModelPreferenceIpc = f.register, registerNativePlanModeIpc = f.register, registerNativeWindowIpc = f.register;',
    './native-window-menu':
      prefix +
      'export const nativeWindowMenuShortcut = f.register, nativeWindowMenuTemplate = f.register, registerNativeWindowMenuIpc = f.register;',
    './native-full-permission-dialog': `${prefix}export const registerNativeFullPermissionDialogIpc = f.register;`,
    './native-global-dialog-host': exports(['createNativeGlobalDialogHost']),
    './artifact-access': `${prefix}export const acquireNodeArtifactAccess = f.unused;`,
    './node-process': `${prefix}export const spawnNodePairedChild = f.unused;`,
    './sqlite-engine': `${prefix}export const assertNativeSqliteEngine = f.unused;`,
    './windows-native-candidate':
      prefix +
      'export const acquireWindowsNativeCandidate = f.unused, parseWindowsNativeHandoff = f.unused, retainWindowsNativePairedArtifact = f.unused;',
    './scheduled-task-runner':
      prefix +
      `import { ScheduledTaskRunner as Runner } from ${JSON.stringify(runnerPath)};
      export class ScheduledTaskRunner extends Runner {
        constructor(client, data) { super(client, data, { clock: f.clockFor(client), timeZone: () => 'UTC' }); f.registerRunner(this); }
        async stop() {
          const stopping = super.stop();
          f.runnerStopping();
          try { await stopping; } catch (error) { f.errors.push(String(error)); throw error; }
        }
      }`,
  };
  try {
    const result = await Bun.build({
      entrypoints: [mainPath],
      target: 'bun',
      format: 'esm',
      outdir: root,
      define: {
        __KITE_DESKTOP_NATIVE_ASSETS__: JSON.stringify({
          kind: 'development',
          serviceEntrypoint: join(root, 'service.js'),
          serviceSha256: 'a'.repeat(64),
          bunExecutable: process.execPath,
          bunSha256: 'b'.repeat(64),
          buildId: 'fixture',
          apiMajor: 1,
          requiredCapabilities: [],
        }),
        __KITE_DESKTOP_PROFILE_ACCESS__: JSON.stringify({
          relativePath: 'profile-access.js',
          sha256: 'c'.repeat(64),
        }),
        __KITE_DESKTOP_WINDOWS_ACCESS__: permissionIssue
          ? JSON.stringify({ relativePath: 'windows-access.node', sha256: 'f'.repeat(64) })
          : 'null',
        __KITE_DESKTOP_DEVELOPMENT__: JSON.stringify({
          rendererUrl: 'http://127.0.0.1:43219/',
          cspNonce: 'd'.repeat(32),
          control: { port: address.port, token: 'e'.repeat(64) },
        }),
      },
      plugins: [
        {
          name: 'finite-native-main-host',
          setup(build) {
            build.onLoad({ filter: /main\.ts$/ }, (args) => {
              if (resolve(args.path) !== mainPath) return undefined;
              const source = readFileSync(mainPath, 'utf8');
              const boundary = '  const stop = serveDevelopmentReload({';
              if (!source.includes(boundary)) throw Error('fixture_parent_observation_missing');
              return {
                contents: source.replace(
                  boundary,
                  `  globalThis[${JSON.stringify(key)}].observeConnection(parent);\n${boundary}`,
                ),
                loader: 'ts',
                resolveDir: dirname(mainPath),
              };
            });
            build.onResolve({ filter: /.*/ }, (args) => {
              if (
                (resolve(args.importer) === mainPath || args.path === 'electron') &&
                Object.hasOwn(mocks, args.path)
              )
                return { path: args.path, namespace: 'native-main-fixture' };
              return undefined;
            });
            build.onLoad({ filter: /.*/, namespace: 'native-main-fixture' }, (args) => ({
              contents: mocks[args.path]!,
              loader: 'js',
            }));
          },
        },
      ],
    });
    if (!result.success) throw new AggregateError(result.logs, 'main_fixture_build_failed');
    await import(pathToFileURL(result.outputs[0]!.path).href);
    if (!holdAppReady && !permissionIssue) await registered.promise;
    await connected.promise;
  } catch (error) {
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((resolve) => control.close(() => resolve()));
    delete global[key];
    rmSync(root, { recursive: true, force: true });
    throw error;
  }
  return {
    get open() {
      return open;
    },
    requestGate: (method: NativeRequest['method']) => requestGate?.({ method } as NativeRequest),
    registered: registered.promise,
    flushRequests,
    async installDraftPreload(
      listener: () => Promise<void>,
      onStateChange?: (active: boolean) => void,
    ) {
      const built = await Bun.build({
        entrypoints: [fileURLToPath(new URL('../../electron/preload.ts', import.meta.url))],
        target: 'node',
        format: 'cjs',
        external: ['electron'],
      });
      if (!built.success) throw new AggregateError(built.logs, 'fixture_preload_build_failed');
      const root = { inert: false };
      let bridge!: NativeBridge;
      Object.assign(rendererIpc, {
        send(channel: string, value: unknown) {
          const sender = windows[0]!.webContents;
          ipc.emit(channel, { sender, senderFrame: sender.mainFrame }, value);
        },
      });
      runInNewContext(await built.outputs[0]!.text(), {
        exports: {},
        module: { exports: {} },
        process: { platform: process.platform },
        document: { getElementById: () => root },
        require: () => ({
          ipcRenderer: rendererIpc,
          webUtils: {},
          contextBridge: {
            exposeInMainWorld(name: string, value: NativeBridge) {
              if (name === 'kiteNative') bridge = value;
            },
          },
        }),
      });
      return { root, stop: bridge.registerDraftFlush!(listener, onStateChange) };
    },
    flushReady() {
      const sender = windows[0]!.webContents;
      ipc.emit(nativeDraftFlushReadyChannel, { sender, senderFrame: sender.mainFrame }, true);
    },
    flushReply(nonce: unknown, saved: boolean) {
      const sender = windows[0]!.webContents;
      ipc.emit(
        nativeDraftFlushReplyChannel,
        { sender, senderFrame: sender.mainFrame },
        { nonce, saved },
      );
    },
    permissionEntered: permissionEntered.promise,
    answerPermission: (response: number) =>
      permissionResult.resolve({ response, checkboxChecked: false }),
    reload,
    beforeServiceClose(read: () => Promise<void>) {
      beforeServiceClose = read;
    },
    async browserTransport() {
      const source = fileURLToPath(
        new URL('../../../service/src/desktop-browser.ts', import.meta.url),
      );
      // Only the native CLI process is finite here; Desktop transport and Main
      // page-host RPC/lease ownership are their original production modules.
      const build = await Bun.build({
        entrypoints: [source],
        target: 'bun',
        outdir: join(root, 'transport'),
        plugins: [
          {
            name: 'finite-native-cli',
            setup(builder) {
              builder.onResolve({ filter: /^@kite-ai\/agent\/browser$/ }, () => ({
                path: 'native-cli',
                namespace: 'finite-native-cli',
              }));
              const browserSource = (name: string) =>
                JSON.stringify(
                  fileURLToPath(
                    new URL(
                      `../../../../packages/agent/src/tools/browser/${name}.ts`,
                      import.meta.url,
                    ),
                  ),
                );
              builder.onLoad({ filter: /.*/, namespace: 'finite-native-cli' }, () => ({
                loader: 'js',
                contents: `
            export { browserWaitMaximumMs } from ${browserSource('page-api')};
            export { matchesBrowserLocator } from ${browserSource('locator')};
            export { verificationPrompt } from ${browserSource('script-verification')};
            export function nativeBrowserUnavailableReason() { return undefined; }
            export class BrowserTransportError extends Error {}
            export function createNativeBrowserTransport() {
              let end;
              const completion = new Promise(resolve => { end = resolve });
              return { ready: Promise.resolve(), completion,
                async request(input) { return input.action === 'stream_status'
                  ? { success: true, data: { enabled: false } } : { success: true, data: {} }; },
                async close() { end({ confirmed: true }); return { confirmed: true }; }, async dispose() {} };
            }`,
              }));
            },
          },
        ],
      });
      if (!build.success) throw new AggregateError(build.logs, 'fixture_transport_build_failed');
      const { createDesktopBrowserTransport } = await import(
        pathToFileURL(build.outputs[0]!.path).href
      );
      const endpoint = browserStartups[0]!.desktopBrowser!;
      return createDesktopBrowserTransport(
        { executable: '/fixture/not-spawned', browserPath: '/fixture/not-spawned' },
        endpoint,
        { sessionId: 'a', executionId: 'browser-job', signal: new AbortController().signal },
        { browserId: 'browser', storeId: async () => 'store' },
      ) as NativeBrowserTransport;
    },
    entered: entered.promise,
    runnerStopping: runnerStopping.promise,
    release: () => release.resolve(),
    services,
    runners,
    posts,
    resources,
    clocks,
    trace,
    errors,
    dialogs,
    externalUrls,
    desktopTargets,
    openPath: (path: string) => previewFileHost!.openPath(path),
    failPresentation: (failure: string) => presentationFailures.add(failure),
    rejectExternalOpen: (reject: boolean) => {
      rejectExternalOpen = reject;
    },
    openWindow: (url: string) =>
      windowOpenHandler({ url } as Parameters<typeof windowOpenHandler>[0]),
    rendererLocation: (url: string) => {
      windows.at(-1)!.webContents.mainFrame.url = url;
    },
    browserRegistrations,
    setCallerState(read: () => NativeState) {
      callerState = read;
    },
    setBrowserScope(read: NativeCaller['browserScope']) {
      browserScope = read;
    },
    browserStartups,
    destroyWindow: () => {
      windows.at(-1)?.destroy();
    },
    windowCount: () => BrowserWindow.getAllWindows().length,
    windowVisible: () => windowVisible,
    windowMinimized: () => windowMinimized,
    closeWindow: () => windows.at(-1)!.emit('close', { preventDefault() {} }),
    minimizeWindow: () => {
      windowMinimized = true;
    },
    trays,
    appUserModelIds,
    instanceLocks: () => instanceLocks,
    secondInstance: () => app.emit('second-instance', {}, [], root, {}),
    trayQuit: () => trays.at(-1)!.menu.find((item) => item.label === '退出')!.click!(),
    dockHides: () => dockHides,
    appHides: () => appHides,
    activate: () => app.emit('activate'),
    readyToShow: () => windows.at(-1)?.emit('ready-to-show'),
    lifecyclePhases,
    windowMessages,
    holdWorkInspection() {
      const value = deferred<boolean>();
      workInspection = value.promise;
      return value;
    },
    confirmWorkspaceRemoval: (label: string) => confirmWorkspaceRemoval(label),
    confirmPendingWorkspace: () => workspaceDecision?.resolve(true),
    exitCodes,
    quit: () => app.quit(),
    rendererEntered: rendererEntered.promise,
    rendererHeld: rendererHeld.promise,
    releaseAppReady: () => appReady.resolve(),
    rejectRendererLoad: () => rendererLoad.reject(Error('fixture_renderer_load_failed')),
    connection: await mainConnection.promise,
    parent: await connected.promise,
    serviceClosing: serviceClosing.promise,
    releaseServiceClose: () => releaseServiceClose.resolve(),
    exited: exited.promise,
    async close(expectedExit = 0) {
      appReady.resolve();
      rendererLoad.resolve();
      release.resolve();
      releaseServiceClose.resolve();
      const parent = await connected.promise;
      parent.end();
      let timeout: ReturnType<typeof setTimeout> | undefined;
      const code = await Promise.race([
        exited.promise,
        new Promise<number>((resolve) => {
          timeout = setTimeout(() => {
            // Red-path fixture cleanup cannot be counted as production settlement.
            app.exit(expectedExit);
            resolve(expectedExit);
          }, 100);
        }),
      ]).finally(() => clearTimeout(timeout));
      // Also drain a leaked runner on a red assertion so the fixture owns its cleanup.
      for (const runner of runners) await runner.stop();
      for (const resource of resources) resource.close();
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => control.close(() => resolve()));
      delete global[key];
      rmSync(root, { recursive: true, force: true });
      expect({ code, errors, trace }).toEqual({ code: expectedExit, errors: [], trace });
    },
  };
}

export const replacement = { id: 'a'.repeat(32), sha256: 'b'.repeat(64) };
