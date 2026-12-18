import { createHash } from 'node:crypto';
import { dirname, isAbsolute } from 'node:path';
import type { ContextSource } from '../context';
import type { ScopedBindings } from '../execution';
import { readExecutionToolOwner } from '../execution/definition-owner';
import type { Store } from '../storage/port';
import type { ExecutionRecord, Json, SessionExecutionRoot } from '../storage/types';
import { renderEnvironmentContext } from '../working-environment';

export const environmentId = 'agent:environment';

function record(value: Json | undefined) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : undefined;
}

// Only the last operation in the selected history can override the default.
// Never infer a checkout from shell text, stdout or a user-supplied message.
async function activityDirectory(store: Store, tool: ExecutionRecord, root: SessionExecutionRoot) {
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
      return cwd;
  } else if (tool.definitionId === 'files.write' || tool.definitionId === 'files.edit') {
    const path = record(details?.fileChange)?.path ?? record(details?.fileOutput)?.path;
    if (
      tool.status === 'succeeded' &&
      typeof path === 'string' &&
      isAbsolute(path) &&
      path === record(tool.input)?.path &&
      (await readExecutionToolOwner(store, tool)) === 'builtin.files'
    )
      return dirname(path);
  }
  return undefined;
}

export async function environmentSource(
  store: Store,
  bindings: Pick<ScopedBindings, 'executionRoot' | 'sources'>,
  tool?: ExecutionRecord,
): Promise<ContextSource | undefined> {
  const root = bindings.executionRoot;
  if (!bindings.sources?.modelEnvironment) return;
  const activity = root && tool ? await activityDirectory(store, tool, root) : undefined;
  const facts = await bindings.sources.modelEnvironment(activity);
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
