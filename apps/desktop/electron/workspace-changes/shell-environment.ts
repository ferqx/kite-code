import { createHash } from 'node:crypto';
import { lstatSync } from 'node:fs';
import { realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, normalize } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { inspectGitCheckoutObservation, inspectWorktreeExecutionRoot } from '@kite-ai/agent/shell';
import type {
  ActivityCheckout,
  NativeWorkspaceChangeScope,
} from '../../src/workspace-changes-bridge';
import { type ExecutionRoot, gitScopeKey } from '../git-thread-protocol';
import type { NativeProcessOwner } from '../native-processes';
import { canonicalProtectedPath } from '../protected-path';
import { checkoutIdentity, inside, managedWorktreeName } from './contracts';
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

export async function readActivityCheckout(
  processes: NativeProcessOwner,
  protectedRoots: readonly string[],
  rootUri: string,
  cwd: string,
  signal: AbortSignal,
  expectedCheckoutIdentity?: string,
): Promise<{ directory: string; branch: string | null } | undefined> {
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
    const checkout = inspectGitCheckoutObservation(root, cwd);
    if (!checkout || checkout.directory !== found.directory) return;
    if (
      checkout.directory !== root &&
      (!expectedCheckoutIdentity || checkout.checkoutIdentity !== expectedCheckoutIdentity)
    )
      return;
    if (checkout.branch === null) {
      const head = await git.call(host, read, cwd, ['rev-parse', '--verify', 'HEAD'], 128);
      if (
        head.code !== 0 ||
        head.truncated ||
        !/^(?:[a-f0-9]{40}|[a-f0-9]{64})\r?\n$/.test(head.text)
      )
        return;
    }
    return { directory: checkout.directory, branch: checkout.branch };
  } finally {
    signal.removeEventListener('abort', cancel);
  }
}

// Only a verified receipt can populate this window-local table. A renderer
// passes back a revision, never a directory or a Git administrative path.
export class ActivityCheckouts {
  private readonly roots = new Map<string, { project: string; path: string; epoch?: string }>();

  private inspect(
    scope: NativeWorkspaceChangeScope,
    project: string,
    path: string,
    epoch?: string,
  ) {
    const verified = inspectWorktreeExecutionRoot(fileURLToPath(project), path);
    const commonDir = verified.commonDirectory.path;
    const checkout = {
      identity: checkoutIdentity(lstatSync(path, { bigint: true })),
      commonDir,
      commonIdentity: checkoutIdentity(lstatSync(commonDir, { bigint: true })),
    };
    const digest = createHash('sha256')
      .update(
        JSON.stringify([
          gitScopeKey(scope),
          project,
          path,
          epoch,
          verified.repositoryRevision,
          checkout,
        ]),
      )
      .digest('hex');
    const revision: ActivityCheckout = `activity-${digest}`;
    return { revision, rootUri: pathToFileURL(path).href, checkout };
  }

  register(
    scope: NativeWorkspaceChangeScope,
    project: string,
    path: string,
    epoch?: string,
    expectedCheckoutIdentity?: string,
  ) {
    const root = this.inspect(scope, project, path, epoch);
    // Re-check before creating a fresh activity binding so a replaced checkout
    // cannot inherit links to open its files or changes.
    if (
      expectedCheckoutIdentity &&
      inspectGitCheckoutObservation(fileURLToPath(project), path)?.checkoutIdentity !==
        expectedCheckoutIdentity
    )
      throw Error('workspace_changes_related_changed');
    this.roots.delete(root.revision);
    this.roots.set(root.revision, { project, path, epoch });
    if (this.roots.size > 64) this.roots.delete(this.roots.keys().next().value!);
    return root;
  }

  resolve(
    scope: NativeWorkspaceChangeScope,
    project: string | undefined,
    revision: string,
    epoch?: string,
  ): ExecutionRoot {
    const held = this.roots.get(revision);
    if (
      held &&
      project === held.project &&
      (held.epoch === epoch || (held.epoch === undefined && epoch === '0'))
    ) {
      const root = this.inspect(scope, project, held.path, held.epoch);
      if (root.revision === revision) return root;
    }
    throw Error('workspace_changes_related_changed');
  }
}
