export type NativeFrameObservation =
  | { stage: 'subscribe' | 'invalidate' | 'cancelled' | 'error' | 'promoted' }
  | { stage: 'frame'; result: 'stale' }
  | {
      stage: 'frame';
      width: number;
      height: number;
      result: 'empty' | 'size' | 'aspect' | 'accepted';
    };

/** Compositor readiness only. Owners must arrange safe underlay drawing and verify
 * document, geometry, window and permission identity through current(). */
export function waitForNativeFrame(input: {
  contents: {
    isDestroyed(): boolean;
    beginFrameSubscription(
      onlyDirty: boolean,
      callback: (image: {
        isEmpty(): boolean;
        getSize(): { width: number; height: number };
      }) => void,
    ): void;
    endFrameSubscription(): void;
    invalidate(): void;
  };
  bounds: { width: number; height: number };
  signal: AbortSignal;
  cancelled: Error;
  current(): boolean;
  cancel(): void;
  setStop(stop: (() => void) | undefined): void;
  observe?(event: NativeFrameObservation): void;
  ownsStop(stop: () => void): boolean;
}): Promise<void> {
  return new Promise((resolve, reject) => {
    let subscribed = false,
      settled = false;
    const finish = (error?: unknown) => {
      if (settled) return;
      settled = true;
      input.signal.removeEventListener('abort', abort);
      if (input.ownsStop(abort)) {
        input.setStop(undefined);
        if (subscribed && !input.contents.isDestroyed()) {
          try {
            input.contents.endFrameSubscription();
          } catch (cause) {
            error = cause;
          }
        }
      }
      if (error) reject(error);
      else resolve();
    };
    const abort = () => {
      if (!settled) input.observe?.({ stage: 'cancelled' });
      finish(input.cancelled);
    };
    input.setStop(abort);
    input.signal.addEventListener('abort', abort, { once: true });
    if (input.signal.aborted || !input.current()) {
      input.cancel();
      abort();
      return;
    }
    try {
      subscribed = true;
      input.observe?.({ stage: 'subscribe' });
      input.contents.beginFrameSubscription(false, (image) => {
        if (settled) return;
        if (!input.current()) {
          input.observe?.({ stage: 'frame', result: 'stale' });
          input.cancel();
          abort();
          return;
        }
        const size = image.getSize(),
          bounds = input.bounds;
        const aspect = bounds.height / bounds.width;
        // Fractional DPI rounds each raster dimension independently. A pixel
        // of width rounding can span several rows in a tall, narrow pane.
        const rasterTolerance = Math.max(2, 1 + aspect);
        const result = image.isEmpty()
          ? 'empty'
          : ![size.width, size.height].every(Number.isFinite) ||
              size.width < bounds.width ||
              size.height < bounds.height
            ? 'size'
            : !(Math.abs(size.height - size.width * aspect) <= rasterTolerance)
              ? 'aspect'
              : 'accepted';
        input.observe?.({ stage: 'frame', ...size, result });
        if (result === 'accepted') finish();
      });
      if (!settled) {
        input.observe?.({ stage: 'invalidate' });
        input.contents.invalidate();
      }
    } catch (cause) {
      input.observe?.({ stage: 'error' });
      finish(cause);
    }
  });
}
