// Collect progress on the reader's mutable cache. Only build a React snapshot
// when a frame is available. Completion and failure always bypass this queue.
export function historyPublication(progress: () => void) {
  let frame: number | undefined;
  const cancel = () => {
    if (frame !== undefined) cancelAnimationFrame(frame);
    frame = undefined;
  };
  return {
    flush() {
      cancel();
      progress();
    },
    schedule() {
      if (frame !== undefined) return;
      if (typeof requestAnimationFrame !== 'function') return progress();
      frame = requestAnimationFrame(() => {
        frame = undefined;
        progress();
      });
    },
    cancel,
  };
}
