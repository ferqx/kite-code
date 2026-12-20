import { createHash } from 'node:crypto';
import { canonicalJson } from '../../json';
import type { Store } from '../port';
import { AgentError, type Json, type RunExecutionSafety } from '../types';
import { authorizationCheckSourceTarget } from './authorization-check';
import { internalModelSourceTarget } from './internal-model';
import type { SqliteOperations } from './operations';

/** A complete streamed original execution-group observation, not permission to finish a Run. */
export function readRunExecutionSafety(
  db: SqliteOperations,
  input: Parameters<Store['readRunExecutionSafety']>[0],
): RunExecutionSafety {
  db.identity(input.expectedStoreId);
  const run = db.row('SELECT * FROM run WHERE id=?', input.runId);
  const command = run && db.row('SELECT * FROM command WHERE id=?', run.origin_command_id!);
  const session = run && db.row('SELECT * FROM session WHERE id=?', run.session_id!);
  if (
    !run ||
    !command ||
    !session ||
    run.session_id !== input.sessionId ||
    run.origin_store_id !== input.expectedStoreId ||
    command.origin_store_id !== input.expectedStoreId ||
    command.subject_id !== input.subjectId
  )
    throw new AgentError('execution_safety_scope_denied');
  if (input.excludeExecutionId) {
    const excluded = db.row('SELECT * FROM execution WHERE id=?', input.excludeExecutionId);
    if (
      !excluded ||
      excluded.run_id !== run.id ||
      excluded.session_id !== run.session_id ||
      excluded.origin_store_id !== input.expectedStoreId ||
      excluded.kind !== 'tool' ||
      !['planned', 'dispatching', 'running'].includes(String(excluded.state))
    )
      throw new AgentError('execution_safety_boundary_invalid');
  }
  type Row = Record<string, string | number | bigint | null>;
  const statement = db.db.prepare<Row, [string]>(
    `WITH RECURSIVE members(id) AS (
    SELECT id FROM execution WHERE run_id=?
    UNION SELECT e.id FROM execution e JOIN members m ON e.parent_execution_id=m.id
    UNION SELECT e.id FROM execution e JOIN execution carrier ON e.session_id=carrier.child_session_id
      JOIN members m ON carrier.id=m.id
  ) SELECT e.id,e.session_id,e.run_id,e.kind,e.state,e.parent_execution_id,e.child_session_id,
    e.origin_store_id,e.root_session_id,e.root_work_command_id,e.root_work_seq,e.result_revision,
    c.subject_id,s.root_id,s.workspace_id,e.adapter_id,e.definition_version,e.dispatched
    FROM execution e JOIN members m ON e.id=m.id
    LEFT JOIN command c ON c.id=e.origin_command_id LEFT JOIN session s ON s.id=e.session_id ORDER BY e.id`,
  );
  (statement as typeof statement & { safeIntegers(value: boolean): typeof statement }).safeIntegers(
    true,
  );
  // Preserve the original canonical revision without retaining the cumulative ledger in JS.
  const envelope = canonicalJson({
    runId: input.runId,
    sessionId: input.sessionId,
    storeId: input.expectedStoreId,
    excludedExecutionId: input.excludeExecutionId ?? null,
    rows: null,
  });
  const marker = '"rows":null',
    offset = envelope.indexOf(marker);
  const revision = createHash('sha256').update(envelope.slice(0, offset)).update('"rows":[');
  const childReceiptIds: string[] = [];
  const pendingChildIds: string[] = [];
  let childCorrectionBlocked = false;
  const unconfirmedExecutionIds: string[] = [];
  let first = true,
    planningAttempted = false,
    unconfirmedOverflow = false;
  for (const row of statement.iterate(input.runId)) {
    if (
      row.origin_store_id !== input.expectedStoreId ||
      row.subject_id !== input.subjectId ||
      row.root_id !== session.root_id ||
      row.root_session_id !== session.root_id ||
      row.workspace_id !== session.workspace_id ||
      row.root_work_command_id !== run.root_work_command_id ||
      String(row.root_work_seq) !== String(run.root_work_seq)
    )
      throw new AgentError('execution_safety_scope_denied');
    if (!first) revision.update(',');
    first = false;
    const { adapter_id: definitionId, definition_version: version, dispatched, ...fact } = row;
    if (
      row.session_id === run.session_id &&
      // Child carriers are runless descendants in this exact Run closure.
      row.kind === 'job' &&
      row.child_session_id &&
      Number(dispatched) === 1 &&
      ['agent/general', 'agent/explore'].includes(String(definitionId)) &&
      ['dispatching', 'running', 'succeeded'].includes(String(row.state))
    ) {
      if (row.state === 'succeeded') childReceiptIds.push(String(row.id));
      else pendingChildIds.push(String(row.id));
    }
    if (
      (row.session_id !== run.session_id ||
        row.child_session_id ||
        (row.kind === 'tool' && !String(definitionId).startsWith('planning.'))) &&
      ['cancelled', 'failed', 'outcome_unknown'].includes(String(row.state))
    )
      childCorrectionBlocked = true;
    // Definition identity is immutable. Failed admission is bound to the terminal revision.
    planningAttempted ||=
      (row.kind === 'tool' &&
        version === '1' &&
        ['planning.write', 'planning.review', 'planning.update'].includes(String(definitionId))) ||
      (row.kind === 'job' &&
        version === '1' &&
        definitionId === 'builtin.planning/planning.write') ||
      (['tool', 'job'].includes(String(row.kind)) &&
        row.state === 'failed' &&
        Number(dispatched) === 0);
    revision.update(
      canonicalJson(
        Object.fromEntries(
          Object.entries(fact).map(([key, value]) => [
            key,
            typeof value === 'bigint' ? String(value) : value,
          ]),
        ) as Json,
      ),
    );
    if (
      (['tool', 'job'].includes(String(row.kind)) ||
        (row.kind === 'model' &&
          (!!authorizationCheckSourceTarget(
            db,
            db.row('SELECT * FROM execution WHERE id=?', row.id!)!,
            true,
          ) ||
            !!internalModelSourceTarget(
              db,
              db.row('SELECT * FROM execution WHERE id=?', row.id!)!,
            )))) &&
      row.id !== input.excludeExecutionId &&
      ['planned', 'dispatching', 'running', 'outcome_unknown'].includes(String(row.state))
    ) {
      // The public contract requires every unfinished ID. Bound only this actual unsafe frontier,
      // never cumulative completed history, and never return a truncated list as a complete proof.
      if (unconfirmedExecutionIds.length < 4096) unconfirmedExecutionIds.push(String(row.id));
      else unconfirmedOverflow = true;
    }
  }
  revision.update(']').update(envelope.slice(offset + marker.length));
  if (unconfirmedOverflow) throw new AgentError('execution_safety_unavailable');
  return {
    originStoreId: input.expectedStoreId,
    sessionId: input.sessionId,
    runId: input.runId,
    revision: revision.digest('hex'),
    excludedExecutionId: input.excludeExecutionId ?? null,
    unconfirmedExecutionIds,
    unconfirmed: unconfirmedExecutionIds.length !== 0,
    planningAttempted,
    ...(pendingChildIds.length ? { pendingChildIds } : {}),
    ...(childReceiptIds.length ? { childReceiptIds } : {}),
    ...(childCorrectionBlocked && childReceiptIds.length ? { childCorrectionBlocked } : {}),
  };
}

export function readRunExecutionSafetySnapshot(
  db: SqliteOperations,
  input: Parameters<Store['readRunExecutionSafety']>[0],
) {
  db.db.run('BEGIN');
  try {
    const value = readRunExecutionSafety(db, input);
    db.db.run('COMMIT');
    return value;
  } catch (error) {
    return db.rollback(error);
  }
}
