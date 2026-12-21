import { lstatSync, readdirSync, realpathSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import type { NamedConfiguration } from '@kite-ai/agent/config';
import { projectPath } from './configuration-document';

/** Derive project entries for this observation only. Never persist a directory scan. */
export function projectSkills(
  root: string,
  userPath: string,
  configured: readonly NamedConfiguration[] = [],
) {
  const directory = join(root, '.kite-code', 'skills');
  const result = [...configured];
  try {
    if (
      !projectPath(root, userPath) ||
      !lstatSync(directory).isDirectory() ||
      relative(root, realpathSync.native(root)) !== '' ||
      relative(directory, realpathSync.native(directory)) !== ''
    )
      return result;
    const ids = new Set(configured.map(({ id }) => id));
    const paths = new Set<string>();
    const key = (path: string) => (process.platform === 'win32' ? path.toLowerCase() : path);
    for (const { path } of configured) {
      if (typeof path !== 'string') continue;
      const target = resolve(root, path);
      paths.add(key(basename(target) === 'SKILL.md' ? dirname(target) : target));
    }
    for (const id of readdirSync(directory).sort()) {
      if (
        !/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(id) ||
        id === 'browser-use' ||
        id === 'computer-use' ||
        id.startsWith('plugin-skill-') ||
        ids.has(id)
      )
        continue;
      const folder = join(directory, id);
      if (paths.has(key(folder))) continue;
      try {
        if (!lstatSync(folder).isDirectory()) continue;
        const file = lstatSync(join(folder, 'SKILL.md'));
        if (file.isFile() && file.nlink === 1) result.push({ id, path: `.kite-code/skills/${id}` });
      } catch {
        // Incomplete or concurrently removed entries do not hide their siblings.
      }
    }
  } catch (error) {
    if (!['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
  }
  return result;
}
