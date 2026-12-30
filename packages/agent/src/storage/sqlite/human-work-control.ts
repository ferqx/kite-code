import type {
  HumanWorkEligibility,
  HumanWorkIdentity,
  HumanWorkScope,
  HumanWorkState,
} from '../human-work-control';
import { AgentError, type Json } from '../types';
import type { SqliteOperations } from './operations';

type Row = Record<string, string | number | bigint | null>;
function root(db: SqliteOperations, input: HumanWorkScope): Row {
  db.identity(input.expectedStoreId);
  const session = db.row('SELECT * FROM session WHERE id=?', input.sessionId);
  const creator = db.row(
    "SELECT subject_id FROM command WHERE session_id=? AND kind='session.create'",
    input.sessionId,
  );
  if (!session || session.delete_requested) throw new AgentError('session_not_found');
  if (session.parent_id !== null || session.root_id !== session.id)
    throw new AgentError('group_root_required');
  if (creator?.subject_id !== input.subjectId) throw new AgentError('permission_denied');
  return session;
}
function selected(db: SqliteOperations, sessionId: string): HumanWorkIdentity | null {
  // Cancellation never erases the last human selection boundary.
  // Restored records retain their origin, but cannot control work in a new Store.
  const selection = db.row(
    `SELECT root_work_command_id,root_work_seq,seq FROM command WHERE session_id=? AND origin_store_id=? AND
      kind IN ('run.start','input.follow_up') AND agent_source_execution_id IS NULL AND target_command_id IS NULL
      ORDER BY seq DESC LIMIT 1`,
    sessionId,
    db.metadata().storeId,
  );
  return selection
    ? {
        rootWorkCommandId: String(selection.root_work_command_id),
        rootWorkSeq: String(selection.root_work_seq),
      }
    : null;
}
function state(db: SqliteOperations, sessionId: string): HumanWorkState {
  return {
    controlRevision: String(
      db.row('SELECT control_revision FROM session WHERE id=?', sessionId)!.control_revision,
    ),
    selectedWork: selected(db, sessionId),
  };
}
export function readHumanWorkState(db: SqliteOperations, input: HumanWorkScope): HumanWorkState {
  db.db.run('BEGIN');
  try {
    root(db, input);
    const result = state(db, input.sessionId);
    db.db.run('COMMIT');
    return result;
  } catch (error) {
    return db.rollback(error);
  }
}
export function readHumanWorkEligibility(
  db: SqliteOperations,
  input: import('../human-work-control').ReadHumanWorkEligibility,
) {
  db.db.run('BEGIN');
  try {
    db.identity(input.expectedStoreId);
    const local = db.row('SELECT root_id FROM session WHERE id=?', input.sessionId);
    if (!local) throw new AgentError('session_not_found');
    root(db, { ...input, sessionId: String(local.root_id) });
    const result = { ...readWorkEligibility(db, input), cursor: db.metadata().lastChangeCursor };
    db.db.run('COMMIT');
    return result;
  } catch (error) {
    return db.rollback(error);
  }
}
export function readWorkEligibility(
  db: SqliteOperations,
  input: {
    sessionId: string;
    rootWorkCommandId: string;
    rootWorkSeq: string;
    contextSelectionId?: string;
  },
): HumanWorkEligibility {
  const local = db.row('SELECT * FROM session WHERE id=?', input.sessionId);
  if (!local) throw new AgentError('session_not_found');
  const session = db.row('SELECT * FROM session WHERE id=?', local.root_id!)!;
  const result = state(db, String(session.id));
  const answer = (
    status: HumanWorkEligibility['state'],
    reason: string | null,
  ): HumanWorkEligibility => ({ ...result, state: status, reason });
  if (session.delete_requested || local.delete_requested)
    return answer('revoked', 'session_deleted');
  if (
    BigInt(input.rootWorkSeq) <= BigInt(session.stop_boundary!) ||
    BigInt(input.rootWorkSeq) <= BigInt(local.stop_boundary!)
  )
    return answer('revoked', 'cancelled');
  if (
    input.contextSelectionId !== undefined &&
    input.contextSelectionId !== local.context_selection_id
  )
    return answer('revoked', 'context_rewound');
  const origin = db.row('SELECT * FROM command WHERE id=?', input.rootWorkCommandId);
  const originSession = origin
    ? db.row('SELECT root_id FROM session WHERE id=?', origin.session_id!)
    : null;
  if (
    !origin ||
    originSession?.root_id !== session.id ||
    origin.root_work_command_id !== input.rootWorkCommandId ||
    String(origin.root_work_seq) !== input.rootWorkSeq ||
    origin.origin_store_id !== db.metadata().storeId
  )
    return answer('revoked', 'work_unverifiable');
  if (
    local.parent_id === null &&
    (origin.cancelled ||
      db.row(
        'SELECT id FROM run WHERE session_id=? AND root_work_command_id=? AND root_work_seq=? AND cancel_requested=1 LIMIT 1',
        session.id!,
        input.rootWorkCommandId,
        input.rootWorkSeq,
      ))
  )
    return answer('revoked', 'cancelled');
  return answer('eligible', null);
}
export function assertHumanWorkDispatch(db: SqliteOperations, execution: Row): void {
  const source = JSON.parse(String(execution.decision_source_json)) as Record<string, Json> | null;
  if (source?.humanInputInterpretation !== undefined)
    throw new AgentError('input_processing_removed');
  const result = readWorkEligibility(db, {
    sessionId: String(execution.session_id),
    rootWorkCommandId: String(execution.root_work_command_id),
    rootWorkSeq: String(execution.root_work_seq),
  });
  if (result.state !== 'eligible') throw new AgentError(result.reason ?? 'human_work_blocked');
}
