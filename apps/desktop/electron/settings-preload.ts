import { contextBridge, ipcRenderer } from 'electron';
import { decodeNativeEvent, nativeEventChannel } from '../src/native-bridge';
import {
  isNativeSettingsIntent,
  isNativeSettingsReply,
  isNativeSettingsRequest,
  isNativeSettingsState,
  type NativeSettingsOverlayBridge,
  nativeSettingsId,
  nativeSettingsOverlayEventChannel,
  nativeSettingsOverlayRequestChannel,
  nativeSettingsRequestCloseChannel,
  nativeSettingsStateChannel,
} from '../src/native-settings-bridge';
import { connectNativeLanguage } from './native-language-preload';

const bridge: NativeSettingsOverlayBridge = {
  watch(listener) {
    const receive = (_event: Electron.IpcRendererEvent, state: unknown) => {
      if (state === null || isNativeSettingsState(state)) listener(state);
    };
    ipcRenderer.on(nativeSettingsStateChannel, receive);
    return () => ipcRenderer.off(nativeSettingsStateChannel, receive);
  },
  watchProgress(listener) {
    const receive = (_event: Electron.IpcRendererEvent, value: unknown) => {
      const progress = decodeNativeEvent(value);
      if (
        progress?.kind === 'settings.plugins.progress' ||
        progress?.kind === 'settings.storage.removing'
      )
        listener(progress);
    };
    ipcRenderer.on(nativeEventChannel, receive);
    return () => ipcRenderer.off(nativeEventChannel, receive);
  },
  watchClose(instanceId, close) {
    const receive = (_event: Electron.IpcRendererEvent, id: unknown) => {
      if (nativeSettingsId(id) && id === instanceId) close();
    };
    ipcRenderer.on(nativeSettingsRequestCloseChannel, receive);
    return () => ipcRenderer.off(nativeSettingsRequestCloseChannel, receive);
  },
  ready() {
    ipcRenderer.send(nativeSettingsOverlayEventChannel, 'ready');
  },
  presented(instanceId) {
    if (!nativeSettingsId(instanceId)) throw Error('invalid_native_settings_presentation');
    ipcRenderer.send(nativeSettingsOverlayEventChannel, instanceId, 'presented');
  },
  async request(instanceId, request) {
    if (!nativeSettingsId(instanceId) || !isNativeSettingsRequest(request))
      throw Error('invalid_native_settings_request');
    const reply: unknown = await ipcRenderer.invoke(
      nativeSettingsOverlayRequestChannel,
      instanceId,
      request,
    );
    if (!isNativeSettingsReply(reply)) throw Error('invalid_native_settings_reply');
    if (!reply.ok) throw Object.assign(Error(reply.code), { code: reply.code });
    return reply.value;
  },
  action(instanceId, intent) {
    if (!nativeSettingsId(instanceId) || !isNativeSettingsIntent(intent))
      throw Error('invalid_native_settings_action');
    ipcRenderer.send(nativeSettingsOverlayEventChannel, instanceId, intent);
  },
};
contextBridge.exposeInMainWorld('kiteSettingsOverlay', bridge);

connectNativeLanguage('settings');
