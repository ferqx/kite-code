import { Database } from 'bun:sqlite';
import { expect, spyOn, test } from 'bun:test';
import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { runInNewContext } from 'node:vm';
import type { NativeBrowserTransport } from '@kite-ai/agent/browser';
import type { AgentClient, SessionView } from '@kite-ai/client';
import type { WebContents } from 'electron';
import { createBrowserGrantRequestId } from '../../../service/src/desktop-browser-authorization';
import type { BrowserGrantScope, NativeBrowserPageHost } from '../../electron/browser-page-host';
import type { DevelopmentServiceReload } from '../../electron/development';
import type { PreviewFileHost } from '../../electron/file-preview-actions';
import { createNativeCallerGenerationOwner, NativeCaller } from '../../electron/native-caller';
import { assertNativeSender } from '../../electron/native-ipc';
import type { ScheduledTaskClock, ScheduledTaskRunner } from '../../electron/scheduled-task-runner';
import { createScheduledTaskData } from '../../electron/scheduled-tasks';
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
import { memoryPrivateData } from '../private-data.fixture';

type BrowserRegistration = {
  automation?: NativeBrowserPageHost;
  selectedScope?: () => BrowserGrantScope | undefined;
  grantScope?: () => BrowserGrantScope | undefined;
};

function deferred<T = void>() {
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
  close(): Promise<void>;
};

/** Run the original Main module with finite host ports, not a copied lifecycle implementation.
 * SQLite scheduling and ScheduledTaskRunner are real. Electron, paired process admission and
 * the renderer are controlled ports; this does not establish Electron or OS cleanup qualification.
 */
async function mainFixture(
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
  let open!: () => Promise<unknown>, reload!: (request: DevelopmentServiceReload) => Promise<void>;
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
      const id = services.length + 1;
      trace.push(`${id}:service:launch`);
      const service: Service = {
        id,
        closed: false,
        bootstrap: { storeId: 'store' },
        exited: Promise.resolve(0),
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
          async startRun() {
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
      db.exec('PRAGMA user_version=9');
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
        'shell',
        'Tray',
      ],
      'f.electron',
    ),
    '@kite-ai/agent/profile': exports(['selectProfile']),
    '@kite-ai/service/paired':
      exports(['launchPairedService']) +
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
    './profile-access': exports(['acquireDesktopProfileAccess']),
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
              builder.onLoad({ filter: /.*/, namespace: 'finite-native-cli' }, () => ({
                loader: 'js',
                contents: `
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

const replacement = { id: 'a'.repeat(32), sha256: 'b'.repeat(64) };

test('Main opens only web links from its current renderer and keeps app navigation closed', async () => {
  const fixture = await mainFixture('none');
  const drain = () => new Promise<void>((resolve) => setImmediate(resolve));
  try {
    for (const url of [
      'https://github.com/excalidraw/excalidraw',
      'http://localhost:3000/path?q=1#top',
    ]) {
      expect(fixture.openWindow(url)).toEqual({ action: 'deny' });
      await drain();
      expect(fixture.externalUrls.at(-1)).toBe(url);
    }
    for (const url of [
      'file:///C:/private.txt',
      'javascript:alert(1)',
      'mailto:user@example.com',
      'kite://private',
      'https://user:secret@example.com/',
      'https://',
      `https://example.com/${'x'.repeat(8192)}`,
    ])
      expect(fixture.openWindow(url)).toEqual({ action: 'deny' });
    await drain();
    expect(fixture.externalUrls).toHaveLength(2);
    fixture.rendererLocation('https://foreign.example/');
    fixture.openWindow('https://example.com/foreign');
    await drain();
    expect(fixture.externalUrls).toHaveLength(2);
    fixture.rendererLocation('http://127.0.0.1:43219/#message');
    fixture.openWindow('https://example.com/late');
    fixture.rendererLocation('https://foreign.example/');
    await drain();
    expect(fixture.externalUrls).toHaveLength(2);
    fixture.rendererLocation('http://127.0.0.1:43219/');
    fixture.rejectExternalOpen(true);
    fixture.openWindow('https://example.com/retry');
    await drain();
    expect(fixture.errors.splice(0)).toEqual([
      ['无法打开链接', '无法打开浏览器，请检查系统默认浏览器设置后重试。'],
    ]);
    fixture.rejectExternalOpen(false);
    fixture.openWindow('https://example.com/retry');
    await drain();
    expect(fixture.externalUrls.slice(-2)).toEqual([
      'https://example.com/retry',
      'https://example.com/retry',
    ]);
    if (process.platform === 'win32') {
      expect(fixture.desktopTargets).toEqual(fixture.externalUrls);
      const path = 'D:\\project\\document.docx';
      fixture.rejectExternalOpen(true);
      expect(await fixture.openPath(path)).toBe('windows_desktop_open_failed');
      fixture.rejectExternalOpen(false);
      expect(await fixture.openPath(path)).toBe('');
      expect(fixture.desktopTargets.slice(-2)).toEqual([path, path]);
    }
    fixture.openWindow('https://example.com/closed');
    fixture.destroyWindow();
    await drain();
    expect(fixture.externalUrls).toHaveLength(4);
  } finally {
    await fixture.close();
  }
});

for (const response of [0, 1]) {
  test.skipIf(process.platform !== 'win32')(
    `Main permission response ${response} gates renderer, Service and database before first launch`,
    async () => {
      let repairs = 0;
      const f = await mainFixture('none', false, false, false, 1, false, 0, {
        path: 'C:\\owned\\data',
        backupPath: 'C:\\owned\\data\\permissions-backup.txt',
        repairable: true,
        repair() {
          repairs++;
        },
      });
      try {
        await f.permissionEntered;
        expect(f.windowCount()).toBe(0);
        expect(f.services).toHaveLength(0);
        expect(f.resources).toHaveLength(0);
        expect(repairs).toBe(0);
        f.answerPermission(response);
        if (response === 0) {
          expect(await f.exited).toBe(1);
          expect(f.services).toHaveLength(0);
          expect(f.resources).toHaveLength(0);
          expect(repairs).toBe(0);
        } else {
          await f.registered;
          await f.open();
          expect(f.trace.slice(0, 4)).toEqual([
            'permissions:inspect',
            'permissions:dialog',
            'permissions:repair',
            'permissions:inspect',
          ]);
          expect(repairs).toBe(1);
          expect(f.services).toHaveLength(1);
          expect(f.resources).toHaveLength(1);
        }
      } finally {
        await f.close(response === 0 ? 1 : 0);
      }
    },
    15000,
  );
}
test('Main grant identity survives a real same-selection Caller refresh while renderer writes remain fenced', async () => {
  const data = memoryPrivateData();
  const observed = deferred<Parameters<AgentClient['observe']>[0]>();
  let readGate: ReturnType<typeof deferred<void>> | undefined;
  let readEntered = deferred();
  let publication = () => {};
  let snapshotCursor = '0';
  const client = {
    serverInfo: { storeId: 'store', subjectId: 'local-user', capabilities: [] },
    connect: async () => ({}),
    async observe(options: Parameters<AgentClient['observe']>[0]) {
      observed.resolve(options);
      if (options.signal?.aborted) return;
      await new Promise<void>((resolve) =>
        options.signal?.addEventListener('abort', () => resolve()),
      );
    },
    async getView(id: string) {
      if (readGate) {
        readEntered.resolve();
        await readGate.promise;
      }
      return {
        storeId: 'store',
        snapshotCursor,
        session: {
          id,
          workspaceId: 'workspace',
          rootSessionId: id,
          parentSessionId: null,
          title: id,
          nextSeq: '0',
          contextSelectionId: `context-${id}`,
          controlRevision: '0',
          deletedAt: null,
        },
        runs: [],
        executions: [],
        messages: [],
      } as unknown as SessionView;
    },
    listWorkspaces: async () => [],
    listAllWorkspaces: async () => [],
    listAllSessions: async () => [],
    listSessions: async () => [],
    disposeNetwork() {},
  } as unknown as AgentClient;
  const caller = new NativeCaller(client, () => publication(), data);
  const f = await mainFixture('none');
  let removePage = () => {},
    unconfigure = () => {};
  try {
    const attached = (await caller.invoke({ method: 'attach' })) as NativeState;
    const generation = attached.generation;
    await caller.invoke({ method: 'select', generation, sessionId: 'a', activationId: 1 });
    const observer = await observed.promise;
    await f.open();
    let fullStateReads = 0;
    f.setCallerState(() => {
      fullStateReads++;
      return caller.state();
    });
    f.setBrowserScope((kind) => caller.browserScope(kind));
    const registration = f.browserRegistrations[0]!;
    const grantScope = registration.grantScope ?? registration.selectedScope!;
    const identity = grantScope();
    expect(identity).toMatchObject({ storeId: 'store', sessionId: 'a', generation });
    const host = registration.automation!;
    removePage = host.add({
      id: 'page',
      scope: { storeId: 'store', sessionId: 'a' },
      alive: () => true,
      attach() {},
      detach: () => true,
      send: async () => ({}),
      typingCursor: async () => null,
      onEvent: () => () => {},
      decorate() {},
      changed() {},
      capture: async () => ({}),
      captureMeta: () => ({}),
    });
    host.present('page', true);
    unconfigure = host.configureGrantContext({
      selectedScope: grantScope,
      describe: () => ({ title: 'Existing page', url: 'https://example.test/' }),
      create() {
        throw Error('unexpected_new_page');
      },
      close() {},
    });
    const prepare = () =>
      host.request({
        op: 'prepareGrant',
        requestId: createBrowserGrantRequestId(),
        storeId: 'store',
        sessionId: 'a',
        executionId: 'tool',
        browserId: 'open',
        url: 'https://example.test/',
      }) as Promise<{ requestId: string; state: string }>;
    const commit = (requestId: string) =>
      host.request({
        op: 'commitGrant',
        requestId,
        interactionId: 'question',
        decisionRevision: '1',
      }) as Promise<{ state: string }>;
    const change = (cursor: string) => {
      snapshotCursor = cursor;
      return observer.onChange({
        type: 'execution.updated',
        sessionId: 'a',
        objectId: 'tool',
        cursor,
        revision: cursor,
        payload: {},
      });
    };
    const proposal = await prepare();
    expect(proposal.state).toBe('question');
    readGate = deferred();
    await change('1');
    await readEntered.promise;
    const loading = caller.state();
    expect(loading.selection).toMatchObject({
      permissionUnavailable: true,
      viewLoading: true,
      viewSelection: identity!.viewSelection,
    });
    expect(loading.backgroundUnavailable).toBe(false);
    expect(registration.selectedScope!()).toBeUndefined();
    expect(grantScope()).toEqual(identity);
    expect((await commit(proposal.requestId)).state).toBe('committed');
    const refreshed = deferred();
    publication = () => {
      const { selection, executionObservation } = caller.state();
      if (
        selection?.storeId === identity!.storeId &&
        selection.session.id === identity!.sessionId &&
        selection.viewSelection === identity!.viewSelection &&
        !selection.viewLoading &&
        !selection.permissionUnavailable &&
        executionObservation?.phase === 'fresh' &&
        executionObservation.observedCursor === '1'
      )
        refreshed.resolve();
    };
    readGate.resolve();
    await refreshed.promise;
    readGate = undefined;
    expect(grantScope()).toEqual(identity);
    expect(registration.selectedScope!()).toEqual(identity);
    expect(
      (
        (await host.request({ op: 'inspectGrant', requestId: proposal.requestId })) as {
          state: string;
        }
      ).state,
    ).toBe('committed');
    await host.request({ op: 'cancelGrant', requestId: proposal.requestId });

    const stale = await prepare();
    await caller.invoke({ method: 'select', generation, sessionId: 'b', activationId: 2 });
    await caller.invoke({ method: 'select', generation, sessionId: 'a', activationId: 3 });
    expect(grantScope()?.viewSelection).not.toBe(identity!.viewSelection);
    expect((await commit(stale.requestId)).state).toBe('expired');

    // A completed failed read is permission loss, not the permitted loading projection.
    readGate = deferred();
    readEntered = deferred();
    const failed = deferred();
    publication = () => {
      const view = caller.state().selection;
      if (view?.permissionUnavailable && !view.viewLoading) failed.resolve();
    };
    await change('2');
    await readEntered.promise;
    readGate.reject(Error('fixture_permission_read_failed'));
    await failed.promise;
    readGate = undefined;
    expect(grantScope()).toBeUndefined();
    expect(registration.selectedScope!()).toBeUndefined();
    // NativeCaller owns selection/permission predicates. Main must use that
    // narrow projection without assembling unrelated durable UI submissions.
    expect(fullStateReads).toBe(0);
  } finally {
    readGate?.resolve();
    unconfigure();
    removePage();
    await caller.close();
    data.close();
    await f.close();
  }
});

test('Main registers its page host before renderer attachment starts the private Service channel', async () => {
  const f = await mainFixture('none', false, false, true);
  try {
    await f.rendererEntered;
    expect(f.services).toHaveLength(0);
    expect(f.browserRegistrations).toHaveLength(1);
    const host = f.browserRegistrations[0]!.automation;
    if (process.platform === 'win32') expect(host).toBeUndefined();
    else expect(host).toBeDefined();
    await f.open();
    expect(f.services).toHaveLength(1);
    expect(f.browserStartups[0]?.startupTimeoutMs).toBe(30000);
    expect(typeof f.browserStartups[0]?.onStartupTiming).toBe('function');
    expect(f.browserRegistrations[0]!.automation).toBe(host);
    if (process.platform === 'win32') expect(f.browserStartups[0]?.desktopBrowser).toBeUndefined();
    else {
      expect(f.browserStartups[0]?.desktopBrowser?.endpoint).toMatch(
        /^http:\/\/127\.0\.0\.1:\d+\/kite-page$/,
      );
      expect(f.browserStartups[0]?.desktopBrowser?.token.length).toBeGreaterThan(0);
    }
  } finally {
    await f.close();
  }
});

for (const barrier of ['launch', 'profile'] as const) {
  test(`Main reload fences an opening caller held at ${barrier} before creating its scheduler`, async () => {
    const f = await mainFixture(barrier);
    try {
      const opening = f.open().then(
        () => null,
        (error: unknown) => error,
      );
      await f.entered;
      const reload = f.reload(replacement);
      f.release();
      expect(await opening).toMatchObject({ message: 'native_draining' });
      await reload;
      expect(f.services).toHaveLength(2);
      expect(f.services[0]!.closed).toBe(true);
      expect(f.runners).toHaveLength(1);
      expect(f.resources.map((resource) => resource.service)).toEqual([2]);
      expect(f.posts.filter((post) => post.service === 1)).toEqual([]);
      await f.runners[0]!.tick();
      expect(f.posts.some((post) => post.service === 2 && post.kind === 'start')).toBe(true);
      expect(f.posts.some((post) => post.afterClose)).toBe(false);
      expect(f.errors).toEqual([]);
    } finally {
      await f.close();
    }
  }, 15000);
}

test('Main reload drains the original scheduler creation before closing its database and Service', async () => {
  const f = await mainFixture('creation');
  try {
    await f.open();
    await f.entered;
    const original = f.runners[0]!;
    let reloaded = false;
    const reload = f.reload(replacement).then(() => {
      reloaded = true;
    });
    await f.runnerStopping;
    expect(reloaded).toBe(false);
    expect(f.services[0]!.closed).toBe(false);
    expect(f.resources[0]!.closed).toBe(false);
    f.release();
    await reload;
    await f.runners[1]!.tick();
    expect(f.posts.filter((post) => post.service === 1).map((post) => post.kind)).toEqual([
      'create',
    ]);
    expect(f.resources[0]!.closed).toBe(true);
    expect(f.services[0]!.closed).toBe(true);
    expect(f.trace.indexOf('1:creation:created')).toBeLessThan(f.trace.indexOf('1:database:close'));
    expect(f.trace.indexOf('1:database:close')).toBeLessThan(f.trace.indexOf('1:service:close'));
    expect(f.clocks.get(f.services[0]!.client)!.timers.size).toBe(0);
    const before = f.posts.length;
    await original.tick();
    expect(f.posts).toHaveLength(before);
    expect(f.posts.some((post) => post.afterClose)).toBe(false);
    expect(f.errors).toEqual([]);
  } finally {
    await f.close();
  }
}, 15000);

test('Main failed replacement renderer load releases only its settled reload latch for a later exact reload', async () => {
  const f = await mainFixture('none', false, false, true, 1, false, 2);
  let pending: Promise<unknown> | undefined;
  try {
    await f.open();
    pending = f.reload(replacement).catch((error: unknown) => error);
    await f.rendererHeld;
    expect(f.services).toHaveLength(2);
    expect(f.services[0]!.closed).toBe(true);
    expect(f.services[1]!.closed).toBe(false);
    f.rejectRendererLoad();
    expect(await pending).toMatchObject({ message: 'fixture_renderer_load_failed' });
    await f.reload(replacement);
    expect(f.services).toHaveLength(3);
    expect(f.services[1]!.closed).toBe(true);
    expect(f.services[2]!.closed).toBe(false);
    expect(f.trace.indexOf('2:service:close')).toBeLessThan(f.trace.indexOf('3:service:launch'));
    expect(f.exitCodes).toEqual([]);
    expect(f.errors).toEqual([]);
  } finally {
    await pending;
    await f.close();
  }
}, 15000);

test('Main settled reload failure retains the original cleanup unknown and cannot launch a replacement', async () => {
  const f = await mainFixture('none', false, true);
  try {
    await f.open();
    await expect(f.reload(replacement)).rejects.toThrow('fixture_service_close_failed');
    await expect(f.reload(replacement)).rejects.toThrow('fixture_service_close_failed');
    await expect(f.open()).rejects.toThrow('native_draining');
    expect(f.services).toHaveLength(1);
    expect(f.services[0]!.closed).toBe(false);
    expect(f.trace.filter((value) => value === '1:service:closing')).toHaveLength(1);
    expect(f.trace).not.toContain('1:service:close');
    process.emit('SIGTERM');
    expect(await f.exited).toBe(1);
    await expect(f.reload(replacement)).rejects.toThrow('native_draining');
    expect(f.services).toHaveLength(1);
  } finally {
    await f.close(1);
  }
}, 15000);

test('Main SIGTERM during failed replacement presentation still waits for the exact live Service and cannot revive reload', async () => {
  const f = await mainFixture('none', false, false, true, 1, false, 2),
    closing = deferred(),
    release = deferred();
  let pending: Promise<unknown> | undefined;
  try {
    await f.open();
    pending = f.reload(replacement).catch((error: unknown) => error);
    await f.rendererHeld;
    f.beforeServiceClose(async () => {
      closing.resolve();
      await release.promise;
    });
    process.emit('SIGTERM');
    await Promise.resolve();
    expect(f.exitCodes).toEqual([]);
    expect(f.services[1]!.closed).toBe(false);
    f.rejectRendererLoad();
    expect(await pending).toMatchObject({ message: 'fixture_renderer_load_failed' });
    await closing.promise;
    expect(f.exitCodes).toEqual([]);
    expect(f.services[1]!.closed).toBe(false);
    await expect(f.reload(replacement)).rejects.toThrow('native_draining');
    expect(f.services).toHaveLength(2);
    release.resolve();
    expect(await f.exited).toBe(0);
    expect(f.services[1]!.closed).toBe(true);
    expect(f.trace.filter((value) => value === '2:service:closing')).toHaveLength(1);
  } finally {
    release.resolve();
    f.rejectRendererLoad();
    await pending;
    await f.close();
  }
}, 15000);

for (const reason of ['end', 'error', 'close', 'SIGINT', 'SIGTERM'] as const) {
  test(`Main ${reason} waits for one original Service close before process exit`, async () => {
    const f = await mainFixture('none', true);
    const exitCode = reason === 'error' ? 1 : 0;
    try {
      await f.open();
      if (reason === 'end') f.parent.end();
      else if (reason === 'error') f.connection.destroy(Error('fixture_control_reset'));
      else if (reason === 'close') f.connection.emit('close', false);
      else process.emit(reason);
      let timer: ReturnType<typeof setTimeout> | undefined;
      const first = await Promise.race([
        f.serviceClosing.then(() => 'closing'),
        f.exited.then(() => 'exited'),
        new Promise<string>((resolve) => {
          timer = setTimeout(() => resolve('timeout'), 1000);
        }),
      ]).finally(() => clearTimeout(timer));
      expect(first).toBe('closing');
      expect(f.services[0]!.closed).toBe(false);
      expect(f.trace.filter((item) => item === '1:service:closing')).toHaveLength(1);
      // A second signal and a late stream close share the exact original drain.
      process.emit('SIGINT');
      f.connection.destroy();
      await Promise.resolve();
      expect(f.trace.filter((item) => item === '1:service:closing')).toHaveLength(1);
      f.releaseServiceClose();
      expect(await f.exited).toBe(exitCode);
      expect(f.services[0]!.closed).toBe(true);
      expect(f.resources.every((resource) => resource.closed)).toBe(true);
      expect(f.posts.some((post) => post.afterClose)).toBe(false);
    } finally {
      await f.close(exitCode);
    }
  }, 15000);
}

for (const reason of ['SIGINT', 'end'] as const) {
  test(`Main explicit quit and ${reason} share one immediate background drain`, async () => {
    const f = await mainFixture('none', true);
    const inspection = f.holdWorkInspection();
    try {
      await f.open();
      await f.runners[0]!.tick();
      const posts = f.posts.length;
      f.quit();
      expect(f.windowVisible()).toBe(false);
      expect(f.dialogs).toEqual([]);
      expect(f.trace).not.toContain('work:inspect');
      if (reason === 'end') f.parent.end();
      else process.emit('SIGINT');
      await f.serviceClosing;
      inspection.resolve(true);
      await Promise.resolve();
      expect(f.lifecyclePhases).not.toContain('active');
      await expect(f.open()).rejects.toThrow('native_draining');
      expect(f.posts).toHaveLength(posts);
      expect(f.exitCodes).toEqual([]);
      expect(f.trace.filter((item) => item === '1:service:closing')).toHaveLength(1);
      f.releaseServiceClose();
      expect(await f.exited).toBe(0);
      expect(f.exitCodes).toEqual([0]);
      expect(f.clocks.get(f.services[0]!.client)!.timers.size).toBe(0);
      expect(f.posts.some((post) => post.afterClose)).toBe(false);
    } finally {
      inspection.resolve(true);
      await f.close();
    }
  }, 15000);
}

test('explicit quit synchronously retires a previous workspace confirmation without activity inspection', async () => {
  const f = await mainFixture('none', true);
  try {
    await f.open();
    f.readyToShow();
    const workspace = f.confirmWorkspaceRemoval('Workspace');
    f.quit();
    expect(f.windowVisible()).toBe(false);
    f.confirmPendingWorkspace();
    expect(await workspace).toBe(false);
    expect(f.trace).not.toContain('work:inspect');
    expect(f.dialogs).toEqual([]);
    expect(f.lifecyclePhases).toEqual(['quitting']);
    await f.serviceClosing;
    expect(f.services[0]!.closed).toBe(false);
    f.releaseServiceClose();
    expect(await f.exited).toBe(0);
  } finally {
    await f.close();
  }
}, 15000);

for (const rejectServiceClose of [false, true]) {
  test(`Main explicit quit immediately hides the window and ${rejectServiceClose ? 'exits nonzero on failed cleanup' : 'waits for actual cleanup in the background'} without prompting`, async () => {
    const f = await mainFixture('none', true, rejectServiceClose);
    const exitCode = rejectServiceClose ? 1 : 0;
    try {
      await f.open();
      f.readyToShow();
      await f.runners[0]!.tick();
      expect(f.windowVisible()).toBe(true);
      f.quit();
      expect(f.windowVisible()).toBe(false);
      expect(f.dialogs).toEqual([]);
      expect(f.trace).not.toContain('work:inspect');
      await f.serviceClosing;
      expect(f.windowCount()).toBe(1);
      expect(f.trace).not.toContain('window:destroy');
      f.quit();
      f.activate();
      f.readyToShow();
      expect(f.windowVisible()).toBe(false);
      expect(f.exitCodes).toEqual([]);
      expect(f.trace.filter((item) => item === '1:service:closing')).toHaveLength(1);
      f.releaseServiceClose();
      expect(await f.exited).toBe(exitCode);
      expect(f.exitCodes).toEqual([exitCode]);
      if (!rejectServiceClose)
        expect(f.trace.indexOf('1:service:close')).toBeLessThan(f.trace.indexOf('window:destroy'));
      expect(f.dialogs).toEqual([]);
    } finally {
      await f.close(exitCode);
    }
  }, 15000);
}

for (const completion of ['resolve', 'reject'] as const)
  test(`Main forces a stalled exit at its deadline and ignores late cleanup ${completion}`, async () => {
    const f = await mainFixture('none', true, completion === 'reject');
    const timers = spyOn(globalThis, 'setTimeout');
    try {
      await f.open();
      f.readyToShow();
      const before = timers.mock.calls.length;
      f.quit();
      expect(f.windowVisible()).toBe(false);
      await f.serviceClosing;
      const deadlines = timers.mock.calls.slice(before).filter((call) => call[1] === 4000);
      expect(deadlines).toHaveLength(1);
      expect(f.exitCodes).toEqual([]);
      f.quit();
      expect(timers.mock.calls.slice(before).filter((call) => call[1] === 4000)).toHaveLength(1);
      (deadlines[0]![0] as () => void)();
      expect(await f.exited).toBe(1);
      f.releaseServiceClose();
      for (let turn = 0; turn < 20; turn++) await Promise.resolve();
      f.activate();
      f.readyToShow();
      expect(f.exitCodes).toEqual([1]);
      expect(f.windowVisible()).toBe(false);
      expect(f.dialogs).toEqual([]);
      expect(f.posts.some((post) => post.afterClose)).toBe(false);
    } finally {
      timers.mockRestore();
      f.releaseServiceClose();
      await f.close(1);
    }
  }, 15000);

for (const failure of [
  'dialog',
  'window',
  ...(process.platform === 'darwin' ? ['app', 'dock'] : []),
  ...(process.platform === 'win32' ? ['tray'] : []),
])
  test(`a ${failure} retirement exception still retires other presentation and exits`, async () => {
    const f = await mainFixture('none');
    try {
      await f.open();
      f.readyToShow();
      f.failPresentation(failure);
      f.quit();
      expect(f.windowVisible()).toBe(false);
      expect(await f.exited).toBe(1);
      expect(f.exitCodes).toEqual([1]);
      expect(f.trace).toContain('dialog:dismiss');
      expect(f.trace).toContain('window:hide');
      if (process.platform === 'darwin') {
        expect(f.appHides()).toBe(1);
        expect(f.dockHides()).toBe(1);
      }
      expect(f.dialogs).toEqual([]);
      expect(f.trace).not.toContain('work:inspect');
    } finally {
      await f.close(1);
    }
  }, 15000);

test.skipIf(process.platform !== 'win32')(
  'Windows tray and repeated launch restore the original window and idle exit drains its Service',
  async () => {
    const f = await mainFixture('none', true);
    try {
      await f.open();
      expect(f.appUserModelIds).toEqual(['dev.kite-code.native']);
      expect(f.instanceLocks()).toBe(1);
      expect(f.trays).toHaveLength(1);
      const tray = f.trays[0]!;
      expect(tray.icon.endsWith('app-icon.ico')).toBe(true);
      expect(tray.tooltip).toBe('Kite');
      f.secondInstance();
      f.secondInstance();
      expect(f.windowVisible()).toBe(false);
      f.readyToShow();
      expect(f.windowVisible()).toBe(true);
      expect(f.trace.filter((event) => event === 'window:focus')).toHaveLength(1);
      f.closeWindow();
      expect(f.windowVisible()).toBe(false);
      expect(tray.destroyed).toBe(false);
      tray.emit('double-click');
      expect(f.windowVisible()).toBe(true);
      expect(f.trace.at(-1)).toBe('window:focus');
      f.closeWindow();
      f.secondInstance();
      expect(f.windowVisible()).toBe(true);
      expect(f.trace.at(-1)).toBe('window:focus');
      f.minimizeWindow();
      f.secondInstance();
      expect(f.windowMinimized()).toBe(false);
      expect(f.windowCount()).toBe(1);
      expect(f.services).toHaveLength(1);
      f.trayQuit();
      await f.serviceClosing;
      expect(f.dialogs).toEqual([]);
      expect(tray.destroyed).toBe(true);
      expect(f.windowCount()).toBe(1);
      expect(f.windowVisible()).toBe(false);
      const presentation = [...f.trace];
      tray.emit('double-click');
      f.secondInstance();
      expect(f.trace).toEqual(presentation);
      f.releaseServiceClose();
      expect(await f.exited).toBe(0);
      expect(f.services[0]!.closed).toBe(true);
    } finally {
      await f.close();
    }
  },
  15000,
);

test.skipIf(process.platform !== 'win32')(
  'Windows tray explicit exit immediately removes the tray without checking activity',
  async () => {
    const f = await mainFixture('none', true);
    try {
      await f.open();
      const tray = f.trays[0]!;
      f.trayQuit();
      expect(tray.destroyed).toBe(true);
      expect(f.windowVisible()).toBe(false);
      expect(f.dialogs).toEqual([]);
      expect(f.trace).not.toContain('work:inspect');
      f.trayQuit();
      await f.serviceClosing;
      expect(f.services[0]!.closed).toBe(false);
      f.releaseServiceClose();
      expect(await f.exited).toBe(0);
      expect(f.services[0]!.closed).toBe(true);
    } finally {
      await f.close();
    }
  },
  15000,
);

test('Main idle quit needs no confirmation', async () => {
  const f = await mainFixture('none');
  try {
    await f.open();
    await f.runners[0]!.tick();
    f.quit();
    expect(await f.exited).toBe(0);
    expect(f.dialogs).toEqual([]);
    expect(f.trace.filter((item) => item === '1:service:closing')).toHaveLength(1);
    expect(f.errors).toEqual([]);
  } finally {
    await f.close();
  }
}, 15000);

test('Main explicit quit without a surviving window still drains once without a dialog', async () => {
  const f = await mainFixture('none', true);
  try {
    await f.open();
    f.destroyWindow();
    f.quit();
    await f.serviceClosing;
    expect(f.dialogs).toEqual([]);
    expect(f.trace).not.toContain('work:inspect');
    f.releaseServiceClose();
    expect(await f.exited).toBe(0);
    expect(f.trace.filter((item) => item === '1:service:closing')).toHaveLength(1);
  } finally {
    await f.close();
  }
}, 15000);

for (const blocked of ['opening', 'reload'] as const) {
  test(`Main explicit quit hides the window while held ${blocked} cleans up in background`, async () => {
    const f = await mainFixture(blocked === 'opening' ? 'launch' : 'none', blocked === 'reload');
    let pending: Promise<unknown> | undefined;
    const timers = spyOn(globalThis, 'setTimeout');
    try {
      if (blocked === 'opening') {
        pending = f.open().catch((error: unknown) => error);
        await f.entered;
      } else {
        await f.open();
        await f.runners[0]!.tick();
        pending = f.reload(replacement).catch((error: unknown) => error);
        await f.serviceClosing;
      }
      f.quit();
      expect(f.windowCount()).toBe(1);
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      expect(f.windowCount()).toBe(1);
      expect(f.trace.filter((item) => item === 'window:destroy')).toHaveLength(0);
      expect(f.windowVisible()).toBe(false);
      if (process.platform === 'darwin') {
        expect(f.appHides()).toBe(1);
        expect(f.dockHides()).toBe(1);
      }
      expect(f.exitCodes).toEqual([]);
      expect(timers.mock.calls.filter((call) => call[1] === 4000)).toHaveLength(1);
      const presentation = f.trace.filter((item) => item.startsWith('window:'));
      f.quit();
      f.activate();
      f.readyToShow();
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      expect(f.trace.filter((item) => item.startsWith('window:'))).toEqual(presentation);
      expect(f.windowCount()).toBe(1);
      expect(f.exitCodes).toEqual([]);
      expect(f.dialogs).toEqual([]);
      expect(f.errors).toEqual([]);
      if (blocked === 'reload')
        expect(f.trace.filter((item) => item === '1:service:closing')).toHaveLength(1);
      else expect(f.trace).not.toContain('1:service:closing');
      f.release();
      f.releaseServiceClose();
      await pending;
      expect(await f.exited).toBe(0);
      expect(f.exitCodes).toEqual([0]);
      expect(f.services[0]!.closed).toBe(true);
      expect(f.windowCount()).toBe(0);
      expect(f.dialogs).toEqual([]);
    } finally {
      timers.mockRestore();
      f.release();
      f.releaseServiceClose();
      await pending;
      await f.close();
    }
  }, 15000);
}

test('Main late renderer startup rejection cannot add a dialog or duplicate background cleanup', async () => {
  const f = await mainFixture('none', true, false, true);
  const timers = spyOn(globalThis, 'setTimeout');
  try {
    await f.rendererEntered;
    await f.open();
    await f.runners[0]!.tick();
    f.quit();
    await f.serviceClosing;
    const drainDeadlines = () => timers.mock.calls.filter((call) => call[1] === 4000);
    expect(drainDeadlines()).toHaveLength(1);
    f.rejectRendererLoad();
    // Flush the original app.whenReady/loadURL rejection and its catch while
    // the already-authorized Service drain remains pending.
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    f.quit();
    expect(f.dialogs).toEqual([]);
    expect(f.errors).toEqual([]);
    expect(f.exitCodes).toEqual([]);
    expect(drainDeadlines()).toHaveLength(1);
    expect(f.trace.filter((item) => item === '1:service:closing')).toHaveLength(1);
    f.releaseServiceClose();
    expect(await f.exited).toBe(0);
    expect(f.exitCodes).toEqual([0]);
    expect(f.dialogs).toEqual([]);
    expect(f.errors).toEqual([]);
    expect(drainDeadlines()).toHaveLength(1);
    expect(f.trace.filter((item) => item === '1:service:closing')).toHaveLength(1);
  } finally {
    timers.mockRestore();
    await f.close();
  }
}, 15000);

for (const openingKind of ['initial', 'replacement'] as const) {
  for (const barrier of ['launch', 'profile'] as const) {
    test(`Main explicit quit retires ${openingKind} caller held at ${barrier} without reopening`, async () => {
      const serviceId = openingKind === 'initial' ? 1 : 2;
      const f = await mainFixture(barrier, false, false, false, serviceId);
      let pending: Promise<unknown> | undefined;
      try {
        if (openingKind === 'replacement') {
          await f.open();
          await f.runners[0]!.tick();
        }
        const operation = openingKind === 'initial' ? f.open() : f.reload(replacement);
        pending = operation.catch((error: unknown) => error);
        await f.entered;
        f.quit();
        expect(f.windowVisible()).toBe(false);
        expect(f.exitCodes).toEqual([]);
        expect(f.dialogs).toEqual([]);
        f.activate();
        f.readyToShow();
        expect(f.windowVisible()).toBe(false);
        f.release();
        expect(await pending).toBeInstanceOf(Error);
        expect(await f.exited).toBe(0);
        expect(f.services).toHaveLength(serviceId);
        expect(f.services[serviceId - 1]!.closed).toBe(true);
        expect(f.runners).toHaveLength(serviceId - 1);
        expect(f.posts.some((post) => post.service === serviceId)).toBe(false);
        expect(f.posts.some((post) => post.afterClose)).toBe(false);
        expect(f.exitCodes).toEqual([0]);
      } finally {
        f.release();
        await pending;
        await f.close();
      }
    }, 15000);
  }
}

test('Main late app readiness cannot create a client window after committed quit', async () => {
  const f = await mainFixture('none', false, false, false, 1, true);
  try {
    expect(f.windowCount()).toBe(0);
    f.quit();
    expect(await f.exited).toBe(0);
    f.releaseAppReady();
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    f.activate();
    f.readyToShow();
    expect(f.windowCount()).toBe(0);
    expect(f.trace.filter((item) => item.startsWith('window:'))).toEqual([]);
    expect(f.services).toEqual([]);
    expect(f.dialogs).toEqual([]);
    expect(f.exitCodes).toEqual([0]);
    expect(f.errors).toEqual([]);
  } finally {
    await f.close();
  }
}, 15000);

for (const mode of ['agent', 'human', 'destroyed'] as const) {
  test(`Main shutdown retains the exact ${mode} page lease until real Desktop transport release`, async () => {
    const f = await mainFixture('none', false);
    let transport: NativeBrowserTransport | undefined;
    let removePage: (() => void) | undefined;
    let closeResult: { confirmed: boolean } | undefined;
    const expectedExit = mode === 'destroyed' ? 1 : 0;
    try {
      await f.open();
      const host = f.browserRegistrations[0]!.automation!;
      let attached = false;
      removePage = host.add({
        id: 'page',
        scope: { storeId: 'store', sessionId: 'a' },
        alive: () => f.windowCount() !== 0,
        attach() {
          attached = true;
        },
        detach() {
          attached = false;
          return true;
        },
        send: async () => ({}),
        typingCursor: async () => null,
        onEvent: () => () => {},
        decorate() {},
        changed() {},
        capture: async () => ({}),
        captureMeta: () => null,
      });
      host.arm('page', { storeId: 'store', sessionId: 'a' });
      transport = await f.browserTransport();
      await transport.ready;
      await transport.request({ action: 'launch' }, new AbortController().signal);
      expect(host.state('page')?.phase).toBe('agent');
      expect(attached).toBe(true);
      if (mode !== 'agent') {
        await transport.handoff!(new AbortController().signal);
        expect(host.state('page')?.phase).toBe('human');
        expect(host.retained('page')).toBe(true);
        expect(attached).toBe(false);
      }
      f.beforeServiceClose(async () => {
        expect(f.windowVisible()).toBe(false);
        closeResult = await transport!.close();
        f.trace.push(`browser:release:${closeResult.confirmed}`);
        if (!closeResult.confirmed) throw Error('fixture_original_page_cleanup_unknown');
        expect(host.retained('page')).toBe(false);
        await transport!.dispose();
      });
      f.quit();
      if (mode === 'destroyed') f.destroyWindow();
      expect(await f.exited).toBe(expectedExit);
      expect(closeResult).toEqual({ confirmed: mode !== 'destroyed' });
      if (mode !== 'destroyed') {
        expect(f.trace.indexOf('browser:release:true')).toBeLessThan(
          f.trace.indexOf('window:destroy'),
        );
        expect(f.windowCount()).toBe(0);
        expect(f.services[0]!.closed).toBe(true);
      } else {
        expect(f.trace).not.toContain('browser:release:true');
        expect(f.services[0]!.closed).toBe(false);
      }
    } finally {
      await transport?.close();
      removePage?.();
      await f.close(expectedExit);
    }
  }, 15000);
}

for (const saved of [true, false]) {
  test(`Main waits for the exact draft save before quit and ${saved ? 'closes after success' : 'cancels quit on failure without retiring the window'}`, async () => {
    const f = await mainFixture('none');
    try {
      await f.open();
      f.readyToShow();
      f.flushReady();
      f.quit();
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(f.windowVisible()).toBe(true);
      expect(f.lifecyclePhases).toEqual([]);
      expect(f.services[0]!.closed).toBe(false);
      expect(f.flushRequests).toHaveLength(1);
      f.quit();
      f.flushReply('stale', true);
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(f.services[0]!.closed).toBe(false);
      f.flushReply(f.flushRequests[0], saved);
      await new Promise((resolve) => setTimeout(resolve, 0));
      if (saved) {
        expect(await f.exited).toBe(0);
        expect(f.lifecyclePhases).toEqual(['quitting']);
        expect(f.errors).toEqual([]);
      } else {
        expect(f.windowVisible()).toBe(true);
        expect(f.services[0]!.closed).toBe(false);
        expect(f.lifecyclePhases).toEqual([]);
        expect(f.exitCodes).toEqual([]);
        expect(f.errors.splice(0)).toEqual([
          ['草稿尚未确认保存', '已取消退出。请保留当前窗口，核对草稿保存状态后重试。'],
        ]);
        expect(f.flushRequests.at(-1)).toBeNull();
        f.quit();
        await new Promise((resolve) => setTimeout(resolve, 0));
        f.flushReply(f.flushRequests.at(-1), true);
        expect(await f.exited).toBe(0);
      }
    } finally {
      await f.close();
    }
  }, 15000);
}

test('actual Main and preload allow a slow draft save beyond one second before retiring the window', async () => {
  const f = await mainFixture('none');
  const saving = deferred();
  const states: boolean[] = [];
  let preload: Awaited<ReturnType<typeof f.installDraftPreload>> | undefined;
  try {
    await f.open();
    f.readyToShow();
    preload = await f.installDraftPreload(
      () => {
        expect(states).toEqual([true]);
        return saving.promise;
      },
      (active) => states.push(active),
    );
    f.quit();
    await new Promise((resolve) => setTimeout(resolve, 1200));
    expect(preload.root.inert).toBe(true);
    expect(states).toEqual([true]);
    expect(f.windowVisible()).toBe(true);
    expect(f.lifecyclePhases).toEqual([]);
    expect(f.errors).toEqual([]);
    saving.resolve();
    expect(await f.exited).toBe(0);
    expect(f.lifecyclePhases).toEqual(['quitting']);
    expect(states).toEqual([true]);
  } finally {
    preload?.stop();
    if (preload) expect(states).toEqual([true, false]);
    await f.close();
  }
}, 15000);

for (const lateOriginal of [false, true]) {
  test(`actual Main and preload retire a timed-out save attempt and retry safely with ${lateOriginal ? 'late old success then a failed newer save' : 'an original save that never settles'}`, async () => {
    const f = await mainFixture('none');
    const old = deferred();
    const retry = deferred();
    let calls = 0;
    const states: boolean[] = [];
    let preload: Awaited<ReturnType<typeof f.installDraftPreload>> | undefined;
    try {
      await f.open();
      f.readyToShow();
      preload = await f.installDraftPreload(
        () => {
          calls++;
          return calls === 1
            ? old.promise
            : calls === 2 && lateOriginal
              ? retry.promise
              : Promise.resolve();
        },
        (active) => states.push(active),
      );
      f.quit();
      await new Promise((resolve) => setTimeout(resolve, 5150));
      expect(calls).toBe(1);
      expect(states).toEqual([true, false]);
      expect(preload.root.inert).toBe(false);
      expect(f.windowVisible()).toBe(true);
      expect(f.services[0]!.closed).toBe(false);
      expect(f.lifecyclePhases).toEqual([]);
      expect(f.errors.splice(0)).toEqual([
        ['草稿尚未确认保存', '已取消退出。请保留当前窗口，核对草稿保存状态后重试。'],
      ]);
      f.quit();
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(calls).toBe(2);
      expect(states).toEqual([true, false, true]);
      if (lateOriginal) {
        old.resolve();
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(f.exitCodes).toEqual([]);
        expect(states).toEqual([true, false, true]);
        expect(preload.root.inert).toBe(true);
        expect(f.lifecyclePhases).toEqual([]);
        retry.reject(Error('draft_revision_conflict'));
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(preload.root.inert).toBe(false);
        expect(states).toEqual([true, false, true, false]);
        expect(f.windowVisible()).toBe(true);
        expect(f.errors.splice(0)).toEqual([
          ['草稿尚未确认保存', '已取消退出。请保留当前窗口，核对草稿保存状态后重试。'],
        ]);
        f.quit();
      }
      expect(await f.exited).toBe(0);
      expect(calls).toBe(lateOriginal ? 3 : 2);
      expect(states).toEqual(lateOriginal ? [true, false, true, false, true] : [true, false, true]);
      expect(f.lifecyclePhases).toEqual(['quitting']);
    } finally {
      preload?.stop();
      if (preload)
        expect(states).toEqual(
          lateOriginal ? [true, false, true, false, true, false] : [true, false, true, false],
        );
      await f.close();
    }
  }, 15000);
}

for (const succeeds of [true, false]) {
  test(`actual Main and preload admit bounded attachment preparation while saving but never business requests; ${succeeds ? 'success closes all admission' : 'failure preserves the original editable window'}`, async () => {
    const f = await mainFixture('none');
    const saving = deferred();
    let preload: Awaited<ReturnType<typeof f.installDraftPreload>> | undefined;
    const staging = [
      'input.images.begin',
      'input.images.append',
      'input.images.finish',
      'input.images.release',
      'input.files.begin',
      'input.files.append',
      'input.files.finish',
      'input.files.release',
    ] as const;
    const persistence = [
      'draft.read',
      'draft.write',
      'input.attachments.read',
      'input.attachments.write',
      'input.attachments.move',
    ] as const;
    const business = [
      'submit',
      'conversation.send',
      'select',
      'input.files.fromOutput',
      'input.attachments.preview',
      'permission.mode',
      'permission.trust',
      'caller.submit',
      'attach',
    ] as const;
    try {
      await f.open();
      f.readyToShow();
      const postsBefore = [...f.posts];
      preload = await f.installDraftPreload(() => saving.promise);
      f.quit();
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(preload.root.inert).toBe(true);
      expect(f.windowVisible()).toBe(true);
      expect(f.services[0]!.closed).toBe(false);
      for (const method of [...staging, ...persistence])
        expect(() => f.requestGate(method)).not.toThrow();
      for (const method of business) expect(() => f.requestGate(method)).toThrow('native_draining');
      expect(f.posts).toEqual(postsBefore);
      if (succeeds) {
        saving.resolve();
        expect(await f.exited).toBe(0);
        for (const method of [...staging, ...persistence, ...business])
          expect(() => f.requestGate(method)).toThrow('native_draining');
      } else {
        saving.reject(Error('attachment_draft_unavailable'));
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(preload.root.inert).toBe(false);
        expect(f.windowVisible()).toBe(true);
        expect(f.services[0]!.closed).toBe(false);
        expect(f.lifecyclePhases).toEqual([]);
        expect(f.exitCodes).toEqual([]);
        expect(f.errors.splice(0)).toEqual([
          ['草稿尚未确认保存', '已取消退出。请保留当前窗口，核对草稿保存状态后重试。'],
        ]);
        for (const method of [...staging, ...persistence, ...business])
          expect(() => f.requestGate(method)).not.toThrow();
      }
    } finally {
      preload?.stop();
      await f.close();
    }
  }, 15000);
}

for (const saved of [true, false]) {
  test(`actual Main and preload isolate a throwing presentation observer from ${saved ? 'saving and success ACK' : 'failure ACK and cancellation release'}`, async () => {
    const f = await mainFixture('none');
    const saving = deferred();
    const states: boolean[] = [];
    let calls = 0;
    let preload: Awaited<ReturnType<typeof f.installDraftPreload>> | undefined;
    try {
      await f.open();
      f.readyToShow();
      preload = await f.installDraftPreload(
        () => {
          calls++;
          return saving.promise;
        },
        (active) => {
          states.push(active);
          throw Error('presentation_observer_failed');
        },
      );
      f.quit();
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(calls).toBe(1);
      expect(states).toEqual([true]);
      expect(preload.root.inert).toBe(true);
      if (saved) {
        saving.resolve();
        expect(await f.exited).toBe(0);
        expect(states).toEqual([true]);
      } else {
        saving.reject(Error('draft_save_failed'));
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(states).toEqual([true, false]);
        expect(preload.root.inert).toBe(false);
        expect(f.windowVisible()).toBe(true);
        expect(f.exitCodes).toEqual([]);
        expect(f.errors.splice(0)).toEqual([
          ['草稿尚未确认保存', '已取消退出。请保留当前窗口，核对草稿保存状态后重试。'],
        ]);
      }
      expect(() => preload!.stop()).not.toThrow();
      expect(states).toEqual(saved ? [true, false] : [true, false, false]);
      preload = undefined;
    } finally {
      preload?.stop();
      await f.close();
    }
  }, 15000);
}
