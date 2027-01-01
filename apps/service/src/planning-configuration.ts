import { createHash } from 'node:crypto';
import { AgentError, type AgentRuntime } from '@kite-ai/agent';
import type { AuthorizationRequest, ConditionReadContext, Json } from '@kite-ai/agent/extensions';
import {
  type createPlanningValidation,
  type PlanningState,
  planningExtensionId,
} from '@kite-ai/agent/planning';
import type { CommandRecord, InteractionRecord, RunRecord } from '@kite-ai/agent/storage';
import { decisionExecution, decisionStoreId } from './permission-observation';

export type PlanningIntent = { readonly mode: 'plan' | 'revision' } | null;
const object = (value: Json | undefined): value is Record<string, Json> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const canonical = (value: Json): string => {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (object(value))
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical(value[key]!)}`)
      .join(',')}}`;
  return JSON.stringify(value);
};
export const planningSnapshotDigest = (value: Json) =>
  createHash('sha256').update(canonical(value)).digest('hex');

/** Dispatch envelopes without changing the original Command or its digest. */
export function readBusinessRunInputs(request: Json): {
  planning: PlanningIntent;
} {
  if (!object(request)) throw new AgentError('business_run_input_invalid');
  if (
    [
      'human.input',
      'human.input.decision',
      'job.report.continue',
      'job.report.qualification',
    ].includes(String(request.kind))
  )
    throw new AgentError('business_run_input_unavailable');
  const inputs = request.extensionInputs;
  if (inputs === undefined) return { planning: null };
  if (!Array.isArray(inputs)) throw new AgentError('business_run_input_invalid');
  const ids = new Set<string>();
  let planning: PlanningIntent = null;
  for (const input of inputs) {
    if (
      !object(input) ||
      Object.keys(input).sort().join(',') !== 'definitionVersion,extensionId,input' ||
      typeof input.extensionId !== 'string' ||
      input.definitionVersion !== '1' ||
      ids.has(input.extensionId)
    )
      throw new AgentError('business_run_input_unavailable');
    ids.add(input.extensionId);
    if (input.extensionId === planningExtensionId) {
      if (
        !['run.start', 'input.follow_up'].includes(String(request.kind)) ||
        !object(input.input) ||
        Object.keys(input.input).join(',') !== 'mode' ||
        (input.input.mode !== 'plan' && input.input.mode !== 'revision')
      )
        throw new AgentError('planning_run_input_invalid');
      planning = Object.freeze({ mode: input.input.mode });
    } else throw new AgentError('business_run_input_unavailable');
  }
  return { planning };
}

export function readPlanningIntent(snapshot: Json): PlanningIntent {
  if (!object(snapshot)) throw new AgentError('recovery_configuration_unavailable');
  const intent = snapshot.intent;
  if (intent === null) return null;
  if (
    !object(intent) ||
    Object.keys(intent).join(',') !== 'mode' ||
    (intent.mode !== 'plan' && intent.mode !== 'revision')
  )
    throw new AgentError('recovery_configuration_unavailable');
  return Object.freeze({ mode: intent.mode });
}

type Planning = Pick<ReturnType<typeof createPlanningValidation>, 'readPlanningState'>;
type PlanningRunIdentity = { runId: string; sessionId: string };

/** Select the latest approved document from this Session's own accepted plan reviews. */
export async function readLatestApprovedPlan(
  runtime: AgentRuntime,
  planning: Pick<ReturnType<typeof createPlanningValidation>, 'readApprovedPlanReview'>,
  sessionId: string,
  expectedStoreId: string,
  subjectId: string,
  signal: AbortSignal,
): Promise<Json | null> {
  const session = await runtime.getSession(sessionId);
  if (!session) throw new AgentError('session_not_found');
  const candidates: { interaction: InteractionRecord; version: number }[] = [];
  let afterId: string | undefined;
  do {
    signal.throwIfAborted();
    const page = await runtime.listInteractions({
      expectedStoreId,
      sessionId,
      afterId,
      kind: 'plan_review',
      state: 'answered',
      toolResultInSelection: session.contextSelectionId,
      limit: 100,
    });
    for (const interaction of page.interactions) {
      if (
        interaction.sessionId !== sessionId ||
        interaction.subjectId !== subjectId ||
        !interaction.runId ||
        !interaction.acceptedDecisionRevision ||
        interaction.answer?.kind !== 'plan_review' ||
        interaction.answer.decision !== 'approve' ||
        !object(interaction.request)
      )
        continue;
      const version = Number(interaction.request.version);
      if (Number.isSafeInteger(version) && version > 0) candidates.push({ interaction, version });
    }
    afterId = page.nextAfterId ?? undefined;
  } while (afterId);
  // Planning document versions increase across all plan IDs in this Session.
  for (const { interaction } of candidates.sort((a, b) => b.version - a.version)) {
    signal.throwIfAborted();
    const evidence = await planning.readApprovedPlanReview(
      {
        sessionId,
        getRun: (id) => runtime.getRun(id),
        getExecution: (id) => runtime.getExecution(id),
        getInteraction: (interactionId) =>
          runtime.getInteraction({ expectedStoreId, sessionId, interactionId }),
        records: {
          get: (key) =>
            runtime.readRunExtensionRecord({
              sessionId,
              runId: interaction.runId!,
              extensionId: planningExtensionId,
              key,
            }),
        },
      },
      interaction,
    );
    if (evidence) return evidence;
  }
  return null;
}

/** A report reuses its original binding only through the persisted, consumed cause. */
export async function readBoundJobReportParent(
  runtime: AgentRuntime,
  originStoreId: string,
  identity: PlanningRunIdentity,
  reportRun: Readonly<RunRecord>,
  suppliedCommand?: Readonly<CommandRecord>,
): Promise<RunRecord> {
  const unavailable = () => new AgentError('planning_run_scope_unavailable');
  const [metadata, parent, command, session] = await Promise.all([
    runtime.getMetadata(),
    runtime.getRun(identity.runId),
    runtime.getCommand(reportRun.originCommandId),
    runtime.getSession(identity.sessionId),
  ]);
  if (
    metadata.storeId !== originStoreId ||
    !parent ||
    !command ||
    !session ||
    session.deletedAt !== null ||
    parent.id === reportRun.id ||
    parent.sessionId !== identity.sessionId ||
    parent.originStoreId !== originStoreId ||
    parent.status !== 'completed' ||
    parent.isActive ||
    reportRun.sessionId !== identity.sessionId ||
    reportRun.originStoreId !== originStoreId ||
    reportRun.rootWorkCommandId !== parent.rootWorkCommandId ||
    reportRun.rootWorkSeq !== parent.rootWorkSeq ||
    planningSnapshotDigest(reportRun.configuration) !==
      planningSnapshotDigest(parent.configuration) ||
    command.kind !== 'job.report' ||
    command.status !== 'applied' ||
    command.cancelRequestedAt !== null ||
    command.sessionId !== identity.sessionId ||
    command.originStoreId !== originStoreId ||
    command.rootWorkCommandId !== parent.rootWorkCommandId ||
    command.rootWorkSeq !== parent.rootWorkSeq ||
    !object(command.request) ||
    command.request.parentRunId !== parent.id ||
    typeof command.request.executionId !== 'string' ||
    !object(command.receipt) ||
    command.receipt.runId !== reportRun.id ||
    command.receipt.executionId !== command.request.executionId ||
    (suppliedCommand &&
      planningSnapshotDigest(suppliedCommand as unknown as Json) !==
        planningSnapshotDigest(command as unknown as Json))
  )
    throw unavailable();
  const carrier = await runtime.getExecution(command.request.executionId);
  const binding = carrier?.afterTurn ?? undefined;
  if (
    carrier?.kind !== 'job' ||
    // An explicit child stop needs Core's report-cancellation proof. A known
    // deadline result can be cancelled without a carrier cancel request.
    (carrier.cancelRequestedAt !== null &&
      (carrier.status !== 'cancelled' || command.receipt.reportCancellation !== true)) ||
    carrier.originStoreId !== originStoreId ||
    carrier.sessionId !== parent.sessionId ||
    carrier.rootWorkCommandId !== parent.rootWorkCommandId ||
    carrier.rootWorkSeq !== parent.rootWorkSeq ||
    !carrier.childSessionId ||
    !carrier.childConfiguration ||
    !object(binding) ||
    binding.kind !== 'agent_completion' ||
    binding.parentRunId !== parent.id ||
    binding.sourceExecutionId !== carrier.parentExecutionId ||
    typeof binding.sourceExecutionId !== 'string' ||
    binding.contextSelectionId !== command.request.contextSelectionId ||
    planningSnapshotDigest(binding.configuration!) !==
      planningSnapshotDigest(carrier.childConfiguration as unknown as Json)
  )
    throw unavailable();
  // Both causes inherit the exact same assignment. A committed inbox receipt
  // proves a question without requiring (or fabricating) a terminal Job result.
  const messageId = command.request.blockingMessageId;
  if (typeof messageId === 'string') {
    if (
      command.id !== `question-${messageId}` ||
      command.receipt.outcome !== 'question_received' ||
      command.receipt.mode !== 'idle_new_turn' ||
      command.receipt.receivedMessageId !== `agent-mail-${messageId}` ||
      command.receipt.contextSelectionId !== reportRun.contextSelectionId ||
      command.request.contextSelectionId !== reportRun.contextSelectionId ||
      carrier.cancelRequestedAt !== null ||
      !binding.authorization
    )
      throw unavailable();
    const mail = await runtime.getCommand(messageId);
    if (
      mail?.kind !== 'agent.message' ||
      mail.status !== 'applied' ||
      mail.originStoreId !== originStoreId ||
      mail.subjectId !== command.subjectId ||
      mail.sessionId !== carrier.childSessionId ||
      mail.cancelRequestedAt !== null ||
      mail.rootWorkCommandId !== command.rootWorkCommandId ||
      mail.rootWorkSeq !== command.rootWorkSeq ||
      !object(mail.request) ||
      mail.request.stableTarget !== 'parent' ||
      mail.request.targetSessionId !== parent.sessionId ||
      mail.request.carrierExecutionId !== carrier.id ||
      mail.request.contextSelectionId !== reportRun.contextSelectionId ||
      !object(mail.receipt) ||
      mail.receipt.messageId !== messageId ||
      mail.receipt.senderOutcome !== 'succeeded'
    )
      throw unavailable();
  } else if (
    command.receipt.outcome !== 'report_started' ||
    !['succeeded', 'failed', 'cancelled'].includes(carrier.status) ||
    carrier.resultRevision !== command.request.resultRevision ||
    command.id !==
      `report-${planningSnapshotDigest([originStoreId, carrier.id, carrier.resultRevision])}` ||
    carrier.delivery !== 'consumed' ||
    carrier.resultAcceptance?.runId !== reportRun.id ||
    command.receipt.sourceId !== carrier.resultAcceptance?.sourceId ||
    command.receipt.resultRevision !== carrier.resultRevision ||
    carrier.resultAcceptance?.selectionId !== command.request.contextSelectionId
  )
    throw unavailable();
  const [source, origin, child] = await Promise.all([
    runtime.getExecution(binding.sourceExecutionId),
    runtime.getCommand(parent.originCommandId),
    runtime.getSession(carrier.childSessionId),
  ]);
  if (
    !source ||
    !origin ||
    !child ||
    source.kind !== 'tool' ||
    source.status !== 'succeeded' ||
    source.cancelRequestedAt !== null ||
    source.runId !== parent.id ||
    source.sessionId !== parent.sessionId ||
    source.originStoreId !== originStoreId ||
    source.rootWorkCommandId !== parent.rootWorkCommandId ||
    source.rootWorkSeq !== parent.rootWorkSeq ||
    source.originCommandId !== parent.originCommandId ||
    source.definitionId !== binding.definitionId ||
    source.definitionVersion !== binding.definitionVersion ||
    planningSnapshotDigest(source.input) !== binding.inputDigest ||
    origin.originStoreId !== originStoreId ||
    origin.sessionId !== parent.sessionId ||
    origin.rootWorkCommandId !== parent.rootWorkCommandId ||
    origin.rootWorkSeq !== parent.rootWorkSeq ||
    origin.subjectId !== command.subjectId ||
    origin.cancelRequestedAt !== null ||
    !['run.start', 'input.follow_up', 'child.start', 'job.report'].includes(origin.kind) ||
    child.parentSessionId !== parent.sessionId ||
    child.rootSessionId !== session.rootSessionId ||
    child.workspaceId !== session.workspaceId ||
    parent.requirements.some(
      (ref) =>
        !reportRun.requirements.some(
          (inherited) =>
            planningSnapshotDigest(inherited as unknown as Json) ===
            planningSnapshotDigest(ref as unknown as Json),
        ),
    )
  )
    throw unavailable();
  return parent;
}

export async function readPlanningPermissionState(
  runtime: AgentRuntime,
  planning: Planning,
  request: AuthorizationRequest,
  originStoreId: string,
  identity: PlanningRunIdentity,
  revisionOnly = false,
): Promise<PlanningState> {
  const [execution, storeId, boundRun] = await Promise.all([
    decisionExecution(runtime, request.executionId),
    decisionStoreId(runtime),
    runtime.getRun(identity.runId),
  ]);
  if (
    storeId !== originStoreId ||
    !boundRun ||
    boundRun.sessionId !== identity.sessionId ||
    boundRun.originStoreId !== originStoreId ||
    !execution ||
    execution.originStoreId !== originStoreId ||
    execution.sessionId !== request.sessionId ||
    execution.runId !== request.runId ||
    execution.kind !== request.kind ||
    execution.definitionId !== request.definitionId ||
    execution.definitionVersion !== request.definitionVersion
  )
    throw new AgentError('planning_run_scope_unavailable');
  // Core composes this parent's business gate into actual delegated children. Observe
  // durable causality here; a new same-Session Run cannot borrow the old plan.
  if (
    execution.rootWorkCommandId !== boundRun.rootWorkCommandId ||
    execution.rootWorkSeq !== boundRun.rootWorkSeq
  )
    throw new AgentError('planning_run_scope_unavailable');
  // The same Model response can request a revision and other calls in parallel.
  // Gate that decision even before its write_plan call registers the durable requirement.
  const decision = execution.decisionSource;
  if (
    revisionOnly &&
    execution.kind === 'tool' &&
    execution.sessionId === identity.sessionId &&
    execution.runId === identity.runId &&
    object(decision) &&
    decision.kind === 'model_decision' &&
    typeof decision.modelExecutionId === 'string' &&
    typeof decision.toolBatchSize === 'number' &&
    decision.toolBatchSize > 1
  ) {
    const model = await runtime.getExecution(decision.modelExecutionId);
    const output = model && object(model.result) ? model.result : null;
    const calls = output?.modelToolCalls ?? output?.toolCalls;
    if (
      model?.kind !== 'model' ||
      model.status !== 'succeeded' ||
      model.originStoreId !== originStoreId ||
      model.sessionId !== execution.sessionId ||
      model.runId !== execution.runId ||
      model.stepId !== execution.stepId ||
      !Array.isArray(calls)
    )
      throw new AgentError('planning_run_scope_unavailable');
    if (calls.some((call) => object(call) && call.name === 'planning.write'))
      return { status: 'pending' };
  }
  if (request.sessionId === identity.sessionId) {
    let cursor = execution;
    const seen = new Set<string>();
    while (cursor.runId !== identity.runId) {
      if (seen.has(cursor.id)) throw new AgentError('planning_run_scope_unavailable');
      seen.add(cursor.id);
      if (!cursor.parentExecutionId) {
        const reportRun = cursor.runId && (await runtime.getRun(cursor.runId));
        if (!reportRun) throw new AgentError('planning_run_scope_unavailable');
        await readBoundPlanningSuccessor(runtime, originStoreId, identity, reportRun);
        break;
      }
      const parent = await runtime.getExecution(cursor.parentExecutionId);
      if (
        !parent ||
        parent.originStoreId !== originStoreId ||
        parent.sessionId !== identity.sessionId ||
        parent.rootWorkCommandId !== boundRun.rootWorkCommandId ||
        parent.rootWorkSeq !== boundRun.rootWorkSeq
      )
        throw new AgentError('planning_run_scope_unavailable');
      cursor = parent;
    }
  } else {
    let session = await runtime.getSession(request.sessionId);
    const seen = new Set<string>();
    while (session?.id !== identity.sessionId) {
      if (
        !session ||
        session.deletedAt !== null ||
        !session.parentSessionId ||
        seen.has(session.id)
      )
        throw new AgentError('planning_run_scope_unavailable');
      seen.add(session.id);
      session = await runtime.getSession(session.parentSessionId);
    }
  }
  const read: ConditionReadContext = {
    sessionId: identity.sessionId,
    async getRun(id) {
      if (id !== identity.runId) throw new AgentError('planning_run_scope_unavailable');
      return boundRun;
    },
    async getExecution(id) {
      const actual = await runtime.getExecution(id);
      if (
        actual &&
        (actual.sessionId !== identity.sessionId || actual.originStoreId !== originStoreId)
      )
        throw new AgentError('planning_run_scope_unavailable');
      return actual;
    },
    getInteraction: (interactionId) =>
      runtime.getInteraction({
        expectedStoreId: originStoreId,
        sessionId: identity.sessionId,
        interactionId,
      }),
    records: {
      get: (key) =>
        runtime.readRunExtensionRecord({
          sessionId: identity.sessionId,
          runId: identity.runId,
          extensionId: planningExtensionId,
          key,
        }),
    },
  };
  return planning.readPlanningState(read, { runId: identity.runId, originStoreId });
}

/** Follow only sealed causal links; same-work identity alone never grants a plan. */
export async function readBoundPlanningSuccessor(
  runtime: AgentRuntime,
  originStoreId: string,
  identity: PlanningRunIdentity,
  successor: Readonly<RunRecord>,
  suppliedCommand?: Readonly<CommandRecord>,
): Promise<RunRecord> {
  const seen = new Set<string>();
  let current = successor;
  for (;;) {
    if (seen.has(current.id)) throw new AgentError('planning_run_scope_unavailable');
    seen.add(current.id);
    const command = await runtime.getCommand(current.originCommandId);
    if (
      !command ||
      (suppliedCommand &&
        current.id === successor.id &&
        planningSnapshotDigest(suppliedCommand as unknown as Json) !==
          planningSnapshotDigest(command as unknown as Json))
    )
      throw new AgentError('planning_run_scope_unavailable');
    if (
      command.kind !== 'job.report' ||
      !object(command.request) ||
      typeof command.request.parentRunId !== 'string'
    )
      throw new AgentError('planning_run_scope_unavailable');
    const parent = await readBoundJobReportParent(
      runtime,
      originStoreId,
      { runId: command.request.parentRunId, sessionId: identity.sessionId },
      current,
      command,
    );
    if (parent.id === identity.runId) return parent;
    current = parent;
  }
}
