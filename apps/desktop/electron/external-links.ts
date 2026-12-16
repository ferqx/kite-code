import { dialog } from 'electron';
import { nativeText } from './native-copy';
import type { NativeRootWindow } from './native-root-window';

/** Hand web links to the OS without allowing a new privileged app window. */
export function registerNativeExternalLinks(
  window: NativeRootWindow,
  rendererUrl: string,
  openExternal: (url: string) => Promise<void>,
): void {
  const current = () =>
    !window.isDestroyed() && window.webContents.mainFrame.url.split('#')[0] === rendererUrl;
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (!current() || url.length > 8192 || !/^https?:\/\//i.test(url)) return { action: 'deny' };
    let target: URL;
    try {
      target = new URL(url);
    } catch {
      return { action: 'deny' };
    }
    if (!target.hostname || target.username || target.password) return { action: 'deny' };
    setImmediate(() => {
      if (!current()) return;
      void openExternal(target.href).catch(() => {
        if (current())
          dialog.showErrorBox(
            nativeText('couldNotOpenLink'),
            nativeText('couldNotOpenTheBrowserCheckYourDefault'),
          );
      });
    });
    return { action: 'deny' };
  });
}
