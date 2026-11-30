import { contextBridge, ipcRenderer } from 'electron';
import { type NativeReply, type NativeRequest, nativeChannel } from '../src/native-bridge';
import {
  type NativePreviewLayoutRequest,
  nativePreviewLayoutChannel,
  nativePreviewPresentationChannel,
  type OfficePreviewFrameClosed,
  officePreviewFrameClosedChannel,
} from '../src/native-preview-layout-bridge';
import {
  type PreviewMenuBridge,
  previewMenuCloseChannel,
  previewMenuOpenChannel,
} from '../src/native-preview-menu-bridge';

contextBridge.exposeInMainWorld('kitePreviewMenu', {
  open: (menu) => ipcRenderer.invoke(previewMenuOpenChannel, menu),
  close: (id) => ipcRenderer.send(previewMenuCloseChannel, id),
} satisfies PreviewMenuBridge);

// Test-only entrypoint, never included in the application.
const localPreviewIds = new Set<string>();
contextBridge.exposeInMainWorld('readonlyFixture', {
  async request(request: NativeRequest) {
    if (request.method === 'localPreview.open') localPreviewIds.add(request.previewId);
    if (
      request.method === 'messageFile.open' ||
      request.method === 'input.file.preview' ||
      request.method.startsWith('localPreview.') ||
      ('previewId' in request && localPreviewIds.has(request.previewId))
    ) {
      const reply: NativeReply = await ipcRenderer.invoke(nativeChannel, request);
      if (!reply.ok) throw Error(reply.code);
      return reply.value;
    }
    try {
      return await ipcRenderer.invoke('readonly-fixture-request', request);
    } catch (error) {
      if (error instanceof Error && error.message.endsWith('Error: preview_format_unavailable'))
        throw Error('preview_format_unavailable');
      throw error;
    }
  },
  presentPreviewLayout: (request: NativePreviewLayoutRequest) => {
    const reply = ipcRenderer.sendSync(
      localPreviewIds.has(request.previewId)
        ? nativePreviewLayoutChannel
        : 'readonly-fixture-layout',
      request,
    );
    if (!reply.ok) throw Error(reply.code);
    return reply.value;
  },
  presentPreviewLayoutAsync: async (request: NativePreviewLayoutRequest) => {
    if (!localPreviewIds.has(request.previewId))
      return ipcRenderer.invoke('readonly-fixture-layout', request);
    const reply = await ipcRenderer.invoke(nativePreviewLayoutChannel, request);
    if (!reply.ok) throw Error(reply.code);
    return reply.value;
  },
  subscribePreviewPresentation: (receive: () => void) => {
    const listener = () => receive();
    ipcRenderer.on(nativePreviewPresentationChannel, listener);
    return () => ipcRenderer.off(nativePreviewPresentationChannel, listener);
  },
  subscribeOfficePreviewFrameClosed: (receive: (state: OfficePreviewFrameClosed) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, state: OfficePreviewFrameClosed) =>
      receive(state);
    ipcRenderer.on(officePreviewFrameClosedChannel, listener);
    return () => ipcRenderer.off(officePreviewFrameClosedChannel, listener);
  },
});
