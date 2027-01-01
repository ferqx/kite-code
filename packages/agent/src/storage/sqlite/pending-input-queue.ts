import { createHash } from 'node:crypto';
import { canonicalJson } from '../../json';
import type { Store } from '../port';
import { AgentError, type Json } from '../types';
import type { SqliteOperations } from './operations';

// Command.seq remains immutable provenance. Only pending prompt slots may be permuted.
export const pendingInputPredicate =
  "kind IN ('input.steer','input.follow_up','result.include') AND status='accepted' AND cancelled=0";
export const pendingOrder = 'COALESCE(pending_order,seq)';
export const publicPendingInputPredicate = `${pendingInputPredicate} AND json_type(receipt_json,'$.questionAnswerCommandId') IS NULL`;
/** Shared by the live stream observer and the final publication transaction. */
export const steeredRunPredicate = `r.is_active=1 AND r.cancel_requested=0
  AND EXISTS (SELECT 1 FROM session WHERE id=r.session_id AND parent_id IS NULL)
  AND EXISTS (SELECT 1 FROM command WHERE input_target_run_id=r.id
    AND session_id=r.session_id AND origin_store_id=r.origin_store_id
    AND input_context_selection_id=r.context_selection_id
    AND kind='input.steer' AND cancel_requested_at IS NULL AND ${pendingInputPredicate})`;
function scope(
  db: SqliteOperations,
  input: { expectedStoreId: string; sessionId: string; subjectId?: string },
) {
  db.identity(input.expectedStoreId);
  const session = db.row('SELECT * FROM session WHERE id=?', input.sessionId);
  if (!session || session.delete_requested) throw new AgentError('session_not_found');
  if (session.parent_id !== null) throw new AgentError('group_root_required');
  if (input.subjectId !== undefined) {
    const creator = db.row(
      "SELECT subject_id FROM command WHERE session_id=? AND kind='session.create'",
      input.sessionId,
    );
    if (creator?.subject_id !== input.subjectId) throw new AgentError('permission_denied');
  }
}
function members(
  db: SqliteOperations,
  input: { expectedStoreId: string; sessionId: string },
  includeQuestionReplies = false,
) {
  return db.rows(
    `SELECT id,seq,pending_order,request_digest,kind,subject_id,input_target_run_id,json_type(request_json,'$.content') AS content_type FROM command WHERE session_id=? AND origin_store_id=? AND ${includeQuestionReplies ? pendingInputPredicate : publicPendingInputPredicate} AND ((SELECT parent_id FROM session WHERE id=command.session_id) IS NULL OR agent_source_execution_id IS NOT NULL) ORDER BY ${pendingOrder},seq`,
    input.sessionId,
    input.expectedStoreId,
  );
}
function revision(
  db: SqliteOperations,
  sessionId: string,
  rows: ReturnType<typeof members>,
  includeQuestionReplies = false,
) {
  // Discount the enqueue and, once no longer pending, the exit of each hidden
  // delivery. Only the answer retains the link after settlement. Keep the Store
  // counter for all other transitions, including reorders back to the same order.
  const counter = db.row(
    includeQuestionReplies
      ? 'SELECT revision FROM pending_input_queue_revision WHERE session_id=?'
      : `SELECT revision - (
          SELECT COALESCE(SUM(CASE WHEN d.status='accepted' AND d.cancelled=0 THEN 1 ELSE 2 END),0)
          FROM command a JOIN command d ON d.id=json_extract(a.receipt_json,'$.deliveryCommandId')
          WHERE a.session_id=q.session_id AND a.kind='interaction.answer'
            AND d.session_id=a.session_id AND d.kind IN ('input.steer','input.follow_up')
        ) AS revision FROM pending_input_queue_revision q WHERE session_id=?`,
    sessionId,
  );
  const hash = createHash('sha256');
  hash.update(String(counter?.revision ?? 0));
  for (const row of rows)
    hash.update(
      canonicalJson([
        String(row.id),
        String(row.seq),
        String(row.pending_order ?? row.seq),
        String(row.request_digest),
      ]),
    );
  return hash.digest('hex');
}
function mutableInput(row: ReturnType<typeof members>[number]) {
  if (!['input.steer', 'input.follow_up'].includes(String(row.kind))) return false;
  if (row.content_type !== undefined) return row.content_type === 'text';
  const body = JSON.parse(String(row.request_json));
  return typeof body.content === 'string';
}
export function getPendingInputQueue(
  db: SqliteOperations,
  input: Parameters<Store['getPendingInputQueue']>[0],
) {
  return db.db.transaction(() => readPendingInputQueue(db, input))();
}

export function readPendingInputQueue(
  db: SqliteOperations,
  input: Parameters<Store['getPendingInputQueue']>[0],
) {
  if (input.owner) {
    db.identity(input.expectedStoreId);
    db.owner(input.owner, input.sessionId);
  } else scope(db, input);
  const after = input.afterOrder ?? '0',
    limit = input.limit ?? 50;
  if (
    !/^(0|[1-9][0-9]*)$/.test(after) ||
    BigInt(after) > 9223372036854775807n ||
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > 200 ||
    (input.kind !== undefined && !['input.steer', 'input.follow_up'].includes(input.kind)) ||
    (input.expectedRevision !== undefined && !/^[a-f0-9]{64}$/.test(input.expectedRevision))
  )
    throw new AgentError('invalid_input_cursor');
  // Only the Run owner needs the answer's internal transport. Public input
  // editing cannot discard a reply after the question has durably accepted it.
  const includeQuestionReplies = Boolean(input.owner);
  const all = members(db, input, includeQuestionReplies);
  const current = revision(db, input.sessionId, all, includeQuestionReplies);
  if (input.expectedRevision !== undefined && input.expectedRevision !== current)
    throw new AgentError('input_queue_changed');
  const rows = all.filter(
    (row) =>
      BigInt(String(row.pending_order ?? row.seq)) > BigInt(after) &&
      (!input.kind ||
        (input.kind === 'input.steer'
          ? ['input.steer', 'result.include'].includes(String(row.kind))
          : row.kind === input.kind)) &&
      (!input.targetRunId || row.input_target_run_id === input.targetRunId),
  );
  const page = rows.slice(0, limit);
  return {
    commands: page.map((row) => db.command(db.row('SELECT * FROM command WHERE id=?', row.id!)!)),
    orders: page.map((row) => String(row.pending_order ?? row.seq)),
    nextAfterOrder:
      rows.length > limit ? String(page.at(-1)!.pending_order ?? page.at(-1)!.seq) : null,
    revision: current,
    snapshotCursor: db.metadata().lastChangeCursor,
  };
}
export function mutatePendingInputQueue(
  db: SqliteOperations,
  input:
    | Parameters<Store['withdrawPendingInput']>[0]
    | Parameters<Store['reorderPendingInputs']>[0],
) {
  return db.tx(() => {
    scope(db, input);
    if (!['input.withdraw', 'input.reorder'].includes(input.kind))
      throw new AgentError('invalid_input_operation');
    const expectedKeys = [
      'expectedStoreId',
      'sessionId',
      'subjectId',
      'commandId',
      'kind',
      'expectedRevision',
      input.kind === 'input.withdraw' ? 'targetCommandId' : 'commandIds',
    ].sort();
    if (Object.keys(input).sort().join(',') !== expectedKeys.join(','))
      throw new AgentError('invalid_input_operation');
    const request: Json =
      input.kind === 'input.withdraw'
        ? {
            kind: input.kind,
            targetCommandId: input.targetCommandId,
            expectedRevision: input.expectedRevision,
          }
        : {
            kind: input.kind,
            commandIds: input.commandIds,
            expectedRevision: input.expectedRevision,
          };
    const digest = createHash('sha256').update(canonicalJson(request)).digest('hex');
    const prior = db.row('SELECT * FROM command WHERE id=?', input.commandId);
    if (prior) {
      if (
        prior.request_digest !== digest ||
        prior.session_id !== input.sessionId ||
        prior.subject_id !== input.subjectId ||
        prior.origin_store_id !== input.expectedStoreId
      )
        throw new AgentError('command_conflict');
      return db.command(prior);
    }
    if (!/^[a-f0-9]{64}$/.test(input.expectedRevision))
      throw new AgentError('invalid_input_revision');
    const rows = members(db, input);
    if (input.kind === 'input.withdraw') {
      const target = db.row(
        'SELECT * FROM command WHERE id=? AND session_id=?',
        input.targetCommandId,
        input.sessionId,
      );
      if (
        !target ||
        target.origin_store_id !== input.expectedStoreId ||
        target.subject_id !== input.subjectId
      )
        throw new AgentError('input_not_found');
      if (
        target.status !== 'accepted' ||
        target.cancelled ||
        !rows.some((row) => row.id === target.id)
      )
        throw new AgentError('input_already_consumed');
      if (!mutableInput(target)) throw new AgentError('input_not_editable');
      if (revision(db, input.sessionId, rows) !== input.expectedRevision)
        throw new AgentError('input_queue_changed');
      // Settle the original public invocation when this pending command was
      // derived from a human decision, without cancelling a Run or changing selection.
      db.run(
        "UPDATE command SET status='rejected',cancelled=1,cancel_requested_at=?,receipt_json=? WHERE id=? AND status='accepted' AND cancelled=0",
        Date.now(),
        canonicalJson({ outcome: 'withdrawn_before_apply', withdrawCommandId: input.commandId }),
        input.targetCommandId,
      );
      db.insertCommand(input, request, digest, 'applied', {
        outcome: 'input_withdrawn',
        targetCommandId: input.targetCommandId,
      });
      db.event(input.sessionId, input.targetCommandId, 'input.withdrawn');
    } else {
      if (revision(db, input.sessionId, rows) !== input.expectedRevision)
        throw new AgentError('input_queue_changed');
      const movable = rows.filter(mutableInput);
      if (
        !Array.isArray(input.commandIds) ||
        input.commandIds.length > 4096 ||
        input.commandIds.length !== movable.length ||
        new Set(input.commandIds).size !== movable.length ||
        input.commandIds.some(
          (id) => typeof id !== 'string' || !movable.some((row) => row.id === id),
        ) ||
        movable.some((row) => row.subject_id !== input.subjectId)
      )
        throw new AgentError('input_queue_members_changed');
      // Keep result.include in its original slot and preserve every original seq/digest.
      for (let index = 0; index < movable.length; index++)
        db.run(
          'UPDATE command SET pending_order=? WHERE id=?',
          movable[index]!.pending_order ?? movable[index]!.seq!,
          input.commandIds[index]!,
        );
      db.insertCommand(input, request, digest, 'applied', { outcome: 'inputs_reordered' });
      db.event(input.sessionId, input.commandId, 'input.reordered');
    }
    return db.command(db.row('SELECT * FROM command WHERE id=?', input.commandId)!);
  });
}
