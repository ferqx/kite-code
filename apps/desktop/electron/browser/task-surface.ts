import * as electron from 'electron';
import { addNativeWindowView } from '../native-overlay-layer';
import type { NativeRootWindow } from '../native-root-window';
import type { BrowserTab } from './shared';
import { lifecycleBinding } from './task-lifecycle';

type Mode = 'live' | 'frozen' | 'throttled';
type Mounted = {
  window: Electron.BaseWindow;
  visible: boolean;
  previous: boolean;
  valid: () => boolean;
  expiry?: ReturnType<typeof setTimeout>;
  watch?: ReturnType<typeof setInterval>;
};
const denied = (): never => {
  throw Error('browser_page_surface_blocked');
};

// Electron's background paint policy is shared by every view in a window.
// Move only an idle new tab into its own host before changing this policy.
// The WebContents, permission session and debugger attachment never change.
export function createTaskSurface(
  tab: BrowserTab,
  root: NativeRootWindow,
  attached: () => boolean,
  changed: () => void,
  fail: () => void,
  attachment: () => number,
) {
  const view = tab.view,
    contents = view.webContents;
  let mounted: Mounted | undefined;
  let frozen: Awaited<ReturnType<typeof lifecycleBinding>> | undefined;
  let thawing: Promise<void> | undefined;
  let failed = false;
  const owns = () => {
    const holder = mounted?.window;
    return (
      !!holder &&
      !holder.isDestroyed() &&
      !contents.isDestroyed() &&
      holder.contentView.children.length === 1 &&
      holder.contentView.children[0] === view &&
      electron.BrowserWindow.fromWebContents(contents) === holder
    );
  };
  const check = () => {
    if (
      failed ||
      !attached() ||
      root.isDestroyed() ||
      contents.isDestroyed() ||
      view.webContents !== contents ||
      tab.paint ||
      tab.presentation ||
      tab.resume ||
      tab.popupWindow ||
      tab.pendingPopup
    )
      return denied();
    if (
      mounted
        ? !owns()
        : view.getVisible() || electron.BrowserWindow.fromWebContents(contents) !== root
    )
      return denied();
  };
  const thaw = () => {
    if (!frozen) return;
    const original = frozen;
    frozen = undefined;
    if (contents.isDestroyed()) return;
    thawing = original.thaw().catch(() => {
      if (!contents.isDestroyed()) {
        failed = true;
        fail();
      }
    });
  };
  const restore = () => {
    const state = mounted;
    if (!state) return;
    mounted = undefined;
    clearTimeout(state.expiry);
    clearInterval(state.watch);
    root.off('hide', restore);
    root.off('minimize', restore);
    root.off('closed', restore);
    thaw();
    const holder = state.window;
    try {
      if (!holder.isDestroyed()) holder.hide();
      if (!contents.isDestroyed()) {
        view.setVisible(false);
        if (contents.getBackgroundThrottling() !== state.previous)
          contents.setBackgroundThrottling(state.previous);
      }
      if (!holder.isDestroyed() && holder.contentView.children.includes(view))
        holder.contentView.removeChildView(view);
      if (
        !root.isDestroyed() &&
        !contents.isDestroyed() &&
        attached() &&
        !root.contentView.children.includes(view)
      ) {
        addNativeWindowView(root, view);
        tab.sizeEpoch++;
        changed();
      }
    } catch {
      failed = true;
      fail();
    } finally {
      if (!holder.isDestroyed()) holder.destroy();
    }
  };
  const settle = async () => {
    await thawing;
    if (failed) throw Error('browser_page_surface_unconfirmed');
  };
  const mount = (visible: boolean, origin: string, valid: () => boolean) => {
    check();
    if (mounted || !valid()) return denied();
    const { width, height } = view.getBounds();
    if (width < 1 || height < 1 || width > 4096 || height > 4096) return denied();
    const previous = contents.getBackgroundThrottling();
    const holder = new electron.BaseWindow({
      width,
      height,
      useContentSize: true,
      show: false,
      focusable: visible,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      resizable: false,
      skipTaskbar: !visible,
      title: 'Kite · ' + origin,
      autoHideMenuBar: true,
    });
    const state: Mounted = { window: holder, visible, previous, valid };
    mounted = state;
    try {
      holder.setMenu(null);
      holder.on('close', (event) => {
        if (mounted !== state) return;
        event.preventDefault();
        restore();
      });
      holder.on('closed', () => {
        if (mounted === state) restore();
      });
      root.on('hide', restore);
      root.on('minimize', restore);
      root.on('closed', restore);
      view.setVisible(false);
      root.contentView.removeChildView(view);
      holder.contentView.addChildView(view);
      tab.sizeEpoch++;
      if (!owns() || !valid()) return denied();
      if (visible) {
        view.setBounds({ x: 0, y: 0, width, height });
        view.setVisible(true);
        holder.showInactive();
        if (!holder.isVisible()) return denied();
      }
      state.watch = setInterval(() => {
        if (
          mounted === state &&
          (!owns() || !valid() || root.isDestroyed() || root.isMinimized() || !root.isVisible())
        )
          restore();
      }, 150);
      state.watch.unref();
      changed();
      return state;
    } catch (error) {
      restore();
      throw error;
    }
  };
  return {
    owns,
    restore,
    settle,
    wake() {
      if (!frozen && !thawing && !failed) return;
      if (frozen) restore();
      const pending = thawing;
      return settle().then(() => {
        if (pending === thawing) thawing = undefined;
      });
    },
    async show(origin: string, valid: () => boolean, dispatch: () => void) {
      await settle();
      check();
      if (mounted || !valid()) return denied();
      dispatch();
      mount(true, origin, valid);
      return { opened: true };
    },
    async keep(
      mode: Mode,
      timeoutMs: number,
      origin: string,
      valid: () => boolean,
      dispatch: () => void,
    ) {
      await settle();
      check();
      if (mounted?.visible || !valid()) return denied();
      if (mode !== 'frozen') dispatch();
      restore();
      await settle();
      if (!valid()) return denied();
      if (mode === 'throttled') return { mode };
      const state = mount(false, origin, valid);
      try {
        const active = () => mounted === state && owns() && valid();
        state.expiry = setTimeout(() => {
          if (mounted === state) restore();
        }, timeoutMs);
        state.expiry.unref();
        if (mode === 'live') {
          contents.setBackgroundThrottling(false);
          if (contents.getBackgroundThrottling() !== false) return denied();
        } else {
          const bound = await lifecycleBinding(contents, attachment, active);
          if (!active()) return denied();
          dispatch();
          frozen = bound;
          await bound.freeze(timeoutMs);
        }
        if (!valid() || mounted !== state || !owns()) return denied();
        return { mode, timeoutMs };
      } catch (error) {
        restore();
        await settle();
        throw error;
      }
    },
  };
}
export type TaskSurface = ReturnType<typeof createTaskSurface>;
