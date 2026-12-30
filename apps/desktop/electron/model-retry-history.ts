import { type AgentClient, ClientError, type Execution, type Message } from '@kite-ai/client';
import {
  isRunCarrier,
  isRunModel,
  type NativeRunFact,
  type NativeToolExecution,
  nativeExecutionWindowLimit,
} from '../src/tool-messages-bridge';

type Scope = {
  storeId: string;
  sessionId: string;
  workspaceId: string;
  childRuns?: ReadonlyMap<string, NativeRunFact>;
};
type History = { cursor: string; executions: readonly NativeToolExecution[] };
type Retry = NonNullable<NativeToolExecution['modelRetry']>;
type ReadPort = Pick<AgentClient, 'openTrajectory' | 'readTrajectoryEvents' | 'getExecution'>;
const settled = new Set(['completed', 'failed', 'cancelled', 'outcome_unknown']);

function hasPartialText(execution: Execution, message?: Message) {
  return (
    message?.role === 'assistant' &&
    message.status === 'incomplete' &&
    !message.originMessage &&
    message.sessionId === execution.sessionId &&
    message.runId === execution.runId &&
    message.sourceIds?.length === 1 &&
    message.sourceIds[0] === execution.id &&
    (message.outputBody
      ? message.outputBody.executionId === execution.id && message.outputBody.contentBytes !== '0'
      : !!message.content.trim())
  );
}

/** A cold retry has no public Provider reason. Only read its trace when an earlier
 * reply needs a replacement edge or a later Provider retry needs its attempt number. */
export function modelRetryHistoryFloor(
  executions: readonly Execution[],
  messages: ReadonlyMap<string, Message>,
  childRuns?: Scope['childRuns'],
) {
  const partialRuns = new Set<string>();
  const previousModels = new Map<string, Execution>();
  const oldest = executions.at(-nativeExecutionWindowLimit)?.id;
  let floor = oldest;
  for (const execution of executions) {
    const { runId, modelRetry } = execution;
    if (!runId || !isRunModel(execution, childRuns?.get(runId))) continue;
    const previous = previousModels.get(runId);
    if (previous) {
      const result = previous.result;
      const interrupted =
        previous.status === 'failed' &&
        result &&
        typeof result === 'object' &&
        !Array.isArray(result) &&
        result.code === 'model_attempt_interrupted';
      // A silent intervening attempt can still connect an earlier visible prefix.
      if (
        (interrupted && partialRuns.has(runId)) ||
        (modelRetry &&
          modelRetry.attempt > 2 &&
          modelRetry.previousExecutionId === previous.id &&
          !previous.modelRetry)
      )
        floor = JSON.stringify(
          oldest ? [oldest, previous.id, execution.id] : [previous.id, execution.id],
        );
    }
    if (hasPartialText(execution, messages.get(`partial_${execution.id}`))) partialRuns.add(runId);
    previousModels.set(runId, execution);
  }
  return floor;
}

function boundedText(value: unknown, length: number) {
  return typeof value === 'string' && value.length <= length ? value : undefined;
}

export function modelRetryFields(execution: Execution, retry?: Retry) {
  return {
    rootWorkCommandId: execution.rootWorkCommandId,
    rootWorkSeq: execution.rootWorkSeq,
    modelRetry: execution.modelRetry ?? retry,
    result: modelFailure(execution),
  };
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
  const requested = new Map<string, { runId: string; parentExecutionId?: string; retry?: Retry }>();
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
        (event.parentExecutionId &&
          (event.parentExecutionOriginStoreId !== scope.storeId ||
            !isRunCarrier(scope.childRuns?.get(event.runId), event.parentExecutionId)))
      )
        continue;
      const {
        previousExecutionId,
        previousExecutionOriginStoreId,
        retryAttempt,
        maxAttempts,
        retryReason,
      } = event.attributes;
      if (
        !previousExecutionId ||
        previousExecutionOriginStoreId !== scope.storeId ||
        !retryAttempt ||
        maxAttempts === undefined ||
        (maxAttempts !== null && maxAttempts < retryAttempt) ||
        (!retryReason && maxAttempts !== null) ||
        (retryReason && !settled.has(event.phase))
      )
        continue;
      const identity = { runId: event.runId, parentExecutionId: event.parentExecutionId };
      if (!records.has(previousExecutionId) && !requested.has(previousExecutionId))
        requested.set(previousExecutionId, identity);
      requested.set(event.executionId, {
        ...identity,
        retry: {
          previousExecutionId,
          attempt: retryAttempt,
          maxAttempts,
          ...(retryReason ? { reason: retryReason } : {}),
        },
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
      (execution.parentExecutionId ?? undefined) !== source.parentExecutionId ||
      !isRunModel(execution, scope.childRuns?.get(source.runId)) ||
      (source.retry?.reason &&
        (execution.modelRetry?.previousExecutionId !== source.retry.previousExecutionId ||
          execution.modelRetry.attempt !== source.retry.attempt ||
          execution.modelRetry.reason !== source.retry.reason ||
          execution.modelRetry.maxAttempts !== source.retry.maxAttempts))
    )
      throw new ClientError('tool_message_identity_mismatch');
    const interruption = source.retry && !source.retry.reason;
    if (
      !interruption &&
      !['succeeded', 'failed', 'cancelled', 'outcome_unknown'].includes(execution.status)
    ) {
      records.delete(id);
      continue;
    }
    records.set(id, {
      id,
      originStoreId: execution.originStoreId,
      sessionId: execution.sessionId,
      runId: execution.runId,
      ...(scope.childRuns && { parentExecutionId: execution.parentExecutionId ?? null }),
      kind: execution.kind,
      definitionId: execution.definitionId,
      definitionVersion: execution.definitionVersion,
      status: execution.status,
      resultRevision: execution.resultRevision,
      cancelRequestedAt: execution.cancelRequestedAt,
      authorization: execution.authorization,
      ...modelRetryFields(execution, source.retry),
    });
  }
  return { cursor, executions: [...records.values()] };
}

export function mergeNativeModelRetryHistory(
  history: readonly NativeToolExecution[],
  current: readonly NativeToolExecution[],
): NativeToolExecution[] {
  const observed = new Map(current.map((execution) => [execution.id, execution]));
  for (const prior of history) {
    const execution = observed.get(prior.id);
    if (
      execution?.kind === 'model' &&
      !execution.modelRetry &&
      prior.modelRetry &&
      !prior.modelRetry.reason &&
      execution.originStoreId === prior.originStoreId &&
      execution.sessionId === prior.sessionId &&
      execution.runId === prior.runId &&
      (execution.parentExecutionId ?? null) === (prior.parentExecutionId ?? null) &&
      execution.rootWorkCommandId === prior.rootWorkCommandId &&
      execution.rootWorkSeq === prior.rootWorkSeq
    )
      observed.set(prior.id, { ...execution, modelRetry: prior.modelRetry });
  }
  return [...history.filter((execution) => !observed.has(execution.id)), ...observed.values()];
}
