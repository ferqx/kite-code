import { canonicalJson } from '../../json';
import type {
  ForkContextSource,
  PendingTurnContext,
  Store,
  TurnContextEstimate,
  TurnContextProjection,
} from '../port';
import { AgentError, type Json } from '../types';
import { forkHistory } from './fork-history';
import { sealedCompletedReply } from './fork-operations';
import { identity, sessionScope } from './model-input-operations';
import type { SqliteOperations } from './operations';

const contextChanges = `('message.updated','context.selected','context.compressed',
  'context.compression.reset','context.result_applied','context.result_included',
  'execution.reconciled','execution.recovered','execution.superseded')`;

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

function contextChanged(
  db: SqliteOperations,
  sessionId: string,
  afterCursor: string,
  upperSeq?: string,
) {
  // Message updates also cover streaming rows finalized in place at the same sequence.
  // A command or an internal title completion can advance the session sequence by itself.
  return db.row(
    `SELECT 1 FROM change_event c WHERE scope_session_id=? AND cursor>?
       AND type IN ${contextChanges}
       ${
         upperSeq === undefined
           ? ''
           : `AND c.type<>'context.selected' AND (c.type<>'message.updated' OR NOT EXISTS (
         SELECT 1 FROM message m WHERE m.id=c.object_id AND m.session_id=c.scope_session_id AND m.seq>?
       ))`
}
     LIMIT 1`,
    sessionId,
    BigInt(afterCursor),
    ...(upperSeq === undefined ? [] : [BigInt(upperSeq)]),
  );
}

export function recordPendingTurnContext(
  db: SqliteOperations,
  expectedStoreId: string,
  runId: string,
  sessionId: string,
  selectionId: string,
) {
  const executionId = turnContextModel(db, { expectedStoreId, runId });
  if (!executionId) return;
  db.run(
    `INSERT INTO pending_turn_context(run_id,execution_id,selection_id,initial_selection,upper_seq,snapshot_cursor)
     SELECT ?,?,s.context_selection_id,NOT EXISTS (
       SELECT 1 FROM context_snapshot WHERE id=s.context_selection_id AND session_id=s.id AND kind='selection'
     ),s.next_seq,m.last_change_cursor
     FROM session s CROSS JOIN storage_meta m
     WHERE s.id=? AND s.context_selection_id=? AND s.delete_requested=0 AND m.singleton=1`,
    runId,
    executionId,
    sessionId,
    selectionId,
  );
}

type PendingRow = NonNullable<ReturnType<SqliteOperations['row']>>;
const pendingContextQuery = `SELECT p.*,r.session_id,r.origin_store_id,c.subject_id
  FROM pending_turn_context p JOIN run r ON r.id=p.run_id
  JOIN command c ON c.id=r.origin_command_id AND c.session_id=r.session_id
    AND c.origin_store_id=r.origin_store_id
  WHERE r.is_active=0 AND r.origin_store_id=?`;

function pendingTurnContext(row: PendingRow): PendingTurnContext {
  return {
    expectedStoreId: String(row.origin_store_id),
    sessionId: String(row.session_id),
    subjectId: String(row.subject_id),
    runId: String(row.run_id),
    executionId: String(row.execution_id),
    contextSelectionId: String(row.selection_id),
    initialSelection: row.initial_selection === 1n,
    highWaterSeq: String(row.upper_seq),
    snapshotCursor: String(row.snapshot_cursor),
  };
}

function canReplayTurnContext(db: SqliteOperations, seed: PendingTurnContext) {
  const session = db.row(
    'SELECT context_selection_id,delete_requested FROM session WHERE id=?',
    seed.sessionId,
  );
  return (
    session?.delete_requested === 0n &&
    (seed.initialSelection ||
      !!db.row(
        "SELECT 1 FROM context_snapshot WHERE id=? AND session_id=? AND kind='selection'",
        seed.contextSelectionId,
        seed.sessionId,
      )) &&
    BigInt(db.metadata().replayFloor) <= BigInt(seed.snapshotCursor) &&
    !contextChanged(db, seed.sessionId, seed.snapshotCursor, seed.highWaterSeq)
  );
}

export function assertTurnContextReplay(db: SqliteOperations, seed: PendingTurnContext) {
  const row = db.row(
    `${pendingContextQuery} AND p.execution_id=?`,
    db.identity(seed.expectedStoreId),
    seed.executionId,
  );
  if (
    !row ||
    canonicalJson(pendingTurnContext(row) as unknown as Json) !==
      canonicalJson(seed as unknown as Json) ||
    !canReplayTurnContext(db, seed)
  )
    throw new AgentError('context_estimate_unavailable');
}

export function listPendingTurnContexts(
  db: SqliteOperations,
  input: Parameters<Store['listPendingTurnContexts']>[0],
) {
  db.identity(input.expectedStoreId);
  if (!db.hasPendingTurnContext) return [];
  return db
    .rows(
      `${pendingContextQuery} AND p.snapshot_cursor>? ORDER BY p.snapshot_cursor LIMIT 8`,
      input.expectedStoreId,
      BigInt(input.afterCursor),
    )
    .map((row) => {
      const seed = pendingTurnContext(row);
      return { ...seed, historyAvailable: canReplayTurnContext(db, seed) };
    });
}

export function readPendingTurnContext(
  db: SqliteOperations,
  input: Parameters<Store['readPendingTurnContext']>[0],
) {
  db.identity(input.expectedStoreId);
  if (!db.hasPendingTurnContext) return null;
  const row = db.row(
    `${pendingContextQuery} AND p.execution_id=? AND r.session_id=?`,
    input.expectedStoreId,
    input.executionId,
    input.sessionId,
  );
  if (!row) return null;
  const session = sessionScope(db, input);
  if (session.delete_requested !== 0n) throw new AgentError('session_not_found');
  const execution = db.row('SELECT * FROM execution WHERE id=?', input.executionId);
  if (!execution || identity(db, input, session, execution).runId !== row.run_id)
    throw new AgentError('context_estimate_unavailable');
  return pendingTurnContext(row);
}

// Only a terminal forecast can be saved. A live last-known receipt may belong
// to an earlier attempt. Never promote it to this execution's measured input.
function validTurnCounts(db: SqliteOperations, value: TurnContextProjection, reading = false) {
  const count = (n: number) => Number.isSafeInteger(n) && n >= 0;
  const {
    measuredInputTokens: measured,
    estimatedInputTokens: added,
    totalInputTokens: total,
  } = value;
  if (
    value.lastActualInput ||
    value.forecastUnavailable ||
    !count(measured) ||
    !count(added) ||
    !count(total) ||
    measured + added !== total
  )
    return false;
  const parts = value.breakdown;
  // Prior to revision 3 the category weights were independent local estimates.
  if (parts) {
    const values = [
      parts.mcpTools,
      parts.systemTools,
      parts.systemPrompt,
      parts.projectFiles,
      parts.skills,
      parts.messages,
      parts.other,
    ];
    if (
      !values.every(count) ||
      ((!reading || (value.accountingVersion ?? 0) >= 3) &&
        values.reduce((sum, n) => sum + n, 0) !== total)
    )
      return false;
  }
  if (value.source === 'local_estimate')
    return measured === 0 && value.baselineExecutionId === undefined;
  if (
    value.source !== 'reported_baseline' ||
    value.baselineExecutionId !== value.modelInputExecutionId
  )
    return false;
  const receipt = db.row(
    `SELECT json_extract(result_json,'$.usage.inputTokens') AS tokens FROM execution
     WHERE id=? AND json_type(result_json,'$.usage.inputTokens') IN ('integer','real')`,
    value.modelInputExecutionId,
  );
  return receipt?.tokens != null && Number(receipt.tokens) === measured;
}

export function settlePendingTurnContext(
  db: SqliteOperations,
  input: Parameters<Store['settlePendingTurnContext']>[0],
) {
  const { seed, projection } = input;
  const row = db.row(
    `${pendingContextQuery} AND p.execution_id=?`,
    db.identity(seed.expectedStoreId),
    seed.executionId,
  );
  if (
    !row ||
    canonicalJson(pendingTurnContext(row) as unknown as Json) !==
      canonicalJson(seed as unknown as Json)
  )
    return;
  if (projection && canReplayTurnContext(db, seed)) {
    if (!validTurnCounts(db, projection)) throw new AgentError('context_estimate_changed');
    const model = db.row(
      'SELECT adapter_id,completed_cursor FROM execution WHERE id=?',
      seed.executionId,
    );
    if (
      projection.storeId !== seed.expectedStoreId ||
      projection.sessionId !== seed.sessionId ||
      projection.runId !== seed.runId ||
      projection.modelInputExecutionId !== seed.executionId ||
      projection.contextSelectionId !== seed.contextSelectionId ||
      projection.highWaterSeq !== seed.highWaterSeq ||
      projection.snapshotCursor !== seed.snapshotCursor ||
      projection.modelId !== model?.adapter_id ||
      model.completed_cursor == null ||
      BigInt(model.completed_cursor) > BigInt(seed.snapshotCursor) ||
      seed.executionId !==
        turnContextModel(db, { expectedStoreId: seed.expectedStoreId, runId: seed.runId })
    )
      throw new AgentError('context_estimate_changed');
    const estimate: TurnContextEstimate = {
      ...projection,
      cumulativeUsage: db.sessionTokenUsage(
        seed.expectedStoreId,
        seed.sessionId,
        seed.snapshotCursor,
      ),
    };
    db.run(
      'INSERT INTO turn_context_estimate(run_id,execution_id,estimate_json) VALUES(?,?,?)',
      seed.runId,
      seed.executionId,
      canonicalJson(estimate as unknown as Json),
    );
    db.event(seed.sessionId, seed.executionId, 'context.estimate_ready');
  }
  db.run('DELETE FROM pending_turn_context WHERE run_id=?', seed.runId);
}

export function contextObservationRevision(
  db: SqliteOperations,
  input: Parameters<Store['getContextObservationRevision']>[0],
) {
  db.db.run('BEGIN');
  try {
    const session = sessionScope(db, input);
    if (session.delete_requested !== 0n) throw new AgentError('session_not_found');
    const { replayFloor, lastChangeCursor } = db.metadata();
    const revision = db.row(
      `SELECT cursor FROM change_event WHERE scope_session_id=? AND
      (type IN ${contextChanges} OR type IN ('execution.finished','execution.completed','run.finished'))
      ORDER BY cursor DESC LIMIT 1`,
      input.sessionId,
    )?.cursor;
    db.db.run('COMMIT');
    return {
      revision: canonicalJson([
        String(session.context_selection_id),
        String(revision ?? ''),
        replayFloor,
      ]),
      highWaterSeq: String(session.next_seq),
      snapshotCursor: lastChangeCursor,
    };
  } catch (error) {
    return db.rollback(error);
  }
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
    contextChanged(db, sessionId, projection.snapshotCursor) ||
    !validTurnCounts(db, projection)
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
      estimate.modelId !== execution.adapter_id ||
      !validTurnCounts(db, estimate, true)
    )
      throw new AgentError('context_estimate_unavailable');
    const snapshotCursor = db.metadata().lastChangeCursor;
    return {
      ...estimate,
      storeId: input.expectedStoreId,
      sessionId: input.sessionId,
      contextSelectionId: history.selectionId,
      highWaterSeq: String(session.next_seq),
      snapshotCursor,
      cumulativeUsage: db.observedSessionTokenUsage(
        input.expectedStoreId,
        input.sessionId,
        snapshotCursor,
      ),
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
    !['succeeded', 'failed', 'cancelled'].includes(bound.status) ||
    !validTurnCounts(db, estimate, true)
  )
    throw new AgentError('context_estimate_unavailable');
  if (input.atTurnEnd) return estimate;
  if (
    estimate.contextSelectionId !== session.context_selection_id ||
    contextChanged(db, input.sessionId, estimate.snapshotCursor)
  )
    return null;
  // Current presentation is a read of current canonical Provider receipts, not
  // the accounting convention embedded in an older terminal estimate. Preserve
  // the original atTurnEnd object above without rewriting historical records.
  const snapshotCursor = db.metadata().lastChangeCursor;
  return {
    ...estimate,
    highWaterSeq: String(session.next_seq),
    snapshotCursor,
    cumulativeUsage: db.observedSessionTokenUsage(
      input.expectedStoreId,
      input.sessionId,
      snapshotCursor,
    ),
  };
}
