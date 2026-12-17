import { realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inspectWorktreeExecutionRoot } from '@kite-ai/agent/shell';
import type { NativeProcessOwner } from '../native-processes';
import { canonicalProtectedPath } from '../protected-path';
import { inside, managedWorktreeName } from './contracts';
import { git } from './git';

/** A checkout found in the registered project's Git metadata, never in Shell stdout. */
export function shellWorktreeBranch(cwd: string, porcelain: string) {
  let nearest: { directory: string; branch: string | null } | undefined;
  for (const record of porcelain.split('\0\0')) {
    const [worktree, ...facts] = record.split('\0');
    if (
      !worktree?.startsWith('worktree ') ||
      facts.some((fact) => /^bare$|^prunable(?: |$)/.test(fact))
    )
      continue;
    const directory = normalize(worktree.slice('worktree '.length));
    if (!isAbsolute(directory)) continue;
    const branch = facts.find((fact) => fact.startsWith('branch refs/heads/'))?.slice(18);
    const value = facts.includes('detached') ? null : branch;
    if (
      value === undefined ||
      (typeof value === 'string' &&
        (!value || Buffer.byteLength(value) > 384 || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value))) ||
      !inside(directory, cwd)
    )
      continue;
    if (!nearest || directory.length > nearest.directory.length)
      nearest = { directory, branch: value };
  }
  return nearest;
}

export async function readShellEnvironmentBranch(
  processes: NativeProcessOwner,
  protectedRoots: readonly string[],
  rootUri: string,
  cwd: string,
  signal: AbortSignal,
): Promise<string | null | undefined> {
  const root = await realpath(fileURLToPath(rootUri));
  const protectedPaths = protectedRoots.map(canonicalProtectedPath);
  const privateData = canonicalProtectedPath(join(homedir(), '.kite-code'));
  const managedDirectory = join(privateData, 'worktrees');
  const isProtected = (path: string, managed = false) =>
    protectedPaths.some(
      (p) => (inside(p, path) || inside(path, p)) && !(managed && p === privateData),
    );
  if (isProtected(root)) return;
  const abort = new AbortController();
  const cancel = () => abort.abort();
  signal.addEventListener('abort', cancel, { once: true });
  try {
    if (signal.aborted) return;
    const read = { abort, entries: new Map() };
    const host = { processes, check: () => signal.throwIfAborted() };
    const result = await git.call(
      host,
      read,
      root,
      ['worktree', 'list', '--porcelain', '-z'],
      65_536,
    );
    if (result.code !== 0 || result.truncated) return;
    const found = shellWorktreeBranch(cwd, result.text);
    if (!found) return;
    const parent = dirname(found.directory);
    const managed =
      managedWorktreeName.test(basename(found.directory)) &&
      (parent === managedDirectory ||
        (process.platform === 'win32' && parent === join(managedDirectory, 'new-conversation')));
    if (isProtected(found.directory, managed) || isProtected(cwd, managed)) return;
    // For the one managed private-directory exception, first prove the exact
    // registration back to this project, before running Git at the checkout.
    if (managed) inspectWorktreeExecutionRoot(root, found.directory);
    if ((await realpath(cwd)) !== cwd) return;
    const top = await git.call(host, read, cwd, ['rev-parse', '--show-toplevel'], 4096);
    if (
      top.code !== 0 ||
      top.truncated ||
      normalize(top.text.replace(/\r?\n$/, '')) !== found.directory
    )
      return;
    const source = await git.call(host, read, root, ['rev-parse', '--show-toplevel'], 4096);
    if (source.code !== 0 || source.truncated) return;
    if (!managed && normalize(source.text.replace(/\r?\n$/, '')) !== found.directory)
      inspectWorktreeExecutionRoot(root, found.directory);
    // Read the branch of the proven checkout, not an old branch listed before a checkout.
    const branch = await git.call(
      host,
      read,
      cwd,
      ['symbolic-ref', '--quiet', '--short', 'HEAD'],
      4096,
    );
    if (branch.truncated) return;
    if (branch.code === 1 && !branch.text) {
      const head = await git.call(host, read, cwd, ['rev-parse', '--verify', 'HEAD'], 128);
      return head.code === 0 &&
        !head.truncated &&
        /^(?:[a-f0-9]{40}|[a-f0-9]{64})\r?\n$/.test(head.text)
        ? null
        : undefined;
    }
    const label = branch.text.replace(/\r?\n$/, '');
    return branch.code === 0 &&
      label &&
      Buffer.byteLength(label) <= 384 &&
      !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(label)
      ? label
      : undefined;
  } finally {
    signal.removeEventListener('abort', cancel);
  }
}
