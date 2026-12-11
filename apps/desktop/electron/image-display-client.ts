import { ipcRenderer } from 'electron';
import {
  isNativeImageDisplayId,
  isNativeImageDisplayRequest,
  isNativeImageDisplayResultForRequest,
  type NativeImageDisplayBridge,
  nativeImageDisplayCancelChannel,
  nativeImageDisplayChannel,
} from '../src/native-image-display-bridge';

export function nativeImageDisplayBridge(
  scope?: () => string | undefined,
): NativeImageDisplayBridge {
  return {
    async render(request) {
      if (!isNativeImageDisplayRequest(request)) throw Error('native_image_display_invalid');
      const token = scope?.();
      if (scope && !token) return { ok: false, code: 'native_image_display_unavailable' };
      const reply =
        token === undefined
          ? await ipcRenderer.invoke(nativeImageDisplayChannel, request)
          : await ipcRenderer.invoke(nativeImageDisplayChannel, request, token);
      if (
        reply?.ok === false &&
        typeof reply.code === 'string' &&
        /^native_image_display_[a-z_]+$/.test(reply.code)
      )
        return reply;
      if (reply?.ok !== true || !isNativeImageDisplayResultForRequest(reply.value, request))
        throw Error('native_image_display_output_invalid');
      return reply;
    },
    cancel(id) {
      const token = scope?.();
      if (!isNativeImageDisplayId(id)) return;
      if (token) ipcRenderer.send(nativeImageDisplayCancelChannel, id, token);
      else if (!scope) ipcRenderer.send(nativeImageDisplayCancelChannel, id);
    },
  };
}
