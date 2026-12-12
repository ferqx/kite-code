import type { RuntimeClientEvent } from '@kite-ai/runtime-contract';
import type { OutputBlock, TuiState } from '../types';
import { projectDurableUserCancelledTurn } from './cancellation-projection';
import {
  appendFinalOnce,
  continueActiveThought,
  isTableRowLike,
  isTableSeparatorLine,
  type ModelTextBlock,
  requestPresentationIncomplete,
} from './handle-client-event';
import {
  appendBlock,
  finalizeLastTurnStreaming,
  findBlock,
  type PresentationTerminalOutcome,
  replaceBlockById,
  sealAllPresentationBlocks,
  sealLastTurnPresentationBlocks,
} from './helpers';
import {
  addSafeThoughtDuration,
  ensureContentFreeThought,
  findSummaryById,
} from './project-client-tools';
import { deriveToolSummaryResult } from './tool-summary-result';

/**
 * Streaming commit boundary. Ordinary text stays hidden until
 * a complete paragraph/list item is proven. Recognized code/table shells may
 * stay as the one mutable structural component, but only complete child rows
 * enter that component.
 */
function splitStreamingMarkdown(content: string): {
  committed: string;
  live?: { kind: 'code' | 'table'; content: string };
} {
  let inFence = false;
  let boundary = -1;
  let lineStart = 0;
  let previousListItemStart = -1;
  let listItemIndent = -1;

  while (lineStart < content.length) {
    const newlineIndex = content.indexOf('\n', lineStart);
    const lineEnd = newlineIndex < 0 ? content.length : newlineIndex;
    const line = content.slice(lineStart, lineEnd);
    if (/^\s*```/u.test(line)) inFence = !inFence;

    if (!inFence) {
      const listMatch = line.match(/^(\s*)(?:[-+*]|\d+[.)])\s+\S/u);
      if (listMatch) {
        const indent = listMatch[1]!.length;
        if (previousListItemStart < 0 || indent < listItemIndent) {
          previousListItemStart = lineStart;
          listItemIndent = indent;
        } else if (indent === listItemIndent) {
          boundary = lineStart;
          previousListItemStart = lineStart;
        }
      } else if (line.trim().length === 0) {
        previousListItemStart = -1;
        listItemIndent = -1;
        if (lineEnd + 1 < content.length) boundary = lineEnd + 1;
      } else if (/^\S/u.test(line) && previousListItemStart >= 0) {
        boundary = lineStart;
        previousListItemStart = -1;
        listItemIndent = -1;
      }
    }
    if (newlineIndex < 0) break;
    lineStart = lineEnd + 1;
  }

  if (boundary > 0) return { committed: content.slice(0, boundary) };

  const lines = content.split('\n');
  if (/^\s*```/u.test(lines[0] ?? '')) {
    const closingIndex = lines.findIndex((line, index) => index > 0 && /^\s*```\s*$/u.test(line));
    if (closingIndex >= 0) {
      return { committed: lines.slice(0, closingIndex + 1).join('\n') };
    }
    const completeEnd = content.lastIndexOf('\n') + 1;
    if (completeEnd > 0) {
      return {
        committed: '',
        live: { kind: 'code', content: content.slice(0, completeEnd) },
      };
    }
  }

  const completeEnd = content.lastIndexOf('\n') + 1;
  const completeLines =
    completeEnd > 0 ? content.slice(0, completeEnd).split('\n').slice(0, -1) : [];
  if (
    completeLines.length >= 2 &&
    isTableRowLike(completeLines[0] ?? '') &&
    isTableSeparatorLine(completeLines[1] ?? '')
  ) {
    return {
      committed: '',
      live: { kind: 'table', content: content.slice(0, completeEnd) },
    };
  }

  return { committed: '' };
}

export function modelTextBlocks(state: TuiState, requestId: string): ModelTextBlock[] {
  return (state.turns.at(-1)?.blocks ?? []).filter(
    (block): block is ModelTextBlock => block.kind === 'text' && block.modelRequestId === requestId,
  );
}

function renderedModelTextSource(state: TuiState, requestId: string): string {
  return modelTextBlocks(state, requestId)
    .filter((block) => block.streamingSource === undefined)
    .map((block) => block.content)
    .join('');
}

function removeStreamingModelComponent(state: TuiState, requestId: string): TuiState {
  const turn = state.turns.at(-1);
  if (!turn) return state;
  const blocks = turn.blocks.filter(
    (block) =>
      block.kind !== 'text' ||
      block.modelRequestId !== requestId ||
      block.streamingComponent === undefined,
  );
  if (blocks.length === turn.blocks.length) return state;
  const turns = state.turns.slice();
  turns[turns.length - 1] = { blocks };
  return { ...state, turns };
}

function showStreamingModelComponent(
  state: TuiState,
  requestId: string,
  source: string,
  live: { kind: 'code' | 'table'; content: string },
): TuiState {
  const pending = modelTextBlocks(state, requestId).find(
    (block) => block.streamingComponent !== undefined,
  );
  if (pending) {
    if (pending.content === live.content && pending.streamingSource === source) return state;
    return replaceBlockById(state, pending.id, {
      ...pending,
      content: live.content,
      streaming: true,
      streamingComponent: live.kind,
      streamingSource: source,
    });
  }
  return appendBlock(state, {
    id: state.nextBlockId,
    kind: 'text',
    content: live.content,
    streaming: true,
    presentationState: 'live',
    streamingComponent: live.kind,
    streamingSource: source,
    modelRequestId: requestId,
  });
}

function prepareThoughtForCommittedText(
  state: TuiState,
  requestId: string,
): {
  state: TuiState;
  thoughtContent?: string;
  thoughtElapsedMs?: number;
} {
  const summary = findSummaryById(state, state.currentThoughtSummaryId);
  if (!summary) return { state };
  if (summary.tools.length > 0) {
    return {
      state: {
        ...replaceBlockById(state, summary.id, settledSummary(summary)),
        currentThoughtSummaryId: undefined,
      },
    };
  }
  const timelineThought = [...(summary.timeline ?? [])]
    .reverse()
    .find((entry) => entry.kind === 'thinking')?.text;
  return {
    state: {
      ...removeBlockById(state, summary.id),
      currentThoughtSummaryId: undefined,
    },
    thoughtElapsedMs: summary.modelMs ?? summary.totalElapsedMs,
    ...(state.currentModelReasoningRequestId === requestId && state.currentModelReasoningText
      ? { thoughtContent: state.currentModelReasoningText }
      : timelineThought
        ? { thoughtContent: timelineThought }
        : {}),
  };
}

function findModelAnswerText(state: TuiState, requestId: string): ModelTextBlock | undefined {
  const blocks = state.turns.at(-1)?.blocks;
  if (!blocks) return undefined;
  for (let index = blocks.length - 1; index >= 0; index -= 1) {
    const block = blocks[index]!;
    if (block.kind === 'text' && block.modelRequestId === requestId) return block;
  }
  return undefined;
}

function precedingToolSummary(
  state: TuiState,
  followingBlockId: number,
): Extract<OutputBlock, { kind: 'tool_summary' }> | undefined {
  const blocks = state.turns.at(-1)?.blocks;
  const index = blocks?.findIndex((block) => block.id === followingBlockId) ?? -1;
  const previous = index > 0 ? blocks?.[index - 1] : undefined;
  return previous?.kind === 'tool_summary' && previous.tools.length > 0 ? previous : undefined;
}

function appendCompletedReasoning(
  summary: Extract<OutputBlock, { kind: 'tool_summary' }>,
  text: string,
): Pick<Extract<OutputBlock, { kind: 'tool_summary' }>, 'timeline' | 'nextTimelineSeq'> {
  const timeline = summary.timeline ?? [];
  const last = timeline.at(-1);
  if (last?.kind === 'thinking' && last.text === text) return {};
  return {
    timeline: [
      ...timeline,
      { seq: summary.nextTimelineSeq ?? timeline.length, kind: 'thinking' as const, text },
    ],
    nextTimelineSeq: (summary.nextTimelineSeq ?? timeline.length) + 1,
  };
}

export function removeBlockById(state: TuiState, blockId: number): TuiState {
  const turns = state.turns.map((turn) => ({
    blocks: turn.blocks.filter((block) => block.id !== blockId),
  }));
  return { ...state, turns };
}

function annotateModelAnswer(
  state: TuiState,
  event: Extract<RuntimeClientEvent, { type: 'model.responded' }>,
): TuiState {
  const last = state.turns.at(-1)?.blocks.at(-1);
  const answer =
    findModelAnswerText(state, event.requestId) ??
    (last?.kind === 'text' &&
    last.modelRequestId === undefined &&
    event.summary !== undefined &&
    (last.content.startsWith(event.summary) || event.summary.startsWith(last.content))
      ? last
      : undefined);
  if (!answer) return state;
  const reasoningOwnedByToolSummary = findBlock(
    state,
    (block) =>
      block.kind === 'tool_summary' &&
      block.modelRequestId === event.requestId &&
      block.tools.length > 0,
  );
  const ownsReasoning =
    state.currentModelReasoningRequestId === event.requestId &&
    reasoningOwnedByToolSummary === undefined;
  return replaceBlockById(state, answer.id, {
    ...answer,
    ...(event.summary && /\S/u.test(event.summary) ? { content: event.summary } : {}),
    streaming: false,
    modelRequestId: event.requestId,
    modelTerminal: true,
    ...(event.durationMs === undefined ? {} : { modelDurationMs: event.durationMs }),
    ...(ownsReasoning && state.currentModelReasoningText
      ? {
          thoughtContent: state.currentModelReasoningText,
          ...(event.durationMs === undefined ? {} : { thoughtElapsedMs: event.durationMs }),
        }
      : {}),
  });
}

export function mergeCumulativeText(previous: string | undefined, next: string): string {
  if (!previous) return next;
  if (next.startsWith(previous)) return next;
  if (previous.startsWith(next)) return previous;
  return `${previous}${next}`;
}

function removeModelTextBlocks(state: TuiState, requestId: string): TuiState {
  const turns = state.turns.map((turn) => ({
    blocks: turn.blocks.filter(
      (block) => block.kind !== 'text' || block.modelRequestId !== requestId,
    ),
  }));
  return { ...state, turns };
}

function reconcileStreamedModelText(
  state: TuiState,
  event: Extract<RuntimeClientEvent, { type: 'model.responded' }>,
): TuiState {
  let next = removeStreamingModelComponent(state, event.requestId);
  const rendered = modelTextBlocks(next, event.requestId).map((block) => block.content);
  const summary = event.summary ?? state.currentModelTextSource;
  if (summary === undefined || !/\S/u.test(summary)) return next;
  const joined = rendered.join('');
  if (joined === summary || rendered.join('\n') === summary) return next;

  if (summary.startsWith(joined)) {
    const remainder = summary.slice(joined.length);
    if (remainder.length === 0) return next;
    return appendBlock(next, {
      id: next.nextBlockId,
      kind: 'text',
      content: remainder,
      streaming: false,
      presentationState: 'live',
      modelRequestId: event.requestId,
    });
  }

  // The model gateway normally prefix-fences retries. If a terminal response
  // still diverges, replace the mutable projection before it can be frozen;
  // never splice a new suffix onto a mismatched Markdown document.
  next = removeModelTextBlocks(next, event.requestId);
  return appendBlock(next, {
    id: next.nextBlockId,
    kind: 'text',
    content: summary,
    streaming: false,
    presentationState: 'live',
    modelRequestId: event.requestId,
  });
}

function annotateFirstModelText(
  state: TuiState,
  event: Extract<RuntimeClientEvent, { type: 'model.responded' }>,
  input: { thoughtContent?: string; thoughtElapsedMs?: number },
): TuiState {
  const first = modelTextBlocks(state, event.requestId)[0];
  if (!first) return state;
  return replaceBlockById(state, first.id, {
    ...first,
    streaming: false,
    modelRequestId: event.requestId,
    modelTerminal: true,
    ...(event.durationMs === undefined ? {} : { modelDurationMs: event.durationMs }),
    ...(input.thoughtElapsedMs === undefined
      ? first.thoughtElapsedMs === undefined &&
        first.thoughtContent !== undefined &&
        event.durationMs !== undefined
        ? { thoughtElapsedMs: event.durationMs }
        : {}
      : { thoughtElapsedMs: input.thoughtElapsedMs }),
    ...(input.thoughtContent === undefined ? {} : { thoughtContent: input.thoughtContent }),
  });
}

export function projectReasoningActivity(
  state: TuiState,
  event: Extract<RuntimeClientEvent, { type: 'reasoning.activity' }>,
): TuiState {
  if (requestPresentationIncomplete(state, event.requestId)) return state;
  const segmentText =
    state.currentModelReasoningRequestId === event.requestId &&
    state.currentModelReasoningSegmentId === event.segmentId
      ? mergeCumulativeText(state.currentModelReasoningText, event.text)
      : event.text;
  const cached = {
    ...state,
    currentModelReasoningStreamed: event.state === 'streaming',
    currentModelReasoningRequestId: event.requestId,
    currentModelReasoningSegmentId: event.segmentId,
    currentModelReasoningText: segmentText,
  };
  const answer = findModelAnswerText(cached, event.requestId);
  if (answer) {
    if (event.state !== 'completed') return cached;
    if (answer.presentationState === 'sealed') {
      // The assembly may retain late reasoning for recovery/history, but a
      // sealed answer is immutable and cannot acquire a new Thinking header.
      return {
        ...cached,
        currentModelReasoningRequestId: undefined,
        currentModelReasoningSegmentId: undefined,
        currentModelReasoningStreamed: false,
        currentModelReasoningText: undefined,
      };
    }
    if (state.currentModelTextStreamed === true) {
      // Content-first delivery has already established the visible answer as
      // the presentation owner. Keep late reasoning in RequestAssembly for
      // recovery, but do not retroactively insert a Thinking row ahead of
      // text the user has already seen.
      return {
        ...cached,
        currentModelReasoningRequestId: undefined,
        currentModelReasoningSegmentId: undefined,
        currentModelReasoningStreamed: false,
        currentModelReasoningText: undefined,
      };
    }
    // The durable final response can overtake the provider's completed
    // reasoning packet during reconnect/replay. When it immediately follows
    // an exploration summary, that reasoning owns the same visual phase—not
    // a second, text-attached Thinking header.
    const preceding = precedingToolSummary(cached, answer.id);
    if (preceding?.modelRequestId === event.requestId) {
      const durationMs = answer.modelDurationMs;
      const modelMs = preceding.modelMs ?? durationMs;
      return replaceBlockById(cached, preceding.id, {
        ...preceding,
        ...(modelMs === undefined ? {} : { modelMs, totalElapsedMs: modelMs }),
        modelRequestId: event.requestId,
        hasThought: true,
        hasThinking: true,
        ...appendCompletedReasoning(preceding, segmentText),
      });
    }
    // A durable final answer is sufficient ownership even when another
    // terminal projection has subsequently appended a visible block. Late
    // reasoning belongs to that answer's closed invocation; it must never
    // reopen a live Thought (which would replay the reasoning payload until
    // the following terminal arrives).
    return replaceBlockById(cached, answer.id, {
      ...answer,
      thoughtContent: segmentText,
      ...(answer.modelDurationMs === undefined ? {} : { thoughtElapsedMs: answer.modelDurationMs }),
    });
  }
  const activeSummary = findSummaryById(cached, cached.currentThoughtSummaryId);
  const bridgesCompletedExploration =
    cached.currentModelRequestId === undefined &&
    activeSummary?.active === true &&
    activeSummary.tools.length > 0 &&
    activeSummary.tools.every((tool) => tool.status !== 'queued' && tool.status !== 'running');
  // Ephemeral reasoning and durable model.requested use different delivery
  // lanes. The next invocation's reasoning can therefore reach the client
  // first. A terminal exploration tail is still the current Thought owner,
  // so adopt the new request instead of settling that owner and creating a
  // visually adjacent duplicate. An already-observed model request keeps the
  // normal strict identity path below.
  const continued = bridgesCompletedExploration
    ? continueActiveThought(cached, event.requestId)
    : cached;
  const next = ensureContentFreeThought(continued, event.requestId);
  if (event.state !== 'completed') return next;
  const summary = findSummaryById(next, next.currentThoughtSummaryId);
  if (!summary) return next;
  const text = next.currentModelReasoningText ?? event.text;
  return replaceBlockById(next, summary.id, {
    ...summary,
    hasThought: true,
    hasThinking: true,
    latestActivity: { kind: 'thinking', text },
    // The active interval is already represented by liveModelStartedAt.
    // Only model.responded adds its authoritative duration to the accumulator.
    ...(event.state === 'completed' ? appendCompletedReasoning(summary, text) : {}),
  });
}

export function projectModelTextDelta(
  state: TuiState,
  event: Extract<RuntimeClientEvent, { type: 'model.text_delta' }>,
): TuiState {
  if (requestPresentationIncomplete(state, event.requestId)) return state;
  if (state.settledModelRequestIds?.has(event.requestId)) return state;
  if (
    state.currentModelRequestId !== undefined &&
    state.currentModelRequestId !== event.requestId &&
    modelTextBlocks(state, event.requestId).length === 0
  ) {
    return state;
  }
  if (!/\S/u.test(event.text)) return state;

  const accepted = {
    ...state,
    currentModelTextStreamed: true as const,
    currentModelTextSource: event.text,
  };
  const activeSummary = findSummaryById(accepted, accepted.currentThoughtSummaryId);
  if (activeSummary?.active === true && activeSummary.modelRequestId === event.requestId) {
    // The provider does not reveal whether a response also contains tools
    // until model.responded. While a continuous exploration Thought owns the
    // request, keep cumulative text in the existing component splitter as a
    // classification-pending sequence. A final response will settle it as the
    // answer, while a tool-bearing response will remove it and keep the
    // progress caption on this same owner. Promoting a complete paragraph here
    // would irreversibly split the Thought before that classification is known.
    return accepted;
  }
  const renderedSource = renderedModelTextSource(accepted, event.requestId);
  if (!event.text.startsWith(renderedSource)) {
    // Retry visibility is prefix-fenced by the model gateway. A stale or
    // divergent ephemeral packet cannot rewrite already committed output;
    // the durable terminal remains the authoritative reconciliation point.
    return accepted;
  }
  const unpublishedSource = event.text.slice(renderedSource.length);
  if (unpublishedSource.length === 0) return accepted;
  const { committed, live } = splitStreamingMarkdown(unpublishedSource);

  if (!committed) {
    if (!live) return accepted;
    const prepared = prepareThoughtForCommittedText(
      removeStreamingModelComponent(awaitSafeThoughtTerminal(accepted), event.requestId),
      event.requestId,
    );
    let shown = showStreamingModelComponent(
      prepared.state,
      event.requestId,
      unpublishedSource,
      live,
    );
    const answer = findModelAnswerText(shown, event.requestId);
    if (answer) {
      shown = replaceBlockById(shown, answer.id, {
        ...answer,
        ...(prepared.thoughtElapsedMs === undefined
          ? {}
          : { thoughtElapsedMs: prepared.thoughtElapsedMs }),
        ...(prepared.thoughtContent === undefined
          ? {}
          : { thoughtContent: prepared.thoughtContent }),
      });
    }
    return shown;
  }

  const withoutLive = removeStreamingModelComponent(
    awaitSafeThoughtTerminal(accepted),
    event.requestId,
  );
  const prepared = prepareThoughtForCommittedText(withoutLive, event.requestId);
  const next = appendBlock(prepared.state, {
    id: prepared.state.nextBlockId,
    kind: 'text',
    content: committed,
    streaming: false,
    presentationState: 'live',
    modelRequestId: event.requestId,
    ...(prepared.thoughtElapsedMs === undefined
      ? {}
      : { thoughtElapsedMs: prepared.thoughtElapsedMs }),
    ...(prepared.thoughtContent === undefined ? {} : { thoughtContent: prepared.thoughtContent }),
  });
  return next;
}

function settledSummary(
  block: Extract<OutputBlock, { kind: 'tool_summary' }>,
): Extract<OutputBlock, { kind: 'tool_summary' }> {
  const toolsTerminal = block.tools.every(
    (tool) => tool.status !== 'queued' && tool.status !== 'running',
  );
  return {
    ...block,
    active: false,
    presentationState: toolsTerminal ? 'sealed' : 'live',
    latestActivity: undefined,
    totalElapsedMs: block.modelMs ?? Date.now() - block.createdAt,
    pendingCaption: undefined,
    ...(toolsTerminal ? { result: deriveToolSummaryResult(block.tools) } : {}),
  };
}

function detachFinalCaption(state: TuiState, caption: string): TuiState {
  const summary = findSummaryById(state, state.currentThoughtSummaryId);
  if (!summary) return appendFinalOnce(state, caption);
  if (summary.tools.length === 0) {
    const timelineThought = [...(summary.timeline ?? [])]
      .reverse()
      .find((entry) => entry.kind === 'thinking')?.text;
    const turnIndex = state.turns.length - 1;
    const turns = state.turns.slice();
    const turn = turns[turnIndex]!;
    turns[turnIndex] = { blocks: turn.blocks.filter((block) => block.id !== summary.id) };
    return appendBlock(
      {
        ...state,
        turns,
        currentThoughtSummaryId: undefined,
      },
      {
        id: state.nextBlockId,
        kind: 'text',
        content: caption,
        streaming: false,
        presentationState: 'live',
        ...(summary.modelRequestId === undefined ? {} : { modelRequestId: summary.modelRequestId }),
        thoughtElapsedMs: summary.modelMs ?? summary.totalElapsedMs,
        ...(state.currentModelReasoningRequestId === summary.modelRequestId &&
        state.currentModelReasoningText
          ? { thoughtContent: state.currentModelReasoningText }
          : timelineThought
            ? { thoughtContent: timelineThought }
            : {}),
      },
    );
  }
  const settled = replaceBlockById(state, summary.id, settledSummary(summary));
  const appended = appendFinalOnce({ ...settled, currentThoughtSummaryId: undefined }, caption);
  const answer = appended.turns.at(-1)?.blocks.at(-1);
  return answer?.kind === 'text' && summary.modelRequestId !== undefined
    ? replaceBlockById(appended, answer.id, {
        ...answer,
        modelRequestId: summary.modelRequestId,
      })
    : appended;
}

function clearCompletedModelState(state: TuiState, requestId: string): TuiState {
  // `model.responded` is the sole model lifecycle terminal.  Mark every text
  // component owned by this request in one pass, including a remainder
  // appended while reconciling cumulative streaming text.  Timeline must not
  // infer terminality from `streaming === false` or from block position.
  const turns = state.turns.map((turn) => {
    let changed = false;
    const blocks = turn.blocks.map((block) => {
      if (
        (block.kind !== 'text' && block.kind !== 'tool_summary') ||
        block.modelRequestId !== requestId
      ) {
        return block;
      }
      if (block.kind === 'tool_summary') {
        if (block.modelTerminal === true) return block;
        changed = true;
        return { ...block, modelTerminal: true };
      }
      if (
        block.modelTerminal === true &&
        block.streaming !== true &&
        block.presentationState === 'sealed'
      ) {
        return block;
      }
      changed = true;
      return {
        ...block,
        modelTerminal: true,
        streaming: false,
        presentationState: 'sealed' as const,
      };
    });
    return changed ? { blocks } : turn;
  });
  const projectionChanged = turns.some((turn, index) => turn !== state.turns[index]);
  const nextState = projectionChanged ? { ...state, turns } : state;
  const settledModelRequestIds = new Set(state.settledModelRequestIds ?? []);
  settledModelRequestIds.add(requestId);
  while (settledModelRequestIds.size > 256) {
    const first = settledModelRequestIds.values().next().value;
    if (first === undefined) break;
    settledModelRequestIds.delete(first);
  }
  const ownsCurrentRequest = state.currentModelRequestId === requestId;
  const ownsReasoning = state.currentModelReasoningRequestId === requestId;
  return {
    ...nextState,
    settledModelRequestIds,
    ...(ownsCurrentRequest
      ? {
          currentModelRequestId: undefined,
          currentModelTextStreamed: undefined,
          currentModelTextSource: undefined,
        }
      : {}),
    ...(state.toolBearingModelRequestId === requestId
      ? { toolBearingModelRequestId: undefined, toolBearingPresentationGroupId: undefined }
      : {}),
    ...(ownsReasoning
      ? {
          currentModelReasoningRequestId: undefined,
          currentModelReasoningSegmentId: undefined,
          currentModelReasoningStreamed: false,
          currentModelReasoningText: undefined,
        }
      : {}),
  };
}

export function projectModelResponded(
  state: TuiState,
  event: Extract<RuntimeClientEvent, { type: 'model.responded' }>,
): TuiState {
  if (state.settledModelRequestIds?.has(event.requestId)) return state;
  const hasTerminalProjection = state.turns.some((turn) =>
    turn.blocks.some(
      (block) =>
        (block.kind === 'text' || block.kind === 'tool_summary') &&
        block.modelRequestId === event.requestId &&
        block.modelTerminal === true,
    ),
  );
  if (hasTerminalProjection) return state;
  const existingAnswer = findModelAnswerText(state, event.requestId);
  const activeSummary = findSummaryById(state, state.currentThoughtSummaryId);
  const requestWasAdmitted = state.requestAssemblies?.has(event.requestId) === true;
  if (
    state.currentModelRequestId !== undefined &&
    state.currentModelRequestId !== event.requestId &&
    state.toolBearingModelRequestId !== event.requestId &&
    activeSummary?.modelRequestId !== event.requestId &&
    existingAnswer === undefined &&
    !requestWasAdmitted
  ) {
    return state;
  }
  let next = state;
  if (
    event.toolCallCount > 0 &&
    findSummaryById(next, next.currentThoughtSummaryId) === undefined &&
    next.currentModelReasoningRequestId === event.requestId &&
    modelTextBlocks(next, event.requestId).length === 0
  ) {
    next = ensureContentFreeThought(next, event.requestId);
  }
  next = addSafeThoughtDuration(next, event.durationMs);
  const bufferedToolNarration =
    state.currentModelTextStreamed === true &&
    event.toolCallCount > 0 &&
    modelTextBlocks(next, event.requestId).length === 0;
  if (state.currentModelTextStreamed === true && !bufferedToolNarration) {
    next = reconcileStreamedModelText(next, event);
    const firstAnswer = modelTextBlocks(next, event.requestId)[0];
    const preceding = firstAnswer ? precedingToolSummary(next, firstAnswer.id) : undefined;
    const precedingOwnsReasoning = preceding?.modelRequestId === event.requestId;
    const current = findSummaryById(next, next.currentThoughtSummaryId);

    if (event.toolCallCount > 0) {
      let settled = next;
      if (current?.tools.length === 0) {
        settled = {
          ...removeBlockById(settled, current.id),
          currentThoughtSummaryId: undefined,
        };
        settled = annotateFirstModelText(settled, event, {
          thoughtElapsedMs: current.modelMs ?? current.totalElapsedMs,
          ...(state.currentModelReasoningRequestId === event.requestId &&
          state.currentModelReasoningText
            ? { thoughtContent: state.currentModelReasoningText }
            : {}),
        });
      } else {
        settled = settleCurrentThought(settled);
      }
      settled = clearCompletedModelState(settled, event.requestId);
      return {
        ...settled,
        toolBearingModelRequestId: event.requestId,
        toolBearingPresentationGroupId: event.messageId,
      };
    }

    let completed = next;
    if (current?.tools.length === 0) {
      completed = {
        ...removeBlockById(completed, current.id),
        currentThoughtSummaryId: undefined,
      };
      completed = annotateFirstModelText(completed, event, {
        thoughtElapsedMs: current.modelMs ?? current.totalElapsedMs,
        ...(state.currentModelReasoningRequestId === event.requestId &&
        state.currentModelReasoningText
          ? { thoughtContent: state.currentModelReasoningText }
          : {}),
      });
    } else {
      completed = settleCurrentThought(
        current?.pendingCaption === undefined
          ? completed
          : replaceBlockById(completed, current.id, {
              ...current,
              pendingCaption: undefined,
            }),
      );
      completed = annotateFirstModelText(
        completed,
        event,
        precedingOwnsReasoning || current?.tools.length
          ? {}
          : {
              ...(state.currentModelReasoningRequestId === event.requestId &&
              state.currentModelReasoningText
                ? { thoughtContent: state.currentModelReasoningText }
                : {}),
              ...(state.currentModelReasoningRequestId === event.requestId &&
              event.durationMs !== undefined
                ? { thoughtElapsedMs: event.durationMs }
                : {}),
            },
      );
    }
    return finalizeLastTurnStreaming(clearCompletedModelState(completed, event.requestId));
  }
  const streamedAnswer = existingAnswer ?? findModelAnswerText(next, event.requestId);
  if (streamedAnswer && event.toolCallCount === 0) {
    const current = findSummaryById(next, next.currentThoughtSummaryId);
    if (current?.tools.length === 0) {
      next = {
        ...removeBlockById(next, current.id),
        currentThoughtSummaryId: undefined,
      };
    } else if (current) {
      next = settleCurrentThought(next);
    }
    return finalizeLastTurnStreaming(
      clearCompletedModelState(annotateModelAnswer(next, event), event.requestId),
    );
  }
  if (event.toolCallCount > 0) {
    const hasNarration = event.summary !== undefined && /\S/u.test(event.summary);
    if (streamedAnswer) {
      // A component already published by model.text_delta is user-visible and
      // therefore remains a real presentation boundary even when the terminal
      // response also contains tools. Never pull painted output back into the
      // Thought owner.
      const prepared = prepareThoughtForCommittedText(next, event.requestId);
      next = prepared.state;
      next = replaceBlockById(next, streamedAnswer.id, {
        ...streamedAnswer,
        ...(hasNarration ? { content: event.summary! } : {}),
        streaming: false,
        modelRequestId: event.requestId,
        ...(event.durationMs === undefined ? {} : { modelDurationMs: event.durationMs }),
        ...(prepared.thoughtElapsedMs === undefined
          ? {}
          : { thoughtElapsedMs: prepared.thoughtElapsedMs }),
        ...(prepared.thoughtContent === undefined
          ? {}
          : { thoughtContent: prepared.thoughtContent }),
      });
    } else if (hasNarration) {
      // A terminal-only tool-bearing caption has never been painted. It is
      // progress narration inside the continuous exploration phase, not a
      // user-visible answer boundary. Keep it on the current owner so the
      // matching tools and following model invocation extend one Thought.
      const owner = findSummaryById(next, next.currentThoughtSummaryId);
      if (owner) {
        next = replaceBlockById(next, owner.id, {
          ...owner,
          modelRequestId: event.requestId,
          pendingCaption: mergeCumulativeText(owner.pendingCaption, event.summary!),
        });
      } else {
        // Without a live Thought there is no exploration owner to preserve.
        // Keep the model's visible text as an ordinary boundary; the later
        // tool presentation will decide its own standalone/exploration shape.
        next = appendBlock(next, {
          id: next.nextBlockId,
          kind: 'text',
          content: event.summary!,
          streaming: false,
          presentationState: 'live',
          modelRequestId: event.requestId,
          ...(event.durationMs === undefined ? {} : { modelDurationMs: event.durationMs }),
        });
      }
    }
    const remaining = findSummaryById(next, next.currentThoughtSummaryId);
    const resumed = remaining
      ? replaceBlockById(next, remaining.id, {
          ...remaining,
          modelRequestId: event.requestId,
          active: true,
        })
      : next;
    const completed = clearCompletedModelState(resumed, event.requestId);
    return {
      ...completed,
      toolBearingModelRequestId: event.requestId,
      toolBearingPresentationGroupId: event.messageId,
    };
  }
  if (
    streamedAnswer === undefined &&
    (event.summary === undefined || !/\S/u.test(event.summary)) &&
    next.currentModelReasoningRequestId === event.requestId &&
    next.currentModelReasoningText !== undefined &&
    findSummaryById(next, next.currentThoughtSummaryId) === undefined
  ) {
    return {
      ...next,
      currentModelRequestId: undefined,
      currentModelTextStreamed: undefined,
      currentModelTextSource: undefined,
      currentModelReasoningSegmentId: undefined,
      currentModelReasoningStreamed: false,
    };
  }
  const summary = findSummaryById(next, next.currentThoughtSummaryId);
  if (summary?.active && event.summary && /\S/u.test(event.summary)) {
    next = replaceBlockById(next, summary.id, {
      ...summary,
      modelRequestId: event.requestId,
      pendingCaption: mergeCumulativeText(summary.pendingCaption, event.summary),
    });
  }
  const current = findSummaryById(next, next.currentThoughtSummaryId);
  const finalText = current?.pendingCaption ?? event.summary;
  const completed =
    finalText && /\S/u.test(finalText)
      ? detachFinalCaption(next, finalText)
      : settleCurrentThought(next);
  return finalizeLastTurnStreaming(
    clearCompletedModelState(annotateModelAnswer(completed, event), event.requestId),
  );
}

export function settleUserCancelledTerminal(state: TuiState): TuiState {
  const cancelled = projectDurableUserCancelledTurn(state);
  const settled = settleCurrentThought(cancelled);
  return {
    ...settled,
    interrupt: null,
    pendingToolCalls: {},
    pendingApprovals: new Map(),
    activeApprovalId: null,
    cancelRequestedRunId: undefined,
    exited: false,
    currentModelRequestId: undefined,
    currentModelTextStreamed: undefined,
    currentModelTextSource: undefined,
    toolBearingModelRequestId: undefined,
    toolBearingPresentationGroupId: undefined,
    currentModelReasoningSegmentId: undefined,
    currentModelReasoningStreamed: false,
    currentModelReasoningText: undefined,
    currentModelReasoningRequestId: undefined,
  };
}

export function terminalOutcome(
  status: 'completed' | 'cancelled' | 'failed' | 'aborted',
): PresentationTerminalOutcome {
  return status === 'failed' || status === 'aborted'
    ? 'failed'
    : status === 'cancelled'
      ? 'cancelled'
      : 'completed';
}

export function settleTerminal(
  state: TuiState,
  summary: string | undefined,
  finalRun: boolean,
  outcome: PresentationTerminalOutcome,
): TuiState {
  const current = findSummaryById(state, state.currentThoughtSummaryId);
  const lastModelTextRequestId = [...(state.turns.at(-1)?.blocks ?? [])]
    .reverse()
    .find((block) => block.kind === 'text' && block.modelRequestId !== undefined);
  const terminalRequestId =
    current?.modelRequestId ??
    state.currentModelRequestId ??
    (lastModelTextRequestId?.kind === 'text' ? lastModelTextRequestId.modelRequestId : undefined);
  const pendingCaption = current?.pendingCaption;
  const sameCumulativeAnswer =
    pendingCaption !== undefined &&
    summary !== undefined &&
    (pendingCaption.startsWith(summary) || summary.startsWith(pendingCaption));
  const settled = pendingCaption
    ? detachFinalCaption(
        state,
        sameCumulativeAnswer ? mergeCumulativeText(pendingCaption, summary!) : pendingCaption,
      )
    : settleCurrentThought(state);
  const ownedText = terminalRequestId ? modelTextBlocks(settled, terminalRequestId) : [];
  const alreadyRendered =
    summary !== undefined &&
    ownedText.length > 0 &&
    (ownedText.map((block) => block.content).join('') === summary ||
      ownedText.map((block) => block.content).join('\n') === summary);
  let next = summary === undefined || alreadyRendered ? settled : appendFinalOnce(settled, summary);
  const answer = next.turns.at(-1)?.blocks.at(-1);
  if (
    answer?.kind === 'text' &&
    terminalRequestId !== undefined &&
    answer.modelRequestId !== terminalRequestId
  ) {
    next = replaceBlockById(next, answer.id, {
      ...answer,
      modelRequestId: terminalRequestId,
    });
  } else if (answer?.kind === 'text' && terminalRequestId !== undefined) {
    next = replaceBlockById(next, answer.id, {
      ...answer,
      streaming: false,
    });
  }
  next = finalizeLastTurnStreaming(
    finalRun
      ? sealAllPresentationBlocks(next, outcome)
      : sealLastTurnPresentationBlocks(next, outcome),
  );
  return finalRun
    ? {
        ...next,
        cancelRequestedRunId: undefined,
        runStartTime: undefined,
        exited: true,
        currentModelRequestId: undefined,
        currentModelTextStreamed: undefined,
        currentModelTextSource: undefined,
        toolBearingModelRequestId: undefined,
        toolBearingPresentationGroupId: undefined,
        currentModelReasoningRequestId: undefined,
        currentModelReasoningSegmentId: undefined,
        currentModelReasoningStreamed: false,
        currentModelReasoningText: undefined,
      }
    : next;
}

export function settlePresentationBoundary(state: TuiState): TuiState {
  let prepared = state;
  if (
    state.currentThoughtSummaryId === undefined &&
    state.currentModelReasoningRequestId !== undefined &&
    state.currentModelReasoningText !== undefined
  ) {
    prepared = ensureContentFreeThought(state, state.currentModelReasoningRequestId);
  }
  const summary = findSummaryById(prepared, prepared.currentThoughtSummaryId);
  const settled = summary?.pendingCaption
    ? detachFinalCaption(prepared, summary.pendingCaption)
    : settleCurrentThought(prepared);
  // An interaction or standalone tool consumes the preceding reasoning as a
  // presentation phase. Later boundaries in the same tool batch must not
  // materialize that request-scoped payload again.
  return {
    ...settled,
    currentModelReasoningRequestId: undefined,
    currentModelReasoningSegmentId: undefined,
    currentModelReasoningStreamed: false,
    currentModelReasoningText: undefined,
  };
}

/**
 * Canonical projector boundary used by authoritative snapshots and process
 * lifecycle actions. Non-event reducers must not derive terminality from
 * OutputBlock variant fields themselves; they delegate this transition to
 * the same projector that owns live Runtime event settlement.
 */
export function projectPresentationBoundary(state: TuiState): TuiState {
  return finalizeLastTurnStreaming(settlePresentationBoundary(state));
}

export function settleCurrentThought(state: TuiState): TuiState {
  const turnIndex = state.turns.length - 1;
  const turn = state.turns[turnIndex];
  if (!turn) {
    return {
      ...state,
      currentThoughtSummaryId: undefined,
    };
  }
  let changed = false;
  const blocks = turn.blocks.map((block) => {
    if (block.kind !== 'tool_summary' || !block.active) return block;
    changed = true;
    const toolsTerminal =
      block.tools.length > 0 &&
      block.tools.every((tool) => tool.status !== 'queued' && tool.status !== 'running');
    return {
      ...block,
      active: false,
      ...(block.tools.length === 0 || toolsTerminal
        ? { presentationState: 'sealed' as const }
        : { presentationState: 'live' as const }),
      ...(toolsTerminal ? { result: deriveToolSummaryResult(block.tools) } : {}),
    };
  });
  if (!changed && state.currentThoughtSummaryId === undefined) {
    return state;
  }
  const turns = state.turns.slice();
  turns[turnIndex] = { blocks };
  return { ...state, turns, currentThoughtSummaryId: undefined };
}

function awaitSafeThoughtTerminal(state: TuiState): TuiState {
  const summary = findSummaryById(state, state.currentThoughtSummaryId);
  if (!summary?.active) return state;
  return {
    ...replaceBlockById(state, summary.id, {
      ...summary,
      active: false,
    }),
  };
}
