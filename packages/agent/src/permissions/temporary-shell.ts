import { lstatSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import type { ShellAction } from './shell-risk-types';
import { temporaryPath, temporaryTarget } from './temporary-paths';

// File operands, not a substring match against the command. An interpreter,
// expansion, network operation or unresolved operand keeps the normal policy.
type Operand = { path: string; write: boolean };
export type TemporaryInvocation = ReadonlyArray<readonly string[]>;
export function literalFileOperands(commands: TemporaryInvocation): Operand[] | undefined {
  const operands: Operand[] = [];
  for (const [command, ...args] of commands) {
    if (!command) return;
    const program = command.replace(/^\/(?:usr\/)?bin\//u, '');
    if (program === 'echo' || program === 'printf') {
      if (program === 'printf' && args[0]?.startsWith('-')) return;
      continue;
    }
    const write = /^(?:mv|cp|rm|rmdir|mkdir|touch|tee|>)$/u.test(program);
    if (!write && !/^(?:cat|wc|ls|stat|head|tail|du|cksum|shasum|<)$/u.test(program)) return;
    let flags = true;
    const paths: string[] = [];
    for (let i = 0; i < args.length; i++) {
      const arg = args[i]!;
      if (flags && arg === '--') {
        flags = false;
        continue;
      }
      if (flags && arg.startsWith('-')) {
        if (
          (program === 'head' || program === 'tail') &&
          /^-[nc]$/u.test(arg) &&
          /^\d+$/u.test(args[i + 1] ?? '')
        ) {
          i++;
          continue;
        }
        if (!/^(?:-[a-zA-Z0-9]+)$/u.test(arg)) return;
        if (write && !/^-[afipRrvn]+$/u.test(arg)) return;
        if (!write && !/^-[alhFtSdrcwnbkmqsu0-9]+$/u.test(arg)) return;
        continue;
      }
      paths.push(arg);
    }
    if (!paths.length) return;
    for (const path of paths) operands.push({ path, write });
  }
  return operands;
}

export function temporaryShellScope(
  roots: readonly string[],
  cwd: string,
  operands: readonly Operand[] | undefined,
  hazards?: readonly ShellAction[],
  workspace?: string,
) {
  if (
    !operands?.length ||
    hazards?.some(
      (h) =>
        h.humanOnly ||
        h.unbound ||
        h.checkout ||
        !['data_loss', 'sensitive_data', 'scope_change'].includes(h.reason),
    )
  )
    return;
  const writes = new Set<string>();
  const proof = [];
  const windowsRoots = new Map<string, { path: string; dev: string; ino: string }>();
  for (const { path, write } of operands) {
    if (
      !path ||
      path.split(/[\\/]/).includes('..') ||
      path.includes('\0') ||
      path.startsWith('\\\\') ||
      path.startsWith('//')
    )
      return;
    const absolute = resolve(cwd, path);
    // A checkout can itself live under TEMP. Its files still belong to the workspace.
    if (workspace) {
      const rel = relative(workspace, absolute);
      if (!isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep)) return;
    }
    const target = temporaryPath(absolute, roots);
    if (!target) return;
    proof.push({ ...target, write });
    if (write) {
      writes.add(target.first);
      if (process.platform === 'win32') {
        // Never apply a persistent directory ACL to the whole machine/user temp.
        const parent = dirname(target.first);
        if (workspace) {
          const child = relative(parent, workspace);
          if (!isAbsolute(child) && child !== '..' && !child.startsWith('..' + sep)) return;
        }
        if (!temporaryTarget(parent, roots)) return;
        const stat = lstatSync(parent, { bigint: true, throwIfNoEntry: false });
        if (!stat?.isDirectory() || stat.isSymbolicLink()) return;
        windowsRoots.set(parent, { path: parent, dev: String(stat.dev), ino: String(stat.ino) });
      }
    }
  }
  return { proof, writes: [...writes], windowsRoots: [...windowsRoots.values()] };
}
