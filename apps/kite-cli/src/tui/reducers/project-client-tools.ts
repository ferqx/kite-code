import type {
  RuntimeClientEvent,
  RuntimeClientInteraction,
  RuntimeToolPresentation,
} from '@kite-ai/runtime-contract';
import {
  formatToolResultForDisplay,
  getToolDetail,
  getToolPreview,
} from '../components/render-utils';
import type {
  AcceptedPresentationEnvelope,
  ConsolidatedToolEntry,
  OutputBlock,
  TuiInteractionOwner,
  TuiPendingApproval,
  TuiState,
} from '../types';
import { buildToolSummaryLine } from './consolidate-tools';
import type { SubagentPhaseEvent, SubagentReviewEvent } from './handle-client-event';
import { appendBlock, findBlock, replaceBlockById } from './helpers';
import {
  modelTextBlocks,
  settleCurrentThought,
  settlePresentationBoundary,
} from './project-client-model';
import { deriveToolSummaryResult } from './tool-summary-result';

export function ensureContentFreeThought(state: TuiState, requestId?: string): TuiState {
  const current = findSummaryById(state, state.currentThoughtSummaryId);
  const currentOwnsRequest =
    current?.active === true &&
    (requestId === undefined ||
      current.modelRequestId === requestId ||
      (current.modelRequestId === undefined && current.tools.length === 0));
  if (current?.active && currentOwnsRequest) {
    return replaceBlockById(state, current.id, {
      ...current,
      ...(requestId === undefined ? {} : { modelRequestId: requestId }),
      ...(current.liveModelStartedAt === undefined ? { liveModelStartedAt: Date.now() } : {}),
      hasThought: true,
      hasThinking: true,
    });
  }
  const resumable =
    requestId === undefined
      ? undefined
      : findBlock(
          state,
          (block) =>
            block.kind === 'tool_summary' &&
            block.modelRequestId === requestId &&
            block.tools.length === 0 &&
            block.hasThinking === true,
        );
  if (resumable?.kind === 'tool_summary') {
    return {
      ...replaceBlockById(state, resumable.id, {
        ...resumable,
        active: true,
      }),
      currentThoughtSummaryId: resumable.id,
    };
  }
  const base = current?.active ? settleCurrentThought(state) : state;
  const block: Extract<OutputBlock, { kind: 'tool_summary' }> = {
    id: base.nextBlockId,
    kind: 'tool_summary',
    presentationState: 'live',
    tools: [],
    totalElapsedMs: 0,
    createdAt: Date.now(),
    liveModelStartedAt: Date.now(),
    summaryLine: '',
    active: true,
    ...(requestId === undefined ? {} : { modelRequestId: requestId }),
    hasThought: true,
    hasThinking: true,
  };
  const next = appendBlock(base, block);
  return {
    ...next,
    currentThoughtSummaryId: block.id,
  };
}

export function addSafeThoughtDuration(state: TuiState, durationMs: number | undefined): TuiState {
  if (durationMs === undefined || durationMs < 0) return state;
  const summary = findSummaryById(state, state.currentThoughtSummaryId);
  if (!summary) return state;
  const visibleAnswerStarted =
    summary.modelRequestId !== undefined &&
    modelTextBlocks(state, summary.modelRequestId).length > 0;
  if (!summary.active && visibleAnswerStarted) return state;
  const modelMs = (summary.modelMs ?? 0) + durationMs;
  return replaceBlockById(state, summary.id, {
    ...summary,
    modelMs,
    totalElapsedMs: modelMs,
    liveModelStartedAt: undefined,
  });
}

function appendSafeTool(
  state: TuiState,
  toolId: string,
  toolName: string | undefined,
  status: Extract<OutputBlock, { kind: 'tool_card' }>['status'],
  summary: string,
  args: Record<string, unknown> = {},
): TuiState {
  const existing = findBlock(
    state,
    (block) => block.kind === 'tool_card' && block.callId === toolId,
  );
  if (existing?.kind === 'tool_card')
    return updateSafeTool(state, toolId, toolName, status, summary, args);
  return appendBlock(state, {
    id: state.nextBlockId,
    kind: 'tool_card',
    callId: toolId,
    name: toolName ?? 'other',
    args,
    status,
    presentationState: isTerminalToolStatus(status) ? 'sealed' : 'live',
    summary,
    preview: getToolPreview(toolName ?? 'other', args),
    detail: getToolDetail(toolName ?? 'other', args),
  });
}

function updateSafeTool(
  state: TuiState,
  toolId: string,
  toolName: string | undefined,
  status: Extract<OutputBlock, { kind: 'tool_card' }>['status'],
  summary: string,
  args?: Record<string, unknown>,
): TuiState {
  const existing = findBlock(
    state,
    (block) => block.kind === 'tool_card' && block.callId === toolId,
  );
  if (existing?.kind !== 'tool_card') {
    return appendSafeTool(state, toolId, toolName, status, summary, args ?? {});
  }
  // Tool lifecycle is monotonic. Once terminal, a late progress/retry or
  // duplicate terminal fact cannot mutate the visible card.
  if (isTerminalToolStatus(existing.status)) return state;
  return replaceBlockById(state, existing.id, {
    ...existing,
    ...(toolName === undefined ? {} : { name: toolName }),
    ...(args === undefined
      ? {}
      : {
          args,
          preview: getToolPreview(toolName ?? existing.name, args),
          detail: getToolDetail(toolName ?? existing.name, args),
        }),
    status,
    presentationState: isTerminalToolStatus(status) ? 'sealed' : 'live',
    summary,
  });
}

type SafeToolStatus = Extract<OutputBlock, { kind: 'tool_card' }>['status'];
type ClientToolPresentation = RuntimeToolPresentation;

function isTerminalToolStatus(status: SafeToolStatus): boolean {
  return (
    status === 'done' ||
    status === 'error' ||
    status === 'rejected' ||
    status === 'cancelled' ||
    status === 'timeout' ||
    status === 'exhausted'
  );
}

function removePendingTool(state: TuiState, toolId: string): TuiState {
  if (state.pendingToolCalls[toolId] === undefined) return state;
  const { [toolId]: _removed, ...pendingToolCalls } = state.pendingToolCalls;
  return { ...state, pendingToolCalls };
}

function queuedToolPresentation(
  event: Extract<RuntimeClientEvent, { type: 'tool.queued' }>,
): ClientToolPresentation {
  return event.presentation;
}

function terminalToolPresentation(
  event: Extract<
    RuntimeClientEvent,
    { type: 'tool.finished' | 'tool.failed' | 'tool.rejected' | 'tool.cancelled' }
  >,
): ClientToolPresentation | undefined {
  return event.presentation;
}

function eventPresentationGroupId(
  event: Extract<
    RuntimeClientEvent,
    { type: 'tool.finished' | 'tool.failed' | 'tool.rejected' | 'tool.cancelled' }
  >,
): string | undefined {
  const value = (event as unknown as { presentationGroupId?: unknown }).presentationGroupId;
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

export function terminalToolStatus(
  event: Extract<RuntimeClientEvent, { type: 'tool.finished' }>,
): Extract<SafeToolStatus, 'done' | 'error' | 'exhausted'> {
  if (event.result.ok) return 'done';
  return event.result.status === 'exhausted' ? 'exhausted' : 'error';
}

function pendingPresentation(
  pending: TuiState['pendingToolCalls'][string] | undefined,
): ClientToolPresentation | undefined {
  return pending?.presentation;
}

export function queueSafeClientTool(
  state: TuiState,
  event: Extract<RuntimeClientEvent, { type: 'tool.queued' }>,
): TuiState {
  if (state.pendingToolCalls[event.toolId] !== undefined) return state;
  const terminalCard = findBlock(
    state,
    (block) =>
      block.kind === 'tool_card' &&
      block.callId === event.toolId &&
      isTerminalToolStatus(block.status),
  );
  const terminalSummary = findBlock(
    state,
    (block) =>
      block.kind === 'tool_summary' &&
      block.tools.some((tool) => tool.callId === event.toolId && isTerminalToolStatus(tool.status)),
  );
  if (terminalCard !== undefined || terminalSummary !== undefined) return state;
  return {
    ...state,
    pendingToolCalls: {
      ...state.pendingToolCalls,
      [event.toolId]: {
        name: event.toolName ?? 'other',
        ...(event.displayLabel === undefined ? {} : { displayName: event.displayLabel }),
        args: { ...event.arguments },
        presentation: queuedToolPresentation(event),
        ...(event.presentationGroupId === undefined
          ? {}
          : { presentationGroupId: event.presentationGroupId }),
        ...(event.presentationGroupId !== undefined &&
        event.presentationGroupId === state.toolBearingPresentationGroupId &&
        state.toolBearingModelRequestId !== undefined
          ? { modelRequestId: state.toolBearingModelRequestId }
          : {}),
      },
    },
  };
}

export function findSummaryById(
  state: TuiState,
  summaryId: number | undefined,
): Extract<OutputBlock, { kind: 'tool_summary' }> | undefined {
  if (summaryId === undefined) return undefined;
  const block = findBlock(
    state,
    (candidate) => candidate.kind === 'tool_summary' && candidate.id === summaryId,
  );
  return block?.kind === 'tool_summary' ? block : undefined;
}

function standaloneStartedBeforeCurrentThought(state: TuiState, toolId: string): boolean {
  const current = findSummaryById(state, state.currentThoughtSummaryId);
  const standalone = findBlock(
    state,
    (block) => block.kind === 'tool_card' && block.callId === toolId,
  );
  return current !== undefined && standalone?.kind === 'tool_card' && standalone.id < current.id;
}

function updateSafeSummaryEntry(
  state: TuiState,
  summary: Extract<OutputBlock, { kind: 'tool_summary' }>,
  toolId: string,
  status: SafeToolStatus,
  toolSummary: string,
  totalLines?: number,
  toolName?: string,
  toolArgs?: Record<string, unknown>,
): TuiState {
  const current = summary.tools.find((tool) => tool.callId === toolId);
  if (current && isTerminalToolStatus(current.status)) return state;
  if (!current && !summary.active) return state;
  const nextTool: ConsolidatedToolEntry = {
    callId: toolId,
    name: toolName ?? 'other',
    args: toolArgs ?? {},
    status,
    ok: status === 'done',
    summary: toolSummary,
    ...(totalLines === undefined ? {} : { totalLines }),
  };
  const tools = current
    ? summary.tools.map((tool) =>
        tool.callId === toolId
          ? {
              ...tool,
              status,
              ok: status === 'done',
              summary: toolSummary,
              ...(totalLines === undefined ? {} : { totalLines }),
            }
          : tool,
      )
    : [...summary.tools, nextTool];
  const toolsTerminal = tools.every(
    (tool) => tool.status !== 'queued' && tool.status !== 'running',
  );
  return replaceBlockById(state, summary.id, {
    ...summary,
    tools,
    summaryLine: buildToolSummaryLine(tools),
    latestActivity: { kind: 'tool', callId: toolId },
    ...(toolsTerminal && !summary.active
      ? { presentationState: 'sealed' as const }
      : { presentationState: 'live' as const }),
    ...(summary.active ? {} : { result: deriveToolSummaryResult(tools) }),
  });
}

function materializeSafeClientTool(
  state: TuiState,
  toolId: string,
  toolName: string,
  args: Record<string, unknown>,
  status: SafeToolStatus,
  toolSummary: string,
  totalLines?: number,
  presentationGroupId?: string,
  modelRequestId?: string,
): TuiState {
  let withoutPending = removePendingTool(state, toolId);
  if (
    withoutPending.currentThoughtSummaryId === undefined &&
    modelRequestId !== undefined &&
    withoutPending.currentModelReasoningRequestId === modelRequestId &&
    withoutPending.currentModelReasoningText !== undefined
  ) {
    withoutPending = ensureContentFreeThought(withoutPending, modelRequestId);
  }
  const existing = findSummaryById(
    withoutPending,
    presentationGroupId === undefined
      ? withoutPending.explorationSummaryIds[toolId]
      : withoutPending.presentationGroupSummaryIds?.[presentationGroupId],
  );
  if (existing) {
    const updated = updateSafeSummaryEntry(
      withoutPending,
      existing,
      toolId,
      status,
      toolSummary,
      totalLines,
      toolName,
      args,
    );
    return {
      ...updated,
      explorationSummaryIds: {
        ...updated.explorationSummaryIds,
        [toolId]: existing.id,
      },
      ...(presentationGroupId === undefined
        ? {}
        : {
            presentationGroupSummaryIds: {
              ...updated.presentationGroupSummaryIds,
              [presentationGroupId]: existing.id,
            },
          }),
    };
  }

  let active = findSummaryById(withoutPending, withoutPending.currentThoughtSummaryId);
  const adoptsNextPresentationGroup =
    active?.active === true &&
    modelRequestId !== undefined &&
    active.modelRequestId === modelRequestId &&
    presentationGroupId !== undefined &&
    active.presentationGroupId !== undefined &&
    active.presentationGroupId !== presentationGroupId &&
    active.tools.length > 0 &&
    active.tools.every((tool) => tool.status !== 'queued' && tool.status !== 'running');
  if (
    active?.active === true &&
    presentationGroupId !== undefined &&
    active.presentationGroupId !== undefined &&
    active.presentationGroupId !== presentationGroupId &&
    !adoptsNextPresentationGroup
  ) {
    // Explicit Server group boundaries are stronger than arrival adjacency.
    // Close the previous read-only group before opening this one. A buffered
    // tool-bearing caption is progress owned by that group, not an answer to
    // detach as standalone text at the group boundary.
    const previousGroup = active.pendingCaption
      ? replaceBlockById(withoutPending, active.id, { ...active, pendingCaption: undefined })
      : withoutPending;
    withoutPending = settlePresentationBoundary(previousGroup);
    active = findSummaryById(withoutPending, withoutPending.currentThoughtSummaryId);
  }
  if (modelRequestId === undefined && active?.active === true && active.hasThought === true) {
    withoutPending = settlePresentationBoundary(withoutPending);
    active = findSummaryById(withoutPending, withoutPending.currentThoughtSummaryId);
  }
  const activeOwnsRequest =
    modelRequestId === undefined
      ? active?.modelRequestId === undefined &&
        active?.hasThought !== true &&
        (presentationGroupId === undefined || active?.presentationGroupId === presentationGroupId)
      : active?.modelRequestId === modelRequestId &&
        (presentationGroupId === undefined ||
          active?.presentationGroupId === undefined ||
          active?.presentationGroupId === presentationGroupId ||
          adoptsNextPresentationGroup);
  if (active?.active && activeOwnsRequest) {
    const pendingCaption = active.pendingCaption;
    const tools = [
      ...active.tools,
      {
        callId: toolId,
        name: toolName,
        args,
        ok: status === 'done',
        status,
        summary: toolSummary,
        ...(totalLines === undefined ? {} : { totalLines }),
      },
    ];
    return {
      ...replaceBlockById(withoutPending, active.id, {
        ...active,
        ...(presentationGroupId === undefined
          ? {}
          : active.presentationGroupId === undefined || adoptsNextPresentationGroup
            ? { presentationGroupId }
            : {}),
        tools,
        summaryLine: buildToolSummaryLine(tools),
        latestActivity: { kind: 'tool', callId: toolId },
        ...(pendingCaption === undefined
          ? {}
          : {
              captions: [...(active.captions ?? []), pendingCaption],
              pendingCaption: undefined,
            }),
      }),
      explorationSummaryIds: {
        ...withoutPending.explorationSummaryIds,
        [toolId]: active.id,
      },
      ...(presentationGroupId === undefined
        ? {}
        : {
            presentationGroupSummaryIds: {
              ...withoutPending.presentationGroupSummaryIds,
              [presentationGroupId]: active.id,
            },
          }),
    };
  }

  const detachedFromActiveThought = active?.active === true && !activeOwnsRequest;
  const block: Extract<OutputBlock, { kind: 'tool_summary' }> = {
    id: withoutPending.nextBlockId,
    kind: 'tool_summary',
    presentationState: 'live',
    ...(presentationGroupId === undefined ? {} : { presentationGroupId }),
    tools: [
      {
        callId: toolId,
        name: toolName,
        args,
        ok: status === 'done',
        status,
        summary: toolSummary,
        ...(totalLines === undefined ? {} : { totalLines }),
      },
    ],
    totalElapsedMs: 0,
    createdAt: Date.now(),
    summaryLine: buildToolSummaryLine([
      {
        callId: toolId,
        name: toolName,
        args,
        ok: status === 'done',
        status,
        summary: toolSummary,
      },
    ]),
    active: !detachedFromActiveThought,
    ...(modelRequestId === undefined ? {} : { modelRequestId }),
    hasThought: false,
    latestActivity: { kind: 'tool', callId: toolId },
  };
  const next = appendBlock(withoutPending, block);
  if (detachedFromActiveThought) {
    return {
      ...next,
      explorationSummaryIds: { ...withoutPending.explorationSummaryIds, [toolId]: block.id },
      ...(presentationGroupId === undefined
        ? {}
        : {
            presentationGroupSummaryIds: {
              ...withoutPending.presentationGroupSummaryIds,
              [presentationGroupId]: block.id,
            },
          }),
    };
  }
  return {
    ...next,
    explorationSummaryIds: { ...withoutPending.explorationSummaryIds, [toolId]: block.id },
    ...(presentationGroupId === undefined
      ? {}
      : {
          presentationGroupSummaryIds: {
            ...withoutPending.presentationGroupSummaryIds,
            [presentationGroupId]: block.id,
          },
        }),
    currentThoughtSummaryId: block.id,
  };
}

export function startSafeClientTool(state: TuiState, toolId: string, summary: string): TuiState {
  const pending = state.pendingToolCalls[toolId];
  // A started fact has no tool identity of its own. If the matching queued
  // projection was outside this client's retained window, do not invent a
  // generic `Tool` card; a named terminal fact can still materialize the exact
  // card later, while an unnamed cancellation remains invisible.
  if (!pending) return state;
  if (pendingPresentation(pending) === 'hidden') return removePendingTool(state, toolId);
  if (pendingPresentation(pending) === 'exploration') {
    return materializeSafeClientTool(
      state,
      toolId,
      pending.displayName ?? pending.name,
      pending.args,
      'running',
      summary,
      undefined,
      pending.presentationGroupId,
      pending.modelRequestId,
    );
  }
  let standaloneState = settlePresentationBoundary(removePendingTool(state, toolId));
  if (pending.presentationGroupId !== undefined) {
    const presentationGroupSummaryIds = { ...standaloneState.presentationGroupSummaryIds };
    delete presentationGroupSummaryIds[pending.presentationGroupId];
    standaloneState = { ...standaloneState, presentationGroupSummaryIds };
  }
  return appendSafeTool(
    standaloneState,
    toolId,
    pending.displayName ?? pending.name,
    'running',
    summary,
    pending.args,
  );
}

export function finishSafeClientTool(
  state: TuiState,
  event: Extract<
    RuntimeClientEvent,
    { type: 'tool.finished' | 'tool.failed' | 'tool.rejected' | 'tool.cancelled' }
  >,
  status: Extract<SafeToolStatus, 'done' | 'error' | 'rejected' | 'cancelled' | 'exhausted'>,
): TuiState {
  const toolId = event.toolId;
  const toolName = 'toolName' in event ? event.toolName : undefined;
  const displayName = 'displayLabel' in event ? event.displayLabel : undefined;
  const pending = state.pendingToolCalls[toolId];
  // The queued admission carries the canonical descriptor label. Prefer it
  // over a terminal fallback category so a dynamic MCP tool keeps its exact
  // safe label through `started` and `finished` without re-decoding the
  // hashed model binding name.
  const resolvedDisplayName = pending?.displayName ?? displayName ?? toolName ?? pending?.name;
  const result = event.type === 'tool.finished' ? event.result : undefined;
  const resultName = toolName ?? pending?.name ?? 'other';
  const summary =
    result === undefined
      ? (event.summary ?? (status === 'cancelled' ? 'Cancelled.' : 'Tool execution failed.'))
      : formatToolResultForDisplay(resultName, result.stdout, result.stderr);
  const presentation = terminalToolPresentation(event);
  if (
    pendingPresentation(pending) === 'hidden' ||
    presentation === 'hidden' ||
    presentation === undefined
  ) {
    return removePendingTool(state, toolId);
  }
  const groupId = pending?.presentationGroupId ?? eventPresentationGroupId(event);
  const existing = findSummaryById(
    state,
    groupId === undefined
      ? state.explorationSummaryIds[toolId]
      : state.presentationGroupSummaryIds?.[groupId],
  );
  if (existing)
    return updateSafeSummaryEntry(
      removePendingTool(state, toolId),
      existing,
      toolId,
      status,
      summary,
      result?.totalLines,
      resolvedDisplayName,
      pending?.args,
    );
  if (pending && pendingPresentation(pending) === 'exploration') {
    // An unstarted cancellation is invisible by policy. Other terminal states
    // materialize one neutral diagnostic entry using the pending safe category.
    if (status === 'cancelled') return removePendingTool(state, toolId);
    return materializeSafeClientTool(
      state,
      toolId,
      pending.displayName ?? pending.name,
      pending.args,
      status,
      summary,
      result?.totalLines,
      pending.presentationGroupId,
      pending.modelRequestId,
    );
  }
  if (pending) {
    // Cancellation remains invisible before dispatch. A rejection is retained
    // as a terminal diagnostic because policy rejection may have no separate
    // approval notice and must not disappear from the transcript.
    if (status === 'cancelled') {
      return removePendingTool(state, toolId);
    }
    return updateSafeTool(
      settleCurrentThought(removePendingTool(state, toolId)),
      toolId,
      pending.displayName ?? pending.name,
      status,
      summary,
      pending.args,
    );
  }
  if (toolName !== undefined && presentation === 'exploration' && status !== 'cancelled') {
    return materializeSafeClientTool(
      state,
      toolId,
      displayName ?? toolName,
      {},
      status,
      summary,
      result?.totalLines,
      eventPresentationGroupId(event),
    );
  }
  if (
    event.type === 'tool.rejected' &&
    findBlock(state, (block) => block.kind === 'tool_card' && block.callId === toolId) === undefined
  ) {
    // A gap may omit the queued metadata for a call that never started. The
    // approval/interaction notice is still visible; inventing an anonymous
    // execution card would falsely imply dispatch.
    return state;
  }
  const shouldSettleCurrentThought =
    presentation === 'standalone' && !standaloneStartedBeforeCurrentThought(state, toolId);
  return updateSafeTool(
    shouldSettleCurrentThought ? settleCurrentThought(state) : state,
    toolId,
    displayName ?? toolName,
    status,
    summary,
  );
}

const MAX_SAFE_TOOL_PROGRESS_LINES = 5;

export function updateSafeToolProgress(
  state: TuiState,
  event: Extract<RuntimeClientEvent, { readonly type: 'tool.progress' }>,
): TuiState {
  const groupId = state.pendingToolCalls[event.toolId]?.presentationGroupId;
  const summary = findSummaryById(
    state,
    groupId === undefined
      ? state.explorationSummaryIds[event.toolId]
      : state.presentationGroupSummaryIds?.[groupId],
  );
  if (summary) {
    return updateSafeSummaryEntry(state, summary, event.toolId, 'running', event.summary);
  }
  const existing = findBlock(
    state,
    (block) => block.kind === 'tool_card' && block.callId === event.toolId,
  );
  if (existing?.kind !== 'tool_card') {
    // Progress is an ephemeral supplement, never an admission fact. Without
    // a durable queued/started projection there is no safe tool name,
    // presentation class, or execution state to render. Drop late progress
    // instead of inventing an anonymous card that could imply dispatch.
    return state;
  }
  if (existing.status !== 'running') return state;
  const previous = existing.liveOutput;
  const combined = previous === undefined ? event.summary : `${previous}\n${event.summary}`;
  const lines = combined.split('\n');
  const liveOutput =
    lines.length > MAX_SAFE_TOOL_PROGRESS_LINES
      ? lines.slice(-MAX_SAFE_TOOL_PROGRESS_LINES).join('\n')
      : combined;
  return replaceBlockById(state, existing.id, {
    ...existing,
    summary: event.summary,
    liveOutput,
    liveTotalLines:
      (existing.liveTotalLines ?? 0) + (event.lineCount ?? event.summary.split('\n').length),
  });
}

export function projectInteraction(
  state: TuiState,
  interaction: RuntimeClientInteraction,
): TuiState {
  switch (interaction.kind) {
    case 'approval':
      return projectApproval(state, interaction, state.nextBlockId);
    case 'input': {
      return projectQuestionInteraction(state, interaction, {
        question: interaction.question,
        options: (interaction.options ?? []).map((option) => ({
          id: option.id,
          label: option.label,
          ...(option.description === undefined ? {} : { description: option.description }),
        })),
        allow_free_text: interaction.allowFreeText,
      });
    }
    case 'plan_review': // The closed Runtime interaction intentionally carries only a safe plan
      // title/summary plus durable identity, not the State plan artifact. The
      // Footer needs an AgentPlan-shaped local presentation model, while the
      // visible notice preserves the reviewed title after that Footer closes.
      // Neither object becomes a Runtime settlement authority.
      {
        const plan = {
          name: interaction.title ?? 'Plan review',
          description: interaction.summary ?? '',
          status: 'pending' as const,
          steps: [],
        };
        const next = appendNotice(state, plan.name);
        return {
          ...next,
          interrupt: {
            kind: 'plan_review',
            interactionId: interaction.interactionId,
            projectionIdentity: interactionProjectionIdentity(interaction),
            planId: interaction.plan.planId,
            version: interaction.plan.version,
            structuralDigest: interaction.plan.structuralDigest,
            plan,
          },
        };
      }
    case 'provider_action': {
      const providerId = interaction.provider.providerId;
      const admission = interaction.title === 'Provider admission required';
      return projectQuestionInteraction(
        state,
        interaction,
        admission
          ? {
              question: `Required MCP provider '${providerId}' requires a decision.`,
              options: [
                ...(interaction.action === 'retry'
                  ? [
                      {
                        id: 'retry',
                        label: 'Retry',
                        description: 'Retry the provider connection before starting the model.',
                      },
                    ]
                  : []),
                {
                  id: 'waive',
                  label: 'Session Waive',
                  description: 'Continue this session while provider capabilities remain hidden.',
                },
                {
                  id: 'cancel',
                  label: 'Cancel Run',
                  description: 'Cancel this task without calling the model.',
                },
              ],
              allow_free_text: false,
              recommended: interaction.action === 'retry' ? 'retry' : 'waive',
            }
          : {
              question: `MCP provider '${providerId}' requires ${interaction.action}.`,
              options: [
                {
                  id: 'recover',
                  label: `Run ${interaction.action}`,
                  description: 'Perform provider recovery and continue.',
                },
                {
                  id: 'defer',
                  label: 'Later',
                  description: 'Keep the failed Tool Call terminal without replaying it.',
                },
              ],
              allow_free_text: false,
              recommended: 'recover',
            },
      );
    }
    case 'verification':
      return projectQuestionInteraction(state, interaction, {
        question: interaction.title ?? 'Verification requires attention.',
        options: [
          { id: 'replan', label: 'Replan', description: 'Return to planning.' },
          { id: 'waive', label: 'Waive', description: 'Accept the recorded verification risk.' },
          {
            id: 'compensate',
            label: 'Compensate',
            description: 'Run the authorized compensation path.',
          },
        ],
        allow_free_text: false,
        recommended: 'replan',
      });
  }
}

function projectQuestionInteraction(
  state: TuiState,
  interaction: Exclude<RuntimeClientInteraction, { kind: 'approval' | 'plan_review' }>,
  question: Extract<OutputBlock, { kind: 'question' }>['question'],
): TuiState {
  const projectionIdentity = interactionProjectionIdentity(interaction);
  const existing = findBlock(
    state,
    (block) =>
      block.kind === 'question' &&
      block.interactionId === interaction.interactionId &&
      block.projectionIdentity === projectionIdentity,
  );
  if (existing?.kind === 'question') {
    if (existing.resolved !== undefined) return state;
    return {
      ...state,
      interrupt: {
        kind: 'input',
        blockId: existing.id,
        interactionId: interaction.interactionId,
        projectionIdentity,
      },
    };
  }
  if (
    state.interrupt?.kind === 'input' &&
    state.interrupt.interactionId === interaction.interactionId &&
    state.interrupt.projectionIdentity === projectionIdentity
  ) {
    return state;
  }
  const block: OutputBlock = {
    id: state.nextBlockId,
    kind: 'question',
    question,
    presentationState: 'live',
    interactionId: interaction.interactionId,
    projectionIdentity,
  };
  return {
    ...appendBlock(state, block),
    interrupt: {
      kind: 'input',
      blockId: block.id,
      interactionId: interaction.interactionId,
      projectionIdentity,
    },
  };
}

export function interactionProjectionIdentity(interaction: RuntimeClientInteraction): string {
  const { sessionRevision: _sessionRevision, ...stable } = interaction;
  return JSON.stringify(stable);
}

export function eventOwner(
  value: Extract<RuntimeClientEvent, { type: 'approval.granted' | 'approval.rejected' }>,
): TuiInteractionOwner {
  return value.owner;
}

function sameInteractionOwner(left: TuiInteractionOwner, right: TuiInteractionOwner): boolean {
  if (left.kind !== right.kind || left.toolCallId !== right.toolCallId) return false;
  return left.kind === 'root_tool'
    ? true
    : left.subagentId ===
        (right as Extract<TuiInteractionOwner, { kind: 'subagent_tool' }>).subagentId &&
        left.parentToolCallId ===
          (right as Extract<TuiInteractionOwner, { kind: 'subagent_tool' }>).parentToolCallId;
}

export function projectApproval(
  state: TuiState,
  interaction: Extract<RuntimeClientInteraction, { kind: 'approval' }>,
  sequence: number,
): TuiState {
  const queue = new Map(state.pendingApprovals ?? []);
  const existing = queue.get(interaction.interactionId);
  const owner = interaction.owner;
  const childApprovalState =
    owner.kind === 'subagent_tool'
      ? findBlock(
          state,
          (candidate) => candidate.kind === 'subagent' && candidate.subagentId === owner.subagentId,
        )
      : undefined;
  const childQueueStatus =
    childApprovalState?.kind === 'subagent'
      ? childApprovalState.approvalState === 'queued_auto_review'
        ? ('queued_auto' as const)
        : childApprovalState.approvalState === 'auto_reviewing'
          ? ('auto_reviewing' as const)
          : childApprovalState.approvalState === 'queued_user_approval'
            ? ('queued_user' as const)
            : childApprovalState.approvalState === 'authorized_queued'
              ? ('authorized_queued' as const)
              : undefined
      : undefined;
  const sameIdentity =
    existing !== undefined &&
    existing.generation === interaction.generation &&
    sameInteractionOwner(existing.owner, owner);
  const pending: TuiPendingApproval = {
    interactionId: interaction.interactionId,
    toolCallId: owner.toolCallId,
    owner,
    route: sameIdentity ? (existing?.route ?? 'user') : 'user',
    status: sameIdentity
      ? (existing?.status ?? childQueueStatus ?? 'awaiting_user')
      : (childQueueStatus ?? 'awaiting_user'),
    sequence: sameIdentity ? (existing?.sequence ?? sequence) : sequence,
    generation: interaction.generation,
    clientInteraction: interaction,
    ...(sameIdentity && existing?.result !== undefined ? { result: existing.result } : {}),
  };
  queue.set(interaction.interactionId, pending);
  const focusable = pending.status === 'queued_user' || pending.status === 'awaiting_user';
  const replacingFocusedGeneration =
    !sameIdentity && state.activeApprovalId === interaction.interactionId;
  const next = {
    ...state,
    pendingApprovals: queue,
    ...(replacingFocusedGeneration ? { activeApprovalId: null, interrupt: null } : {}),
    ...(focusable
      ? {
          activeApprovalId: interaction.interactionId,
          interrupt: {
            kind: 'approval' as const,
            interactionId: interaction.interactionId,
            toolCallId: pending.toolCallId,
          },
        }
      : {}),
  };
  return childQueueStatus === 'queued_auto' ||
    childQueueStatus === 'auto_reviewing' ||
    childQueueStatus === 'authorized_queued'
    ? next
    : updateSubagentApproval(next, owner, 'queued');
}

export function settleApproval(
  state: TuiState,
  interactionId: string,
  result: 'authorized' | 'rejected',
  generation: number,
  owner: TuiInteractionOwner,
  summary?: string,
): TuiState {
  const queue = new Map(state.pendingApprovals ?? []);
  const pending = queue.get(interactionId);
  if (!pending) return state;
  if (pending.generation !== generation) return state;
  if (!sameInteractionOwner(pending.owner, owner)) return state;
  if (pending.result !== undefined) {
    // A duplicate terminal is idempotent; a contradictory terminal belongs
    // to another generation/owner and must not change this projection.
    return state;
  }
  queue.set(interactionId, {
    ...pending,
    status: result === 'authorized' ? 'authorized_queued' : 'rejected',
    result,
  });
  const next = {
    ...state,
    pendingApprovals: queue,
    ...(state.activeApprovalId === interactionId
      ? { activeApprovalId: null, interrupt: null }
      : {}),
  };
  const withChild = updateSubagentApproval(next, pending.owner, result, summary);
  return summary ? appendNotice(withChild, summary) : withChild;
}

function updateSubagentApproval(
  state: TuiState,
  owner: TuiInteractionOwner,
  phase: 'queued' | 'authorized' | 'rejected',
  summary?: string,
): TuiState {
  if (owner.kind !== 'subagent_tool') return state;
  const block = findBlock(
    state,
    (candidate) => candidate.kind === 'subagent' && candidate.subagentId === owner.subagentId,
  );
  if (block?.kind !== 'subagent') return state;
  if (
    block.status === 'done' ||
    block.status === 'error' ||
    block.status === 'interrupted' ||
    block.status === 'cancelled'
  ) {
    return state;
  }
  const steps = block.steps.map((step) =>
    step.toolCallId === owner.toolCallId
      ? {
          ...step,
          status:
            phase === 'rejected'
              ? ('rejected' as const)
              : phase === 'authorized'
                ? ('pending' as const)
                : ('awaiting_approval' as const),
          ...(summary === undefined ? {} : { summary }),
          ...(phase === 'rejected' ? { ok: false } : {}),
        }
      : step,
  );
  return replaceBlockById(state, block.id, {
    ...block,
    status: 'suspended',
    parentToolCallId: owner.parentToolCallId,
    approvalState:
      phase === 'queued'
        ? 'awaiting_user'
        : phase === 'authorized'
          ? 'authorized_queued'
          : 'awaiting_user',
    awaitingApproval: true,
    steps,
  });
}

export function settleInteraction(
  state: TuiState,
  interactionId: string,
  outcome: 'completed' | 'rejected' | 'cancelled' | 'expired',
  summary?: string,
): TuiState {
  const active = state.interrupt;
  let cleared = state;
  if (active?.interactionId === interactionId) {
    cleared = { ...state, interrupt: null };
  }
  const question = findBlock(
    cleared,
    (block) => block.kind === 'question' && block.interactionId === interactionId,
  );
  if (question?.kind === 'question' && question.resolved !== undefined) {
    // A durable interaction is a one-way presentation settlement. A replayed
    // or late answer/cancel packet must not append a second local notice or
    // reopen the Footer after the question item was sealed.
    return state;
  }
  if (question?.kind === 'question' && question.resolved === undefined) {
    const resolved = summary ?? (outcome === 'completed' ? '' : outcome);
    cleared = replaceBlockById(cleared, question.id, {
      ...question,
      resolved,
      presentationState: 'sealed',
    });
  }
  return summary
    ? appendNotice(cleared, summary)
    : outcome === 'rejected'
      ? appendNotice(cleared, 'Interaction rejected.')
      : cleared;
}

export function projectSubagentStep(
  state: TuiState,
  event: Extract<RuntimeClientEvent, { type: 'subagent.step' }>,
): TuiState {
  const block = findBlock(
    state,
    (candidate) => candidate.kind === 'subagent' && candidate.subagentId === event.subagentId,
  );
  if (block?.kind !== 'subagent') return state;
  if (
    block.status === 'done' ||
    block.status === 'error' ||
    block.status === 'interrupted' ||
    block.status === 'cancelled'
  ) {
    // A child terminal is a one-way fence.  Replayed/late child tool facts
    // remain diagnostic-only and can never reopen the sealed card.
    return state;
  }
  // Contract validation guarantees both stable identities. Keep a defensive
  // guard here so a malformed in-process value cannot create an unaddressable
  // step even if it bypasses the envelope validator.
  if (
    typeof event.stepId !== 'string' ||
    typeof event.toolCallId !== 'string' ||
    event.stepId.length === 0 ||
    event.toolCallId.length === 0
  ) {
    return state;
  }
  const { stepId, toolCallId } = event;
  const eventStatus = event.status;
  const stepStatus =
    eventStatus === 'started'
      ? ('pending' as const)
      : eventStatus === 'completed'
        ? ('success' as const)
        : eventStatus === 'cancelled'
          ? ('cancelled' as const)
          : ('error' as const);
  const visibleToolName = event.displayLabel ?? event.toolName;
  const stepIdentityIndex = block.steps.findIndex((step) => step.stepId === stepId);
  const toolIdentityIndex = block.steps.findIndex((step) => step.toolCallId === toolCallId);
  // Existing steps are addressed by the pair, never by either half. A packet
  // that matches only stepId or only toolCallId is ambiguous and must not
  // mutate the card.
  if (
    (stepIdentityIndex >= 0 || toolIdentityIndex >= 0) &&
    (stepIdentityIndex < 0 || toolIdentityIndex < 0 || stepIdentityIndex !== toolIdentityIndex)
  ) {
    return state;
  }
  const identityIndex = stepIdentityIndex >= 0 ? stepIdentityIndex : undefined;
  const pendingIndex = identityIndex;
  const existingAtIdentity = identityIndex === undefined ? undefined : block.steps[identityIndex];
  if (
    existingAtIdentity &&
    existingAtIdentity.status !== 'pending' &&
    existingAtIdentity.status !== 'awaiting_approval'
  ) {
    return state;
  }
  const steps =
    pendingIndex === undefined
      ? [
          ...block.steps,
          {
            stepId,
            toolCallId,
            toolName: visibleToolName,
            toolArgs: { ...(event.arguments ?? {}) },
            status: stepStatus,
            ...(eventStatus === 'completed'
              ? { ok: true }
              : eventStatus === 'failed'
                ? { ok: false }
                : eventStatus === 'cancelled'
                  ? { ok: false }
                  : {}),
            ...(event.totalLines === undefined ? {} : { totalLines: event.totalLines }),
            ...(event.durationMs === undefined ? {} : { durationMs: event.durationMs }),
            ...(event.summary === undefined ? {} : { summary: event.summary }),
          },
        ]
      : block.steps.map((step, index) =>
          index === pendingIndex
            ? {
                ...step,
                status: stepStatus,
                ...(event.arguments === undefined ? {} : { toolArgs: { ...event.arguments } }),
                ...(eventStatus === 'completed'
                  ? { ok: true }
                  : eventStatus === 'failed'
                    ? { ok: false }
                    : eventStatus === 'cancelled'
                      ? { ok: false }
                      : {}),
                ...(event.totalLines === undefined ? {} : { totalLines: event.totalLines }),
                ...(event.durationMs === undefined ? {} : { durationMs: event.durationMs }),
                ...(event.summary === undefined ? {} : { summary: event.summary }),
              }
            : step,
        );
  return replaceBlockById(state, block.id, {
    ...block,
    steps,
    toolCallCount: steps.length,
    ...(event.status === 'started'
      ? {
          status: 'running' as const,
          presentationState: 'live' as const,
          approvalState: undefined,
          awaitingApproval: false,
        }
      : {}),
  });
}

export function projectSubagentPhase(state: TuiState, event: SubagentPhaseEvent): TuiState {
  const block = findBlock(
    state,
    (candidate) => candidate.kind === 'subagent' && candidate.subagentId === event.subagentId,
  );
  if (block?.kind !== 'subagent') return state;
  if (
    block.status === 'done' ||
    block.status === 'error' ||
    block.status === 'interrupted' ||
    block.status === 'cancelled'
  ) {
    return state;
  }
  const waiting =
    event.status === 'suspended' ||
    event.approvalState === 'queued_auto_review' ||
    event.approvalState === 'auto_reviewing' ||
    event.approvalState === 'queued_user_approval' ||
    event.approvalState === 'awaiting_user' ||
    event.approvalState === 'authorized_queued';
  const clearApprovalState = event.status === 'running' && event.approvalState === undefined;
  let next = replaceBlockById(state, block.id, {
    ...block,
    status: event.status,
    presentationState: 'live',
    parentToolCallId: event.parentToolCallId,
    ...(clearApprovalState
      ? { approvalState: undefined }
      : event.approvalState === undefined
        ? {}
        : { approvalState: event.approvalState }),
    awaitingApproval: waiting,
  });
  if (event.interactionId !== undefined && event.approvalState !== undefined) {
    const approval = next.pendingApprovals?.get(event.interactionId);
    if (approval) {
      const queue = new Map(next.pendingApprovals);
      const status =
        event.approvalState === 'queued_auto_review'
          ? ('queued_auto' as const)
          : event.approvalState === 'auto_reviewing'
            ? ('auto_reviewing' as const)
            : event.approvalState === 'queued_user_approval'
              ? ('queued_user' as const)
              : event.approvalState === 'authorized_queued'
                ? ('authorized_queued' as const)
                : ('awaiting_user' as const);
      queue.set(event.interactionId, { ...approval, status });
      next = {
        ...next,
        pendingApprovals: queue,
        ...(status === 'queued_auto' ||
        status === 'auto_reviewing' ||
        status === 'authorized_queued'
          ? next.activeApprovalId === event.interactionId
            ? { activeApprovalId: null, interrupt: null }
            : {}
          : {}),
      };
    }
  }
  return next;
}

export function projectSubagentReview(state: TuiState, event: SubagentReviewEvent): TuiState {
  const block = findBlock(
    state,
    (candidate) => candidate.kind === 'subagent' && candidate.subagentId === event.subagentId,
  );
  if (block?.kind !== 'subagent') return state;
  if (
    block.status === 'done' ||
    block.status === 'error' ||
    block.status === 'interrupted' ||
    block.status === 'cancelled'
  ) {
    return state;
  }
  const stepIndex = [...block.steps]
    .map((step, index) => ({ step, index }))
    .reverse()
    .find(({ step }) => step.toolCallId === event.toolCallId)?.index;
  const nextStepStatus =
    event.status === 'rejected'
      ? ('rejected' as const)
      : event.status === 'failed'
        ? ('error' as const)
        : ('awaiting_approval' as const);
  const steps =
    stepIndex === undefined
      ? block.steps
      : block.steps.map((step, index) =>
          index === stepIndex
            ? {
                ...step,
                status: event.status === 'approved' ? ('pending' as const) : nextStepStatus,
                ...(event.summary === undefined ? {} : { summary: event.summary }),
                ...(event.status === 'rejected' || event.status === 'failed' ? { ok: false } : {}),
              }
            : step,
        );
  const approvalState =
    event.status === 'queued'
      ? ('queued_auto_review' as const)
      : event.status === 'reviewing'
        ? ('auto_reviewing' as const)
        : event.status === 'approved'
          ? ('authorized_queued' as const)
          : ('awaiting_user' as const);
  return replaceBlockById(state, block.id, {
    ...block,
    status: 'suspended',
    presentationState: 'live',
    parentToolCallId: event.parentToolCallId,
    approvalState,
    awaitingApproval: true,
    steps,
    ...(event.summary === undefined ? {} : { summary: event.summary }),
  });
}

export function settleSubagent(
  state: TuiState,
  subagentId: string,
  status: 'done' | 'error' | 'interrupted' | 'cancelled',
  event: Extract<RuntimeClientEvent, { type: 'subagent.completed' | 'subagent.failed' }>,
  envelope: AcceptedPresentationEnvelope,
): TuiState {
  const block = findBlock(
    state,
    (candidate) => candidate.kind === 'subagent' && candidate.subagentId === subagentId,
  );
  if (block?.kind === 'subagent') {
    // Child terminality is monotonic.  A reconnect/replay duplicate and a
    // contradictory late terminal must not rewrite a sealed child card.
    if (
      block.status === 'done' ||
      block.status === 'error' ||
      block.status === 'interrupted' ||
      block.status === 'cancelled'
    ) {
      return state;
    }
    return replaceBlockById(state, block.id, {
      ...block,
      status,
      presentationState: 'sealed',
      summary: event.summary,
      ...(event.toolCallCount === undefined ? {} : { toolCallCount: event.toolCallCount }),
      ...(event.durationMs === undefined ? {} : { durationMs: event.durationMs }),
      ...(status !== 'done' ? { error: event.summary } : {}),
      ...(event.type === 'subagent.failed' && event.diagnostic !== undefined
        ? { failureDiagnostic: event.diagnostic }
        : {}),
    });
  }

  // A terminal can win delivery order over subagent.started after a receipt
  // join.  Keep a bounded identity-keyed pending terminal instead of emitting
  // an anonymous notice; started will consume it and create exactly one card.
  const pendingSubagentTerminals = new Map(state.pendingSubagentTerminals ?? []);
  if (pendingSubagentTerminals.has(subagentId)) return state;
  pendingSubagentTerminals.set(subagentId, {
    status,
    summary: event.summary,
    ...(envelope.durability === 'durable' && envelope.revision !== undefined
      ? { revision: envelope.revision }
      : {}),
    ...(event.toolCallCount === undefined ? {} : { toolCallCount: event.toolCallCount }),
    ...(event.durationMs === undefined ? {} : { durationMs: event.durationMs }),
    ...(event.type === 'subagent.failed' && event.diagnostic !== undefined
      ? { diagnostic: event.diagnostic }
      : {}),
  });
  while (pendingSubagentTerminals.size > 64) {
    const first = pendingSubagentTerminals.keys().next().value;
    if (first === undefined) break;
    pendingSubagentTerminals.delete(first);
    // A terminal that cannot be joined to a started child is still a
    // Runtime fact. Once the bounded join window is full, preserve an
    // explicit, sealed diagnostic rather than silently losing the outcome or
    // inventing an anonymous child card.
    const withDiagnostic = appendNotice(
      state,
      'Runtime update unavailable: a subagent result arrived before its start and exceeded the recovery window.',
    );
    state = withDiagnostic;
  }
  return { ...state, pendingSubagentTerminals };
}

export function appendNotice(state: TuiState, text: string): TuiState {
  return appendBlock(state, {
    id: state.nextBlockId,
    kind: 'text',
    content: text,
    streaming: false,
    presentationState: 'sealed',
  });
}

export function projectAgentMailStatus(
  state: TuiState,
  event: Extract<RuntimeClientEvent, { type: 'agent.mail_status' }>,
): TuiState {
  const entries =
    event.status === 'result_settled'
      ? [{ identity: `followup:${event.submissionId}`, label: 'Agent 续轮' }]
      : (event.messageIds ?? []).map((messageId) => ({
          identity: `mail:${messageId}`,
          label: 'Agent 消息',
        }));
  let next = state;
  for (const entry of entries) {
    const existing = findBlock(
      next,
      (block) => block.kind === 'text' && block.agentMailStatus?.identity === entry.identity,
    );
    if (
      existing?.kind === 'text' &&
      existing.agentMailStatus?.stage === 'input_prepared' &&
      event.status === 'accepted'
    )
      continue;
    const phase =
      event.status === 'accepted'
        ? '已受理，等待目标读取'
        : event.status === 'input_prepared'
          ? '已准备进入目标模型输入'
          : `结果已结算（${event.resultStatus}）`;
    const block = {
      id: existing?.id ?? next.nextBlockId,
      kind: 'text' as const,
      content: `${entry.label}：${phase}`,
      streaming: false,
      presentationState: 'sealed' as const,
      agentMailStatus: { identity: entry.identity, stage: event.status },
    };
    next = existing ? replaceBlockById(next, existing.id, block) : appendBlock(next, block);
  }
  return next;
}
