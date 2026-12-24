import type { AuthorizationRequest, PermissionDecision, Permissions } from '../extensions';
import { semanticDigest } from '../json';
import type { ExecutionAdmission, ShellReviewInput, Store } from '../storage/port';
import { AgentError, type Json, type OwnerRef } from '../storage/types';

import { instructions, privateValue, readAssessment, shellDecision } from './shell-assessment';

type Reviewer = NonNullable<Permissions['shellReviewer']>;
type Result = NonNullable<ShellReviewInput['result']>;
async function evaluate(
  reviewer: Reviewer,
  request: Pick<AuthorizationRequest, 'sessionId'>,
  record: Pick<ShellReviewInput, 'executionId' | 'expectedStoreId'>,
  payload: string,
  context: Json[],
  incomplete: boolean,
  signal: AbortSignal,
): Promise<Result> {
  let text = '';
  let finished = false;
  let usage: Json = null;
  const stream = reviewer.model.stream(
    {
      modelId: reviewer.modelId,
      requestId: 'shell-review-' + record.executionId,
      tools: [],
      messages: [
        { role: 'system', content: instructions },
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
  if (!finished) throw Error();
  const { consent, ...assessment } = readAssessment(text);
  const decision = shellDecision({ ...assessment, consent }, incomplete, context);
  const reason =
    incomplete &&
    (assessment.risk === 'high' || assessment.risk === 'critical') &&
    !assessment.prohibited
      ? 'shell_review_incomplete_target'
      : assessment.risk === 'critical' &&
          decision === 'reject' &&
          !assessment.prohibited &&
          assessment.scopeMatch === 'matched'
        ? 'shell_review_explicit_consent_missing'
        : assessment.reason;
  return { decision, reason, assessment, usage };
}

// SQLite owns the durable reservation. Only concurrent callers in its live
// owner can wait for the stream. An orphaned pending request is never retried.
const activeReviews = new WeakMap<Store, Map<string, Promise<unknown>>>();

export async function reviewShellJob(
  store: Store,
  reviewer: Reviewer,
  request: AuthorizationRequest,
  execution: ExecutionAdmission,
  decision: PermissionDecision,
  owner: OwnerRef,
  final: boolean,
  signal: AbortSignal,
) {
  const risk = decision.shellRisk!;
  if (
    request.kind !== 'job' ||
    request.definitionId !== 'shell.command' ||
    request.definitionVersion !== '1' ||
    execution.definitionId !== request.definitionId ||
    execution.kind !== 'job' ||
    !decision.approval ||
    decision.allowed ||
    decision.grantOffers?.length
  )
    throw new AgentError('shell_review_unavailable');
  const inputDigest = await semanticDigest(request.input);
  const binding = await semanticDigest({
    model: reviewer.binding,
    modelId: reviewer.modelId,
    instructions,
    policy: decision.revision,
    attempt: execution.attempt,
    id: execution.id,
    inputDigest,
    root: execution.rootWorkCommandId,
    session: execution.sessionId,
  });
  const base: ShellReviewInput = {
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
  risk: NonNullable<PermissionDecision['shellRisk']>,
  signal: AbortSignal,
) {
  const { binding } = base;
  const existing = await store.shellReview(base);
  if (existing.state !== 'reserved') return { ...existing, binding };
  signal.throwIfAborted();
  const result = await assessShellProposal(reviewer, request, base, risk, existing, signal);
  const settled = await store.shellReview({ ...base, result });
  signal.throwIfAborted();
  return { ...settled, binding };
}

// The reviewer never receives a Store, tools or the main conversation.
export async function assessShellProposal(
  reviewer: Reviewer,
  request: Pick<AuthorizationRequest, 'sessionId' | 'input'>,
  base: Pick<ShellReviewInput, 'executionId' | 'expectedStoreId'>,
  risk: NonNullable<PermissionDecision['shellRisk']>,
  existing: { context?: Json; description?: string },
  signal: AbortSignal,
): Promise<Result> {
  const input = request.input as Record<string, Json>;
  const payload = JSON.stringify({
    purpose: 'dangerous_shell',
    context: existing.context,
    command: input.command,
    ...(existing.description ? { description: existing.description } : {}),
    shell: risk.shell,
    ...(risk.actions ? { actions: risk.actions } : {}),
    incomplete: risk.incomplete,
    workdir: risk.cwd,
    scope: risk.nativeScope ?? input.access ?? input.permissions ?? 'workspace offline',
    ...(risk.nativeScope ? { windowsNativeUserProcess: true } : {}),
    reasons: risk.reasons,
    observations: risk.evidence,
  });
  let result: Result;
  if (
    payload.length > 32768 ||
    privateValue.test(payload) ||
    !Array.isArray(existing.context) ||
    !existing.context.some(
      (c) => c && typeof c === 'object' && !Array.isArray(c) && c.source === 'user',
    )
  ) {
    result = { decision: 'reject', reason: 'shell_review_private_or_missing_context' };
  } else {
    const controller = new AbortController();
    const stop = AbortSignal.any([signal, controller.signal]);
    const timer = setTimeout(() => controller.abort(), 30000);
    try {
      result = await Promise.race([
        evaluate(reviewer, request, base, payload, existing.context, risk.incomplete, stop),
        new Promise<never>((_, reject) => {
          stop.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
        }),
      ]);
    } catch {
      result = {
        decision: 'failed',
        reason: controller.signal.aborted
          ? 'shell_review_timeout'
          : signal.aborted
            ? 'shell_review_cancelled'
            : 'shell_review_unavailable',
      };
    } finally {
      clearTimeout(timer);
      controller.abort();
    }
  }
  return result;
}
