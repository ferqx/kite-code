import type {
  RuntimeAccessNotification,
  RuntimeClientEvent,
  RuntimeClientInteraction,
  RuntimeCommand,
  RuntimeContextProjection,
  RuntimeNotification,
  RuntimeSessionProjection,
} from '@kite-ai/runtime-contract';
import { RUNTIME_COMMAND_SCHEMA_ } from '@kite-ai/runtime-contract';
import type {
  SessionStatusProjection,
  TuiSubmittedInteractionAction,
} from '../adapters/tui/session-adapter';
import type { NativeSessionRecord } from './tui-client';

export function isRuntimeNotification(
  value: RuntimeAccessNotification,
): value is RuntimeNotification {
  return 'durability' in value;
}

export function isProjectionActive(projection: RuntimeSessionProjection | undefined): boolean {
  const run = projection?.currentRun;
  return (
    run?.status === 'queued' ||
    run?.status === 'running' ||
    run?.status === 'waiting' ||
    run?.status === 'recovery_required'
  );
}

export function isRunTerminalEvent(
  event: RuntimeClientEvent,
): event is Extract<RuntimeClientEvent, { type: 'run.terminal' }> {
  return event.type === 'run.terminal';
}

export function isSettlingEvent(
  event: RuntimeClientEvent,
): event is Extract<RuntimeClientEvent, { interactionId: string }> {
  return (
    event.type === 'interaction.settled' ||
    event.type === 'approval.granted' ||
    event.type === 'approval.rejected' ||
    event.type === 'input.answered' ||
    event.type === 'input.cancelled' ||
    event.type === 'plan.approved'
  );
}

export function interactionFromEvent(
  event: RuntimeClientEvent,
): RuntimeClientInteraction | undefined {
  switch (event.type) {
    case 'interaction.available':
    case 'approval.queued':
    case 'input.requested':
    case 'plan.review_requested':
    case 'provider.action':
    case 'verification.status':
      return event.interaction;
    default:
      return undefined;
  }
}

export function interactionCommandForAction(
  sessionId: string,
  commandId: string,
  expectedRevision: number,
  interaction: RuntimeClientInteraction,
  action: TuiSubmittedInteractionAction,
): Extract<RuntimeCommand, { readonly type: 'respond_interaction' }> | null {
  const base = {
    schema: RUNTIME_COMMAND_SCHEMA_,
    commandId,
    type: 'respond_interaction' as const,
    sessionId,
    // The interaction revision is part of the exact command identity as well as the CAS.
    expectedRevision,
  };
  switch (interaction.kind) {
    case 'approval': {
      if (action.type !== 'approve' && action.type !== 'reject' && action.type !== 'cancel') {
        return null;
      }
      return {
        ...base,
        interaction,
        response: {
          kind: 'approval',
          decision: action.type === 'approve' ? action.grant : 'reject',
        },
      };
    }
    case 'input': {
      if (action.type !== 'input' && action.type !== 'cancel') return null;
      return {
        ...base,
        interaction,
        response:
          action.type === 'input'
            ? {
                kind: 'text',
                value: action.text,
                ...(action.answers === undefined ? {} : { answers: action.answers }),
              }
            : { kind: 'input_cancel' },
      };
    }
    case 'plan_review': {
      if (action.type === 'plan_review_decision') {
        return {
          ...base,
          interaction,
          response: {
            kind: 'plan_review',
            decision:
              action.decision.kind === 'approve'
                ? action.decision.nextMode
                : action.decision.kind === 'revise'
                  ? 'feedback'
                  : 'cancel',
            ...(action.decision.kind === 'revise' ? { feedback: action.decision.feedback } : {}),
          },
        };
      }
      if (action.type !== 'cancel') return null;
      return { ...base, interaction, response: { kind: 'plan_review', decision: 'cancel' } };
    }
    case 'provider_action': {
      if (action.type === 'cancel') {
        return {
          ...base,
          interaction,
          response: { kind: 'provider_action', outcome: 'cancelled' },
        };
      }
      if (action.type !== 'input' || !action.optionId) return null;
      const outcome =
        action.optionId === 'retry' || action.optionId === 'recover'
          ? ('completed' as const)
          : action.optionId === 'waive' || action.optionId === 'defer'
            ? ('deferred' as const)
            : action.optionId === 'cancel'
              ? ('cancelled' as const)
              : undefined;
      return outcome
        ? { ...base, interaction, response: { kind: 'provider_action', outcome } }
        : null;
    }
    case 'verification': {
      if (action.type !== 'cancel') return null;
      return {
        ...base,
        interaction,
        response: { kind: 'verification', decision: 'compensate', detail: 'Client cancelled.' },
      };
    }
  }
}

export function statusForRecord(
  record: NativeSessionRecord,
  previous?: SessionStatusProjection,
): SessionStatusProjection {
  const task = record.projection?.activeTask;
  const cacheHitTokens = record.tokenStats.cacheHitTokens || previous?.cacheHitTokens || 0;
  const cacheMissTokens = record.tokenStats.cacheMissTokens || previous?.cacheMissTokens || 0;
  const totalTokens = record.tokenStats.totalTokens || previous?.totalTokens || 0;
  const totalCacheTokens = cacheHitTokens + cacheMissTokens;
  return {
    phase: task?.phase ?? previous?.phase ?? 'building',
    plan: null,
    pendingPlan: null,
    workspaceAccess: 'write',
    cacheHitTokens,
    cacheMissTokens,
    cacheHitRate: totalCacheTokens > 0 ? cacheHitTokens / totalCacheTokens : 0,
    totalTokens,
    currentNode: null,
    modelProvider: previous?.modelProvider ?? '',
    modelName: previous?.modelName ?? '',
    thinkingMode: record.thinkingLevel ?? previous?.thinkingMode ?? '',
    reasoningEnabled: true,
    retryState: previous?.retryState ?? null,
    ...(record.context ? { contextSnapshot: toContextStatusSnapshot(record.context) } : {}),
  };
}

export function toContextStatusSnapshot(
  context: RuntimeContextProjection,
): NonNullable<SessionStatusProjection['contextSnapshot']> {
  const totalInputTokens = context.usedTokens ?? 0;
  const availableTokens = context.availableTokens;
  const utilization =
    availableTokens && availableTokens > 0 ? totalInputTokens / availableTokens : undefined;
  return {
    estimate: {
      systemTokens: 0,
      toolSchemaTokens: 0,
      transcriptTokens: totalInputTokens,
      summaryTokens: 0,
      dynamicRuntimeTokens: 0,
      framingTokens: 0,
      totalInputTokens,
    },
    status:
      utilization !== undefined && utilization >= 0.94
        ? 'hard_limit'
        : utilization !== undefined && utilization >= 0.8
          ? 'warning'
          : 'normal',
    ...(availableTokens === undefined
      ? {}
      : { usableInputTokens: Math.max(0, availableTokens - totalInputTokens) }),
    ...(utilization === undefined ? {} : { utilization }),
  };
}

export function isIdentifier(value: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9._:-]{0,511}$/u.test(value);
}

export async function withDeadline<T>(
  promise: Promise<T>,
  milliseconds: number,
  label: string,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} deadline exceeded.`)), milliseconds);
  });
  try {
    return await Promise.race([promise, deadline]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
