import { join } from 'node:path';
import { app, dialog, session } from 'electron';
import { updateEvent } from '../src/desktop-update-bridge';
import { desktopUpdate, installerName } from './desktop-update';
import { installDesktopUpdate, installedUpdateTarget } from './desktop-update-install';
import { prepareMacUpdate } from './mac-update';
import { nativeText } from './native-copy';
import type { NativeRootWindow } from './native-root-window';

export function createUpdateHost(
  current: string,
  root: () => NativeRootWindow | undefined,
  quit: () => void,
) {
  const name = installerName(process.platform, process.arch);
  const target = installedUpdateTarget(join(app.getAppPath(), '..'));
  if (!name || !target) return;
  const update = desktopUpdate({
    current,
    name,
    ...(target.kind === 'macos'
      ? {
          prepare: (path: string, version: string, hash: string) =>
            prepareMacUpdate(target, path, version, hash),
        }
      : {}),
    directory: join(app.getPath('userData'), 'updates'),
    request: (url, init) =>
      session
        .fromPartition('kite-updates', { cache: false })
        .fetch(url, { ...init, credentials: 'omit' }),
    changed(state) {
      const window = root();
      if (window && !window.webContents.isDestroyed()) window.webContents.send(updateEvent, state);
    },
    async confirm(version) {
      const window = root();
      if (!window) return false;
      const result = await dialog.showMessageBox(window, {
        type: 'question',
        message: nativeText('updateKite', { version }),
        detail: nativeText('updateQuitDetail'),
        buttons: [nativeText('cancel'), nativeText('updateConfirm')],
        defaultId: 0,
        cancelId: 0,
      });
      return result.response === 1 && root() === window;
    },
    quit,
  });
  const timer = setInterval(() => void update.check(), 6 * 60 * 60_000);
  timer.unref();
  void update.check();
  return {
    ...update,
    handle(action: unknown) {
      if (action === 'read') return update.state();
      if (action === 'activate') return update.activate();
      throw Error('invalid_update_action');
    },
    launch: () =>
      update.launch((path, version, hash) => installDesktopUpdate(target, path, version, hash)),
  };
}
