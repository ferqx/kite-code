import { createHash } from 'node:crypto';
import { dirname, isAbsolute } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { ContextSource } from '../context';
import type { ScopedBindings } from '../execution';
import { readExecutionToolOwner } from '../execution/definition-owner';
import type { Store } from '../storage/port';
import type { ExecutionRecord, Json, SessionExecutionRoot } from '../storage/types';
import { renderEnvironmentContext, type WorktreeActivity } from '../working-environment';
import type { WorktreeActivityReceipt } from './worktree-history';

export const environmentId = 'agent:environment';
type EnvironmentStore = Pick<Store, 'getExecution' | 'getRun'>;

function record(value: Json | undefined) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : undefined;
}

/** Do not let ordinary default-directory activity evict alternate checkout evidence. */
export function isAdditionalWorktreeObservation(tool: ExecutionRecord) {
  const binding = record(record(tool.decisionSource)?.executionRoot);
  const result = record(tool.result);
  if (!binding || result?.outcome !== tool.status) return false;
  const details = record(result.details);
  if (tool.definitionId === 'shell.execute') {
    const job = record(details?.execution);
    if (!job) return false;
    // An outstanding original Job may later produce verified CWD.
    if (details?.terminal === false) return true;
    const cwd = record(record(job.result)?.details)?.executionCwd;
    return (
      typeof cwd === 'string' &&
      isAbsolute(cwd) &&
      pathToFileURL(cwd).href !== binding.effectiveRootUri
    );
  }
  if (tool.definitionId === 'files.write' || tool.definitionId === 'files.edit') {
    const path = record(details?.fileChange)?.path ?? record(details?.fileOutput)?.path;
    return (
      typeof path === 'string' &&
      isAbsolute(path) &&
      pathToFileURL(dirname(path)).href !== binding.effectiveRootUri
    );
  }
  return tool.definitionId === 'git.worktree' && details?.action === 'create';
}

// Only the last operation in the selected history can override the default.
// Never infer a checkout from shell text, stdout or a user-supplied message.
async function activityDirectory(
  store: EnvironmentStore,
  tool: ExecutionRecord,
  root: SessionExecutionRoot,
) {
  if (tool.sessionId !== root.sessionId || !tool.authorization?.dispatched) return;
  const binding = record(record(tool.decisionSource)?.executionRoot);
  if (binding?.epoch !== root.epoch || binding?.effectiveRootUri !== root.effectiveRootUri) return;
  const result = record(tool.result);
  if (result?.outcome !== tool.status) return;
  const details = record(result.details);
  if (tool.definitionId === 'shell.execute') {
    const started = record(details?.execution);
    if (
      !started ||
      typeof started.id !== 'string' ||
      started.parentExecutionId !== tool.id ||
      (await readExecutionToolOwner(store, tool)) !== 'builtin.shell'
    )
      return;
    // A background job can settle after its starter receipt. A later poll
    // never moves an older starter ahead of a more recent operation.
    const job = details?.terminal === false ? await store.getExecution(started.id) : started;
    if (
      job?.kind !== 'job' ||
      job.definitionId !== 'shell.command' ||
      job.parentExecutionId !== tool.id ||
      job.sessionId !== tool.sessionId ||
      job.originStoreId !== tool.originStoreId ||
      !['succeeded', 'failed'].includes(String(job.status))
    )
      return;
    const result = record(job.result);
    const jobDetails = record(result?.details);
    const cwd = jobDetails?.executionCwd;
    if (
      result?.outcome === job.status &&
      Number.isSafeInteger(jobDetails?.exitCode) &&
      typeof cwd === 'string' &&
      isAbsolute(cwd)
    )
      return { directory: cwd, checkoutIdentity: result?.worktreeObservation };
  } else if (tool.definitionId === 'files.write' || tool.definitionId === 'files.edit') {
    const path = record(details?.fileChange)?.path ?? record(details?.fileOutput)?.path;
    if (
      tool.status === 'succeeded' &&
      typeof path === 'string' &&
      isAbsolute(path) &&
      path === record(tool.input)?.path &&
      (await readExecutionToolOwner(store, tool)) === 'builtin.files'
    )
      return { directory: dirname(path), checkoutIdentity: result?.worktreeObservation };
  }
  return undefined;
}

async function createdDirectory(
  store: EnvironmentStore,
  tool: ExecutionRecord,
  root: SessionExecutionRoot,
) {
  if (
    tool.kind !== 'tool' ||
    tool.definitionId !== 'git.worktree' ||
    tool.definitionVersion !== '1' ||
    tool.sessionId !== root.sessionId ||
    tool.status !== 'succeeded' ||
    !tool.authorization?.dispatched ||
    record(tool.input)?.action !== 'create'
  )
    return;
  const binding = record(record(tool.decisionSource)?.executionRoot);
  if (binding?.epoch !== root.epoch || binding?.effectiveRootUri !== root.effectiveRootUri) return;
  const result = record(tool.result);
  const details = record(result?.details);
  const operation = record(details?.operation);
  const ref = record(operation?.ref);
  const path = details?.path;
  if (
    result?.outcome !== 'succeeded' ||
    details?.action !== 'create' ||
    details.mutation !== 'completed' ||
    details.cwdChanged !== false ||
    typeof path !== 'string' ||
    !isAbsolute(path) ||
    operation?.ownerExecutionId !== tool.id ||
    ref?.extensionId !== 'builtin.shell' ||
    ref.originStoreId !== tool.originStoreId ||
    ref.sessionId !== tool.sessionId ||
    typeof ref.executionId !== 'string' ||
    (await readExecutionToolOwner(store, tool)) !== 'builtin.shell'
  )
    return;
  const job = await store.getExecution(ref.executionId);
  if (
    job?.kind === 'job' &&
    job.definitionId === 'shell.command' &&
    job.status === 'succeeded' &&
    job.parentExecutionId === tool.id &&
    job.sessionId === tool.sessionId &&
    job.originStoreId === tool.originStoreId
  )
    return { directory: path, checkoutIdentity: result.worktreeObservation };
  return undefined;
}

export type TaskWorktreeResolver = (execution: ExecutionRecord) => Promise<string | undefined>;

export function taskWorktreeResolver(
  store: EnvironmentStore,
  bindings: Pick<ScopedBindings, 'executionRoot' | 'sources'>,
): TaskWorktreeResolver | undefined {
  const root = bindings.executionRoot;
  const sources = bindings.sources;
  if (!root || !sources?.verifyWorktreeActivity) return;
  // Bounded per history read; final presentation checks the live identity again.
  const verified = new Map<
    string,
    ReturnType<NonNullable<typeof sources.verifyWorktreeActivity>>
  >();
  return async (tool) => {
    const used = await activityDirectory(store, tool, root);
    const observation = used ?? (await createdDirectory(store, tool, root));
    if (!observation || typeof observation.checkoutIdentity !== 'string') return undefined;
    const key = JSON.stringify([observation.directory, !used, observation.checkoutIdentity]);
    if (!verified.has(key)) {
      if (verified.size >= 64) return undefined;
      verified.set(key, sources.verifyWorktreeActivity!(observation.directory, !used));
    }
    const checkout = verified.get(key);
    return checkout?.checkoutIdentity === observation.checkoutIdentity
      ? checkout.directory
      : undefined;
  };
}

export async function environmentSource(
  store: EnvironmentStore,
  bindings: Pick<ScopedBindings, 'executionRoot' | 'sources'>,
  history: {
    workspaceActivity?: ExecutionRecord;
    taskWorktreeActivity?: readonly WorktreeActivityReceipt[];
    coveredTaskWorktreeActivity?: readonly WorktreeActivityReceipt[];
  } = {},
  runId?: string,
): Promise<ContextSource | undefined> {
  const { workspaceActivity: tool } = history;
  const taskWorktreeActivity = [
    ...(history.coveredTaskWorktreeActivity ?? []),
    ...(history.taskWorktreeActivity ?? []),
  ];
  const root = bindings.executionRoot;
  if (!bindings.sources?.modelEnvironment) return;
  const activity = root && tool ? await activityDirectory(store, tool, root) : undefined;
  const verifiedActivity =
    activity && pathToFileURL(activity.directory).href === root?.effectiveRootUri
      ? activity.directory
      : tool
        ? await taskWorktreeResolver(store, bindings)?.(tool)
        : undefined;
  const taskWorktrees: WorktreeActivity[] = [];
  if (root && taskWorktreeActivity?.length) {
    const byDirectory = new Map<string, WorktreeActivity>();
    for (const { execution: item, checkout } of taskWorktreeActivity.reverse()) {
      const used = item.id === tool?.id ? activity : await activityDirectory(store, item, root);
      const observation = used ?? (await createdDirectory(store, item, root));
      if (
        !observation ||
        typeof observation.checkoutIdentity !== 'string' ||
        pathToFileURL(observation.directory).href === root.effectiveRootUri
      )
        continue;
      const { directory, checkoutIdentity } = observation;
      const priorRun = runId && item.runId !== runId ? (true as const) : undefined;
      const previous = byDirectory.get(checkout);
      if (previous) {
        if (
          used &&
          previous.checkoutIdentity === checkoutIdentity &&
          previous.priorRun === priorRun
        )
          previous.status = 'used';
      } else if (byDirectory.size < 4)
        byDirectory.set(checkout, {
          directory,
          checkoutIdentity,
          status: used ? 'used' : 'created',
          ...(priorRun && { priorRun }),
        });
    }
    taskWorktrees.push(...byDirectory.values());
  }
  const facts = await bindings.sources.modelEnvironment(
    verifiedActivity,
    taskWorktrees,
    typeof activity?.checkoutIdentity === 'string' ? activity.checkoutIdentity : undefined,
  );
  const content = renderEnvironmentContext(facts);
  return {
    id: environmentId,
    kind: 'execution_root',
    placement: 'after_history',
    scope: facts.cwd,
    role: 'user',
    content,
    digest: createHash('sha256').update(content).digest('hex'),
  };
}
