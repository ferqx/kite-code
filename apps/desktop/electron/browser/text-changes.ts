import type { WebContents } from 'electron';

// One isolated, data-free notification per burst. Neither the search term
// nor page content crosses this channel. The fallback read owns the deadline.
const observe = `new Promise(resolve => {
  globalThis.kiteStopTextObservation?.();
  let timer, burst;
  const stop = changed => {
    observer.disconnect();
    clearTimeout(timer);
    clearTimeout(burst);
    delete globalThis.kiteStopTextObservation;
    resolve(changed);
  };
  const observer = new MutationObserver(() => {
    burst ??= setTimeout(() => stop(true), 80);
  });
  globalThis.kiteStopTextObservation = () => stop(false);
  observer.observe(document, {
    subtree:true, childList:true, characterData:true,
    attributeFilter:['hidden','aria-hidden','open']
  });
  timer = setTimeout(() => stop(false), 5000);
})`;

export function watchTextChanges(contents: WebContents, changed: () => void) {
  let stopped = false;
  const run = (code: string) => contents.executeJavaScriptInIsolatedWorld(1004, [{ code }]);
  const listen = async () => {
    while (!stopped && !contents.isDestroyed()) {
      const dirty = await run(observe);
      if (stopped) return;
      if (dirty === true) changed();
      else if (dirty !== false) return;
    }
  };
  void listen().catch(() => {}); // Document replacement is checked by the next owned read.
  return () => {
    stopped = true;
    if (!contents.isDestroyed()) void run('globalThis.kiteStopTextObservation?.()').catch(() => {});
  };
}
