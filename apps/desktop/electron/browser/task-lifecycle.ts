// Page.setWebLifecycleState can acknowledge a no-op on a foreground page.
// Check the actual visibility after parking. Never alter focus emulation.
async function bounded<T>(work: Promise<T>, milliseconds = 1500) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(Error('browser_page_lifecycle_unconfirmed')), milliseconds);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
export async function lifecycleBinding(
  contents: Electron.WebContents,
  attachment: () => number,
  current: () => boolean,
) {
  const frame = contents.mainFrame,
    epoch = attachment(),
    debug = contents.debugger;
  const belongs = () =>
    !contents.isDestroyed() &&
    attachment() === epoch &&
    contents.mainFrame === frame &&
    contents.debugger === debug &&
    debug.isAttached();
  const loader = async () => {
    if (!belongs()) throw Error('browser_page_read_stale');
    const main = (await bounded(debug.sendCommand('Page.getFrameTree'))).frameTree?.frame;
    if (
      !belongs() ||
      typeof main?.id !== 'string' ||
      !main.id ||
      typeof main.loaderId !== 'string' ||
      !main.loaderId
    )
      throw Error('browser_page_read_stale');
    return JSON.stringify([main.id, main.loaderId]);
  };
  const document = await loader();
  if (!current() || !belongs()) throw Error('browser_page_read_stale');
  const background = await bounded(
    contents.executeJavaScriptInIsolatedWorld(1004, [
      {
        code: 'document.visibilityState==="hidden" && !document.hasFocus()',
      },
    ]),
  );
  if (!current() || !belongs() || background !== true)
    throw Error('browser_page_background_required');
  if ((await loader()) !== document || !current()) throw Error('browser_page_read_stale');
  return {
    freeze(timeoutMs: number) {
      if (!current() || !belongs()) throw Error('browser_page_read_stale');
      return bounded(
        debug.sendCommand('Page.setWebLifecycleState', { state: 'frozen' }),
        Math.min(timeoutMs, 1500),
      );
    },
    async thaw() {
      if (contents.isDestroyed()) return;
      if (!belongs() || (await loader()) !== document || !belongs())
        throw Error('browser_page_thaw_unconfirmed');
      await bounded(debug.sendCommand('Page.setWebLifecycleState', { state: 'active' }));
      if (!belongs()) throw Error('browser_page_thaw_unconfirmed');
    },
  };
}
