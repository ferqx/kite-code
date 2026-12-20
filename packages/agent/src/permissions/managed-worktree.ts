import { existsSync, mkdirSync, readdirSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { JobContext, Json } from '../extensions';
import { AgentError } from '../storage/types';
import type { GitWorktreeHost } from '../tools/git-worktree';
import { inspectWorktreeSource } from '../tools/git-worktree/execution-root';
import {
  canonicalDirectory,
  identity,
  type PathIdentity,
  sameIdentity,
} from '../tools/git-worktree/paths';
import {
  digest,
  type GitWorktreeConfiguration,
  parseGitWorktreeRequest,
  resolveToolWorktreeTarget,
  type WorktreeRequest,
} from '../tools/git-worktree/protocol';

/** Bind managed writes to the dispatched owner and the original Git plan. */
export async function managedWorktreeWrites(
  host: GitWorktreeHost | undefined,
  config: GitWorktreeConfiguration,
  request: WorktreeRequest,
  context: JobContext,
) {
  const plan = request.plan;
  const { defaultRoot, sourceCwd } = config;
  if (
    !plan ||
    !defaultRoot ||
    (request.phase !== 'create' && request.phase !== 'remove') ||
    !host?.createOwner
  )
    return;
  const owner = await host.createOwner(context);
  if (!owner) return;
  const input = parseGitWorktreeRequest(owner.input, owner.id);
  if (!input || input.action !== request.phase) return;
  const { sessionId } = context;
  if (input.action === 'create' && input.path !== undefined) return;
  const target =
    input.action === 'remove'
      ? input.path
      : resolveToolWorktreeTarget({ defaultRoot, sourceCwd, sessionId, key: input.key });
  const token = digest({
    sessionId,
    executionId: owner.id,
    key: `git-worktree/${input.key}`,
    requestDigest: digest({ input, sourceCwd }),
  });
  const evidence = plan.evidence as Record<string, Json>;
  const parent = evidence.parent as Record<string, Json>;
  if (
    request.operationToken !== token ||
    plan.targetPath !== target ||
    plan.sourceCwd !== sourceCwd ||
    (input.action === 'create' &&
      (parent.defaultRoot !== defaultRoot ||
        plan.newBranch !== input.newBranch ||
        plan.baseRef !== input.baseRef))
  )
    throw new AgentError('worktree_authorization_changed');
  const repository = inspectWorktreeSource(sourceCwd);
  if (
    repository.root !== plan.sourceRoot ||
    repository.commonDir !== plan.commonDir ||
    (repository.kind !== 'main' && repository.kind !== 'linked')
  )
    throw new AgentError('worktree_authorization_changed');
  if (process.platform !== 'darwin') {
    const container = dirname(target);
    const slotProof =
      input.action === 'create'
        ? allocateManagedSlot(defaultRoot, container, token, parent, context.signal)
        : undefined;
    if (
      basename(target) !== 'checkout' ||
      !/^worktree-[a-f0-9]{64}$/.test(basename(container)) ||
      (input.action === 'create' && dirname(container) !== resolve(defaultRoot)) ||
      canonicalDirectory(container) !== container ||
      readdirSync(container).some((entry) => {
        if (entry === 'checkout') return input.action !== 'remove';
        if (entry !== '.kite-startup' || input.action !== 'remove') return true;
        const gate = join(container, entry);
        return canonicalDirectory(gate) !== gate || readdirSync(gate).length !== 0;
      }) ||
      canonicalDirectory(repository.commonDir) !== repository.commonDir
    )
      throw new AgentError('worktree_authorization_changed');
    const prepared = evidence.repository as Record<string, Json>;
    const current = identity(container);
    if (
      !sameIdentity(
        prepared.commonIdentity as unknown as PathIdentity,
        repository.commonIdentity,
        false,
      ) ||
      (!slotProof && !sameIdentity(parent.identity as unknown as PathIdentity, current, false)) ||
      (slotProof &&
        slotProof !==
          digest({
            token,
            slot: container,
            dev: current.dev,
            ino: current.ino,
            birthtimeNs: current.birthtimeNs,
          }))
    )
      throw new AgentError('worktree_authorization_changed');
    const roots = [
      { path: container, dev: current.dev, ino: current.ino },
      {
        path: repository.commonDir,
        dev: repository.commonIdentity.dev,
        ino: repository.commonIdentity.ino,
      },
    ].filter(({ path }) => {
      const rest = relative(sourceCwd, path);
      return isAbsolute(rest) || rest === '..' || rest.startsWith('..' + sep);
    });
    return { target, parents: [], commonDir: repository.commonDir, roots, slotProof };
  }
  if (input.action === 'remove') {
    if (canonicalDirectory(target) !== target) return;
    return { target, parents: [], commonDir: repository.commonDir };
  }
  // Do not grant the namespace or Home as writable subtrees. Only mkdir of
  // missing parents is needed, and the worker rechecks its original evidence.
  const parents = [dirname(defaultRoot), defaultRoot].filter((path) => !existsSync(path));
  if (
    digest(parents) !== digest(parent.missingParents) ||
    canonicalDirectory(dirname(parents[0] ?? target)) !== parent.path
  )
    throw new AgentError('worktree_authorization_changed');
  return { target, parents, commonDir: repository.commonDir };
}

// Called only after the mutation Job has been authorized. The OS needs a real
// directory for a bind mount / restricted SID before the worker can start.
export function allocateManagedSlot(
  defaultRoot: string,
  slot: string,
  token: string,
  parent: Record<string, Json>,
  signal: AbortSignal,
) {
  const chain = [dirname(defaultRoot), defaultRoot, slot];
  const recorded = parent.missingParents;
  if (!Array.isArray(recorded) || recorded.length > chain.length)
    throw new AgentError('worktree_authorization_changed');
  const missing = chain.slice(chain.length - recorded.length);
  const anchor = dirname(missing[0] ?? join(slot, 'checkout'));
  if (
    dirname(slot) !== defaultRoot ||
    !/^worktree-[a-f0-9]{64}$/.test(basename(slot)) ||
    digest(missing) !== digest(parent.missingParents) ||
    canonicalDirectory(anchor) !== parent.path ||
    !sameIdentity(parent.identity as unknown as PathIdentity, identity(anchor), anchor === slot)
  )
    throw new AgentError('worktree_authorization_changed');
  if (!missing.length) return;
  let previous = identity(anchor);
  for (const dir of missing) {
    signal.throwIfAborted();
    if (
      canonicalDirectory(dirname(dir)) !== dirname(dir) ||
      !sameIdentity(previous, identity(dirname(dir)), false)
    )
      throw new AgentError('worktree_authorization_changed');
    try {
      mkdirSync(dir, { mode: 0o700 });
    } catch (error) {
      // Concurrent projects may initialize the shared namespace. A slot
      // belongs to this exact operation and must not be adopted on EEXIST.
      if (dir === slot || (error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
    if (canonicalDirectory(dir) !== dir || !sameIdentity(previous, identity(dirname(dir)), false))
      throw new AgentError('worktree_authorization_changed');
    previous = identity(dir);
  }
  const { dev, ino, birthtimeNs } = previous;
  return digest({ token, slot, dev, ino, birthtimeNs });
}
