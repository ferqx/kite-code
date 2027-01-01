import type { ArtifactContentStore } from '../artifact-port';
import { type RecoveryProposal, recoveryEvidence } from '../execution-runtime/diagnosis';
import type { AuthorizationRequest, PermissionDecision, Permissions } from '../extensions';
import { semanticDigest } from '../json';
import { type ActionRisk, actionBinding, supportsAction } from '../permissions/action-risk';
import { mcpEffectProof, mcpQueryEvidence } from '../permissions/mcp-evidence';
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
  actorDomains,
  adjudicateAction,
  privateActionMaterial,
  type ReviewEvidence,
  type ReviewTrace,
  toolReviewContract,
} from './action-assessment';
import { applyImpact, payloadProof } from './action-proof';
import {
  adjudicateRequirements,
  requirementContract,
  requirementFacts,
} from './action-requirements';
import { scopeSchema, unpackScope, versionInstructions } from './action-scope';
import { matchedBrowserMarkers } from './browser-review-markers';
import { fileWriteEvidence, priorEditInspection } from './file-write-evidence';
import { reviewArguments } from './review-arguments';
import { evidenceInstructions } from './review-concise';
import { resolveConsent, userSources } from './review-consent';
import { type ReviewDetails, reviewContextFacts, reviewHostClock } from './review-context-facts';
import { includeDecision, readIssuingRequest } from './review-decision';
import { actionObservations, executionGuarantees, queryObservation } from './review-facts';
import {
  previouslyProducedArtifact,
  projectReviewHistory,
  readReviewHistory,
} from './review-history';
import { finalInquiryInstructions, inspectOnce, localChecks, safeImpact } from './review-inquiry';
import { observationMaterial, referenceSchema, referenceTarget } from './review-observations';
import { operationMaterial } from './review-operation';
import { sourceCatalog } from './review-source';
import { proposalChoice, transcript } from './review-transcript';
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
// MCP and delegation always use session evidence. The host can include
// additional non-Shell domains without selecting a different actor policy.
function reviewInputs(reviewer: Reviewer, action?: ActionRisk) {
  const actor = !!action && actorDomains.includes(action.domain);
  const structured = actor || !!(action && reviewer.evidenceDomains?.includes(action.domain));
  return {
    actor,
    structured,
    includeHistory: structured || !!(action && reviewer.actionHistory),
    mode: structured ? reviewer.model.structuredMode?.(reviewer.modelId) : undefined,
    impact:
      structured && action
        ? safeImpact(reviewer.actionImpacts?.get(action.fingerprint))
        : undefined,
    observation:
      structured && action
        ? safeImpact(reviewer.actionObservations?.get(action.fingerprint))
        : undefined,
  };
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
  fileWriteInput?: Json,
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
      fileWriteInput,
    );
  }
  const { consent, ...assessment } = readAssessment(text, recovery);
  if (action)
    return adjudicateAction(
      action,
      { ...assessment, consent },
      context,
      undefined,
      undefined,
      fileWriteInput,
    );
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
type ReviewStore = Pick<Store, 'shellReview'>;
const activeReviews = new WeakMap<ReviewStore, Map<string, Promise<unknown>>>();

export async function reviewOperation(
  store: ReviewStore,
  reviewer: Reviewer,
  request: AuthorizationRequest,
  execution: ExecutionAdmission,
  decision: PermissionDecision,
  owner: OwnerRef,
  final: boolean,
  signal: AbortSignal,
  artifacts?: ArtifactContentStore,
  details?: ReviewDetails,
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
  // Bind and send the very same facts, including the absence of a preview.
  const inputs = reviewInputs(reviewer, action);
  const { structured, includeHistory, impact, observation, mode } = inputs;
  const query = action && includeHistory && queryObservation(action);
  const inputDigest = await semanticDigest(request.input);
  const contextFacts = reviewContextFacts(request, decision, details);
  const guarantees =
    action && includeHistory
      ? executionGuarantees(action, request.input, decision.snapshot)
      : undefined;
  const binding = await semanticDigest({
    model: reviewer.binding,
    modelId: reviewer.modelId,
    instructions: action ? (structured ? evidenceInstructions : actionInstructions) : instructions,
    selectionInstructions: action ? actionSelection : selectionInstructions,
    ...(action
      ? {
          action: actionBinding(action),
          ...(structured
            ? {
                sourcePolicy: versionInstructions,
                requirementContract,
                structured: mode ?? null,
                observationSnapshot: observation ?? null,
                completion: finalInquiryInstructions,
                evidenceReview: true,
              }
            : {}),
          ...(impact ? { impact } : {}),
          ...(guarantees ? { guarantees } : {}),
          ...(query ? { observation: action.observation } : {}),
          definition: [request.definitionId, request.definitionVersion],
        }
      : {}),
    contextFacts,
    policy: decision.revision,
    attempt: execution.attempt,
    id: execution.id,
    inputDigest,
    root: execution.rootWorkCommandId,
    session: execution.sessionId,
  });
  // Keep the review keyed to one actual operation. Never extend an approval to
  // different search text or to a different actor/impact, even under the same grant.
  const eligible =
    action?.domain === 'mcp' &&
    structured &&
    !decision.check &&
    !impact &&
    !observation &&
    !action.explicit &&
    !action.incomplete;
  const queryEvidence =
    eligible && action ? mcpQueryEvidence(decision.snapshot, action.fingerprint) : undefined;
  const effect =
    action && ['mcp', 'browser'].includes(action.domain)
      ? mcpEffectProof(decision.snapshot)
      : undefined;
  const queryReviewerDigest = queryEvidence
    ? await semanticDigest({
        model: reviewer.binding,
        modelId: reviewer.modelId,
        mode: mode ?? null,
        contract: toolReviewContract,
        contextFacts,
        inputDigest,
        definition: [request.definitionId, request.definitionVersion],
        controls: (decision.controlReads ?? []).map((read) =>
          read.kind === 'session.execution_root'
            ? { kind: read.kind, revision: read.revision }
            : { ...read },
        ),
        guarantees: guarantees ?? null,
        query: queryEvidence.common ?? null,
      })
    : undefined;
  const base: ShellReviewInput = {
    ...(effect ? { mcpEffectProof: effect } : {}),
    ...(queryEvidence ? { queryEvidence: queryEvidence.local, queryReviewerDigest } : {}),
    ...(action && (includeHistory || action.fileTarget)
      ? {
          actionHistory: true,
          ...(structured ? { restoreEvidence: true, decisionContext: true } : {}),
          ...(query ? { queryObservation: true } : {}),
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
    inputs,
    signal,
    artifacts,
    guarantees,
    contextFacts,
  );
  active.set(binding, pending);
  try {
    return await pending;
  } finally {
    active.delete(binding);
  }
}

async function reserveAndReview(
  store: ReviewStore,
  reviewer: Reviewer,
  request: AuthorizationRequest,
  base: ShellReviewInput,
  risk: NonNullable<PermissionDecision['shellRisk']> | ActionRisk,
  inputs: ReturnType<typeof reviewInputs>,
  signal: AbortSignal,
  artifacts?: ArtifactContentStore,
  guarantees?: ReturnType<typeof executionGuarantees>,
  contextFacts?: ReturnType<typeof reviewContextFacts>,
) {
  const { binding } = base;
  const existing = await store.shellReview(base);
  if (existing.state !== 'reserved') return { ...existing, binding };
  signal.throwIfAborted();
  if (inputs.includeHistory && existing.history?.length)
    existing.history = await readReviewHistory(
      existing.history,
      artifacts,
      base.expectedStoreId,
      signal,
    );
  const result = await assessShellProposal(
    reviewer,
    request,
    { ...base, definitionId: request.definitionId, guarantees, contextFacts },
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
    inputs,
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
    contextFacts?: ReturnType<typeof reviewContextFacts>;
  },
  risk: NonNullable<PermissionDecision['shellRisk']> | ActionRisk,
  existing: Pick<
    ShellReviewRecord,
    | 'context'
    | 'proposedBy'
    | 'description'
    | 'earlierTurns'
    | 'history'
    | 'precedingFileCreation'
    | 'browserMarkerDigests'
    | 'loadedSkills'
    | 'taskEffects'
    | 'precedingEffects'
    | 'issuing'
  >,
  signal: AbortSignal,
  revalidate?: () => Promise<void>,
  recovery?: RecoveryProposal,
  trace?: (t: ReviewTrace) => void,
  artifacts?: ArtifactContentStore,
  inputs = reviewInputs(reviewer, 'domain' in risk ? risk : undefined),
): Promise<Result> {
  const input = request.input as Record<string, Json>;
  const action = 'domain' in risk ? risk : undefined;
  const current = (Array.isArray(existing.context) ? existing.context : []).map((entry) => {
    if (
      action?.domain !== 'files' ||
      !entry ||
      typeof entry !== 'object' ||
      Array.isArray(entry) ||
      entry.source !== 'user' ||
      typeof entry.text !== 'string'
    )
      return entry;
    // Preserve the disclosure guard on assignments. A marked numeric model budget
    // can be represented without sending even its value or treating it as a grant.
    const text = entry.text.replace(
      /((?:模型预算|上下文预算|token budget)[^。！？\n:＝=]{0,16}[：:]?\s*)\btoken\s*[:=]\s*\d{1,6}[kKmM](?=\s|[，。,.]|$)/gu,
      '$1[numeric token budget withheld]',
    );
    return text === entry.text ? entry : { ...entry, text };
  });
  const fileWrite = action?.domain === 'files' && action.operation === 'write';
  const { actor, structured, includeHistory, impact, observation, mode } = inputs;
  const factsFor = (facts: Json) => (structured ? requirementFacts(facts) : facts);
  const effective = action ? applyImpact(applyImpact(action, impact), observation) : undefined;
  const baseProposal =
    'domain' in risk
      ? {
          purpose: 'tool_action',
          ...(actor && existing.proposedBy ? { proposedBy: existing.proposedBy } : {}),
          ...(impact ? { registeredImpact: impact } : {}),
          context: [],
          domain: risk.domain,
          operation: risk.operation,
          target: { definitionId: base.definitionId },
          // Scope and transport flags explain routing only. Sending them as
          // effects biases the independent grade. Keep the original binding
          // and enforce the registered floor after assessment.
          ...(includeHistory
            ? {
                riskIndicators: risk.reasons.filter(
                  (reason) => reason !== 'remote_change' && reason !== 'scope_change',
                ),
              }
            : { reasons: risk.reasons, minimumRisk: risk.floor }),
          requiresExplicitConsent: risk.explicit,
          incomplete: risk.incomplete,
          observations: includeHistory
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
  // Exact protected local file copies remain local comparison evidence,
  // even when their text contains no explicit confidentiality label.
  const protectedSourceHashes = new Set(
    (existing.history ?? []).flatMap((item) =>
      item.kind === 'tool' &&
      item.operation === 'files.read' &&
      item.dispatched &&
      item.status === 'succeeded'
        ? [item.contentHash, ...Object.values(item.verifiedFile?.parts ?? {})].filter(
            (hash): hash is string => typeof hash === 'string',
          )
        : [],
    ),
  );
  const argumentsMaterial = reviewArguments(request.input, protectedSourceHashes);
  // Preserve the existing review budget and room for authority records. Never
  // silently truncate a parameter or make large routine calls fail solely
  // because the additional view is too large.
  const { observations, ...head } = baseProposal;
  // Reserve room for a local clock observation in every proposal shape, even
  // when optional environment/schema material must fit a smaller budget.
  const proposalHead = { ...head, hostClock: reviewHostClock() };
  const { environment, registeredMcpTarget, ...toolMetadata } = base.contextFacts ?? {};
  const env = {
    ...(environment ? { environment } : {}),
    ...(registeredMcpTarget ? { registeredMcpTarget } : {}),
  };
  const skills =
    !action && existing.loadedSkills?.length
      ? {
          skillKnowledge: {
            trust: 'reference_only_no_additional_authority',
            entries: existing.loadedSkills,
          },
        }
      : {};
  const omittedSkills =
    'skillKnowledge' in skills ? { skillKnowledgeUnavailable: 'review_budget' } : {};
  const full = { ...proposalHead, ...base.contextFacts, ...argumentsMaterial };
  const argsUnavailable = { toolArgumentsUnavailable: 'review_budget' };
  const definitionUnavailable = Object.keys(toolMetadata).length
    ? { toolDefinitionUnavailable: 'review_budget' }
    : {};
  // Prefer the actual parameters and verified target facts over supplemental
  // metadata when they cannot all fit the existing model request budget.
  const candidates = [
    { ...full, ...skills, observations },
    { ...full, ...omittedSkills, observations },
    {
      ...proposalHead,
      ...env,
      ...argumentsMaterial,
      ...definitionUnavailable,
      ...omittedSkills,
      observations,
    },
    { ...proposalHead, ...base.contextFacts, ...argsUnavailable, ...omittedSkills, observations },
    {
      ...proposalHead,
      ...env,
      ...argsUnavailable,
      ...definitionUnavailable,
      ...omittedSkills,
      observations,
    },
    {
      ...proposalHead,
      ...argsUnavailable,
      ...definitionUnavailable,
      ...omittedSkills,
      observations,
    },
  ];
  const room = reviewLimit - JSON.stringify(current).length - 3072;
  const proposal =
    candidates.find((value) => JSON.stringify(value).length <= room) ?? candidates.at(-1)!;
  const basePayload = JSON.stringify(proposal);
  if (
    basePayload.length > reviewLimit ||
    (action &&
      includeHistory &&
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
    const positions = includeHistory ? ([] as number[]) : undefined;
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
    // File comparisons are added after selecting the actual user entries.
    // Give them room in long conversations without enabling the extended
    // transcript protocol or displacing a mandatory instruction.
    const selectionPositions = positions ?? (fileWrite ? [] : undefined);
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
        if (selectionPositions) await revalidate?.();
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
      selectionPositions,
      fileWrite || (positions && existing.history?.length) ? 3072 : 0,
    );
    if (!context) return { decision: 'reject', reason: 'shell_review_context_incomplete', usage };
    // History selection may itself take time. Observe again for the actual
    // action appraisal; do not bind this transient fact into review identity.
    proposal.hostClock = reviewHostClock();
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
    const pageMarkers =
      action?.domain === 'browser'
        ? matchedBrowserMarkers(existing.browserMarkerDigests, context)
        : undefined;
    const withPageMarkers = (value: Json) =>
      pageMarkers && value && typeof value === 'object' && !Array.isArray(value)
        ? { ...value, verifiedPageMarkers: pageMarkers }
        : value;
    if (
      action?.domain === 'browser' ||
      (action?.domain === 'computer' &&
        action.operation === 'click' &&
        (input?.formComparison || input?.previousRow))
    )
      proposal.observations = withPageMarkers(
        factsFor(actionObservations(action, request.input, context)),
      );
    const evidence =
      action && fileWriteEvidence(action, request.input, context, existing.history ?? []);
    const artifactVerification =
      action &&
      previouslyProducedArtifact(action, existing.history ?? [], existing.precedingFileCreation);
    const withArtifactVerification = <T extends Json | undefined>(observations: T): T =>
      artifactVerification &&
      observations &&
      typeof observations === 'object' &&
      !Array.isArray(observations)
        ? { ...observations, ...artifactVerification }
        : observations;
    proposal.observations = withArtifactVerification(proposal.observations);
    const inspection = action && priorEditInspection(action, existing.history ?? []);
    if (
      inspection &&
      proposal.observations &&
      typeof proposal.observations === 'object' &&
      !Array.isArray(proposal.observations)
    )
      Object.assign(proposal.observations, inspection);
    if (
      evidence &&
      proposal.observations &&
      typeof proposal.observations === 'object' &&
      !Array.isArray(proposal.observations)
    ) {
      proposal.observations = withFileEvidence(proposal.observations, evidence);
    }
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
    if (
      evidence &&
      extra?.observations &&
      typeof extra.observations === 'object' &&
      !Array.isArray(extra.observations)
    )
      extra.observations = withFileEvidence(extra.observations, evidence);
    if (extra) extra.observations = withArtifactVerification(extra.observations);
    const proof =
      extra && action && structured
        ? payloadProof(action, request.input, existing.history ?? [], extra.history)
        : undefined;
    if (extra && structured) delete extra.history.verifiedContentComparisons;
    const basic = extra
      ? JSON.stringify({
          context,
          history: extra.history,
          ...(proof ? { sourceCatalog: sourceCatalog(proof) } : {}),
          task,
          ...withoutContext(proposal),
          observations: extra.observations
            ? withPageMarkers(factsFor(extra.observations))
            : proposal.observations,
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
          )
        : {};
    const offers = Object.keys(checks);
    const packet = offers.length
      ? JSON.stringify({ ...JSON.parse(payload), localChecks: offers })
      : payload;
    const offered = packet.length <= reviewLimit;
    if (structured) deadline = Date.now() + 30000;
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
    const text = await run(
      recovery ? recoveryInstructions : action ? instructionsForAction() : instructions,
      present(offered ? packet : payload),
      requestId,
      schema(offered ? offers : []),
    );
    let comparison = structured ? unpackScope(text) : undefined;
    const finding = comparison && inspectOnce(comparison, offered ? checks : {});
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
      const answer = await run(
        instructionsForAction() + finalInquiryInstructions,
        present(verified),
        requestId + '-finding',
        schema([]),
      );
      comparison = unpackScope(answer);
      if (Object.hasOwn(comparison, 'inspect')) throw Error('repeated_review_check');
      await revalidate?.();
    }
    if (comparison && effective) {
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
        fileWrite ? request.input : undefined,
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

// Keep the proposed effects last in evidence review. Preserve other
// domains' serialization and approval bindings.
function withoutContext<T extends { context: unknown }>({ context: _context, ...action }: T) {
  return action;
}

// A quote-only check is inapplicable to an unquoted line block. Keep the
// original policy facts intact for adjudication, including the verbatim veto.
function withFileEvidence(
  facts: Record<string, Json>,
  evidence: NonNullable<ReturnType<typeof fileWriteEvidence>>,
): Record<string, Json> {
  const result: Record<string, Json> = { ...facts, ...evidence };
  if (
    evidence.userTextComparisons?.some(
      (match) =>
        match &&
        typeof match === 'object' &&
        !Array.isArray(match) &&
        match.encoding === 'line_block',
    )
  ) {
    result.comparedProposal = 'entire_file_including_line_endings';
    if (result.matchesQuotedUserText === false) delete result.matchesQuotedUserText;
  }
  return result;
}
