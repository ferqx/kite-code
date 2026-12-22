import type { ModelMessage } from '@kite-ai/ai';
import {
  type ContextTokenBaseline,
  estimateModelContext,
  sameContextMessage,
} from './context-estimate';
import { canonicalJson } from './json';
import type { ExecutionRecord, RunRecord } from './storage/types';

export interface HistoryPosition {
  readonly seq: string;
  readonly runId?: string | null;
  readonly summary?: true;
  readonly resultSource?: true;
}

export interface CompressionHistory {
  boundInputs?: true;
  boundedCheckpoint?: boolean;
  inputHighWaterSeq?: string;
  previousCoverage?: string;
  previousRecentHistoryTokens?: number;
  positions?: readonly HistoryPosition[];
}

export interface ContextOverflowRecovery {
  readonly executionId: string;
  readonly inputTokens: number;
}

export function inputTokens(messages: readonly ModelMessage[]): number {
  return estimateModelContext({ messages, tools: [] }).estimate.totalInputTokens;
}

/** Current epoch proof for a readTokenBaseline result, never itself a dispatch grant. */
export function confirmedInlineImageInput(
  baseline: ContextTokenBaseline | undefined,
  prior: ExecutionRecord | null | undefined,
  run: RunRecord,
  selectedSessionId: string,
  selectionId: string,
  summaries: readonly ModelMessage[],
): readonly ModelMessage[] | undefined {
  if (
    !baseline ||
    prior?.id !== baseline.executionId ||
    prior.kind !== 'model' ||
    prior.status !== 'succeeded' ||
    prior.runId !== run.id ||
    prior.originStoreId !== run.originStoreId ||
    prior.sessionId !== selectedSessionId ||
    run.sessionId !== selectedSessionId ||
    prior.definitionId !== baseline.request.modelId ||
    selectionId !== run.contextSelectionId
  )
    return;
  const priorSummaries = baseline.request.messages.filter(
    (message) =>
      message.role === 'user' &&
      message.sourceIds?.length === 1 &&
      message.sourceIds[0]!.startsWith('compression-'),
  );
  return priorSummaries.length === summaries.length &&
    summaries.every((summary) =>
      priorSummaries.some((original) => sameContextMessage(original, summary)),
    )
    ? baseline.request.messages
    : undefined;
}

/** The caller must supply the current epoch's verified successful provider input.
 * Same pixels from another tool call are not evidence that this result was seen. */
export function confirmedInlineToolImages(
  message: ModelMessage,
  delivered: readonly ModelMessage[] = [],
): boolean {
  if (
    message.role !== 'tool' ||
    message.sourceIds?.length !== 1 ||
    !message.toolCallId ||
    !message.images?.length
  )
    return false;
  const prior = delivered.filter(
    (candidate) =>
      candidate.role === 'tool' &&
      candidate.sourceIds?.length === 1 &&
      candidate.sourceIds[0] === message.sourceIds![0] &&
      candidate.toolCallId === message.toolCallId,
  );
  return (
    prior.length === 1 &&
    prior[0]!.images?.length === message.images.length &&
    message.images.every((image, index) => {
      const original = prior[0]!.images![index]!;
      return original.mediaType === image.mediaType && original.data === image.data;
    })
  );
}

/** Pick a prefix in original Store order without cutting a complete provider tool exchange. */
export function selectCompressionCoverage(
  history: readonly ModelMessage[],
  snapshot: CompressionHistory,
  runId: string,
  recentHistoryTokens: number,
  retainFrom?: bigint,
  measure = inputTokens,
): { coveredThroughSeq: string; inputHighWaterSeq: string } | null {
  const { inputHighWaterSeq, positions } = snapshot;
  if (inputHighWaterSeq === undefined || positions?.length !== history.length) return null;
  const previousCoverage = BigInt(snapshot.previousCoverage ?? '0');
  const groups: { from: number; to: number; first: bigint; last: bigint }[] = [];
  let pendingEvidence: bigint | undefined;
  for (let from = 0; from < history.length; ) {
    const message = history[from]!;
    let to = from + 1;
    let first = BigInt(positions[from]!.seq);
    let last = first;
    if (message.role === 'assistant') {
      pendingEvidence = undefined;
      const calls = new Set(message.toolCalls?.map(({ id }) => id));
      while (
        to < history.length &&
        history[to]!.role === 'tool' &&
        calls.has(history[to]!.toolCallId ?? '')
      ) {
        const seq = BigInt(positions[to++]!.seq);
        if (seq < first) first = seq;
        if (seq > last) last = seq;
      }
      if (calls.size && positions[from]!.runId === runId) pendingEvidence = first;
    }
    if (positions[from]!.resultSource && (pendingEvidence === undefined || first < pendingEvidence))
      pendingEvidence = first;
    if (!positions[from]!.summary && last > previousCoverage)
      groups.push({ from, to, first, last });
    from = to;
  }
  let requiredBoundary = pendingEvidence ?? BigInt(inputHighWaterSeq) + 1n;
  if (retainFrom !== undefined && retainFrom < requiredBoundary) requiredBoundary = retainFrom;
  let boundary = requiredBoundary;
  let remaining = recentHistoryTokens;
  for (let index = groups.length - 1; index > 0; index--) {
    const group = groups[index]!;
    if (group.first >= boundary) continue;
    const cost = measure(history.slice(group.from, group.to));
    if (cost > remaining) break;
    remaining -= cost;
    boundary = group.first;
  }
  const avoidSplits = (candidate: bigint) => {
    // A user input can be interleaved with the stored members of a batch.
    // Work backwards until the sequence cut excludes every intersecting batch.
    for (;;) {
      const intersecting = groups.find(({ first, last }) => first < candidate && last >= candidate);
      if (!intersecting) return candidate;
      candidate = intersecting.first;
    }
  };
  boundary = avoidSplits(boundary);
  if (!groups.some(({ last }) => last < boundary)) boundary = avoidSplits(requiredBoundary);
  if (boundary <= previousCoverage + 1n || !groups.some(({ last }) => last < boundary)) return null;
  return { coveredThroughSeq: String(boundary - 1n), inputHighWaterSeq };
}

/** Only the summary input is shortened. Original executions and the business tail stay attributable. */
export function shortenSummaryHistory(
  history: readonly ModelMessage[],
  exactInputs: ReadonlySet<ModelMessage>,
): ModelMessage[] {
  return history.map((message) => {
    if (message.content.length <= 4096 || exactInputs.has(message) || message.role === 'system')
      return message;
    return {
      ...message,
      content: canonicalJson({
        historicalExcerpt: true,
        sourceIds: [...(message.sourceIds ?? [])],
        ...(message.toolCallId ? { originalToolCall: message.toolCallId } : {}),
        beginning: message.content.slice(0, 3072),
        ending: message.content.slice(-1024),
      }),
    };
  });
}
