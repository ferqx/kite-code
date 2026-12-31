import { contextBridge, ipcRenderer, webFrame, webUtils } from 'electron';
import { type UpdateState, updateChannel, updateEvent } from '../src/desktop-update-bridge';
import { inputFileReference } from '../src/input-file-reference';
import {
  decodeNativeEvent,
  type NativeBridge,
  type NativeFullPermissionConfirmationReply,
  type NativeReply,
  type NativeRequest,
  type NativeStartupBridge,
  type NativeStartupReply,
  type NativeThemeBridge,
  type NativeWindowAppearanceReply,
  type NativeWindowBridge,
  nativeChannel,
  nativeClipboardChannel,
  nativeEventChannel,
  nativeFullPermissionConfirmationCancelChannel,
  nativeFullPermissionConfirmationChannel,
  nativeStartupDiagnosticSaveChannel,
  nativeStartupStatusChannel,
  nativeThemeChannel,
  nativeWindowAppearanceChannel,
  nativeWindowMaximizeChannel,
} from '../src/native-bridge';
import {
  isBrowserResult,
  isNativeBrowserDraft,
  isNativeBrowserDraftRestoreResult,
  isNativeBrowserHistory,
  isNativeBrowserMenuAction,
  isNativeBrowserRestoreResult,
  isNativeBrowserState,
  isNativeBrowserTaskFrame,
  type NativeBrowserBridge,
  type NativeBrowserReply,
  type NativeBrowserSuggestionsRequest,
  nativeBrowserChannel,
  nativeBrowserEventChannel,
  nativeBrowserHistoryChannel,
  nativeBrowserLayoutChannel,
  nativeBrowserMenuCancelChannel,
  nativeBrowserMenuChannel,
  nativeBrowserPresentationChannel,
  nativeBrowserResultChannel,
  nativeBrowserSuggestionsChannel,
  nativeBrowserTaskFrameChannel,
} from '../src/native-browser-bridge';
import {
  nativeDraftFlushChannel,
  nativeDraftFlushReadyChannel,
  nativeDraftFlushReplyChannel,
} from '../src/native-draft-flush-bridge';
import { nativeGlobalDialogActiveChannel } from '../src/native-global-dialog-bridge';
import {
  isNativeImageGalleryAction,
  isNativeImageGalleryPresentation,
  type NativeImageGalleryBridge,
  nativeImageGalleryActionChannel,
  nativeImageGalleryActiveChannel,
  nativeImageGalleryCloseChannel,
  nativeImageGalleryPresentChannel,
  nativeImageGallerySessionId,
} from '../src/native-image-gallery-bridge';
import {
  isNativeWindowMenuAction,
  type NativeWindowMenuBridge,
  nativeSidebarContextMenuChannel,
  nativeWindowMenuActionChannel,
  nativeWindowMenuChannel,
} from '../src/native-menu-bridge';
import {
  isNativeRecommendedModel,
  type NativeModelPreferenceBridge,
  type NativeModelPreferenceReply,
  nativeModelPreferenceChannel,
} from '../src/native-model-preference-bridge';
import {
  type NativePlanModeBridge,
  type NativePlanModeReply,
  nativePlanModeChannel,
} from '../src/native-plan-mode';
import {
  nativePreviewLayoutChannel,
  nativePreviewPresentationChannel,
  type OfficePreviewFrameClosed,
  officePreviewFrameClosedChannel,
  readNativePreviewLayoutReply,
} from '../src/native-preview-layout-bridge';
import {
  type PreviewMenuBridge,
  previewMenuActiveChannel,
  previewMenuCloseChannel,
  previewMenuOpenChannel,
} from '../src/native-preview-menu-bridge';
import {
  isNativeSessionSearchAction,
  isNativeSessionSearchPresentation,
  type NativeSessionSearchBridge,
  nativeSessionSearchActionChannel,
  nativeSessionSearchActiveChannel,
  nativeSessionSearchCloseChannel,
  nativeSessionSearchPresentChannel,
  nativeSessionSearchRequestId,
} from '../src/native-session-search-bridge';
import {
  isNativeSettingsAction,
  isNativeSettingsReply,
  isNativeSettingsState,
  type NativeSettingsBridge,
  nativeSettingsActionChannel,
  nativeSettingsActiveChannel,
  nativeSettingsCloseChannel,
  nativeSettingsId,
  nativeSettingsPresentChannel,
  nativeSettingsPresentedChannel,
  nativeSettingsPrewarmChannel,
  nativeSettingsReplyChannel,
  projectNativeSettingsReply,
  projectNativeSettingsState,
} from '../src/native-settings-bridge';
import {
  type NativeTrajectoryFileBridge,
  type NativeTrajectoryFileReply,
  nativeTrajectoryFileChannel,
} from '../src/native-trajectory-file-bridge';
import { nativeImageDisplayBridge } from './image-display-client';
import { connectNativeLanguage } from './native-language-preload';

type BrowserLayoutReply = NativeBrowserReply;
let modalRoot: HTMLElement | undefined;
let rootWasInert = false;
const activeModals = new Set<string>();
const setModalActive = (owner: string, active: unknown) => {
  if (typeof active !== 'boolean') return;
  if (active) activeModals.add(owner);
  else activeModals.delete(owner);
  active = activeModals.size > 0;
  if (active) {
    const root = document.getElementById('root');
    if (!root) return;
    if (root !== modalRoot) {
      modalRoot = root;
      rootWasInert = root.inert;
    }
    root.inert = true;
  } else if (modalRoot) {
    modalRoot.inert = rootWasInert;
    modalRoot = undefined;
  }
};
ipcRenderer.on(nativeGlobalDialogActiveChannel, (_event, active: unknown) =>
  setModalActive('confirmation', active),
);
ipcRenderer.on(nativeImageGalleryActiveChannel, (_event, active: unknown) =>
  setModalActive('image-gallery', active),
);
ipcRenderer.on(previewMenuActiveChannel, (_event, active: unknown) =>
  setModalActive('preview-menu', active),
);
ipcRenderer.on(nativeSessionSearchActiveChannel, (_event, active: unknown) =>
  setModalActive('session-search', active),
);
ipcRenderer.on(nativeSettingsActiveChannel, (_event, active: unknown) => {
  if (typeof active !== 'boolean') return;
  setModalActive('settings', active);
  if (!active) document.documentElement?.removeAttribute('data-native-settings-painted');
});
ipcRenderer.on(nativeSettingsPresentedChannel, () => {
  if (activeModals.has('settings'))
    document.documentElement?.setAttribute('data-native-settings-painted', '');
});
const nativeSettings: NativeSettingsBridge = {
  prewarm() {
    ipcRenderer.send(nativeSettingsPrewarmChannel);
  },
  present(state, opening) {
    const projected = projectNativeSettingsState(state);
    if (typeof opening !== 'boolean' || !isNativeSettingsState(projected))
      throw Error('invalid_native_settings_state');
    ipcRenderer.send(nativeSettingsPresentChannel, projected, opening);
  },
  close(instanceId) {
    if (!nativeSettingsId(instanceId)) throw Error('invalid_native_settings_request');
    ipcRenderer.send(nativeSettingsCloseChannel, instanceId);
  },
  watchActions(listener) {
    const receive = (_event: Electron.IpcRendererEvent, action: unknown) => {
      if (isNativeSettingsAction(action)) listener(action);
    };
    ipcRenderer.on(nativeSettingsActionChannel, receive);
    return () => ipcRenderer.off(nativeSettingsActionChannel, receive);
  },
  reply(instanceId, requestId, result) {
    if (!nativeSettingsId(instanceId) || !nativeSettingsId(requestId))
      throw Error('invalid_native_settings_request');
    const projected = projectNativeSettingsReply(result);
    ipcRenderer.send(
      nativeSettingsReplyChannel,
      instanceId,
      requestId,
      isNativeSettingsReply(projected)
        ? projected
        : { ok: false, code: 'invalid_native_settings_reply' },
    );
  },
};
contextBridge.exposeInMainWorld('kiteNativeSettings', nativeSettings);
const sessionSearch: NativeSessionSearchBridge = {
  present(state, opening) {
    if (typeof opening !== 'boolean' || !isNativeSessionSearchPresentation(state))
      throw Error('invalid_session_search_state');
    ipcRenderer.send(nativeSessionSearchPresentChannel, state, opening);
  },
  close(requestId) {
    if (!nativeSessionSearchRequestId(requestId)) throw Error('invalid_session_search_request');
    ipcRenderer.send(nativeSessionSearchCloseChannel, requestId);
  },
  watchActions(listener) {
    const receive = (_event: Electron.IpcRendererEvent, action: unknown) => {
      if (isNativeSessionSearchAction(action)) listener(action);
    };
    ipcRenderer.on(nativeSessionSearchActionChannel, receive);
    return () => ipcRenderer.off(nativeSessionSearchActionChannel, receive);
  },
};
contextBridge.exposeInMainWorld('kiteNativeSessionSearch', sessionSearch);
const imageGallery: NativeImageGalleryBridge = {
  present(state) {
    if (!isNativeImageGalleryPresentation(state)) throw Error('invalid_image_gallery_state');
    ipcRenderer.send(nativeImageGalleryPresentChannel, state);
  },
  close(sessionId) {
    if (!nativeImageGallerySessionId(sessionId)) throw Error('invalid_image_gallery_session');
    ipcRenderer.send(nativeImageGalleryCloseChannel, sessionId);
  },
  watchActions(listener) {
    const receive = (_event: Electron.IpcRendererEvent, action: unknown) => {
      if (isNativeImageGalleryAction(action)) listener(action);
    };
    ipcRenderer.on(nativeImageGalleryActionChannel, receive);
    return () => ipcRenderer.off(nativeImageGalleryActionChannel, receive);
  },
};
contextBridge.exposeInMainWorld('kiteNativeImageGallery', imageGallery);
const previewMenu: PreviewMenuBridge = {
  open: (menu) => ipcRenderer.invoke(previewMenuOpenChannel, menu),
  close: (id) => ipcRenderer.send(previewMenuCloseChannel, id),
};
contextBridge.exposeInMainWorld('kitePreviewMenu', previewMenu);
contextBridge.exposeInMainWorld('kiteNativeImageDisplay', nativeImageDisplayBridge());
function readBrowserLayoutReply(reply: BrowserLayoutReply) {
  if (!reply.ok) throw Object.assign(Error(reply.code), { code: reply.code });
  if (reply.value !== null && !isNativeBrowserState(reply.value))
    throw Error('invalid_browser_state');
  return reply.value;
}

declare const __KITE_UPDATE_VERSION__: string | null;
const bridge: NativeBridge &
  NativeBrowserBridge &
  NativeThemeBridge &
  NativeModelPreferenceBridge &
  NativePlanModeBridge &
  NativeWindowBridge &
  NativeWindowMenuBridge &
  NativeStartupBridge = {
  sidebarPaging: true,
  watchUpdate(listener) {
    if (typeof __KITE_UPDATE_VERSION__ !== 'string') return () => {};
    let initial = true;
    const receive = (_: Electron.IpcRendererEvent, state: UpdateState) => {
      initial = false;
      listener(state);
    };
    ipcRenderer.on(updateEvent, receive);
    void ipcRenderer
      .invoke(updateChannel, 'read')
      .then((state) => {
        if (initial) listener(state);
      })
      .catch(() => {});
    return () => {
      initial = false;
      ipcRenderer.removeListener(updateEvent, receive);
    };
  },
  updateKite: () => ipcRenderer.invoke(updateChannel, 'activate'),
  onComputerFrame(listener) {
    const receive = (
      _event: Electron.IpcRendererEvent,
      frame: import('../src/native-bridge').ComputerFrame,
    ) => listener(frame);
    ipcRenderer.on('kite:computer-frame', receive);
    return () => {
      ipcRenderer.off('kite:computer-frame', receive);
    };
  },
  registerDraftFlush(listener, onStateChange) {
    const notifyState = (value: boolean) => {
      try {
        onStateChange?.(value);
      } catch {
        // Presentation observers cannot block draft persistence or cancellation.
      }
    };
    let active = true;
    let pending: string | undefined;
    const receive = (_event: unknown, nonce: unknown) => {
      if (active && nonce === null) {
        // Retire this attempt, not its unsettled save promise. A later quit gets a fresh nonce.
        pending = undefined;
        setModalActive('draft-flush', false);
        notifyState(false);
        return;
      }
      if (!active || pending || typeof nonce !== 'string' || !/^[a-f0-9-]{36}$/.test(nonce)) return;
      pending = nonce;
      setModalActive('draft-flush', true);
      notifyState(true);
      void Promise.resolve()
        .then(listener)
        .then(
          () => {
            if (active && pending === nonce)
              ipcRenderer.send(nativeDraftFlushReplyChannel, { nonce, saved: true });
          },
          () => {
            if (active && pending === nonce)
              ipcRenderer.send(nativeDraftFlushReplyChannel, { nonce, saved: false });
          },
        )
        .finally(() => {
          if (pending === nonce) pending = undefined;
        });
    };
    ipcRenderer.on(nativeDraftFlushChannel, receive);
    ipcRenderer.send(nativeDraftFlushReadyChannel, true);
    return () => {
      active = false;
      setModalActive('draft-flush', false);
      notifyState(false);
      ipcRenderer.off(nativeDraftFlushChannel, receive);
      ipcRenderer.send(nativeDraftFlushReadyChannel, false);
    };
  },
  trajectoryFiles: Object.freeze<NativeTrajectoryFileBridge>({
    async request(input) {
      const reply = (await ipcRenderer.invoke(
        nativeTrajectoryFileChannel,
        structuredClone(input),
      )) as NativeTrajectoryFileReply;
      if (!reply || typeof reply !== 'object' || typeof reply.ok !== 'boolean')
        throw Error('invalid_native_reply');
      if (!reply.ok) throw Object.assign(Error(reply.code), { code: reply.code });
      return reply.value;
    },
  }),
  ...((process.platform === 'win32' || process.platform === 'darwin') && {
    async browserSuggestions(request: NativeBrowserSuggestionsRequest) {
      const result: unknown = await ipcRenderer.invoke(nativeBrowserSuggestionsChannel, request);
      if (result === null || result === 'unavailable') return result;
      if (
        'entries' in request &&
        typeof result === 'number' &&
        Number.isInteger(result) &&
        result >= 0 &&
        result < request.entries.length
      )
        return result;
      throw Error('invalid_browser_suggestion');
    },
  }),
  async browserHistory() {
    const history: unknown = await ipcRenderer.invoke(nativeBrowserHistoryChannel);
    if (!isNativeBrowserHistory(history)) throw Error('invalid_browser_history');
    return history;
  },
  async browserResult(key, source) {
    const result: unknown = await ipcRenderer.invoke(nativeBrowserResultChannel, key, source);
    if (result === null || isBrowserResult(result)) return result;
    throw Error('invalid_browser_result');
  },
  async browserTaskFrame(request) {
    const frame: unknown = await ipcRenderer.invoke(nativeBrowserTaskFrameChannel, request);
    if (frame === null || isNativeBrowserTaskFrame(frame)) return frame;
    throw Error('invalid_browser_task_frame');
  },
  async browserRequest(input) {
    const reply = (await ipcRenderer.invoke(nativeBrowserChannel, input)) as NativeBrowserReply;
    if (!reply.ok) throw Object.assign(Error(reply.code), { code: reply.code });
    if (reply.value !== null && !isNativeBrowserState(reply.value))
      throw Error('invalid_browser_state');
    return reply.value;
  },
  presentPreviewLayout(input) {
    readNativePreviewLayoutReply(ipcRenderer.sendSync(nativePreviewLayoutChannel, input), input);
  },
  async presentPreviewLayoutAsync(input) {
    return readNativePreviewLayoutReply(
      await ipcRenderer.invoke(nativePreviewLayoutChannel, input),
      input,
    );
  },
  subscribePreviewPresentation(listener) {
    const receive = (_event: unknown, value: unknown) => {
      if (value === true) listener();
      else if (
        value &&
        typeof value === 'object' &&
        'previewId' in value &&
        'generation' in value
      ) {
        const { previewId, generation } = value;
        if (
          typeof previewId === 'string' &&
          /^[A-Za-z0-9_-]{1,128}$/.test(previewId) &&
          typeof generation === 'number' &&
          Number.isSafeInteger(generation) &&
          generation >= 0
        )
          listener({ previewId, generation });
      }
    };
    ipcRenderer.on(nativePreviewPresentationChannel, receive);
    return () => ipcRenderer.removeListener(nativePreviewPresentationChannel, receive);
  },
  subscribeOfficePreviewFrameClosed(listener) {
    const receive = (_event: Electron.IpcRendererEvent, state: OfficePreviewFrameClosed) =>
      listener(state);
    ipcRenderer.on(officePreviewFrameClosedChannel, receive);
    return () => ipcRenderer.off(officePreviewFrameClosedChannel, receive);
  },
  presentBrowserLayout(input) {
    return readBrowserLayoutReply(
      ipcRenderer.sendSync(nativeBrowserLayoutChannel, input) as BrowserLayoutReply,
    );
  },
  async presentBrowserLayoutAsync(input) {
    return readBrowserLayoutReply(
      (await ipcRenderer.invoke(nativeBrowserLayoutChannel, input)) as BrowserLayoutReply,
    );
  },
  watchBrowserPresentation(listener) {
    const receive = (_event: unknown, value: unknown) => {
      if (value === true) listener();
    };
    ipcRenderer.on(nativeBrowserPresentationChannel, receive);
    return () => ipcRenderer.removeListener(nativeBrowserPresentationChannel, receive);
  },
  async showBrowserMenu(input) {
    const action: unknown = await ipcRenderer.invoke(nativeBrowserMenuChannel, input);
    if (action !== null && !isNativeBrowserMenuAction(action)) throw Error('invalid_browser_menu');
    return action;
  },
  cancelBrowserMenu(requestId) {
    ipcRenderer.send(nativeBrowserMenuCancelChannel, requestId);
  },
  async restoreBrowser(scope) {
    const reply = (await ipcRenderer.invoke(nativeBrowserChannel, {
      action: 'restore',
      scope,
    })) as NativeBrowserReply;
    if (!reply.ok) throw Object.assign(Error(reply.code), { code: reply.code });
    if (!isNativeBrowserRestoreResult(reply.value)) throw Error('invalid_browser_restore');
    return reply.value;
  },
  async restoreBrowserDraft(draft) {
    if (!isNativeBrowserDraft(draft)) throw Error('invalid_browser_request');
    const reply = (await ipcRenderer.invoke(nativeBrowserChannel, {
      action: 'restoreDraft',
      draft,
    })) as NativeBrowserReply;
    if (!reply.ok) throw Object.assign(Error(reply.code), { code: reply.code });
    if (!isNativeBrowserDraftRestoreResult(reply.value)) throw Error('invalid_browser_restore');
    return reply.value;
  },
  watchBrowser(listener) {
    const receive = (_event: unknown, value: unknown) => {
      if (isNativeBrowserState(value)) listener(value);
    };
    ipcRenderer.on(nativeBrowserEventChannel, receive);
    return () => ipcRenderer.removeListener(nativeBrowserEventChannel, receive);
  },
  fileReferences(files) {
    if (!Array.isArray(files) || files.length > 128) throw Error('file_reference_unavailable');
    return files.map((file) => {
      const path = webUtils.getPathForFile(file);
      // Synthetic browser Files have bytes but no native path. Import those normally.
      return path ? inputFileReference(file.name, path) : { name: file.name, uri: '' };
    });
  },
  ...(process.platform === 'darwin' && {
    async showSidebarContextMenu(request) {
      const index: unknown = await ipcRenderer.invoke(nativeSidebarContextMenuChannel, request);
      if (index === null) return null;
      if (typeof index !== 'number' || !Number.isSafeInteger(index) || !request.items[index])
        throw Error('invalid_sidebar_context_menu');
      return index;
    },
  }),
  async showWindowMenu(request) {
    const reply = (await ipcRenderer.invoke(nativeWindowMenuChannel, request)) as NativeReply;
    if (!reply.ok) throw Object.assign(Error(reply.code), { code: reply.code });
  },
  watchWindowMenuAction(listener) {
    const receive = (_event: unknown, value: unknown) => {
      if (isNativeWindowMenuAction(value)) listener(value);
    };
    ipcRenderer.on(nativeWindowMenuActionChannel, receive);
    return () => ipcRenderer.removeListener(nativeWindowMenuActionChannel, receive);
  },
  async startupStatus() {
    const reply = (await ipcRenderer.invoke(nativeStartupStatusChannel)) as NativeStartupReply;
    if (!reply.ok) throw Object.assign(Error(reply.code), { code: reply.code });
    if (typeof reply.value === 'boolean') throw Error('invalid_native_startup_status');
    return reply.value;
  },
  async saveStartupDiagnostic() {
    const reply = (await ipcRenderer.invoke(
      nativeStartupDiagnosticSaveChannel,
    )) as NativeStartupReply;
    if (!reply.ok) throw Object.assign(Error(reply.code), { code: reply.code });
    if (typeof reply.value !== 'boolean') throw Error('invalid_native_startup_save_result');
    return reply.value;
  },
  async writeClipboardText(text) {
    const reply = (await ipcRenderer.invoke(nativeClipboardChannel, { text })) as NativeReply;
    if (!reply.ok) throw Object.assign(Error(reply.code), { code: reply.code });
  },
  async writeClipboardImage(width, height, bgra) {
    const reply = (await ipcRenderer.invoke(nativeClipboardChannel, {
      width,
      height,
      bgra,
    })) as NativeReply;
    if (!reply.ok) throw Object.assign(Error(reply.code), { code: reply.code });
  },
  getPageZoomFactor: () => webFrame.getZoomFactor(),
  async toggleWindowMaximize() {
    const reply = (await ipcRenderer.invoke(nativeWindowMaximizeChannel)) as NativeReply;
    if (!reply.ok) throw Object.assign(Error(reply.code), { code: reply.code });
  },
  async getWindowAppearance() {
    const reply = (await ipcRenderer.invoke(
      nativeWindowAppearanceChannel,
    )) as NativeWindowAppearanceReply;
    if (!reply.ok) throw Object.assign(Error(reply.code), { code: reply.code });
    if (!['mica', 'acrylic', 'vibrancy', 'none'].includes(reply.value?.backgroundMaterial))
      throw Error('invalid_native_window_appearance');
    return reply.value;
  },
  async confirmFullPermission(input) {
    const reply = (await ipcRenderer.invoke(
      nativeFullPermissionConfirmationChannel,
      input,
    )) as NativeFullPermissionConfirmationReply;
    if (!reply.ok) {
      if (reply.code === 'native_full_permission_confirmation_cancelled') return false;
      throw Object.assign(Error(reply.code), { code: reply.code });
    }
    if (typeof reply.value !== 'boolean') throw Error('invalid_native_confirmation_result');
    return reply.value;
  },
  cancelFullPermissionConfirmation(requestId) {
    ipcRenderer.send(nativeFullPermissionConfirmationCancelChannel, { requestId });
  },
  async setTheme(theme) {
    const reply = (await ipcRenderer.invoke(nativeThemeChannel, { theme })) as NativeReply;
    if (!reply.ok) throw Object.assign(Error(reply.code), { code: reply.code });
  },
  async readRecommendedModel(storeId) {
    const reply = (await ipcRenderer.invoke(nativeModelPreferenceChannel, {
      action: 'read',
      storeId,
    })) as NativeModelPreferenceReply;
    if (!reply.ok) throw Object.assign(Error(reply.code), { code: reply.code });
    if (reply.value !== null && !isNativeRecommendedModel(reply.value))
      throw Error('model_preference_invalid');
    return reply.value;
  },
  async readPlanMode(storeId, sessionId) {
    const reply = (await ipcRenderer.invoke(nativePlanModeChannel, {
      action: 'read',
      storeId,
      sessionId,
    })) as NativePlanModeReply;
    if (!reply.ok) throw Error(reply.code);
    return reply.active;
  },
  async rememberPlanMode(storeId, sessionId, active) {
    const reply = (await ipcRenderer.invoke(nativePlanModeChannel, {
      action: 'remember',
      storeId,
      sessionId,
      active,
    })) as NativePlanModeReply;
    if (!reply.ok) throw Error(reply.code);
  },
  async rememberRecommendedModel(storeId, choice) {
    if (!isNativeRecommendedModel(choice)) throw Error('model_preference_invalid');
    const reply = (await ipcRenderer.invoke(nativeModelPreferenceChannel, {
      action: 'remember',
      storeId,
      choice,
    })) as NativeModelPreferenceReply;
    if (!reply.ok) throw Object.assign(Error(reply.code), { code: reply.code });
  },
  async request(input: NativeRequest) {
    const reply = (await ipcRenderer.invoke(nativeChannel, input)) as NativeReply;
    if (!reply.ok) throw Object.assign(Error(reply.code), { code: reply.code });
    return reply.value;
  },
  watch(listener) {
    const receive = (_event: unknown, value: unknown) => {
      const event = decodeNativeEvent(value);
      if (event) listener(event);
    };
    ipcRenderer.on(nativeEventChannel, receive);
    return () => ipcRenderer.removeListener(nativeEventChannel, receive);
  },
};
contextBridge.exposeInMainWorld('kiteNative', Object.freeze(bridge));

connectNativeLanguage('root');
