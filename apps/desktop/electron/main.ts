import { randomUUID } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { connect } from 'node:net';
import { homedir, release } from 'node:os';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { selectProfile } from '@kite-ai/agent/profile';
import { privateDirectory } from '@kite-ai/agent/windows-path-security';
import { type AgentClient, createClient } from '@kite-ai/client';
import {
  formatServiceStartupReport,
  launchPairedService,
  PairedServiceError,
  type ServiceStartupDiagnostic,
  skipMcpCertificateVerification,
} from '@kite-ai/service/paired';
import {
  app,
  BaseWindow,
  type BrowserWindowConstructorOptions,
  ClipboardItem,
  clipboard,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  nativeTheme,
  session,
  shell,
  Tray,
  WebContentsView,
} from 'electron';
import { updateChannel } from '../src/desktop-update-bridge';
import {
  type ComputerFrame,
  type NativeResult,
  nativeChannel,
  nativeEventChannel,
  nativeWindowAppearanceChannel,
} from '../src/native-bridge';
import { nativeWindowMenuActionChannel } from '../src/native-menu-bridge';
import { isWorkspaceDisplayName, maxWorkspaceNameBytes } from '../src/native-workspace-name-policy';
import { acquireNodeArtifactAccess } from './artifact-access';
import { nativeBrowserHistory } from './browser-history';
import { listenBrowserPageHost } from './browser-page-channel';
import { NativeBrowserPageHost } from './browser-page-host';
import { computerAccessOpener, withComputerAccessSettings } from './computer-access-settings';
import { ComputerPreview } from './computer-preview';
import { createUpdateHost } from './desktop-update-host';
import { nativeUpdateReadiness } from './desktop-update-readiness';
import {
  type DevelopmentServiceReload,
  desktopContentSecurityPolicy,
  guardDevelopmentLogPipes,
  parseDesktopDevelopment,
  serveDevelopmentReload,
} from './development';
import { registerNativeExternalLinks } from './external-links';
import {
  createNativeGoogleWorkspacePort,
  readDevelopmentGoogleDesktopClient,
} from './google-workspace';
import { createNativeImageDisplayHost } from './image-display-host';
import { disposeImageDisplay } from './image-display-service';
import { macosAddressPopup } from './macos-address-popup';
import { registerMacSidebarMenu, registerMacTextMenus } from './macos-context-menu';
import { configureMacosElectronResize, type MacosElectronResize } from './macos-electron-resize';
import { nativeDisplayPreferences } from './model-preference';
import { parseNativeAssets, resolveNativeCandidate, verifyNativeAsset } from './native-assets';
import { registerNativeBrowserIpc } from './native-browser';
import { createNativeCallerGenerationOwner, NativeCaller } from './native-caller';
import { nativeText } from './native-copy';
import { createNativeDraftFlush } from './native-draft-flush';
import { registerNativeFullPermissionDialogIpc } from './native-full-permission-dialog';
import { createNativeGlobalDialogHost } from './native-global-dialog-host';
import { createNativeImageGalleryHost } from './native-image-gallery-host';
import {
  assertNativeSender,
  registerNativeIpc,
  registerNativePlanModeIpc,
  registerNativeStartupIpc,
  registerNativeThemeIpc,
  registerNativeWindowIpc,
} from './native-ipc';
import {
  bindNativeLanguage,
  initializeNativeLanguage,
  nativeDialogLanguage,
} from './native-language-host';
import { createNativeMarketplace } from './native-marketplace';
import { createNativeModalIpc } from './native-modal-ipc';
import { createNativePreviewMenuHost } from './native-preview-menu-host';
import { NativeProcessOwner } from './native-processes';
import {
  createNativeRootWindow,
  type NativeRootWindow,
  nativeRootWindowMenu,
  onNativeRootReady,
} from './native-root-window';
import { createNativeSessionSearchHost } from './native-session-search-host';
import { createNativeSettingsHost, createSettingsWindow } from './native-settings-host';
import {
  attachWindowsAcrylic,
  selectWindowMaterial,
  solidWindowColor,
} from './native-window-appearance';
import {
  nativeWindowMenuShortcut,
  nativeWindowMenuTemplate,
  registerNativeWindowMenuIpc,
} from './native-window-menu';
import { spawnNodePairedChild } from './node-process';
import { ignoreOfficePreviewMenuShortcut } from './office-preview-zoom';
import { registerOutputPreviewScheme } from './output-preview';
import { desktopApplicationIcon, readPreviewApplicationIcons } from './preview-application-icons';
import { openPrivateData, type PrivateData } from './private-data';
import {
  acquireDesktopProfileAccess,
  type DesktopProfileAccess,
  prepareDesktopProfile,
} from './profile-access';
import { ensureDesktopProfilePermissions } from './profile-permissions';
import { canonicalProtectedPath } from './protected-path';
import { settleDesktopQuit } from './quit-settlement';
import { ScheduledTaskRunner } from './scheduled-task-runner';
import { createNativeSessionSidebar } from './session-sidebar';
import { createSkillMarketplace } from './skill-marketplace';
import { assertNativeSqliteEngine } from './sqlite-engine';
import { registerNativeTrajectoryFileIpc } from './trajectory-file-ipc';
import { NativeTrajectoryFiles } from './trajectory-files';
import { createTrajectoryOfflineWindow } from './trajectory-offline-window';
import { loadWindowsAccess } from './windows-access';
import { WindowsComputerPreview } from './windows-computer-preview';
import { registerWindowsDesktopInstance } from './windows-desktop-instance';
import { openFromWindowsDesktop, windowsDesktopUrlLimit } from './windows-desktop-shell';
import {
  acquireWindowsNativeCandidate,
  parseWindowsNativeHandoff,
  retainWindowsNativePairedArtifact,
  type WindowsNativeCandidateAccess,
} from './windows-native-candidate';

declare const __KITE_DESKTOP_NATIVE_ASSETS__: unknown;
declare const __KITE_DESKTOP_PROFILE_ACCESS__: {
  relativePath: 'profile-access.js';
  sha256: string;
};
declare const __KITE_DESKTOP_WINDOWS_ACCESS__: {
  relativePath: 'windows-access.node';
  sha256: string;
} | null;
declare const __KITE_DESKTOP_MACOS_ADDRESS__: {
  relativePath: 'macos-address-popup.node';
  sha256: string;
} | null;
declare const __KITE_DESKTOP_MACOS_RESIZE__: MacosElectronResize | null;
configureMacosElectronResize(
  app,
  typeof __KITE_DESKTOP_MACOS_RESIZE__ === 'undefined' ? null : __KITE_DESKTOP_MACOS_RESIZE__,
);
const inputAssets = __KITE_DESKTOP_NATIVE_ASSETS__;
const planModePreferences = () =>
  nativeDisplayPreferences(
    join(app.getPath('userData'), 'plan-mode'),
    (value): value is boolean => typeof value === 'boolean',
    5,
    'plan_mode',
  );
const candidate =
  !!inputAssets &&
  typeof inputAssets === 'object' &&
  !Array.isArray(inputAssets) &&
  'kind' in inputAssets &&
  inputAssets.kind === 'candidate';
if (candidate && Object.keys(inputAssets).length !== 1) throw Error('invalid_native_assets');
const windowsHandoff =
  candidate && process.platform === 'win32' ? parseWindowsNativeHandoff(process.argv) : undefined;
let windowsStartupPresented = false;
function reportWindowsStartupPresented() {
  if (windowsHandoff && !windowsStartupPresented) {
    windowsStartupPresented = true;
    process.stderr.write('KITE_DESKTOP_STARTUP_PRESENTED\n');
  }
}
registerOutputPreviewScheme();
const formalAssets = (() => {
  if (!candidate) return;
  try {
    return resolveNativeCandidate(app.getAppPath());
  } catch (error) {
    if (process.platform === 'darwin') {
      const reason = error instanceof Error ? error.message : '';
      const code = /^[a-z][a-z0-9_]{0,80}$/u.test(reason) ? reason : 'native_startup_failed';
      dialog.showErrorBox(
        nativeText('kiteCouldNotStart'),
        `${nativeText('runtimeInfoUnavailable')}\n\n${nativeText('errorCode')}${code}`,
      );
      app.exit(1);
    }
    throw error;
  }
})();
const assets = formalAssets ?? parseNativeAssets(inputAssets);
declare const __KITE_DESKTOP_DEVELOPMENT__: unknown;
const development = parseDesktopDevelopment(
  typeof __KITE_DESKTOP_DEVELOPMENT__ === 'undefined' ? null : __KITE_DESKTOP_DEVELOPMENT__,
  !candidate && assets.kind === 'development',
);
if (
  development &&
  assets.kind === 'development' &&
  assets.profile &&
  assets.profile.dataRoot !== join(homedir(), '.kite-code')
) {
  const userData = join(assets.profile.dataRoot, 'desktop-user-data');
  privateDirectory(userData);
  app.setPath('userData', userData);
  app.setPath('sessionData', userData);
}
declare const __KITE_GOOGLE_DESKTOP_OAUTH__: string | null | undefined;
const kiteGoogleClient =
  typeof __KITE_GOOGLE_DESKTOP_OAUTH__ === 'string' ? __KITE_GOOGLE_DESKTOP_OAUTH__ : undefined;
if (development) guardDevelopmentLogPipes(process.stdout, process.stderr);
let activeAssets = assets;
const nextCallerGeneration = createNativeCallerGenerationOwner();
let callerSelectionHint: Readonly<{ storeId: string; sessionId: string }> | undefined;
const windowsAsset =
  formalAssets?.windowsAsset ??
  (__KITE_DESKTOP_WINDOWS_ACCESS__
    ? {
        path: join(app.getAppPath(), __KITE_DESKTOP_WINDOWS_ACCESS__.relativePath),
        sha256: __KITE_DESKTOP_WINDOWS_ACCESS__.sha256,
      }
    : undefined);
app.setName('kite-native');
if (process.platform === 'win32') app.setAppUserModelId('dev.kite-code.native');
if (process.platform === 'darwin') {
  app.dock?.setIcon(join(app.getAppPath(), 'app-icon.png'));
  registerMacTextMenus();
}
const desktopApplicationHelpers = new NativeProcessOwner();
let previewApplicationIcons: ReturnType<typeof readPreviewApplicationIcons> | undefined;
async function openDesktopExternal(url: string): Promise<void> {
  if (process.platform !== 'win32') return shell.openExternal(url);
  // Preserve the Windows external URL limit, including for already-validated browser links.
  if (url.length > windowsDesktopUrlLimit) throw Error('windows_desktop_open_failed');
  await openFromWindowsDesktop(desktopApplicationHelpers, url);
}
async function openDesktopPath(path: string): Promise<string> {
  if (process.platform !== 'win32') return shell.openPath(path);
  try {
    await openFromWindowsDesktop(desktopApplicationHelpers, path);
    return '';
  } catch {
    return 'windows_desktop_open_failed';
  }
}
let window: NativeRootWindow | undefined, caller: NativeCaller | undefined;
type SessionWindowTarget = Readonly<{ storeId: string; sessionId: string }>;
type ExtraSessionWindow = {
  window: NativeRootWindow;
  caller: NativeCaller;
  draftFlush: ReturnType<typeof createNativeDraftFlush>;
  dismissSurfaces(): void;
};
const extraWindows = new Set<ExtraSessionWindow>();
const retiringExtraCallers = new Set<Promise<void>>();
const rootSettings = new WeakMap<NativeRootWindow, ReturnType<typeof createNativeSettingsHost>>();
const sessionSidebar = createNativeSessionSidebar(
  join(app.getPath('userData'), 'session-sidebar'),
  broadcastSessionPresentation,
);
function broadcastSessionPresentation(storeId: string) {
  caller?.sidebarChanged(storeId);
  for (const extra of extraWindows) extra.caller.sidebarChanged(storeId);
}
let globalDialogOwner: ReturnType<typeof createNativeGlobalDialogHost> | undefined;
let sessionSearchOwner: ReturnType<typeof createNativeSessionSearchHost> | undefined;
let settingsOwner: ReturnType<typeof createNativeSettingsHost> | undefined;
let imageGalleryOwner: ReturnType<typeof createNativeImageGalleryHost> | undefined;
let tray: Tray | undefined;
let opening: Promise<NativeCaller> | undefined;
let closingNativeResources: Promise<void> | undefined;
let stoppingNativeProcess: Promise<void> | undefined;
const previewReceivers = new Set<(frame: ComputerFrame) => boolean>();
const Preview = process.platform === 'win32' ? WindowsComputerPreview : ComputerPreview;
const computerPreview = new Preview((frame) => [...previewReceivers].some((send) => send(frame)));
const browserPages = new NativeBrowserPageHost();
let browserPageChannel: Awaited<ReturnType<typeof listenBrowserPageHost>> | undefined;
let paired: Awaited<ReturnType<typeof launchPairedService>> | undefined;
let ownedPairedChild: ReturnType<typeof spawnNodePairedChild> | undefined;
let privateData: PrivateData | undefined;
let scheduledTasks: ScheduledTaskRunner | undefined;
let privateAccess: DesktopProfileAccess | undefined;
let offlineTrajectory: ReturnType<typeof createTrajectoryOfflineWindow> | undefined;
const trajectoryFiles = new NativeTrajectoryFiles();
let initialTrajectoryPath = process.argv
  .slice(1)
  .find((value) => isAbsolute(value) && value.endsWith('.kite-trajectory'));
let openingOfflineTrajectory: Promise<void> | undefined;
const openOfflineTrajectory = async (path?: string) => {
  if (openingOfflineTrajectory) {
    await openingOfflineTrajectory;
    return openOfflineTrajectory(path);
  }
  const work = (async () => {
    if (offlineTrajectory && !offlineTrajectory.window.isDestroyed())
      return offlineTrajectory.open(path);
    await offlineTrajectory?.close();
    offlineTrajectory = createTrajectoryOfflineWindow({ development, initialPath: path });
    await offlineTrajectory.ready;
  })();
  openingOfflineTrajectory = work;
  try {
    await work;
  } finally {
    if (openingOfflineTrajectory === work) openingOfflineTrajectory = undefined;
  }
};
app.on('open-file', (event, path) => {
  if (!path.endsWith('.kite-trajectory')) return;
  event.preventDefault();
  if (app.isReady())
    void openOfflineTrajectory(path).catch(() => {
      process.stderr.write(`${JSON.stringify({ code: 'trajectory_window_unavailable' })}\n`);
    });
  else initialTrajectoryPath = path;
});
let windowsArtifactAccess: WindowsNativeCandidateAccess | undefined;
const acquireFormalWindowsAccess = () => {
  if (!formalAssets || !windowsAsset || !formalAssets.windowsCandidateFiles || !windowsHandoff)
    throw Object.assign(Error('native_windows_bootstrap_unqualified'), {
      code: 'native_windows_bootstrap_unqualified',
    });
  const lease = acquireWindowsNativeCandidate({
    root: formalAssets.candidateRoot,
    serviceEntrypoint: formalAssets.serviceEntrypoint,
    serviceExecutable: formalAssets.bunExecutable,
    windowsAsset,
    files: formalAssets.windowsCandidateFiles,
    handoff: windowsHandoff,
  });
  try {
    // The native factory independently hashes every original file and binds
    // the raw manifest to this ID. Its live owner also checks runtime load conflicts.
    lease.verify();
    windowsArtifactAccess = lease;
    return lease;
  } catch (error) {
    try {
      lease.close();
    } catch (cleanup) {
      throw new AggregateError([error, cleanup], 'native_windows_candidate_close_unknown');
    }
    throw error;
  }
};
// Acquisition occurs before BrowserWindow, private Profile, SQLite or paired Service admission.
let artifactAccess: { close(): void }[] = windowsHandoff ? [acquireFormalWindowsAccess()] : [];
let startupDiagnostic: ServiceStartupDiagnostic | undefined;
let quitting = false,
  exitAllowed = false;
declare const __KITE_UPDATE_VERSION__: string | null;
let updater: ReturnType<typeof createUpdateHost>;
const updateReady = nativeUpdateReadiness();
let mainWindowReady = false,
  windowsActivationPending = false;
let developmentReload: Promise<false | undefined> | undefined;
let resumeDevelopmentClaims: (() => void) | undefined;
let developmentShutdownUnconfirmed = false;
let switchingService = false;
let draftFlush: ReturnType<typeof createNativeDraftFlush> | undefined;
let preparingQuit: Promise<void> | undefined;
if (process.platform === 'win32')
  registerWindowsDesktopInstance(app, activateExistingWindowsInstance);
function setQuitting() {
  quitting = true;
  void scheduledTasks?.stop().catch(() => {});
  sendLifecycle(true);
}
function sendLifecycle(value: boolean) {
  for (const root of [window, ...Array.from(extraWindows, ({ window }) => window)]) {
    try {
      if (root && !root.isDestroyed() && !root.webContents.isDestroyed())
        root.webContents.send(nativeEventChannel, {
          kind: 'lifecycle',
          phase: value ? 'quitting' : 'active',
        });
    } catch {
      // A disappearing renderer cannot receive lifecycle events; owned resources still settle.
    }
  }
}
function makeNativeCaller({
  admittedService,
  client,
  currentWindow,
  profilePath,
  selection,
  originalCaller,
}: {
  admittedService: NonNullable<typeof paired>;
  client: AgentClient;
  currentWindow: () => NativeRootWindow | undefined;
  profilePath: string;
  selection: SessionWindowTarget | undefined;
  originalCaller?: NativeCaller;
}) {
  let admissionAvailable = true;
  const openComputerAccess = computerAccessOpener(
    admittedService.showComputerGuide,
    openDesktopExternal,
  );
  const skillMarketplace = createSkillMarketplace({
    userSkillRoot: join(homedir(), '.kite-code', 'skills'),
    showDocument: async (path, reveal) => {
      if (reveal) return shell.showItemInFolder(path);
      if (await shell.openPath(path)) throw Error('skill_open_failed');
    },
    trashItem: (path) => shell.trashItem(path),
  });
  return new NativeCaller(
    client,
    (event) => {
      const window = currentWindow();
      if (!window || window.isDestroyed() || window.webContents.isDestroyed()) return;
      window.webContents.send(nativeEventChannel, event);
      const overlay = rootSettings.get(window);
      if (event.kind === 'settings.storage.removing') overlay?.treeRemovalStarted(event);
      if (event.kind === 'settings.plugins.progress') overlay?.pluginProgress(event);
    },
    privateData,
    [
      profilePath,
      canonicalProtectedPath(join(homedir(), '.kite-code')),
      ...(formalAssets ? [formalAssets.candidateRoot, formalAssets.terminalRoot] : []),
    ],
    {
      client,
      consume: () => {
        const available = admissionAvailable;
        admissionAvailable = false;
        return available && paired === admittedService && !quitting;
      },
    },
    undefined,
    nextCallerGeneration,
    selection,
    skillMarketplace,
    true, // This Main owns the paired Service on the same computer.
    nativeDisplayPreferences(
      join(app.getPath('userData'), 'workspace-names'),
      isWorkspaceDisplayName,
      maxWorkspaceNameBytes * 6 + 2, // A one-byte character can take six bytes in JSON.
      'workspace_name',
    ),
    {
      ...createNativeMarketplace({
        profilePath: profilePath,
        workerPath: join(app.getAppPath(), 'agent-plugin-worker.cjs'),
        ...(admittedService.publishMarketplace && admittedService.bootstrap.storeId
          ? {
              publishMarketplace: (publication) =>
                admittedService.publishMarketplace!({
                  expectedStoreId: admittedService.bootstrap.storeId!,
                  ...publication,
                }),
            }
          : {}),
        fetch: (url, init) =>
          session.fromPartition('agent-plugins', { cache: false }).fetch(url, init),
      }),
      pluginCatalogue: admittedService.pluginCatalogue,
      pluginAuthorization: admittedService.pluginAuthorization,
      mcpTls: (storeId, enabled) => skipMcpCertificateVerification(profilePath, storeId, enabled),
      ...(admittedService.googleWorkspace
        ? {
            googleWorkspace: createNativeGoogleWorkspacePort({
              operate: admittedService.googleWorkspace,
              assertAttached() {
                if (quitting || switchingService || admittedService !== paired)
                  throw Error('google_workspace_scope_changed');
              },
              kiteClient: kiteGoogleClient,
              allowDevelopmentProfile: !!development,
              ...(development && assets.kind === 'development' && assets.profile
                ? {
                    loadDevelopmentClient: () =>
                      readDevelopmentGoogleDesktopClient(assets.profile!.dataRoot),
                  }
                : {}),
              allowPersonalImport:
                !!development &&
                !kiteGoogleClient &&
                process.env.KITE_GOOGLE_DESKTOP_ALLOW_PERSONAL_IMPORT === '1',
              async chooseCredentialFile(check) {
                const owner = currentWindow();
                if (!owner || owner.isDestroyed()) throw Error('google_workspace_scope_changed');
                const selected = await dialog.showOpenDialog(owner, {
                  title: nativeText('importGoogleDesktopOauthClient'),
                  properties: ['openFile'],
                  filters: [{ name: 'Google OAuth JSON', extensions: ['json'] }],
                });
                check();
                if (owner !== currentWindow() || owner.isDestroyed())
                  throw Error('google_workspace_scope_changed');
                return selected.canceled || selected.filePaths.length !== 1
                  ? undefined
                  : selected.filePaths[0];
              },
            }),
          }
        : {}),
      ...(admittedService.registryMcpCredential
        ? {
            registryCredentials: {
              read: (scope) =>
                admittedService.registryMcpCredential!({ ...scope, operation: 'status' }),
              mutate: (scope, observation, operation) =>
                admittedService.registryMcpCredential!({ ...scope, observation, ...operation }),
            },
          }
        : {}),
      ...(admittedService.registryPackageConfiguration
        ? {
            registryPackageConfiguration: {
              read: (scope) =>
                admittedService.registryPackageConfiguration!({ ...scope, operation: 'status' }),
              mutate: (scope, observation, operation) =>
                admittedService.registryPackageConfiguration!({
                  ...scope,
                  observation,
                  ...operation,
                }),
            },
          }
        : {}),
      ...(admittedService.registryPython
        ? {
            registryPython: {
              read: (scope) => admittedService.registryPython!({ ...scope, operation: 'status' }),
              mutate: (scope, observation, operation) =>
                admittedService.registryPython!({ ...scope, observation, ...operation }),
            },
          }
        : {}),
      async registerSkill(check, signal) {
        const owner = currentWindow();
        if (!owner || owner.isDestroyed() || quitting || switchingService)
          throw Error('native_host_operation_unavailable');
        const checkOwner = () => {
          check();
          if (owner !== currentWindow() || owner.isDestroyed() || quitting || switchingService)
            throw Error('native_host_operation_unavailable');
        };
        const selected = await dialog.showOpenDialog(owner, {
          title: nativeText('selectASkillFolderContainingSkillMd'),
          properties: ['openDirectory'],
        });
        if (selected.canceled || selected.filePaths.length !== 1) return undefined;
        checkOwner();
        const result = await skillMarketplace.registerLocal(
          selected.filePaths[0]!,
          checkOwner,
          signal,
        );
        return result.name;
      },
    },
    join(app.getAppPath(), 'git-worker.cjs'),
    withComputerAccessSettings(admittedService.setUserSkillEnabled, openComputerAccess),
    admittedService.startupWorktree,
    (storeId, sessionId) =>
      planModePreferences().remember(JSON.stringify([storeId, sessionId]), false),
    sessionSidebar,
    originalCaller,
    () => broadcastSessionPresentation(admittedService.bootstrap.storeId!),
    join(app.getPath('userData'), 'projectless'),
    (path) => shell.trashItem(path),
    admittedService.readReplyPreview,
    admittedService.readStorage,
  );
}
async function openCaller(): Promise<NativeCaller> {
  if (quitting || switchingService) throw Error('native_draining');
  if (caller) return caller;
  opening ??= (async () => {
    startupDiagnostic = undefined;
    if (formalAssets) {
      if (windowsHandoff) {
        if (!artifactAccess.length) artifactAccess.push(acquireFormalWindowsAccess());
        if (!windowsArtifactAccess) throw Error('native_windows_bootstrap_unqualified');
        windowsArtifactAccess.verify();
        assertNativeSqliteEngine(formalAssets.sqlite);
      } else {
        for (const root of [formalAssets.candidateRoot, formalAssets.terminalRoot])
          artifactAccess.push(
            await acquireNodeArtifactAccess({
              root,
              bunExecutable: assets.bunExecutable,
              bunSha256: assets.bunSha256,
              helperPath: formalAssets.artifactHelper.path,
              helperSha256: formalAssets.artifactHelper.sha256,
              ...(windowsAsset ? { windowsAsset } : {}),
            }),
          );
        const fresh = resolveNativeCandidate(app.getAppPath());
        if (
          fresh.runtimeProtection.manifestSha256 !== formalAssets.runtimeProtection.manifestSha256
        )
          throw Error('native_asset_identity_mismatch');
        assertNativeSqliteEngine(fresh.sqlite);
      }
    }
    verifyNativeAsset(activeAssets.serviceEntrypoint, activeAssets.serviceSha256);
    verifyNativeAsset(activeAssets.bunExecutable, activeAssets.bunSha256);
    const profile = selectProfile(
      assets.profile ?? {
        dataRoot: join(homedir(), '.kite-code', 'unified-agent'),
        profile: 'default',
      },
    );
    const helper = __KITE_DESKTOP_PROFILE_ACCESS__;
    if (helper.relativePath !== 'profile-access.js' || !/^[0-9a-f]{64}$/.test(helper.sha256))
      throw Error('native_profile_helper_invalid');
    const helperPath = join(app.getAppPath(), helper.relativePath);
    if (formalAssets) await prepareDesktopProfile(profile, assets, helperPath, helper.sha256);
    const acquirePrivateAccess = () =>
      acquireDesktopProfileAccess({
        profile,
        bunExecutable: assets.bunExecutable,
        bunSha256: assets.bunSha256,
        helperPath,
        helperSha256: helper.sha256,
        ...(windowsAsset ? { windowsAsset } : {}),
      });
    // Windows Main holds its own native Profile SH before the independent Service starts.
    if (process.platform === 'win32') privateAccess = await acquirePrivateAccess();
    browserPageChannel ??= await listenBrowserPageHost(
      browserPages,
      (event) => computerPreview.receive(event),
      (event, signal) => computerPreview.visual(event, signal),
    );
    paired = await launchPairedService({
      ...(development
        ? {
            startupTimeoutMs: 30000,
            onStartupTiming(timing: import('@kite-ai/service/paired').ServiceStartupTiming) {
              process.stderr.write(
                `[desktop:dev] Service ${timing.stage} ${timing.status} (${(timing.durationMs / 1000).toFixed(2)}s).\n`,
              );
            },
          }
        : formalAssets && process.platform === 'darwin'
          ? // Preparing packaged skills and opening an existing Store can use
            // most of the old 10s before the local service advertises its port.
            { bootstrapTimeoutMs: 30_000 }
          : {}),
      desktopBrowser: browserPageChannel?.startup,
      ...(process.platform === 'win32' ? { windowsDesktop: true } : {}),
      profile,
      entrypoint: activeAssets.serviceEntrypoint,
      executable: activeAssets.bunExecutable,
      spawnChild(command, options) {
        ownedPairedChild = spawnNodePairedChild(command, options);
        return ownedPairedChild;
      },
      instanceId: crypto.randomUUID(),
      buildId: activeAssets.buildId,
      apiMajor: assets.apiMajor,
      requiredCapabilities: assets.requiredCapabilities,
      ...(formalAssets ? { runtimeProtection: formalAssets.runtimeProtection } : {}),
      ...(windowsHandoff
        ? {
            retainWindowsArtifact(proof, actual) {
              if (!windowsArtifactAccess) throw Error('native_windows_bootstrap_unqualified');
              return retainWindowsNativePairedArtifact(windowsArtifactAccess, proof, actual);
            },
          }
        : {}),
    });
    if (quitting || switchingService) {
      await paired.close();
      throw Error('native_draining');
    }
    if ((process.platform === 'win32' || updateReady.trial) && !paired.bootstrap.storeId)
      throw Error('native_profile_store_unavailable');
    privateAccess ??= await acquirePrivateAccess();
    if (quitting || switchingService) {
      privateAccess.close();
      await paired.close();
      throw Error('native_draining');
    }
    const previewOwner = paired;
    const closePreview = () => {
      if (paired === previewOwner) computerPreview.close();
    };
    void previewOwner.exited.then(closePreview, closePreview);
    privateData = openPrivateData(profile.profilePath, privateAccess, updateReady.trial);
    caller = makeNativeCaller({
      admittedService: paired,
      client: paired.client,
      currentWindow: () => window,
      profilePath: profile.profilePath,
      selection: callerSelectionHint,
    });
    scheduledTasks = new ScheduledTaskRunner(paired.client, privateData, {
      worktree: paired.startupWorktree,
      projectlessRoot: join(app.getPath('userData'), 'projectless'),
    });
    caller.setScheduledTasks(scheduledTasks);
    scheduledTasks.start();
    updateReady('service');
    return caller;
  })().catch(async (error) => {
    if (error instanceof PairedServiceError) startupDiagnostic = error.startupDiagnostic;
    try {
      privateData?.close();
      privateAccess?.close();
      await paired?.close();
      await browserPageChannel?.close();
      browserPageChannel = undefined;
      for (const lease of artifactAccess.reverse()) lease.close();
    } catch (cleanup) {
      // Keep the rejected opening and every original owner. A cleanup error
      // must neither mask the startup cause nor permit a replacement launch.
      throw new AggregateError([error, cleanup], 'native_startup_cleanup_unknown');
    }
    artifactAccess = [];
    windowsArtifactAccess = undefined;
    opening = undefined;
    throw error;
  });
  return opening;
}
function closeNativeResources(): Promise<void> {
  if (closingNativeResources) return closingNativeResources;
  const closing = (async () => {
    await offlineTrajectory?.close();
    await trajectoryFiles.close();
    await opening?.catch(() => {});
    for (const extra of extraWindows) {
      if (!extra.window.isDestroyed()) extra.window.destroy();
    }
    await Promise.all(retiringExtraCallers);
    await scheduledTasks?.stop();
    scheduledTasks = undefined;
    const selected = caller?.state().selection;
    if (selected && !selected.session.deletedAt)
      callerSelectionHint = { storeId: selected.storeId, sessionId: selected.session.id };
    await caller?.close();
    privateData?.close();
    privateAccess?.close();
    await paired?.close();
    if (paired && (await paired.exited) !== 0) throw Error('native_service_cleanup_unverified');
    computerPreview.close();
    await browserPageChannel?.close();
    browserPageChannel = undefined;
    for (const lease of artifactAccess.reverse()) lease.close();
    artifactAccess = [];
    windowsArtifactAccess = undefined;
    caller = undefined;
    opening = undefined;
    paired = undefined;
    privateData = undefined;
    privateAccess = undefined;
    ownedPairedChild = undefined;
  })();
  closingNativeResources = closing;
  void closing.then(
    () => {
      if (closingNativeResources === closing) closingNativeResources = undefined;
    },
    () => {},
  );
  return closing;
}
function stopNativeProcess(code = 0): void {
  if (exitAllowed || stoppingNativeProcess || preparingQuit) return;
  const drafts = [draftFlush, ...Array.from(extraWindows, ({ draftFlush }) => draftFlush)].filter(
    (flush): flush is NonNullable<typeof flush> => !!flush?.required(),
  );
  if (!drafts.length) {
    finishNativeProcess(code);
    return;
  }
  // Keep the original window, caller and Service alive until its latest draft is durable.
  // The renderer is temporarily inert; normal execution requests are fenced at IPC.
  preparingQuit = Promise.resolve()
    .then(async () => (await Promise.all(drafts.map((flush) => flush.flush()))).every(Boolean))
    .catch(() => false)
    .then((saved) => {
      preparingQuit = undefined;
      if (exitAllowed || stoppingNativeProcess) return;
      if (saved) return finishNativeProcess(code);
      updater?.cancel();
      for (const flush of drafts) flush.release();
      dialog.showErrorBox(nativeText('draftSaveNotConfirmed'), nativeText('quitCancelled'));
    });
}
function finishNativeProcess(code = 0): void {
  if (exitAllowed || stoppingNativeProcess) return;
  const deadlineAbort = new AbortController();
  const desktopOpenHelpersClosed = desktopApplicationHelpers.close();
  // Start the hard deadline at the request, before presentation retirement.
  const settlement = settleDesktopQuit({
    signal: deadlineAbort.signal,
    closeService: async () => {
      if (exitAllowed) return;
      await developmentReload?.catch(() => {});
      if (exitAllowed) return;
      await Promise.all([disposeImageDisplay(), closeNativeResources(), desktopOpenHelpersClosed]);
    },
  });
  setQuitting();
  // Retire presentation synchronously. Keep the exact original window and its
  // page/lease owner alive until the Service confirms resource release.
  const closingWindow = window;
  window = undefined;
  const closingTray = tray;
  tray = undefined;
  stoppingNativeProcess = settlement
    .then(async (outcome) => {
      if (exitAllowed) return;
      if (outcome === 'force') {
        forceExit();
        return;
      }
      if (closingWindow && !closingWindow.isDestroyed()) closingWindow.destroy();
      exitAllowed = true;
      if (code === 0 && updater) {
        try {
          await updater.launch();
        } catch {
          dialog.showErrorBox('Kite', nativeText('updateOpenFailed'));
        }
      }
      app.exit(code);
    })
    .catch(() => {
      if (!exitAllowed) forceExit();
    });
  let presentationFailed = false;
  const retire = (action: () => void) => {
    try {
      action();
    } catch {
      presentationFailed = true;
    }
  };
  retire(() => sessionSearchOwner?.dismiss());
  retire(() => settingsOwner?.dismiss());
  retire(() => globalDialogOwner?.dismiss());
  retire(() => imageGalleryOwner?.dismiss());
  for (const extra of extraWindows) {
    retire(() => extra.dismissSurfaces());
    retire(() => {
      if (!extra.window.isDestroyed()) extra.window.hide();
    });
  }
  retire(() => closingTray?.destroy());
  retire(() => {
    if (closingWindow && !closingWindow.isDestroyed()) closingWindow.hide();
  });
  if (process.platform === 'darwin') {
    retire(() => app.hide());
    retire(() => app.dock?.hide());
  }
  // A presentation failure must not leave an app the user has already quit.
  // The existing fallback only targets the exact child owned by this Main.
  if (presentationFailed) {
    deadlineAbort.abort();
    forceExit();
  }
}
const terminateNativeProcess = () => finishNativeProcess();
process.on('SIGINT', terminateNativeProcess);
process.on('SIGTERM', terminateNativeProcess);
app.once('will-quit', () => {
  process.removeListener('SIGINT', terminateNativeProcess);
  process.removeListener('SIGTERM', terminateNativeProcess);
});
async function reloadDevelopmentService(request: DevelopmentServiceReload) {
  if (!development || quitting || developmentReload) throw Error('native_draining');
  const next = parseNativeAssets({
    ...activeAssets,
    serviceEntrypoint: join(app.getAppPath(), 'services', request.id, 'main.js'),
    serviceSha256: request.sha256,
    buildId: `development-${request.sha256}`,
  });
  const reloading = (async (): Promise<false | undefined> => {
    const active = caller && paired;
    const status =
      !closingNativeResources && active
        ? await active.idleShutdownStatus().catch((error) => {
            if (!developmentShutdownUnconfirmed) throw error;
            return undefined;
          })
        : 'idle';
    if (status === undefined) return false;
    const recoveredAdmission = developmentShutdownUnconfirmed && status === 'idle';
    developmentShutdownUnconfirmed = false;
    if (status === 'busy' || recoveredAdmission) {
      resumeDevelopmentClaims?.();
      resumeDevelopmentClaims = undefined;
      return false;
    }
    verifyNativeAsset(next.serviceEntrypoint, next.serviceSha256);
    const scheduler = status === 'sealed' || closingNativeResources ? undefined : scheduledTasks;
    resumeDevelopmentClaims ??= scheduler?.pauseClaimsIfIdle();
    if (scheduler && !resumeDevelopmentClaims) return false;
    const drafts =
      status === 'sealed'
        ? []
        : [draftFlush, ...[...extraWindows].map((extra) => extra.draftFlush)].filter(
            (flush): flush is NonNullable<typeof flush> => !!flush?.required(),
          );
    let draining = false;
    let shutdownUnknown = false;
    try {
      const saved = drafts.length ? await Promise.all(drafts.map((flush) => flush.flush())) : [];
      if (saved.some((value) => !value) || quitting) {
        throw Error('native_extra_window_draft_unconfirmed');
      }
      // Service checks for work and seals admission atomically. A draft write,
      // scheduled task or other caller can enter after the earlier status read.
      if (
        status !== 'sealed' &&
        !closingNativeResources &&
        active &&
        !(await active.tryShutdownIfIdle())
      )
        return false;
      draining = true;
    } catch (error) {
      shutdownUnknown =
        error instanceof Error && 'code' in error && error.code === 'network_outcome_unknown';
      if (!shutdownUnknown || !active) throw error;
      // An acknowledgement can race the original Service's normal exit.
      // Observe that owner only; never repeat an uncertain shutdown request.
      const observed = await active.idleShutdownStatus().catch(() => undefined);
      shutdownUnknown = observed === undefined;
      if (shutdownUnknown) {
        developmentShutdownUnconfirmed = true;
        return false;
      }
      if (observed !== 'sealed') throw error;
      draining = true;
    } finally {
      if (!draining && !shutdownUnknown) resumeDevelopmentClaims?.();
      if (!shutdownUnknown) resumeDevelopmentClaims = undefined;
      if (!draining) {
        for (const draft of drafts) draft.release();
      }
    }
    switchingService = true;
    sendLifecycle(true);
    await closeNativeResources();
    if (quitting) throw Error('native_draining');
    activeAssets = next;
    switchingService = false;
    await openCaller();
    if (!window || window.isDestroyed()) throw Error('native_window_unavailable');
    await window.loadURL(development.rendererUrl);
    return undefined;
  })();
  developmentReload = reloading;
  try {
    return await reloading;
  } finally {
    // The latch describes this in-flight reload, not its settled outcome.
    // Failed cleanup remains sticky in closeNativeResources; a later save
    // still has to confirm that original drain before opening another Caller.
    if (developmentReload === reloading) developmentReload = undefined;
  }
}
let reportDevelopmentStartup: (error?: unknown) => void = () => {};
if (development) {
  const parent = connect({ host: '127.0.0.1', port: development.control.port });
  let startup: { kind: 'desktop.ready' } | { kind: 'desktop.failed'; code: string } | undefined;
  let sent = false;
  const sendStartup = () => {
    if (!startup || sent || parent.connecting || parent.destroyed) return;
    sent = true;
    parent.write(`${JSON.stringify({ ...startup, token: development.control.token })}\n`);
  };
  parent.once('connect', sendStartup);
  reportDevelopmentStartup = (error) => {
    if (startup) return;
    const code =
      error instanceof Error ? ('code' in error ? String(error.code) : error.message) : '';
    startup =
      error === undefined
        ? { kind: 'desktop.ready' }
        : {
            kind: 'desktop.failed',
            code: /^[a-z][a-z0-9_]{0,80}$/.test(code) ? code : 'native_startup_failed',
          };
    sendStartup();
  };
  parent.on('error', () => finishNativeProcess(1));
  const stop = serveDevelopmentReload({
    stream: parent,
    reply: (line) => {
      if (!parent.destroyed && parent.writable) parent.write(line);
    },
    reload: reloadDevelopmentService,
  });
  app.once('will-quit', () => {
    stop();
    parent.destroy();
  });
  parent.once('end', () => finishNativeProcess());
  parent.once('close', (hadError) => finishNativeProcess(hadError ? 1 : 0));
}

async function openSessionWindow(
  windowsBackend: ReturnType<typeof loadWindowsAccess> | undefined,
  selection: SessionWindowTarget,
  checkSource: () => void,
) {
  checkSource();
  const originalCaller = await openCaller();
  const admittedService = paired;
  if (
    !admittedService ||
    admittedService.bootstrap.storeId !== selection.storeId ||
    quitting ||
    developmentReload ||
    switchingService ||
    preparingQuit
  )
    throw Error('session_window_unavailable');
  const profile = selectProfile(
    assets.profile ?? {
      dataRoot: join(homedir(), '.kite-code', 'unified-agent'),
      profile: 'default',
    },
  );
  const client = createClient({
    endpoint: admittedService.bootstrap.endpoint,
    eventEndpoint: admittedService.bootstrap.eventEndpoint,
    token: admittedService.bootstrap.token,
    bootstrap: admittedService.bootstrap,
    expected: {
      profile: admittedService.bootstrap.profile,
      instanceId: admittedService.bootstrap.instanceId,
      apiMajor: activeAssets.apiMajor,
      buildId: activeAssets.buildId,
      requiredCapabilities: activeAssets.requiredCapabilities,
    },
  });
  const deadline = AbortSignal.timeout(20_000);
  let root: ReturnType<typeof createDesktopRoot> | undefined;
  let localCaller: NativeCaller | undefined;
  try {
    const server = await client.connect({ signal: deadline });
    const check = () => {
      deadline.throwIfAborted();
      checkSource();
      if (
        quitting ||
        developmentReload ||
        switchingService ||
        preparingQuit ||
        paired !== admittedService ||
        server.storeId !== selection.storeId
      )
        throw Error('session_window_unavailable');
    };
    check();
    localCaller = makeNativeCaller({
      admittedService,
      client,
      currentWindow: () => root?.window,
      profilePath: profile.profilePath,
      selection,
      originalCaller,
    });
    if (scheduledTasks) localCaller.setScheduledTasks(scheduledTasks);
    const ready = Promise.withResolvers<void>();
    let extra: ExtraSessionWindow | undefined;
    const settle = () => ready.reject(Error('session_window_unavailable'));
    root = createDesktopRoot(windowsBackend, {
      caller: localCaller,
      closed() {
        if (!extra) return;
        settle();
        extraWindows.delete(extra);
        const retirement = extra.caller.close();
        retiringExtraCallers.add(retirement);
        void retirement.then(
          () => {
            retiringExtraCallers.delete(retirement);
          },
          () => {}, // Keep an unverified retirement visible to process shutdown.
        );
      },
      attached(result) {
        if (
          !result ||
          !('selection' in result) ||
          result.selection?.storeId !== selection.storeId ||
          result.selection.session.id !== selection.sessionId ||
          result.selection.session.deletedAt !== null ||
          result.selection.session.parentSessionId !== null
        ) {
          ready.reject(Error('session_window_unavailable'));
          return;
        }
        ready.resolve();
      },
    });
    extra = { ...root, caller: localCaller };
    extraWindows.add(extra);
    deadline.addEventListener('abort', settle, { once: true });
    const opened = extra;
    let closing = false;
    opened.window.on('close', (event) => {
      event.preventDefault();
      if (closing || quitting || preparingQuit || developmentReload || switchingService) return;
      closing = true;
      void opened.draftFlush.flush().then((saved) => {
        if (opened.window.isDestroyed()) return;
        if (saved) {
          opened.window.destroy();
          return;
        }
        opened.draftFlush.release();
        closing = false;
        dialog.showErrorBox(
          nativeText('draftSaveNotConfirmed'),
          nativeText('checkThatYourDraftWasSavedBeforeClosing'),
        );
      });
    });
    try {
      await Promise.all([root.load(), ready.promise]);
      check();
      if (root.window.isDestroyed()) throw Error('session_window_unavailable');
      root.window.show();
      root.window.focus();
      const state = localCaller.state();
      if (
        state.directory?.sessionSidebar?.entries.some(
          ({ sessionId, unread }) => selection.sessionId === sessionId && unread,
        )
      ) {
        void localCaller
          .invoke({
            method: 'session.sidebar.change',
            generation: state.generation,
            expectedStoreId: selection.storeId,
            sessionId: selection.sessionId,
            change: { kind: 'unread', unread: false },
          })
          .catch(() => {});
      }
    } finally {
      deadline.removeEventListener('abort', settle);
    }
  } catch {
    if (root && !root.window.isDestroyed()) root.window.destroy();
    else if (localCaller && !root) await localCaller.close().catch(() => {});
    else client.disposeNetwork();
    throw Error('session_window_unavailable');
  }
}

function createDesktopRoot(
  windowsBackend: ReturnType<typeof loadWindowsAccess> | undefined,
  secondary?: {
    caller: NativeCaller;
    attached: (result: NativeResult) => void;
    closed: () => void;
  },
) {
  const rendererPath = join(app.getAppPath(), 'index.html'),
    rendererUrl = development?.rendererUrl ?? pathToFileURL(rendererPath).href;
  const windowMaterial = selectWindowMaterial(process.platform, release(), !!windowsBackend);
  const windowOptions: BrowserWindowConstructorOptions = {
    title: 'Kite',
    ...(process.platform === 'win32' ? { icon: join(app.getAppPath(), 'app-icon.ico') } : {}),
    width: 1100,
    minWidth: 800,
    height: 780,
    ...(process.platform === 'darwin'
      ? { titleBarStyle: 'hiddenInset' as const, trafficLightPosition: { x: 13, y: 17 } }
      : {
          titleBarStyle: 'hidden' as const,
          titleBarOverlay: {
            color: '#00000000',
            symbolColor: nativeTheme.shouldUseDarkColors ? '#eeeeee' : '#222222',
            height: process.platform === 'win32' ? 40 : 32,
          },
        }),
    show: false,
    ...(windowMaterial === 'mica' ? { backgroundMaterial: 'mica' as const } : {}),
    ...(windowMaterial === 'vibrancy'
      ? { vibrancy: 'sidebar' as const, visualEffectState: 'active' as const }
      : {}),
    backgroundColor:
      windowMaterial === 'mica' || windowMaterial === 'vibrancy'
        ? '#00000000'
        : solidWindowColor(nativeTheme.shouldUseDarkColors),
    webPreferences: {
      preload: join(app.getAppPath(), 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  };
  const window = createNativeRootWindow(windowOptions);
  const currentWindow = () => (quitting || exitAllowed ? undefined : window);
  const ipcMain = window.webContents.ipc;
  const modalIpc = createNativeModalIpc(window.webContents);
  const currentCaller = () => (secondary ? secondary.caller : caller);
  const sendPreview = (frame: ComputerFrame) => {
    const scope = currentCaller()?.browserScope('presentation');
    if (
      !currentWindow() ||
      window.isDestroyed() ||
      !scope ||
      scope.storeId !== frame.storeId ||
      scope.sessionId !== frame.sessionId ||
      window.webContents.mainFrame.url.split('#')[0] !== rendererUrl
    )
      return false;
    if (frame.image || frame.issue) window.webContents.send('kite:computer-frame', frame);
    return true;
  };
  previewReceivers.add(sendPreview);
  window.once('closed', () => {
    previewReceivers.delete(sendPreview);
    if (!previewReceivers.size) computerPreview.close();
  });
  const openRootCaller = () => (secondary ? Promise.resolve(secondary.caller) : openCaller());
  try {
    const syncAcrylic =
      windowMaterial === 'acrylic' && windowsBackend
        ? attachWindowsAcrylic(
            window,
            windowsBackend.applyWindowAcrylic,
            () => nativeTheme.shouldUseDarkColors,
          )
        : undefined;
    const createModalView = (
      kind: 'global-dialog' | 'image-gallery' | 'preview-menu' | 'session-search' | 'settings',
    ) => {
      const view = new WebContentsView({
        webPreferences: {
          preload: join(app.getAppPath(), `${kind}-preload.cjs`),
          partition: `kite-${kind}-${randomUUID()}`,
          contextIsolation: true,
          sandbox: true,
          nodeIntegration: false,
          nodeIntegrationInSubFrames: false,
          webSecurity: true,
          webviewTag: false,
          devTools: false,
          navigateOnDragDrop: false,
          disableDialogs: true,
        },
      });
      if (kind !== 'global-dialog')
        bindNativeLanguage(
          view.webContents,
          new URL(kind + '.html', rendererUrl).href,
          kind === 'settings' ? 'settings' : 'viewer',
        );
      modalIpc.add(view.webContents);
      const session = view.webContents.session;
      session.on('will-download', (event) => event.preventDefault());
      session.setPermissionCheckHandler(() => false);
      session.setPermissionRequestHandler((_contents, _permission, complete) => complete(false));
      session.webRequest.onHeadersReceived((details, complete) =>
        complete({
          responseHeaders: {
            ...details.responseHeaders,
            'Content-Security-Policy': [desktopContentSecurityPolicy(development)],
          },
        }),
      );
      const base = new URL('.', rendererUrl);
      session.webRequest.onBeforeRequest((details, complete) => {
        let allowed = false;
        try {
          const target = new URL(details.url);
          allowed =
            (kind === 'image-gallery' && target.protocol === 'blob:') ||
            (base.protocol === 'file:'
              ? target.protocol === 'file:' && target.href.startsWith(base.href)
              : target.origin === base.origin ||
                (target.protocol === 'ws:' && target.host === base.host));
        } catch {}
        complete({ cancel: !allowed });
      });
      return view;
    };
    const globalDialog = createNativeGlobalDialogHost({
      window,
      ipcMain: modalIpc.ipc,
      url: new URL('global-dialog.html', rendererUrl).href,
      theme: () => (nativeTheme.shouldUseDarkColors ? 'dark' : 'light'),
      createView: () => createModalView('global-dialog'),
    });
    if (!secondary) globalDialogOwner = globalDialog;
    // In Windows dev each hidden surface starts another Chromium renderer.
    const prewarmModals = !(development && process.platform === 'win32');
    if (prewarmModals) globalDialog.prewarm();
    createNativeImageDisplayHost({
      window,
      ipcMain: modalIpc.ipc,
      rootUrl: rendererUrl,
    });
    const imageGallery = createNativeImageGalleryHost({
      window,
      ipcMain: modalIpc.ipc,
      rootUrl: rendererUrl,
      url: new URL('image-gallery.html', rendererUrl).href,
      theme: () => (nativeTheme.shouldUseDarkColors ? 'dark' : 'light'),
      createView: () => createModalView('image-gallery'),
    });
    if (!secondary) imageGalleryOwner = imageGallery;
    if (prewarmModals) imageGallery.prewarm();
    const sessionSearch = createNativeSessionSearchHost({
      window,
      ipcMain: modalIpc.ipc,
      rootUrl: rendererUrl,
      url: new URL('session-search.html', rendererUrl).href,
      theme: () => (nativeTheme.shouldUseDarkColors ? 'dark' : 'light'),
      createView: () => createModalView('session-search'),
      higherModalActive: () => globalDialog.active() || imageGallery.active(),
    });
    if (!secondary) sessionSearchOwner = sessionSearch;
    const settings = createNativeSettingsHost({
      prewarm: prewarmModals,
      window,
      ipcMain: modalIpc.ipc,
      rootUrl: rendererUrl,
      url: new URL('settings.html', rendererUrl).href,
      theme: () => (nativeTheme.shouldUseDarkColors ? 'dark' : 'light'),
      createView: () => createModalView('settings'),
      createWindow: () => createSettingsWindow(BaseWindow, nativeText('settings')),
      openRepository: (url) => {
        void openDesktopExternal(url).catch(() => {
          if (window && !window.isDestroyed())
            dialog.showErrorBox(
              nativeText('couldNotOpenLink'),
              nativeText('couldNotOpenTheBrowserCheckYourDefault'),
            );
        });
      },
      higherModalActive: () =>
        globalDialog.active() || imageGallery.active() || sessionSearch.active(),
    });
    if (!secondary) settingsOwner = settings;
    rootSettings.set(window, settings);
    previewApplicationIcons ??= readPreviewApplicationIcons(desktopApplicationHelpers);
    createNativePreviewMenuHost({
      window,
      ipcMain: modalIpc.ipc,
      rootUrl: rendererUrl,
      url: new URL('preview-menu.html', rendererUrl).href,
      theme: () => (nativeTheme.shouldUseDarkColors ? 'dark' : 'light'),
      createView: () => createModalView('preview-menu'),
      applicationIcons: previewApplicationIcons,
      higherModalActive: () =>
        globalDialog.active() || imageGallery.active() || sessionSearch.active(),
    });

    const rootContents = window.webContents;
    const refreshMenus: Array<() => void> = [];
    bindNativeLanguage(rootContents, rendererUrl, 'root', () => {
      for (const refresh of refreshMenus) refresh();
    });
    rootContents.on('before-input-event', (_event, input) => {
      // Keep the native View shortcuts when focus is outside the document.
      const previewZoom = ignoreOfficePreviewMenuShortcut(rootContents, input);
      const immersiveMenuKey = process.platform === 'win32' && (input.alt || input.key === 'F10');
      rootContents.setIgnoreMenuShortcuts(previewZoom || immersiveMenuKey);
    });
    if (process.platform === 'darwin') {
      registerMacSidebarMenu(window, (event) =>
        assertNativeSender(event, currentWindow(), rendererUrl),
      );
      const installWindowMenu = () =>
        Menu.setApplicationMenu(Menu.buildFromTemplate(nativeRootWindowMenu(window)));
      refreshMenus.push(() => {
        if (window.isFocused()) installWindowMenu();
      });
      if (!secondary) installWindowMenu();
      window.on('focus', installWindowMenu);
    }
    if (process.platform === 'win32') {
      if (!secondary) {
        tray = new Tray(join(app.getAppPath(), 'app-icon.ico'));
        tray.setToolTip('Kite');
        tray.on('double-click', showMainWindow);
        const updateTray = () =>
          tray?.setContextMenu(
            Menu.buildFromTemplate([
              { label: nativeText('openKite'), click: showMainWindow },
              { type: 'separator' },
              { label: nativeText('quit'), click: () => app.quit() },
            ]),
          );
        updateTray();
        refreshMenus.push(updateTray);
        app.setAboutPanelOptions({ applicationName: 'Kite', applicationVersion: app.getVersion() });
      }
      const menuOptions = {
        applicationEnabled: true,
        dispatch(action: import('../src/native-menu-bridge').NativeWindowMenuAction) {
          if (
            !quitting &&
            !globalDialog.active() &&
            !imageGallery.active() &&
            !sessionSearch.active() &&
            window &&
            !window.isDestroyed() &&
            window.webContents.mainFrame.url.split('#')[0] === rendererUrl
          )
            window.webContents.send(nativeWindowMenuActionChannel, action);
        },
      };
      // Retain native accelerators without adding a second row below the immersive titlebar.
      const updateMenu = () =>
        window.setMenu(Menu.buildFromTemplate(nativeWindowMenuTemplate(menuOptions)));
      updateMenu();
      refreshMenus.push(updateMenu);
      window.setMenuBarVisibility(false);
      window.webContents.on('before-input-event', (event, input) => {
        const action = nativeWindowMenuShortcut(input);
        if (action) {
          event.preventDefault();
          menuOptions.dispatch(action);
        }
      });
      registerNativeWindowMenuIpc({
        ipcMain,
        window: currentWindow,
        rendererUrl,
        platform: process.platform,
        showMenu(host, request) {
          const applicationMenu = Menu.buildFromTemplate(
            nativeWindowMenuTemplate({
              ...menuOptions,
              applicationEnabled:
                request.applicationEnabled &&
                !quitting &&
                !globalDialog.active() &&
                !imageGallery.active() &&
                !sessionSearch.active(),
            }),
          );
          const menu =
            request.menu === 'application'
              ? applicationMenu
              : applicationMenu.getMenuItemById(request.menu)!.submenu!;
          return new Promise<void>((resolve) =>
            menu.popup({
              window: host,
              x: request.x,
              y: request.y,
              callback: resolve,
            }),
          );
        },
      });
    } else if (process.platform !== 'darwin') window.removeMenu();
    const updateSystemBackground = () => {
      globalDialog.syncTheme();
      imageGallery.syncTheme();
      sessionSearch.syncTheme();
      settings.syncTheme();
      if (window && !window.isDestroyed()) {
        if (syncAcrylic) syncAcrylic();
        else
          window.setBackgroundColor(
            windowMaterial === 'none'
              ? solidWindowColor(nativeTheme.shouldUseDarkColors)
              : '#00000000',
          );
        if (process.platform !== 'darwin')
          window.setTitleBarOverlay({
            symbolColor: nativeTheme.shouldUseDarkColors ? '#eeeeee' : '#222222',
          });
      }
    };
    nativeTheme.on('updated', updateSystemBackground);
    let disposeRootIpc: (() => void) | undefined;
    window.once('closed', () => {
      nativeTheme.off('updated', updateSystemBackground);
      try {
        disposeRootIpc?.();
      } finally {
        secondary?.closed();
      }
    });
    registerNativeExternalLinks(window, rendererUrl, openDesktopExternal);
    window.webContents.on('will-attach-webview', (event) => event.preventDefault());
    window.webContents.on('will-navigate', (event, url) => {
      if (url.split('#')[0] !== rendererUrl) event.preventDefault();
    });
    window.webContents.on('did-start-navigation', (_event, _url, inPlace, mainFrame) => {
      if (mainFrame && !inPlace) currentCaller()?.detach();
    });
    window.webContents.on('render-process-gone', () => currentCaller()?.detach());
    if (!secondary) {
      window.webContents.session.setPermissionRequestHandler((_contents, _permission, complete) =>
        complete(false),
      );
      window.webContents.session.setPermissionCheckHandler(() => false);
      window.webContents.session.webRequest.onHeadersReceived((details, complete) => {
        if (details.url.startsWith('kite-office-preview:')) {
          complete({});
          return;
        }
        complete({
          responseHeaders: {
            ...details.responseHeaders,
            'Content-Security-Policy': [desktopContentSecurityPolicy(development, true)],
          },
        });
      });
    }
    registerNativeBrowserIpc({
      ipcMain,
      window,
      rendererUrl,
      // Renderer attachment opens the paired Service/channel lazily, after this
      // registration. Bind the existing Main owner rather than its future listener.
      automation: browserPages,
      visitedSiteIcons: () => currentCaller()?.visitedSiteIcons,
      browserResults: () => privateData?.browserResults,
      addressHistory: nativeBrowserHistory(join(app.getPath('userData'), 'browser-history')),
      addressSuggestions:
        windowsBackend?.addressSuggestions ??
        macosAddressPopup(
          app.getAppPath(),
          typeof __KITE_DESKTOP_MACOS_ADDRESS__ === 'undefined'
            ? null
            : __KITE_DESKTOP_MACOS_ADDRESS__,
        ),
      grantScope() {
        return currentCaller()?.browserScope('presentation');
      },
      selectedScope() {
        return currentCaller()?.browserScope('input');
      },
    });
    registerNativePlanModeIpc({
      ipcMain,
      window: currentWindow,
      rendererUrl,
      preferences: planModePreferences,
    });
    registerNativeThemeIpc({
      ipcMain,
      window: currentWindow,
      rendererUrl,
      setTheme(theme) {
        nativeTheme.themeSource = theme;
        updateSystemBackground();
      },
    });
    registerNativeFullPermissionDialogIpc({
      ipcMain,
      window: currentWindow,
      rendererUrl,
      async showDialog(parent, language, signal) {
        if (parent !== window || quitting || stoppingNativeProcess || exitAllowed) return false;
        return globalDialog.confirm({ kind: 'full-permission', language }, signal);
      },
    });
    registerNativeWindowIpc({
      ipcMain,
      window: currentWindow,
      rendererUrl,
      getAppearance: () => ({ backgroundMaterial: windowMaterial }),
      writeClipboardText: (text) => clipboard.writeText(text),
      writeClipboardImage(width, height, bgra) {
        const image = nativeImage.createFromBitmap(Buffer.from(bgra), { width, height });
        if (image.isEmpty()) throw Error('invalid_native_clipboard_image');
        const png = new Blob([Uint8Array.from(image.toPNG())], { type: 'image/png' });
        return clipboard.write([new ClipboardItem({ 'image/png': png })]);
      },
    });
    registerNativeStartupIpc({
      ipcMain,
      window: currentWindow,
      rendererUrl,
      report: () =>
        startupDiagnostic && !quitting ? formatServiceStartupReport(startupDiagnostic) : null,
      async pickPath(window) {
        const result = await dialog.showSaveDialog(window, {
          title: nativeText('saveStartupDiagnostics'),
          defaultPath: 'kite-startup-diagnostic.json',
          filters: [{ name: 'JSON', extensions: ['json'] }],
        });
        return result.canceled || !result.filePath ? null : result.filePath;
      },
      write: (path, report) =>
        writeFile(path, report, { encoding: 'utf8', flag: 'wx', mode: 0o600 }),
    });
    registerNativeTrajectoryFileIpc({
      ipcMain,
      window: currentWindow,
      rendererUrl,
      files: trajectoryFiles,
      async pickPath() {
        await openOfflineTrajectory();
        return null;
      },
      async exportSnapshot(request) {
        const host = await openRootCaller();
        await host.invoke({ method: 'state', generation: request.generation });
        const selected = await dialog.showSaveDialog(window!, {
          title: request.diagnostics
            ? nativeText('exportRedactedDiagnostics')
            : nativeText('exportTraceBundle'),
          ...(request.diagnostics
            ? {
                message: nativeText('includesEventOrderRelativeTimesToolTypesApprovals'),
              }
            : {}),
          defaultPath: request.diagnostics
            ? 'diagnostics.kite-trajectory'
            : 'trajectory.kite-trajectory',
          filters: [{ name: 'Kite trajectory', extensions: ['kite-trajectory'] }],
        });
        if (selected.canceled || !selected.filePath) return false;
        await host.exportTrajectory(
          request.generation,
          selected.filePath,
          request.snapshot,
          request.includeEvidence,
          request.diagnostics,
        );
        return true;
      },
    });
    const rootDraftFlush = createNativeDraftFlush({
      ipcMain,
      window: currentWindow,
      assertSender: (event) => assertNativeSender(event, currentWindow(), rendererUrl),
    });
    const previewFiles = {
      downloadsDirectory: () => app.getPath('downloads'),
      showItemInFolder: (path: string) => shell.showItemInFolder(path),
      openPath: openDesktopPath,
      openExternal: openDesktopExternal,
      async vscodeExecutable() {
        return (await app.getApplicationInfoForProtocol('vscode://')).path;
      },
    };
    const updatesEnabled = !!formalAssets && typeof __KITE_UPDATE_VERSION__ === 'string';
    if (updatesEnabled)
      ipcMain.handle(updateChannel, (event, action: unknown) => {
        assertNativeSender(event, currentWindow(), rendererUrl);
        if (secondary || !updater || preparingQuit) return { phase: 'idle' };
        return updater.handle(action);
      });
    const disposeNativeIpc = registerNativeIpc({
      ipcMain,
      window: currentWindow,
      rendererUrl,
      caller: openRootCaller,
      attached: secondary?.attached,
      openSessionWindow: (selection, check) => openSessionWindow(windowsBackend, selection, check),
      writeSessionMarkdown: (text) => clipboard.writeText(text),
      assertRequestAllowed(request) {
        if (quitting) throw Error('native_draining');
        if (
          preparingQuit &&
          ![
            'draft.read',
            'draft.write',
            'input.attachments.read',
            'input.attachments.write',
            'input.attachments.move',
            // Let local preparation finish while Root input is inert.
            // These bounded staging operations cannot submit a task or change selection.
            'input.images.begin',
            'input.images.append',
            'input.images.finish',
            'input.images.release',
            'input.files.begin',
            'input.files.append',
            'input.files.finish',
            'input.files.release',
          ].includes(request.method)
        )
          throw Error('native_draining');
      },
      openEditorUrl: openDesktopExternal,
      previewFiles,
      fileApplications: {
        icon: desktopApplicationIcon,
        reveal: previewFiles.showItemInFolder,
        openPath: openDesktopPath,
        openExternal: openDesktopExternal,
        vscodeExecutable: previewFiles.vscodeExecutable,
      },
      desktopWorktreeSettings(host, directory) {
        if (
          host !== currentCaller() ||
          quitting ||
          switchingService ||
          !paired?.desktopWorktreeSettings
        )
          throw Error('desktop_worktree_settings_unavailable');
        return paired.desktopWorktreeSettings(directory);
      },
      async pickDesktopWorktreeDirectory(host) {
        const owner = window;
        if (
          !owner ||
          owner.isDestroyed() ||
          !settings.active() ||
          host !== currentCaller() ||
          quitting ||
          switchingService ||
          !paired?.desktopWorktreeSettings
        )
          throw Error('desktop_worktree_settings_unavailable');
        const selected = await dialog.showOpenDialog(settings.owner() ?? owner, {
          title: nativeText('chooseWorktreeFolder'),
          properties: ['openDirectory'],
        });
        if (
          owner !== window ||
          host !== currentCaller() ||
          quitting ||
          switchingService ||
          !settings.active()
        )
          return;
        return !selected.canceled && selected.filePaths.length === 1
          ? selected.filePaths[0]
          : undefined;
      },
      ...(process.platform === 'win32'
        ? {
            vscodeExecutable: previewFiles.vscodeExecutable,
            desktopSandboxRoot: () =>
              formalAssets?.terminalRoot ?? dirname(activeAssets.serviceEntrypoint),
            desktopSandbox(host, enabled) {
              if (
                host !== currentCaller() ||
                quitting ||
                switchingService ||
                !paired?.desktopSandbox
              )
                throw Error('sandbox_guard_unavailable');
              return paired.desktopSandbox(enabled);
            },
            desktopShell(host, preference) {
              if (host !== currentCaller() || quitting || switchingService || !paired?.desktopShell)
                throw Error('desktop_shell_settings_unavailable');
              return paired.desktopShell(preference);
            },
          }
        : {}),
      async confirmLibraryRemoval(label) {
        if (quitting || stoppingNativeProcess || exitAllowed) return false;
        return globalDialog.confirm(
          { kind: 'library-removal', language: nativeDialogLanguage(), label },
          new AbortController().signal,
        );
      },
      async confirmStorage(kind, labels, treeScope) {
        if (quitting || stoppingNativeProcess || exitAllowed) return false;
        settings.focusConfirmation();
        return globalDialog.confirm(
          { kind, labels, language: nativeDialogLanguage() },
          new AbortController().signal,
          treeScope,
        );
      },
      async confirmArchiveDeletion(label) {
        if (quitting || stoppingNativeProcess || exitAllowed) return false;
        settings.focusConfirmation();
        return globalDialog.confirm(
          { kind: 'archive-deletion', language: nativeDialogLanguage(), label },
          new AbortController().signal,
        );
      },
      async confirmBranchDiscard(label) {
        if (quitting || stoppingNativeProcess || exitAllowed) return false;
        return globalDialog.confirm(
          { kind: 'branch-discard', language: nativeDialogLanguage(), label },
          new AbortController().signal,
        );
      },
      async confirmWorkspaceRemoval(label) {
        if (quitting || stoppingNativeProcess || exitAllowed) return false;
        return globalDialog.confirm(
          { kind: 'workspace-removal', language: nativeDialogLanguage(), label },
          new AbortController().signal,
        );
      },
      async confirmProviderRemoval(summary) {
        if (quitting || stoppingNativeProcess || exitAllowed) return false;
        settings.focusConfirmation();
        return globalDialog.confirm(
          { kind: 'provider-removal', language: nativeDialogLanguage(), ...summary },
          new AbortController().signal,
        );
      },
      async pickWorkspace(generation, host) {
        await host.invoke({ method: 'state', generation });
        const selected = await dialog.showOpenDialog(window!, { properties: ['openDirectory'] });
        if (selected.canceled || selected.filePaths.length !== 1) return;
        await host.invoke({ method: 'state', generation });
        const path = realpathSync(selected.filePaths[0]!);
        const id = randomUUID();
        const workspace = await host.registerWorkspace(generation, {
          id,
          rootUri: pathToFileURL(path).href,
          name: basename(path),
        });
        return { workspaceId: workspace.id };
      },
    });
    disposeRootIpc = () => {
      try {
        if (updatesEnabled) ipcMain.removeHandler(updateChannel);
        disposeNativeIpc();
      } finally {
        rootDraftFlush.close();
      }
    };
    const load = () => (development ? window.loadURL(rendererUrl) : window.loadFile(rendererPath));
    return {
      window,
      load,
      draftFlush: rootDraftFlush,
      dismissSurfaces() {
        sessionSearch.dismiss();
        settings.dismiss();
        globalDialog.dismiss();
        imageGallery.dismiss();
      },
    };
  } catch (error) {
    if (!window.isDestroyed()) window.destroy();
    throw error;
  }
}
void app
  .whenReady()
  .then(async () => {
    if (stoppingNativeProcess || exitAllowed) return;
    initializeNativeLanguage(app.getLocale?.() ?? Intl.DateTimeFormat().resolvedOptions().locale);
    if (initialTrajectoryPath) {
      await openOfflineTrajectory(initialTrajectoryPath);
      reportWindowsStartupPresented();
      if (windowsActivationPending) activateExistingWindowsInstance();
      return;
    }
    const windowsBackend =
      process.platform === 'win32' && windowsAsset ? loadWindowsAccess(windowsAsset) : undefined;
    if (windowsBackend) {
      const profile = selectProfile(
        assets.profile ?? {
          dataRoot: join(homedir(), '.kite-code', 'unified-agent'),
          profile: 'default',
        },
      );
      const admitted = await ensureDesktopProfilePermissions({
        dataRoot: profile.dataRoot,
        inspect: () => windowsBackend.profilePermissions(profile.dataRoot, profile.profile),
        show: (options) => {
          reportWindowsStartupPresented();
          return dialog.showMessageBox(options);
        },
        active: () => !stoppingNativeProcess && !exitAllowed,
      });
      if (!admitted) {
        reportDevelopmentStartup(Error('native_profile_permissions_cancelled'));
        stopNativeProcess(1);
        return;
      }
      if (stoppingNativeProcess || exitAllowed) return;
    }
    // Root-scoped handlers receive first. Any other frame/window keeps the
    // typed rejection and never gets dispatched to a live Caller.
    const rejectForeignRoot = () => ({ ok: false, code: 'native_sender_denied' });
    ipcMain.handle(nativeChannel, rejectForeignRoot);
    ipcMain.handle(nativeWindowAppearanceChannel, rejectForeignRoot);
    const root = createDesktopRoot(windowsBackend);
    window = root.window;
    draftFlush = root.draftFlush;
    window.on('close', (event) => {
      if (!exitAllowed) {
        event.preventDefault();
        window?.hide();
      }
    });
    const showReadyWindow = () => {
      mainWindowReady = true;
      reportWindowsStartupPresented();
      if (windowsActivationPending) activateExistingWindowsInstance();
      else if (!stoppingNativeProcess && !exitAllowed && window && !window.isDestroyed())
        window.show();
      if (!quitting && !stoppingNativeProcess && !exitAllowed) updateReady('window');
    };
    onNativeRootReady(window, showReadyWindow);
    await root.load();
    if (formalAssets && typeof __KITE_UPDATE_VERSION__ === 'string' && !quitting) {
      updater = createUpdateHost(
        __KITE_UPDATE_VERSION__,
        () => (quitting ? undefined : window),
        () => {
          if (preparingQuit || quitting) throw Error('native_draining');
          stopNativeProcess();
        },
      );
    }
    if (development) {
      try {
        await openCaller();
        reportDevelopmentStartup();
      } catch (error) {
        reportDevelopmentStartup(error);
      }
    }
  })
  .catch((error) => {
    if (development) {
      reportDevelopmentStartup(error);
      return;
    }
    if (quitting) {
      stopNativeProcess(1);
      return;
    }
    reportWindowsStartupPresented();
    const reason = error instanceof Error ? error.message : '';
    const code = /^[a-z][a-z0-9_]{0,80}$/u.test(reason) ? reason : 'native_startup_failed';
    dialog.showErrorBox(
      nativeText('kiteCouldNotStart'),
      `${nativeText('couldNotOpenTheDesktopWindow')}\n\n${nativeText('errorCode')}${code}`,
    );
    app.exit(1);
  });
function showMainWindow() {
  if (quitting || stoppingNativeProcess || exitAllowed || !window || window.isDestroyed()) return;
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
}
function activateExistingWindowsInstance() {
  if (quitting || preparingQuit || stoppingNativeProcess || exitAllowed) return;
  if (mainWindowReady) {
    windowsActivationPending = false;
    showMainWindow();
    return;
  }
  if (offlineTrajectory && !offlineTrajectory.window.isDestroyed()) {
    windowsActivationPending = false;
    const owner = offlineTrajectory;
    void owner.ready
      .then(() => {
        if (quitting || preparingQuit || stoppingNativeProcess || exitAllowed) return;
        const viewer = owner.window;
        if (viewer.isDestroyed()) return;
        if (viewer.isMinimized()) viewer.restore();
        viewer.show();
        viewer.focus();
      })
      .catch(() => {});
    return;
  }
  windowsActivationPending = true;
}
app.on('activate', showMainWindow);
app.on('window-all-closed', () => {
  if (!stoppingNativeProcess && !quitting) app.quit();
});
app.on('before-quit', (event) => {
  computerPreview.close();
  if (exitAllowed) return;
  event.preventDefault();
  stopNativeProcess();
});

function forceExit() {
  if (exitAllowed) return;
  exitAllowed = true;
  try {
    ownedPairedChild?.kill('SIGKILL');
  } finally {
    app.exit(1);
  }
}
