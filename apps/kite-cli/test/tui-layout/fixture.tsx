import { expect } from 'bun:test';
import type { RuntimeEvent } from '@kite-ai/agent-kernel';
import type {
  AgentPlan,
  RuntimeClientEvent,
  RuntimeClientInteraction,
  RuntimeClientToolResult,
  RuntimeToolDisplayName,
  RuntimeToolPresentation,
  ToolApprovalPayload,
  UserInputPayload,
} from '@kite-ai/runtime-contract';
import { isRuntimeClientEvent, isRuntimeToolDisplayName } from '@kite-ai/runtime-contract';
import OutputArea, { useStaticContent } from '../../src/tui/OutputArea';
import { TuiUserInputProvider } from '../../src/tui/provider';
import { type Action, eventReducer as canonicalEventReducer } from '../../src/tui/reducers';
import type { RunStatusSnapshot } from '../../src/tui/run-status';
import type {
  OutputBlock,
  StatusState,
  TuiPendingApproval,
  TuiState,
  Turn,
} from '../../src/tui/types';
import { acceptedEnvelope } from '../helpers/accepted-envelope';

// ── Shared helpers ──

type LayoutTestAction =
  | Exclude<Action, { type: 'ACCEPT_PRESENTATION_ENVELOPE' }>
  | {
      type: 'ACCEPT_PRESENTATION_ENVELOPE';
      event: RuntimeEvent | RuntimeClientEvent;
    };

export function eventReducer(state: TuiState, action: LayoutTestAction): TuiState {
  if (action.type !== 'ACCEPT_PRESENTATION_ENVELOPE') return canonicalEventReducer(state, action);
  const event = toClientEvent(action.event);
  const currentRun = state.runtimeAuthority?.currentRun;
  const currentTaskId = state.runtimeAuthority?.activeTask?.taskId ?? currentRun?.taskId;
  const currentTurnId = currentRun?.activeTurnId ?? currentRun?.initialTurnId;
  return event === undefined
    ? state
    : canonicalEventReducer(state, {
        type: 'ACCEPT_PRESENTATION_ENVELOPE',
        event: acceptedEnvelope(event, {
          ...(event.type === 'run.terminal' || currentRun?.runId === undefined
            ? {}
            : { runId: currentRun.runId }),
          ...(event.type === 'task.terminal' || currentTaskId === undefined
            ? {}
            : { taskId: currentTaskId }),
          ...(event.type === 'turn.terminal' || currentTurnId === undefined
            ? {}
            : { turnId: currentTurnId }),
        }),
      });
}

export function activeRuntimeAuthority(
  revision = 1,
  runId = 'run-layout',
  turnId = 'turn-layout',
): NonNullable<TuiState['runtimeAuthority']> {
  return {
    revision,
    interactionQueue: { revision, interactions: [] },
    currentRun: {
      runId,
      initialTurnId: turnId,
      activeTurnId: turnId,
      status: 'running',
      revision,
    },
  };
}

/**
 * Layout tests feed a few legacy Runtime fixtures, but the reducer itself is
 * deliberately exercised only with the closed Client contract. The production
 * raw-event projector is Service-owned; this fixture performs only the small
 * shape conversion needed to keep presentation tests local to the CLI.
 */
function toClientEvent(event: RuntimeEvent | RuntimeClientEvent): RuntimeClientEvent | undefined {
  if (isRuntimeClientEvent(event)) return event;
  switch (event.type) {
    case 'user.message_appended':
      return {
        type: 'user.message',
        messageId: event.messageId,
        kind: 'task',
        text: event.content,
      };
    case 'model.reasoning_delta':
      return event.segmentId
        ? {
            type: 'reasoning.activity',
            requestId: event.requestId,
            state: 'streaming',
            segmentId: event.segmentId,
            text: event.text,
          }
        : undefined;
    case 'model.reasoning_completed':
      return {
        type: 'reasoning.activity',
        requestId: event.requestId,
        state: 'completed',
        segmentId: event.segmentId,
        text: event.text,
      };
    case 'model.responded':
      return {
        type: 'model.responded',
        requestId: event.invocationId ?? `model-${event.messageId}`,
        messageId: event.messageId,
        ...(event.durationMs === undefined ? {} : { durationMs: event.durationMs }),
        toolCallCount: event.toolCalls?.length ?? 0,
        ...(event.text === undefined ? {} : { summary: event.text }),
      };
    case 'model.retry':
      return {
        type: 'model.retry',
        requestId: event.invocationId,
        attempt: event.attempt,
        delayMs: event.delayMs,
      };
    case 'model.cache_metrics':
      return {
        type: 'model.cache',
        inputTokens: event.inputTokens,
        cacheHitTokens: event.cacheHitTokens,
        cacheMissTokens: event.cacheMissTokens,
      };
    case 'tool.queued':
      return {
        type: 'tool.queued',
        toolId: event.toolCallId,
        toolName: safeToolName(event.name),
        ...(safeToolLabel(event.name) === undefined
          ? {}
          : { displayLabel: safeToolLabel(event.name) }),
        presentation: safeToolPresentation(event.name, event.toolCallId),
        arguments: safeArguments(event.args),
        summary: 'Queued.',
      };
    case 'tool.started':
      return { type: 'tool.started', toolId: event.toolCallId };
    case 'tool.progress':
      return {
        type: 'tool.progress',
        toolId: event.toolCallId,
        summary: event.chunk,
        stream: event.stream,
        ...(event.lineCount === undefined ? {} : { lineCount: event.lineCount }),
      };
    case 'tool.finished':
      return {
        type: 'tool.finished',
        toolId: event.toolCallId,
        toolName: safeToolName(event.name),
        ...(safeToolLabel(event.name) === undefined
          ? {}
          : { displayLabel: safeToolLabel(event.name) }),
        presentation: safeToolPresentation(event.name, event.toolCallId),
        result: safeToolResult(event.result),
        summary: event.result.ok ? 'Completed.' : 'Failed.',
      };
    case 'tool.failed':
      return {
        type: 'tool.failed',
        toolId: event.toolCallId,
        presentation: 'standalone',
        summary: 'Tool execution failed.',
      };
    case 'tool.rejected':
      return {
        type: 'tool.rejected',
        toolId: event.toolCallId,
        presentation: 'standalone',
        summary: 'Tool execution rejected.',
      };
    case 'tool.cancelled':
      return {
        type: 'tool.cancelled',
        toolId: event.toolCallId,
        presentation: 'standalone',
        summary: 'Tool execution cancelled.',
      };
    case 'tool.file_change':
      return {
        type: 'tool.file_changed',
        toolId: event.toolCallId,
        change: event.kind === 'add' ? 'added' : event.kind === 'edit' ? 'modified' : 'deleted',
        summary: 'Workspace file changed.',
      };
    case 'subagent.started':
      return {
        type: 'subagent.started',
        subagentId: event.subagent.id,
        role: event.subagent.role,
        name: 'name' in event.subagent ? event.subagent.name : event.subagent.task,
        ...(event.subagent.concurrencyGroupId === undefined
          ? {}
          : { concurrencyGroupId: event.subagent.concurrencyGroupId }),
      };
    case 'subagent.step':
      return {
        type: 'subagent.step',
        subagentId: event.subagent.id,
        stepId: event.subagent.stepId,
        toolCallId: event.subagent.toolCallId,
        toolName: event.subagent.toolName,
        status: 'started',
        arguments: event.subagent.toolArgs,
        ...(event.subagent.durationMs === undefined
          ? {}
          : { durationMs: event.subagent.durationMs }),
      };
    case 'subagent.tool_result':
      return {
        type: 'subagent.step',
        subagentId: event.subagent.id,
        stepId: event.subagent.stepId,
        toolCallId: event.subagent.toolCallId,
        toolName: event.subagent.toolName,
        status: event.subagent.status,
        ...(event.subagent.summary === undefined ? {} : { summary: event.subagent.summary }),
        ...(event.subagent.totalLines === undefined
          ? {}
          : { totalLines: event.subagent.totalLines }),
        ...(event.subagent.durationMs === undefined
          ? {}
          : { durationMs: event.subagent.durationMs }),
      };
    case 'subagent.completed':
      return {
        type: 'subagent.completed',
        subagentId: event.subagent.id,
        summary: event.subagent.summary,
        toolCallCount: event.subagent.toolCallCount,
        durationMs: event.subagent.durationMs,
      };
    case 'subagent.failed':
      return {
        type: 'subagent.failed',
        subagentId: event.subagent.id,
        summary: event.subagent.summary ?? event.subagent.error,
        ...(event.subagent.toolCallCount === undefined
          ? {}
          : { toolCallCount: event.subagent.toolCallCount }),
        ...(event.subagent.durationMs === undefined
          ? {}
          : { durationMs: event.subagent.durationMs }),
        ...(event.subagent.diagnostic === undefined
          ? {}
          : {
              diagnostic: {
                code: event.subagent.diagnostic.code,
                stage: event.subagent.diagnostic.stage,
              },
            }),
      };
    case 'run.completed':
      return {
        type: 'run.terminal',
        runId: event.turnId,
        status: 'completed',
        summary: event.output,
      };
    case 'run.error':
      return {
        type: 'run.terminal',
        runId: event.turnId ?? 'runtime-run',
        status: 'failed',
        outcome: {
          status: event.outcome?.status ?? 'unknown',
          reasonCode: event.failure?.kind ?? event.outcome?.reasonCode ?? 'runtime_error',
          safeRetry: event.failure?.retryable ?? event.recoverable,
          recoveryEntry: event.outcome?.recoveryEntry ?? (event.recoverable ? 'retry' : 'new_run'),
        },
      };
    default:
      return undefined;
  }
}

function safeToolName(name: string): RuntimeToolDisplayName {
  return isRuntimeToolDisplayName(name) ? name : name.startsWith('mcp__') ? 'mcp_tool' : 'other';
}

function safeToolLabel(name: string): string | undefined {
  return isRuntimeToolDisplayName(name) ? undefined : name;
}

function safeToolPresentation(name: string, toolId: string): RuntimeToolPresentation {
  if (name === 'task' || toolId.startsWith('subagent-tool:')) return 'hidden';
  if (
    name === 'read_file' ||
    name === 'search_content' ||
    name === 'search_files' ||
    name === 'read_mcp_resource'
  ) {
    return 'exploration';
  }
  return 'standalone';
}

function safeArguments(value: unknown): Readonly<Record<string, unknown>> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Readonly<Record<string, unknown>>)
    : {};
}

function safeToolResult(
  result: Extract<RuntimeEvent, { type: 'tool.finished' }>['result'],
): RuntimeClientToolResult {
  return {
    ok: result.ok,
    exitCode: result.exitCode,
    stdout: result.stdout,
    stderr: result.stderr,
    ...(result.status === undefined ? {} : { status: result.status }),
    ...(result.totalLines === undefined ? {} : { totalLines: result.totalLines }),
    ...(result.toolTokenCount === undefined ? {} : { toolTokenCount: result.toolTokenCount }),
    ...(result.terminationReason === undefined
      ? {}
      : { terminationReason: result.terminationReason }),
  };
}

export function fakeStatus(overrides: Partial<StatusState> = {}): StatusState {
  return {
    phase: 'building',
    plan: null,
    pendingPlan: null,
    workspaceAccess: 'write',
    cacheHitTokens: 0,
    cacheMissTokens: 0,
    cacheHitRate: 0.45,
    totalTokens: 1234,
    currentNode: 'agent',
    modelProvider: 'anthropic',
    modelName: 'claude-opus',
    thinkingMode: 'detailed',
    retryState: null,
    ...overrides,
  };
}

export function fakeRunStatus(overrides: Partial<RunStatusSnapshot> = {}): RunStatusSnapshot {
  return {
    phase: 'working',
    verb: 'Running',
    tone: 'success',
    elapsedMs: 28_000,
    runTokenDelta: 189,
    retry: null,
    waiting: null,
    ...overrides,
  };
}

export function fakeApproval(overrides: Partial<ToolApprovalPayload> = {}): ToolApprovalPayload {
  return {
    scope: 'once',
    cwd: '/tmp',
    threadId: 'test-thread',
    tool: 'shell_execute',
    command: 'npm test',
    risk: 'execute_code',
    approvalHash: 'abc123',
    summary: 'Run unit tests',
    reason: 'Agent wants to verify changes',
    expectedEffects: ['runs jest', 'outputs results'],
    grantOptions: ['approve_once', 'same_command'],
    recommendedGrant: 'approve_once',
    ...overrides,
  };
}

export function fakeClientApproval(
  overrides: Partial<Extract<RuntimeClientInteraction, { kind: 'approval' }>> = {},
): Extract<RuntimeClientInteraction, { kind: 'approval' }> {
  return {
    kind: 'approval',
    interactionId: 'approval-client-test',
    sessionRevision: 1,
    generation: 1,
    grants: ['approve_once', 'same_command'],
    owner: { kind: 'root_tool', toolCallId: 'approval-client-test' },
    command: 'npm test',
    summary: 'Runtime requests your decision.',
    ...overrides,
  };
}

export function fakeClientPendingApproval(
  interaction: Extract<RuntimeClientInteraction, { kind: 'approval' }>,
  overrides: Partial<TuiPendingApproval> = {},
): TuiPendingApproval {
  return {
    interactionId: interaction.interactionId,
    toolCallId: interaction.interactionId,
    owner: interaction.owner,
    route: 'user',
    status: 'awaiting_user',
    sequence: 1,
    generation: interaction.generation,
    clientInteraction: interaction,
    ...overrides,
  };
}

export function fakeQuestion(overrides: Partial<UserInputPayload> = {}): UserInputPayload {
  return {
    question: 'Which approach do you prefer?',
    options: [
      { id: 'a', label: 'Option A', description: 'First approach' },
      { id: 'b', label: 'Option B', description: 'Second approach' },
    ],
    allow_free_text: true,
    ...overrides,
  };
}

export function fakeProvider(): TuiUserInputProvider {
  const provider = new TuiUserInputProvider();
  provider.setActionSink(() => undefined);
  return provider;
}

export const onResolved = () => {};
export const noop = () => {};

export async function waitForFrameText(
  lastFrame: () => string | undefined,
  text: string,
  timeoutMs = 1_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (lastFrame()?.includes(text)) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  expect(lastFrame()).toContain(text);
}

// ── PlanReviewBlock ──

export function fakePlan(overrides: Partial<AgentPlan> = {}): AgentPlan {
  return {
    name: 'Test Plan',
    description: 'A test plan description',
    status: 'pending',
    steps: [
      { step: 'Step one', status: 'pending' },
      { step: 'Step two', status: 'pending' },
    ],
    ...overrides,
  };
}

// ── OutputArea ──

// Test wrapper: bridges old OutputArea API (running + turns) to the OutputArea component.
export function OutputAreaTestWrap({
  running,
  turns,
  onToggleReason,
  awaitingApproval = false,
  compactionPhase,
}: {
  running: boolean;
  turns: { blocks: OutputBlock[] }[];
  onToggleReason: () => void;
  awaitingApproval?: boolean;
  compactionPhase?: import('@kite-ai/builtin-runtime/model').ContextCompactionProgressPhase;
}) {
  const {
    staticItems,
    staticKey,
    header: staticHeader,
    mergedStaticBlocks,
    activeDynamicBlocks,
  } = useStaticContent({
    turns: turns as Turn[],
    running,
    sessionKey: 0,
    header: null,
  });
  return (
    <OutputArea
      staticItems={staticItems}
      staticKey={staticKey}
      staticHeader={staticHeader}
      activeDynamicBlocks={activeDynamicBlocks}
      mergedStaticBlocks={mergedStaticBlocks}
      onToggleReason={onToggleReason}
      awaitingApproval={awaitingApproval}
      columns={80}
      compactionPhase={compactionPhase}
    />
  );
}
