import { lstatSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
// Only inspect directory entries beneath the execution root. Never follow a
// link or use this scheduling hint to grant access. Publication rechecks identity.
export function fileQueueKey(root: string | undefined, path: string) {
  const absolute = root ? resolve(root, path) : path;
  const fold = (value: string) =>
    process.platform === 'darwin' || process.platform === 'win32'
      ? value.normalize('NFC').toUpperCase().toLowerCase()
      : value;
  if (root) {
    const local = relative(root, absolute);
    if (local && !isAbsolute(local) && local !== '..' && !local.startsWith('..' + sep)) {
      const parts = local.split(sep);
      let parent = root;
      try {
        for (const segment of parts.slice(0, -1)) {
          parent = join(parent, segment);
          if (!lstatSync(parent).isDirectory()) return fold(absolute);
        }
        const stat = lstatSync(absolute, { bigint: true, throwIfNoEntry: false });
        if (stat?.isFile() && stat.ino !== 0n) return 'file:' + stat.dev + ':' + stat.ino;
        if (!stat) {
          const directory = lstatSync(parent, { bigint: true });
          if (directory.ino !== 0n)
            return 'slot:' + directory.dev + ':' + directory.ino + ':' + fold(parts.at(-1)!);
        }
      } catch {
        /* Let the authorized operation report access errors. */
      }
    }
  }
  return fold(absolute);
}
