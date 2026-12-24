import { lstatSync } from 'node:fs';
import { isAbsolute, join, relative, sep } from 'node:path';
import { sandboxText } from '../files-native-binding';
import type { commandRequest } from './shell-invocation';
import { defaultShellScope } from './workspace-shell-read';

type Directory = { path: string; dev: string; ino: string };
type Plan = {
  path: string;
  content: string;
  root: { dev: string; ino: string };
  protectedPaths: string[];
};
export function textPlanner(
  cwd: string,
  powerShell: boolean,
  protectedRoots: readonly string[],
  enabled: boolean,
  major = 0,
) {
  return (
    value: NonNullable<ReturnType<typeof commandRequest>>,
    directory: Directory,
  ): Plan | null => {
    if (
      !enabled ||
      value.gui ||
      value.cancellation !== null ||
      !defaultShellScope(value.executionScope) ||
      directory.path !== cwd ||
      (value.workdir !== undefined && value.workdir !== '.')
    )
      return null;
    try {
      const text = sandboxText(value.command, powerShell, major);
      if (!text || lstatSync(join(cwd, text.path), { throwIfNoEntry: false })) return null;
      const protectedPaths: string[] = [];
      for (const root of protectedRoots) {
        const rel = relative(cwd, root);
        if (
          !rel ||
          (relative(root, cwd).split(sep)[0] !== '..' && !isAbsolute(relative(root, cwd)))
        )
          return null;
        if (!isAbsolute(rel) && rel.split(sep)[0] !== '..') {
          if (rel.toLowerCase() === text.path.toLowerCase()) return null;
          protectedPaths.push(rel.split(sep).join('/'));
        }
      }
      const stat = lstatSync(cwd, { bigint: true });
      if (!stat.isDirectory()) return null;
      return { ...text, protectedPaths, root: { dev: String(stat.dev), ino: String(stat.ino) } };
    } catch {
      return null;
    }
  };
}
