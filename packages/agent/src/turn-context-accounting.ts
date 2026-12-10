import type { ModelMessage, ModelRequest } from '@kite-ai/ai';
import {
  contextBreakdownTotal,
  type createTurnMessageCounter,
  estimateContextBreakdown,
  frozenTokenModel,
  frozenTokenModelBinding,
  modelInputCapacity,
} from './context-estimate';
import { childAgentNamingSourceId } from './model-context';
import type { ModelRequestMetadata } from './model-snapshot';
import { modelToolMessages } from './model-tools';
import { isChildDeadlineMessage } from './run-budget-context';
import type { TurnContextFrontier, TurnContextProjection } from './storage/port';
import type { ExecutionRecord, RunRecord } from './storage/types';

/** The number can survive a compression reset independent of tool and image presentation. */
export function plainTurnHistory(
  messages: readonly ModelMessage[],
  toolResults?: ReadonlySet<string>,
) {
  return messages.every(
    (message) =>
      !message.images?.length &&
      (message.role === 'user' ||
        message.role === 'assistant' ||
        (message.role === 'tool' &&
          message.sourceIds?.length === 1 &&
          toolResults?.has(message.sourceIds[0]!))),
  );
}

export function turnContextAt(
  projection: TurnContextProjection,
  frontier: Pick<TurnContextFrontier, 'highWaterSeq' | 'snapshotCursor'>,
): TurnContextProjection {
  return {
    ...projection,
    highWaterSeq: frontier.highWaterSeq,
    snapshotCursor: frontier.snapshotCursor,
    ...(projection.usableInputTokens
      ? { utilization: projection.totalInputTokens / projection.usableInputTokens }
      : {}),
  };
}

export function expandedTurnContext(
  fixed: TurnContextProjection,
  historyTokens: number,
): TurnContextProjection {
  const breakdown = fixed.breakdown!;
  return {
    ...fixed,
    estimatedInputTokens: fixed.estimatedInputTokens + historyTokens,
    totalInputTokens: fixed.totalInputTokens + historyTokens,
    breakdown: { ...breakdown, messages: breakdown.messages + historyTokens },
  };
}

export function savedChildCapacity(
  message: ModelMessage | undefined,
  sourceIds: ReadonlySet<string>,
): ModelMessage | undefined {
  if (
    sourceIds.has(childAgentNamingSourceId) &&
    message?.role === 'user' &&
    Object.keys(message).length === 2 &&
    /^<runtime-state source="runtime\.kernel">\n(?:Child Agent concurrency limit: [1-9]\d*\. Available slots: \d+\. Starting a new child Run requires a slot\.|Child Agent creation is unavailable because (?:maxSubagents must be a positive integer|the global configuration could not be read)\.)\n<\/runtime-state>$/u.test(
      message.content,
    )
  )
    return message;
  return undefined;
}

/** Use the assembled input already owned by this step and carry numeric message costs forward. */
export function prepareTurnContext(
  request: ModelRequest,
  metadata: ModelRequestMetadata,
  run: RunRecord,
  workspaceId: string,
  frontier: TurnContextFrontier,
  messages: readonly ModelMessage[],
  skillResultText: ReadonlyMap<string, string> | undefined,
  messageTokens: ReturnType<typeof createTurnMessageCounter>,
  countChunk: Parameters<typeof estimateContextBreakdown>[5],
): TurnContextProjection {
  const sourceIds = new Set(metadata.context.sources.map(({ id }) => id));
  const skillResultIds = new Set<string>();
  for (const message of messages) {
    const id = message.sourceIds?.[0];
    if (id && message.role === 'tool' && message.content === skillResultText?.get(id))
      skillResultIds.add(id);
  }
  const projected = modelToolMessages(messages);
  const tail = projected.at(-1);
  const runtimeState =
    savedChildCapacity(tail, sourceIds) ??
    (isChildDeadlineMessage(tail, run.id, run.deadlineAt) ? tail : undefined);
  messageTokens.beginRequest();
  const breakdown = estimateContextBreakdown(
    { messages: projected, tools: metadata.context.toolSurface ?? request.tools },
    sourceIds,
    metadata.assembly.tools,
    workspaceId,
    metadata.context.transformationVersion === '2',
    countChunk,
    skillResultIds,
    runtimeState,
    messageTokens.count,
  );
  const local = contextBreakdownTotal(breakdown);
  const { contextWindowTokens, usableInputTokens } = modelInputCapacity(
    frozenTokenModel(run.configuration, request.modelId)?.modelCapabilities as
      | Parameters<typeof modelInputCapacity>[0]
      | undefined,
    metadata.adapter.availability === 'available'
      ? metadata.adapter.settings.maxOutputTokens
      : undefined,
  );
  return {
    storeId: run.originStoreId,
    sessionId: run.sessionId,
    runId: run.id,
    modelId: request.modelId,
    modelInputExecutionId: request.requestId,
    contextSelectionId: frontier.contextSelectionId,
    highWaterSeq: frontier.highWaterSeq,
    snapshotCursor: frontier.snapshotCursor,
    source: 'local_estimate',
    measuredInputTokens: 0,
    estimatedInputTokens: local,
    totalInputTokens: local,
    breakdown,
    ...(contextWindowTokens === undefined ? {} : { contextWindowTokens }),
    ...(usableInputTokens === undefined ? {} : { usableInputTokens }),
  };
}

export function applyTurnContextUsage(
  projection: TurnContextProjection,
  execution: ExecutionRecord,
  configuration: unknown,
  transientInputRemoved: boolean,
): TurnContextProjection {
  const usage = (execution.result as { usage?: { inputTokens?: number } } | null)?.usage
    ?.inputTokens;
  if (transientInputRemoved || usage === undefined || !Number.isSafeInteger(usage) || usage < 0)
    return projection;
  const bindingDigest = frozenTokenModelBinding(configuration, execution.definitionId);
  return {
    ...projection,
    source: 'reported_baseline',
    measuredInputTokens: usage,
    estimatedInputTokens: 0,
    totalInputTokens: usage,
    baselineExecutionId: execution.id,
    ...(bindingDigest ? { modelBindingDigest: bindingDigest } : {}),
  };
}
