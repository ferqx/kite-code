import { canonicalJson } from '../../json';
import type { ForkContextSource, Store, TurnContextEstimate, TurnContextProjection } from '../port';
import { AgentError, type Json } from '../types';
import { forkHistory } from './fork-history';
import { sealedCompletedReply } from './fork-operations';
import { identity, sessionScope } from './model-input-operations';
import type { SqliteOperations } from './operations';

export function turnContextModel(
  db: SqliteOperations,
  input: Parameters<Store['getTurnContextModel']>[0],
): string | null {
  db.identity(input.expectedStoreId);
  const model = db.row(
    `SELECT e.id FROM execution e JOIN run r ON r.id=e.run_id
     WHERE e.run_id=? AND e.origin_store_id=? AND e.session_id=r.session_id
       AND e.origin_store_id=r.origin_store_id AND e.origin_command_id=r.origin_command_id
       AND e.kind='model' AND e.dispatched=1 AND e.completed_cursor IS NOT NULL
       AND e.state IN ('succeeded','failed','cancelled')
       AND json_extract(e.decision_source_json,'$.compressionId') IS NULL
       AND json_extract(e.decision_source_json,'$.imageWindow.kind') IS NOT 'observation'
     ORDER BY e.rowid DESC LIMIT 1`,
    input.runId,
    input.expectedStoreId,
  );
  return model ? String(model.id) : null;
}

function contextChanged(db: SqliteOperations, sessionId: string, afterCursor: string) {
  // Message updates also cover streaming rows finalized in place at the same sequence.
  // A command or an internal title completion can advance the session sequence by itself.
  return db.row(
    `SELECT 1 FROM change_event WHERE scope_session_id=? AND cursor>?
       AND type IN ('message.updated','context.selected','context.compressed',
         'context.compression.reset','context.result_applied','context.result_included',
         'execution.reconciled','execution.recovered','execution.superseded')
     LIMIT 1`,
    sessionId,
    BigInt(afterCursor),
  );
}

/** A copied final reply can authorize a numerical projection of the branch's original cut. */
export function readForkContextSource(
  db: SqliteOperations,
  input: Parameters<Store['readForkContextSource']>[0],
): ForkContextSource | null {
  db.db.run('BEGIN');
  try {
    const session = sessionScope(db, input);
    const execution = db.row(
      `SELECT id,run_id,session_id,origin_store_id,kind,parent_execution_id,state,completed_cursor
       FROM execution WHERE id=?`,
      input.executionId,
    );
    const history =
      execution?.session_id === session.id
        ? undefined
        : forkHistory(db, input.sessionId, input.subjectId);
    let proof: ForkContextSource | null = null;
    if (history) {
      if (
        session.delete_requested !== 0n ||
        history.selectionId !== session.context_selection_id ||
        !history.cutSeq ||
        !execution
      )
        throw new AgentError('context_estimate_unavailable');
      const inherited = inheritedReply(db, input.sessionId, history, execution, true);
      const original =
        inherited &&
        db.row('SELECT * FROM message WHERE id=?', inherited.copy.fork_source_message_id!);
      if (
        !inherited ||
        !original ||
        !sealedCompletedReply(
          db,
          inherited.copy,
          db.messageRecords([original])[0]!,
          inherited.source.storeId,
          inherited.source.upperCursor,
        )
      )
        throw new AgentError('context_estimate_unavailable');
      proof = {
        originStoreId: inherited.source.storeId,
        originSessionId: inherited.source.sessionId,
        originRunId: inherited.source.runId,
        contextSelectionId: history.selectionId,
        upperSeq: history.cutSeq,
        cutSeq: history.cutSeq,
      };
    }
    db.db.run('COMMIT');
    return proof;
  } catch (error) {
    return db.rollback(error);
  }
}

export function saveTurnContext(
  db: SqliteOperations,
  expectedStoreId: string,
  runId: string,
  projection: TurnContextProjection,
) {
  const { sessionId, modelInputExecutionId: executionId } = projection;
  const session = db.row(
    'SELECT context_selection_id,delete_requested,next_seq FROM session WHERE id=?',
    sessionId,
  );
  const model = db.row(
    'SELECT session_id,adapter_id,completed_cursor FROM execution WHERE id=?',
    executionId,
  );
  const cursor = db.metadata().lastChangeCursor;
  if (
    projection.storeId !== expectedStoreId ||
    projection.runId !== runId ||
    session?.delete_requested !== 0n ||
    session.context_selection_id !== projection.contextSelectionId ||
    model?.session_id !== sessionId ||
    model.adapter_id !== projection.modelId ||
    model.completed_cursor === null ||
    BigInt(model.completed_cursor!) > BigInt(projection.snapshotCursor) ||
    BigInt(projection.snapshotCursor) > BigInt(cursor) ||
    executionId !== turnContextModel(db, { expectedStoreId, runId }) ||
    contextChanged(db, sessionId, projection.snapshotCursor)
  )
    return;
  const estimate: TurnContextEstimate = {
    ...projection,
    highWaterSeq: String(session.next_seq),
    snapshotCursor: cursor,
    cumulativeUsage: db.sessionTokenUsage(expectedStoreId, sessionId),
  };
  db.run(
    'INSERT INTO turn_context_estimate(run_id,execution_id,estimate_json) VALUES(?,?,?)',
    runId,
    executionId,
    canonicalJson(estimate as unknown as Json),
  );
}

export function readSavedTurnContext(
  db: SqliteOperations,
  input: Parameters<Store['readSavedTurnContext']>[0],
): TurnContextEstimate | null {
  if (!db.hasTurnContextEstimates) return null;
  db.db.run('BEGIN');
  try {
    const estimate = readTurnContextInTransaction(db, input);
    db.db.run('COMMIT');
    return estimate;
  } catch (error) {
    return db.rollback(error);
  }
}

/** An inherited estimate belongs to a copied reply of a fully sealed source Run. */
function inheritedReply(
  db: SqliteOperations,
  sessionId: string,
  history: NonNullable<ReturnType<typeof forkHistory>>,
  execution: Record<string, string | number | bigint | null>,
  cutOnly = false,
) {
  if (
    history.invalid ||
    !history.cutSeq ||
    execution.completed_cursor == null ||
    execution.kind !== 'model' ||
    execution.parent_execution_id !== null ||
    !['succeeded', 'failed', 'cancelled'].includes(String(execution.state))
  )
    return undefined;
  const source = history.sources.find(
    (run) =>
      run.runId === execution.run_id &&
      run.sessionId === execution.session_id &&
      run.storeId === execution.origin_store_id &&
      BigInt(run.upperCursor) >= BigInt(String(execution.completed_cursor)),
  );
  if (!source) return undefined;
  const copy = db.row(
    `SELECT copy.* FROM message copy
     JOIN message original ON original.id=copy.fork_source_message_id
     WHERE copy.session_id=? AND copy.role='assistant' AND copy.status='complete'
       AND original.role='assistant' AND original.status='complete'
       AND original.run_id=? AND original.session_id=?
       AND copy.seq=original.seq AND copy.source_json=original.source_json
       AND json_array_length(original.source_json,'$.sourceIds')=1
       AND json_extract(original.source_json,'$.sourceIds[0]')=?
       AND copy.seq${cutOnly ? '=' : '<='}?`,
    sessionId,
    source.runId,
    source.sessionId,
    String(execution.id),
    BigInt(history.cutSeq),
  );
  return copy ? { copy, source } : undefined;
}

function readTurnContextInTransaction(
  db: SqliteOperations,
  input: Parameters<Store['readSavedTurnContext']>[0],
) {
  db.identity(input.expectedStoreId);
  const stored = db.row(
    'SELECT run_id,estimate_json FROM turn_context_estimate WHERE execution_id=?',
    input.executionId,
  );
  if (!stored) return null;
  const session = sessionScope(db, input);
  if (session.delete_requested !== 0n) throw new AgentError('session_not_found');
  const execution = db.row(
    `SELECT id,run_id,session_id,origin_store_id,origin_command_id,root_work_command_id,
       root_work_seq,root_session_id,attempt,adapter_id,state,kind,completed_cursor,parent_execution_id
     FROM execution WHERE id=?`,
    input.executionId,
  );
  if (!execution || execution.run_id !== stored.run_id)
    throw new AgentError('context_estimate_unavailable');
  if (execution.session_id !== input.sessionId) {
    const history = forkHistory(db, input.sessionId, input.subjectId);
    if (!history) throw new AgentError('model_input_scope_denied');
    if (history.invalid || !history.cutSeq || history.selectionId !== session.context_selection_id)
      throw new AgentError('context_estimate_unavailable');
    const inherited = inheritedReply(db, input.sessionId, history, execution);
    if (!inherited) throw new AgentError('context_estimate_unavailable');
    const estimate = JSON.parse(String(stored.estimate_json)) as TurnContextEstimate;
    if (
      estimate.storeId !== execution.origin_store_id ||
      estimate.sessionId !== execution.session_id ||
      estimate.runId !== stored.run_id ||
      estimate.modelInputExecutionId !== input.executionId ||
      estimate.modelId !== execution.adapter_id
    )
      throw new AgentError('context_estimate_unavailable');
    return {
      ...estimate,
      storeId: input.expectedStoreId,
      sessionId: input.sessionId,
      contextSelectionId: history.selectionId,
      highWaterSeq: String(session.next_seq),
      snapshotCursor: db.metadata().lastChangeCursor,
      cumulativeUsage: db.sessionTokenUsage(input.expectedStoreId, input.sessionId),
      origin: {
        storeId: inherited.source.storeId,
        sessionId: inherited.source.sessionId,
        runId: stored.run_id,
        executionId: input.executionId,
        cutSeq: history.cutSeq,
      },
    };
  }
  const bound = identity(db, input, session, execution);
  const estimate = JSON.parse(String(stored.estimate_json)) as TurnContextEstimate;
  if (
    estimate.storeId !== input.expectedStoreId ||
    execution.origin_store_id !== input.expectedStoreId ||
    estimate.sessionId !== bound.sessionId ||
    estimate.runId !== bound.runId ||
    estimate.modelInputExecutionId !== bound.executionId ||
    estimate.modelId !== bound.modelId ||
    !['succeeded', 'failed', 'cancelled'].includes(bound.status)
  )
    throw new AgentError('context_estimate_unavailable');
  if (input.atTurnEnd) return estimate;
  if (
    estimate.contextSelectionId !== session.context_selection_id ||
    contextChanged(db, input.sessionId, estimate.snapshotCursor)
  )
    return null;
  const newUsage = db.row(
    `SELECT 1 FROM change_event c JOIN execution e ON e.id=c.object_id
     WHERE c.scope_session_id=? AND c.cursor>? AND e.kind='model' AND e.origin_store_id=?
       AND c.type IN ('execution.finished','execution.completed','execution.recovered','execution.superseded')
     LIMIT 1`,
    input.sessionId,
    BigInt(estimate.snapshotCursor),
    input.expectedStoreId,
  );
  return {
    ...estimate,
    highWaterSeq: String(session.next_seq),
    snapshotCursor: db.metadata().lastChangeCursor,
    cumulativeUsage: newUsage
      ? db.sessionTokenUsage(input.expectedStoreId, input.sessionId)
      : estimate.cumulativeUsage,
  };
}
