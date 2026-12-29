import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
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
  const job = await runtime.getExecution(context.executionId);
  const parent = job?.parentExecutionId ? await runtime.getExecution(job.parentExecutionId) : null;
  if (
    job?.kind !== 'job' ||
    job.definitionId !== 'shell.command' ||
    job.rootWorkCommandId !== context.rootWorkCommandId ||
    job.sessionId !== context.sessionId ||
    job.originStoreId !== expectedStoreId ||
    parent?.kind !== 'tool' ||
    parent.definitionId !== 'shell.execute' ||
    parent.sessionId !== job.sessionId ||
    parent.originStoreId !== expectedStoreId ||
    parent.rootWorkCommandId !== job.rootWorkCommandId ||
    !parent.runId
  )
    return null;
  const run = await runtime.getRun(parent.runId);
  if (
    !run?.isActive ||
    run.sessionId !== context.sessionId ||
    run.originStoreId !== expectedStoreId ||
    run.originCommandId !== parent.originCommandId ||
    run.rootWorkCommandId !== job.rootWorkCommandId ||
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
  workspaceRoot: string,
): Pick<Parameters<typeof createShellConfiguration>[0], 'resolveInput' | 'selectedInputs'> {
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
    async resolveInput(context, name) {
      const runtime = readRuntime();
      if (!runtime) return null;
      const scope = await shellInputScope(
        runtime,
        context,
        command.originStoreId,
        command.subjectId,
      );
      if (!scope) return null;
      const bound = await runtime.resolveWorkingInputFile({
        expectedStoreId: scope.expectedStoreId,
        sessionId: scope.sessionId,
        subjectId: scope.subjectId,
        contextSelectionId: scope.contextSelectionId,
        uri: pathToFileURL(join(workspaceRoot, name)).href,
        signal: context.signal,
      });
      return bound?.working.workingRelativePath === name ? bound.working : null;
    },
  };
}

export function normalEnvironment(input: Readonly<Record<string, string>>) {
  const env = { ...input };
  for (const key of Object.keys(env))
    if (/^KITE_(SCRATCH_DIR|OUTPUT_DIR|DOCUMENTS_.+)$/i.test(key)) delete env[key];
  return env;
}
