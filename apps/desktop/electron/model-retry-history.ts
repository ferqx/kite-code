import { type AgentClient, ClientError, type Execution } from '@kite-ai/client';
import type { NativeToolExecution } from '../src/tool-messages-bridge';

type Scope = { storeId: string; sessionId: string; workspaceId: string };
type History = { cursor: string; executions: readonly NativeToolExecution[] };
type Retry = NonNullable<Execution['modelRetry']>;
type ReadPort = Pick<AgentClient, 'openTrajectory' | 'readTrajectoryEvents' | 'getExecution'>;
const settled = new Set(['completed', 'failed', 'cancelled', 'outcome_unknown']);

function boundedText(value: unknown, length: number) {
  return typeof value === 'string' && value.length <= length ? value : undefined;
}

function modelFailure(execution: Execution) {
  const raw = execution.status === 'failed' ? execution.result : null;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const code = boundedText(raw.code, 128);
  if (!code) return undefined;
  const failure = raw.modelFailure;
  const detail =
    failure && typeof failure === 'object' && !Array.isArray(failure)
      ? boundedText(failure.detail, 128)
      : undefined;
  const providerMessage =
    failure && typeof failure === 'object' && !Array.isArray(failure)
      ? boundedText(failure.providerMessage, 512)
      : undefined;
  return {
    code,
    incomplete: raw.incomplete === true,
    ...(detail || providerMessage
      ? {
          modelFailure: {
            ...(detail ? { detail } : {}),
            ...(providerMessage ? { providerMessage } : {}),
          },
        }
      : {}),
  };
}

/** Original retry executions from the scoped trace, independent of the recent session View. */
export async function readNativeModelRetryHistory(
  client: ReadPort,
  scope: Scope,
  signal: AbortSignal,
  previous?: History,
): Promise<History> {
  const target = {
    storeId: scope.storeId,
    sessionId: scope.sessionId,
    eventKinds: ['model' as const],
  };
  const snapshot = await client.openTrajectory(target, { signal });
  let cursor = previous?.cursor ?? '0';
  const records = new Map(previous?.executions.map((execution) => [execution.id, execution]));
  const requested = new Map<
    string,
    { runId: string; retry?: Pick<Retry, 'previousExecutionId' | 'attempt'> }
  >();
  while (BigInt(cursor) < BigInt(snapshot.upperCursor)) {
    const page = await client.readTrajectoryEvents(
      { ...target, afterCursor: cursor, upperCursor: snapshot.upperCursor, limit: 200 },
      { signal },
    );
    for (const event of page.events) {
      if (
        event.kind !== 'model' ||
        !event.executionId ||
        !event.runId ||
        event.sessionId !== scope.sessionId ||
        event.workspaceId !== scope.workspaceId ||
        event.executionOriginStoreId !== scope.storeId ||
        event.runOriginStoreId !== scope.storeId ||
        event.parentExecutionId ||
        !settled.has(event.phase)
      )
        continue;
      const { previousExecutionId, previousExecutionOriginStoreId, retryAttempt } =
        event.attributes;
      if (!previousExecutionId || previousExecutionOriginStoreId !== scope.storeId || !retryAttempt)
        continue;
      if (retryAttempt === 2 && !records.has(previousExecutionId))
        requested.set(previousExecutionId, { runId: event.runId });
      requested.set(event.executionId, {
        runId: event.runId,
        retry: { previousExecutionId, attempt: retryAttempt },
      });
    }
    cursor = page.scannedThrough;
  }
  for (const [id, source] of requested) {
    const execution = await client.getExecution(id, { signal });
    if (
      execution.kind !== 'model' ||
      execution.id !== id ||
      execution.sessionId !== scope.sessionId ||
      execution.originStoreId !== scope.storeId ||
      execution.runId !== source.runId ||
      execution.parentExecutionId != null ||
      (source.retry &&
        (execution.modelRetry?.previousExecutionId !== source.retry.previousExecutionId ||
          execution.modelRetry.attempt !== source.retry.attempt))
    )
      throw new ClientError('tool_message_identity_mismatch');
    if (!['succeeded', 'failed', 'cancelled', 'outcome_unknown'].includes(execution.status)) {
      records.delete(id);
      continue;
    }
    records.set(id, {
      id,
      originStoreId: execution.originStoreId,
      sessionId: execution.sessionId,
      runId: execution.runId,
      kind: execution.kind,
      definitionId: execution.definitionId,
      definitionVersion: execution.definitionVersion,
      status: execution.status,
      resultRevision: execution.resultRevision,
      cancelRequestedAt: execution.cancelRequestedAt,
      authorization: execution.authorization,
      modelRetry: execution.modelRetry,
      result: modelFailure(execution),
    });
  }
  return { cursor, executions: [...records.values()] };
}

export function mergeNativeModelRetryHistory(
  history: readonly NativeToolExecution[],
  current: readonly NativeToolExecution[],
): NativeToolExecution[] {
  const observed = new Set(current.map((execution) => execution.id));
  return [...history.filter((execution) => !observed.has(execution.id)), ...current];
}
