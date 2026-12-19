import type {
  RuntimeClientEvent,
  RuntimeInteractionQueueProjection,
} from '@kite-ai/runtime-contract';
import { isAcceptedPresentationEnvelope } from '@kite-ai/runtime-contract';
import type {
  AcceptedPresentationEnvelope,
  OutputBlock,
  TuiPendingApproval,
  TuiState,
} from '../types';
import { projectToolCancelled } from './cancellation-projection';
import { appendBlock, appendUserMessage, findBlock, replaceBlockById } from './helpers';
import {
  mergeCumulativeText,
  projectModelResponded,
  projectModelTextDelta,
  projectReasoningActivity,
  removeBlockById,
  settlePresentationBoundary,
  settleTerminal,
  settleUserCancelledTerminal,
  terminalOutcome,
} from './project-client-model';
import {
  appendNotice,
  eventOwner,
  findSummaryById,
  finishSafeClientTool,
  interactionProjectionIdentity,
  projectAgentMailStatus,
  projectApproval,
  projectInteraction,
  projectSubagentPhase,
  projectSubagentReview,
  projectSubagentStep,
  queueSafeClientTool,
  settleApproval,
  settleInteraction,
  settleSubagent,
  startSafeClientTool,
  terminalToolStatus,
  updateSafeToolProgress,
} from './project-client-tools';

type AcceptedEventInput = AcceptedPresentationEnvelope;
export type SubagentPhaseEvent = Extract<RuntimeClientEvent, { type: 'subagent.phase' }>;
export type SubagentReviewEvent = Extract<RuntimeClientEvent, { type: 'subagent.review' }>;
type CoreRuntimeClientEvent = Exclude<
  RuntimeClientEvent,
  { type: 'subagent.phase' | 'subagent.review' }
>;

/**
 * Client-safe presentation reducer. Every Runtime lifecycle event arrives as
 * an AcceptedPresentationEnvelope so Session/generation/revision fencing is
 * retained all the way to the projector. Presentation-only local actions stay
 * on the separate reducer helper path.
 */
export function handleClientEventAction(state: TuiState, input: AcceptedEventInput): TuiState {
  const accepted = acceptPresentationInput(state, input);
  if (!accepted) return state;
  const nextState = expirePendingSubagentTerminals(accepted.state, accepted.envelope);
  const event = accepted.event;

  // Supplemental child lifecycle events are handled before the core switch;
  // they are ordinary contract events and carry the same envelope fences.
  if (event.type === 'subagent.phase') return projectSubagentPhase(nextState, event);
  if (event.type === 'subagent.review') return projectSubagentReview(nextState, event);
  if (
    (event.type === 'model.requested' || event.type === 'model.responded') &&
    nextState.settledModelRequestIds?.has(event.requestId)
  ) {
    return nextState;
  }

  if (
    (event.type === 'task.terminal' ||
      event.type === 'turn.terminal' ||
      event.type === 'run.terminal') &&
    !terminalMatchesCurrentAuthority(nextState, event, accepted.envelope)
  ) {
    // A predecessor or authority-less terminal is rejected before any
    // envelope fence metadata is committed. Otherwise a stale high revision
    // could poison the successor's durable stream even though its lifecycle
    // fact was never accepted.
    return state;
  }

  if (
    event.type === 'model.responded' &&
    requestPresentationIncomplete(nextState, event.requestId)
  ) {
    // Keep the exact state object for a blocked terminal.  Apart from making
    // the no-op explicit, this prevents an incomplete request from producing
    // a render epoch when its recovery path has not run yet.
    return nextState;
  }
  const coreEvent = event as CoreRuntimeClientEvent;
  const reduced = reducePresentationBlocks(nextState, coreEvent, accepted.envelope);
  // Only close an ephemeral stream after the lifecycle identity fence has
  // accepted and reduced this terminal. A predecessor terminal rejected above
  // must not poison the same run before its receipt-join establishes the
  // successor.
  return projectRequestAssemblies(
    markAcceptedRunTerminal(reduced, event, accepted.envelope),
    coreEvent,
  );
}

const MAX_PENDING_SUBAGENT_REVISION_GAP = 64;

function expirePendingSubagentTerminals(
  state: TuiState,
  envelope: AcceptedPresentationEnvelope,
): TuiState {
  if (
    envelope.durability !== 'durable' ||
    envelope.revision === undefined ||
    state.pendingSubagentTerminals === undefined ||
    state.pendingSubagentTerminals.size === 0
  ) {
    return state;
  }

  let next = state;
  const pending = new Map(state.pendingSubagentTerminals);
  let changed = false;
  for (const [subagentId, terminal] of pending) {
    if (
      terminal.revision === undefined ||
      envelope.revision <= terminal.revision + MAX_PENDING_SUBAGENT_REVISION_GAP
    ) {
      continue;
    }
    pending.delete(subagentId);
    next = appendNotice(
      next,
      'Runtime update unavailable: a subagent result exceeded the terminal recovery window before its start arrived.',
    );
    changed = true;
  }
  return changed ? { ...next, pendingSubagentTerminals: pending } : state;
}

function acceptPresentationInput(
  state: TuiState,
  input: AcceptedEventInput,
): {
  state: TuiState;
  event: RuntimeClientEvent;
  envelope: AcceptedPresentationEnvelope;
} | null {
  if (!isAcceptedPresentationEnvelope(input)) return null;

  // A Session switch must establish a new reducer state before events for the
  // target Session are accepted.  Silently dropping a foreign Session event is
  // safer than attaching its answer/tool progress to the visible transcript.
  const expectedSessionId = state.activeSessionId ?? state.acceptedSessionId;
  if (expectedSessionId !== undefined && expectedSessionId !== input.sessionId) {
    return null;
  }
  const authorityRun = state.runtimeAuthority?.currentRun;
  const authorityTask = state.runtimeAuthority?.activeTask?.taskId ?? authorityRun?.taskId;
  const authorityTurn = authorityRun?.activeTurnId ?? authorityRun?.initialTurnId;
  if (
    authorityRun?.runId !== undefined &&
    input.runId !== undefined &&
    input.runId !== authorityRun.runId
  ) {
    return null;
  }
  if (authorityTask !== undefined && input.taskId !== undefined && input.taskId !== authorityTask) {
    return null;
  }
  if (authorityTurn !== undefined && input.turnId !== undefined && input.turnId !== authorityTurn) {
    return null;
  }
  if (
    state.acceptedConnectionGeneration !== undefined &&
    input.connectionGeneration < state.acceptedConnectionGeneration
  ) {
    return null;
  }
  if (
    input.durability === 'durable' &&
    input.revision !== undefined &&
    state.acceptedDurableRevision !== undefined &&
    input.revision < state.acceptedDurableRevision
  ) {
    return null;
  }

  const runId =
    input.runId ?? (input.event.type === 'run.terminal' ? input.event.runId : undefined);
  const closedRunIds = new Set(state.closedRunIds ?? []);
  if (
    runId !== undefined &&
    closedRunIds.has(runId) &&
    (input.event.type === 'run.terminal' ||
      input.durability === 'ephemeral' ||
      state.presentationMode !== 'history')
  ) {
    // Once a live Run is durably closed, no later packet for that Run may
    // append to or reopen its presentation. History replay retains its own
    // persisted ordering so hydration can reconstruct older transcripts.
    return null;
  }
  const ephemeralSequences = new Map(state.acceptedEphemeralSequences ?? []);
  let ephemeralSequenceChanged = false;
  if (input.durability === 'ephemeral' && input.stream !== undefined) {
    const stream = input.stream;
    const streamKey = [
      input.connectionGeneration,
      stream.actorId,
      stream.attemptId,
      stream.compositionRevision,
      stream.streamId,
    ].join('\u0000');
    const previous = ephemeralSequences.get(streamKey);
    if (previous !== undefined && stream.sequence <= previous) return null;
    ephemeralSequences.set(streamKey, stream.sequence);
    ephemeralSequenceChanged = true;
    // Stream ids are untrusted external input; cap this reducer-side cache.
    while (ephemeralSequences.size > 256) {
      const first = ephemeralSequences.keys().next().value;
      if (first === undefined) break;
      ephemeralSequences.delete(first);
    }
  }
  const acceptedConnectionGeneration = Math.max(
    state.acceptedConnectionGeneration ?? input.connectionGeneration,
    input.connectionGeneration,
  );
  const acceptedDurableRevision =
    input.durability === 'durable' && input.revision !== undefined
      ? Math.max(state.acceptedDurableRevision ?? input.revision, input.revision)
      : state.acceptedDurableRevision;
  const metadataChanged =
    state.acceptedSessionId !== input.sessionId ||
    state.acceptedConnectionGeneration !== acceptedConnectionGeneration ||
    state.acceptedDurableRevision !== acceptedDurableRevision ||
    ephemeralSequenceChanged;
  return {
    state: metadataChanged
      ? {
          ...state,
          acceptedSessionId: input.sessionId,
          acceptedConnectionGeneration,
          acceptedEphemeralSequences: ephemeralSequences,
          closedRunIds,
          ...(acceptedDurableRevision === undefined ? {} : { acceptedDurableRevision }),
        }
      : state,
    event: input.event,
    envelope: input,
  };
}

export function requestPresentationIncomplete(state: TuiState, requestId: string): boolean {
  return (
    state.requestAssemblyIncomplete?.has(requestId) === true ||
    state.requestAssemblies?.get(requestId)?.state === 'presentation_incomplete'
  );
}

/**
 * Lifecycle terminal events are allowed to settle only their current
 * authority and their matching envelope identity. A terminal without the
 * relevant envelope identity is not safe to project.
 */
function terminalMatchesCurrentAuthority(
  state: TuiState,
  event:
    | Extract<RuntimeClientEvent, { type: 'task.terminal' }>
    | Extract<RuntimeClientEvent, { type: 'turn.terminal' }>
    | Extract<RuntimeClientEvent, { type: 'run.terminal' }>,
  envelope: AcceptedPresentationEnvelope,
): boolean {
  const currentRun = state.runtimeAuthority?.currentRun;
  const currentTaskId = state.runtimeAuthority?.activeTask?.taskId ?? currentRun?.taskId;

  if (event.type === 'run.terminal') {
    if (envelope.runId !== event.runId) return false;
    if (currentRun?.runId !== undefined && currentRun.runId !== event.runId) return false;
    return (
      currentRun !== undefined ||
      (state.presentationMode === 'history' && envelope.durability === 'durable')
    );
  }
  if (event.type === 'task.terminal') {
    if (envelope.taskId !== event.taskId) return false;
    if (currentTaskId !== undefined && currentTaskId !== event.taskId) return false;
    return (
      currentTaskId !== undefined ||
      (state.presentationMode === 'history' && envelope.durability === 'durable')
    );
  }

  const currentTurnId = currentRun?.activeTurnId ?? currentRun?.initialTurnId;
  if (envelope.turnId !== event.turnId) return false;
  if (currentTurnId !== undefined && currentTurnId !== event.turnId) return false;
  return (
    currentTurnId !== undefined ||
    (state.presentationMode === 'history' && envelope.durability === 'durable')
  );
}

function markAcceptedRunTerminal(
  state: TuiState,
  event: RuntimeClientEvent,
  envelope: AcceptedPresentationEnvelope,
): TuiState {
  if (event.type !== 'run.terminal' || envelope.durability !== 'durable') return state;
  const closedRunIds = new Set(state.closedRunIds ?? []);
  if (closedRunIds.has(event.runId)) return state;
  closedRunIds.add(event.runId);
  while (closedRunIds.size > 256) {
    const first = closedRunIds.values().next().value;
    if (first === undefined) break;
    closedRunIds.delete(first);
  }
  return { ...state, closedRunIds };
}

function reducePresentationBlocks(
  state: TuiState,
  event: CoreRuntimeClientEvent,
  envelope: AcceptedPresentationEnvelope,
): TuiState {
  switch (event.type) {
    case 'agent.mail_status':
      return projectAgentMailStatus(state, event);
    case 'user.message': {
      // Runtime message identity, rather than text, is the display authority.
      // A subscription may replay the durable notification after reconnect;
      // retaining the first projection keeps live and replay rendering
      // idempotent without collapsing distinct prompts with equal text.
      const pendingEcho = findBlock(
        state,
        (block) =>
          block.kind === 'user' &&
          block.pendingEcho === true &&
          (block.messageId === event.messageId || block.messageId === undefined),
      );
      if (pendingEcho?.kind === 'user') {
        return {
          ...replaceBlockById(state, pendingEcho.id, {
            ...pendingEcho,
            messageId: event.messageId,
            pendingEcho: undefined,
          }),
          runPromptPresented: true,
        };
      }
      const queuedPromptIndex = (state.queuedPrompts ?? []).findIndex(
        (prompt) => prompt.sessionId === state.activeSessionId,
      );
      const withQueuedPromptConsumed =
        queuedPromptIndex < 0
          ? state
          : {
              ...state,
              queuedPrompts: (state.queuedPrompts ?? []).filter(
                (_prompt, index) => index !== queuedPromptIndex,
              ),
            };
      if (
        findBlock(
          withQueuedPromptConsumed,
          (block) => block.kind === 'user' && block.messageId === event.messageId,
        )
      ) {
        return { ...withQueuedPromptConsumed, runPromptPresented: true };
      }
      return {
        ...appendUserMessage(withQueuedPromptConsumed, {
          id: withQueuedPromptConsumed.nextBlockId,
          kind: 'user',
          content: event.text,
          messageId: event.messageId,
          presentationState: 'live',
        }),
        runPromptPresented: true,
      };
    }
    case 'model.requested': {
      // A provider invocation is not itself a visible presentation boundary.
      // After an exploration-only tool response, the next invocation normally
      // reasons over those results and still belongs to the same Thought. Keep
      // that adjacent phase open; visible text, a standalone tool, an
      // interaction, or a terminal event remains responsible for settling it.
      const next = continueActiveThought(state, event.requestId);
      const carriesHiddenReasoning =
        next.currentThoughtSummaryId === undefined && next.currentModelReasoningText !== undefined;
      return {
        ...next,
        currentModelRequestId: event.requestId,
        currentModelTextStreamed: undefined,
        currentModelTextSource: undefined,
        toolBearingModelRequestId: undefined,
        toolBearingPresentationGroupId: undefined,
        currentModelReasoningSegmentId: undefined,
        currentModelReasoningStreamed: false,
        currentModelReasoningText: carriesHiddenReasoning
          ? next.currentModelReasoningText
          : undefined,
        currentModelReasoningRequestId: carriesHiddenReasoning ? event.requestId : undefined,
      };
    }
    case 'reasoning.activity':
      return projectReasoningActivity(state, event);
    case 'model.text_delta':
      return projectModelTextDelta(state, event);
    case 'model.responded':
      return projectModelResponded(state, event);
    case 'model.response_superseded': {
      const answer = findBlock(
        state,
        (block) => block.kind === 'text' && block.modelRequestId === event.requestId,
      );
      return answer ? removeBlockById(state, answer.id) : state;
    }
    case 'model.retry':
      return {
        ...settlePresentationBoundary(state),
        status: {
          ...state.status,
          retryState: {
            attempt: event.attempt,
            maxAttempts: event.attempt,
            error: 'Model retry requested.',
            delayMs: event.delayMs ?? 0,
          },
        },
      };
    case 'model.cache':
      return {
        ...state,
        status: {
          ...state.status,
          cacheHitTokens: event.cacheHitTokens,
          cacheMissTokens: event.cacheMissTokens,
          totalTokens: event.inputTokens + (event.outputTokens ?? 0),
          cacheHitRate: event.inputTokens === 0 ? 0 : event.cacheHitTokens / event.inputTokens,
        },
      };
    case 'tool.queued':
      return queueSafeClientTool(state, event);
    case 'tool.started':
      return startSafeClientTool(state, event.toolId, event.summary ?? 'Running tool.');
    case 'tool.progress':
      return updateSafeToolProgress(state, event);
    case 'tool.finished':
      return finishSafeClientTool(state, event, terminalToolStatus(event));
    case 'tool.failed':
      return finishSafeClientTool(state, event, 'error');
    case 'tool.rejected':
      return finishSafeClientTool(state, event, 'rejected');
    case 'tool.cancelled':
      return projectToolCancelled(state, event.toolId);
    case 'tool.file_changed':
      return appendNotice(
        settlePresentationBoundary(state),
        event.summary ?? `Tool ${event.toolId} ${event.change} a file.`,
      );
    case 'interaction.available':
      return projectInteraction(settlePresentationBoundary(state), event.interaction);
    case 'interaction.settled':
      return settleInteraction(state, event.interactionId, event.outcome);
    case 'approval.queued':
      return projectApproval(
        settlePresentationBoundary(state),
        event.interaction,
        event.queueSequence,
      );
    case 'approval.granted':
      return settleApproval(
        state,
        event.interactionId,
        'authorized',
        event.generation,
        eventOwner(event),
        undefined,
      );
    case 'approval.rejected':
      return settleApproval(
        state,
        event.interactionId,
        'rejected',
        event.generation,
        eventOwner(event),
        event.summary,
      );
    case 'input.requested':
      return projectInteraction(settlePresentationBoundary(state), event.interaction);
    case 'input.answered':
      return settleInteraction(state, event.interactionId, 'completed', event.summary);
    case 'input.cancelled':
      return settleInteraction(state, event.interactionId, 'cancelled');
    case 'plan.review_requested':
      return projectInteraction(settlePresentationBoundary(state), event.interaction);
    case 'plan.progress':
      return appendNotice(
        settlePresentationBoundary(state),
        event.summary ?? `Plan ${event.planId} is ${event.status}.`,
      );
    case 'plan.completed':
      return appendNotice(
        settlePresentationBoundary(state),
        event.summary ?? `Plan ${event.planId} completed.`,
      );
    case 'plan.approved': {
      const settled = settleInteraction(state, event.interactionId, 'completed');
      return {
        ...settled,
        interactionMode: event.mode,
        status: { ...settled.status, phase: 'building' },
      };
    }
    case 'planning.entered':
      return { ...state, status: { ...state.status, phase: 'planning' } };
    case 'planning.exited':
      return { ...state, status: { ...state.status, phase: 'building' } };
    case 'interaction_mode.changed':
      return { ...state, interactionMode: event.mode };
    case 'provider.action':
      return event.status === 'required'
        ? projectInteraction(settlePresentationBoundary(state), event.interaction)
        : appendNotice(
            settlePresentationBoundary(state),
            event.summary ?? `Provider action is ${event.status}.`,
          );
    case 'verification.status':
      return event.status === 'pending' || event.status === 'failed'
        ? projectInteraction(settlePresentationBoundary(state), event.interaction)
        : appendNotice(
            settlePresentationBoundary(state),
            event.summary ?? `Verification is ${event.status}.`,
          );
    case 'subagent.started':
      {
        const existing = findBlock(
          state,
          (block) => block.kind === 'subagent' && block.subagentId === event.subagentId,
        );
        if (existing?.kind === 'subagent') {
          if (
            existing.status === 'done' ||
            existing.status === 'error' ||
            existing.status === 'interrupted' ||
            existing.status === 'cancelled' ||
            event.status === 'creating'
          )
            return state;
          return replaceBlockById(state, existing.id, {
            ...existing,
            status: 'running',
            presentationState: 'live',
            approvalState: undefined,
            awaitingApproval: false,
            ...(event.parentToolCallId ? { parentToolCallId: event.parentToolCallId } : {}),
            ...(event.concurrencyGroupId === undefined
              ? {}
              : { concurrencyGroupId: event.concurrencyGroupId }),
          });
        }
      }
      {
        const prepared = settlePresentationBoundary(state);
        const pendingTerminal = prepared.pendingSubagentTerminals?.get(event.subagentId);
        const block = {
          id: prepared.nextBlockId,
          kind: 'subagent',
          subagentId: event.subagentId,
          role: event.role,
          task: event.name,
          status: pendingTerminal?.status ?? event.status ?? ('running' as const),
          presentationState: pendingTerminal ? 'sealed' : 'live',
          summary: pendingTerminal?.summary ?? '',
          toolCallCount: pendingTerminal?.toolCallCount ?? 0,
          durationMs: pendingTerminal?.durationMs ?? 0,
          startedAt: Date.now(),
          steps: [],
          ...(pendingTerminal?.diagnostic === undefined
            ? {}
            : { failureDiagnostic: pendingTerminal.diagnostic }),
          ...(pendingTerminal?.status === 'error' || pendingTerminal?.status === 'interrupted'
            ? { error: pendingTerminal.summary }
            : pendingTerminal?.status === 'cancelled'
              ? { error: 'Cancelled' }
              : {}),
          ...(event.concurrencyGroupId === undefined
            ? {}
            : { concurrencyGroupId: event.concurrencyGroupId }),
        } satisfies Extract<OutputBlock, { kind: 'subagent' }>;
        const next = appendBlock(prepared, block);
        if (!pendingTerminal) return next;
        const pendingSubagentTerminals = new Map(prepared.pendingSubagentTerminals ?? []);
        pendingSubagentTerminals.delete(event.subagentId);
        return { ...next, pendingSubagentTerminals };
      }
    case 'subagent.step':
      return projectSubagentStep(state, event);
    case 'subagent.completed':
      return settleSubagent(state, event.subagentId, 'done', event, envelope);
    case 'subagent.failed':
      return settleSubagent(
        state,
        event.subagentId,
        event.status === 'interrupted'
          ? 'interrupted'
          : event.status === 'cancelled'
            ? 'cancelled'
            : 'error',
        event,
        envelope,
      );
    case 'tool.review':
      // Graphical clients display this metadata; TUI keeps its existing approval projection.
      return state;
    case 'context.compaction':
      return appendNotice(
        settlePresentationBoundary(state),
        event.summary ?? `Context compaction ${event.status}.`,
      );
    case 'task.terminal':
      if (!terminalMatchesCurrentAuthority(state, event, envelope)) return state;
      return settleTerminal(state, event.summary, false, terminalOutcome(event.status));
    case 'turn.started':
      // The TUI opens presentation from the user message and subsequent output.
      return state;
    case 'turn.terminal':
      if (!terminalMatchesCurrentAuthority(state, event, envelope)) return state;
      return event.status === 'cancelled' && event.cause === 'user'
        ? settleUserCancelledTerminal(state)
        : {
            ...settleTerminal(state, event.summary, false, terminalOutcome(event.status)),
            cancelRequestedRunId: undefined,
          };
    case 'run.terminal': {
      if (!terminalMatchesCurrentAuthority(state, event, envelope)) return state;
      const currentRun = state.runtimeAuthority?.currentRun;
      const authoritative =
        currentRun?.runId === event.runId
          ? {
              ...state,
              runtimeAuthority: {
                ...state.runtimeAuthority!,
                currentRun: {
                  ...currentRun,
                  status: event.status,
                  ...(event.outcome === undefined ? {} : { outcome: event.outcome }),
                },
              },
            }
          : state;
      const settled = settleTerminal(
        authoritative,
        event.summary,
        true,
        terminalOutcome(event.status),
      );
      if (event.status !== 'failed' || !event.outcome) return settled;
      return appendNotice(
        settled,
        event.outcome.safeRetry
          ? `MODEL_ATTEMPT_RETRYABLE_FAILURE:${event.outcome.reasonCode}`
          : `RUN_FAILURE:${event.outcome.reasonCode}`,
      );
    }
    case 'rewind.terminal':
      return event.status === 'failed'
        ? appendNotice(
            settlePresentationBoundary(state),
            `Rewind failed: ${event.failureCode ?? 'execution_failed'}.`,
          )
        : state;
    case 'session.notice':
      return appendNotice(settlePresentationBoundary(state), event.message ?? event.code);
    case 'unavailable':
      return appendNotice(
        settlePresentationBoundary(state),
        `Runtime update unavailable: ${event.reason}.`,
      );
  }
}

const MAX_PENDING_REQUEST_ASSEMBLIES = 64;
const MAX_REQUEST_ASSEMBLY_BYTES = 1_048_576;

function projectRequestAssemblies(state: TuiState, event: CoreRuntimeClientEvent): TuiState {
  const requests = new Map(state.requestAssemblies ?? []);
  const incomplete = new Set(state.requestAssemblyIncomplete ?? []);
  if (event.type === 'model.requested') {
    if (!requests.has(event.requestId) && requests.size >= MAX_PENDING_REQUEST_ASSEMBLIES) {
      // Overflow belongs to this request only.  Do not make a full assembly
      // map poison unrelated model terminals in the same Run.
      incomplete.add(event.requestId);
      return {
        ...state,
        requestAssemblyOverflow: true,
        requestAssemblyIncomplete: incomplete,
      };
    }
    incomplete.delete(event.requestId);
    requests.set(event.requestId, {
      state: 'collecting',
      requestId: event.requestId,
      text: '',
      reasoning: '',
      ...(state.currentThoughtSummaryId === undefined
        ? {}
        : { possibleThoughtId: state.currentThoughtSummaryId }),
    });
  } else if (event.type === 'model.text_delta' || event.type === 'reasoning.activity') {
    const current = requests.get(event.requestId);
    if (current?.state === 'presentation_incomplete' || incomplete.has(event.requestId))
      return state;
    const text =
      event.type === 'model.text_delta'
        ? mergeCumulativeText(current?.text, event.text)
        : (current?.text ?? '');
    const reasoning =
      event.type === 'reasoning.activity'
        ? mergeCumulativeText(current?.reasoning, event.text)
        : (current?.reasoning ?? '');
    if (
      new TextEncoder().encode(text).byteLength + new TextEncoder().encode(reasoning).byteLength >
      MAX_REQUEST_ASSEMBLY_BYTES
    ) {
      incomplete.add(event.requestId);
      requests.set(event.requestId, {
        state: 'presentation_incomplete',
        requestId: event.requestId,
        recovery: 'history',
      });
    } else {
      requests.set(event.requestId, {
        state: 'collecting',
        requestId: event.requestId,
        text,
        reasoning,
        ...(current && 'possibleThoughtId' in current && current.possibleThoughtId !== undefined
          ? { possibleThoughtId: current.possibleThoughtId }
          : {}),
      });
    }
  } else if (event.type === 'model.responded') {
    if (
      !requestPresentationIncomplete(state, event.requestId) &&
      !incomplete.has(event.requestId)
    ) {
      requests.delete(event.requestId);
      incomplete.delete(event.requestId);
    }
  } else if (event.type === 'run.terminal') {
    for (const [requestId, request] of requests) {
      if (request.state !== 'presentation_incomplete') requests.delete(requestId);
    }
  } else {
    return state;
  }
  return {
    ...state,
    requestAssemblies: requests,
    requestAssemblyIncomplete: incomplete,
    ...(event.type === 'run.terminal' ? { requestAssemblyOverflow: undefined } : {}),
  };
}

export function continueActiveThought(state: TuiState, requestId: string): TuiState {
  if (state.currentModelRequestId === requestId) return state;
  const summary = findSummaryById(state, state.currentThoughtSummaryId);
  if (summary?.active !== true) return state;
  return replaceBlockById(state, summary.id, {
    ...summary,
    modelRequestId: requestId,
    modelTerminal: undefined,
    liveModelStartedAt: Date.now(),
  });
}

/** Replace local interaction state with one complete authoritative Runtime queue. */
export function reconcileClientInteractionQueue(
  state: TuiState,
  queue: RuntimeInteractionQueueProjection,
): TuiState {
  const previousInterrupt = state.interrupt;
  const previousApprovals = state.pendingApprovals ?? new Map();
  const pendingApprovals = new Map<string, TuiPendingApproval>();
  for (const [sequence, interaction] of queue.interactions.entries()) {
    if (interaction.kind !== 'approval') continue;
    const previous = previousApprovals.get(interaction.interactionId);
    const owner = interaction.owner;
    const sameIdentity =
      previous?.generation === interaction.generation &&
      previous?.clientInteraction !== undefined &&
      interactionProjectionIdentity(previous.clientInteraction) ===
        interactionProjectionIdentity(interaction);
    pendingApprovals.set(interaction.interactionId, {
      interactionId: interaction.interactionId,
      toolCallId: owner.toolCallId,
      owner,
      route: previous?.route ?? 'user',
      status: sameIdentity ? previous.status : 'queued_user',
      sequence,
      generation: interaction.generation,
      clientInteraction: interaction,
      ...(sameIdentity && previous.result !== undefined ? { result: previous.result } : {}),
    });
  }
  let next: TuiState = {
    ...state,
    interrupt: null,
    activeApprovalId: null,
    pendingApprovals,
  };
  const active =
    queue.activeInteractionId === undefined
      ? undefined
      : queue.interactions.find(
          (interaction) => interaction.interactionId === queue.activeInteractionId,
        );
  if (!active) return next;
  if (active.kind === 'approval') {
    const pending = pendingApprovals.get(active.interactionId);
    if (!pending) return next;
    return {
      ...next,
      activeApprovalId: active.interactionId,
      interrupt: {
        kind: 'approval',
        interactionId: active.interactionId,
        toolCallId: pending.toolCallId,
      },
    };
  }
  if (
    previousInterrupt?.interactionId === active.interactionId &&
    previousInterrupt.projectionIdentity === interactionProjectionIdentity(active)
  ) {
    return { ...next, interrupt: previousInterrupt };
  }
  next = projectInteraction(next, active);
  return next;
}

export function appendFinalOnce(state: TuiState, summary: string): TuiState {
  const last = state.turns.at(-1)?.blocks.at(-1);
  if (last?.kind === 'text') {
    if (last.streaming) {
      return replaceBlockById(state, last.id, { ...last, content: summary, streaming: false });
    }
    if (last.content === summary) return state;
  }
  return appendBlock(state, {
    id: state.nextBlockId,
    kind: 'text',
    content: summary,
    streaming: false,
    presentationState: 'live',
  });
}

export type ModelTextBlock = Extract<OutputBlock, { kind: 'text' }>;

const TABLE_PIPE_ = /[|│]/u;

export function isTableSeparatorLine(line: string): boolean {
  const trimmed = line.trim();
  return trimmed.length > 0 && TABLE_PIPE_.test(trimmed) && /^[\s\-:|─━┼╿]+$/u.test(trimmed);
}

export function isTableRowLike(line: string): boolean {
  const trimmed = line.trim();
  return (
    trimmed.length > 0 &&
    TABLE_PIPE_.test(trimmed) &&
    (/^[|│]/u.test(trimmed) || /[|│]$/u.test(trimmed) || isTableSeparatorLine(trimmed))
  );
}
export { projectPresentationBoundary } from './project-client-model';
