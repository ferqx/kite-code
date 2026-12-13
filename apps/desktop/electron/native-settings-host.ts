import { randomUUID } from 'node:crypto';
import type { IpcMainEvent, IpcMainInvokeEvent, WebContentsView } from 'electron';
import { type NativeReply, nativeEventChannel } from '../src/native-bridge';
import { isNativeMarketRepositoryUrl } from '../src/native-market-repository-url';
import {
  isNativePluginDialog,
  isNativeSettingsIntent,
  isNativeSettingsRelease,
  isNativeSettingsReply,
  isNativeSettingsRequest,
  isNativeSettingsState,
  isProfilePluginRequest,
  matchesNativeSettingsPluginSession,
  type NativeSettingsAction,
  type NativeSettingsPluginSession,
  type NativeSettingsRequest,
  type NativeSettingsState,
  nativeSettingsActionChannel,
  nativeSettingsActiveChannel,
  nativeSettingsCloseChannel,
  nativeSettingsId,
  nativeSettingsOverlayEventChannel,
  nativeSettingsOverlayRequestChannel,
  nativeSettingsPresentChannel,
  nativeSettingsPresentedChannel,
  nativeSettingsPrewarmChannel,
  nativeSettingsReplyChannel,
  nativeSettingsStateChannel,
} from '../src/native-settings-bridge';
import type { NativePluginProgress } from '../src/plugin-bridge';
import { createNativeModalSurface } from './native-modal-surface';
import type { NativeRootWindow } from './native-root-window';

const unavailable = { ok: false, code: 'native_settings_unavailable' } as const;
const notDispatched = { ok: false, code: 'native_settings_not_dispatched' } as const;

/** This view owns hit testing only. Authority stays on the existing Root request route. */
export function createNativeSettingsHost(options: {
  window: NativeRootWindow;
  ipcMain: import('./native-modal-ipc').NativeModalIpc;
  rootUrl: string;
  url: string;
  createView: () => WebContentsView;
  theme: () => 'light' | 'dark';
  higherModalActive: () => boolean;
  onOpen?: () => void;
  openRepository?: (url: string) => void;
}) {
  const { window, ipcMain } = options;
  const root = window.webContents;
  let state: NativeSettingsState | null = null;
  let disposed = false;
  let closing = false;
  const pending = new Map<string, (result: NativeReply) => void>();
  const progressIds = new Map<string, string>();
  const send = () => {
    if (surface.isReady()) surface.send(nativeSettingsStateChannel, state);
  };
  const action = (value: NativeSettingsAction) => {
    if (!root.isDestroyed()) root.send(nativeSettingsActionChannel, value);
  };
  const pluginDialog = (value: NativeSettingsState) =>
    isNativePluginDialog(value.pluginRoute?.target);
  const presentation = (value: NativeSettingsState) =>
    pluginDialog(value) ? value : { ...value, theme: options.theme() };
  const finish = (
    type: 'retired' | 'unavailable' | 'browse-plugins' = 'retired',
    usePlugin?: NativeSettingsPluginSession,
  ) => {
    if (!state) return;
    const { instanceId } = state;
    state = null;
    closing = false;
    for (const settle of pending.values()) settle(unavailable);
    pending.clear();
    progressIds.clear();
    surface.setActive(false);
    send();
    action(usePlugin ? { instanceId, type: 'use-plugin', scope: usePlugin } : { instanceId, type });
  };
  const surface = createNativeModalSurface({
    ...options,
    priority: 40,
    activeChannel: nativeSettingsActiveChannel,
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
    if (args.length || !rootSender(event) || state || !surface.available()) return;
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
      return;
    }
    if (!opening) return;
    if (!surface.available() || options.higherModalActive() || state) {
      action({ instanceId: value.instanceId, type: 'unavailable' });
      return;
    }
    options.onOpen?.();
    state = presentation(value);
    // Reserve input before the overlay's first frame. Do not resize or hide underlying views.
    // Plugin triggers live in Root even when a browser view had native focus.
    surface.setActive(true, pluginDialog(value));
    void surface
      .prepare()
      .then(() => {
        if (state?.instanceId === value.instanceId) surface.present();
      })
      .catch(() => {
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
        root.send(nativeSettingsPresentedChannel);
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
    if (
      (intent.type === 'return-to-plugin-session' || intent.type === 'use-plugin') &&
      !matchesNativeSettingsPluginSession(intent.scope, state)
    )
      return;
    if (intent.type === 'use-plugin') {
      if (state.pluginRoute?.target.kind === 'connect') finish('retired', intent.scope);
      return;
    }
    if (intent.type === 'close' && pluginDialog(state)) {
      // Release Root's inert flag before its renderer tries to focus the original input.
      finish();
      return;
    }
    if (intent.type === 'browse-plugins') {
      // Release the native input reservation before the catalogue takes focus.
      finish('browse-plugins');
      return;
    }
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
      if ('progressId' in request && typeof request.progressId === 'string')
        progressIds.set(requestId, request.progressId);
      try {
        action({ instanceId: state!.instanceId, type: 'request', requestId, request });
      } catch {
        pending.delete(requestId);
        progressIds.delete(requestId);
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
    dispose,
    dismiss: () => finish(),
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
