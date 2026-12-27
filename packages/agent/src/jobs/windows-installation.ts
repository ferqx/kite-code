import { lstatSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { dlopen, ptr } from '../platform/native-ffi';
import { windowsSearchDirectory } from '../platform/runtime';

// Resolve trusted system folders for this account independently of mutable
// environment variables, including when an installer launched the client.
export function windowsInstallationRoots(system: string) {
  const shell = dlopen(join(system, 'shell32.dll'), {
    SHGetFolderPathW: { args: ['u64', 'i32', 'u64', 'u32', 'ptr'], returns: 'i32' },
  });
  try {
    const folder = (id: number) => {
      const buffer = new Uint16Array(260);
      // CSIDL_FLAG_DONT_VERIFY, never create a directory during discovery.
      if (shell.symbols.SHGetFolderPathW(0n, id | 0x4000, 0n, 0, ptr(buffer)) !== 0) return;
      const length = buffer.indexOf(0);
      if (length <= 0) return;
      return windowsSearchDirectory(Buffer.from(buffer.buffer, 0, length * 2).toString('utf16le'));
    };
    return { programs: folder(0x26), local: folder(0x1c) };
  } finally {
    shell.close();
  }
}

/** List one installation directory. Bun's scandir can return EPERM on a
 * readable, read-only Windows installation. Its non-recursive glob only
 * needs enumeration rights. Keep the same no-follow metadata checks. */
export function windowsInstallationEntries(directory: string) {
  try {
    return readdirSync(directory, { withFileTypes: true });
  } catch (error) {
    if (
      process.platform !== 'win32' ||
      !process.versions.bun ||
      (error as NodeJS.ErrnoException).code !== 'EPERM'
    )
      throw error;
    const entries = new Bun.Glob('*').scanSync({
      cwd: directory,
      dot: true,
      onlyFiles: false,
      followSymlinks: false,
    });
    return Array.from(entries, (name) => {
      if (/[/\\]/.test(name) || name === '.' || name === '..') throw error;
      const stats = lstatSync(join(directory, name));
      return { name, isFile: () => stats.isFile(), isDirectory: () => stats.isDirectory() };
    });
  }
}
