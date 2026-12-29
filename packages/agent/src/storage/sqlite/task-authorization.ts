import type { SqliteOperations } from './operations';
import { hash, type Row } from './operations/contracts';

// Project facts, never grants. Recomputed in the same transaction as reservation,
// settlement and dispatch. A sibling that dispatched since the last read makes
// the old proof stale even if its result has not reached the issuing model yet.
export function taskEffects(db: SqliteOperations, target: Row, effect: string) {
  const rows = db.rows(
    `SELECT e.id,e.attempt,e.state,e.result_revision,e.cancel_requested,
       json_extract(e.result_json,'$.outcome') AS outcome,
       e.session_id = ? AS local, r.binding
     FROM execution e
     JOIN shell_review r ON r.execution_id=e.id AND r.attempt=e.attempt
       AND r.action_domain IS NOT NULL AND r.action_effect=? AND r.state='approve_once'
       AND r.binding=json_extract(e.dispatch_authorization_json,'$.actionReviewBinding')
     WHERE e.origin_store_id=? AND e.root_session_id=? AND e.root_work_command_id=?
       AND e.root_work_seq=? AND e.dispatched=1 AND e.id<>?
     ORDER BY e.id`,
    target.session_id!,
    effect,
    target.origin_store_id!,
    target.root_session_id!,
    target.root_work_command_id!,
    target.root_work_seq!,
    target.id!,
  );
  const counts = {
    dispatched: rows.length,
    succeeded: 0,
    failed: 0,
    unresolved: 0,
    otherSessions: 0,
  };
  for (const row of rows) {
    if (!row.local) counts.otherSessions++;
    if (row.state === 'succeeded' && row.outcome === 'succeeded' && !row.cancel_requested)
      counts.succeeded++;
    else if (row.outcome === 'failed') counts.failed++;
    else counts.unresolved++;
  }
  return {
    counts,
    witness: hash(
      rows.map((row) => [
        String(row.id),
        String(row.attempt),
        String(row.state),
        String(row.result_revision),
        String(row.cancel_requested),
        String(row.outcome),
        String(row.binding),
        Boolean(row.local),
      ]),
    ),
  };
}

// Only an applied, direct user follow-up may link two execution roots.
// The last visible root has already passed earlierShellTurns (lineage, subject,
// original user message and ordering). Reuse that cutoff, including on replay.
// A link supplies execution facts only. Never import a permission decision.
export function precedingEffects(
  db: SqliteOperations,
  target: Row,
  effect: string,
  visibleRoot?: string,
) {
  if (!visibleRoot || visibleRoot === target.root_work_command_id) return;
  const previous = db.row(
    `SELECT p.id,p.root_work_command_id,p.root_work_seq,p.context_selection_id,
      c.request_json,c.request_digest
     FROM command c JOIN run p ON p.id=c.after_run_id AND p.session_id=c.session_id
       AND p.origin_store_id=c.origin_store_id AND p.context_selection_id=c.input_context_selection_id
     JOIN command prior ON prior.id=p.origin_command_id AND prior.subject_id=c.subject_id
       AND prior.session_id=p.session_id AND prior.origin_store_id=p.origin_store_id
       AND prior.root_work_seq=p.root_work_seq AND prior.root_work_command_id=p.root_work_command_id
     WHERE c.id=? AND c.root_work_command_id=c.id AND c.root_work_seq=? AND c.session_id=?
       AND c.origin_store_id=? AND c.kind='input.follow_up' AND c.status='applied' AND c.cancelled=0
       AND c.agent_source_execution_id IS NULL AND c.agent_carrier_execution_id IS NULL
       AND p.root_work_command_id=? AND p.origin_command_id=p.root_work_command_id
       AND p.is_active=0 AND p.status='succeeded' AND p.cancel_requested=0
       AND prior.kind IN ('run.start','input.follow_up') AND prior.status='applied' AND prior.cancelled=0
       AND prior.agent_source_execution_id IS NULL AND prior.agent_carrier_execution_id IS NULL`,
    target.root_work_command_id!,
    target.root_work_seq!,
    target.root_session_id!,
    target.origin_store_id!,
    visibleRoot,
  );
  if (!previous) return;
  const request = JSON.parse(String(previous.request_json));
  if (
    request?.kind !== 'input.follow_up' ||
    request.afterRunId !== previous.id ||
    request.contextSelectionId !== previous.context_selection_id ||
    hash(request) !== previous.request_digest
  )
    return;
  const prior = taskEffects(
    db,
    {
      ...target,
      root_work_command_id: previous.root_work_command_id!,
      root_work_seq: previous.root_work_seq!,
    },
    effect,
  );
  return {
    counts: prior.counts,
    witness: hash([
      String(previous.id),
      visibleRoot,
      String(previous.root_work_seq),
      prior.witness,
    ]),
  };
}
