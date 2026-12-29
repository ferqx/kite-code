import type { AgentRuntime } from '@kite-ai/agent';
import type { JobContext } from '@kite-ai/agent/extensions';
import type { createShellConfiguration } from '@kite-ai/agent/permissions/shell';
export async function shellInputScope(
  runtime: AgentRuntime,
  context: Pick<JobContext, 'executionId' | 'sessionId' | 'rootWorkCommandId' | 'signal'>,
  expectedStoreId: string,
  subjectId: string,
) {
  context.signal.throwIfAborted();
  const execution = await runtime.getExecution(context.executionId);
  if (
    !execution ||
    execution.sessionId !== context.sessionId ||
    execution.originStoreId !== expectedStoreId ||
    execution.rootWorkCommandId !== context.rootWorkCommandId
  )
    return null;
  const parent =
    execution.kind === 'tool'
      ? execution
      : execution.kind === 'job' &&
          execution.definitionId === 'shell.command' &&
          execution.parentExecutionId
        ? await runtime.getExecution(execution.parentExecutionId)
        : null;
  if (
    parent?.kind !== 'tool' ||
    parent.definitionId !== 'shell.execute' ||
    parent.sessionId !== execution.sessionId ||
    parent.originStoreId !== expectedStoreId ||
    parent.rootWorkCommandId !== execution.rootWorkCommandId ||
    !parent.runId
  )
    return null;
  const run = await runtime.getRun(parent.runId);
  if (
    !run?.isActive ||
    run.sessionId !== context.sessionId ||
    run.originStoreId !== expectedStoreId ||
    run.originCommandId !== parent.originCommandId ||
    run.rootWorkCommandId !== execution.rootWorkCommandId ||
    !run.contextSelectionId
  )
    return null;

  return {
    expectedStoreId,
    subjectId,
    sessionId: context.sessionId,
    contextSelectionId: run.contextSelectionId,
    runId: run.id,
    signal: context.signal,
  };
}

export function shellInputs(
  readRuntime: () => AgentRuntime | undefined | null,
  command: { originStoreId: string; subjectId: string },
  resourceRoot: string,
): Pick<Parameters<typeof createShellConfiguration>[0], 'resourceRoot' | 'selectedInputs'> {
  return {
    async selectedInputs(context) {
      const runtime = readRuntime();
      if (!runtime) return [];
      const scope = await shellInputScope(
        runtime,
        context,
        command.originStoreId,
        command.subjectId,
      );
      return scope ? runtime.selectedWorkingInputs(scope) : [];
    },
    resourceRoot,
  };
}

export function normalEnvironment(input: Readonly<Record<string, string>>) {
  const env = { ...input };
  for (const key of Object.keys(env))
    if (/^KITE_(SCRATCH_DIR|OUTPUT_DIR|DOCUMENTS_.+)$/i.test(key)) delete env[key];
  return env;
}
