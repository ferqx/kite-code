import { lstatSync } from 'node:fs';
import { join } from 'node:path';
import { sandboxText } from '../files-native-binding';
import type { commandRequest } from './shell-invocation';
import { defaultShellScope } from './workspace-shell-read';

type Directory = { path: string; dev: string; ino: string };
type Plan = {
  path: string;
  content: string;
  root: { dev: string; ino: string };
};
export function textPlanner(cwd: string, powerShell: boolean, enabled: boolean, major = 0) {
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
      const stat = lstatSync(cwd, { bigint: true });
      if (!stat.isDirectory()) return null;
      return { ...text, root: { dev: String(stat.dev), ino: String(stat.ino) } };
    } catch {
      return null;
    }
  };
}
