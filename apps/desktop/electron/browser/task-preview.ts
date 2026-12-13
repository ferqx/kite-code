import {
  browserTaskFrameLimit,
  type NativeBrowserTaskFrame,
} from '../../src/native-browser-bridge';
import type { BrowserDecoration } from '../browser-decoration';
import { type BrowserTab, httpUrl } from './shared';

const frameInterval = 220;
type Cursor = NonNullable<NativeBrowserTaskFrame['cursor']>;

// Fit a 16:9 crop around the action on tall or wide surfaces. Never resize or
// scroll the actual page, which would invalidate the Agent's observations.
function encodePreview(
  image: Electron.NativeImage,
  pointer?: Cursor,
): NativeBrowserTaskFrame | null {
  if (image.isEmpty()) return null;
  const { width, height } = image.getSize();
  if (width < 2 || height < 2) return null;
  const w = Math.min(width, Math.round((height * 16) / 9));
  const h = Math.min(height, Math.round((width * 9) / 16));
  const x = Math.max(0, Math.min(width - w, Math.round((pointer?.x ?? 0.5) * width - w / 2)));
  const y = Math.max(0, Math.min(height - h, Math.round((pointer?.y ?? 0) * height - h / 2)));
  const preview = image.crop({ x, y, width: w, height: h }).resize({ width: 768, height: 432 });
  let jpeg = preview.toJPEG(76).toString('base64');
  if (jpeg.length > browserTaskFrameLimit)
    jpeg = preview.resize({ width: 512, height: 288 }).toJPEG(60).toString('base64');
  if (!jpeg.startsWith('/9j/') || jpeg.length > browserTaskFrameLimit) return null;
  if (!pointer) return { jpeg };
  return {
    jpeg,
    cursor: {
      x: (pointer.x * width - x) / w,
      y: (pointer.y * height - y) / h,
      phase: pointer.phase,
    },
  };
}

/** Local display only. Never attach a debugger, mint a screenshot proof or reveal a view. */
export function createTaskPreview(tab: BrowserTab, alive: () => boolean) {
  const contents = tab.view.webContents;
  let last: NativeBrowserTaskFrame | null = null;
  let key: string | undefined;
  let nextFrameAt = 0;
  let pending: Promise<NativeBrowserTaskFrame | null> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let cursor: BrowserDecoration['cursor'] = null;
  let cursorViewport: { width: number; height: number; zoom: number } | undefined;
  let pressedUntil = 0;
  let paintedPointer = false;
  let paintEpoch = 0;
  let disposed = false;

  const identity = () => {
    const { control, url, error } = tab.state;
    if (
      disposed ||
      !alive() ||
      error ||
      !control?.task ||
      !httpUrl(url) ||
      contents.getURL() !== url
    )
      return;
    return JSON.stringify([
      control.incarnation,
      control.task.sequence,
      control.navigation,
      tab.generation,
      tab.documentGeneration,
      tab.documentNavigation,
    ]);
  };
  const samplePointer = (): Cursor | undefined => {
    if (!cursor || !cursorViewport || cursor.navigation !== tab.state.control?.navigation) return;
    const bounds = tab.view.getBounds();
    const zoom = contents.getZoomFactor();
    // A presentation withdrawal retires in-flight captures even if the same
    // document returns at the same size. Its last input still has a valid crop.
    if (
      bounds.width !== cursorViewport.width ||
      bounds.height !== cursorViewport.height ||
      zoom !== cursorViewport.zoom
    )
      return;
    const x = (cursor.x * zoom) / bounds.width;
    const y = (cursor.y * zoom) / bounds.height;
    if (x >= 0 && x < 1 && y >= 0 && y < 1)
      return { x, y, phase: performance.now() < pressedUntil ? 'press' : cursor.phase };
    return undefined;
  };
  const capture = async (target: string) => {
    const frame = contents.mainFrame;
    const size = tab.sizeEpoch;
    const paint = paintEpoch;
    const pointer = samplePointer();
    const image = await contents.capturePage(undefined, { stayHidden: true });
    if (
      identity() !== target ||
      contents.mainFrame !== frame ||
      size !== tab.sizeEpoch ||
      paintEpoch !== paint ||
      tab.state.control?.phase !== 'agent'
    )
      return null;
    const sample = encodePreview(image, pointer);
    if (sample) last = sample;
    return last;
  };
  const read = async (): Promise<NativeBrowserTaskFrame | null> => {
    const target = identity();
    if (!target) return null;
    if (target !== key) {
      if (pending) {
        // A replaced task must never share its predecessor's in-flight result.
        await pending;
        return identity() === target ? read() : null;
      }
      key = target;
      last = null;
      nextFrameAt = 0;
    }
    if (tab.state.control?.phase !== 'agent') return last ? { jpeg: last.jpeg } : null;
    if (pending) return pending;
    if (paintedPointer || contents.isLoadingMainFrame() || performance.now() < nextFrameAt)
      return last;
    nextFrameAt = performance.now() + frameInterval;
    pending = capture(target)
      .catch(() => null)
      .finally(() => {
        pending = undefined;
      });
    return pending;
  };
  const refresh = async () => {
    // A visible card may have sampled between the input and this timer. Keep
    // the trailing update even when the timer races a slow or earlier read.
    const scheduled = timer;
    if (pending) await pending;
    if (!timer || scheduled !== timer) return;
    const delay = nextFrameAt - performance.now();
    if (delay > 0) {
      timer = setTimeout(refresh, Math.ceil(delay));
      return;
    }
    timer = undefined;
    void read();
  };
  const afterInput = () => {
    clearTimeout(timer);
    timer = setTimeout(refresh, 90);
  };
  // Keep the page's own transient cursor out of cached pixels. The preview
  // draws the exact location separately and removes it on handoff.
  const paintingPointer = (visible: boolean) => {
    if (disposed || paintedPointer === visible) return;
    paintedPointer = visible;
    paintEpoch++;
    if (!visible && cursor) afterInput();
  };
  const changed = (decoration?: BrowserDecoration) => {
    const target = identity();
    if (!target || tab.state.control?.phase !== 'agent') {
      clearTimeout(timer);
      timer = undefined;
      cursor = null;
      pressedUntil = 0;
      if (target !== key) last = null;
      return;
    }
    if (decoration && cursor !== decoration.cursor) {
      const next = decoration.cursor;
      // Press and release are usually dispatched within a single sampling interval.
      if (next?.phase === 'press') pressedUntil = performance.now() + 480;
      else if (next?.phase !== 'move' || next.x !== cursor?.x || next.y !== cursor.y)
        pressedUntil = 0;
      cursor = next;
      cursorViewport = next
        ? { ...tab.view.getBounds(), zoom: contents.getZoomFactor() }
        : undefined;
      afterInput();
    }
    // A first frame and coalesced input updates also serve background turns.
    // Only visible cards poll. Loading may have deferred the first frame.
    if (target !== key || (!last && !pending && !decoration)) void read();
  };
  contents.on('did-finish-load', () => changed());
  return {
    read,
    changed,
    paintingPointer,
    dispose() {
      disposed = true;
      clearTimeout(timer);
      timer = undefined;
      last = null;
      cursor = null;
    },
  };
}
