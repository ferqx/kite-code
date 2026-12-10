import { contextBreakdownTotal } from '../../context-estimate';
import { canonicalJson } from '../../json';
import type {
  ExpandedTurnContextSeed,
  ForkContextSource,
  Store,
  TurnContextEstimate,
  TurnContextProjection,
} from '../port';
import { AgentError, type CompressionRecord, type Json } from '../types';
import { activeCompression, historyOnlyCompression } from './compression-operations';
import { filter, selected } from './context-ranges';
import { forkHistory } from './fork-history';
import { sealedCompletedReply } from './fork-operations';
import { identity, sessionScope } from './model-input-operations';
import type { SqliteOperations } from './operations';

type Row = ReturnType<SqliteOperations['rows']>[number];
type StoredTurnContext = TurnContextEstimate & {
  node?: { cutSeq: string; compressionOrigin: string | null };
  expandedBreakdown?: TurnContextProjection['breakdown'];
  expandedUnsupported?: true;
};

function compressionOrigin(point: CompressionRecord | undefined) {
  return point
    ? canonicalJson([
        point.originStoreId,
        point.originSessionId,
        point.originCompressionId,
        point.coveredThroughSeq,
        point.inputHighWaterSeq ?? null,
        point.recentHistoryTokens ?? null,
      ])
    : null;
}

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

export function contextChanged(db: SqliteOperations, sessionId: string, afterCursor: string) {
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

/** Anchor for the latest stopped Run, verified at the same cut as the lightweight View. */
export function stoppedContextExecution(
  db: SqliteOperations,
  sessionId: string,
  runId: string,
  contextSelectionId: string,
): string | undefined {
  if (!db.hasTurnContextEstimates) return undefined;
  const checkpoint = db.row(
    `SELECT execution_id, json_extract(estimate_json,'$.snapshotCursor') AS cursor
     FROM turn_context_estimate WHERE run_id=?
       AND json_extract(estimate_json,'$.contextSelectionId')=?`,
    runId,
    contextSelectionId,
  );
  if (
    typeof checkpoint?.cursor !== 'string' ||
    BigInt(checkpoint.cursor) < BigInt(db.metadata().replayFloor) ||
    contextChanged(db, sessionId, checkpoint.cursor)
  )
    return undefined;
  return String(checkpoint.execution_id);
}

function readExpandedSeed(
  db: SqliteOperations,
  sessionId: string,
  storeId: string,
  selectionId: string,
): ExpandedTurnContextSeed | undefined {
  const row = db.row(
    `SELECT checkpoint.estimate_json FROM run
     JOIN turn_context_estimate checkpoint ON checkpoint.run_id=run.id
     WHERE run.session_id=? AND run.origin_store_id=? AND run.context_selection_id=?
       AND run.is_active=0 AND run.status='completed'
     ORDER BY run.rowid DESC LIMIT 1`,
    sessionId,
    storeId,
    selectionId,
  );
  if (!row) return;
  const snapshot = JSON.parse(String(row.estimate_json)) as StoredTurnContext;
  const tokens = snapshot.expandedUnsupported ? null : snapshot.expandedBreakdown?.messages;
  if (
    snapshot.storeId !== storeId ||
    snapshot.sessionId !== sessionId ||
    snapshot.contextSelectionId !== selectionId ||
    tokens === undefined ||
    (tokens !== null && (!Number.isSafeInteger(tokens) || tokens < 0))
  )
    return;
  return {
    tokens,
    frontier: {
      compressionId: null,
      contextSelectionId: selectionId,
      highWaterSeq: snapshot.highWaterSeq,
      snapshotCursor: snapshot.snapshotCursor,
    },
  };
}

/** A suffix can extend the accounted input only while its entire prefix still holds. */
export function readTurnContextFrontier(
  db: SqliteOperations,
  input: Parameters<Store['readTurnContextFrontier']>[0],
) {
  db.db.run('BEGIN');
  try {
    const session = sessionScope(db, input);
    const contextSelectionId = String(session.context_selection_id);
    const highWaterSeq = String(session.next_seq);
    const { lastChangeCursor: snapshotCursor, replayFloor } = db.metadata();
    const compressionId = input.expanded
      ? null
      : (activeCompression(db, input.sessionId, contextSelectionId, highWaterSeq)?.id ?? null);
    const prev = input.previous;
    const valid =
      !prev ||
      (prev.contextSelectionId === contextSelectionId &&
        prev.compressionId === compressionId &&
        BigInt(prev.highWaterSeq) <= BigInt(highWaterSeq) &&
        BigInt(prev.snapshotCursor) >= BigInt(replayFloor) &&
        BigInt(prev.snapshotCursor) <= BigInt(snapshotCursor) &&
        (!input.unchanged || !contextChanged(db, input.sessionId, prev.snapshotCursor)) &&
        !db.row(
          `SELECT 1 FROM change_event c
           LEFT JOIN message m ON c.type='message.updated' AND m.id=c.object_id
           LEFT JOIN context_snapshot s
             ON c.type IN ('context.result_applied','context.result_included') AND s.id=c.object_id
           WHERE c.scope_session_id=? AND c.cursor>? AND (
             (c.type='message.updated' AND (m.seq IS NULL OR m.seq<=?)) OR
             (c.type IN ('context.result_applied','context.result_included')
               AND (s.seq IS NULL OR s.seq<=?)) OR
             c.type IN ('context.selected','execution.reconciled','execution.recovered','execution.superseded')
             OR (?=0 AND c.type IN ('context.compressed','context.compression.reset'))
             OR (?=1 AND c.type='run.finished' AND EXISTS (
               SELECT 1 FROM run r WHERE r.id=c.object_id AND r.status IN ('interrupted','cancelled','failed')
             ))
           ) LIMIT 1`,
          input.sessionId,
          BigInt(prev.snapshotCursor),
          BigInt(prev.highWaterSeq),
          BigInt(prev.highWaterSeq),
          input.expanded ? 1 : 0,
          input.expanded ? 1 : 0,
        ));
    const frontier =
      valid && session.delete_requested === 0n
        ? {
            contextSelectionId,
            highWaterSeq,
            snapshotCursor,
            compressionId,
            hasAddedHistory:
              prev !== undefined &&
              highWaterSeq !== prev.highWaterSeq &&
              !!(
                db.row(
                  `SELECT 1 FROM message WHERE session_id=? AND seq>? AND status='complete'
                   AND ${historyOnlyCompression()} LIMIT 1`,
                  input.sessionId,
                  BigInt(prev.highWaterSeq),
                ) ||
                db.row(
                  `SELECT 1 FROM context_snapshot WHERE session_id=? AND seq>? AND kind='result_ref'
                   AND COALESCE(json_extract(request_json,'$.pendingInput'),0)=0 LIMIT 1`,
                  input.sessionId,
                  BigInt(prev.highWaterSeq),
                )
              ),
            ...(input.unchanged
              ? { cumulativeUsage: db.sessionTokenUsage(input.expectedStoreId, input.sessionId) }
              : {}),
            ...(input.expanded && !prev && db.hasTurnContextEstimates
              ? {
                  expandedSeed: readExpandedSeed(
                    db,
                    input.sessionId,
                    input.expectedStoreId,
                    contextSelectionId,
                  ),
                }
              : {}),
          }
        : null;
    db.db.run('COMMIT');
    return frontier;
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
  expanded?: TurnContextProjection,
  expandedUnsupported?: true,
) {
  const { sessionId, modelInputExecutionId: executionId } = projection;
  const session = db.row(
    'SELECT id,context_selection_id,delete_requested,next_seq FROM session WHERE id=?',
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
  const estimate: StoredTurnContext = {
    ...projection,
    highWaterSeq: String(session.next_seq),
    snapshotCursor: cursor,
    cumulativeUsage: db.sessionTokenUsage(expectedStoreId, sessionId),
    node: {
      cutSeq: contextCut(db, selected(db, session), String(session.next_seq)),
      compressionOrigin: compressionOrigin(
        activeCompression(db, sessionId, projection.contextSelectionId, String(session.next_seq)),
      ),
    },
    ...(expanded?.source === 'local_estimate' &&
    expanded.modelInputExecutionId === executionId &&
    expanded.contextSelectionId === projection.contextSelectionId &&
    expanded.snapshotCursor === projection.snapshotCursor &&
    expanded.highWaterSeq === projection.highWaterSeq
      ? { expandedBreakdown: expanded.breakdown }
      : expandedUnsupported
        ? { expandedUnsupported }
        : {}),
  };
  db.run(
    'INSERT INTO turn_context_estimate(run_id,execution_id,estimate_json) VALUES(?,?,?)',
    runId,
    executionId,
    canonicalJson(estimate as unknown as Json),
  );
}

function localExpandedEstimate(
  estimate: TurnContextEstimate,
  breakdown: NonNullable<StoredTurnContext['expandedBreakdown']>,
): TurnContextEstimate {
  const { baselineExecutionId: _baseline, modelBindingDigest: _binding, ...local } = estimate;
  const total = contextBreakdownTotal(breakdown);
  return {
    ...local,
    source: 'local_estimate',
    measuredInputTokens: 0,
    estimatedInputTokens: total,
    totalInputTokens: total,
    breakdown,
    ...(estimate.usableInputTokens ? { utilization: total / estimate.usableInputTokens } : {}),
  };
}

function contextCut(db: SqliteOperations, selection: ReturnType<typeof selected>, upper: string) {
  const visible = filter(selection, 'seq');
  const latestMessage = db.row(
    `SELECT seq FROM message
     WHERE session_id=? AND status='complete' AND seq<=? AND ${visible.sql} AND ${historyOnlyCompression()}
     ORDER BY seq DESC LIMIT 1`,
    selection.sessionId,
    BigInt(upper),
    ...visible.args,
  );
  const latestIncludedResult = db.row(
    `SELECT seq FROM context_snapshot WHERE session_id=? AND kind='result_ref'
     AND COALESCE(json_extract(request_json,'$.pendingInput'),0)=0 AND seq<=? AND ${visible.sql}
     ORDER BY seq DESC LIMIT 1`,
    selection.sessionId,
    BigInt(upper),
    ...visible.args,
  );
  const messageSeq = BigInt(latestMessage?.seq ?? 0);
  const sourceSeq = BigInt(latestIncludedResult?.seq ?? 0);
  return String(messageSeq > sourceSeq ? messageSeq : sourceSeq);
}

function rewoundNodeMatches(
  db: SqliteOperations,
  session: Row,
  estimate: TurnContextEstimate,
  node: NonNullable<StoredTurnContext['node']>,
  originalSelectionId = estimate.contextSelectionId,
) {
  const current = selected(db, session);
  if (
    (current.boundarySeq !== node.cutSeq &&
      (BigInt(current.boundarySeq) < BigInt(node.cutSeq) ||
        contextCut(db, current, current.boundarySeq) !== node.cutSeq)) ||
    node.compressionOrigin !==
      compressionOrigin(
        activeCompression(db, current.sessionId, current.id, String(session.next_seq)),
      )
  )
    return false;
  const original = selected(db, { ...session, context_selection_id: originalSelectionId });
  const upper = BigInt(node.cutSeq);
  const throughCut = (selection: typeof current) => {
    const intervals = [
      ...selection.ranges,
      { afterSeq: selection.tailFromSeq, throughSeq: node.cutSeq },
    ];
    const merged: { afterSeq: string; throughSeq: string }[] = [];
    for (const { afterSeq, throughSeq } of intervals) {
      const end = BigInt(throughSeq) < upper ? throughSeq : node.cutSeq;
      if (BigInt(afterSeq) >= BigInt(end)) continue;
      const previous = merged.at(-1);
      if (previous?.throughSeq === afterSeq) previous.throughSeq = end;
      else merged.push({ afterSeq, throughSeq: end });
    }
    return canonicalJson(merged);
  };
  if (throughCut(original) !== throughCut(current)) return false;
  const mark = db.row(
    "SELECT cursor FROM change_event WHERE scope_session_id=? AND object_id=? AND type='context.selected'",
    current.sessionId,
    current.id,
  );
  if (
    !mark ||
    BigInt(estimate.snapshotCursor) < BigInt(db.metadata().replayFloor) ||
    contextChanged(db, current.sessionId, String(mark.cursor))
  )
    return false;
  return !db.row(
    `SELECT 1 FROM change_event c
     LEFT JOIN message m ON c.type='message.updated' AND m.id=c.object_id
     LEFT JOIN context_snapshot s
       ON c.type IN ('context.result_applied','context.result_included') AND s.id=c.object_id
     WHERE c.scope_session_id=? AND c.cursor>? AND (
       (c.type='message.updated' AND (m.seq IS NULL OR m.seq<=?)) OR
       (c.type IN ('context.result_applied','context.result_included') AND (s.seq IS NULL OR s.seq<=?))
     )
     LIMIT 1`,
    current.sessionId,
    BigInt(estimate.snapshotCursor),
    upper,
    upper,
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
    if (history.invalid || !history.cutSeq) throw new AgentError('context_estimate_unavailable');
    const inherited = inheritedReply(db, input.sessionId, history, execution);
    if (!inherited) throw new AgentError('context_estimate_unavailable');
    const {
      node,
      expandedBreakdown,
      expandedUnsupported: _expandedUnsupported,
      ...estimate
    } = JSON.parse(String(stored.estimate_json)) as StoredTurnContext;
    if (
      estimate.storeId !== execution.origin_store_id ||
      estimate.sessionId !== execution.session_id ||
      estimate.runId !== stored.run_id ||
      estimate.modelInputExecutionId !== input.executionId ||
      estimate.modelId !== execution.adapter_id
    )
      throw new AgentError('context_estimate_unavailable');
    const rewound = history.selectionId !== session.context_selection_id;
    const expanded =
      rewound &&
      node &&
      node.compressionOrigin !== null &&
      expandedBreakdown &&
      rewoundNodeMatches(
        db,
        session,
        estimate,
        { ...node, compressionOrigin: null },
        history.selectionId,
      )
        ? localExpandedEstimate(estimate, expandedBreakdown)
        : undefined;
    if (
      rewound &&
      (!node ||
        node.cutSeq !== String(inherited.copy.seq) ||
        (!expanded && !rewoundNodeMatches(db, session, estimate, node, history.selectionId)))
    )
      throw new AgentError('context_estimate_unavailable');
    return {
      ...(input.atTurnEnd ? estimate : (expanded ?? estimate)),
      storeId: input.expectedStoreId,
      sessionId: input.sessionId,
      contextSelectionId: String(session.context_selection_id),
      highWaterSeq: String(session.next_seq),
      snapshotCursor: db.metadata().lastChangeCursor,
      cumulativeUsage: db.sessionTokenUsage(input.expectedStoreId, input.sessionId),
      origin: {
        storeId: inherited.source.storeId,
        sessionId: inherited.source.sessionId,
        runId: stored.run_id,
        executionId: input.executionId,
        cutSeq: rewound ? selected(db, session).boundarySeq : history.cutSeq,
      },
    };
  }
  const bound = identity(db, input, session, execution);
  const {
    node,
    expandedBreakdown,
    expandedUnsupported: _expandedUnsupported,
    ...estimate
  } = JSON.parse(String(stored.estimate_json)) as StoredTurnContext;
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
  const expanded =
    node &&
    node.compressionOrigin !== null &&
    expandedBreakdown &&
    estimate.contextSelectionId !== session.context_selection_id &&
    rewoundNodeMatches(db, session, estimate, { ...node, compressionOrigin: null })
      ? localExpandedEstimate(estimate, expandedBreakdown)
      : undefined;
  if (
    estimate.contextSelectionId === session.context_selection_id
      ? contextChanged(db, input.sessionId, estimate.snapshotCursor)
      : !expanded && (!node || !rewoundNodeMatches(db, session, estimate, node))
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
    ...(expanded ?? estimate),
    contextSelectionId: String(session.context_selection_id),
    highWaterSeq: String(session.next_seq),
    snapshotCursor: db.metadata().lastChangeCursor,
    cumulativeUsage: newUsage
      ? db.sessionTokenUsage(input.expectedStoreId, input.sessionId)
      : estimate.cumulativeUsage,
  };
}
