import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

export function desktopRuntime(module = fileURLToPath(import.meta.url)) {
  if (!module.endsWith('.js')) return;
  const root = join(dirname(module), 'desktop-assets');
  if (!lstatSync(root, { throwIfNoEntry: false })) return;
  if (!lstatSync(root).isDirectory() || relative(realpathSync.native(root), root) !== '')
    throw Error('desktop_directory_invalid');
  const read = (path: string) => {
    const file = lstatSync(path);
    if (!file.isFile() || file.nlink !== 1 || file.size > 32 * 1024 * 1024)
      throw Error('desktop_asset_invalid');
    return readFileSync(path);
  };
  const manifest = JSON.parse(read(join(root, 'manifest.json')).toString('utf8'));
  const hash = (path: string) => createHash('sha256').update(read(path)).digest('hex');
  const desktop = process.platform === 'win32' ? 'agent-desktop.exe' : 'agent-desktop';
  const names = [desktop];
  if (process.platform === 'darwin') names.push('agent-desktop-macos-helper');
  if (process.platform === 'linux') names.push('agent-desktop-linux-clipboard-owner');
  // Optional desktop assets must not take down Service.
  const matches = (name: string) => {
    try {
      const path = join(root, name);
      return (
        manifest.desktop?.[name] &&
        manifest.desktop[name] === hash(path) &&
        (process.platform === 'win32' || (lstatSync(path).mode & 0o111) !== 0)
      );
    } catch {
      return false;
    }
  };
  const verified = names.every(matches);
  const disclosure = 'kite-disclosure.exe';
  return {
    root,
    ...(verified && process.platform === 'win32' && process.arch === 'x64' && matches(disclosure)
      ? { desktopDisclosureDigest: manifest.desktop[disclosure] as string }
      : {}),
    ...(verified
      ? { desktopCli: join(root, desktop), desktopCliDigest: manifest.desktop[desktop] as string }
      : {}),
  };
}
