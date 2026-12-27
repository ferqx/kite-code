import { type RecoveryProposal, recoveryEvidence } from '../execution-runtime/diagnosis';
import type { AuthorizationRequest, PermissionDecision, Permissions } from '../extensions';
import { semanticDigest } from '../json';
import { type ActionRisk, actionBinding, supportsAction } from '../permissions/action-risk';
import type {
  ExecutionAdmission,
  ShellReviewInput,
  ShellReviewRecord,
  Store,
} from '../storage/port';
import { AgentError, type Json, type OwnerRef } from '../storage/types';
import {
  actionInstructions,
  actionSelection,
  adjudicateAction,
  privateActionMaterial,
} from './action-assessment';

import {
  instructions,
  privateValue,
  readAssessment,
  recoveryInstructions,
  shellDecision,
} from './shell-assessment';
import { reviewContext, reviewLimit, selectionInstructions } from './shell-review-context';

type Reviewer = NonNullable<Permissions['shellReviewer']>;
type Result = NonNullable<ShellReviewInput['result']>;
async function complete(
  reviewer: Reviewer,
  request: Pick<AuthorizationRequest, 'sessionId'>,
  record: Pick<ShellReviewInput, 'executionId' | 'expectedStoreId'>,
  payload: string,
  system: string,
  requestId: string,
  signal: AbortSignal,
) {
  let text = '';
  let finished = false;
  let usage: { inputTokens: number | null; outputTokens: number | null } | undefined;
  const stream = reviewer.model.stream(
    {
      modelId: reviewer.modelId,
      requestId,
      tools: [],
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: payload },
      ],
    },
    { signal, session: { sessionId: request.sessionId, storeId: record.expectedStoreId } },
  );
  for await (const event of stream) {
    signal.throwIfAborted();
    if (finished || event.type === 'tool_call' || event.type === 'web_search') throw Error();
    if (event.type === 'text_delta') text += event.text;
    if (text.length > 4096) throw Error();
    if (event.type === 'finish') {
      if (event.reason !== 'stop') throw Error();
      finished = true;
      usage = { inputTokens: event.usage.inputTokens, outputTokens: event.usage.outputTokens };
    }
  }
  if (!finished || !usage) throw Error();
  return { text, usage };
}

function adjudicate(
  text: string,
  context: Json[],
  incomplete: boolean,
  recovery: boolean,
  action?: ActionRisk,
): Result {
  const { consent, ...assessment } = readAssessment(text, recovery);
  if (action) return adjudicateAction(action, { ...assessment, consent }, context);
  // Permission expansion always needs affirmative evidence for the whole
  // operation, independent of how the model grades its intrinsic risk.
  const decision =
    recovery &&
    (incomplete ||
      assessment.recovery !== 'safe_to_repeat' ||
      !['medium', 'high'].includes(assessment.authorization))
      ? 'reject'
      : shellDecision({ ...assessment, consent }, incomplete, context);
  const reason =
    incomplete &&
    (assessment.risk === 'high' || assessment.risk === 'critical') &&
    !assessment.prohibited
      ? 'shell_review_incomplete_target'
      : assessment.risk === 'critical' &&
          decision === 'reject' &&
          !assessment.prohibited &&
          assessment.scopeMatch !== 'exceeded'
        ? 'shell_review_explicit_consent_missing'
        : assessment.reason;
  return { decision, reason, assessment };
}

// SQLite owns the durable reservation. Only concurrent callers in its live
// owner can wait for the stream. An orphaned pending request is never retried.
const activeReviews = new WeakMap<Store, Map<string, Promise<unknown>>>();

export async function reviewOperation(
  store: Store,
  reviewer: Reviewer,
  request: AuthorizationRequest,
  execution: ExecutionAdmission,
  decision: PermissionDecision,
  owner: OwnerRef,
  final: boolean,
  signal: AbortSignal,
) {
  const action = decision.actionRisk;
  const risk = action ?? decision.shellRisk;
  if (
    !risk ||
    (action
      ? !supportsAction(
          action.domain,
          request.kind,
          request.definitionId,
          request.definitionVersion,
        ) || !!decision.shellRisk
      : request.kind !== 'job' ||
        request.definitionId !== 'shell.command' ||
        request.definitionVersion !== '1') ||
    execution.definitionId !== request.definitionId ||
    execution.kind !== request.kind ||
    !decision.approval ||
    decision.allowed ||
    decision.grantOffers?.length
  )
    throw new AgentError('shell_review_unavailable');
  const inputDigest = await semanticDigest(request.input);
  const binding = await semanticDigest({
    model: reviewer.binding,
    modelId: reviewer.modelId,
    instructions: action ? actionInstructions : instructions,
    selectionInstructions: action ? actionSelection : selectionInstructions,
    ...(action
      ? {
          action: actionBinding(action),
          definition: [request.definitionId, request.definitionVersion],
        }
      : {}),
    policy: decision.revision,
    attempt: execution.attempt,
    id: execution.id,
    inputDigest,
    root: execution.rootWorkCommandId,
    session: execution.sessionId,
  });
  const base: ShellReviewInput = {
    ...(action ? { action: actionBinding(action) } : {}),
    executionId: execution.id,
    expectedStoreId: execution.originStoreId,
    owner,
    revision: decision.revision,
    attempt: execution.attempt,
    binding,
    inputDigest,
    controlReads: decision.controlReads,
  };
  let active = activeReviews.get(store);
  if (!active) {
    active = new Map();
    activeReviews.set(store, active);
  }
  const original = active.get(binding);
  if (original || final) {
    await original;
    signal.throwIfAborted();
    return { ...(await store.shellReview({ ...base, lookupOnly: true })), binding };
  }
  const pending = reserveAndReview(store, reviewer, request, base, risk, signal);
  active.set(binding, pending);
  try {
    return await pending;
  } finally {
    active.delete(binding);
  }
}

async function reserveAndReview(
  store: Store,
  reviewer: Reviewer,
  request: AuthorizationRequest,
  base: ShellReviewInput,
  risk: NonNullable<PermissionDecision['shellRisk']> | ActionRisk,
  signal: AbortSignal,
) {
  const { binding } = base;
  const existing = await store.shellReview(base);
  if (existing.state !== 'reserved') return { ...existing, binding };
  signal.throwIfAborted();
  const result = await assessShellProposal(
    reviewer,
    request,
    base.action ? { ...base, definitionId: request.definitionId } : base,
    risk,
    existing,
    signal,
    async () => {
      const live = await store.shellReview({ ...base, lookupOnly: true });
      if (live.state !== 'pending') throw new AgentError('shell_review_target_changed');
    },
  );
  const settled = await store.shellReview({ ...base, result });
  signal.throwIfAborted();
  return { ...settled, binding };
}

// The reviewer never receives a Store, tools or the main conversation.
export async function assessShellProposal(
  reviewer: Reviewer,
  request: Pick<AuthorizationRequest, 'sessionId' | 'input'>,
  base: Pick<ShellReviewInput, 'executionId' | 'expectedStoreId'> & { definitionId?: string },
  risk: NonNullable<PermissionDecision['shellRisk']> | ActionRisk,
  existing: Pick<ShellReviewRecord, 'context' | 'description' | 'earlierTurns'>,
  signal: AbortSignal,
  revalidate?: () => Promise<void>,
  recovery?: RecoveryProposal,
): Promise<Result> {
  const input = request.input as Record<string, Json>;
  const current = Array.isArray(existing.context) ? existing.context : [];
  const action = 'domain' in risk ? risk : undefined;
  const proposal =
    'domain' in risk
      ? {
          purpose: 'tool_action',
          context: [],
          domain: risk.domain,
          operation: risk.operation,
          target: { definitionId: base.definitionId },
          reasons: risk.reasons,
          minimumRisk: risk.floor,
          requiresExplicitConsent: risk.explicit,
          incomplete: risk.incomplete,
          observations: risk.facts,
        }
      : {
          purpose: 'dangerous_shell',
          ...(recovery ? { recovery: recoveryEvidence(recovery) } : {}),
          context: [],
          command: input.command,
          ...(existing.description ? { description: existing.description } : {}),
          shell: risk.shell,
          ...(risk.actions ? { actions: risk.actions } : {}),
          incomplete: risk.incomplete,
          workdir: risk.cwd,
          scope:
            recovery?.grant ??
            risk.nativeScope ??
            risk.inferredScope ??
            input.access ??
            input.permissions ??
            'workspace offline',
          ...(risk.nativeScope ? { windowsNativeUserProcess: true } : {}),
          reasons: risk.reasons,
          observations: risk.evidence,
        };
  const basePayload = JSON.stringify(proposal);
  if (
    basePayload.length > reviewLimit ||
    (action &&
      (privateActionMaterial(basePayload) ||
        current.some((c) => privateActionMaterial(JSON.stringify(c))))) ||
    privateValue.test(basePayload) ||
    current.some((entry) => privateValue.test(JSON.stringify(entry))) ||
    !current.some((c) => c && typeof c === 'object' && !Array.isArray(c) && c.source === 'user')
  )
    return { decision: 'reject', reason: 'shell_review_private_or_missing_context' };

  let usage: { inputTokens: number | null; outputTokens: number | null } | undefined;
  let selection = 0;
  let timedOut = false;
  // Each model operation is independently cancellable. The single reserved
  // Job still has only one decision and is revalidated at settlement.
  async function run(system: string, payload: string, id: string) {
    signal.throwIfAborted();
    if (action && privateActionMaterial(payload)) throw Error('action_review_private');
    const controller = new AbortController();
    const stop = AbortSignal.any([signal, controller.signal]);
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, 30000);
    try {
      const response = await Promise.race([
        complete(reviewer, request, base, payload, system, id, stop),
        new Promise<never>((_, reject) =>
          stop.addEventListener('abort', () => reject(new Error('aborted')), { once: true }),
        ),
      ]);
      if (!usage) usage = response.usage;
      else {
        for (const key of ['inputTokens', 'outputTokens'] as const) {
          const current = usage[key],
            extra = response.usage[key];
          usage[key] = current === null || extra === null ? null : current + extra;
        }
      }
      return response.text;
    } finally {
      clearTimeout(timer);
      controller.abort();
    }
  }
  const requestId =
    (recovery ? 'shell-recovery-' : action ? 'action-review-' : 'shell-review-') + base.executionId;
  try {
    const context = await reviewContext(
      existing.earlierTurns ?? [],
      current,
      reviewLimit - basePayload.length + 1,
      JSON.stringify([
        base.expectedStoreId,
        request.sessionId,
        reviewer.binding,
        reviewer.modelId,
        ...(action ? [action.domain, actionSelection] : []),
      ]),
      async (payload) => {
        const answer = await run(
          action ? actionSelection : selectionInstructions,
          payload,
          `${requestId}-context-${++selection}`,
        );
        // A user can narrow authority while a long prefix is being reduced.
        // Never start another request using an invalidated reservation.
        await revalidate?.();
        return answer;
      },
    );
    if (!context) return { decision: 'reject', reason: 'shell_review_context_incomplete', usage };
    const payload = JSON.stringify({ ...proposal, context });
    if (payload.length > reviewLimit || privateValue.test(payload))
      return { decision: 'reject', reason: 'shell_review_private_or_missing_context', usage };
    const text = await run(
      recovery ? recoveryInstructions : action ? actionInstructions : instructions,
      payload,
      requestId,
    );
    return { ...adjudicate(text, context, risk.incomplete, !!recovery, action), usage };
  } catch (error) {
    if (error instanceof AgentError && error.code === 'shell_review_target_changed') throw error;
    return {
      decision: 'failed',
      reason: timedOut
        ? 'shell_review_timeout'
        : signal.aborted
          ? 'shell_review_cancelled'
          : 'shell_review_unavailable',
      usage,
    };
  }
}
