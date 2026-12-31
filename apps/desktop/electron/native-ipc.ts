import { lstat, realpath } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { windowsSandboxGuard } from '@kite-ai/agent/jobs/shell';
import type { IpcMain, IpcMainInvokeEvent } from 'electron';
import { type DesktopEditor, isDesktopApplicationId } from '../src/file-changes-bridge';
import {
  type NativeReply,
  type NativeRequest,
  type NativeResult,
  type NativeShellPreference,
  type NativeShellSettingsFacts,
  type NativeStartupReply,
  type NativeThemePreference,
  type NativeWindowAppearance,
  type NativeWindowAppearanceReply,
  type NativeWorktreeSettingsFacts,
  nativeChannel,
  nativeClipboardChannel,
  nativeStartupDiagnosticSaveChannel,
  nativeStartupStatusChannel,
  nativeThemeChannel,
  nativeWindowAppearanceChannel,
  nativeWindowMaximizeChannel,
} from '../src/native-bridge';
import {
  isNativeRecommendedModel,
  type NativeModelPreferenceReply,
  nativeModelPreferenceChannel,
} from '../src/native-model-preference-bridge';
import { type NativePlanModeReply, nativePlanModeChannel } from '../src/native-plan-mode';
import {
  type NativePreviewLayoutReply,
  nativePreviewLayoutChannel,
  parseNativePreviewLayout,
} from '../src/native-preview-layout-bridge';
import { deleteArchivedChat } from './caller/archive';
import { type ConfirmStorage, manageStorage } from './caller/storage';
import { decodeNativeRequest, exact, record } from './decode-native-request';
import type { DesktopFileApplicationHost } from './desktop-file-applications';
import {
  operateUploadedPreviewCopy,
  type PreviewFileHost,
  savePreviewOriginal,
} from './file-preview-actions';
import { LocalFilePreview } from './local-file-preview';
import { LocalPreviewSubmissions, localPreviewRequestContent } from './local-preview-submit';
import type { nativeDisplayPreferences, nativeModelPreferences } from './model-preference';
import type { NativeCaller } from './native-caller';
import { responseBytes } from './native-request-fields';
import type { NativeRootWindow as BrowserWindow } from './native-root-window';
import { canOpenOutputInApp } from './output-files';
import type { NativeOutputPreview } from './output-preview';
import { deliverySlideSource } from './pptx-delivery-source';
import { saveStartupDiagnosticReport } from './startup-report';
import { NativeUploadedFilePreview } from './uploaded-file-preview';

export function assertNativeSender(
  event: IpcMainInvokeEvent,
  window: BrowserWindow | undefined,
  rendererUrl: string,
) {
  const frame = event.senderFrame;
  if (
    !window ||
    window.isDestroyed() ||
    event.sender !== window.webContents ||
    !frame ||
    frame !== event.sender.mainFrame
  )
    throw Error('native_sender_denied');
  let same = false;
  try {
    const actual = new URL(frame.url),
      expected = new URL(rendererUrl);
    same =
      actual.protocol === expected.protocol &&
      (actual.protocol === 'file:'
        ? fileURLToPath(actual) === fileURLToPath(expected)
        : actual.origin === expected.origin && actual.pathname === expected.pathname);
  } catch {
    /* Unparseable authority is denied. */
  }
  if (!same) throw Error('native_sender_denied');
}
/** Small non-secret client preferences, independent of renderer origin and Service state. */
export function registerNativeModelPreferenceIpc(options: {
  ipcMain: IpcMain;
  window: () => BrowserWindow | undefined;
  rendererUrl: string;
  preferences: () => ReturnType<typeof nativeModelPreferences>;
}) {
  options.ipcMain.handle(
    nativeModelPreferenceChannel,
    (event, payload: unknown): NativeModelPreferenceReply => {
      try {
        assertNativeSender(event, options.window(), options.rendererUrl);
        const input = record(payload);
        if (input.action === 'read') {
          exact(input, ['action', 'storeId']);
          if (typeof input.storeId !== 'string') throw Error('model_preference_invalid');
          return { ok: true, value: options.preferences().read(input.storeId) };
        }
        exact(input, ['action', 'storeId', 'choice']);
        if (
          input.action !== 'remember' ||
          typeof input.storeId !== 'string' ||
          !isNativeRecommendedModel(input.choice)
        )
          throw Error('model_preference_invalid');
        options.preferences().remember(input.storeId, input.choice);
        return { ok: true, value: null };
      } catch {
        return { ok: false, code: 'model_preference_unavailable' };
      }
    },
  );
  return () => options.ipcMain.removeHandler(nativeModelPreferenceChannel);
}

export function registerNativePlanModeIpc(options: {
  ipcMain: IpcMain;
  window: () => BrowserWindow | undefined;
  rendererUrl: string;
  preferences: () => ReturnType<typeof nativeDisplayPreferences<boolean>>;
}) {
  options.ipcMain.handle(nativePlanModeChannel, (event, payload: unknown): NativePlanModeReply => {
    try {
      assertNativeSender(event, options.window(), options.rendererUrl);
      const input = record(payload);
      const { action, storeId, sessionId, active } = input;
      const id = /^[A-Za-z0-9_.:/-]{1,128}$/;
      if (
        typeof storeId !== 'string' ||
        typeof sessionId !== 'string' ||
        !id.test(storeId) ||
        !id.test(sessionId)
      )
        throw Error('plan_mode_invalid');
      const key = JSON.stringify([storeId, sessionId]);
      if (action === 'read') {
        exact(input, ['action', 'storeId', 'sessionId']);
        return { ok: true, active: options.preferences().read(key) === true };
      }
      exact(input, ['action', 'storeId', 'sessionId', 'active']);
      if (action !== 'remember' || typeof active !== 'boolean') throw Error('plan_mode_invalid');
      options.preferences().remember(key, active);
      return { ok: true, active };
    } catch {
      return { ok: false, code: 'plan_mode_unavailable' };
    }
  });
  return () => options.ipcMain.removeHandler(nativePlanModeChannel);
}

/** Original window-only theme operation; it never opens the business caller. */
export function registerNativeThemeIpc(options: {
  ipcMain: IpcMain;
  window: () => BrowserWindow | undefined;
  rendererUrl: string;
  setTheme: (theme: NativeThemePreference) => void;
}) {
  options.ipcMain.handle(nativeThemeChannel, (event, payload: unknown): NativeReply => {
    try {
      assertNativeSender(event, options.window(), options.rendererUrl);
      const input = record(payload);
      exact(input, ['theme']);
      if (input.theme !== 'dark' && input.theme !== 'light' && input.theme !== 'system')
        throw Error('invalid_native_theme');
      options.setTheme(input.theme);
      return { ok: true, value: null };
    } catch (error) {
      const code = error instanceof Error ? error.message : '';
      return {
        ok: false,
        code: /^[a-z][a-z0-9_]{0,80}$/.test(code) ? code : 'native_theme_failed',
      };
    }
  });
  return () => options.ipcMain.removeHandler(nativeThemeChannel);
}

/** Retained native clipboard and zoom actions; these never open the Service caller. */
export function registerNativeWindowIpc(options: {
  ipcMain: IpcMain;
  window: () => BrowserWindow | undefined;
  rendererUrl: string;
  writeClipboardText: (text: string) => void | Promise<void>;
  writeClipboardImage: (width: number, height: number, bgra: Uint8Array) => void | Promise<void>;
  getAppearance: () => NativeWindowAppearance;
}) {
  options.ipcMain.handle(
    nativeWindowAppearanceChannel,
    (event, payload: unknown): NativeWindowAppearanceReply => {
      try {
        assertNativeSender(event, options.window(), options.rendererUrl);
        if (payload !== undefined) throw Error('invalid_native_request');
        return { ok: true, value: options.getAppearance() };
      } catch (error) {
        const code = error instanceof Error ? error.message : '';
        return {
          ok: false,
          code: /^[a-z][a-z0-9_]{0,80}$/.test(code) ? code : 'native_window_failed',
        };
      }
    },
  );
  options.ipcMain.handle(
    nativeClipboardChannel,
    async (event, payload: unknown): Promise<NativeReply> => {
      try {
        assertNativeSender(event, options.window(), options.rendererUrl);
        const input = record(payload);
        if (Object.hasOwn(input, 'bgra')) {
          // A bounded bitmap only. Never accept a path, document or screen rectangle.
          exact(input, ['width', 'height', 'bgra']);
          const { width, height, bgra } = input;
          if (
            typeof width !== 'number' ||
            !Number.isInteger(width) ||
            width < 1 ||
            width > 8192 ||
            typeof height !== 'number' ||
            !Number.isInteger(height) ||
            height < 1 ||
            height > 8192 ||
            width * height > 8 * 1024 * 1024 ||
            !(bgra instanceof Uint8Array) ||
            bgra.byteLength !== width * height * 4
          )
            throw Error('invalid_native_clipboard_image');
          await options.writeClipboardImage(width, height, bgra);
          return { ok: true, value: null };
        }
        exact(input, ['text']);
        if (typeof input.text !== 'string' || Buffer.byteLength(input.text, 'utf8') > 1048576)
          throw Error('invalid_native_clipboard_text');
        await options.writeClipboardText(input.text);
        return { ok: true, value: null };
      } catch (error) {
        const code = error instanceof Error ? error.message : '';
        return {
          ok: false,
          code: /^[a-z][a-z0-9_]{0,80}$/.test(code) ? code : 'native_clipboard_failed',
        };
      }
    },
  );
  options.ipcMain.handle(nativeWindowMaximizeChannel, (event, payload: unknown): NativeReply => {
    try {
      const window = options.window();
      assertNativeSender(event, window, options.rendererUrl);
      if (payload !== undefined) throw Error('invalid_native_request');
      if (window!.isMaximized()) window!.unmaximize();
      else window!.maximize();
      return { ok: true, value: null };
    } catch (error) {
      const code = error instanceof Error ? error.message : '';
      return {
        ok: false,
        code: /^[a-z][a-z0-9_]{0,80}$/.test(code) ? code : 'native_window_failed',
      };
    }
  });
  return () => {
    options.ipcMain.removeHandler(nativeClipboardChannel);
    options.ipcMain.removeHandler(nativeWindowMaximizeChannel);
    options.ipcMain.removeHandler(nativeWindowAppearanceChannel);
  };
}

/** Report content and destination remain Main-owned; no business caller is opened. */
export function registerNativeStartupIpc(options: {
  ipcMain: IpcMain;
  window: () => BrowserWindow | undefined;
  rendererUrl: string;
  report: () => string | null;
  pickPath: (window: BrowserWindow) => Promise<string | null>;
  write: (path: string, report: string) => Promise<void>;
}) {
  options.ipcMain.handle(
    nativeStartupStatusChannel,
    (event, payload: unknown): NativeStartupReply => {
      try {
        assertNativeSender(event, options.window(), options.rendererUrl);
        if (payload !== undefined) throw Error('invalid_native_request');
        return { ok: true, value: { diagnosticAvailable: options.report() !== null } };
      } catch {
        return { ok: false, code: 'native_startup_status_unavailable' };
      }
    },
  );
  options.ipcMain.handle(
    nativeStartupDiagnosticSaveChannel,
    async (event, payload: unknown): Promise<NativeStartupReply> => {
      try {
        const window = options.window();
        assertNativeSender(event, window, options.rendererUrl);
        if (payload !== undefined) throw Error('invalid_native_request');
        const report = options.report();
        const saved = await saveStartupDiagnosticReport(
          report,
          () => options.pickPath(window!),
          async (path, content) => {
            assertNativeSender(event, options.window(), options.rendererUrl);
            if (options.window() !== window || options.report() !== report)
              throw Error('native_startup_diagnostic_changed');
            await options.write(path, content);
          },
        );
        return { ok: true, value: saved };
      } catch {
        return { ok: false, code: 'native_startup_diagnostic_save_failed' };
      }
    },
  );
  return () => {
    options.ipcMain.removeHandler(nativeStartupStatusChannel);
    options.ipcMain.removeHandler(nativeStartupDiagnosticSaveChannel);
  };
}

// All workspace windows share a single Windows elevation request.
let sandboxRequest: Promise<number> | undefined;

export function registerNativeIpc(options: {
  ipcMain: IpcMain;
  window: () => BrowserWindow | undefined;
  rendererUrl: string;
  caller: () => Promise<NativeCaller>;
  openSessionWindow?: (
    selection: { storeId: string; sessionId: string },
    checkSource: () => void,
  ) => Promise<void>;
  attached?: (result: NativeResult) => void;
  writeSessionMarkdown?: (text: string) => void;
  assertRequestAllowed?: (request: NativeRequest) => void;
  confirmLibraryRemoval?: (label: string) => Promise<boolean>;
  confirmStorage?: ConfirmStorage;
  confirmArchiveDeletion?: (label: string) => Promise<boolean>;
  confirmBranchDiscard?: (label: string) => Promise<boolean>;
  confirmWorkspaceRemoval?: (label: string) => Promise<boolean>;
  confirmProviderRemoval?: (summary: { label: string; modelCount: number }) => Promise<boolean>;
  openEditor?: (editor: DesktopEditor, path: string, line?: number) => Promise<void>;
  fileApplications?: DesktopFileApplicationHost;
  openEditorUrl?: (url: string) => Promise<void>;
  previewFiles?: PreviewFileHost;
  vscodeExecutable?: () => Promise<string>;
  desktopSandboxRoot?: () => string;
  desktopSandbox?: (
    caller: NativeCaller,
    enabled?: boolean,
  ) => Promise<'ready' | 'offer' | 'hidden'>;
  desktopShell?: (
    caller: NativeCaller,
    preference?: NativeShellPreference,
  ) => Promise<NativeShellSettingsFacts>;
  desktopWorktreeSettings?: (
    caller: NativeCaller,
    directory?: string | null,
  ) => Promise<NativeWorktreeSettingsFacts>;
  pickDesktopWorktreeDirectory?: (caller: NativeCaller) => Promise<string | undefined>;
  pickWorkspace?: (
    generation: number,
    caller: NativeCaller,
  ) => Promise<undefined | { workspaceId: string }>;
}) {
  type PreviewOpen = Extract<
    NativeRequest,
    { method: 'localPreview.open' | 'outputs.preview.open' | 'outputs.office.preview' }
  >;
  let preview: NativeOutputPreview | undefined;
  let unwatchPreviewRoot: (() => void) | undefined;
  const openingPreviews = new Map<number, PreviewOpen>();
  const localFiles = new Map<string, LocalFilePreview | NativeUploadedFilePreview>();
  const restoredUploadLeases = new WeakSet<NativeUploadedFilePreview>();
  const verifyPreviewSource = (
    file: LocalFilePreview | NativeUploadedFilePreview,
    expectedSourceIdentity?: string,
  ) => {
    if (expectedSourceIdentity !== undefined && file.sourceIdentity !== expectedSourceIdentity) {
      file.release();
      throw Error('local_preview_changed');
    }
  };
  const registerLocalFile = (file: LocalFilePreview | NativeUploadedFilePreview) => {
    if (localFiles.size >= 32) {
      const oldest = localFiles.keys().next().value!;
      localFiles.get(oldest)?.release();
      localFiles.delete(oldest);
    }
    localFiles.set(file.id, file);
  };
  const localSubmissions = new LocalPreviewSubmissions<NativeResult>();
  const releaseLocalFiles = () => {
    for (const file of localFiles.values()) file.release();
    localFiles.clear();
    localSubmissions.clear();
  };
  const closePreview = () => {
    unwatchPreviewRoot?.();
    unwatchPreviewRoot = undefined;
    openingPreviews.clear();
    releaseLocalFiles();
    preview?.dispose();
    preview = undefined;
  };
  const checkPreviewOpening = (request: PreviewOpen) => {
    if (openingPreviews.get(request.generation) !== request) throw Error('preview_replaced');
  };
  const openPreview = async (
    caller: NativeCaller,
    request: PreviewOpen,
    input: Parameters<NativeOutputPreview['open']>[0],
  ) => {
    if (!preview) {
      const { NativeOutputPreview } = await import('./output-preview');
      checkPreviewOpening(request);
      preview = new NativeOutputPreview();
      const window = input.window;
      const root = window.webContents;
      const navigation = (_event: unknown, _url: string, inPlace: boolean, mainFrame: boolean) => {
        if (mainFrame && !inPlace) closePreview();
      };
      window.once('closed', closePreview);
      root.once('render-process-gone', closePreview);
      root.on('did-start-navigation', navigation);
      unwatchPreviewRoot = () => {
        window.off('closed', closePreview);
        if (root.isDestroyed()) return;
        root.off('render-process-gone', closePreview);
        root.off('did-start-navigation', navigation);
      };
    }
    checkPreviewOpening(request);
    input.check();
    openingPreviews.delete(request.generation);
    return preview.open({
      ...input,
      editInline: async (context, instruction, signal, turns, threadId, onCache) => {
        const scope = caller.messagePreviewScope(request.generation);
        const changes = await caller.client.editInline(
          {
            expectedStoreId: scope.storeId,
            sessionId: scope.sessionId,
            context,
            instruction,
            turns,
            threadId,
          },
          signal,
          onCache,
        );
        const now = caller.messagePreviewScope(request.generation);
        if (now.storeId !== scope.storeId || now.sessionId !== scope.sessionId)
          throw Error('preview_replaced');
        input.check();
        return changes;
      },
    });
  };

  const presentLayout = (event: IpcMainInvokeEvent, payload: unknown): NativePreviewLayoutReply => {
    try {
      assertNativeSender(event, options.window(), options.rendererUrl);
      const request = parseNativePreviewLayout(payload);
      if (!preview) throw Error('preview_replaced');
      preview.present(request);
      return { ok: true, value: { previewId: request.previewId, generation: request.generation } };
    } catch (error) {
      const code = error instanceof Error ? error.message : 'preview_layout_unavailable';
      return {
        ok: false,
        code: /^[a-z][a-z0-9_]{0,80}$/.test(code) ? code : 'preview_layout_unavailable',
      };
    }
  };
  const presentLayoutSync = (event: Electron.IpcMainEvent, payload: unknown) => {
    event.returnValue = presentLayout(event as unknown as IpcMainInvokeEvent, payload);
  };
  options.ipcMain.on?.(nativePreviewLayoutChannel, presentLayoutSync);
  options.ipcMain.handle(nativePreviewLayoutChannel, presentLayout);

  options.ipcMain.handle(nativeChannel, async (event, payload: unknown): Promise<NativeReply> => {
    let opening: PreviewOpen | undefined;
    let attaching = false;
    try {
      assertNativeSender(event, options.window(), options.rendererUrl);
      const request = decodeNativeRequest(payload);
      attaching = request.method === 'attach';
      options.assertRequestAllowed?.(request);
      if (request.method === 'outputs.preview.close') {
        if (openingPreviews.get(request.generation)?.previewId === request.previewId)
          openingPreviews.delete(request.generation);
        preview?.closeOwned(request.previewId, request.generation);
        return { ok: true, value: null };
      }
      if (
        request.method === 'localPreview.open' ||
        request.method === 'outputs.preview.open' ||
        request.method === 'outputs.office.preview'
      ) {
        // The renderer can close or replace this request while its file is still being admitted.
        opening = request;
        openingPreviews.set(request.generation, request);
      }
      const caller = await options.caller();
      options.assertRequestAllowed?.(request);
      // Recheck sender after startup/admission awaits; a replaced frame cannot submit work.
      assertNativeSender(event, options.window(), options.rendererUrl);
      if (opening) {
        caller.assertGeneration(opening.generation);
        checkPreviewOpening(opening);
      }
      if (
        request.method === 'select' ||
        request.method === 'attach' ||
        request.method === 'detach'
      ) {
        if (request.method !== 'attach') caller.assertGeneration(request.generation);
        // Recovery rereads an existing activation while a Run is taking over the conversation.
        if (request.method !== 'select' || caller.startsSelectionActivation(request)) {
          openingPreviews.clear();
          preview?.close();
          releaseLocalFiles();
        }
      }
      let value: NativeResult;
      const checkSender = () => {
        assertNativeSender(event, options.window(), options.rendererUrl);
        options.assertRequestAllowed?.(request);
      };
      if (request.method === 'session.window.open') {
        if (!options.openSessionWindow) throw Error('session_window_unavailable');
        const checkSource = () => {
          checkSender();
          caller.requireSidebarSession(request);
        };
        checkSource();
        await options.openSessionWindow(
          { storeId: request.expectedStoreId, sessionId: request.sessionId },
          checkSource,
        );
        return { ok: true, value: null };
      }
      const pickSavePath = async (name: string) => {
        const window = options.window();
        if (!window) throw Error('native_window_unavailable');
        const result = await (await import('electron')).dialog.showSaveDialog(window, {
          defaultPath: name.replace(/[\\/]/g, '_'),
        });
        return result.canceled ? undefined : result.filePath;
      };
      if (request.method === 'session.directory.copyMarkdown') {
        if (!options.writeSessionMarkdown) throw Error('native_host_operation_unavailable');
        await caller.copySessionMarkdown(request, checkSender, options.writeSessionMarkdown);
        value = null;
      } else if (request.method === 'localPreview.check') {
        caller.checkOutputGeneration(request.generation);
        const file = localFiles.get(request.handleId);
        if (!file) throw Error('local_preview_released');
        if (file instanceof LocalFilePreview) file.checkCanvas();
        else file.check();
        value = null;
      } else if (request.method === 'localPreview.openApplications') {
        if (!options.fileApplications) throw Error('file_applications_unavailable');
        caller.checkOutputGeneration(request.generation);
        const file = localFiles.get(request.handleId);
        if (!file) throw Error('local_preview_released');
        await file.verifyAccess();
        checkSender();
        const applications = await caller.listPreviewApplications(
          file.name,
          options.fileApplications,
        );
        checkSender();
        caller.checkOutputGeneration(request.generation);
        file.check();
        value = { kind: 'preview.applications', applications };
      } else if (request.method === 'localPreview.action') {
        const host = options.previewFiles;
        if (!host) throw Error('native_host_operation_unavailable');
        const check = () => {
          checkSender();
          caller.checkOutputGeneration(request.generation);
        };
        check();
        const file = localFiles.get(request.handleId);
        if (!file) throw Error('local_preview_released');
        const action = request.action;
        if (action === 'save') {
          await savePreviewOriginal(file, pickSavePath, check);
        } else if (action === 'github') {
          if (!(file instanceof LocalFilePreview)) throw Error('preview_github_unavailable');
          const url = await file.withOriginal((path) => caller.githubPreviewUrl(path));
          if (!url) throw Error('preview_github_unavailable');
          await file.withOriginal(async () => {
            check();
            await host.openExternal(url);
          });
        } else {
          if (action === 'default' && !canOpenOutputInApp(file.name))
            throw Error('output_open_in_app_unsupported');
          if (isDesktopApplicationId(action)) {
            await file.verifyAccess();
            check();
            await caller.checkPreviewApplication(action, file.name);
            check();
            file.check();
          }
          const perform = (path: string) =>
            caller.openPreviewApplication(action, path, host, () => {
              check();
              file.check();
            });
          if (file instanceof LocalFilePreview) await file.withOriginal(perform);
          else await operateUploadedPreviewCopy(file, host, perform);
        }
        value = null;
      } else if (request.method === 'localPreview.release') {
        caller.checkOutputGeneration(request.generation);
        localFiles.get(request.handleId)?.release();
        localFiles.delete(request.handleId);
        value = null;
      } else if (request.method === 'input.file.preview' && request.fileIndex !== undefined) {
        const original = caller.localInputFilePreview(request, request.fileIndex);
        const file = await LocalFilePreview.create(original.authorize, () => {
          assertNativeSender(event, options.window(), options.rendererUrl);
          original.check();
        });
        verifyPreviewSource(file, request.expectedSourceIdentity);
        registerLocalFile(file);
        value = {
          kind: 'input.file.preview',
          handleId: file.id,
          sourceIdentity: file.sourceIdentity,
          name: original.name,
          mediaType: file.mediaType,
          ...original.scope,
        };
      } else if (request.method === 'input.file.preview') {
        const { scope, preview: candidate } = caller.uploadedFilePreview(request);
        await candidate.verifyAccess();
        assertNativeSender(event, options.window(), options.rendererUrl);
        verifyPreviewSource(candidate, request.expectedSourceIdentity);
        if (request.expectedSourceIdentity !== undefined) restoredUploadLeases.add(candidate);
        // Restoration owns a new exact lease. A late cleanup from another
        // admission must not revoke this view's independently reacquired handle.
        let existing =
          request.expectedSourceIdentity === undefined
            ? [...localFiles.values()].find(
                (file) =>
                  file instanceof NativeUploadedFilePreview &&
                  !restoredUploadLeases.has(file) &&
                  file.key === candidate.key,
              )
            : undefined;
        if (existing) {
          try {
            existing.check();
          } catch {
            existing.release();
            localFiles.delete(existing.id);
            existing = undefined;
          }
        }
        const file = existing ?? candidate;
        if (!existing) registerLocalFile(file);
        value = {
          kind: 'input.file.preview',
          handleId: file.id,
          sourceIdentity: file.sourceIdentity,
          name: file.name,
          mediaType: file.mediaType,
          ...scope,
        };
      } else if (request.method === 'localPreview.open') {
        const file = localFiles.get(request.handleId);
        const window = options.window();
        if (!file || !window) throw Error('local_preview_unavailable');
        file.check();
        value = await openPreview(caller, request, {
          id: request.previewId,
          generation: request.generation,
          localHandleId: file.id,
          localSlides: file instanceof LocalFilePreview ? file : undefined,
          localEditRequests: file instanceof LocalFilePreview || file.supportsEditRequests,
          bounds: request.bounds,
          window,
          check: () => {
            assertNativeSender(event, options.window(), options.rendererUrl);
            caller.checkOutputGeneration(request.generation);
            if (file instanceof LocalFilePreview) file.checkCanvas();
            else file.check();
          },
          materialize: (path, signal) => file.materialize(path, signal),
          renderPdfPage: (page, signal) =>
            file instanceof NativeUploadedFilePreview
              ? file.renderPdf(page, signal)
              : file.renderPdf(page, signal, (bytes, hash, page, signal) =>
                  caller.renderLocalPreviewPdf(request.generation, bytes, hash, page, signal),
                ),
          verifyAccess: () =>
            (file instanceof LocalFilePreview
              ? file.verifyCanvasAccess()
              : file.verifyAccess()
            ).catch((error) => {
              file.release();
              throw error;
            }),
        });
      } else if (
        request.method === 'outputs.preview.open' ||
        request.method === 'outputs.office.preview'
      ) {
        const window = options.window();
        if (!window) throw Error('native_window_unavailable');
        await caller.admitOutputTarget(request.generation, request.target);
        checkPreviewOpening(request);
        const access = caller.outputTargetCheck(request.generation, request.target);
        const check = () => {
          assertNativeSender(event, options.window(), options.rendererUrl);
          access();
        };
        const edited =
          request.method === 'outputs.office.preview'
            ? await caller.officeRevision(request, () => {
                checkPreviewOpening(request);
                check();
              })
            : undefined;
        value = await openPreview(caller, request, {
          renderPdfPage: async (page, signal) => {
            check();
            const result = await caller.renderPreviewPdf(
              request.generation,
              request.target,
              page,
              signal,
            );
            check();
            return result;
          },
          id: request.previewId,
          generation: request.generation,
          target: request.target,
          bounds: request.bounds,
          deliverySlides: edited
            ? undefined
            : (hash, signal, destination) =>
                deliverySlideSource(
                  caller,
                  request.generation,
                  request.target,
                  hash,
                  signal,
                  check,
                  destination,
                ),
          ...(request.method === 'outputs.office.preview' && edited
            ? {
                initialControls: [
                  ...(edited.revision.snapshot.slideCount > 0
                    ? [
                        {
                          kind: 'slide' as const,
                          value: Math.min(
                            request.initialSlide ?? 1,
                            edited.revision.snapshot.slideCount,
                          ),
                        },
                      ]
                    : []),
                  { kind: 'zoom' as const, value: request.initialZoom ?? 'fit' },
                ],
              }
            : {}),
          window,
          check,
          materialize: async (path, signal) =>
            edited
              ? {
                  ...edited.summary,
                  ...(await edited.editor.materialize(
                    edited.snapshot.editorId,
                    edited.revision.snapshot.revision,
                    path,
                    check,
                  )),
                }
              : caller.materializeOutput(request.generation, request.target, path, check, signal),
        });
      } else if (request.method === 'outputs.office.save') {
        value = await caller.saveOfficeRevision(
          request,
          async (name) => {
            const window = options.window();
            if (!window) throw Error('native_window_unavailable');
            const result = await (await import('electron')).dialog.showSaveDialog(window, {
              defaultPath: name.replace(/[\\/]/g, '_'),
            });
            return result.canceled ? undefined : result.filePath;
          },
          () => assertNativeSender(event, options.window(), options.rendererUrl),
        );
      } else if (
        request.method === 'localPreview.interaction' ||
        request.method === 'localPreview.request.result' ||
        request.method === 'localPreview.submit'
      ) {
        caller.checkOutputGeneration(request.generation);
        const file = localFiles.get(request.handleId);
        if (!file || !preview) throw Error('local_preview_released');
        if (file instanceof NativeUploadedFilePreview) {
          if (request.method !== 'localPreview.interaction' && !file.supportsEditRequests)
            throw Error('local_preview_readonly');
          file.check();
        } else {
          await file.verifyCanvasAccess();
        }
        const interaction = await preview.readLocalInteraction(
          request.previewId,
          request.generation,
          request.handleId,
          request.method === 'localPreview.interaction' && request.consumeRequest !== false,
          request.method !== 'localPreview.interaction' || request.requireSourceHash === true,
        );
        if (request.method === 'localPreview.interaction') {
          if (interaction.inlineRequest?.draft) {
            if (!interaction.sourceHash) throw Error('local_preview_request_replaced');
            const source = await file.reference(interaction.sourceHash);
            if ('path' in source) interaction.inlineRequest.path = source.path;
          }
          value = { kind: 'localPreview.interaction', interaction };
        } else if (request.method === 'localPreview.request.result') {
          await preview.settleRequest(
            request.previewId,
            request.generation,
            request.requestId,
            request.outcome,
          );
          value = null;
        } else {
          const inline = interaction.inlineRequest;
          if (
            !inline ||
            inline.draft ||
            inline.requestId !== request.requestId ||
            !interaction.sourceHash ||
            inline.context.sourceHash !== interaction.sourceHash ||
            !inline.context.selection
          )
            throw Error('local_preview_request_replaced');
          const scope = caller.messagePreviewScope(request.generation);
          if (
            scope.sessionId !== request.sessionId ||
            scope.storeId !== request.intent.expectedStoreId
          )
            throw Error('local_preview_replaced');
          const source = await file.reference(interaction.sourceHash);
          const selection = inline.context.selection;
          const frozen = JSON.stringify(inline);
          const check = async () => {
            assertNativeSender(event, options.window(), options.rendererUrl);
            caller.checkOutputGeneration(request.generation);
            const current = await preview!.readLocalInteraction(
              request.previewId,
              request.generation,
              request.handleId,
              false,
            );
            if (
              JSON.stringify(current.inlineRequest) !== frozen ||
              current.sourceHash !== source.sourceHash
            )
              throw Error('local_preview_request_replaced');
            await file.reference(source.sourceHash);
          };
          value = await localSubmissions.run(
            JSON.stringify([
              request.generation,
              request.handleId,
              request.previewId,
              request.requestId,
            ]),
            request.intent.commandId,
            async () => {
              const image =
                selection.kind === 'pdf'
                  ? await preview!.readLocalPdfSelectionImage(
                      request.previewId,
                      request.generation,
                      request.handleId,
                      source.sourceHash,
                      selection,
                    )
                  : undefined;
              return caller.submitLocalPreview(
                request,
                localPreviewRequestContent(
                  inline.prompt,
                  {
                    name: source.name,
                    sourceHash: source.sourceHash,
                    path: 'path' in source ? source.path : undefined,
                  },
                  selection,
                  !!image,
                ),
                check,
                { image, upload: 'read' in source ? source : undefined },
              );
            },
          );
        }
      } else if (request.method === 'outputs.preview.frame.ready') {
        caller.checkOutputGeneration(request.generation);
        if (!preview) throw Error('preview_replaced');
        value = await preview.attachFrame(request.previewId, request.generation);
      } else if (request.method === 'outputs.preview.interaction') {
        caller.checkOutputGeneration(request.generation);
        if (!preview) throw Error('preview_replaced');
        const interaction = await preview.readInteraction(
          request.previewId,
          request.generation,
          request.consumeRequest !== false,
        );
        caller.checkOutputScope(request.generation, interaction.target);
        assertNativeSender(event, options.window(), options.rendererUrl);
        value = { kind: 'outputs.preview.interaction', interaction };
      } else if (request.method === 'outputs.preview.request.result') {
        caller.checkOutputGeneration(request.generation);
        if (!preview) throw Error('preview_replaced');
        const interaction = await preview.readInteraction(
          request.previewId,
          request.generation,
          false,
        );
        caller.checkOutputScope(request.generation, interaction.target);
        await preview.settleRequest(
          request.previewId,
          request.generation,
          request.requestId,
          request.outcome,
        );
        value = null;
      } else if (request.method === 'outputs.preview.control') {
        caller.checkOutputGeneration(request.generation);
        if (!preview) throw Error('preview_replaced');
        if (!preview.isLocal(request.previewId, request.generation)) {
          const interaction = await preview.readInteraction(
            request.previewId,
            request.generation,
            false,
          );
          caller.checkOutputScope(request.generation, interaction.target);
        }
        value =
          (await preview.control(request.previewId, request.generation, request.control)) ?? null;
      } else if (request.method === 'outputs.preview.bounds') {
        caller.checkOutputGeneration(request.generation);
        preview?.bounds(request.previewId, request.bounds);
        value = null;
      } else if (request.method === 'outputs.openApplications') {
        if (!options.fileApplications) throw Error('file_applications_unavailable');
        const file = await caller.admitOutputTarget(request.generation, request.target);
        const check = caller.outputTargetCheck(request.generation, request.target);
        checkSender();
        check();
        const applications = await caller.listPreviewApplications(
          file.summary.name,
          options.fileApplications,
        );
        checkSender();
        check();
        value = { kind: 'preview.applications', applications };
      } else if (
        request.method === 'outputs.reveal' ||
        request.method === 'outputs.openInApp' ||
        request.method === 'outputs.openWith'
      ) {
        const host = options.previewFiles;
        if (!host) throw Error('native_host_operation_unavailable');
        const action =
          request.method === 'outputs.openWith'
            ? request.action
            : request.method === 'outputs.reveal'
              ? 'reveal'
              : 'default';
        await caller.operateOutputCopy(request, host, action, checkSender);
        value = null;
      } else if (request.method === 'outputs.save' || request.method === 'outputs.library.save') {
        const { method, generation, target } = request;
        value = await caller.saveOutput({ method, generation, target }, pickSavePath, checkSender);
      } else if (request.method === 'outputs.library.remove') {
        if (!options.confirmLibraryRemoval) throw Error('native_host_operation_unavailable');
        value = await caller.removeLibraryOutput(
          request,
          options.confirmLibraryRemoval,
          checkSender,
        );
      } else if (request.method === 'settings.general.fileApplications.read') {
        if (!options.fileApplications) throw Error('file_applications_unavailable');
        value = await caller.listFileApplications(request.generation, options.fileApplications);
        checkSender();
      } else if (
        request.method === 'settings.general.sandbox.enable' ||
        request.method === 'settings.general.sandbox.read'
      ) {
        if (!options.desktopSandbox || process.platform !== 'win32')
          throw Error('desktop_shell_settings_unavailable');
        caller.assertGeneration(request.generation);
        checkSender();
        let enabled: boolean | undefined;
        if (request.method === 'settings.general.sandbox.enable') {
          if (!options.desktopSandboxRoot) throw Error('sandbox_guard_unavailable');
          sandboxRequest ??= windowsSandboxGuard('request', options.desktopSandboxRoot()).finally(
            () => {
              sandboxRequest = undefined;
            },
          );
          const code = await sandboxRequest;
          if (code !== 0 && code !== 3) throw Error('sandbox_guard_unavailable');
          enabled = code === 0;
        }
        checkSender();
        const status = await options.desktopSandbox(caller, enabled);
        checkSender();
        value = { kind: 'settings.general.sandbox', status };
      } else if (
        request.method === 'settings.general.shell.read' ||
        request.method === 'settings.general.shell.save'
      ) {
        if (!options.desktopShell) throw Error('desktop_shell_settings_unavailable');
        caller.assertGeneration(request.generation);
        value = await options.desktopShell(
          caller,
          request.method === 'settings.general.shell.save' ? request.preference : undefined,
        );
      } else if (
        request.method === 'settings.general.worktree.read' ||
        request.method === 'settings.general.worktree.save'
      ) {
        if (!options.desktopWorktreeSettings) throw Error('desktop_worktree_settings_unavailable');
        caller.assertGeneration(request.generation);
        value = await options.desktopWorktreeSettings(
          caller,
          request.method === 'settings.general.worktree.save' ? request.directory : undefined,
        );
      } else if (request.method === 'settings.general.worktree.pick') {
        if (!options.pickDesktopWorktreeDirectory)
          throw Error('desktop_worktree_settings_unavailable');
        caller.assertGeneration(request.generation);
        const directoryPath = await options.pickDesktopWorktreeDirectory(caller);
        assertNativeSender(event, options.window(), options.rendererUrl);
        caller.assertGeneration(request.generation);
        value = directoryPath ? { kind: 'settings.general.worktree.picked', directoryPath } : null;
      } else if (request.method === 'workspace.pick') {
        if (!options.pickWorkspace) throw Error('native_host_operation_unavailable');
        const picked = await options.pickWorkspace(request.generation, caller);
        value = picked ? { kind: 'workspace.picked', workspaceId: picked.workspaceId } : null;
      } else if (
        request.method === 'workspace.openFolder' ||
        request.method === 'workspace.openProjectFolder'
      ) {
        const host = options.previewFiles;
        if (!host) throw Error('native_host_operation_unavailable');
        const path = caller.workspaceFolderPath(request);
        const [folder, physicalPath] = await Promise.all([lstat(path), realpath(path)]).catch(
          () => {
            throw Error('workspace_folder_unavailable');
          },
        );
        checkSender();
        if (
          !folder.isDirectory() ||
          physicalPath !== path ||
          caller.workspaceFolderPath(request) !== path
        )
          throw Error('workspace_folder_unavailable');
        if (await host.openPath(path)) throw Error('workspace_folder_open_failed');
        value = null;
      } else if (request.method === 'conversation.switchBranch') {
        caller.assertGeneration(request.generation);
        value = await caller.conversation.selectBranch(
          request,
          async (label) => {
            checkSender();
            if (!options.confirmBranchDiscard) throw Error('native_host_operation_unavailable');
            return options.confirmBranchDiscard(label);
          },
          checkSender,
        );
      } else if (request.method === 'workspace.remove') {
        if (!options.confirmWorkspaceRemoval) throw Error('native_host_operation_unavailable');
        value = await caller.removeWorkspace(
          request.generation,
          request.workspaceId,
          async (label) => {
            const confirmed = await options.confirmWorkspaceRemoval!(label);
            assertNativeSender(event, options.window(), options.rendererUrl);
            return confirmed;
          },
        );
      } else if (
        request.method === 'settings.storage.trees' ||
        request.method === 'settings.storage.inspect' ||
        request.method === 'settings.storage.deleteTrees' ||
        request.method === 'settings.storage.deleteChats'
      ) {
        value = await manageStorage(caller, request, checkSender, options.confirmStorage);
      } else if (request.method === 'settings.archive.delete') {
        if (!options.confirmArchiveDeletion) throw Error('native_host_operation_unavailable');
        value = await deleteArchivedChat(caller, request, async (label) => {
          const confirmed = await options.confirmArchiveDeletion!(label);
          assertNativeSender(event, options.window(), options.rendererUrl);
          return confirmed;
        });
      } else if (request.method === 'settings.providers.remove.confirm') {
        if (!options.confirmProviderRemoval) throw Error('native_host_operation_unavailable');
        const summary = caller.providerRemovalSummary(request);
        const confirmed = await options.confirmProviderRemoval(summary);
        assertNativeSender(event, options.window(), options.rendererUrl);
        if (confirmed) caller.providerRemovalSummary(request, true);
        value = confirmed ? { kind: 'settings.providers.remove.confirmed' } : null;
      } else if (request.method === 'fileChanges.open' || request.method === 'messageFile.open') {
        const openInEditor = request.method === 'fileChanges.open' || request.line !== undefined;
        const vscodeExecutable =
          !options.fileApplications &&
          openInEditor &&
          request.editor === 'vscode' &&
          options.vscodeExecutable
            ? await options.vscodeExecutable().catch(() => undefined)
            : undefined;
        const perform = async (
          editor: DesktopEditor,
          target: string,
          line: number | undefined,
          checkTarget: () => void,
        ) => {
          const check = () => {
            checkSender();
            checkTarget();
          };
          try {
            check();
            if (options.openEditor) await options.openEditor(editor, target, line);
            else if (options.fileApplications)
              await caller.openFileApplication(
                editor,
                target,
                line,
                options.fileApplications,
                check,
              );
            else if (editor === 'vscode' || editor === 'zed' || editor === 'textedit')
              await caller.openEditor(
                editor,
                target,
                line,
                options.openEditorUrl
                  ? { openUrl: options.openEditorUrl, vscodeExecutable }
                  : undefined,
              );
            else throw Error('file_application_unavailable');
          } catch (error) {
            check();
            if (
              error instanceof Error &&
              (error.message === 'file_application_unavailable' ||
                error.message === 'file_application_target_unsupported')
            )
              throw error;
            throw Error('file_editor_open_failed');
          }
        };
        if (request.method === 'fileChanges.open') await caller.openChangedFile(request, perform);
        else if (openInEditor) await caller.openMessageFile(request, perform);
        else {
          const scope = caller.messagePreviewScope(request.generation, request);
          const check = () => {
            checkSender();
            const current = caller.messagePreviewScope(request.generation, request);
            if (current.storeId !== scope.storeId || current.sessionId !== scope.sessionId)
              throw Error('local_preview_replaced');
          };
          // Restoring an existing local tab must never trigger an external open.
          const delivery =
            caller.localFileReferences && !request.expectedSourceIdentity
              ? await caller.fileChanges.replyDelivery(request)
              : undefined;
          check();
          if (delivery) {
            value = { kind: 'messageFile.delivery', file: delivery };
          } else {
            const file = await LocalFilePreview.create(
              (consume) => caller.openMessageFile(request, async (_editor, path) => consume(path)),
              check,
            );
            verifyPreviewSource(file, request.expectedSourceIdentity);
            registerLocalFile(file);
            value = {
              kind: 'messageFile.preview',
              handleId: file.id,
              sourceIdentity: file.sourceIdentity,
              name: file.name,
              mediaType: file.mediaType,
              ...scope,
            };
          }
        }
        value ??= null;
      } else value = await caller.invoke(request);
      if (Buffer.byteLength(JSON.stringify(value)) > responseBytes)
        throw Error('native_response_too_large');
      if (request.method === 'attach' && options.attached) {
        checkSender();
        options.attached(value);
      }
      return { ok: true, value };
    } catch (error) {
      const code =
        error && typeof error === 'object' && 'code' in error
          ? String(error.code)
          : error instanceof Error
            ? error.message
            : '';
      if (attaching && (code === 'EACCES' || code === 'EPERM'))
        return { ok: false, code: 'startup_access_denied' };
      if (attaching && code === 'EBUSY') return { ok: false, code: 'startup_file_busy' };
      return {
        ok: false,
        code: /^[a-z][a-z0-9_]{0,80}$/.test(code) ? code : 'native_request_failed',
      };
    } finally {
      if (opening && openingPreviews.get(opening.generation) === opening)
        openingPreviews.delete(opening.generation);
    }
  });
  return () => {
    closePreview();
    options.ipcMain.removeHandler(nativeChannel);
    options.ipcMain.removeHandler(nativePreviewLayoutChannel);
    options.ipcMain.off?.(nativePreviewLayoutChannel, presentLayoutSync);
  };
}
export { decodeNativeRequest } from './decode-native-request';
