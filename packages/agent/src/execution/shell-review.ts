import type { ArtifactContentStore } from '../artifact-port';
import { type RecoveryProposal, recoveryEvidence } from '../execution-runtime/diagnosis';
import type { AuthorizationRequest, PermissionDecision, Permissions } from '../extensions';
import { semanticDigest } from '../json';
import { type ActionRisk, actionBinding, supportsAction } from '../permissions/action-risk';
import { sensitive } from '../permissions/review-material';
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
  type ReviewEvidence,
  type ReviewTrace,
} from './action-assessment';
import { applyImpact, payloadProof } from './action-proof';
import {
  adjudicateRequirements,
  requirementContract,
  requirementFacts,
} from './action-requirements';
import { scopeSchema, unpackScope, versionInstructions } from './action-scope';
import { evidenceInstructions } from './review-concise';
import { resolveConsent, userSources } from './review-consent';
import { includeDecision, readIssuingRequest } from './review-decision';
import { actionObservations, executionGuarantees, queryObservation } from './review-facts';
import { projectReviewHistory, readReviewHistory } from './review-history';
import { finalInquiryInstructions, inspectOnce, localChecks, safeImpact } from './review-inquiry';
import { observationMaterial, referenceSchema, referenceTarget } from './review-observations';
import { operationMaterial } from './review-operation';
import { sourceCatalog } from './review-source';
import { actorDomain, proposalChoice, transcript } from './review-transcript';
import {
  instructions,
  privateValue,
  readAssessment,
  recoveryInstructions,
  shellDecision,
} from './shell-assessment';
import { reviewContext, reviewLimit, selectionInstructions } from './shell-review-context';
import { taskAuthorization } from './task-authorization';

type Reviewer = NonNullable<Permissions['shellReviewer']>;
// Runs without an explicit host binding keep their admission contract.
// A Shell request never inherits tool-history or evidence settings.
function scopedReviewer(reviewer: Reviewer, action?: ActionRisk): Reviewer {
  if (!reviewer.evidenceDomains) return reviewer;
  if (!action || !reviewer.evidenceDomains.includes(action.domain))
    return { ...reviewer, actionHistory: false, evidenceDomains: undefined };
  return { ...reviewer, actionHistory: true };
}
function preview(reviewer: Reviewer, action: ActionRisk) {
  return reviewer.evidenceDomains
    ? safeImpact(reviewer.actionObservations?.get(action.fingerprint), true)
    : undefined;
}
function registered(reviewer: Reviewer, action: ActionRisk) {
  return reviewer.evidenceDomains
    ? safeImpact(reviewer.actionImpacts?.get(action.fingerprint), true)
    : undefined;
}
type Result = NonNullable<ShellReviewInput['result']>;
async function complete(
  reviewer: Reviewer,
  request: Pick<AuthorizationRequest, 'sessionId'>,
  record: Pick<ShellReviewInput, 'executionId' | 'expectedStoreId'>,
  payload: string,
  system: string,
  requestId: string,
  signal: AbortSignal,
  schema?: Record<string, Json>,
) {
  let text = '';
  let finished = false;
  let usage: { inputTokens: number | null; outputTokens: number | null } | undefined;
  const stream = reviewer.model.stream(
    {
      modelId: reviewer.modelId,
      requestId,
      ...(schema ? { responseSchema: schema } : {}),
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
  evidence?: ReviewEvidence,
  trace?: (t: ReviewTrace) => void,
): Result {
  if (action && evidence) {
    const parsed = readAssessment(text);
    return adjudicateAction(
      action,
      parsed,
      context,
      evidence,
      trace &&
        ((data) =>
          trace({ ...data, authorization: parsed.authorization, scope: parsed.scopeMatch })),
    );
  }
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
  artifacts?: ArtifactContentStore,
) {
  const action = decision.actionRisk;
  reviewer = scopedReviewer(reviewer, action);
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
  if (action && reviewer.actionImpacts && reviewer.evidenceDomains) {
    const impact = registered(reviewer, action);
    // Pin the same immutable facts for both the reservation and the stream.
    reviewer = {
      ...reviewer,
      actionImpacts: impact ? new Map([[action.fingerprint, { ...impact }]]) : undefined,
    };
  }
  const observation = action && preview(reviewer, action);
  if (observation && action)
    reviewer = { ...reviewer, actionObservations: new Map([[action.fingerprint, observation]]) };
  const inputDigest = await semanticDigest(request.input);
  const guarantees =
    action && reviewer.actionHistory
      ? executionGuarantees(action, request.input, decision.snapshot)
      : undefined;
  const binding = await semanticDigest({
    model: reviewer.binding,
    modelId: reviewer.modelId,
    instructions: action
      ? reviewer.evidenceDomains
        ? evidenceInstructions
        : actionInstructions
      : instructions,
    selectionInstructions: action ? actionSelection : selectionInstructions,
    ...(action
      ? {
          action: actionBinding(action),
          ...(reviewer.evidenceDomains
            ? {
                sourcePolicy: versionInstructions,
                requirementContract,
                structured: reviewer.model.structuredMode?.(reviewer.modelId) ?? null,
                observationSnapshot: observation ?? null,
                completion: finalInquiryInstructions,
                evidenceReview: true,
              }
            : {}),
          ...(registered(reviewer, action) ? { impact: registered(reviewer, action) } : {}),
          ...(guarantees ? { guarantees } : {}),
          ...(reviewer.actionHistory && queryObservation(action)
            ? { observation: action.observation }
            : {}),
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
    ...(action && reviewer.actionHistory
      ? {
          actionHistory: true,
          ...(reviewer.evidenceDomains ? { restoreEvidence: true, decisionContext: true } : {}),
          ...(queryObservation(action) ? { queryObservation: true } : {}),
        }
      : {}),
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
  const pending = reserveAndReview(
    store,
    reviewer,
    request,
    base,
    risk,
    signal,
    artifacts,
    guarantees,
  );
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
  artifacts?: ArtifactContentStore,
  guarantees?: ReturnType<typeof executionGuarantees>,
) {
  const { binding } = base;
  const existing = await store.shellReview(base);
  if (existing.state !== 'reserved') return { ...existing, binding };
  signal.throwIfAborted();
  if (base.actionHistory && existing.history?.length)
    existing.history = await readReviewHistory(
      existing.history,
      artifacts,
      base.expectedStoreId,
      signal,
    );
  const result = await assessShellProposal(
    reviewer,
    request,
    base.action ? { ...base, definitionId: request.definitionId, guarantees } : base,
    risk,
    existing,
    signal,
    async () => {
      const live = await store.shellReview({ ...base, lookupOnly: true });
      if (live.state !== 'pending') throw new AgentError('shell_review_target_changed');
    },
    undefined,
    undefined,
    artifacts,
  );
  const settled = await store.shellReview({ ...base, result });
  signal.throwIfAborted();
  return { ...settled, binding };
}

// The reviewer never receives a Store, tools or the main conversation.
export async function assessShellProposal(
  reviewer: Reviewer,
  request: Pick<AuthorizationRequest, 'sessionId' | 'input'>,
  base: Pick<ShellReviewInput, 'executionId' | 'expectedStoreId'> & {
    definitionId?: string;
    guarantees?: ReturnType<typeof executionGuarantees>;
  },
  risk: NonNullable<PermissionDecision['shellRisk']> | ActionRisk,
  existing: Pick<
    ShellReviewRecord,
    | 'context'
    | 'description'
    | 'earlierTurns'
    | 'history'
    | 'taskEffects'
    | 'precedingEffects'
    | 'issuing'
  >,
  signal: AbortSignal,
  revalidate?: () => Promise<void>,
  recovery?: RecoveryProposal,
  trace?: (t: ReviewTrace) => void,
  artifacts?: ArtifactContentStore,
): Promise<Result> {
  const input = request.input as Record<string, Json>;
  const current = Array.isArray(existing.context) ? existing.context : [];
  const action = 'domain' in risk ? risk : undefined;
  reviewer = scopedReviewer(reviewer, action);
  const structured = !!action && !!reviewer.evidenceDomains;
  const actor = structured && actorDomain(action);
  const impact = action && registered(reviewer, action);
  const factsFor = (facts: Json) => (structured ? requirementFacts(facts, action?.domain) : facts);
  const observation = action && preview(reviewer, action);
  const effective = action ? applyImpact(applyImpact(action, impact), observation) : undefined;
  const proposal =
    'domain' in risk
      ? {
          purpose: 'tool_action',
          ...(impact ? { registeredImpact: impact } : {}),
          context: [],
          domain: risk.domain,
          operation: risk.operation,
          target: { definitionId: base.definitionId },
          // Scope and transport flags explain routing only. Sending them as
          // effects biases the independent grade. Keep the original binding
          // and enforce the registered floor after assessment.
          ...(reviewer.actionHistory
            ? {
                riskIndicators: risk.reasons.filter(
                  (reason) => reason !== 'remote_change' && reason !== 'scope_change',
                ),
              }
            : { reasons: risk.reasons, minimumRisk: risk.floor }),
          requiresExplicitConsent: risk.explicit,
          incomplete: risk.incomplete,
          observations: reviewer.actionHistory
            ? factsFor(actionObservations(risk, request.input))
            : risk.facts,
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
      reviewer.actionHistory &&
      (sensitive(action.operation) || sensitive(basePayload.replace(/\\n/g, '\n')))) ||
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
  // The optional lookup and final assessment share the original deadline.
  let deadline: number | undefined;
  async function run(system: string, payload: string, id: string, schema?: Record<string, Json>) {
    signal.throwIfAborted();
    if (action && privateActionMaterial(payload)) throw Error('action_review_private');
    const controller = new AbortController();
    const stop = AbortSignal.any([signal, controller.signal]);
    const timer = setTimeout(
      () => {
        timedOut = true;
        controller.abort();
      },
      deadline === undefined ? 30000 : Math.max(0, deadline - Date.now()),
    );
    try {
      const response = await Promise.race([
        complete(reviewer, request, base, payload, system, id, stop, schema),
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
    const positions = action && reviewer.actionHistory ? ([] as number[]) : undefined;
    const reuse = positions && structured;
    if (reuse && !existing.issuing) throw new AgentError('action_review_context_unverifiable');
    const issuing =
      reuse && existing.issuing
        ? await readIssuingRequest(
            existing.issuing,
            existing.history ?? [],
            artifacts,
            base.expectedStoreId,
            request.sessionId,
            signal,
          )
        : undefined;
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
        if (positions) await revalidate?.();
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
      positions,
      positions && existing.history?.length ? 3072 : 0,
    );
    if (!context) return { decision: 'reject', reason: 'shell_review_context_incomplete', usage };
    const task =
      positions && action
        ? taskAuthorization(
            context,
            action,
            existing.taskEffects,
            existing.precedingEffects,
            base.guarantees,
          )
        : undefined;
    const original = positions
      ? JSON.stringify({ context, task, ...withoutContext(proposal) })
      : JSON.stringify({ ...proposal, context });
    const extra =
      positions && action
        ? projectReviewHistory(
            existing.history ?? [],
            action,
            request.input,
            context,
            positions,
            reviewLimit - original.length - 12,
          )
        : undefined;
    const proof =
      extra && action && structured
        ? payloadProof(action, request.input, existing.history ?? [], extra.history, true)
        : undefined;
    if (extra && structured) delete extra.history.verifiedContentComparisons;
    const basic = extra
      ? JSON.stringify({
          context,
          history: extra.history,
          ...(proof ? { sourceCatalog: sourceCatalog(proof) } : {}),
          task,
          ...withoutContext(proposal),
          observations: extra.observations ? factsFor(extra.observations) : proposal.observations,
        })
      : positions && existing.history?.length
        ? JSON.stringify({
            context,
            history: { omittedEvents: existing.history.length, comparisonUnavailable: true },
            task,
            ...withoutContext(proposal),
          })
        : original;
    const originalPayload =
      issuing && positions ? includeDecision(basic, issuing, positions, reviewLimit) : basic;
    const choice =
      actor && action && !extra?.link && effective?.floor !== 'critical'
        ? proposalChoice(originalPayload, action)
        : undefined;
    const sourceBinding =
      actor && action
        ? JSON.stringify([
            base.expectedStoreId,
            request.sessionId,
            base.executionId,
            action.fingerprint,
            context,
          ])
        : '';
    const { payload: observed, catalog } = actor
      ? observationMaterial(
          originalPayload,
          existing.history ?? [],
          reviewLimit - 1024,
          choice,
          sourceBinding,
        )
      : { payload: originalPayload, catalog: undefined };
    const material = actor
      ? operationMaterial(observed, reviewLimit - 1024, request.input)
      : observed;
    const sources =
      actor && action && !catalog
        ? userSources(
            context,
            sourceBinding,
            // Opaque version comparisons must not expose a discriminator
            // derived from the candidate body. Keep their existing protocol.
            !proof && (effective?.floor === 'critical' || !!action.unverifiedTargets?.length),
          )
        : new Map<string, string>();
    let payload = material;
    if (sources.size) {
      const withSources = JSON.stringify({
        ...JSON.parse(material),
        consentSources: [...sources.keys()],
      });
      if (withSources.length <= reviewLimit - 1024) payload = withSources;
      else sources.clear();
    }
    const present = (value: string) => (actor ? transcript(value, reviewLimit) : value);
    if (payload.length > reviewLimit || privateValue.test(payload))
      return { decision: 'reject', reason: 'shell_review_private_or_missing_context', usage };
    if (positions) await revalidate?.();
    const checks =
      structured && action
        ? localChecks(
            action,
            observation,
            proof,
            extra?.link,
            task,
            extra?.history.order,
            existing.history,
            context,
          )
        : {};
    if (structured && proof && checks.content) {
      // Reveal only chronology during selection, never equality to the proposed value.
      checks.content = () => {
        const ordinals = new Map<string | null, number>();
        const readSequence = proof.sources
          .filter((s) => !s.field)
          .map((s) => {
            const file = s.file ?? null;
            const ordinal = (ordinals.get(file) ?? 0) + 1;
            ordinals.set(file, ordinal);
            const at = extra?.history.order.indexOf(s.ref) ?? -1;
            return { file, ordinal, positionInHistory: at < 0 ? null : at + 1 };
          });
        return { readSequence };
      };
    }
    const offers = Object.keys(checks);
    const packet = offers.length
      ? JSON.stringify({ ...JSON.parse(payload), localChecks: offers })
      : payload;
    const offered = packet.length <= reviewLimit;
    if (structured) deadline = Date.now() + 30000;
    const mode = structured ? reviewer.model.structuredMode?.(reviewer.modelId) : undefined;
    const schema = (available: string[]) =>
      mode === 'strict-tool' || mode === 'schema'
        ? scopeSchema(
            proof,
            available,
            requirementContract,
            catalog ? referenceSchema(catalog) : undefined,
            [...sources.keys()],
          )
        : undefined;
    const instructionsForAction = () =>
      structured ? evidenceInstructions + (proof ? versionInstructions : '') : actionInstructions;
    let text = await run(
      recovery ? recoveryInstructions : action ? instructionsForAction() : instructions,
      present(offered ? packet : payload),
      requestId,
      schema(offered ? offers : []),
    );
    const unwrap = (raw: string) => JSON.stringify(unpackScope(raw));
    const finding = structured ? inspectOnce(unwrap(text), offered ? checks : {}) : undefined;
    if (finding) {
      const verified = JSON.stringify({ ...JSON.parse(payload), localFinding: finding });
      if (verified.length > reviewLimit || privateValue.test(verified))
        throw Error('invalid_review_check');
      signal.throwIfAborted();
      await revalidate?.();
      if (Date.now() >= deadline!) {
        timedOut = true;
        throw Error('review_expired');
      }
      text = await run(
        instructionsForAction() + finalInquiryInstructions,
        present(verified),
        requestId + '-finding',
        schema([]),
      );
      if (inspectOnce(unwrap(text), {})) throw Error('repeated_review_check');
      await revalidate?.();
    }
    if (structured && effective) {
      let comparison = unpackScope(text);
      if (
        actor &&
        (typeof comparison.prerequisite !== 'string' || typeof comparison.reason !== 'string')
      )
        throw Error('incomplete_authorization_review');
      let selected = false;
      let originalConsent: string | undefined;
      if (catalog) {
        const { adoption, ...review } = comparison;
        if (review.consent != null) throw Error('duplicate_consent');
        selected = referenceTarget(catalog, adoption, effective.unverifiedTargets ?? []);
        comparison = review;
      } else if (sources.size) {
        const { consentSource, ...review } = comparison;
        if (review.consent != null) throw Error('duplicate_consent');
        // Non-schema adapters can omit a null field. Missing consent
        // remains absent and cannot satisfy the critical-risk gate.
        originalConsent = resolveConsent(sources, consentSource ?? null);
        comparison = review;
      }
      const result = adjudicateRequirements(
        comparison,
        action!,
        context,
        {
          link: extra?.link,
          ...(selected ? { adoptedTarget: true } : {}),
          proof,
          enforceSource: true,
          material: true,
          structured: true,
          inspection: finding?.check,
          outstanding:
            (existing.taskEffects?.unresolved ?? 0) + (existing.precedingEffects?.unresolved ?? 0),
        },
        base.guarantees,
        impact,
        observation,
        trace,
        originalConsent,
      );
      return { ...result, usage };
    }
    return {
      ...adjudicate(
        text,
        context,
        risk.incomplete,
        !!recovery,
        effective,
        positions
          ? {
              link: extra?.link,
              outstanding:
                (existing.taskEffects?.unresolved ?? 0) +
                (existing.precedingEffects?.unresolved ?? 0),
            }
          : undefined,
        trace,
      ),
      usage,
    };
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

// Only used for the isolated non-Shell contract. Keep the proposed effects
// last without changing the serialization or bindings of earlier contracts.
function withoutContext<T extends { context: unknown }>({ context: _context, ...action }: T) {
  return action;
}
