import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { lstat, mkdir, realpath } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { AgentError, type AgentRuntime } from '@kite-ai/agent';
import type { Json } from '@kite-ai/agent/extensions';
import {
  type DesktopStartupWorktreeWorker,
  disposeStartupWorktreeGate,
  fenceStartupWorktreeGate,
  initializeStartupWorktreeGate,
  inspectWorktreeSource,
  isDesktopStartupWorktreeRoot,
  parseGitWorktreeInput,
  readStartupWorktreeGitProgress,
  releaseRecordedWorktreeLock,
  removeOwnedEmptyWorktreeDirectory,
  requestStartupWorktreeStop,
  resolveToolWorktreeTarget,
  type StartupWorktreeCleanup,
  type StartupWorktreeGate,
  type StartupWorktreeGitResults,
  sameWorktreePathIdentity,
  sameWorktreeRepositoryAnchor,
  tryAcquireStartupWorktreeLease,
  validateWorktreePlan,
  type WorktreeFrame,
  type WorktreePlan,
  worktreeContainerRoot,
  worktreeCreateGitArguments,
  worktreeDigest,
  worktreePathIdentity,
} from '@kite-ai/agent/permissions/shell';
import { inspectWorktreeExecutionRoot } from '@kite-ai/agent/shell';
import {
  type AdvanceStartupWorktree,
  type DesktopShellBackend,
  type StartupWorktreeAttempt,
  type StartupWorktreeScope,
  startupWorktreeContinuedLocally,
  startupWorktreeContinuingLocally,
} from '@kite-ai/agent/storage';
import { defaultWindowsPathSecurity } from '@kite-ai/agent/windows-path-security';
import {
  type StartupWorktreeAttemptView,
  type StartupWorktreeChanges,
  type StartupWorktreePort,
  startupWorktreeGitResultsSchema,
} from './desktop-startup-worktree';
import { discoverDesktopWorktrees, worktreePathKey } from './desktop-worktree-discovery';
import type { PermissionManagementPort } from './permission-management';
import { inspectExecutionRoot } from './session-execution-root';
import { createWorktreeHost } from './worktree-host';

interface Mutation {
  token: string;
  plan: WorktreePlan;
}
interface Evidence {
  storageRemoval?: string;
  storageRemoved?: boolean;
  storageUnknown?: boolean;
  anchor?: ReturnType<typeof inspectWorktreeSource>;
  parent?: { path: string; identity: ReturnType<typeof worktreePathIdentity> };
  trustRevision?: string;
  branch?: string;
  customRoot?: string;
  create?: Mutation;
  remove?: Mutation;
  allocation?: StartupWorktreeCleanup['allocation'];
  gitResults?: StartupWorktreeGitResults;
  cleanup?: { outcome: 'retained'; reason: 'worktree_allocation_unverified' };
}
interface CoordinatorOptions {
  runtime: AgentRuntime;
  subjectId: string;
  controlDirectory: string;
  permissions: Pick<PermissionManagementPort, 'readTrust'>;
  shellSelection?: () => Promise<DesktopShellBackend>;
  readCustomRoot?(storeId: string): Promise<string | undefined>;
  worker(input: {
    source: string;
    sessionId: string;
    signal: AbortSignal;
    customRoot?: string;
  }): Promise<DesktopStartupWorktreeWorker>;
}
type OwnedChange = AdvanceStartupWorktree['change'];
type WithoutOwner<T> = T extends OwnedChange ? Omit<T, 'ownerId'> : never;

function facts(record: StartupWorktreeAttempt): Evidence {
  return (record.evidence ?? {}) as unknown as Evidence;
}

function code(error: unknown, fallback: string) {
  const known = (error as { code?: unknown } | null)?.code;
  return typeof known === 'string' && /^[a-z][a-z0-9_]{1,80}$/.test(known) ? known : fallback;
}

function gitResult(frame: WorktreeFrame) {
  if (frame.businessOutcome === 'failed')
    throw new AgentError(code(frame.details, 'worktree_worker_failed'));
  return frame;
}

function terminal(record: StartupWorktreeAttempt) {
  return ['accepted', 'failed', 'cancelled'].includes(record.state);
}

function branchFromList(frame: WorktreeFrame, source: string, baseOid: string): string | undefined {
  const entry = registration(frame, source);
  const name = entry?.head === baseOid ? entry.branch : undefined;
  return typeof name === 'string' && name.startsWith('refs/heads/') ? name.slice(11) : undefined;
}

function registration(frame: WorktreeFrame, target: string) {
  const entries = frame.details.worktrees;
  if (!Array.isArray(entries)) throw new AgentError('worktree_protocol_error');
  return entries.find(
    (entry): entry is Record<string, Json> =>
      !!entry &&
      typeof entry === 'object' &&
      !Array.isArray(entry) &&
      typeof entry.path === 'string' &&
      sameDirectoryPath(entry.path, target),
  );
}

function planFrom(frame: WorktreeFrame, target?: string) {
  if (
    frame.businessOutcome !== 'prepared' ||
    !validateWorktreePlan(frame.plan) ||
    (target !== undefined && !sameDirectoryPath(frame.plan.targetPath, target))
  )
    throw new AgentError('worktree_protocol_error');
  return frame.plan;
}

function parentFrom(plan: WorktreePlan) {
  return (plan.evidence as unknown as { parent: NonNullable<Evidence['parent']> }).parent;
}

function verifyParent(parent: Evidence['parent'], target: string) {
  if (parent) defaultWindowsPathSecurity()?.verifyScopeDirectory(parent.path);
  if (
    !parent ||
    !contains(parent.path, dirname(target)) ||
    !sameWorktreePathIdentity(parent.identity, worktreePathIdentity(parent.path), false)
  )
    throw new AgentError('worktree_target_changed');
}

function contains(parent: string, child: string) {
  const path = relative(parent, child);
  return !isAbsolute(path) && path !== '..' && !path.startsWith(`..${sep}`);
}

function sameDirectoryPath(left: string, right: string) {
  return process.platform === 'win32'
    ? isAbsolute(left) && isAbsolute(right) && relative(left, right) === ''
    : left === right;
}

function checkoutIdentity(identity: { dev: string; ino: string; birthtimeNs: string }) {
  return `${identity.dev}:${identity.ino}:${identity.birthtimeNs}`;
}

async function secureDirectory(path: string) {
  const windows = defaultWindowsPathSecurity();
  if (windows) {
    windows.verifyScopeDirectory(path);
    return;
  }
  if ((await realpath(path)) !== path) throw new AgentError('worktree_target_changed');
  const item = await lstat(path);
  if (
    !item.isDirectory() ||
    item.isSymbolicLink() ||
    item.uid !== process.getuid?.() ||
    (item.mode & 0o022) !== 0
  )
    throw new AgentError('worktree_target_changed');
}

async function ensureDirectory(path: string, allowWindowsScope = false) {
  const windows = defaultWindowsPathSecurity();
  if (windows) {
    windows.verifyScopeDirectory(dirname(path));
    if (allowWindowsScope && existsSync(path)) windows.verifyScopeDirectory(path);
    else windows.createDirectory(path);
    return;
  }
  try {
    await mkdir(path, { mode: 0o700 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }
  await secureDirectory(path);
}

async function targetEntryExists(path: string) {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

function gateFor(mutation: Mutation): StartupWorktreeGate {
  return {
    directory: join(dirname(mutation.plan.targetPath), '.kite-startup', mutation.token),
    token: mutation.token,
  };
}

/** Paired Service owns all work following the durable submit, independently of HTTP or windows. */
export function createDesktopStartupWorktreeCoordinator(options: CoordinatorOptions) {
  const { runtime, subjectId } = options;
  const ownerId = randomUUID();
  const service = new AbortController();
  const jobs = new Map<string, AbortController>();
  const drives = new Map<string, { lane: 'preparation' | 'cleanup'; task: Promise<void> }>();
  const retry = new Map<string, { due: number; delay: number }>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running: Promise<void> | undefined;
  let wake = false;
  let lease: ReturnType<typeof tryAcquireStartupWorktreeLease>;
  const scope = (expectedStoreId: string, commandId: string): StartupWorktreeScope => ({
    expectedStoreId,
    commandId,
    subjectId,
  });
  const recordScope = (record: StartupWorktreeAttempt) => scope(record.storeId, record.commandId);
  const read = async (record: StartupWorktreeAttempt) => {
    const latest = await runtime.getStartupWorktree(recordScope(record));
    if (!latest) throw new AgentError('startup_worktree_missing');
    return latest;
  };
  function receipt(record: StartupWorktreeAttempt): StartupWorktreeAttemptView {
    const evidence = facts(record);
    const progress =
      !evidence.gitResults &&
      evidence.create &&
      jobs.has(record.commandId) &&
      validateWorktreePlan(evidence.create.plan)
        ? readStartupWorktreeGitProgress(gateFor(evidence.create))
        : undefined;
    const live = progress && startupWorktreeGitResultsSchema.safeParse(progress.results);
    const gitResults = evidence.gitResults ?? (live?.success ? live.data : undefined);
    const branch = evidence.branch ?? record.startBranch;
    const phase =
      record.state === 'queued' || record.state === 'ready'
        ? 'creating'
        : record.state === 'cleaning' && record.cancellationCommandId && jobs.has(record.commandId)
          ? 'cancelling'
          : record.state;
    return {
      storeId: record.storeId,
      workspaceId: record.workspaceId,
      sessionId: record.sessionId,
      creationCommandId: record.creationCommandId,
      commandId: record.commandId,
      ...((record.code === startupWorktreeContinuingLocally ||
        record.code === startupWorktreeContinuedLocally) &&
        record.cancellationCommandId && { continuationCommandId: record.cancellationCommandId }),
      revision: record.revision,
      phase,
      ...(record.startBranch ? { startBranch: record.startBranch } : {}),
      ...(branch ? { branch } : {}),
      ...(live?.success && progress && { gitProgressRevision: progress.revision }),
      ...(record.targetUri && record.baseOid
        ? {
            gitCommands: {
              ...worktreeCreateGitArguments(
                evidence.create?.plan.targetPath ?? fileURLToPath(record.targetUri),
                record.baseOid,
              ),
              verified: !!record.identity,
              ...(gitResults && { results: gitResults }),
            },
          }
        : {}),
      ...(record.code ? { code: record.code } : {}),
    };
  }

  function change(record: StartupWorktreeAttempt, operation: WithoutOwner<OwnedChange>) {
    return runtime.advanceStartupWorktree({
      ...recordScope(record),
      expectedRevision: record.revision,
      change: { ...operation, ownerId },
    });
  }

  function evidence(value: Evidence) {
    return value as unknown as Json;
  }

  async function trust(record: StartupWorktreeAttempt) {
    const permission = await options.permissions.readTrust({
      workspaceOnly: true,
      ...recordScope(record),
      workspaceId: record.workspaceId,
    });
    if (!permission.trusted) throw new AgentError('workspace_untrusted');
    if (
      facts(record).trustRevision !== undefined &&
      facts(record).trustRevision !== permission.revision
    )
      throw new AgentError('workspace_trust_changed');
    return permission;
  }

  async function inspectSource(record: StartupWorktreeAttempt) {
    const workspace = await runtime.getWorkspace(record.workspaceId);
    if (!workspace) throw new AgentError('workspace_missing');
    defaultWindowsPathSecurity()?.verifyScopeDirectory(fileURLToPath(workspace.rootUri));
    const source = await inspectExecutionRoot(workspace.rootUri);
    if (
      record.source &&
      (record.source.rootUri !== source.rootUri ||
        record.source.identity.dev !== source.identity.dev ||
        record.source.identity.ino !== source.identity.ino)
    )
      throw new AgentError('worktree_root_changed');
    const anchor = inspectWorktreeSource(source.root);
    if (anchor.kind === 'bare' || !sameDirectoryPath(anchor.root, source.root))
      throw new AgentError('not_git_repository');
    const previous = facts(record).anchor;
    if (previous && !sameWorktreeRepositoryAnchor(previous, anchor))
      throw new AgentError('worktree_root_changed');
    return { source, anchor };
  }

  function token(record: StartupWorktreeAttempt, phase: string) {
    return worktreeDigest([record.storeId, record.commandId, ownerId, record.revision, phase]);
  }

  async function list(
    record: StartupWorktreeAttempt,
    worker: DesktopStartupWorktreeWorker,
    signal: AbortSignal,
  ) {
    return gitResult(
      await worker.execute(
        {
          phase: 'list',
          operationToken: token(record, 'list'),
          input: { action: 'list' },
        },
        { signal },
      ),
    );
  }

  async function prepareCreate(
    record: StartupWorktreeAttempt,
    worker: DesktopStartupWorktreeWorker,
    source: string,
    signal: AbortSignal,
  ) {
    const ref =
      record.baseOid ?? (record.startBranch ? `refs/heads/${record.startBranch}` : 'HEAD');
    const input = parseGitWorktreeInput({
      action: 'create',
      key: worktreeDigest(record.commandId),
      baseRef: ref,
    });
    if (!input) throw new AgentError('worktree_invalid_branch');
    const savedTarget = record.targetUri ? fileURLToPath(record.targetUri) : undefined;
    const defaultRoot = savedTarget ? worktreeContainerRoot(savedTarget) : worker.defaultRoot;
    const target = resolveToolWorktreeTarget({
      defaultRoot,
      sourceCwd: source,
      sessionId: record.sessionId,
      key: worktreeDigest([record.storeId, record.commandId]),
    });
    if (savedTarget && !sameDirectoryPath(target, savedTarget))
      throw new AgentError('worktree_target_changed');
    const plan = planFrom(
      gitResult(
        await worker.execute(
          {
            phase: 'prepare_create',
            operationToken: token(record, 'prepare_create'),
            input,
            resolvedTarget: { path: target, defaultRoot },
          },
          { signal },
        ),
      ),
      savedTarget,
    );
    if (!plan.baseOid || (record.baseOid && plan.baseOid !== record.baseOid) || plan.newBranch)
      throw new AgentError('worktree_protocol_error');
    return plan;
  }

  async function preflight(record: StartupWorktreeAttempt) {
    const [permission, { source, anchor }, customRoot] = await Promise.all([
      trust(record),
      inspectSource(record),
      options.readCustomRoot?.(record.storeId),
    ]);
    const worker = await options.worker({
      source: source.root,
      sessionId: record.sessionId,
      signal: service.signal,
      customRoot,
    });
    const initial = await list(record, worker, service.signal);
    const plan = await prepareCreate(record, worker, source.root, service.signal);
    const branch = record.startBranch ?? branchFromList(initial, source.root, plan.baseOid!);
    if (
      !sameDirectoryPath(plan.commonDir, anchor.commonDir) ||
      !sameDirectoryPath(plan.sourceRoot, source.root) ||
      (customRoot && !sameDirectoryPath(worktreeContainerRoot(plan.targetPath), customRoot)) ||
      !sameWorktreeRepositoryAnchor(anchor, inspectWorktreeSource(source.root))
    )
      throw new AgentError('worktree_root_changed');
    return {
      source: { rootUri: source.rootUri, identity: source.identity },
      targetUri: pathToFileURL(plan.targetPath).href,
      baseOid: plan.baseOid!,
      trustRevision: permission.revision,
      evidence: evidence({
        anchor,
        parent: parentFrom(plan),
        trustRevision: permission.revision,
        ...(customRoot ? { customRoot } : {}),
        ...(branch ? { branch } : {}),
      }),
    };
  }

  function fenced(mutation?: Mutation) {
    if (!mutation) return;
    if (!validateWorktreePlan(mutation.plan)) throw new AgentError('worktree_protocol_error');
    const state = fenceStartupWorktreeGate(gateFor(mutation));
    if (state.state === 'busy') throw new AgentError('startup_worktree_process_busy');
    return state.journal;
  }

  function hasMutationCheckpoint(journal: ReturnType<typeof fenced>) {
    return !!(
      journal?.allocation ||
      journal?.repositoryLockStarted ||
      journal?.repositoryLock ||
      journal?.frame
    );
  }

  function releaseLock(record: StartupWorktreeAttempt, mutation?: Mutation) {
    const journal = fenced(mutation);
    if (journal?.repositoryLock) {
      const anchor = inspectWorktreeSource(fileURLToPath(record.source!.rootUri));
      if (!facts(record).anchor || !sameWorktreeRepositoryAnchor(facts(record).anchor!, anchor))
        throw new AgentError('worktree_root_changed');
      releaseRecordedWorktreeLock(anchor.commonDir, journal.repositoryLock);
    }
    return journal;
  }

  async function retainGitResults(
    record: StartupWorktreeAttempt,
    gitResults: StartupWorktreeGitResults | undefined,
  ) {
    const saved = facts(record);
    if (!gitResults || saved.gitResults) return record;
    const parsed = startupWorktreeGitResultsSchema.safeParse(gitResults);
    if (!parsed.success) return record;
    for (const result of Object.values(parsed.data)) if (result) delete result.running;
    return change(record, {
      kind: 'record',
      evidence: evidence({ ...saved, gitResults: parsed.data }),
    });
  }

  async function runMutation(
    worker: DesktopStartupWorktreeWorker,
    phase: 'create' | 'remove',
    mutation: Mutation,
    signal: AbortSignal,
    cleanup?: StartupWorktreeCleanup,
  ) {
    const gate = gateFor(mutation);
    signal.throwIfAborted();
    initializeStartupWorktreeGate(gate);
    signal.throwIfAborted();
    try {
      await worker.execute(
        {
          phase,
          operationToken: mutation.token,
          plan: mutation.plan,
          planDigest: worktreeDigest(mutation.plan),
        },
        {
          signal,
          gate,
          cleanup,
          writableRoot: dirname(mutation.plan.targetPath),
          repositoryWriteRoot: mutation.plan.commonDir,
        },
      );
    } catch {
      // This receipt can be lost after launch. Only the fenced worker journal decides the result.
    }
  }

  async function beginCreate(record: StartupWorktreeAttempt) {
    const abort = new AbortController();
    const signal = AbortSignal.any([service.signal, abort.signal]);
    jobs.set(record.commandId, abort);
    try {
      const [, { source }] = await Promise.all([trust(record), inspectSource(record)]);
      const target = fileURLToPath(record.targetUri!);
      const parent = worktreeContainerRoot(target);
      const { parent: originalParent, customRoot } = facts(record);
      verifyParent(originalParent, target);
      const worker = await options.worker({
        source: source.root,
        sessionId: record.sessionId,
        signal,
        customRoot,
      });
      if (customRoot) {
        if (!sameDirectoryPath(parent, customRoot)) throw new AgentError('worktree_target_changed');
      } else {
        if (!isDesktopStartupWorktreeRoot(parent, worker.defaultRoot))
          throw new AgentError('worktree_target_changed');
        const namespace = dirname(worker.defaultRoot);
        await secureDirectory(dirname(namespace));
        await ensureDirectory(namespace, true);
      }
      await ensureDirectory(parent);
      if (parent !== dirname(target)) await ensureDirectory(dirname(target));
      await ensureDirectory(join(dirname(target), '.kite-startup'));
      const plan = await prepareCreate(record, worker, source.root, signal);
      verifyParent(originalParent, target);
      const create = { token: token(record, 'create'), plan };
      const prepared = await change(record, {
        kind: 'record',
        evidence: evidence({ ...facts(record), create }),
      });
      await trust(prepared);
      if ((await read(prepared)).state === 'creating')
        await runMutation(worker, 'create', create, signal);
    } finally {
      jobs.delete(record.commandId);
    }
  }

  async function verifyTarget(
    record: StartupWorktreeAttempt,
    signal: AbortSignal,
    expected: { dev: string; ino: string },
  ) {
    const { source } = await inspectSource(record);
    const target = fileURLToPath(record.targetUri!);
    const checked = inspectWorktreeExecutionRoot(source.root, target);
    if (
      !sameDirectoryPath(checked.path, target) ||
      checked.identity.dev !== expected.dev ||
      checked.identity.ino !== expected.ino
    )
      throw new AgentError('worktree_target_changed');
    const worker = await options.worker({
      source: source.root,
      sessionId: record.sessionId,
      signal,
    });
    const item = registration(await list(record, worker, signal), target);
    if (item?.head !== record.baseOid || item?.detached !== true || item?.locked || item?.prunable)
      throw new AgentError('worktree_target_changed');
    return checked.identity;
  }

  async function noOccupancy(record: StartupWorktreeAttempt, target: string) {
    const occupancy = await createWorktreeHost(() => runtime, {
      sessionId: record.sessionId,
      targetUri: record.targetUri!,
    }).readRegisteredWorkspaceRoots(target);
    if (occupancy.roots.some((path) => contains(target, path) || contains(path, target)))
      throw new AgentError('worktree_occupied');
  }

  async function inspectCleanupTarget(record: StartupWorktreeAttempt) {
    const signal = service.signal;
    const { source } = await inspectSource(record);
    const target = fileURLToPath(record.targetUri!);
    const worker = await options.worker({
      source: source.root,
      sessionId: record.sessionId,
      signal,
      customRoot: facts(record).customRoot,
    });
    const registered = registration(await list(record, worker, signal), target);
    return { target, worker, registered };
  }

  async function cleanup(record: StartupWorktreeAttempt) {
    const create = releaseLock(record, facts(record).create);
    record = await retainGitResults(record, create?.gitResults);
    const old = facts(record);
    releaseLock(record, old.remove);
    if (old.create && record.targetUri) {
      const signal = service.signal;
      const { target, worker, registered } = await inspectCleanupTarget(record);
      const allocation = old.allocation ?? create?.allocation;
      if (
        !allocation &&
        !old.remove &&
        create &&
        !hasMutationCheckpoint(create) &&
        (registered || (await targetEntryExists(target)))
      ) {
        // A fenced journal without an allocation cannot prove ownership of any
        // remaining directory or Git entry.
        await change(await read(record), {
          kind: 'settled',
          evidence: evidence({
            ...old,
            cleanup: { outcome: 'retained', reason: 'worktree_allocation_unverified' },
          }),
        });
        return;
      }
      let current: ReturnType<typeof worktreePathIdentity> | undefined;
      try {
        current = worktreePathIdentity(target);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
      if (current || registered) {
        if (!current || !allocation || !sameWorktreePathIdentity(allocation, current, false))
          throw new AgentError('worktree_target_changed');
        await noOccupancy(record, target);
        await runtime.cleanupStartupWorktreeWorkingInputs({ ...recordScope(record), ownerId });
        if (!registered) {
          removeOwnedEmptyWorktreeDirectory(target, allocation);
        } else {
          const input = parseGitWorktreeInput({
            action: 'remove',
            key: worktreeDigest(record.commandId),
            path: target,
          })!;
          const cleanup = {
            allocation,
            baseOid: record.baseOid!,
            partial: !old.allocation && create?.frame?.details.mutation !== 'completed',
          };
          const plan = planFrom(
            gitResult(
              await worker.execute(
                {
                  phase: 'prepare_remove',
                  operationToken: token(record, 'prepare_remove'),
                  input,
                },
                { signal, cleanup },
              ),
            ),
            target,
          );
          if (!old.anchor || !sameDirectoryPath(plan.commonDir, old.anchor.commonDir))
            throw new AgentError('worktree_root_changed');
          await noOccupancy(record, target);
          if (old.remove) disposeStartupWorktreeGate(gateFor(old.remove));
          const remove = { token: token(record, 'remove'), plan };
          record = await change(record, { kind: 'record', evidence: evidence({ ...old, remove }) });
          await runMutation(worker, 'remove', remove, signal, cleanup);
          const removal = releaseLock(record, remove);
          if (removal?.frame?.businessOutcome !== 'succeeded')
            throw new AgentError(code(removal?.frame?.details, 'worktree_cleanup_retry'));
        }
      }
    }
    const remaining = facts(record);
    if (remaining.remove) disposeStartupWorktreeGate(gateFor(remaining.remove));
    if (remaining.create) disposeStartupWorktreeGate(gateFor(remaining.create));
    await change(await read(record), { kind: 'settled' });
  }

  async function loseAdmission(record: StartupWorktreeAttempt, error: unknown) {
    const latest = await read(record);
    if (terminal(latest) || latest.state === 'cleaning') return;
    await change(latest, { kind: 'cleaning', reason: code(error, 'worktree_creation_failed') });
  }

  async function drive(initial: StartupWorktreeAttempt) {
    let record = initial;
    if (record.ownerId && record.ownerId !== ownerId) {
      const old = facts(record);
      if (record.cancellationCommandId && old.create)
        requestStartupWorktreeStop(gateFor(old.create));
      const receipt = fenced(old.create);
      fenced(old.remove);
      const resumableDispatch =
        record.state === 'creating' &&
        !old.allocation &&
        !old.remove &&
        !hasMutationCheckpoint(receipt)
          ? old.create
          : undefined;
      const priorTarget = resumableDispatch && (await inspectCleanupTarget(record));
      const targetRemains =
        priorTarget && (priorTarget.registered || (await targetEntryExists(priorTarget.target)));
      record = await change(record, { kind: 'reclaim', priorOwnerId: initial.ownerId! });
      // Cold takeover may continue the same frozen intent only when the fenced original
      // has no mutation checkpoint and there is no remaining directory or registration.
      if (resumableDispatch) {
        if (targetRemains) {
          await change(record, { kind: 'cleaning', reason: 'worktree_creation_failed' });
          return;
        }
        disposeStartupWorktreeGate(gateFor(resumableDispatch));
        const { create: _old, ...withoutDispatch } = old;
        record = await change(record, { kind: 'record', evidence: evidence(withoutDispatch) });
      }
    }
    if (record.state === 'cleaning') {
      if (!record.ownerId) record = await change(record, { kind: 'claimCleanup' });
      await cleanup(record);
      return;
    }
    try {
      if (record.state === 'queued') record = await change(record, { kind: 'creating' });
      if (record.state === 'creating') {
        if (!facts(record).create) await beginCreate(record);
        record = await read(record);
        if (record.state !== 'creating') return;
        const create = facts(record).create;
        const result = releaseLock(record, create);
        if (
          create &&
          result?.frame?.businessOutcome === 'failed' &&
          result.frame.details.code === 'worktree_busy' &&
          result.frame.details.mutation === 'not_started' &&
          !result.allocation
        ) {
          // The repository writer is separate from this attempt. A fenced worker
          // with no allocation can prepare again after the other writer releases it.
          disposeStartupWorktreeGate(gateFor(create));
          const { create: _old, ...withoutDispatch } = facts(record);
          await change(record, { kind: 'record', evidence: evidence(withoutDispatch) });
          throw new AgentError('startup_worktree_process_busy');
        }
        record = await retainGitResults(record, result?.gitResults);
        if (result?.frame?.businessOutcome !== 'succeeded' || !result.allocation)
          throw new AgentError(code(result?.frame?.details, 'worktree_creation_failed'));
        await trust(record);
        const identity = await verifyTarget(record, service.signal, result.allocation);
        record = await change(record, {
          kind: 'ready',
          identity,
          evidence: evidence({ ...facts(record), allocation: result.allocation }),
        });
      }
      if (record.state === 'ready') {
        const abort = new AbortController();
        const signal = AbortSignal.any([service.signal, abort.signal]);
        jobs.set(record.commandId, abort);
        try {
          await trust(record);
          const create = facts(record).create;
          if (create && facts(record).allocation) disposeStartupWorktreeGate(gateFor(create));
          if (record.request?.files?.length) {
            await runtime.prepareWorkingInputs(
              {
                ...recordScope(record),
                targetSessionId: record.sessionId,
                files: record.request.files,
                signal,
              },
              { startupWorktreeCommandId: record.commandId, ownerId },
            );
          }
          await verifyTarget(record, signal, record.identity!);
          await trust(record);
          signal.throwIfAborted();
          await runtime.commitStartupWorktree({
            ...recordScope(record),
            expectedRevision: record.revision,
            ownerId,
          });
        } finally {
          jobs.delete(record.commandId);
        }
      }
    } catch (error) {
      if (service.signal.aborted || code(error, '') === 'startup_worktree_changed') return;
      if (code(error, '') === 'startup_worktree_process_busy') throw error;
      await loseAdmission(record, error);
    }
  }

  async function attempts(expectedStoreId: string, sessionId?: string, pendingOnly = false) {
    let afterSeq: string | undefined;
    const active: StartupWorktreeAttempt[] = [];
    const settled: StartupWorktreeAttempt[] = [];
    for (;;) {
      const page = await runtime.listStartupWorktrees({
        expectedStoreId,
        subjectId,
        sessionId,
        pendingOnly,
        afterSeq,
        limit: 200,
      });
      for (const record of page) {
        if (record.storeId !== expectedStoreId) continue;
        if (terminal(record) && !(pendingOnly && facts(record).storageRemoval))
          settled.push(record);
        else active.push(record);
      }
      if (settled.length > 512) settled.splice(0, settled.length - 512);
      if (page.length < 200) {
        if (pendingOnly) return active;
        const current = active.slice(-512);
        const history = settled.slice(Math.max(0, settled.length + current.length - 512));
        return [...history, ...current].sort((a, b) => (BigInt(a.seq) < BigInt(b.seq) ? -1 : 1));
      }
      afterSeq = page.at(-1)!.seq;
    }
  }

  async function sweep() {
    const { storeId } = await runtime.getMetadata();
    lease ??= tryAcquireStartupWorktreeLease(
      options.controlDirectory,
      worktreeDigest([storeId, subjectId]),
    );
    if (!lease) return;
    const pending = await attempts(storeId, undefined, true);
    const current = new Map(pending.map(({ commandId, state }) => [commandId, state]));
    for (const id of retry.keys()) if (!current.has(id)) retry.delete(id);
    // A durably cancelled drive can still be winding down. Count it in the
    // cleanup lane so a new preparation can run under the same Git writer lock.
    const occupied = new Set(
      [...drives].map(([id, { lane }]) => (current.get(id) === 'cleaning' ? 'cleanup' : lane)),
    );
    for (const record of pending) {
      if (service.signal.aborted) return;
      const { commandId, state } = record;
      const recovering = state === 'accepted' && !!facts(record).storageRemoval;
      const lane = state === 'cleaning' || recovering ? 'cleanup' : 'preparation';
      if (
        state === 'reserved' ||
        removals.has(commandId) ||
        occupied.has(lane) ||
        drives.has(commandId) ||
        (retry.get(commandId)?.due ?? 0) > Date.now()
      )
        continue;
      occupied.add(lane);
      const task = (recovering ? settleRemoval(record) : drive(record))
        .then(
          () => {
            retry.delete(commandId);
          },
          () => {
            const delay = Math.min((retry.get(commandId)?.delay ?? 250) * 2, 30_000);
            retry.set(commandId, { due: Date.now() + delay, delay });
          },
        )
        .finally(() => {
          drives.delete(commandId);
          schedule();
        });
      drives.set(commandId, { lane, task });
    }
  }

  function schedule() {
    if (service.signal.aborted) return;
    if (running) {
      wake = true;
      return;
    }
    clearTimeout(timer);
    running = sweep()
      .catch(() => {})
      .finally(() => {
        running = undefined;
        if (service.signal.aborted) return;
        const timeout = wake ? 0 : 1000;
        wake = false;
        timer = setTimeout(schedule, timeout);
        timer.unref();
      });
  }

  async function failReservation(
    record: StartupWorktreeAttempt,
    reason: string,
    preparedInput?: Extract<OwnedChange, { kind: 'cleaning' }>['preparedInput'],
  ) {
    try {
      // A failure for a reservation must not revoke an already admitted input.
      await change(record, { kind: 'cleaning', reason, preparedInput });
    } catch (error) {
      if (code(error, '') !== 'startup_worktree_changed') throw error;
    }
    schedule();
    return { attempts: [receipt(await read(record))] };
  }

  async function relatedChanges(
    expectedStoreId: string,
    sessionId: string,
    workspaceId: string,
  ): Promise<StartupWorktreeChanges | undefined> {
    const session = await runtime.getSession(sessionId);
    if (!session || session.deletedAt !== null || session.workspaceId !== workspaceId) return;
    const original = (await attempts(expectedStoreId, sessionId)).find(
      (attempt) => attempt.state === 'accepted' && attempt.workspaceId === workspaceId,
    );
    if (!original?.source || !original.targetUri || !original.identity) return;
    const { source, targetUri, identity, commandId, revision } = original;
    const { anchor, allocation } = facts(original);
    if (!anchor) return;
    const workspace = await runtime.getWorkspace(workspaceId);
    if (
      !workspace ||
      !sameDirectoryPath(fileURLToPath(workspace.rootUri), fileURLToPath(source.rootUri))
    )
      return;
    const root = await runtime.getSessionExecutionRoot({ sessionId });
    const current = root.effectiveRootUri === source.rootUri ? 'source' : 'worktree';
    if (
      root.workspaceId !== workspaceId ||
      (current === 'worktree' && root.effectiveRootUri !== targetUri)
    )
      return;
    const accepted = await runtime.getSessionExecutionRoot({ sessionId, epoch: '1' });
    if (
      accepted.workspaceId !== workspaceId ||
      accepted.effectiveRootUri !== targetUri ||
      accepted.identity?.dev !== identity.dev ||
      accepted.identity.ino !== identity.ino
    )
      return;

    async function inspect(
      role: 'source' | 'worktree',
      expected: NonNullable<StartupWorktreeAttempt['source']>,
      repository: NonNullable<Evidence['anchor']>,
    ): Promise<StartupWorktreeChanges['source']> {
      const { rootUri } = expected;
      try {
        const physical = await inspectExecutionRoot(rootUri);
        if (
          physical.identity.dev !== expected.identity.dev ||
          physical.identity.ino !== expected.identity.ino
        )
          return { rootUri, state: 'changed' };
        const checkout = inspectWorktreeSource(physical.root);
        const matches =
          role === 'source'
            ? sameWorktreeRepositoryAnchor(repository, checkout)
            : checkout.kind === 'linked' &&
              sameDirectoryPath(checkout.commonDir, repository.commonDir) &&
              sameWorktreePathIdentity(checkout.commonIdentity, repository.commonIdentity, false) &&
              (!allocation || sameWorktreePathIdentity(checkout.rootIdentity, allocation, false));
        if (!matches) return { rootUri, state: 'changed' };
        return {
          rootUri,
          state: 'ready',
          identity: checkoutIdentity(checkout.rootIdentity),
          revision: worktreeDigest([commandId, revision, root.epoch, role]),
        };
      } catch (error) {
        const failure = (error as NodeJS.ErrnoException).code;
        if (failure === 'ENOENT' || failure === 'ENOTDIR') return { rootUri, state: 'missing' };
        if (failure === 'execution_root_changed') return { rootUri, state: 'changed' };
        return { rootUri, state: 'unavailable' };
      }
    }
    const [sourceCheckout, worktreeCheckout] = await Promise.all([
      inspect('source', source, anchor),
      inspect('worktree', { rootUri: targetUri, identity }, anchor),
    ]);
    const latest = await runtime.getSessionExecutionRoot({ sessionId });
    if (latest.epoch !== root.epoch || (await runtime.getMetadata()).storeId !== expectedStoreId)
      throw new AgentError('execution_root_changed');
    return {
      storeId: expectedStoreId,
      sessionId,
      workspaceId,
      current,
      commonDir: anchor.commonDir,
      commonIdentity: checkoutIdentity(anchor.commonIdentity),
      source: sourceCheckout,
      worktree: worktreeCheckout,
    };
  }

  // A storage deletion never reuses the partial-checkout recovery mode. Only
  // the ordinary, fully checked Git removal may run after user confirmation.
  type StorageRequest = Extract<
    Parameters<StartupWorktreePort>[0],
    { operation: 'storageList' | 'storageInspect' | 'storageRemove' }
  >;
  type StorageResult = NonNullable<Awaited<ReturnType<StartupWorktreePort>>['storage']>;
  const removals = new Map<string, Promise<StorageResult>>();
  function storageRow(record: StartupWorktreeAttempt): StorageResult['rows'][number] {
    return {
      commandId: record.commandId,
      path: fileURLToPath(record.targetUri!),
      status: 'checking',
    };
  }

  // The dialog only needs the current session and target identity. Defer Git and the
  // recursive file proof to the confirmed operation.
  async function storagePreview(record: StartupWorktreeAttempt) {
    const target = fileURLToPath(record.targetUri!);
    const session = await runtime.getSession(record.sessionId);
    if (!session || session.parentSessionId !== null || session.workspaceId !== record.workspaceId)
      throw new AgentError('worktree_target_changed');
    const owner = session.deletedAt === null ? session : undefined;
    const occupied = await runtime.listSessionExecutionRoots({
      expectedStoreId: record.storeId,
      target,
      storageRemoval: true,
      ...(owner
        ? {
            removalOwner: {
              commandId: record.commandId,
              sessionId: record.sessionId,
              revision: owner.controlRevision,
              nextSeq: owner.nextSeq,
            },
          }
        : {}),
    });
    if (occupied.occupiedPath) throw new AgentError('worktree_occupied');
    const fingerprint = worktreeDigest([
      record.storeId,
      record.commandId,
      record.revision,
      target,
      worktreePathIdentity(target),
      owner ? [record.sessionId, owner.controlRevision, owner.nextSeq, owner.title] : null,
    ]);
    return { fingerprint, owner };
  }

  async function prepareStorageRemoval(record: StartupWorktreeAttempt, notAfter: number) {
    const target = fileURLToPath(record.targetUri!);
    const { anchor, allocation, customRoot } = facts(record);
    if (!anchor || !allocation || !record.identity || !record.source)
      throw new AgentError('worktree_target_changed');
    const workspace = await runtime.getWorkspace(record.workspaceId);
    const source = workspace
      ? (await inspectSource(record)).source
      : await inspectExecutionRoot(record.source.rootUri);
    if (workspace) await trust(record);
    if (!sameWorktreeRepositoryAnchor(anchor, inspectWorktreeSource(source.root)))
      throw new AgentError('worktree_root_changed');
    const observed = worktreePathIdentity(target);
    if (
      !sameWorktreePathIdentity(allocation, observed, false) ||
      record.identity.dev !== observed.dev ||
      record.identity.ino !== observed.ino
    )
      throw new AgentError('worktree_target_changed');
    const signal = service.signal;
    const worker = await options.worker({
      source: source.root,
      sessionId: record.sessionId,
      signal,
      customRoot,
    });
    const input = parseGitWorktreeInput({
      action: 'remove',
      key: worktreeDigest(record.commandId),
      path: target,
    });
    if (!input) throw new AgentError('worktree_protocol_error');
    const plan = planFrom(
      gitResult(
        await worker.execute(
          { phase: 'prepare_remove', operationToken: token(record, 'storageInspect'), input },
          { signal, cleanup: { desktopRemoval: true, allocation, notAfter } },
        ),
      ),
      target,
    );
    const proof = (plan.evidence as { target?: { identity: typeof observed } }).target;
    if (
      plan.action !== 'remove' ||
      !proof ||
      !sameWorktreePathIdentity(allocation, proof.identity, false) ||
      !sameDirectoryPath(plan.commonDir, anchor.commonDir)
    )
      throw new AgentError('worktree_target_changed');
    return { worker, plan, allocation, workspace };
  }

  // A lost reply can only be reconciled from the original gate. Never re-run Git.
  async function settleRemoval(record: StartupWorktreeAttempt) {
    const saved = facts(record);
    const key = saved.storageRemoval;
    if (!key || !record.targetUri || !record.source || !/^[a-f0-9]{64}$/.test(key))
      throw new AgentError('worktree_protocol_error');
    const gate = {
      directory: join(dirname(fileURLToPath(record.targetUri)), '.kite-startup', key),
      token: key,
    };
    const state = fenceStartupWorktreeGate(gate);
    if (state.state === 'busy') throw new AgentError('worktree_busy');
    const journal = state.journal;
    if (journal?.repositoryLock) {
      const anchor = inspectWorktreeSource(fileURLToPath(record.source.rootUri));
      if (!saved.anchor || !sameWorktreeRepositoryAnchor(saved.anchor, anchor))
        throw new AgentError('worktree_root_changed');
      releaseRecordedWorktreeLock(anchor.commonDir, journal.repositoryLock);
    }
    const removed =
      journal?.frame?.businessOutcome === 'succeeded' && journal.frame.details.removed === true;
    const unknown =
      !!journal?.repositoryLockStarted &&
      !removed &&
      journal.frame?.details.mutation !== 'not_started';
    await change(record, { kind: 'finishRemoval', token: key, removed, unknown });
    disposeStartupWorktreeGate(gate);
    return removed;
  }

  async function discover(storeId: string, initial?: StartupWorktreeAttempt[]) {
    // Include pending and retired allocations when filtering disk entries. A late Git
    // registration must not create a duplicate while an operation is in progress.
    const registered = new Set<string>();
    let batch = initial;
    let afterSeq = '0';
    for (;;) {
      batch ??= await runtime.listStartupWorktrees({
        expectedStoreId: storeId,
        subjectId,
        afterSeq,
        limit: 512,
      });
      for (const record of batch) {
        if (record.targetUri) registered.add(worktreePathKey(fileURLToPath(record.targetUri)));
      }
      if (batch.length < 512) break;
      afterSeq = batch.at(-1)!.seq;
      batch = undefined;
    }
    let root: string | undefined;
    try {
      root = await options.readCustomRoot?.(storeId);
    } catch {
      return [];
    }
    return discoverDesktopWorktrees(root, registered);
  }

  // A cached list row is only a display hint. Removal always rediscovers the checkout.
  const listedDiscoveries = new Map<string, Awaited<ReturnType<typeof discover>>[number]>();
  const removedDiscoveries = new Set<string>();
  async function manageDiscoveredTree(
    input: Exclude<StorageRequest, { operation: 'storageList' }>,
  ): Promise<StorageResult> {
    const { expectedStoreId: storeId, commandId } = input;
    const hint =
      input.operation === 'storageInspect' && !removals.has(commandId)
        ? listedDiscoveries.get(commandId)
        : undefined;
    const row = hint ?? (await discover(storeId)).find((item) => item.commandId === commandId);
    if (!row) {
      if (input.operation === 'storageInspect' && removedDiscoveries.has(commandId))
        return { storeId, rows: [], removed: commandId };
      throw new AgentError('startup_worktree_missing');
    }
    removedDiscoveries.delete(commandId);
    const target = row.path;
    if (input.operation === 'storageInspect' && removals.has(commandId))
      return { storeId, rows: [{ ...row, status: 'removing' }] };
    const occupied = async () =>
      (
        await runtime.listSessionExecutionRoots({
          expectedStoreId: storeId,
          target,
          storageRemoval: true,
        })
      ).occupiedPath;
    if (await occupied()) return { storeId, rows: [{ ...row, status: 'occupied' }] };
    const fingerprint = worktreeDigest([storeId, commandId, target, worktreePathIdentity(target)]);
    if (input.operation === 'storageInspect')
      return { storeId, rows: [{ ...row, status: 'ready', fingerprint }] };
    if (!lease || input.deleteLinkedSession || input.fingerprint !== fingerprint)
      throw new AgentError('worktree_target_changed');
    const anchor = inspectWorktreeSource(target);
    const source = dirname(anchor.commonDir);
    const main = inspectWorktreeSource(source);
    if (
      anchor.kind !== 'linked' ||
      main.kind !== 'main' ||
      !sameDirectoryPath(main.commonDir, anchor.commonDir)
    )
      throw new AgentError('worktree_target_changed');
    const signal = service.signal;
    const worker = await options.worker({
      source,
      sessionId: commandId,
      signal,
      customRoot: dirname(target),
    });
    const cleanup: StartupWorktreeCleanup = {
      desktopRemoval: true,
      notAfter: input.notAfter ?? Date.now(),
      allocation: worktreePathIdentity(target),
    };
    const request = parseGitWorktreeInput({
      action: 'remove',
      key: worktreeDigest(commandId),
      path: target,
    });
    if (!request) throw new AgentError('worktree_protocol_error');
    const plan = planFrom(
      gitResult(
        await worker.execute(
          {
            phase: 'prepare_remove',
            operationToken: worktreeDigest([storeId, commandId, ownerId]),
            input: request,
          },
          { signal, cleanup },
        ),
      ),
      target,
    );
    if (plan.action !== 'remove' || !sameDirectoryPath(plan.commonDir, anchor.commonDir))
      throw new AgentError('worktree_target_changed');
    if (await occupied()) return { storeId, rows: [{ ...row, status: 'occupied' }] };
    const mutation = { plan, token: worktreeDigest([ownerId, randomUUID(), fingerprint]) };
    await runMutation(worker, 'remove', mutation, signal, cleanup);
    const journal = fenced(mutation);
    if (journal?.repositoryLock)
      releaseRecordedWorktreeLock(anchor.commonDir, journal.repositoryLock);
    disposeStartupWorktreeGate(gateFor(mutation));
    if (journal?.frame?.businessOutcome !== 'succeeded' || journal.frame.details.removed !== true)
      throw new AgentError('worktree_removal_unconfirmed');
    if (removedDiscoveries.size >= 512)
      removedDiscoveries.delete(removedDiscoveries.values().next().value!);
    listedDiscoveries.delete(commandId);
    removedDiscoveries.add(commandId);
    return { storeId, rows: [], removed: commandId };
  }

  async function manageStorage(input: StorageRequest): Promise<StorageResult> {
    const { expectedStoreId: storeId } = input;
    if (input.operation === 'storageList') {
      const disk = input.afterSeq.startsWith('disk-');
      const page = disk
        ? []
        : await runtime.listStartupWorktrees({
            expectedStoreId: storeId,
            subjectId,
            afterSeq: input.afterSeq,
            limit: 50,
          });
      const visible = page.filter(
        (r) =>
          r.storeId === storeId &&
          r.state === 'accepted' &&
          r.targetUri &&
          !facts(r).storageRemoved,
      );
      const projects = new Map<string, string>();
      const rows: StorageResult['rows'] = [];
      for (const record of visible) {
        const { workspaceId, sessionId } = record;
        if (!projects.has(workspaceId)) {
          const workspace = await runtime.getWorkspace(workspaceId);
          projects.set(workspaceId, workspace?.name.slice(0, 4096) ?? '');
        }
        const session = await runtime.getSession(sessionId);
        rows.push({
          ...storageRow(record),
          ...(removals.has(record.commandId) || facts(record).storageRemoval
            ? { status: 'removing' as const }
            : {}),
          workspaceId,
          project: projects.get(workspaceId),
          ...(!projects.get(workspaceId)?.trim() &&
          !removals.has(record.commandId) &&
          !facts(record).storageRemoval
            ? { status: 'unmanaged' as const }
            : {}),
          ...(session && session.deletedAt === null && session.workspaceId === workspaceId
            ? { title: session.title.slice(0, 4096) }
            : {}),
        });
      }
      if (page.length === 50) return { storeId, rows, next: page.at(-1)!.seq };
      const discovered = await discover(storeId, input.afterSeq === '0' ? page : undefined);
      const offset = disk ? Number(input.afterSeq.slice(5)) : 0;
      const end = offset + 50 - rows.length;
      for (const entry of discovered.slice(offset, end)) {
        if (listedDiscoveries.size >= 512)
          listedDiscoveries.delete(listedDiscoveries.keys().next().value!);
        listedDiscoveries.set(entry.commandId, entry);
      }
      rows.push(
        ...discovered
          .slice(offset, end)
          .map((row) =>
            removals.has(row.commandId) ? { ...row, status: 'removing' as const } : row,
          ),
      );
      return { storeId, rows, ...(end < discovered.length ? { next: `disk-${end}` } : {}) };
    }
    const { commandId } = input;
    const record = await runtime.getStartupWorktree(scope(storeId, commandId));
    if (!record && /^disk-[a-f0-9]{64}$/.test(commandId)) return manageDiscoveredTree(input);
    if (
      !record ||
      record.storeId !== storeId ||
      record.subjectId !== subjectId ||
      record.state !== 'accepted' ||
      !record.targetUri
    )
      throw new AgentError('startup_worktree_missing');
    if (facts(record).storageRemoved) {
      if (input.operation === 'storageInspect') return { storeId, rows: [], removed: commandId };
      throw new AgentError('startup_worktree_missing');
    }
    const row = storageRow(record);
    if (
      input.operation === 'storageInspect' &&
      (removals.has(commandId) || facts(record).storageRemoval)
    )
      return { storeId, rows: [{ ...row, status: 'removing' }] };
    if (facts(record).storageRemoval || facts(record).storageUnknown) {
      return { storeId, rows: [{ ...row, status: 'unknown' }] };
    }
    let preview: Awaited<ReturnType<typeof storagePreview>>;
    try {
      preview = await storagePreview(record);
    } catch (error) {
      const reason = code(error, '');
      row.status =
        reason === 'worktree_occupied'
          ? 'occupied'
          : reason === 'worktree_dirty'
            ? 'dirty'
            : 'unavailable';
      return { storeId, rows: [row] };
    }
    const owner = preview.owner;
    if (input.operation === 'storageInspect')
      return {
        storeId,
        rows: [
          {
            ...row,
            status: 'ready',
            fingerprint: preview.fingerprint,
            ...(owner ? { title: owner.title.trim() || owner.id } : {}),
          },
        ],
      };
    if (!!input.deleteLinkedSession !== !!owner) throw new AgentError('worktree_target_changed');
    if (!lease || input.fingerprint !== preview.fingerprint)
      throw new AgentError('worktree_target_changed');
    const prepared = await prepareStorageRemoval(record, input.notAfter ?? Date.now());
    const mutation = { token: token(record, 'storageRemove'), plan: prepared.plan };
    const reserved = await change(record, {
      kind: 'reserveRemoval',
      token: mutation.token,
      ...(owner
        ? { sessionSnapshot: { revision: owner.controlRevision, nextSeq: owner.nextSeq } }
        : {}),
    }).catch((error) => {
      if (code(error, '') === 'worktree_occupied') return undefined;
      throw error;
    });
    if (!reserved) return { storeId, rows: [{ ...row, status: 'occupied' }] };
    try {
      if (prepared.workspace) await trust(reserved);
      await runMutation(prepared.worker, 'remove', mutation, service.signal, {
        desktopRemoval: true,
        allocation: prepared.allocation,
      });
    } catch (error) {
      await settleRemoval(reserved);
      throw error;
    }
    if (!(await settleRemoval(reserved))) throw new AgentError('worktree_removal_unconfirmed');
    return {
      storeId,
      rows: [],
      removed: commandId,
      ...(owner ? { deletedSession: { id: owner.id, workspaceId: owner.workspaceId } } : {}),
    };
  }

  const port: StartupWorktreePort = async (input) => {
    if (service.signal.aborted) throw new AgentError('service_draining');
    const { expectedStoreId } = input;
    if ((await runtime.getMetadata()).storeId !== expectedStoreId)
      throw new AgentError('store_identity_mismatch');
    if (input.operation === 'storageList' || input.operation === 'storageInspect')
      return { attempts: [], storage: await manageStorage(input) };
    if (input.operation === 'storageRemove') {
      if (removals.has(input.commandId)) throw new AgentError('worktree_busy');
      const task = manageStorage(input);
      removals.set(input.commandId, task);
      try {
        return { attempts: [], storage: await task };
      } finally {
        removals.delete(input.commandId);
      }
    }
    if (input.operation === 'reserve') {
      const { operation: _operation, ...reservation } = input;
      const record = await runtime.reserveStartupWorktree(
        {
          ...reservation,
          title: input.title ?? '',
          subjectId,
        },
        options.shellSelection,
      );
      return { attempts: [receipt(record)] };
    }
    if (input.operation === 'lookup') {
      if (input.commandId) {
        const match = await runtime.getStartupWorktree(scope(expectedStoreId, input.commandId));
        return {
          attempts:
            match?.storeId === expectedStoreId &&
            (!input.sessionId || match.sessionId === input.sessionId)
              ? [receipt(match)]
              : [],
        };
      }
      return { attempts: (await attempts(expectedStoreId, input.sessionId)).map(receipt) };
    }
    if (input.operation === 'changes')
      return {
        attempts: [],
        changes: await relatedChanges(expectedStoreId, input.sessionId, input.workspaceId),
      };
    const identity = scope(expectedStoreId, input.commandId);
    if (input.operation === 'cancel') {
      const record = await runtime.cancelStartupWorktree({
        ...identity,
        cancellationCommandId:
          input.continuationCommandId ??
          `cancel-${worktreeDigest([expectedStoreId, subjectId, input.commandId])}`,
        ...(input.continuationCommandId && { continueInWorkspace: true }),
      });
      if (record.state === 'cleaning' && record.cancellationCommandId) {
        const create = facts(record).create;
        if (!create || !requestStartupWorktreeStop(gateFor(create)))
          jobs.get(record.commandId)?.abort();
        retry.delete(record.commandId);
      }
      schedule();
      return { attempts: [receipt(record)] };
    }
    const record = await runtime.getStartupWorktree(identity);
    if (!record || record.storeId !== expectedStoreId)
      throw new AgentError('startup_worktree_not_found');
    if (input.operation === 'continueInWorkspace') {
      const { continuationCommandId, request } = input;
      if (record.cancellationCommandId !== continuationCommandId)
        throw new AgentError('startup_worktree_changed');
      const trustRevision =
        request && record.code === startupWorktreeContinuingLocally
          ? (await trust(record)).revision
          : (record.trustRevision ?? '');
      if (request?.files?.length && record.code === startupWorktreeContinuingLocally) {
        await runtime.prepareWorkingInputs({
          ...identity,
          targetSessionId: record.sessionId,
          commandId: continuationCommandId,
          files: request.files,
          signal: service.signal,
        });
      }
      const result = await runtime.commitStartupWorktree({
        ...identity,
        local: {
          commandId: continuationCommandId,
          ...(request && { input: { request, trustRevision } }),
        },
      });
      schedule();
      return { attempts: [receipt(result)] };
    }
    if (input.operation === 'failPreparation') {
      if (record.state !== 'reserved') return { attempts: [receipt(record)] };
      return failReservation(record, input.reason);
    }
    if (record.state !== 'reserved') {
      if (record.request && worktreeDigest(record.request) !== worktreeDigest(input.request))
        throw new AgentError('startup_worktree_intent_conflict');
      schedule();
      return { attempts: [receipt(record)] };
    }
    let prepared: Awaited<ReturnType<typeof preflight>>;
    try {
      prepared = await preflight(record);
    } catch (error) {
      if (service.signal.aborted) throw new AgentError('service_draining');
      return failReservation(record, code(error, 'worktree_creation_failed'), input.request);
    }
    try {
      const admitted = await runtime.admitStartupWorktree({
        ...identity,
        ...prepared,
        request: input.request,
      });
      schedule();
      return { attempts: [receipt(admitted)] };
    } catch (error) {
      if (
        ![
          'input_file_invalid',
          'input_file_scope_denied',
          'input_image_invalid',
          'input_image_scope_mismatch',
          'invalid_input_request',
          'startup_worktree_invalid',
          'session_not_found',
          'startup_worktree_target_conflict',
          'workspace_removed',
          'workspace_untrusted',
          'workspace_trust_changed',
        ].includes(code(error, ''))
      )
        throw error;
      return failReservation(record, code(error, 'worktree_creation_failed'));
    }
  };

  return {
    port,
    start: schedule,
    async close() {
      service.abort();
      clearTimeout(timer);
      await running;
      await Promise.allSettled(removals.values());
      await Promise.all([...drives.values()].map(({ task }) => task));
      lease?.release();
      lease = undefined;
    },
  };
}
