import type { IpcMainEvent, IpcMainInvokeEvent } from 'electron';
import {
  isNativeImageDisplayId,
  isNativeImageDisplayRequest,
  type NativeImageDisplayReply,
  nativeImageDisplayCancelChannel,
  nativeImageDisplayChannel,
} from '../src/native-image-display-bridge';
import { type ImageDisplayInput, renderImageDisplay } from './image-display-service';
import type { NativeModalIpc } from './native-modal-ipc';
import type { NativeRootWindow } from './native-root-window';

type DisplayEvent = IpcMainEvent | IpcMainInvokeEvent;
type DisplayHost = {
  accepts(event: DisplayEvent, token: unknown): boolean;
  render(
    event: IpcMainInvokeEvent,
    input: unknown,
    token: unknown,
  ): Promise<NativeImageDisplayReply>;
  cancel(event: IpcMainEvent, id: unknown, token: unknown): void;
};
const registries = new WeakMap<
  NativeModalIpc,
  { hosts: Set<DisplayHost>; cancel(event: IpcMainEvent, id: unknown, token: unknown): void }
>();
function register(ipc: NativeModalIpc, host: DisplayHost) {
  let registry = registries.get(ipc);
  if (!registry) {
    const hosts = new Set<DisplayHost>();
    const cancel = (event: IpcMainEvent, id: unknown, token: unknown) => {
      for (const current of hosts)
        if (current.accepts(event, token)) {
          current.cancel(event, id, token);
          return;
        }
    };
    registry = { hosts, cancel };
    registries.set(ipc, registry);
    ipc.handle(nativeImageDisplayChannel, (event, input, token) => {
      for (const current of hosts)
        if (current.accepts(event, token)) return current.render(event, input, token);
      return { ok: false, code: 'native_image_display_unavailable' };
    });
    ipc.on(nativeImageDisplayCancelChannel, cancel);
  }
  registry.hosts.add(host);
  return () => {
    registry.hosts.delete(host);
    if (registry.hosts.size) return;
    ipc.removeHandler(nativeImageDisplayChannel);
    ipc.off(nativeImageDisplayCancelChannel, registry.cancel);
    registries.delete(ipc);
  };
}

/** Decode submitted bytes from the conversation window's main frame. */
export function createNativeImageDisplayHost(options: {
  window: NativeRootWindow;
  rootUrl: string;
  ipcMain: NativeModalIpc;
  render?: typeof renderImageDisplay;
}) {
  const root = options.window.webContents;
  const requests = new Map<string, AbortController>();
  let disposed = false;
  const available = () => !disposed && !options.window.isDestroyed() && !root.isDestroyed();
  const accepts = (event: DisplayEvent, token: unknown) =>
    available() &&
    token === undefined &&
    event.sender === root &&
    event.senderFrame === root.mainFrame &&
    event.senderFrame?.url.split('#')[0] === options.rootUrl;
  const retire = () => {
    for (const controller of requests.values())
      controller.abort(Error('native_image_display_cancelled'));
    // Keep cancelled IDs owned until each decoder/queue entry confirms settlement.
  };
  const render = async (
    event: IpcMainInvokeEvent,
    input: unknown,
    token: unknown,
  ): Promise<NativeImageDisplayReply> => {
    if (!accepts(event, token)) return { ok: false, code: 'native_image_display_unavailable' };
    if (!isNativeImageDisplayRequest(input))
      return { ok: false, code: 'native_image_display_invalid' };
    if (requests.has(input.id)) return { ok: false, code: 'native_image_display_invalid' };
    if (requests.size >= 9) return { ok: false, code: 'native_image_display_queue_full' };
    const controller = new AbortController();
    const { signal } = controller;
    requests.set(input.id, controller);
    try {
      const request: ImageDisplayInput = {
        source: { bytes: input.bytes },
        mediaType: input.mediaType,
        edge: input.edge,
        ...(input.region === undefined ? {} : { region: input.region }),
        ...(input.animateGif ? { animateGif: true } : {}),
        signal,
      };
      const value = await (options.render ?? renderImageDisplay)(request);
      signal.throwIfAborted();
      if (!accepts(event, token)) throw Error('native_image_display_unavailable');
      return { ok: true, value };
    } catch (cause) {
      const code = cause instanceof Error ? cause.message : '';
      return {
        ok: false,
        code: /^native_image_display_(?:invalid|format_unsupported|source_too_large|dimensions_exceeded|queue_full|timeout|decode_failed|process_failed|output_invalid|unavailable|cancelled|exit_unconfirmed)$/.test(
          code,
        )
          ? code
          : 'native_image_display_decode_failed',
      };
    } finally {
      requests.delete(input.id);
    }
  };
  const cancel = (event: IpcMainEvent, id: unknown, token: unknown) => {
    if (accepts(event, token) && isNativeImageDisplayId(id))
      requests.get(id)?.abort(Error('native_image_display_cancelled'));
  };
  const navigation = (_event: unknown, _url: string, _inPlace: boolean, mainFrame: boolean) => {
    if (mainFrame) retire();
  };
  const unregister = register(options.ipcMain, { accepts, render, cancel });
  root.on('did-start-navigation', navigation);
  root.on('render-process-gone', retire);
  root.on('destroyed', retire);
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    retire();
    unregister();
    root.off('did-start-navigation', navigation);
    root.off('render-process-gone', retire);
    root.off('destroyed', retire);
    options.window.off('closed', dispose);
  };
  options.window.once('closed', dispose);
  return { dispose };
}
