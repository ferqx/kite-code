import { createHash, type Hash } from 'node:crypto';
import { canonicalJson } from '../../json';
import {
  contextRefreshCancellation,
  isOrdinaryContextRefreshRequest,
  matchesModelRequestIdentity,
} from '../../model-request-identity';
import { AgentError, type InteractionAnswer, type InteractionRecord, type Json } from '../types';
import { validateAgentSource } from './agent-input-operations';
import { isSettledAsyncQuestion } from './async-questions';
import { assertApprovalRequest, interactionRecord } from './interaction-operations';
import type { SqliteOperations } from './operations';
import { hash } from './operations/contracts';
import { restoreRequests } from './request-bodies';
import { familyAnswerSources, familyCommandId } from './task-read-group';

export type AuditRow = Record<string, string | number | bigint | null>;
export const auditJsonRow = (row: AuditRow): Json =>
  Object.fromEntries(
    Object.entries(row).map(([key, value]) => [
      key,
      typeof value === 'bigint' ? String(value) : value,
    ]),
  );
const parse = (value: AuditRow[string] | undefined): Record<string, Json> | null => {
  try {
    return value == null ? null : JSON.parse(String(value));
  } catch (error) {
    if (error instanceof SyntaxError) throw new AgentError('run_resume_checkpoint_unavailable');
    throw error;
  }
};

export function assertEffectFreeModel(db: SqliteOperations, execution: AuditRow): void {
  const source = parse(execution.decision_source_json);
  const command = db.row('SELECT * FROM command WHERE id=?', execution.origin_command_id!);
  const carrier = command && db.childCarrier(command, String(execution.run_id));
  if (
    execution.kind !== 'model' ||
    execution.parent_execution_id !== (carrier?.id ?? null) ||
    execution.cancel_requested ||
    !source ||
    !matchesModelRequestIdentity(source, execution.id) ||
    // With an admitted server-side search the provider may have searched before the first byte.
    // Only an explicit proof of safe failure can retire a dispatched browser-search attempt.
    (source.nativeWebSearch !== undefined &&
      (execution.dispatched === 1n || execution.dispatched === 1) &&
      parse(execution.result_json)?.nativeSearchRetrySafety !== 'safe') ||
    db.row(
      `SELECT id FROM execution WHERE session_id=? AND kind IN('tool','job') AND step_id=?
       UNION ALL SELECT id FROM execution WHERE session_id=? AND kind IN('tool','job') AND parent_execution_id=?
       UNION ALL SELECT id FROM execution WHERE session_id=? AND kind IN('tool','job') AND json_extract(CASE WHEN json_valid(decision_source_json) THEN decision_source_json ELSE '{}' END,'$.modelExecutionId')=? LIMIT 1`,
      execution.session_id!,
      execution.step_id!,
      execution.session_id!,
      execution.id!,
      execution.session_id!,
      execution.id!,
    )
  )
    throw new AgentError('run_resume_checkpoint_unavailable');
}

export function contextRefreshSeal(execution: AuditRow): string {
  return createHash('sha256')
    .update(
      canonicalJson([execution.intent_json as string, execution.decision_source_json as string]),
    )
    .digest('hex');
}

export function matchesContextRefreshResume(
  db: SqliteOperations,
  e: AuditRow,
  resumeId: string,
): boolean {
  const resume = db.row(
    "SELECT * FROM command WHERE id=? AND kind='run.resume' AND status='applied'",
    resumeId,
  );
  const original = db.row('SELECT subject_id FROM command WHERE id=?', e.origin_command_id!);
  const lease = parse(resume?.run_resume_lease_json);
  const receipt = parse(resume?.receipt_json);
  return (
    !!resume &&
    !!original &&
    resume.session_id === e.session_id &&
    resume.origin_store_id === e.origin_store_id &&
    resume.subject_id === original.subject_id &&
    lease?.kind === 'run_resume' &&
    lease.commandId === resumeId &&
    lease.runId === e.run_id &&
    lease.sessionId === e.session_id &&
    lease.generation === String(e.owner_generation) &&
    receipt?.outcome === 'run_resumed' &&
    receipt.boundary === 'before_model_dispatch' &&
    receipt.runId === e.run_id &&
    receipt.originalCommandId === e.origin_command_id
  );
}

function assertContextRefreshCancellation(db: SqliteOperations, e: AuditRow): void {
  const source = parse(e.decision_source_json);
  const result = parse(e.result_json);
  const details = result?.details as Record<string, Json> | undefined;
  const session = db.row('SELECT parent_id FROM session WHERE id=?', e.session_id!);
  if (
    e.state !== 'cancelled' ||
    Number(e.dispatched) !== 0 ||
    e.parent_execution_id !== null ||
    session?.parent_id !== null ||
    !source ||
    !isOrdinaryContextRefreshRequest(source, e.id) ||
    result?.outcome !== 'cancelled' ||
    result.content !== contextRefreshCancellation ||
    details?.code !== contextRefreshCancellation ||
    details.adapterAttempted !== false ||
    details.requestSeal !== contextRefreshSeal(e) ||
    typeof details.resumeCommandId !== 'string' ||
    !matchesContextRefreshResume(db, e, details.resumeCommandId)
  )
    throw new AgentError('run_resume_checkpoint_unavailable');
  assertEffectFreeModel(db, e);
  const successor = db.row(
    `SELECT id,session_id,origin_store_id,root_work_command_id,root_work_seq,decision_source_json
    FROM execution WHERE run_id=? AND kind='model'
    AND rowid>(SELECT rowid FROM execution WHERE id=?) ORDER BY rowid LIMIT 1`,
    e.run_id!,
    e.id!,
  );
  if (successor) {
    const next = parse(successor.decision_source_json);
    if (
      !next ||
      next.contextRefreshOf !== e.id ||
      !isOrdinaryContextRefreshRequest(next, successor.id) ||
      successor.session_id !== e.session_id ||
      successor.origin_store_id !== e.origin_store_id ||
      successor.root_work_command_id !== e.root_work_command_id ||
      successor.root_work_seq !== e.root_work_seq ||
      canonicalJson(next.executionRoot ?? null) !== canonicalJson(source.executionRoot ?? null)
    )
      throw new AgentError('run_resume_checkpoint_unavailable');
  }
}

export function assertContextRefreshPlan(
  db: SqliteOperations,
  runId: string,
  executionId: string,
  value: Json,
): void {
  const source = value as Record<string, Json> | null;
  const tail = db.row(
    "SELECT id,state,CASE WHEN state='cancelled' THEN json_extract(result_json,'$.content') END AS cancellation FROM execution WHERE run_id=? AND kind='model' ORDER BY rowid DESC LIMIT 1",
    runId,
  );
  const awaitingReplacement = tail?.cancellation === contextRefreshCancellation;
  if (!awaitingReplacement && source?.contextRefreshOf === undefined) return;
  const previous = awaitingReplacement
    ? db.row('SELECT * FROM execution WHERE id=?', tail.id!)
    : undefined;
  if (
    !previous ||
    !source ||
    source.contextRefreshOf !== previous.id ||
    !isOrdinaryContextRefreshRequest(source, executionId) ||
    canonicalJson(source.executionRoot ?? null) !==
      canonicalJson(parse(previous.decision_source_json)?.executionRoot ?? null)
  )
    throw new AgentError('run_resume_checkpoint_changed');
  assertContextRefreshCancellation(db, previous);
}

/** Only a proven applied steer can retire this exact, never-dispatched Model. */
function assertSupersededModel(db: SqliteOperations, execution: AuditRow): void {
  const result = parse(execution.result_json);
  const details = result?.details as Record<string, Json> | undefined;
  const input =
    typeof details?.inputCommandId === 'string'
      ? db.row('SELECT * FROM command WHERE id=?', details.inputCommandId)
      : undefined;
  const run = db.row('SELECT * FROM run WHERE id=?', execution.run_id!);
  const origin = run && db.row('SELECT * FROM command WHERE id=?', run.origin_command_id!);
  const request = input && parse(input.request_json);
  const receipt = input && parse(input.receipt_json);
  const message =
    typeof receipt?.messageId === 'string'
      ? db.row('SELECT * FROM message WHERE id=?', receipt.messageId)
      : undefined;
  const body = message && parse(message.source_json);
  if (
    (execution.dispatched !== 0n && execution.dispatched !== 0) ||
    result?.outcome !== 'cancelled' ||
    result.content !== 'superseded_by_user_input' ||
    details?.code !== 'superseded_by_user_input' ||
    details.adapterAttempted !== false ||
    !input ||
    input.kind !== 'input.steer' ||
    input.status !== 'applied' ||
    (input.agent_source_execution_id === null) !== (input.agent_carrier_execution_id === null) ||
    input.session_id !== execution.session_id ||
    input.origin_store_id !== execution.origin_store_id ||
    input.root_work_command_id !== execution.root_work_command_id ||
    String(input.root_work_seq) !== String(execution.root_work_seq) ||
    input.input_target_run_id !== execution.run_id ||
    !origin ||
    input.subject_id !== origin.subject_id ||
    run?.session_id !== execution.session_id ||
    run.origin_command_id !== execution.origin_command_id ||
    input.input_context_selection_id !== run.context_selection_id ||
    request?.kind !== 'input.steer' ||
    request.targetRunId !== execution.run_id ||
    request.contextSelectionId !== input.input_context_selection_id ||
    createHash('sha256').update(canonicalJson(request)).digest('hex') !== input.request_digest ||
    receipt?.outcome !== 'input_applied' ||
    receipt.runId !== execution.run_id ||
    receipt.contextSelectionId !== input.input_context_selection_id ||
    !Array.isArray(receipt.supersededExecutionIds) ||
    !receipt.supersededExecutionIds.includes(String(execution.id)) ||
    !message ||
    message.session_id !== execution.session_id ||
    message.run_id !== execution.run_id ||
    message.role !== 'user' ||
    message.status !== 'complete' ||
    !body ||
    body.originCommandId !== input.id ||
    body.inputKind !== 'input.steer' ||
    body.contextSelectionId !== input.input_context_selection_id ||
    !Array.isArray(body.sourceIds) ||
    body.sourceIds.length !== 1 ||
    body.sourceIds[0] !== input.id ||
    body.content !== request.content ||
    canonicalJson(body.images ?? null) !== canonicalJson(request.images ?? null) ||
    canonicalJson(body.files ?? null) !== canonicalJson(request.files ?? null)
  )
    throw new AgentError('run_resume_checkpoint_unavailable');
  const session = db.row('SELECT * FROM session WHERE id=?', execution.session_id!);
  if (!session) throw new AgentError('run_resume_checkpoint_unavailable');
  if (session.parent_id !== null) {
    const source = db.row('SELECT * FROM execution WHERE id=?', input.agent_source_execution_id!);
    const carrier = db.childCarrier(origin, String(execution.run_id));
    const envelope = typeof request.content === 'string' ? parse(request.content) : null;
    if (
      source?.kind !== 'tool' ||
      (source.dispatched !== 1n && source.dispatched !== 1) ||
      source.session_id !== session.parent_id ||
      !carrier ||
      carrier.id !== input.agent_carrier_execution_id ||
      envelope?.kind !== 'agent_message' ||
      envelope.sourceSessionId !== source.session_id ||
      envelope.sourceExecutionId !== source.id ||
      envelope.carrierExecutionId !== carrier.id ||
      typeof envelope.content !== 'string'
    )
      throw new AgentError('run_resume_checkpoint_unavailable');
  } else if (input.agent_source_execution_id !== null) {
    throw new AgentError('run_resume_checkpoint_unavailable');
  }
  validateAgentSource(db, input);
  assertEffectFreeModel(db, execution);
}

/** The same semantic checks run when a row changes and during recovery validation. */
export function assertHistoricalExecution(
  db: SqliteOperations,
  e: AuditRow,
  storeId: string,
  rootId: string,
): void {
  if (e.origin_store_id !== storeId) throw new AgentError('operation_unverifiable');
  // Preserve the full audit's syntax validation without trusting a preview or
  // turning a malformed historical source into an untracked eligible record.
  parse(e.decision_source_json);
  if (rootId !== e.root_session_id) throw new AgentError('operation_unverifiable');
  if (e.state === 'outcome_unknown') throw new AgentError('run_resume_checkpoint_unavailable');
  if (e.kind === 'tool' && ['succeeded', 'failed', 'cancelled'].includes(String(e.state))) {
    const result = parse(e.result_json);
    if (!result || result.outcome !== e.state || typeof result.content !== 'string')
      throw new AgentError('run_resume_checkpoint_unavailable');
  }
  if (e.kind !== 'model' || ['planned', 'dispatching', 'running'].includes(String(e.state))) return;
  const result = parse(e.result_json);
  if (e.state === 'cancelled') {
    if (result?.content === contextRefreshCancellation) assertContextRefreshCancellation(db, e);
    else assertSupersededModel(db, e);
  } else if (e.state === 'failed') {
    if (result?.incomplete !== true || typeof result.content !== 'string')
      throw new AgentError('run_resume_checkpoint_unavailable');
    assertEffectFreeModel(db, e);
  } else if (
    e.state !== 'succeeded' ||
    !result ||
    typeof result.content !== 'string' ||
    !['stop', 'tool_calls', 'length'].includes(String(result.finishReason)) ||
    !Array.isArray(result.toolCalls) ||
    (result.finishReason === 'length' && result.toolCalls.length !== 0) ||
    (result.modelOutput && !(result.modelOutput as Record<string, Json>).complete)
  )
    throw new AgentError('run_resume_checkpoint_unavailable');
}

// An answer stays in the ledger after its Tool settles. It is historical
// evidence, never a decision the resumed Tool can consume again.
function settledToolApproval(i: AuditRow, e: AuditRow, answer: InteractionAnswer) {
  if (
    answer.kind !== 'approval' ||
    e.kind !== 'tool' ||
    !['succeeded', 'failed', 'cancelled'].includes(String(e.state))
  )
    return false;
  const result = parse(e.result_json);
  if (!result || result.outcome !== e.state) return false;
  const accepted = i.accepted_decision_revision === i.revision;
  if (e.dispatched) {
    const dispatch = parse(e.dispatch_authorization_json);
    if (
      !accepted ||
      answer.decision !== 'approve' ||
      dispatch?.authority !== 'host' ||
      dispatch.allowed !== true ||
      dispatch.interactionId !== i.id ||
      dispatch.decisionRevision !== String(i.revision) ||
      dispatch.revision !== i.policy_revision ||
      dispatch.definitionVersion !== i.definition_version ||
      dispatch.inputDigest !== i.input_digest
    )
      return false;
  } else {
    // A denial terminates the Tool before acceptInteractionDecision. An
    // approved Tool may also be cancelled while still waiting for a resource.
    const details = result.details;
    if (
      e.dispatch_authorization_json !== null ||
      !details ||
      typeof details !== 'object' ||
      Array.isArray(details) ||
      details.dispatchCommitted !== false ||
      details.adapterAttempted !== false
    )
      return false;
    if (answer.decision === 'deny') {
      if (e.state !== 'failed' || details.code !== 'approval_denied') return false;
    } else if (!accepted || answer.decision !== 'approve' || e.state === 'succeeded') return false;
  }
  return true;
}

// Keep the interaction row intact for its certificate and the full audit.
// Join only the execution fields needed for approvals and async questions.
const executionColumns = [
  'id',
  'kind',
  'state',
  'session_id',
  'root_session_id',
  'run_id',
  'origin_store_id',
  'root_work_command_id',
  'root_work_seq',
  'attempt',
  'adapter_id',
  'definition_version',
  'intent_json',
  'decision_source_json',
  'dispatched',
  'result_json',
  'interaction_binding_json',
  'dispatch_authorization_json',
  'cancel_requested',
];
type AnswerProof = {
  receipt: string;
  commandId: string | undefined;
  onceId: string | undefined;
  matched: boolean;
};

export function auditInteractions(
  db: SqliteOperations,
  run: AuditRow,
  rootId: string,
  subjectId: string,
  fullAudit: Hash | null,
  reconciledCards?: ReadonlyMap<string, string>,
) {
  const certified = !fullAudit;
  const auditJoin = certified
    ? `LEFT JOIN recovery_audit_record a ON a.run_id=i.run_id AND a.kind='interaction' AND a.record_id=i.id`
    : '';
  const interactions = db.db.query<Record<string, AuditRow[string] | Uint8Array>, [string]>(
    `SELECT i.*, b.digest, b.raw_bytes, b.content, ${executionColumns.map((name) => `e.${name} AS e_${name}`).join(',')}
       ${certified ? ', a.issue, a.row_digest' : ''}
     FROM interaction i
     LEFT JOIN execution e ON e.id=i.execution_id AND e.session_id=i.session_id AND e.run_id=i.run_id
     LEFT JOIN request_link l ON l.execution_id=e.id AND i.kind='approval'
     LEFT JOIN history_body b ON b.digest=l.digest
     ${auditJoin}
     WHERE i.run_id=? ${certified ? "AND i.state IN('pending','answered')" : 'ORDER BY i.id'}`,
  );
  (
    interactions as typeof interactions & { safeIntegers(value: boolean): typeof interactions }
  ).safeIntegers(true);
  const active: InteractionRecord[] = [];
  const required = new Map<string, AnswerProof>();
  let first = true;
  for (const { issue, row_digest, content, digest, raw_bytes, ...columns } of interactions.iterate(
    String(run.id),
  )) {
    const i = columns as AuditRow;
    const e: AuditRow = {};
    for (const name of executionColumns) {
      const field = `e_${name}`;
      e[name] = i[field]!;
      delete i[field];
    }
    if (fullAudit) {
      if (!first) fullAudit.update(',');
      first = false;
      fullAudit.update(canonicalJson(auditJsonRow(i)));
    }
    if (i.state === 'cancelled') continue;
    if (
      !e.id ||
      i.session_id !== run.session_id ||
      i.presentation_session_id !== rootId ||
      i.origin_store_id !== run.origin_store_id ||
      e.origin_store_id !== run.origin_store_id ||
      e.root_session_id !== rootId ||
      e.root_work_command_id !== run.root_work_command_id ||
      e.root_work_seq !== run.root_work_seq ||
      i.subject_id !== subjectId ||
      i.attempt !== e.attempt ||
      (row_digest != null &&
        (reconciledCards?.get(String(i.id)) ?? hash(auditJsonRow(i))) !== row_digest)
    )
      throw new AgentError('run_resume_checkpoint_unavailable');
    const frontier = e.state === 'planned' || isSettledAsyncQuestion(db, i, e);
    // A recorded failure cannot be used to resume a live interaction.
    if (issue != null && (issue !== 'run_resume_checkpoint_unavailable' || frontier))
      throw new AgentError(String(issue));
    if (i.kind !== 'approval') {
      if (!frontier) throw new AgentError('run_resume_checkpoint_unavailable');
      if (i.accepted_decision_revision === null) active.push(interactionRecord(i));
      continue;
    }
    restoreRequests(
      db.db,
      e,
      content instanceof Uint8Array
        ? { digest: String(digest), raw_bytes: Number(raw_bytes), content }
        : null,
    );
    const { card, commandId, onceId } = assertApprovalRequest(i, e);
    if (!frontier && (!card.answer || !settledToolApproval(i, e, card.answer)))
      throw new AgentError('run_resume_checkpoint_unavailable');
    if (card.answer) {
      const request = hash({
        kind: 'interaction.answer',
        interactionId: card.id,
        expectedRevision: String(BigInt(card.revision) - 1n),
        answer: card.answer as unknown as Json,
      });
      required.set(request, {
        commandId,
        onceId,
        matched: false,
        receipt: canonicalJson({
          interactionId: card.id,
          decisionRevision: card.revision,
          outcome: 'answer_saved',
          cancelled: false,
        }),
      });
    }
    if (frontier && card.acceptedDecisionRevision === null) active.push(card);
  }
  if (required.size) assertAnswerCommands(db, run, rootId, subjectId, required);
  if (certified) active.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return active;
}

function assertAnswerCommands(
  db: SqliteOperations,
  run: AuditRow,
  rootId: string,
  subjectId: string,
  required: Map<string, AnswerProof>,
) {
  // Commands are outside the certificate. Match the original work
  // once by digest. Retries cannot satisfy a different card's proof.
  const answers = db.db.query<AuditRow, [string, string, string, bigint, string]>(
    `SELECT id, request_digest, request_json, receipt_json FROM command
     WHERE origin_store_id=? AND root_work_command_id=? AND session_id=? AND root_work_seq=?
       AND subject_id=? AND kind='interaction.answer' AND status='applied' AND cancelled=0`,
  );
  let sources: string[] | undefined;
  for (const row of answers.iterate(
    String(run.origin_store_id),
    String(run.root_work_command_id),
    rootId,
    BigInt(run.root_work_seq!),
    subjectId,
  )) {
    const key = String(row.request_digest);
    const proof = required.get(key);
    if (
      !proof ||
      proof.receipt !== row.receipt_json ||
      (proof.commandId && proof.commandId !== row.id) ||
      createHash('sha256').update(String(row.request_json)).digest('hex') !== key
    )
      continue;
    // Client IDs are opaque. Only an exact source marker + target match
    // proves that a purported manual answer lost its grant reference.
    const once = proof.onceId;
    if (once && String(row.id).startsWith('family-')) {
      sources ??= familyAnswerSources(db, String(run.origin_store_id), subjectId, rootId);
      if (sources.some((source) => familyCommandId(source, once) === row.id))
        throw new AgentError('run_resume_checkpoint_unavailable');
    }
    proof.matched = true;
  }
  for (const proof of required.values())
    if (!proof.matched) throw new AgentError('run_resume_checkpoint_unavailable');
}
