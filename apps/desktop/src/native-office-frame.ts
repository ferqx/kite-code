import type { NativeBridge } from './native-bridge';
import {
  type OfficePreviewFrameClosed,
  officePreviewPointerEnterMessage,
} from './native-preview-layout-bridge';
import { officePreviewWheelDelta, officePreviewWheelMessage } from './office-preview-zoom';

const editedSlides = new Set<HTMLIFrameElement>();
export function confirmSlideLeave() {
  for (const frame of editedSlides) {
    if (!frame.isConnected) {
      editedSlides.delete(frame);
      continue;
    }
    const view = frame.ownerDocument.defaultView;
    if (
      !view?.confirm(
        frame.ownerDocument.documentElement.lang.startsWith('zh')
          ? 'PPT 有未保存的修改。确定要放弃修改并离开吗？'
          : 'Discard unsaved changes to this presentation and leave?',
      )
    )
      return false;
  }
  return true;
}

/** Mounts the Main-admitted URL inside the existing React viewport. */
export function createOfficePreviewFrame(
  host: HTMLElement,
  bridge: NativeBridge,
  generation: number,
  previewId: string,
  title: string,
  onUnavailable: (reason: NonNullable<OfficePreviewFrameClosed['reason']>) => void,
  refresh?: () => void,
) {
  let element: HTMLIFrameElement | undefined;
  let stopWaiting: (() => void) | undefined;
  const document = host.ownerDocument;
  const view = document.defaultView;
  const update = (formats: string[]) => {
    const frame = element;
    if (!refresh || !frame?.isConnected || frame.inert) return;
    for (const format of formats) {
      const { port1, port2 } = new MessageChannel();
      const timer = setTimeout(() => port1.close(), 1000);
      port1.onmessage = (event) => {
        clearTimeout(timer);
        port1.close();
        if (event.data === 'ready' && element === frame && frame.isConnected && !frame.inert)
          refresh();
      };
      frame.contentWindow?.postMessage('kite:refresh-' + format, '*', [port2]);
    }
  };
  if (import.meta.hot) import.meta.hot.on('kite:office-updated', update);
  const onFramePointerEnter = (event: MessageEvent) => {
    const frame = element;
    if (
      !frame?.isConnected ||
      frame.inert ||
      !event.isTrusted ||
      event.origin !== 'null' ||
      event.source !== frame.contentWindow
    )
      return;
    if (event.data === 'kite:slides-dirty') editedSlides.add(frame);
    if (event.data === 'kite:slides-clean') editedSlides.delete(frame);
    if (event.data !== officePreviewPointerEnterMessage) return;
    // Chromium can route directly into the opaque frame without a Root pointerout.
    // Notify the splitter's existing boundary handler, which only clears hover.
    document.dispatchEvent(new PointerEvent('pointerout', { relatedTarget: frame }));
  };
  const onWheel = (event: WheelEvent) => {
    const frame = element;
    if (!frame || frame.inert) return;
    const delta = officePreviewWheelDelta(event, frame.clientHeight);
    if (!delta || document.elementFromPoint(event.clientX, event.clientY) !== frame) return;
    // Chromium can deliver a trackpad pinch over an opaque iframe to Root as Ctrl+wheel.
    event.preventDefault();
    frame.contentWindow?.postMessage({ kind: officePreviewWheelMessage, delta }, '*');
  };
  const detach = () => {
    document.removeEventListener('wheel', onWheel, true);
    view?.removeEventListener('message', onFramePointerEnter);
    if (element) editedSlides.delete(element);
    element?.remove();
    element = undefined;
    stopWaiting?.();
  };
  const unwatch = bridge.subscribeOfficePreviewFrameClosed?.((event) => {
    if (event.previewId !== previewId || event.generation !== generation || !element) return;
    detach();
    if (event.reason) onUnavailable(event.reason);
  });
  return {
    async load(url: string) {
      if (!/^kite-office-preview:\/\/[a-f0-9-]{36}\/index\.html$/.test(url))
        throw Error('preview_frame_unavailable');
      const frame = host.ownerDocument.createElement('iframe');
      element = frame;
      frame.className = 'native-file-preview-iframe';
      frame.title = title;
      frame.setAttribute('sandbox', 'allow-scripts');
      frame.referrerPolicy = 'no-referrer';
      frame.inert = true;
      frame.dataset.loading = 'true';
      try {
        await new Promise<void>((resolve, reject) => {
          const done = (error?: Error) => {
            clearTimeout(timer);
            frame.removeEventListener('load', loaded);
            stopWaiting = undefined;
            if (error) reject(error);
            else resolve();
          };
          const loaded = () => done();
          const timer = setTimeout(() => done(Error('preview_frame_unavailable')), 15000);
          stopWaiting = () => done(Error('preview_replaced'));
          frame.addEventListener('load', loaded, { once: true });
          frame.src = url;
          host.append(frame);
        });
        if (element !== frame) throw Error('preview_replaced');
        const result = await bridge.request({
          method: 'outputs.preview.frame.ready',
          previewId,
          generation,
        });
        if (element !== frame) throw Error('preview_replaced');
        if (
          !result ||
          !('kind' in result) ||
          result.kind !== 'outputs.preview' ||
          result.status !== 'ready'
        )
          throw Error('preview_frame_unavailable');
        frame.inert = false;
        delete frame.dataset.loading;
        document.addEventListener('wheel', onWheel, { capture: true, passive: false });
        view?.addEventListener('message', onFramePointerEnter);
      } catch (error) {
        detach();
        void bridge
          .request({ method: 'outputs.preview.close', previewId, generation })
          .catch(() => {});
        throw error;
      }
    },
    dispose() {
      if (import.meta.hot) import.meta.hot.off('kite:office-updated', update);
      unwatch?.();
      detach();
    },
  };
}
