import { lstat, opendir, realpath } from 'node:fs/promises';
import { isAbsolute, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inputFileReference } from '../src/input-file-reference';
import {
  type NativePromptReference,
  nativeReferenceMatches,
} from '../src/prompt-references-bridge';

const ignored = new Set(['node_modules', 'dist', 'build', 'coverage', 'target']);
const within = (root: string, target: string) => {
  const rel = relative(root, target);
  return rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
};

/** Names only: bounded traversal of an admitted local workspace; never follow symlinks. */
export async function searchPromptFiles(
  rootUri: string,
  query: string,
  protectedRoots: readonly string[],
  signal: AbortSignal,
): Promise<NativePromptReference[]> {
  const uri = new URL(rootUri);
  if (uri.protocol !== 'file:' || (uri.hostname && uri.hostname !== 'localhost')) return [];
  const root = await realpath(fileURLToPath(uri));
  const guarded = await Promise.all(protectedRoots.map((path) => realpath(path).catch(() => path)));
  if (guarded.some((path) => within(path, root))) return [];
  const pending = [{ path: root, depth: 0 }];
  const found: NativePromptReference[] = [];
  let visited = 0;
  for (let i = 0; i < pending.length && visited < 2400 && found.length < 7; i++) {
    signal.throwIfAborted();
    const next = pending[i]!;
    try {
      if (guarded.some((path) => within(path, next.path))) continue;
      if ((await lstat(next.path)).isSymbolicLink() || (await realpath(next.path)) !== next.path)
        continue;
      const dir = await opendir(next.path);
      for await (const entry of dir) {
        signal.throwIfAborted();
        if (++visited > 2400 || found.length >= 7) break;
        if (entry.name.startsWith('.') || /[\r\n]/u.test(entry.name) || entry.isSymbolicLink())
          continue;
        const path = join(next.path, entry.name);
        if (entry.isDirectory() && next.depth < 8 && !ignored.has(entry.name)) {
          pending.push({ path, depth: next.depth + 1 });
          continue;
        }
        if (!entry.isFile()) continue;
        const detail = relative(root, path).split(sep).join('/');
        if (!nativeReferenceMatches(query, detail)) continue;
        try {
          found.push({ kind: 'file', id: detail, detail, ...inputFileReference(entry.name, path) });
        } catch {
          // Unsupported local path is not offered as a reference.
        }
      }
    } catch (error) {
      signal.throwIfAborted();
      if (
        !['EACCES', 'EPERM', 'ENOENT', 'ENOTDIR'].includes(
          (error as NodeJS.ErrnoException).code ?? '',
        )
      )
        throw error;
    }
  }
  return found;
}
