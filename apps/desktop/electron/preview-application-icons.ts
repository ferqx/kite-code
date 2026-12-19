import { stat } from 'node:fs/promises';
import { basename, isAbsolute, join } from 'node:path';
import { app, type NativeImage } from 'electron';
import type { PreviewApplicationIcons } from '../src/native-preview-menu-bridge';
import { readMacPreviewUtilityApplications } from './desktop-application-discovery';
import type { NativeProcessOwner } from './native-processes';

function iconData(image: NativeImage | undefined) {
  if (!image || image.isEmpty()) return;
  const png = image.resize({ width: 32, height: 32 }).toPNG({ scaleFactor: 1 });
  return png.length > 0 && png.length <= 8192
    ? `data:image/png;base64,${png.toString('base64')}`
    : undefined;
}

export async function desktopApplicationIcon(path: string) {
  const info = await stat(path).catch(() => undefined);
  if (!info?.isFile() && !(process.platform === 'darwin' && info?.isDirectory())) return;
  return iconData(await app.getFileIcon(path, { size: 'normal' }));
}

async function vscodeIcon() {
  const registered = await app.getApplicationInfoForProtocol('vscode://').catch(() => undefined);
  const path = registered?.path ?? '';
  if (process.platform === 'win32') {
    if (isAbsolute(path) && basename(path).toLowerCase() === 'code.exe') {
      return iconData(registered?.icon) ?? desktopApplicationIcon(path);
    }
  } else if (process.platform === 'darwin') {
    const bundle = 'Visual Studio Code.app';
    if (isAbsolute(path) && basename(path) === bundle && registered) {
      const icon = iconData(registered.icon);
      if (icon) return icon;
    }
    for (const directory of ['/Applications', join(app.getPath('home'), 'Applications')]) {
      const icon = await desktopApplicationIcon(join(directory, bundle)).catch(() => undefined);
      if (icon) return icon;
    }
  } else if (process.platform === 'linux') {
    if (basename(path) === 'code.desktop') return iconData(registered?.icon);
  }
  return undefined;
}

/** Resolve only fixed applications. The menu receives bounded PNGs and no local paths. */
export async function readPreviewApplicationIcons(
  processes: NativeProcessOwner,
): Promise<PreviewApplicationIcons> {
  const systemRoot = process.env.SystemRoot ?? '';
  const win32 = process.platform === 'win32' && isAbsolute(systemRoot);
  const [vscode, terminal, wsl, reveal, utilities] = await Promise.all([
    vscodeIcon().catch(() => undefined),
    win32
      ? desktopApplicationIcon(join(systemRoot, 'System32', 'cmd.exe')).catch(() => undefined)
      : undefined,
    win32
      ? desktopApplicationIcon(join(systemRoot, 'System32', 'wsl.exe')).catch(() => undefined)
      : undefined,
    win32
      ? desktopApplicationIcon(join(systemRoot, 'explorer.exe')).catch(() => undefined)
      : undefined,
    process.platform === 'darwin'
      ? readMacPreviewUtilityApplications(processes).catch(() => [])
      : [],
  ]);
  return {
    vscode,
    terminal:
      terminal ??
      utilities.find(({ identity }) => identity.toLowerCase() === 'com.apple.terminal')?.icon,
    wsl,
    reveal:
      reveal ??
      utilities.find(({ identity }) => identity.toLowerCase() === 'com.apple.finder')?.icon,
  };
}
