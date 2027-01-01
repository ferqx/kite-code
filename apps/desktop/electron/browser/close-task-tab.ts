import { nativeText } from '../native-copy';

// The owner must prove a new, never-released tab again after the native
// decision. Chromium may still veto the close. Never force a second attempt.
export async function closeTaskTab(
  contents: Pick<
    Electron.WebContents,
    'close' | 'isDestroyed' | 'once' | 'prependOnceListener' | 'removeListener'
  >,
  window: Electron.BaseWindow,
  dialogs: Pick<Electron.Dialog, 'showMessageBox'>,
  origin: string,
  current: () => boolean,
  beforeClose: () => void,
  retire: () => void,
  signal: AbortSignal,
) {
  const valid = () =>
    !signal.aborted &&
    !window.isDestroyed() &&
    window.isVisible() &&
    !window.isMinimized() &&
    !contents.isDestroyed() &&
    current();
  if (!valid()) return false;
  const decision = await dialogs.showMessageBox(window, {
    type: 'warning',
    message: nativeText('confirmTaskTabClose'),
    detail: [origin, nativeText('taskTabChangesMayBeLost')].join('\n'),
    buttons: [nativeText('cancel'), nativeText('closeTaskTab')],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
    signal,
  });
  if (decision.response !== 1 || !valid()) return false;
  const result = Promise.withResolvers<boolean>();
  const stopped = () => result.reject(Error('browser_tab_close_unconfirmed'));
  const destroyed = () => {
    if (!contents.isDestroyed()) return stopped();
    try {
      retire();
      result.resolve(true);
    } catch {
      stopped();
    }
  };
  const timeout = setTimeout(stopped, 5000);
  // Retire this app-owned tab before the fallback for unexpected process loss.
  contents.prependOnceListener('destroyed', destroyed);
  contents.once('will-prevent-unload', stopped);
  signal.addEventListener('abort', stopped, { once: true });
  try {
    beforeClose();
    contents.close({ waitForBeforeUnload: true });
    return await result.promise;
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener('abort', stopped);
    contents.removeListener('will-prevent-unload', stopped);
    contents.removeListener('destroyed', destroyed);
  }
}
