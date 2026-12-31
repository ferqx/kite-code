import { randomUUID } from 'node:crypto';
import type { IpcMainEvent, IpcMainInvokeEvent, WebContentsView } from 'electron';
import {
  type NativeReply,
  type NativeTreeRemovalStarted,
  nativeEventChannel,
} from '../src/native-bridge';
import { isNativeMarketRepositoryUrl } from '../src/native-market-repository-url';
import {
  isNativeSettingsIntent,
  isNativeSettingsRelease,
  isNativeSettingsReply,
  isNativeSettingsRequest,
  isNativeSettingsState,
  isProfilePluginRequest,
  type NativeSettingsAction,
  type NativeSettingsRequest,
  type NativeSettingsState,
  nativeSettingsActionChannel,
  nativeSettingsCloseChannel,
  nativeSettingsId,
  nativeSettingsOverlayEventChannel,
  nativeSettingsOverlayRequestChannel,
  nativeSettingsPresentChannel,
  nativeSettingsPrewarmChannel,
  nativeSettingsReplyChannel,
  nativeSettingsRequestCloseChannel,
  nativeSettingsStateChannel,
} from '../src/native-settings-bridge';
import type { NativePluginProgress } from '../src/plugin-bridge';
import { createNativeModalSurface } from './native-modal-surface';
import type { NativeRootWindow } from './native-root-window';

export function createSettingsWindow(Window: typeof import('electron').BaseWindow, title: string) {
  return new Window({
    title,
    show: false,
    autoHideMenuBar: true,
    width: 980,
    height: 740,
    minWidth: 480,
    minHeight: 400,
  });
}

const unavailable = { ok: false, code: 'native_settings_unavailable' } as const;
const notDispatched = { ok: false, code: 'native_settings_not_dispatched' } as const;

/** The independent window uses the same scoped Root request route. */
export function createNativeSettingsHost(options: {
  window: NativeRootWindow;
  ipcMain: import('./native-modal-ipc').NativeModalIpc;
  rootUrl: string;
  url: string;
  createView: () => WebContentsView;
  createWindow: () => import('electron').BaseWindow;
  theme: () => 'light' | 'dark';
  higherModalActive: () => boolean;
  prewarm?: boolean;
  onOpen?: () => void;
  openRepository?: (url: string) => void;
}) {
  const { window, ipcMain } = options;
  const root = window.webContents;
  let state: NativeSettingsState | null = null;
  let disposed = false;
  let closing = false;
  const pending = new Map<string, (result: NativeReply) => void>();
  const treeRequests = new Map<string, string[]>();
  const progressIds = new Map<string, string>();
  const send = () => {
    if (surface.isReady()) surface.send(nativeSettingsStateChannel, state);
  };
  const action = (value: NativeSettingsAction) => {
    if (!root.isDestroyed()) root.send(nativeSettingsActionChannel, value);
  };
  const presentation = (value: NativeSettingsState) => ({ ...value, theme: options.theme() });
  const finish = (type: 'retired' | 'unavailable' = 'retired') => {
    if (!state) return;
    const { instanceId } = state;
    state = null;
    closing = false;
    for (const settle of pending.values()) settle(unavailable);
    pending.clear();
    progressIds.clear();
    treeRequests.clear();
    surface.setActive(false);
    send();
    action({ instanceId, type });
  };
  const surface = createNativeModalSurface({
    ...options,
    requestClose: () => {
      if (state && !closing) surface.send(nativeSettingsRequestCloseChannel, state.instanceId);
    },
    unavailable: 'native_settings_unavailable',
    cancel: () => finish(),
    unavailableError: () => finish('unavailable'),
    retainOnHide: true,
    openLink: (url) => {
      if (state && !closing && !options.higherModalActive() && isNativeMarketRepositoryUrl(url))
        options.openRepository?.(url);
    },
  });
  const rootSender = (event: IpcMainEvent) =>
    !disposed &&
    !window.isDestroyed() &&
    !root.isDestroyed() &&
    event.sender === root &&
    event.senderFrame === root.mainFrame &&
    event.senderFrame?.url.split('#')[0] === options.rootUrl;
  const prewarm = (event: IpcMainEvent, ...args: unknown[]) => {
    if (
      options.prewarm === false ||
      args.length ||
      !rootSender(event) ||
      state ||
      !surface.available()
    )
      return;
    void surface.prepare().catch(() => {});
  };
  const present = (event: IpcMainEvent, value: unknown, opening: unknown) => {
    if (!rootSender(event) || typeof opening !== 'boolean' || !isNativeSettingsState(value)) return;
    if (state?.instanceId === value.instanceId && !closing) {
      if (value.generation !== state.generation || value.storeId !== state.storeId) {
        finish();
        return;
      }
      state = presentation(value);
      send();
      if (opening && surface.isReady()) surface.present();
      return;
    }
    if (!opening) return;
    if (!surface.available() || options.higherModalActive() || state) {
      action({ instanceId: value.instanceId, type: 'unavailable' });
      return;
    }
    options.onOpen?.();
    state = presentation(value);
    surface.setActive(true);
    void surface.prepare().catch(() => {
      if (state?.instanceId === value.instanceId) finish('unavailable');
    });
    send();
  };
  const rootClose = (event: IpcMainEvent, instanceId: unknown) => {
    if (rootSender(event) && nativeSettingsId(instanceId) && state?.instanceId === instanceId)
      finish();
  };
  const reply = (event: IpcMainEvent, instanceId: unknown, requestId: unknown, value: unknown) => {
    if (!rootSender(event) || state?.instanceId !== instanceId || !nativeSettingsId(requestId))
      return;
    const settle = pending.get(requestId);
    if (!settle) return;
    pending.delete(requestId);
    progressIds.delete(requestId);
    treeRequests.delete(requestId);
    settle(
      isNativeSettingsReply(value) ? value : { ok: false, code: 'invalid_native_settings_reply' },
    );
  };
  const overlayEvent = (event: IpcMainEvent, instanceId: unknown, intent: unknown) => {
    if (!surface.accepts(event)) return;
    if (instanceId === 'ready' && intent === undefined) {
      surface.initialized();
      send();
      return;
    }
    if (intent === 'presented') {
      if (
        surface.isReady() &&
        state &&
        state.instanceId === instanceId &&
        !closing &&
        !root.isDestroyed()
      )
        surface.present();
      return;
    }
    if (
      !surface.isReady() ||
      !state ||
      state.instanceId !== instanceId ||
      !isNativeSettingsIntent(intent) ||
      options.higherModalActive() ||
      closing
    )
      return;
    if (intent.type === 'close') closing = true;
    action({ ...intent, instanceId: state.instanceId });
  };
  function matchScope(request: NativeSettingsRequest, current: NativeSettingsState) {
    if (request.generation !== current.generation) return false;
    if ('expectedStoreId' in request && request.expectedStoreId !== current.storeId) return false;
    if (
      request.method.startsWith('settings.plugins.mcp.') &&
      (!('sessionId' in request) || request.sessionId !== current.pluginMcpSessionId)
    )
      return false;
    if (isProfilePluginRequest(request)) return true;
    if (request.method.startsWith('settings.plugins.'))
      return 'workspaceId' in request
        ? request.workspaceId === current.workspaceId
        : current.workspaceId === undefined;
    if (request.method === 'webSearch.settings.test')
      return request.sessionId === current.webSearchSessionId;
    return true;
  }
  const overlayRequest = (
    event: IpcMainInvokeEvent,
    instanceId: unknown,
    request: unknown,
  ): Promise<NativeReply> | NativeReply => {
    if (
      !surface.accepts(event) ||
      root.isDestroyed() ||
      !surface.isReady() ||
      !state ||
      instanceId !== state.instanceId ||
      !isNativeSettingsRequest(request) ||
      !matchScope(request, state) ||
      pending.size >= 64
    )
      return notDispatched;
    if ((closing || options.higherModalActive()) && !isNativeSettingsRelease(request))
      return notDispatched;
    const requestId = randomUUID();
    return new Promise((resolve) => {
      pending.set(requestId, resolve);
      if (request.method === 'settings.storage.deleteTrees')
        treeRequests.set(
          requestId,
          request.targets.map((t) => t.id),
        );
      if ('progressId' in request && typeof request.progressId === 'string')
        progressIds.set(requestId, request.progressId);
      try {
        action({ instanceId: state!.instanceId, type: 'request', requestId, request });
      } catch {
        pending.delete(requestId);
        progressIds.delete(requestId);
        treeRequests.delete(requestId);
        resolve(unavailable);
      }
    });
  };
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    finish();
    ipcMain.off(nativeSettingsPresentChannel, present);
    ipcMain.off(nativeSettingsPrewarmChannel, prewarm);
    ipcMain.off(nativeSettingsCloseChannel, rootClose);
    ipcMain.off(nativeSettingsReplyChannel, reply);
    ipcMain.off(nativeSettingsOverlayEventChannel, overlayEvent);
    ipcMain.removeHandler(nativeSettingsOverlayRequestChannel);
    window.off('closed', dispose);
    surface.dispose();
  };
  ipcMain.on(nativeSettingsPresentChannel, present);
  ipcMain.on(nativeSettingsPrewarmChannel, prewarm);
  ipcMain.on(nativeSettingsCloseChannel, rootClose);
  ipcMain.on(nativeSettingsReplyChannel, reply);
  ipcMain.on(nativeSettingsOverlayEventChannel, overlayEvent);
  ipcMain.handle(nativeSettingsOverlayRequestChannel, overlayRequest);
  window.once('closed', dispose);
  return {
    active: () => !!state,
    owner: surface.owner,
    focusConfirmation() {
      if (state && surface.owner()?.isFocused() && !window.isDestroyed()) {
        if (window.isMinimized()) window.restore();
        window.show();
      }
    },
    dispose,
    dismiss: () => finish(),
    treeRemovalStarted(event: NativeTreeRemovalStarted) {
      if (
        state &&
        !closing &&
        surface.isReady() &&
        event.generation === state.generation &&
        event.expectedStoreId === state.storeId &&
        [...treeRequests.values()].some((ids) => ids.includes(event.commandId))
      )
        surface.send(nativeEventChannel, event);
    },
    pluginProgress(event: NativePluginProgress) {
      if (
        !state ||
        closing ||
        !surface.isReady() ||
        event.generation !== state.generation ||
        event.expectedStoreId !== state.storeId ||
        event.workspaceId !== state.workspaceId ||
        ![...progressIds.values()].includes(event.progressId)
      )
        return;
      surface.send(nativeEventChannel, event);
    },
    syncTheme() {
      if (!state) return;
      state = { ...state, theme: options.theme() };
      send();
    },
  };
}
