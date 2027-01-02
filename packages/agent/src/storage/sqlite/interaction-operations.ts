import Ajv from 'ajv';
import { and, eq, or } from 'drizzle-orm';
import { executionConfirmationBinding } from '../../execution-confirmation';
import { recoveryApproval } from '../../execution-runtime/recovery-approval';
import { canonicalJson } from '../../json';
import { selectedApprovalOption } from '../../permission-grants';
import type { DispatchInput, OwnedWrite, Store } from '../port';
import {
  AgentError,
  type InteractionAnswer,
  type InteractionRecord,
  type Json,
  type RequirementRef,
} from '../types';
import {
  assertAsyncQuestionOrigin,
  isAsyncQuestionPolicy,
  isIndividualQuestionRequest,
  queueSessionQuestionReply,
  sessionQuestionPolicyRevision,
} from './async-questions';
import { requestCancellation } from './cancel-operations';
import { filter, selected } from './context-ranges';
import { executionBehaviorManifest } from './execution-behavior-manifest';
import { verifyHostControlReads } from './host-control-dispatch';
import type { SqliteOperations } from './operations';
import { hash as digest } from './operations/contracts';
import { revokePermissionGrant, savePermissionGrant } from './permission-grants';
import { drizzle } from './queries';
import { interactions } from './schema';
import {
  derivedAnswer,
  familyCard,
  familyMatch,
  markFamilyAnswer,
  originalApprovalRequest,
  queuedFamilyAnswer,
  readGroupAnswer,
  verifySessionConsent,
  withSessionAudience,
} from './task-read-group';

type Row = Record<string, string | number | bigint | null | undefined>;
const maxPendingInteractions = 64;
const decode = <T>(value: Row[string]): T => JSON.parse(String(value)) as T;
function record(row: Row): InteractionRecord {
  return {
    ...(row.information_permission_json
      ? {
          informationPermission: decode<import('../types').InformationPermissionStamp>(
            row.information_permission_json,
          ),
        }
      : {}),
    id: String(row.id),
    originStoreId: String(row.origin_store_id),
    sessionId: String(row.session_id),
    runId: row.run_id === null ? null : String(row.run_id),
    executionId: String(row.execution_id),
    attempt: Number(row.attempt),
    presentationSessionId: String(row.presentation_session_id),
    ancestry: decode(row.ancestry_json),
    subjectId: String(row.subject_id),
    kind: row.kind as InteractionRecord['kind'],
    definitionId: String(row.definition_id),
    definitionVersion: String(row.definition_version),
    inputDigest: String(row.input_digest),
    policyRevision: String(row.policy_revision),
    requiredRefs: decode(row.required_refs_json),
    source: decode(row.source_json),
    request: decode(row.request_json),
    answer: row.answer_json === null ? null : decode(row.answer_json),
    revision: String(row.revision),
    acceptedDecisionRevision:
      row.accepted_decision_revision === null ? null : String(row.accepted_decision_revision),
    state: row.state as InteractionRecord['state'],
  };
}

export { record as interactionRecord };

function interactionRequestDigest(
  input: Omit<Parameters<Store['requestInteraction']>[0], keyof OwnedWrite | 'interactionId'>,
) {
  return digest({
    executionId: input.executionId,
    attempt: input.attempt,
    kind: input.kind,
    definitionId: input.definitionId,
    definitionVersion: input.definitionVersion,
    inputDigest: input.inputDigest,
    policyRevision: input.policyRevision,
    requiredRefs: input.requiredRefs as unknown as Json,
    source: input.source,
    request: input.request,
    ...(input.informationPermission
      ? { informationPermission: input.informationPermission as unknown as Json }
      : {}),
  });
}

export function assertApprovalRequest(row: Row, execution: Row) {
  try {
    const card = record(row);
    binding(execution, card);
    if (
      row.information_permission_json !== null ||
      row.source_json !== execution.decision_source_json ||
      execution.interaction_binding_json !==
        canonicalJson({
          interactionId: card.id,
          decisionRevision: card.acceptedDecisionRevision,
        }) ||
      (card.acceptedDecisionRevision !== null && card.acceptedDecisionRevision !== card.revision)
    )
      throw new AgentError('interaction_binding_changed');
    if (card.state === 'pending') {
      if (
        row.answer_json !== null ||
        card.acceptedDecisionRevision !== null ||
        card.revision !== '1'
      )
        throw new AgentError('interaction_answer_invalid');
    } else {
      if (!card.answer || decimal(card.revision) < 2n)
        throw new AgentError('interaction_answer_invalid');
      answer('approval', card.answer, card.request);
    }
    const { request, commandId, onceId } = originalApprovalRequest(card, execution);
    if (interactionRequestDigest({ ...card, request }) !== row.request_digest)
      throw new AgentError('interaction_binding_changed');
    return { card, commandId, onceId };
  } catch (error) {
    if (error instanceof AgentError || error instanceof SyntaxError)
      throw new AgentError('run_resume_checkpoint_unavailable');
    throw error;
  }
}

function decimal(value: string): bigint {
  if (!/^(0|[1-9][0-9]*)$/.test(value) || BigInt(value) > 9223372036854775807n)
    throw new AgentError('invalid_revision');
  return BigInt(value);
}
function bounded(value: Json, bytes = 32768): void {
  if (Buffer.byteLength(canonicalJson(value)) > bytes)
    throw new AgentError('interaction_too_large');
  let nodes = 0;
  const visit = (v: Json, depth: number) => {
    if (++nodes > 2048 || depth > 16) throw new AgentError('interaction_too_complex');
    if (v && typeof v === 'object') for (const child of Object.values(v)) visit(child, depth + 1);
  };
  visit(value, 0);
}
function schema(value: Json): ReturnType<Ajv['compile']> {
  const keywords = new Set([
    'type',
    'properties',
    'required',
    'additionalProperties',
    'items',
    'enum',
    'const',
    'oneOf',
    'anyOf',
    'minLength',
    'maxLength',
    'pattern',
    'minimum',
    'maximum',
    'minItems',
    'maxItems',
    'uniqueItems',
    'description',
    'title',
  ]);
  let count = 0;
  const walk = (v: Json, depth: number) => {
    if (!v || typeof v !== 'object' || Array.isArray(v) || ++count > 256 || depth > 12)
      throw new AgentError('question_schema_invalid');
    for (const [key, child] of Object.entries(v)) {
      if (!keywords.has(key)) throw new AgentError('question_schema_invalid');
      // Permit only the bounded, linear nonblank string constraint.
      if (key === 'pattern' && child !== '\\S') throw new AgentError('question_schema_invalid');
      if (key === 'uniqueItems') {
        const items = v.items;
        // Keep unique checks bounded and on string items with cheap equality.
        if (
          child !== true ||
          v.type !== 'array' ||
          typeof v.maxItems !== 'number' ||
          !Number.isSafeInteger(v.maxItems) ||
          v.maxItems < 1 ||
          v.maxItems > 32 ||
          !items ||
          typeof items !== 'object' ||
          Array.isArray(items) ||
          items.type !== 'string'
        )
          throw new AgentError('question_schema_invalid');
      }
      if (key === 'properties') {
        if (!child || typeof child !== 'object' || Array.isArray(child))
          throw new AgentError('question_schema_invalid');
        if (Object.hasOwn(child, '__proto__')) throw new AgentError('question_schema_invalid');
        for (const entry of Object.values(child)) walk(entry, depth + 1);
      } else if (key === 'required' && Array.isArray(child) && child.includes('__proto__')) {
        throw new AgentError('question_schema_invalid');
      } else if (key === 'oneOf' || key === 'anyOf') {
        if (!Array.isArray(child) || child.length === 0)
          throw new AgentError('question_schema_invalid');
        for (const branch of child) walk(branch, depth + 1);
      } else if (key === 'items' || (key === 'additionalProperties' && typeof child !== 'boolean'))
        walk(child, depth + 1);
    }
  };
  walk(value, 0);
  try {
    return new Ajv({
      strict: false,
      allErrors: false,
      validateFormats: false,
      ownProperties: true,
    }).compile(value as object);
  } catch {
    throw new AgentError('question_schema_invalid');
  }
}
function answer(kind: InteractionRecord['kind'], value: InteractionAnswer, request: Json): void {
  bounded(value as unknown as Json);
  if (!value || value.kind !== kind) throw new AgentError('interaction_answer_invalid');
  const allowed =
    kind === 'question'
      ? ['kind', 'answers']
      : kind === 'approval'
        ? ['kind', 'decision', 'optionId']
        : ['kind', 'decision', 'feedback', 'asUserMessage'];
  if (Object.keys(value).some((key) => !allowed.includes(key)))
    throw new AgentError('interaction_answer_invalid');
  if (kind === 'question') {
    if (!('answers' in value)) throw new AgentError('interaction_answer_invalid');
    const body = request as { schema?: Json };
    if (body?.schema !== undefined && !schema(body.schema)(value.answers))
      throw new AgentError('interaction_answer_invalid');
  } else {
    if (value.kind === 'approval') {
      if (value.decision === 'approve') selectedApprovalOption(request, value.optionId);
      else if (Object.hasOwn(value, 'optionId')) throw new AgentError('interaction_answer_invalid');
    }
    if (
      !('decision' in value) ||
      !['approve', 'deny', ...(kind === 'plan_review' ? ['revise'] : [])].includes(value.decision)
    )
      throw new AgentError('interaction_answer_invalid');
    if ('feedback' in value && (typeof value.feedback !== 'string' || value.feedback.length > 8192))
      throw new AgentError('interaction_answer_invalid');
    if (
      value.kind === 'plan_review' &&
      Object.hasOwn(value, 'asUserMessage') &&
      (value.asUserMessage !== true || value.decision === 'deny' || !value.feedback?.trim())
    )
      throw new AgentError('interaction_answer_invalid');
  }
}
function pendingRecoveryApproval(
  db: SqliteOperations,
  job: Row,
  input: Parameters<Store['requestInteraction']>[0],
) {
  if (
    job.kind !== 'job' ||
    job.adapter_id !== 'shell.command' ||
    job.definition_version !== '1' ||
    job.state !== 'running' ||
    !job.dispatched ||
    job.run_id !== null ||
    input.interactionId !== `shell-recovery-${input.policyRevision}`
  )
    return false;
  const pending = db.row(
    "SELECT request_json FROM shell_recovery WHERE execution_id=? AND binding=? AND state='pending' AND output_seq=?",
    job.id!,
    input.policyRevision,
    job.output_seq!,
  );
  if (!pending) return false;
  const request = recoveryApproval(decode(pending.request_json), decode(job.intent_json));
  return !!request && canonicalJson(request) === canonicalJson(input.request);
}

function binding(
  execution: Row,
  input: {
    executionId: string;
    attempt: number;
    definitionId: string;
    definitionVersion: string;
    inputDigest: string;
  },
): void {
  if (
    execution.id !== input.executionId ||
    Number(execution.attempt) !== input.attempt ||
    execution.adapter_id !== input.definitionId ||
    execution.definition_version !== input.definitionVersion ||
    digest(decode(execution.intent_json)) !== input.inputDigest
  )
    throw new AgentError('interaction_binding_changed');
}

/** Repair old runless Job approvals only during writable initialization.
 * Keep the frontier predicate so SQLite uses the partial index on run_id. */
export function retireCancelledJobApprovals(db: SqliteOperations): void {
  const ids = db.rows(`
    SELECT e.id FROM interaction i JOIN execution e ON e.id=i.execution_id
    WHERE i.run_id IS NULL AND i.state IN ('pending','answered') AND i.state='pending'
      AND i.kind='approval' AND i.accepted_decision_revision IS NULL AND i.answer_json IS NULL
      AND i.origin_store_id=(SELECT store_id FROM storage_meta WHERE singleton=1)
      AND e.run_id IS NULL AND e.kind='job' AND e.dispatched=0 AND e.state='cancelled'
      AND e.interaction_binding_json IS NOT NULL AND e.attempt=i.attempt
      AND e.session_id=i.session_id AND e.origin_store_id=i.origin_store_id`);
  for (const { id } of ids) {
    const job = db.row('SELECT * FROM execution WHERE id=?', id!)!;
    cancelBoundApproval(db, job, 'execution_cancelled');
  }
}

/** Runless Jobs can be cancelled while their parent Run remains recoverable. */
export function closeUndispatchedApproval(
  db: SqliteOperations,
  execution: Row,
  status: 'failed' | 'cancelled',
  result: Json,
): void {
  if (
    execution.kind === 'job' &&
    execution.adapter_id === 'shell.command' &&
    execution.state === 'running' &&
    execution.interaction_binding_json &&
    db.row('SELECT 1 FROM shell_recovery WHERE execution_id=?', execution.id!)
  ) {
    cancelBoundApproval(db, execution, 'shell_recovery_interrupted');
    return;
  }
  if (
    (execution.kind !== 'tool' && execution.kind !== 'job') ||
    execution.state !== 'planned' ||
    execution.dispatched !== 0n ||
    !execution.interaction_binding_json
  )
    return;
  let code = 'execution_cancelled';
  if (status === 'failed') {
    const details =
      result && typeof result === 'object' && !Array.isArray(result) && result.details;
    if (
      execution.kind !== 'tool' ||
      !details ||
      typeof details !== 'object' ||
      Array.isArray(details) ||
      (details.code !== 'permission_control_changed' && details.code !== 'workspace_unavailable') ||
      details.dispatchCommitted !== false ||
      details.adapterAttempted !== false
    )
      return;
    code = details.code;
  }
  cancelBoundApproval(db, execution, code);
}

function cancelBoundApproval(db: SqliteOperations, execution: Row, code: string) {
  const ref = decode<{ interactionId: string; decisionRevision: string | null }>(
    execution.interaction_binding_json,
  );
  if (ref.decisionRevision !== null) return;
  const row = db.row(
    `SELECT * FROM interaction WHERE id=? AND execution_id=? AND attempt=?
       AND origin_store_id=? AND session_id=? AND run_id IS ?
       AND kind='approval' AND accepted_decision_revision IS NULL
       AND (state='pending' OR (? IN ('workspace_unavailable','shell_recovery_interrupted') AND state='answered'))`,
    ref.interactionId,
    execution.id!,
    execution.attempt!,
    execution.origin_store_id!,
    execution.session_id!,
    execution.run_id!,
    code,
  );
  if (!row) return;
  binding(execution, record(row));
  if (decimal(String(row.revision)) === 9223372036854775807n)
    throw new AgentError('sequence_exhausted');
  db.run(
    "UPDATE interaction SET state='cancelled',revision=revision+1 WHERE id=?",
    ref.interactionId,
  );
  if (
    row.run_id !== null &&
    !db.row(
      "SELECT id FROM interaction WHERE run_id=? AND (state='pending' OR (state='answered' AND accepted_decision_revision IS NULL)) LIMIT 1",
      row.run_id!,
    )
  )
    db.run(
      "UPDATE run SET status='running' WHERE id=? AND is_active=1 AND status='waiting_interaction'",
      row.run_id!,
    );
  const reason = { reason: code };
  db.event(String(row.session_id), ref.interactionId, 'interaction.cancelled', reason);
  if (row.session_id !== row.presentation_session_id)
    db.event(
      String(row.presentation_session_id),
      ref.interactionId,
      'interaction.cancelled',
      reason,
    );
}

/** A saved denial can precede cancellation even if the waiter never consumed it. */
export function savedApprovalDenial(db: SqliteOperations, execution: Row): boolean {
  if (execution.dispatched !== 0n || !execution.interaction_binding_json) return false;
  const ref = decode<{ interactionId: string; decisionRevision: string | null }>(
    execution.interaction_binding_json,
  );
  const row = db.row(
    `SELECT i.* FROM interaction i
     JOIN command origin ON origin.id=? AND origin.subject_id=i.subject_id
       AND origin.origin_store_id=i.origin_store_id
     JOIN command answer ON answer.session_id=i.presentation_session_id
       AND answer.kind='interaction.answer' AND answer.status='applied'
       AND answer.origin_store_id=i.origin_store_id AND answer.subject_id=i.subject_id
       AND answer.root_work_command_id=? AND answer.root_work_seq=?
     WHERE i.id=? AND i.kind='approval' AND i.state IN ('answered','cancelled')
       AND i.origin_store_id=? AND i.session_id=? AND i.run_id IS ?
       AND json_extract(i.answer_json,'$.kind')='approval'
       AND json_extract(i.answer_json,'$.decision')='deny'
       AND json_extract(answer.request_json,'$.interactionId')=i.id
       AND json_extract(answer.request_json,'$.answer')=i.answer_json
       AND json_extract(answer.request_json,'$.expectedRevision')=CAST(i.revision-1 AS TEXT)
       AND json_extract(answer.receipt_json,'$.interactionId')=i.id
       AND json_extract(answer.receipt_json,'$.decisionRevision')=CAST(i.revision AS TEXT)
       AND json_extract(answer.receipt_json,'$.outcome')='answer_saved'
       AND json_type(answer.receipt_json,'$.cancelled')='false' LIMIT 1`,
    execution.origin_command_id!,
    execution.root_work_command_id!,
    execution.root_work_seq!,
    ref.interactionId,
    execution.origin_store_id!,
    execution.session_id!,
    execution.run_id ?? null,
  );
  if (!row || (ref.decisionRevision !== null && ref.decisionRevision !== String(row.revision)))
    return false;
  binding(execution, record(row));
  return true;
}

// A new request matches only a refused input. While resolving a single
// visible access card, also settle peers already waiting on that target.
function sameWorkRefusal(db: SqliteOperations, row: Row, execution: Row, pendingGroupId?: string) {
  if (String(row.definition_id).startsWith('mcp.'))
    return refusedMcpEffect(
      db,
      execution,
      decode<Record<string, Json>>(row.request_json).mcpEffectProof,
    );
  const card = familyCard(db, row, execution, true);
  if (!card) return false;
  const prior = db.row(
    `SELECT e.* FROM interaction i JOIN execution e ON e.id=i.execution_id
       WHERE i.origin_store_id=? AND i.presentation_session_id=? AND i.subject_id=?
         AND i.kind='approval' AND i.state IN ('answered','cancelled') AND json_extract(i.answer_json,'$.decision')='deny'
         AND ((i.definition_id=? AND i.definition_version=? AND i.input_digest=?) OR i.id=?)
         AND e.root_work_command_id=? AND e.root_work_seq=? AND e.dispatched=0
         AND EXISTS (SELECT 1 FROM json_each(i.request_json,'$.options') o
           WHERE json_extract(o.value,'$.optionId') LIKE 'family-%' AND json_extract(o.value,'$.scopeDigest')=?)
       LIMIT 1`,
    row.origin_store_id!,
    row.presentation_session_id!,
    row.subject_id!,
    row.definition_id!,
    row.definition_version!,
    row.input_digest!,
    card.option.contractId === 'builtin.browser.session' ||
      card.option.contractId === 'builtin.gui.session'
      ? (pendingGroupId ?? null)
      : null,
    execution.root_work_command_id!,
    execution.root_work_seq!,
    card.option.scopeDigest,
  );
  return !!prior && savedApprovalDenial(db, prior);
}

function pendingFamily(db: SqliteOperations, row: Row) {
  const match = familyMatch(row);
  return db.rows(
    `SELECT * FROM interaction i WHERE origin_store_id=? AND presentation_session_id=? AND subject_id=?
      AND kind='approval' AND state='pending' AND ${match.sql}`,
    row.origin_store_id!,
    row.presentation_session_id!,
    row.subject_id!,
    ...match.args,
  );
}

// A denied interaction is an applied answer, not a tool's denial-looking text.
// The original denial has no accepted_decision_revision: only approvals are
// consumed by dispatch. Reuse the same exact answer/command proof as settlement.
export function refusedMcpEffect(db: SqliteOperations, execution: Row, effect: Json | undefined) {
  if (typeof effect !== 'string' || !/^[0-9a-f]{64}$/.test(effect)) return false;
  // The target can now be Full or manually approved. A failed model request
  // has no assessment, and a synthetic "repeated" record cannot be a source.
  if (
    db.row(
      `SELECT 1 FROM shell_review r
       JOIN execution e ON e.id=r.execution_id AND e.attempt=r.attempt
       JOIN command c ON c.id=e.origin_command_id AND c.origin_store_id=e.origin_store_id
       JOIN command t ON t.id=? AND t.subject_id=c.subject_id AND t.origin_store_id=c.origin_store_id
     WHERE e.origin_store_id=? AND e.root_session_id=? AND e.root_work_command_id=? AND e.root_work_seq=?
       AND e.dispatched=0 AND e.id<>? AND e.kind='tool'
       AND r.action_domain IN ('mcp','browser') AND r.action_effect=? AND r.state='reject'
       AND r.ended_at IS NOT NULL AND json_type(r.assessment_json)='object' LIMIT 1`,
      execution.origin_command_id!,
      execution.origin_store_id!,
      execution.root_session_id!,
      execution.root_work_command_id!,
      execution.root_work_seq!,
      execution.id!,
      effect,
    )
  )
    return true;
  const prior = db.row(
    `SELECT e.* FROM interaction i JOIN execution e ON e.id=i.execution_id
     JOIN command c ON c.id=? AND c.subject_id=i.subject_id
     WHERE i.origin_store_id=? AND i.presentation_session_id=? AND i.kind='approval'
       AND i.state IN ('answered','cancelled') AND json_extract(i.request_json,'$.mcpEffectProof')=?
       AND json_extract(i.answer_json,'$.decision')='deny'
       AND e.origin_store_id=i.origin_store_id AND e.root_session_id=i.presentation_session_id
       AND e.root_work_command_id=? AND e.root_work_seq=? AND e.dispatched=0 AND e.id<>?
       AND json_extract(e.interaction_binding_json,'$.interactionId')=i.id LIMIT 1`,
    execution.origin_command_id!,
    execution.origin_store_id!,
    execution.root_session_id!,
    effect,
    execution.root_work_command_id!,
    execution.root_work_seq!,
    execution.id!,
  );
  return !!prior && savedApprovalDenial(db, prior);
}

function required(db: SqliteOperations, execution: Row): RequirementRef[] {
  const run =
    execution.run_id === null
      ? null
      : db.row('SELECT requirements_json FROM run WHERE id=?', String(execution.run_id));
  return decode(run?.requirements_json ?? execution.requirements_json);
}
function live(
  db: SqliteOperations,
  execution: Row,
  owner: Parameters<Store['requestInteraction']>[0]['owner'],
): void {
  db.active(
    owner,
    String(execution.origin_command_id),
    execution.run_id === null ? null : String(execution.run_id),
  );
  db.ancestors(owner, String(execution.id));
  if (execution.origin_store_id !== db.metadata().storeId)
    throw new AgentError('operation_unverifiable');
  if (String(execution.owner_generation) !== owner.generation)
    throw new AgentError('owner_changed');
  if (execution.cancel_requested) throw new AgentError('cancelled_before_dispatch');
  if (!['planned', 'dispatching', 'running'].includes(String(execution.state)))
    throw new AgentError('interaction_not_active');
}
function* attachedExecutions(db: SqliteOperations, execution: Row) {
  let e: Row | null = execution;
  for (let depth = 0; e && depth < 64; depth++) {
    yield e;
    if (!e.cancel_with_parent || e.parent_execution_id === null) break;
    e = db.row('SELECT * FROM execution WHERE id=?', String(e.parent_execution_id));
  }
}
function stopped(
  db: SqliteOperations,
  execution: Row,
  asyncQuestion = false,
  allowCompleted = false,
): boolean {
  if (
    !['planned', 'dispatching', 'running'].includes(String(execution.state)) &&
    !(asyncQuestion && execution.state === 'succeeded')
  )
    return true;
  if (
    asyncQuestion &&
    !db.row(
      "SELECT id FROM run WHERE id=? AND (is_active=1 OR (?=1 AND status='completed'))",
      execution.run_id!,
      allowCompleted ? 1 : 0,
    )
  )
    return true;
  for (const e of attachedExecutions(db, execution)) {
    const command = db.row('SELECT cancelled FROM command WHERE id=?', String(e.origin_command_id));
    const run =
      e.run_id === null
        ? null
        : db.row('SELECT cancel_requested FROM run WHERE id=?', String(e.run_id));
    if (e.cancel_requested || command?.cancelled || run?.cancel_requested) return true;
  }
  let session = db.row('SELECT * FROM session WHERE id=?', String(execution.session_id));
  for (let depth = 0; session && depth < 64; depth++) {
    if (
      session.delete_requested ||
      (session.stop_boundary !== null &&
        BigInt(String(execution.root_work_seq)) <= BigInt(String(session.stop_boundary)))
    )
      return true;
    if (session.parent_id === null) break;
    session = db.row('SELECT * FROM session WHERE id=?', String(session.parent_id));
  }
  return false;
}
/** Check the saved original human answer and closed parent step, never a Tool result. */
function verifyExecutionConfirmation(
  db: SqliteOperations,
  execution: Row,
  input: DispatchInput,
): void {
  const proof = input.authorization.executionConfirmation!;
  if (
    Object.keys(proof).some(
      (key) => !['binding', 'interactionId', 'decisionRevision', 'stepKey'].includes(key),
    ) ||
    typeof proof.interactionId !== 'string' ||
    !/^[1-9][0-9]{0,18}$/.test(proof.decisionRevision) ||
    (proof.stepKey !== undefined &&
      (typeof proof.stepKey !== 'string' || !proof.stepKey || proof.stepKey.length > 256))
  )
    throw new AgentError('execution_confirmation_invalid');
  const binding = executionConfirmationBinding(proof.binding);
  const root = db.row('SELECT * FROM execution WHERE id=?', binding.executionId);
  const row = db.row('SELECT * FROM interaction WHERE id=?', proof.interactionId);
  const request = row && decode<Record<string, Json>>(row.request_json);
  if (
    !root ||
    !row ||
    row.kind !== 'approval' ||
    row.state !== 'answered' ||
    row.accepted_decision_revision === null ||
    String(row.accepted_decision_revision) !== proof.decisionRevision ||
    String(row.revision) !== proof.decisionRevision ||
    row.execution_id !== root.id ||
    Number(row.attempt) !== binding.attempt ||
    Number(root.attempt) !== binding.attempt ||
    digest(decode(root.intent_json)) !== binding.inputDigest ||
    row.input_digest !== binding.inputDigest ||
    !request ||
    canonicalJson(request.executionConfirmation!) !== canonicalJson(binding as unknown as Json) ||
    row.policy_revision !== `execution-confirmation/${digest(binding as unknown as Json)}` ||
    root.kind !== binding.owner.capability.kind ||
    root.adapter_id !== binding.owner.capability.definitionId ||
    root.definition_version !== binding.owner.capability.definitionVersion ||
    row.definition_id !== root.adapter_id ||
    row.definition_version !== root.definition_version ||
    root.origin_store_id !== execution.origin_store_id ||
    root.session_id !== execution.session_id ||
    root.root_work_command_id !== execution.root_work_command_id ||
    root.root_work_seq !== execution.root_work_seq ||
    root.owner_generation !== execution.owner_generation ||
    row.origin_store_id !== root.origin_store_id ||
    row.session_id !== root.session_id ||
    row.source_json !== root.decision_source_json ||
    canonicalJson(required(db, root) as unknown as Json) !== row.required_refs_json
  )
    throw new AgentError('execution_confirmation_changed');
  const policy = request.policy;
  if (!policy || typeof policy !== 'object' || Array.isArray(policy))
    throw new AgentError('execution_confirmation_changed');
  if (!Object.hasOwn(request, 'approvalRequestDigest')) {
    if (
      !Object.hasOwn(policy, 'confirmation') ||
      digest(policy.confirmation!) !== binding.requestDigest
    )
      throw new AgentError('execution_confirmation_changed');
  } else {
    // Bytes are verified by the existing host body reader. SQL independently
    // binds that original envelope to its immutable execution-scoped registration.
    const attachment = policy.check ?? policy.review;
    const reference =
      attachment && typeof attachment === 'object' && !Array.isArray(attachment)
        ? attachment.reference
        : undefined;
    if (
      typeof request.approvalRequestDigest !== 'string' ||
      !/^[a-f0-9]{64}$/.test(request.approvalRequestDigest) ||
      !reference ||
      typeof reference !== 'object' ||
      Array.isArray(reference) ||
      typeof reference.id !== 'string' ||
      !reference.scope ||
      typeof reference.scope !== 'object' ||
      Array.isArray(reference.scope) ||
      reference.scope.kind !== 'execution' ||
      reference.scope.id !== root.id
    )
      throw new AgentError('execution_confirmation_changed');
    const artifact = db.row(
      'SELECT r.*, b.size FROM blob_ref r JOIN blob b ON b.hash=r.blob_hash WHERE r.id=?',
      reference.id,
    );
    if (
      !artifact ||
      artifact.blob_hash !== request.approvalRequestDigest ||
      artifact.origin_store_id !== root.origin_store_id ||
      artifact.session_id !== root.session_id ||
      artifact.subject_id !== row.subject_id ||
      artifact.owner_kind !== 'execution' ||
      artifact.owner_id !== root.id ||
      artifact.media_type !== reference.mediaType ||
      artifact.media_type !== 'application/json' ||
      String(artifact.size) !== reference.size
    )
      throw new AgentError('execution_confirmation_changed');
  }
  const answer = decode<InteractionAnswer>(row.answer_json);
  if (
    answer.kind !== 'approval' ||
    answer.decision !== 'approve' ||
    answer.optionId !== 'once' ||
    selectedApprovalOption(request, 'once').kind !== 'once'
  )
    throw new AgentError('execution_confirmation_changed');
  const rootOrigin = db.row('SELECT subject_id FROM command WHERE id=?', root.origin_command_id!);
  if (row.subject_id !== rootOrigin?.subject_id)
    throw new AgentError('execution_confirmation_changed');
  const rootBinding =
    root.interaction_binding_json &&
    decode<{ interactionId: string; decisionRevision: string }>(root.interaction_binding_json);
  if (
    !rootBinding ||
    rootBinding.interactionId !== row.id ||
    rootBinding.decisionRevision !== proof.decisionRevision
  )
    throw new AgentError('execution_confirmation_changed');
  // Tool callbacks belong to their original Model Step. Runless Actions carry the exact
  // registered owner binding in their Core-built preparation source instead.
  const source = decode<Record<string, Json>>(root.decision_source_json);
  if (root.run_id !== null) {
    let manifest: ReturnType<typeof executionBehaviorManifest>;
    try {
      manifest = executionBehaviorManifest(db, root);
    } catch {
      throw new AgentError('execution_confirmation_changed');
    }
    if (
      !manifest.bindings.some(
        (candidate) =>
          canonicalJson(candidate as unknown as Json) ===
          canonicalJson(binding.owner as unknown as Json),
      )
    )
      throw new AgentError('execution_confirmation_changed');
  } else if (
    source.kind !== 'action_decision' ||
    `${source.extensionId}/${source.actionId}` !== root.adapter_id ||
    source.definitionVersion !== root.definition_version ||
    canonicalJson(source.executionConfirmationOwner!) !==
      canonicalJson(binding.owner as unknown as Json)
  )
    throw new AgentError('execution_confirmation_changed');
  if (proof.stepKey === undefined) {
    if (
      root.id !== execution.id ||
      input.authorization.interactionId !== row.id ||
      input.authorization.decisionRevision !== proof.decisionRevision
    )
      throw new AgentError('execution_confirmation_changed');
    return;
  }
  const step = binding.steps.find((step) => step.key === proof.stepKey);
  const command = db.row('SELECT * FROM command WHERE id=?', execution.origin_command_id!);
  const original = command && decode<Record<string, Json>>(command.request_json);
  if (
    !step ||
    !root.dispatched ||
    !['dispatching', 'running', 'succeeded'].includes(String(root.state)) ||
    execution.parent_execution_id !== root.id ||
    !execution.cancel_with_parent ||
    execution.kind !== 'job' ||
    step.capability.kind !== execution.kind ||
    step.capability.definitionId !== execution.adapter_id ||
    step.capability.definitionVersion !== execution.definition_version ||
    step.inputDigest !== digest(decode(execution.intent_json)) ||
    !original ||
    command?.kind !== 'operation.job' ||
    command.operation_key !== step.key ||
    original?.parentExecutionId !== root.id ||
    original.operationKey !== step.key ||
    original.cancellation !== 'attached' ||
    original.definitionId !== execution.adapter_id ||
    original.definitionVersion !== execution.definition_version ||
    canonicalJson(original.input!) !== execution.intent_json ||
    input.authorization.interactionId !== undefined ||
    input.authorization.decisionRevision !== undefined
  )
    throw new AgentError('execution_confirmation_step_mismatch');
  const origin = db.row('SELECT subject_id FROM command WHERE id=?', root.origin_command_id!);
  if (
    command.subject_id !== origin?.subject_id ||
    db.row(
      'SELECT e.id FROM execution e JOIN command c ON c.id=e.origin_command_id WHERE e.parent_execution_id=? AND e.id<>? AND e.dispatched=1 AND c.operation_key=? LIMIT 1',
      root.id!,
      execution.id!,
      step.key,
    )
  )
    throw new AgentError('execution_confirmation_step_mismatch');
}

export function verifyInteractionDispatch(
  db: SqliteOperations,
  execution: Row,
  input: DispatchInput,
): void {
  if (input.authorization.executionConfirmation) {
    verifyExecutionConfirmation(db, execution, input);
    return;
  }
  if (execution.interaction_binding_json === null) {
    if (
      input.authorization.interactionId !== undefined ||
      input.authorization.decisionRevision !== undefined
    )
      throw new AgentError('interaction_binding_changed');
    return;
  }
  const ref = decode<{ interactionId: string; decisionRevision: string | null }>(
    execution.interaction_binding_json,
  );
  const row = db.row('SELECT * FROM interaction WHERE id=?', ref.interactionId);
  if (
    row?.kind !== 'approval' ||
    row.state !== 'answered' ||
    row.accepted_decision_revision === null ||
    ref.decisionRevision === null ||
    input.authorization.interactionId !== row.id ||
    input.authorization.decisionRevision !== String(row.accepted_decision_revision) ||
    ref.decisionRevision !== String(row.accepted_decision_revision) ||
    String(row.revision) !== ref.decisionRevision ||
    row.policy_revision !== input.authorization.revision
  )
    throw new AgentError('interaction_decision_required');
  const card = record(row);
  binding(execution, card);
  const request = card.request as Record<string, Json>;
  const decision = card.answer!;
  verifySessionConsent(db, row, execution, request, decision);
  if (request.executionConfirmation) throw new AgentError('execution_confirmation_changed');
  if (!('decision' in decision) || decision.decision !== 'approve')
    throw new AgentError('permission_denied');
  if (decision.kind === 'approval') {
    const selected = selectedApprovalOption(request, decision.optionId);
    if (
      selected.kind === 'scope' &&
      (input.authorization.grant?.grantId !== row.id ||
        input.authorization.grant?.offer.scopeDigest !== selected.scopeDigest)
    )
      throw new AgentError('permission_grant_changed');
  }
  if (
    canonicalJson(required(db, execution) as unknown as Json) !== row.required_refs_json ||
    execution.decision_source_json !== row.source_json
  )
    throw new AgentError('interaction_binding_changed');
}
export function callInteraction(
  db: SqliteOperations,
  method: string,
  args: unknown[],
  inTransaction = false,
): unknown {
  if (method === 'requestQuestionBatch') {
    const rows = args[0] as Parameters<Store['requestQuestionBatch']>[0];
    if (!Array.isArray(rows) || rows.length < 2 || rows.length > 3)
      throw new AgentError('interaction_invalid');
    const first = rows[0]!;
    if (
      new Set(rows.map((row) => row.interactionId)).size !== rows.length ||
      rows.some(
        (row, index) =>
          !isIndividualQuestionRequest(row.request, index) ||
          row.kind !== 'question' ||
          row.policyRevision !== sessionQuestionPolicyRevision ||
          row.definitionId !== 'ask_user' ||
          row.executionId !== first.executionId ||
          row.attempt !== first.attempt ||
          row.expectedStoreId !== first.expectedStoreId ||
          row.owner.sessionId !== first.owner.sessionId,
      )
    )
      throw new AgentError('interaction_binding_changed');
    return db.tx(() => rows.map((row) => callInteraction(db, 'requestInteraction', [row], true)));
  }
  if (method === 'refreshApproval')
    return db.tx(() => {
      const input = args[0] as import('../../execution/authorization-refresh').RefreshApprovalInput;
      db.identity(input.expectedStoreId);
      const row = db.row('SELECT * FROM interaction WHERE id=?', input.interactionId);
      const execution = db.row('SELECT * FROM execution WHERE id=?', input.executionId);
      if (
        !row ||
        !execution ||
        row.origin_store_id !== input.expectedStoreId ||
        row.execution_id !== input.executionId ||
        row.kind !== 'approval'
      )
        throw new AgentError('interaction_binding_changed');
      live(db, execution, input.owner);
      if (execution.state !== 'planned') throw new AgentError('interaction_not_active');
      verifyHostControlReads(db, execution, input.expectedStoreId, input.controlReads);
      const invalidationId = `approval-refresh-${digest({ interactionId: input.interactionId, policyRevision: input.policyRevision })}`;
      const prior = db.row('SELECT id FROM command WHERE id=?', invalidationId);
      if (prior) return record(row);
      // A real refusal or cancellation wins over policy relaxation. Keep its answer intact.
      if (
        row.state === 'cancelled' ||
        (row.answer_json !== null &&
          decode<InteractionAnswer>(row.answer_json).kind === 'approval' &&
          (decode<InteractionAnswer>(row.answer_json) as { decision: string }).decision === 'deny')
      )
        throw new AgentError('approval_denied');
      const ref =
        execution.interaction_binding_json === null
          ? null
          : decode<{ interactionId: string }>(execution.interaction_binding_json);
      if (
        ref?.interactionId !== input.interactionId ||
        row.policy_revision === input.policyRevision
      )
        throw new AgentError('interaction_binding_changed');
      if (decimal(String(row.revision)) === 9223372036854775807n)
        throw new AgentError('sequence_exhausted');
      db.run(
        "UPDATE interaction SET state='cancelled',revision=revision+1 WHERE id=?",
        input.interactionId,
      );
      db.run('UPDATE execution SET interaction_binding_json=NULL WHERE id=?', input.executionId);
      const origin = db.row(
        'SELECT subject_id FROM command WHERE id=?',
        execution.origin_command_id!,
      )!;
      revokePermissionGrant(db, {
        interactionId: input.interactionId,
        expectedStoreId: input.expectedStoreId,
        subjectId: String(origin.subject_id),
        sessionId: String(execution.session_id),
      });
      const request: Json = {
        kind: 'interaction.invalidate',
        interactionId: input.interactionId,
        previousRevision: String(row.revision),
        policyRevision: input.policyRevision,
        controlReads: (input.controlReads ?? []) as unknown as Json,
      };
      db.allocateSessionSequence(String(row.presentation_session_id));
      const seq = db.row(
        'SELECT next_seq FROM session WHERE id=?',
        row.presentation_session_id!,
      )!.next_seq;
      db.run(
        "INSERT INTO command(id,session_id,seq,kind,subject_id,request_digest,request_json,status,receipt_json,origin_store_id,root_work_command_id,root_work_seq) VALUES(?,?,?,'interaction.invalidate',?,?,?,'applied',?,?,?,?)",
        invalidationId,
        row.presentation_session_id!,
        seq!,
        origin.subject_id!,
        digest(request),
        canonicalJson(request),
        canonicalJson({
          interactionId: input.interactionId,
          reason: 'permission_policy_changed',
          policyRevision: input.policyRevision,
        }),
        input.expectedStoreId,
        execution.root_work_command_id!,
        execution.root_work_seq!,
      );
      if (
        execution.run_id !== null &&
        !db.row(
          "SELECT id FROM interaction WHERE run_id=? AND (state='pending' OR (state='answered' AND accepted_decision_revision IS NULL)) LIMIT 1",
          execution.run_id!,
        )
      )
        db.run(
          "UPDATE run SET status='running' WHERE id=? AND is_active=1 AND status='waiting_interaction'",
          execution.run_id!,
        );
      const payload = {
        reason: 'permission_policy_changed',
        commandId: invalidationId,
        policyRevision: input.policyRevision,
      };
      db.event(String(row.session_id), input.interactionId, 'interaction.invalidated', payload);
      if (row.session_id !== row.presentation_session_id)
        db.event(
          String(row.presentation_session_id),
          input.interactionId,
          'interaction.invalidated',
          payload,
        );
      return record(db.row('SELECT * FROM interaction WHERE id=?', input.interactionId)!);
    });
  if (method === 'getInteraction' || method === 'listInteractions') {
    const input = args[0] as Parameters<Store['listInteractions']>[0] & { interactionId: string };
    db.db.run('BEGIN');
    try {
      db.identity(input.expectedStoreId);
      if (input.origin !== undefined && !['current', 'all'].includes(input.origin))
        throw new AgentError('interaction_filter_invalid');
      const session = db.row('SELECT * FROM session WHERE id=?', input.sessionId);
      if (!session) throw new AgentError('session_not_found');
      let result: unknown;
      if (method === 'getInteraction') {
        const selected = drizzle(db.db)
          .select({ id: interactions.id })
          .from(interactions)
          .where(
            and(
              eq(interactions.id, input.interactionId),
              input.origin === 'all'
                ? undefined
                : eq(interactions.originStoreId, input.expectedStoreId),
              or(
                eq(interactions.sessionId, input.sessionId),
                eq(interactions.presentationSessionId, input.sessionId),
              ),
            ),
          )
          .get();
        const row = selected ? db.row('SELECT * FROM interaction WHERE id=?', selected.id) : null;
        result = row ? record(row) : null;
      } else {
        if (
          (input.state !== undefined &&
            !['pending', 'answered', 'cancelled'].includes(input.state)) ||
          (input.kind !== undefined &&
            !['approval', 'question', 'plan_review'].includes(input.kind))
        )
          throw new AgentError('interaction_filter_invalid');
        const limit = input.limit ?? 50;
        if (
          !Number.isSafeInteger(limit) ||
          limit < 1 ||
          limit > 100 ||
          (input.afterId?.length ?? 0) > 128
        )
          throw new AgentError('interaction_filter_invalid');
        if (
          input.toolResultInSelection !== undefined &&
          input.toolResultInSelection !== session.context_selection_id
        )
          throw new AgentError('context_selection_changed');
        const toolResults =
          input.toolResultInSelection === undefined
            ? undefined
            : filter(selected(db, session), 'm.seq');
        const accepting =
          input.state === 'pending' &&
          db.row(
            `SELECT 1 FROM interaction WHERE presentation_session_id=? AND kind='approval'
            AND state='answered' AND accepted_decision_revision IS NULL
            AND json_extract(answer_json,'$.optionId') LIKE 'family-%' LIMIT 1`,
            session.root_id!,
          );
        const page = db.rows(
          `SELECT * FROM interaction WHERE ${input.origin === 'all' ? '' : 'origin_store_id=? AND '}(session_id=? OR presentation_session_id=?) AND id>?${input.state ? ' AND state=?' : ''}${input.kind ? ' AND kind=?' : ''}${
            toolResults
              ? `
            AND session_id=? AND execution_id IN (
              SELECT json_extract(m.source_json,'$.sourceIds[0]') FROM message m
              WHERE m.session_id=? AND m.role='tool' AND m.status='complete'
                AND m.fork_source_message_id IS NULL AND json_array_length(m.source_json,'$.sourceIds')=1
                AND ${toolResults.sql}
            )`
              : ''
          } ORDER BY id LIMIT ?`,
          ...(input.origin === 'all' ? [] : [input.expectedStoreId]),
          input.sessionId,
          input.sessionId,
          input.afterId ?? '',
          ...(input.state ? [input.state] : []),
          ...(input.kind ? [input.kind] : []),
          ...(toolResults ? [input.sessionId, input.sessionId, ...toolResults.args] : []),
          // At most 64 pending interactions per presentation root. Filter
          // before pagination so a hidden sibling never produces an empty page.
          accepting ? Math.max(maxPendingInteractions, limit + 1) : limit + 1,
        );
        const rows = accepting
          ? page.filter((row) => {
              if (row.kind !== 'approval') return true;
              const execution = db.row('SELECT * FROM execution WHERE id=?', row.execution_id!);
              const card = execution && familyCard(db, row, execution, true);
              return !card || !queuedFamilyAnswer(db, row, card.option);
            })
          : page;
        result = {
          interactions: rows.slice(0, limit).map(record),
          nextAfterId: rows.length > limit ? String(rows[limit - 1]!.id) : null,
          snapshotCursor: db.metadata().lastChangeCursor,
        };
      }
      db.db.run('COMMIT');
      return result;
    } catch (error) {
      return db.rollback(error);
    }
  }
  const apply = () => {
    const input = args[0] as Parameters<Store['requestInteraction']>[0] &
      Parameters<Store['answerInteraction']>[0] &
      Parameters<Store['acceptInteractionDecision']>[0];
    db.identity(input.expectedStoreId);
    if (method === 'requestInteraction') {
      if (
        !/^[A-Za-z0-9_-]{1,128}$/.test(input.interactionId) ||
        !['approval', 'question', 'plan_review'].includes(input.kind) ||
        typeof input.policyRevision !== 'string' ||
        !input.policyRevision ||
        input.policyRevision.length > 256
      )
        throw new AgentError('interaction_invalid');
      bounded(input.request);
      bounded(input.requiredRefs as unknown as Json);
      if (
        input.kind === 'question' &&
        input.request &&
        typeof input.request === 'object' &&
        !Array.isArray(input.request) &&
        input.request.schema !== undefined
      )
        schema(input.request.schema);
      const execution = db.row('SELECT * FROM execution WHERE id=?', input.executionId);
      if (!execution) throw new AgentError('execution_not_found');
      db.owner(input.owner, String(execution.session_id));
      if (String(execution.owner_generation) !== input.owner.generation)
        throw new AgentError('owner_changed');
      binding(execution, input);
      const requestDigest = interactionRequestDigest(input);
      if (input.informationPermission) {
        validateInformationPermission(input.informationPermission);
        if (input.kind === 'approval') throw new AgentError('interaction_kind_invalid');
        verifyHostControlReads(
          db,
          execution,
          input.expectedStoreId,
          input.informationPermission.controlReads,
        );
      }
      const prior = db.row('SELECT * FROM interaction WHERE id=?', input.interactionId);
      if (prior) {
        if (
          prior.request_digest !== requestDigest ||
          prior.origin_store_id !== input.expectedStoreId
        )
          throw new AgentError('interaction_conflict');
        return record(prior);
      }
      live(db, execution, input.owner);
      binding(execution, input);
      if (
        input.kind === 'approval'
          ? execution.state !== 'planned' && !pendingRecoveryApproval(db, execution, input)
          : !['dispatching', 'running'].includes(String(execution.state))
      )
        throw new AgentError('interaction_not_active');
      if (
        canonicalJson(input.source) !== execution.decision_source_json ||
        canonicalJson(input.requiredRefs as unknown as Json) !==
          canonicalJson(required(db, execution) as unknown as Json)
      )
        throw new AgentError('interaction_binding_changed');
      if (
        db.rows(
          "SELECT id FROM interaction WHERE presentation_session_id=? AND state='pending' LIMIT ?",
          input.owner.sessionId,
          maxPendingInteractions,
        ).length >= maxPendingInteractions
      )
        throw new AgentError('interaction_limit');
      if (
        input.kind === 'approval' &&
        input.request &&
        typeof input.request === 'object' &&
        !Array.isArray(input.request) &&
        refusedMcpEffect(db, execution, input.request.mcpEffectProof)
      )
        throw new AgentError('approval_denied');
      if (input.kind === 'approval' && execution.interaction_binding_json !== null)
        throw new AgentError('interaction_conflict');
      const session = db.row('SELECT * FROM session WHERE id=?', String(execution.session_id))!;
      const ancestry: string[] = [];
      let cursor: Row | null = session;
      for (let i = 0; cursor && i < 64; i++) {
        ancestry.push(String(cursor.id));
        if (cursor.parent_id === null) break;
        cursor = db.row('SELECT * FROM session WHERE id=?', String(cursor.parent_id));
      }
      if (ancestry.at(-1) !== input.owner.sessionId)
        throw new AgentError('interaction_scope_denied');
      const asyncQuestion = isAsyncQuestionPolicy(input.policyRevision);
      if (asyncQuestion) assertAsyncQuestionOrigin(db, execution, input, ancestry);
      const command = db.row(
        'SELECT subject_id FROM command WHERE id=?',
        String(execution.origin_command_id),
      )!;
      db.run(
        "INSERT INTO interaction(information_permission_json,id,origin_store_id,subject_id,session_id,run_id,execution_id,attempt,presentation_session_id,ancestry_json,kind,definition_id,definition_version,input_digest,policy_revision,required_refs_json,source_json,request_digest,request_json,revision,state) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,1,'pending')",
        input.informationPermission
          ? canonicalJson(input.informationPermission as unknown as Json)
          : null,
        input.interactionId,
        input.expectedStoreId,
        String(command.subject_id),
        String(execution.session_id),
        execution.run_id === null ? null : String(execution.run_id),
        input.executionId,
        input.attempt,
        input.owner.sessionId,
        canonicalJson(ancestry),
        input.kind,
        input.definitionId,
        input.definitionVersion,
        input.inputDigest,
        input.policyRevision,
        canonicalJson(input.requiredRefs as unknown as Json),
        canonicalJson(input.source),
        requestDigest,
        canonicalJson(
          input.kind === 'approval'
            ? withSessionAudience(db, execution, String(command.subject_id), input.request)
            : input.request,
        ),
      );
      if (input.kind === 'approval')
        db.run(
          'UPDATE execution SET interaction_binding_json=? WHERE id=?',
          canonicalJson({ interactionId: input.interactionId, decisionRevision: null }),
          input.executionId,
        );
      if (!asyncQuestion && execution.run_id !== null)
        db.run(
          "UPDATE run SET status='waiting_interaction' WHERE id=? AND is_active=1",
          String(execution.run_id),
        );
      db.event(String(execution.session_id), input.interactionId, 'interaction.requested');
      if (execution.session_id !== input.owner.sessionId)
        db.event(input.owner.sessionId, input.interactionId, 'interaction.projected');
      const created = db.row('SELECT * FROM interaction WHERE id=?', input.interactionId)!;
      if (input.kind === 'approval') {
        if (!input.definitionId.startsWith('mcp.') && sameWorkRefusal(db, created, execution))
          throw new AgentError('approval_denied');
        const inherited = derivedAnswer(db, created, execution);
        if (inherited) {
          callInteraction(db, 'answerInteraction', [inherited], true);
          return record(db.row('SELECT * FROM interaction WHERE id=?', input.interactionId)!);
        }
      }
      return record(created);
    }
    const row = db.row('SELECT * FROM interaction WHERE id=?', input.interactionId);
    if (!row || row.origin_store_id !== input.expectedStoreId)
      throw new AgentError('interaction_not_found');
    const execution = db.row('SELECT * FROM execution WHERE id=?', String(row.execution_id))!;
    if (method === 'answerInteraction') {
      if (!/^[A-Za-z0-9_-]{1,128}$/.test(input.commandId)) throw new AgentError('invalid_command');
      decimal(input.expectedRevision);
      if (
        row.presentation_session_id !== input.presentationSessionId ||
        row.subject_id !== input.subjectId
      )
        throw new AgentError('interaction_scope_denied');
      answer(row.kind as InteractionRecord['kind'], input.answer, decode(row.request_json));
      const request: Json = {
        kind: 'interaction.answer',
        interactionId: input.interactionId,
        expectedRevision: input.expectedRevision,
        answer: input.answer as unknown as Json,
      };
      const requestDigest = digest(request);
      const prior = db.row('SELECT * FROM command WHERE id=?', input.commandId);
      if (prior) {
        if (
          prior.origin_store_id !== input.expectedStoreId ||
          prior.session_id !== input.presentationSessionId ||
          prior.subject_id !== input.subjectId ||
          prior.request_digest !== requestDigest
        )
          throw new AgentError('command_conflict');
        return db.command(prior);
      }
      if (row.answer_json !== null) {
        if (row.answer_json !== canonicalJson(input.answer as unknown as Json))
          throw new AgentError('interaction_answer_conflict');
      } else {
        if (String(row.revision) !== input.expectedRevision)
          throw new AgentError('interaction_revision_conflict');
        if (decimal(String(row.revision)) === 9223372036854775807n)
          throw new AgentError('sequence_exhausted');
        markFamilyAnswer(db, execution, row, input);
        const peer = readGroupAnswer(db, execution, row, input);
        if (peer) {
          if (stopped(db, execution)) throw new AgentError('interaction_not_active');
          callInteraction(db, 'answerInteraction', [peer], true);
          const other = db.row('SELECT state FROM interaction WHERE id=?', peer.interactionId);
          if (other?.state !== 'answered') throw new AgentError('interaction_not_active');
        }
        db.run(
          'UPDATE interaction SET answer_json=?,revision=revision+1,state=? WHERE id=?',
          canonicalJson(input.answer as unknown as Json),
          row.state === 'cancelled' ||
            stopped(
              db,
              execution,
              isAsyncQuestionPolicy(row.policy_revision),
              row.policy_revision === sessionQuestionPolicyRevision,
            )
            ? 'cancelled'
            : 'answered',
          input.interactionId,
        );
      }
      const updated = db.row('SELECT * FROM interaction WHERE id=?', input.interactionId)!;
      const newSessionAnswer =
        row.answer_json === null &&
        updated.state === 'answered' &&
        updated.policy_revision === sessionQuestionPolicyRevision;
      const skipped =
        newSessionAnswer && input.answer.kind === 'question' && input.answer.answers === null;
      // Closing an unanswered card is not another user input. Settle the exact
      // decision inside this transaction so no worker or Model must adopt it.
      if (skipped)
        db.run(
          'UPDATE interaction SET accepted_decision_revision=revision WHERE id=?',
          input.interactionId,
        );
      const delivery =
        newSessionAnswer && !skipped
          ? queueSessionQuestionReply(db, updated, input.commandId)
          : undefined;
      db.allocateSessionSequence(input.presentationSessionId);
      const seq = db.row(
        'SELECT next_seq FROM session WHERE id=?',
        input.presentationSessionId,
      )!.next_seq;
      db.run(
        "INSERT INTO command(id,session_id,seq,kind,subject_id,request_digest,request_json,status,receipt_json,origin_store_id,root_work_command_id,root_work_seq) VALUES(?,?,?,'interaction.answer',?,?,?,'applied',?,?,?,?)",
        input.commandId,
        input.presentationSessionId,
        seq,
        input.subjectId,
        requestDigest,
        canonicalJson(request),
        canonicalJson({
          interactionId: input.interactionId,
          decisionRevision: String(updated.revision),
          outcome: 'answer_saved',
          cancelled: updated.state === 'cancelled',
          ...delivery,
        }),
        input.expectedStoreId,
        String(execution.root_work_command_id),
        String(execution.root_work_seq),
      );
      if (
        row.answer_json === null &&
        updated.state === 'answered' &&
        input.answer.kind === 'plan_review' &&
        input.answer.asUserMessage
      )
        db.appendMessage(
          String(row.session_id),
          row.run_id === null ? null : String(row.run_id),
          {
            content: input.answer.feedback!,
            originCommandId: input.commandId,
            sourceIds: [input.commandId, String(row.execution_id)],
            inputKind: 'interaction.answer',
          },
          'user',
        );
      db.event(String(row.session_id), input.interactionId, 'interaction.answered');
      if (row.session_id !== row.presentation_session_id)
        db.event(String(row.presentation_session_id), input.interactionId, 'interaction.answered');
      if (
        !inTransaction &&
        !row.answer_json &&
        updated.state === 'answered' &&
        input.answer.kind === 'approval' &&
        input.answer.decision === 'deny'
      ) {
        if (familyCard(db, row, execution, true))
          for (const peer of pendingFamily(db, row)) {
            const member = db.row('SELECT * FROM execution WHERE id=?', peer.execution_id!);
            if (!member || !sameWorkRefusal(db, peer, member, String(row.id))) continue;
            callInteraction(
              db,
              'answerInteraction',
              [
                {
                  ...input,
                  commandId: 'refusal-' + digest([String(row.id), String(peer.id)]),
                  interactionId: String(peer.id),
                  expectedRevision: String(peer.revision),
                },
              ],
              true,
            );
          }
        // Persist refusal of a reserved second launch before cancellation closes it.
        if (
          execution.adapter_id === 'shell.command' &&
          row.id === `shell-recovery-${row.policy_revision}`
        )
          db.run(
            "UPDATE shell_recovery SET state='reject',review_json=?,reviewed_at=? WHERE execution_id=? AND binding=? AND state='pending'",
            canonicalJson({ decision: 'reject', reason: 'approval_denied' }),
            Date.now(),
            execution.id!,
            row.policy_revision!,
          );
        // An attached Job has no run_id. Stop its nearest owner, never the presenting parent.
        for (const owner of attachedExecutions(db, execution)) {
          if (owner.run_id === null) continue;
          requestCancellation(db, {
            kind: 'run.cancel',
            userInitiated: true,
            commandId: input.commandId,
            expectedStoreId: input.expectedStoreId,
            subjectId: input.subjectId,
            sessionId: String(owner.session_id),
            runId: String(owner.run_id),
          });
          break;
        }
      }
      return db.command(db.row('SELECT * FROM command WHERE id=?', input.commandId)!);
    }
    if (method !== 'acceptInteractionDecision') throw new AgentError('unknown_store_method');
    if (isAsyncQuestionPolicy(row.policy_revision))
      throw new AgentError('interaction_binding_changed');
    live(db, execution, input.owner);
    binding(execution, input);
    if (row.information_permission_json !== null && row.information_permission_json !== undefined) {
      if (
        !input.informationPermission ||
        !input.currentInformationPermission ||
        canonicalJson(input.informationPermission as unknown as Json) !==
          row.information_permission_json
      )
        throw new AgentError('information_permission_changed');
      validateInformationPermission(input.informationPermission);
      validateInformationPermission(input.currentInformationPermission);
      try {
        verifyHostControlReads(
          db,
          execution,
          input.expectedStoreId,
          input.currentInformationPermission.controlReads,
        );
      } catch (error) {
        // Only this fresh observation may be retried. Historical identity,
        // source, requirements and cancellation failures remain terminal.
        if (error instanceof AgentError && error.code === 'permission_control_changed')
          throw new AgentError('information_permission_control_changed');
        throw error;
      }
    } else if (input.informationPermission || input.currentInformationPermission)
      throw new AgentError('information_permission_changed');
    if (
      row.execution_id !== input.executionId ||
      Number(row.attempt) !== input.attempt ||
      row.policy_revision !== input.policyRevision ||
      row.state !== 'answered' ||
      row.answer_json === null ||
      String(row.revision) !== input.decisionRevision
    )
      throw new AgentError('interaction_binding_changed');
    if (
      !input.freshness.checked ||
      canonicalJson(input.freshness.source) !== row.source_json ||
      execution.decision_source_json !== row.source_json
    )
      throw new AgentError('context_refresh_required');
    if (canonicalJson(required(db, execution) as unknown as Json) !== row.required_refs_json)
      throw new AgentError('interaction_binding_changed');
    if (row.kind === 'approval')
      db.requirements(
        decode(row.required_refs_json),
        input.requirements,
        'dispatch',
        String(execution.id),
      );
    else
      for (const ref of decode<RequirementRef[]>(row.required_refs_json)) {
        const current = db.row(
          "SELECT revision,origin_store_id FROM extension_record WHERE fork_provenance_json IS NULL AND extension_id=? AND scope_kind='session' AND scope_id=? AND key=?",
          ref.extensionId,
          ref.sessionId,
          ref.recordKey,
        );
        if (
          !current ||
          String(current.revision) !== ref.revision ||
          current.origin_store_id !== ref.originStoreId ||
          ref.originStoreId !== input.expectedStoreId
        )
          throw new AgentError('interaction_binding_changed');
      }
    if (
      row.accepted_decision_revision !== null &&
      String(row.accepted_decision_revision) !== input.decisionRevision
    )
      throw new AgentError('interaction_conflict');
    if (row.accepted_decision_revision !== null) return record(row);
    db.run(
      'UPDATE interaction SET accepted_decision_revision=? WHERE id=?',
      input.decisionRevision,
      input.interactionId,
    );
    const decision = decode<InteractionAnswer & { optionId?: string; decision?: string }>(
      row.answer_json,
    );
    if (row.kind === 'approval') {
      const request = decode<Record<string, Json>>(row.request_json);
      verifySessionConsent(db, row, execution, request, decision);
      if (
        String(row.definition_id).startsWith('mcp.') &&
        decision.decision === 'approve' &&
        refusedMcpEffect(db, execution, request.mcpEffectProof)
      )
        throw new AgentError('approval_denied');
      savePermissionGrant(db, row, execution, request, decision);
    }
    if (row.kind === 'approval' && String(decision.optionId).startsWith('family-')) {
      // Resolve the existing queue only after the issuing owner validated and
      // accepted the human answer. Later requests take the same path on insert.
      for (const card of pendingFamily(db, row)) {
        const member = db.row('SELECT * FROM execution WHERE id=?', card.execution_id!);
        if (
          !member ||
          stopped(db, member) ||
          refusedMcpEffect(
            db,
            member,
            decode<Record<string, Json>>(card.request_json).mcpEffectProof,
          )
        )
          continue;
        const inherited = derivedAnswer(db, card, member, String(row.id));
        if (inherited) callInteraction(db, 'answerInteraction', [inherited], true);
      }
    }
    if (row.kind === 'approval')
      db.run(
        'UPDATE execution SET interaction_binding_json=? WHERE id=?',
        canonicalJson({
          interactionId: input.interactionId,
          decisionRevision: input.decisionRevision,
        }),
        input.executionId,
      );
    if (
      execution.run_id !== null &&
      !db.row(
        "SELECT id FROM interaction WHERE run_id=? AND (state='pending' OR (state='answered' AND accepted_decision_revision IS NULL)) LIMIT 1",
        String(execution.run_id),
      )
    )
      db.run(
        "UPDATE run SET status='running' WHERE id=? AND is_active=1 AND status='waiting_interaction'",
        String(execution.run_id),
      );
    db.event(String(row.session_id), input.interactionId, 'interaction.accepted');
    if (row.session_id !== row.presentation_session_id)
      db.event(String(row.presentation_session_id), input.interactionId, 'interaction.accepted');
    return record(db.row('SELECT * FROM interaction WHERE id=?', input.interactionId)!);
  };
  return inTransaction ? apply() : db.tx(apply);
}

function validateInformationPermission(value: import('../types').InformationPermissionStamp): void {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).some(
      (key) => !['revision', 'bindingDigest', 'controlReads'].includes(key),
    ) ||
    typeof value.revision !== 'string' ||
    !value.revision ||
    value.revision.length > 256 ||
    typeof value.bindingDigest !== 'string' ||
    !/^[a-f0-9]{64}$/.test(value.bindingDigest)
  )
    throw new AgentError('information_permission_invalid');
}
