// Yield to a task, not a microtask. Input and navigation must run before a
// large verified page gets handed over to the presentation layer.
export function historyBudget(signal: AbortSignal) {
  let deadline = performance.now() + 4;
  return async function checkpoint() {
    signal.throwIfAborted();
    if (performance.now() < deadline) return;
    const scheduler = (globalThis as { scheduler?: { yield?: () => Promise<void> } }).scheduler;
    if (scheduler?.yield) await scheduler.yield();
    else await new Promise<void>((resolve) => setTimeout(resolve, 0));
    signal.throwIfAborted();
    deadline = performance.now() + 4;
  };
}
