import { randomUUID } from 'node:crypto';
import { type WebContents, WebContentsView } from 'electron';
import {
  addNativeWindowView,
  focusNativeWindowContent,
  isNativeViewAboveContent,
} from './native-overlay-layer';
import type { NativeRootWindow as BrowserWindow } from './native-root-window';

const document = `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"><style>html,body{margin:0;width:100%;height:100%;background:transparent;overflow:hidden}</style><body aria-hidden="true"></body>`;

/** Guard the unresolved handoff only. Ordinary automation leaves the page interactive. */
export function createBrowserInputShield(window: BrowserWindow, onFailure: () => void) {
  let shield: WebContentsView | undefined;
  let contents: WebContents | undefined;
  let preparing: Promise<void> | undefined;
  let disposed = false;
  let failed = false;
  let target: WebContentsView | undefined;
  let generation = 0;
  const retire = () => {
    generation++;
    const previous = shield;
    const renderer = contents;
    shield = undefined;
    contents = undefined;
    preparing = undefined;
    if (previous && !window.isDestroyed()) window.contentView.removeChildView(previous);
    if (renderer && !renderer.isDestroyed()) renderer.close({ waitForBeforeUnload: false });
  };
  const focusApp = () => {
    if (!disposed && !window.isDestroyed() && !window.webContents.isDestroyed()) {
      try {
        focusNativeWindowContent(window, window.webContents);
      } catch {
        fail();
      }
    }
  };
  const fail = () => {
    if (disposed || failed) return;
    failed = true;
    onFailure();
  };
  return {
    available() {
      return !!contents && !disposed && !failed && !contents.isDestroyed();
    },
    prepare() {
      if (disposed || window.isDestroyed() || (failed && (target || shield?.getVisible())))
        return Promise.reject(Error('browser_input_shield_closed'));
      // Only a new acquisition after the owner has withdrawn the protected
      // surface can replace a failed shield. Never revive the failed handoff.
      if (failed) {
        retire();
        failed = false;
      }
      const current = generation;
      preparing ??= (async () => {
        shield = new WebContentsView({
          webPreferences: {
            partition: `kite-browser-input-shield-${randomUUID()}`,
            contextIsolation: true,
            sandbox: true,
            nodeIntegration: false,
            nodeIntegrationInSubFrames: false,
            webSecurity: true,
            devTools: false,
            webviewTag: false,
            navigateOnDragDrop: false,
            disableDialogs: true,
          },
        });
        contents = shield.webContents;
        shield.setBackgroundColor('#00000000');
        shield.setVisible(false);
        addNativeWindowView(window, shield);
        contents.setWindowOpenHandler(() => ({ action: 'deny' }));
        contents.on('will-navigate', (event) => event.preventDefault());
        contents.on('will-attach-webview', (event) => event.preventDefault());
        contents.on('before-input-event', (event) => event.preventDefault());
        const lost = () => {
          if (generation === current) fail();
        };
        contents.on('focus', () => {
          if (generation === current) focusApp();
        });
        contents.on('render-process-gone', lost);
        contents.on('destroyed', lost);
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          await Promise.race([
            contents.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(document)}`),
            new Promise<never>((_resolve, reject) => {
              timer = setTimeout(() => reject(Error('browser_input_shield_timeout')), 5000);
            }),
          ]);
          if (current !== generation || disposed || contents.isDestroyed())
            throw Error('browser_input_shield_closed');
        } finally {
          clearTimeout(timer);
        }
      })().catch((error) => {
        if (current === generation) fail();
        throw error;
      });
      return preparing.then(() => {
        if (current !== generation || disposed || failed || !contents || contents.isDestroyed())
          throw Error('browser_input_shield_closed');
      });
    },
    sync(view: WebContentsView | undefined, blocked: boolean) {
      target = blocked ? view : undefined;
      if (!shield || !contents || disposed || failed || contents.isDestroyed()) return;
      if (!target?.getVisible()) {
        if (shield.getVisible()) shield.setVisible(false);
        return;
      }
      const next = target.getBounds(),
        previous = shield.getBounds();
      if (
        next.x !== previous.x ||
        next.y !== previous.y ||
        next.width !== previous.width ||
        next.height !== previous.height
      )
        shield.setBounds(next);
      if (!isNativeViewAboveContent(window, shield)) addNativeWindowView(window, shield);
      if (!shield.getVisible()) shield.setVisible(true);
      if (target.webContents.isFocused()) {
        focusApp();
        if (target.webContents.isFocused()) fail();
      }
    },
    protect(page: WebContents, blocked: () => boolean) {
      const focus = () => {
        if (blocked()) {
          focusApp();
          if (page.isFocused()) fail();
        }
      };
      page.on('focus', focus);
      return () => page.off('focus', focus);
    },
    hide() {
      target = undefined;
      shield?.setVisible(false);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      target = undefined;
      retire();
    },
  };
}
