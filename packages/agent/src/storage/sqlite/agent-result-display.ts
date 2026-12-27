import type { Store } from '../port';
import type { MessageRecord, SessionHistoryEntry } from '../types';
import {
  childBatchMemberReason,
  childBatchSummaryPositionsSql,
  readChildBatchSummary,
} from './child-batch-summary';
import {
  manualCompressionFailureMessage,
  manualCompressionFailurePositionsSql,
} from './compression-display';
import { conversationHistoryWhere } from './context-selection-operations';
import type { SqliteOperations } from './operations';
import { intentBytesSql } from './request-bodies';
import {
  agentCompletionWakeSql,
  dispatchHasBatchStatusSql,
  linkedReportFitsActiveRunSql,
  pendingResultDeliverySql,
  resultMailPredicate,
} from './result-mail';

type AgentResult = NonNullable<MessageRecord['agentResult']>;

const safeJson = (column: string) => `CASE WHEN json_valid(${column}) THEN ${column} ELSE '{}' END`;

/** The public position needs an actual opening user message, regardless of Run activity. */
function openingUserTurnSql(): string {
  const receipt = safeJson('input.receipt_json');
  const message = safeJson('opening.source_json');
  return `FROM message opening
    JOIN run turn ON turn.id=opening.run_id AND turn.session_id=opening.session_id
    JOIN session root ON root.id=turn.session_id AND root.root_id=root.id AND root.parent_id IS NULL
    JOIN command input ON input.id=turn.origin_command_id AND input.session_id=turn.session_id
      AND input.origin_store_id=turn.origin_store_id AND input.root_work_command_id=turn.root_work_command_id
      AND input.root_work_seq=turn.root_work_seq AND input.status='applied'
      AND input.agent_source_execution_id IS NULL AND input.agent_carrier_execution_id IS NULL
    JOIN command creator ON creator.session_id=root.id AND creator.kind='session.create'
      AND creator.status='applied' AND creator.subject_id=input.subject_id
    WHERE opening.role='user' AND opening.status='complete' AND opening.fork_source_message_id IS NULL
      AND opening.seq>input.seq AND input.kind=json_extract(${safeJson('input.request_json')},'$.kind')
      AND json_extract(${receipt},'$.runId')=turn.id
      AND (input.kind='run.start' OR (input.kind='input.follow_up'
        AND json_extract(${receipt},'$.messageId')=opening.id
        AND input.input_context_selection_id=turn.context_selection_id
        AND json_extract(${message},'$.inputKind')='input.follow_up'))
      AND json_extract(${message},'$.originCommandId')=input.id
      AND json_type(${message},'$.sourceIds')='array' AND json_array_length(${message},'$.sourceIds')=1
      AND json_extract(${message},'$.sourceIds[0]')=input.id`;
}

/** Seal the latest applied user turn at idle report admission, inside the owner transaction. */
export function latestReportConversationTurn(
  db: SqliteOperations,
  scope: { sessionId: string; storeId: string; subjectId: string; selectionId: string },
): string | undefined {
  const row = db.row(
    `SELECT turn.id ${openingUserTurnSql()}
      AND opening.session_id=? AND turn.origin_store_id=? AND input.subject_id=?
      AND turn.context_selection_id=? AND root.context_selection_id=turn.context_selection_id
      AND root.delete_requested=0
      ORDER BY opening.seq DESC LIMIT 1`,
    scope.sessionId,
    scope.storeId,
    scope.subjectId,
    scope.selectionId,
  );
  return typeof row?.id === 'string' ? row.id : undefined;
}

/** Validate the saved position against its original scope when reading the report. */
function sealedReportConversationTurnSql(report: string, source: string): string {
  const turn = `json_extract(${safeJson(`${report}.receipt_json`)},'$.conversationTurnId')`;
  return `(SELECT turn.id ${openingUserTurnSql()}
    AND turn.id=${turn} AND turn.session_id=${report}.session_id
    AND turn.origin_store_id=${report}.origin_store_id AND input.subject_id=${report}.subject_id
    AND turn.context_selection_id=${source}.selection_id AND opening.seq<${source}.seq LIMIT 1)`;
}

/** Exact original dispatch Run used by both the result row and the fast Run view. */
function originalDispatchRun(targetId: string): string {
  const reportRequest = safeJson('report.request_json');
  const reportReceipt = safeJson('report.receipt_json');
  const sourceRequest = safeJson('s.request_json');
  const subscription = safeJson('e.after_turn_json');
  const parentRun = `json_extract(${reportRequest},'$.parentRunId')`;
  return `CASE WHEN (${agentCompletionWakeSql('report')}='per_result' OR ${dispatchHasBatchStatusSql('report')})
    AND ${parentRun}=json_extract(${subscription},'$.parentRunId')
    AND ${parentRun}=json_extract(${sourceRequest},'$.agentCompletion.dispatchRunId')
    AND json_extract(${sourceRequest},'$.agentCompletion')=json_extract(${reportReceipt},'$.agentCompletion')
    AND ${parentRun}<>${targetId}
    AND EXISTS(SELECT 1 FROM execution tool WHERE tool.id=e.parent_execution_id
      AND tool.id=json_extract(${subscription},'$.sourceExecutionId')
      AND tool.run_id=${parentRun} AND tool.kind='tool' AND tool.state='succeeded'
      AND tool.session_id=e.session_id AND tool.origin_store_id=e.origin_store_id
      AND tool.root_work_command_id=e.root_work_command_id AND tool.root_work_seq=e.root_work_seq)
    THEN ${parentRun} END`;
}

function consumeRequestMatchesSource(carrier: string): string {
  const request = safeJson('consume.request_json');
  const source = safeJson('s.request_json');
  return `json_extract(${request},'$.executionId')=${carrier}.id
    AND json_extract(${request},'$.resultRevision')=CAST(s.result_revision AS TEXT)
    AND json_extract(${request},'$.contextSelectionId')=s.selection_id
    AND json_extract(${request},'$.targetRunId') IS json_extract(${source},'$.targetRunId')`;
}

/** The applied report and its exact consume Command must both bind the readable Source. */
function acceptedReportSource(): string {
  // Keep each JSON operation safe even if SQLite changes its predicate evaluation order.
  const source = safeJson('s.request_json');
  const result = safeJson('e.result_json');
  const request = safeJson('report.request_json');
  const receipt = safeJson('report.receipt_json');
  const consumeReceipt = safeJson('consume.receipt_json');
  return `json_extract(${receipt},'$.mode')='idle_new_turn'
    AND json_extract(${receipt},'$.outcome')='report_started'
    AND json_extract(${receipt},'$.sourceId')=s.id
    AND json_extract(${receipt},'$.executionId')=e.id
    AND json_extract(${receipt},'$.resultRevision')=CAST(s.result_revision AS TEXT)
    AND json_extract(${receipt},'$.contextSelectionId')=s.selection_id
    AND json_extract(${request},'$.executionId')=e.id
    AND json_extract(${request},'$.resultRevision')=CAST(s.result_revision AS TEXT)
    AND json_extract(${request},'$.contextSelectionId')=s.selection_id
    AND COALESCE(json_extract(${source},'$.pendingInput'),0)=0
    AND COALESCE(json_extract(${source},'$.statusOnly'),0)=0
    AND COALESCE(json_extract(${source},'$.diagnostic'),0)=0
    AND json_type(${result},'$.content')='text'
    AND json_extract(${result},'$.outcome')=e.state
    AND EXISTS(SELECT 1 FROM command consume WHERE consume.id='consume-'||report.id
      AND consume.kind='job_result.consume' AND consume.status='applied'
      AND consume.session_id=s.session_id AND consume.origin_store_id=s.origin_store_id
      AND consume.subject_id=s.subject_id
      AND json_extract(${consumeReceipt},'$.sourceId')=s.id
      AND json_extract(${consumeReceipt},'$.executionId')=e.id
      AND json_extract(${consumeReceipt},'$.resultRevision')=CAST(s.result_revision AS TEXT)
      AND ${consumeRequestMatchesSource('e')})`;
}

function acceptedAgentReportSql(target: string, expression: string): string {
  const receipt = safeJson('report.receipt_json');
  return `(SELECT ${expression}
    FROM command report JOIN execution e ON e.id=report.agent_source_execution_id
    JOIN context_snapshot s ON s.id=json_extract(${receipt},'$.sourceId') AND s.kind='result_ref'
      AND s.inclusion='automatic' AND s.session_id=e.session_id AND s.origin_store_id=e.origin_store_id
      AND s.subject_id=report.subject_id AND s.execution_id=e.id AND s.result_revision=e.result_revision
      AND s.selection_id=${target}.context_selection_id
      AND json_extract(${safeJson('s.request_json')},'$.targetRunId')=${target}.id
    WHERE report.id=${target}.origin_command_id AND report.status='applied' AND ${resultMailPredicate('report', 'e')}
      AND report.session_id=${target}.session_id AND report.origin_store_id=${target}.origin_store_id
      AND report.root_work_command_id=${target}.root_work_command_id AND report.root_work_seq=${target}.root_work_seq
      AND report.mail_target_run_id=${target}.id AND report.mail_received_run_id=${target}.id
      AND report.mail_received_selection_id=s.selection_id AND json_extract(${receipt},'$.receivedSourceId')=s.id
      AND json_extract(${receipt},'$.runId')=${target}.id AND e.delivery='consumed'
      AND e.state IN('succeeded','failed','cancelled','outcome_unknown')
      AND ${acceptedReportSource()})`;
}

export function acceptedAgentReportPositionSql(target: string): string {
  return acceptedAgentReportSql(
    target,
    `json_object('agentContinuationOf', ${originalDispatchRun(`${target}.id`)},
      'conversationTurnId', ${sealedReportConversationTurnSql('report', 's')})`,
  );
}

/** Historical evidence uses the original persisted acceptance, independent of today's selector. */
export function readOriginalAgentReport(
  db: SqliteOperations,
  input: Parameters<Store['readOriginalAgentReport']>[0],
) {
  db.identity(input.expectedStoreId);
  const row = db.row(
    `WITH candidate AS (
      SELECT r.*, ${acceptedAgentReportSql('r', originalDispatchRun('r.id'))} AS parent_run_id,
        json_extract(${safeJson('c.receipt_json')},'$.receivedSourceId') AS source_id
      FROM run r JOIN session s ON s.id=r.session_id AND s.parent_id IS NULL
      JOIN command creator ON creator.session_id=s.id AND creator.kind='session.create'
        AND creator.status='applied' AND creator.subject_id=?
      JOIN command c ON c.id=r.origin_command_id AND c.subject_id=creator.subject_id
      JOIN execution e ON e.id=c.agent_source_execution_id
        AND e.state IN('succeeded','failed','cancelled')
      WHERE r.id=? AND r.session_id=? AND r.origin_store_id=?
    ) SELECT p.id AS parent_run_id,t.source_id FROM candidate t
      JOIN run p ON p.id=t.parent_run_id AND p.session_id=t.session_id
      AND p.origin_store_id=t.origin_store_id AND p.context_selection_id=t.context_selection_id
      AND p.root_work_command_id=t.root_work_command_id AND p.root_work_seq=t.root_work_seq
      AND p.config_json=t.config_json AND p.status='completed' AND p.is_active=0`,
    input.subjectId,
    input.runId,
    input.sessionId,
    input.originStoreId,
  );
  return typeof row?.parent_run_id === 'string' && typeof row.source_id === 'string'
    ? { parentRunId: row.parent_run_id, sourceId: row.source_id }
    : null;
}

/** A new active grouped wake exposes its receipt once its exact inbox batch has settled. */
function groupedReceiptReady(): string {
  return `(target.is_active=0 OR NOT COALESCE(${dispatchHasBatchStatusSql('report')},0) OR NOT EXISTS(
    SELECT 1 FROM command sibling
    JOIN execution pending ON pending.id=sibling.agent_source_execution_id AND ${resultMailPredicate('sibling', 'pending')}
    WHERE sibling.session_id=target.session_id AND sibling.origin_store_id=target.origin_store_id
      AND sibling.subject_id=report.subject_id AND sibling.mail_selection_id=target.context_selection_id
      AND sibling.status='accepted' AND sibling.cancelled=0 AND sibling.mail_received_run_id IS NULL
      AND pending.context_selection_id=target.context_selection_id
      AND ((sibling.root_work_command_id=target.root_work_command_id AND sibling.root_work_seq=target.root_work_seq
        AND json_extract(${safeJson('sibling.request_json')},'$.parentRunId')=json_extract(${safeJson('report.request_json')},'$.parentRunId'))
        OR ${linkedReportFitsActiveRunSql('sibling', 'pending', 'target')})
      AND ${pendingResultDeliverySql('sibling', 'pending')}
    ))`;
}

/** Join stored messages with read-only history positions that have no Message row. */
function publicMessagePositions(
  db: SqliteOperations,
  sessionId: string,
  afterSeq: string,
  upperSeq: string,
  limit: number,
  ids?: string[],
  newestFirst = false,
  historyOnly = false,
) {
  const sourceRequest = safeJson('s.request_json');
  const reportReceipt = safeJson('report.receipt_json');
  const byId = ids ? ` AND id IN (${ids.map(() => '?').join(',') || 'NULL'})` : '';
  const visible = conversationHistoryWhere(db, sessionId, 'seq');
  return [
    `WITH accepted AS (
      SELECT DISTINCT s.id,s.seq,target.started_at AS result_created_at,
        ${originalDispatchRun('target.id')} AS parent_run_id,
        ${sealedReportConversationTurnSql('report', 's')} AS conversation_turn_id
      FROM context_snapshot s
      JOIN execution e ON e.id=s.execution_id AND e.kind='job'
        AND e.session_id=s.session_id AND e.origin_store_id=s.origin_store_id
        AND e.result_revision=s.result_revision AND e.delivery='consumed'
        AND e.state IN('succeeded','failed','cancelled','outcome_unknown')
      JOIN session child ON child.id=e.child_session_id AND child.parent_id=e.session_id
        AND child.root_id=e.root_session_id
      JOIN command origin ON origin.id=e.origin_command_id
        AND origin.origin_store_id=s.origin_store_id AND origin.session_id=e.session_id
        AND origin.subject_id=s.subject_id AND origin.kind='operation.agent'
        AND origin.root_work_command_id=e.root_work_command_id AND origin.root_work_seq=e.root_work_seq
      JOIN run target ON target.id=json_extract(${sourceRequest},'$.targetRunId')
        AND target.session_id=s.session_id AND target.origin_store_id=s.origin_store_id
        AND target.context_selection_id=s.selection_id
      JOIN command report ON report.id=target.origin_command_id AND report.session_id=s.session_id
        AND report.kind IN('job.report','job.report.continue') AND report.status='applied'
        AND report.origin_store_id=s.origin_store_id AND report.subject_id=s.subject_id
        AND target.id=json_extract(${reportReceipt},'$.runId')
      WHERE s.session_id=? AND s.kind='result_ref' AND s.inclusion='automatic'
        AND ${acceptedReportSource()}
        AND ${groupedReceiptReady()}
    ), transcript AS (SELECT id,seq,run_id,'message' AS display_kind,NULL AS result_created_at,
      NULL AS parent_run_id,NULL AS conversation_turn_id,session_id,NULL AS run_status,
      NULL AS reason,NULL AS origin_command_id FROM message
      WHERE session_id=? AND seq>? AND seq<=? AND status<>'startup_withdrawn'${byId}
        AND (status<>'incomplete' OR role<>'assistant' OR NOT EXISTS (
          SELECT 1 FROM execution e
          WHERE e.id=json_extract(message.source_json,'$.sourceIds[0]')
            AND message.id='partial_'||e.id AND e.session_id=message.session_id
            AND e.run_id=message.run_id AND e.kind='model' AND e.state='cancelled'
            AND json_extract(e.result_json,'$.code')='model_interrupted_by_steer'
        ))
    UNION ALL SELECT id,seq,NULL,'agent_result',result_created_at,parent_run_id,conversation_turn_id,
      NULL,NULL,NULL,NULL FROM accepted WHERE seq>? AND seq<=?${byId}
    UNION ALL SELECT id,seq,run_id,'manual_compression',NULL,NULL,NULL,
      session_id,run_status,reason,origin_command_id
      FROM (${manualCompressionFailurePositionsSql}) WHERE 1=1${byId}
    UNION ALL SELECT id,seq,NULL,'child_batch_summary',NULL,parent_run_id,NULL,session_id,NULL,NULL,NULL
      FROM (${childBatchSummaryPositionsSql}) WHERE 1=1${byId})
    SELECT ${historyOnly ? 'id, run_id, seq' : '*'} FROM transcript WHERE ${visible.sql}
    ORDER BY seq ${newestFirst ? 'DESC' : 'ASC'} LIMIT ?`,
    sessionId,
    sessionId,
    afterSeq,
    upperSeq,
    ...(ids ?? []),
    afterSeq,
    upperSeq,
    ...(ids ?? []),
    sessionId,
    afterSeq,
    upperSeq,
    ...(ids ?? []),
    sessionId,
    afterSeq,
    upperSeq,
    ...(ids ?? []),
    ...visible.args,
    limit,
  ] as const;
}

/** Group adjacent physical messages of the same Run. Other public events have their own slot. */
export function* readPublicMessageEntries(
  db: SqliteOperations,
  sessionId: string,
  afterSeq: string,
  upperSeq: string,
) {
  const [sql, ...args] = publicMessagePositions(
    db,
    sessionId,
    afterSeq,
    upperSeq,
    -1,
    undefined,
    false,
    true,
  );
  const entries: SessionHistoryEntry[] = [];
  yield* db.scan(
    (row) => {
      const runId = row.run_id == null ? null : String(row.run_id);
      const seq = String(row.seq);
      const previous = entries.at(-1);
      if (previous && runId !== null && previous.runId === runId) {
        previous.lastSeq = seq;
        previous.count++;
      } else {
        if (entries.length === 256) return false;
        entries.push({ id: String(row.id), runId, firstSeq: seq, lastSeq: seq, count: 1 });
      }

      return true;
    },
    sql,
    ...args,
  );
  return entries;
}

/** Only result Sources taken by the anchor's continuation can share its receipt. */
function readCompletionBatch(
  db: SqliteOperations,
  result: Pick<AgentResult, 'executionId' | 'childSessionId' | 'outcome'>,
  targetRunId: string,
): AgentResult['completionBatch'] {
  const receipt = safeJson('report.receipt_json');
  const request = safeJson('report.request_json');
  const anchorRequest = safeJson('anchor.request_json');
  const consume = safeJson('consume.receipt_json');
  const adoption = safeJson('s.request_json');
  const subscription = safeJson('peer.after_turn_json');
  const decision = safeJson('tool.decision_source_json');
  const modelResult = safeJson('model.result_json');
  // Sibling Tools are recorded concurrently. Use the bound Model's committed call
  // order when it is provable; leave the existing ordering for older receipts.
  const rows = db.rows(
    `SELECT peer.id,peer.child_session_id,peer.state,peer.origin_store_id,peer.result_json,peer.delivery_reason,child.title,
      (SELECT MIN(CAST(call.key AS INTEGER)) FROM json_each(${modelResult},'$.toolCalls') call
       WHERE json_type(${modelResult},'$.toolCalls')='array'
         AND json_extract(${safeJson('call.value')},'$.id')=tool.call_id
         AND json_extract(${safeJson('call.value')},'$.name')=tool.adapter_id
       HAVING COUNT(*)=1) AS call_position
      FROM run target
      JOIN command anchor ON anchor.id=target.origin_command_id AND anchor.agent_source_execution_id=?
      JOIN run parent ON parent.id=json_extract(${anchorRequest},'$.parentRunId')
        AND parent.session_id=target.session_id AND parent.origin_store_id=target.origin_store_id
        AND parent.root_work_command_id=target.root_work_command_id
        AND parent.root_work_seq=target.root_work_seq
      JOIN command report ON report.session_id=target.session_id AND report.origin_store_id=target.origin_store_id
        AND report.subject_id=anchor.subject_id AND report.status='applied'
        AND report.mail_target_run_id=target.id AND report.mail_received_run_id=target.id
        AND report.mail_received_selection_id=target.context_selection_id
        AND json_extract(${receipt},'$.runId')=target.id
      JOIN run dispatch ON dispatch.id=json_extract(${request},'$.parentRunId')
        AND dispatch.session_id=report.session_id AND dispatch.origin_store_id=report.origin_store_id
        AND dispatch.root_work_command_id=report.root_work_command_id AND dispatch.root_work_seq=report.root_work_seq
        AND (dispatch.id=parent.id OR (dispatch.id<>target.id AND dispatch.context_selection_id=target.context_selection_id
          AND ${dispatchHasBatchStatusSql('anchor')} AND ${dispatchHasBatchStatusSql('report')}))
      JOIN execution peer ON peer.id=report.agent_source_execution_id AND ${resultMailPredicate('report', 'peer')}
        AND peer.delivery='consumed' AND peer.state IN('succeeded','failed','cancelled')
        AND json_extract(${safeJson('peer.result_json')},'$.outcome')=peer.state
      JOIN execution tool ON tool.id=peer.parent_execution_id AND tool.run_id=dispatch.id
        AND tool.kind='tool' AND tool.state='succeeded'
        AND tool.session_id=peer.session_id AND tool.origin_store_id=peer.origin_store_id
        AND tool.root_work_command_id=peer.root_work_command_id AND tool.root_work_seq=peer.root_work_seq
        AND tool.id=json_extract(${subscription},'$.sourceExecutionId')
      LEFT JOIN execution model ON model.id=json_extract(${decision},'$.modelExecutionId')
        AND model.kind='model' AND model.state='succeeded' AND model.dispatched=1
        AND model.session_id=tool.session_id AND model.run_id=tool.run_id
        AND model.origin_store_id=tool.origin_store_id AND model.origin_command_id=tool.origin_command_id
        AND model.root_work_command_id=tool.root_work_command_id AND model.root_work_seq=tool.root_work_seq
        AND model.step_id=tool.step_id
      JOIN context_snapshot s ON s.id=json_extract(${receipt},'$.sourceId') AND s.kind='result_ref'
        AND s.id=json_extract(${receipt},'$.receivedSourceId') AND s.inclusion='automatic'
        AND s.session_id=peer.session_id AND s.origin_store_id=peer.origin_store_id
        AND s.subject_id=report.subject_id AND s.selection_id=target.context_selection_id
        AND s.execution_id=peer.id AND s.result_revision=peer.result_revision
        AND json_extract(${adoption},'$.targetRunId')=target.id
        AND COALESCE(json_extract(${adoption},'$.pendingInput'),0)=0
        AND COALESCE(json_extract(${adoption},'$.statusOnly'),0)=0
        AND COALESCE(json_extract(${adoption},'$.diagnostic'),0)=0
      JOIN command consume ON consume.id='consume-'||report.id
        AND consume.kind='job_result.consume' AND consume.status='applied'
        AND consume.session_id=s.session_id AND consume.origin_store_id=s.origin_store_id
        AND consume.subject_id=s.subject_id AND json_extract(${consume},'$.sourceId')=s.id
        AND json_extract(${consume},'$.executionId')=peer.id
        AND json_extract(${consume},'$.resultRevision')=CAST(s.result_revision AS TEXT)
        AND ${consumeRequestMatchesSource('peer')}
      JOIN session child ON child.id=peer.child_session_id
      WHERE target.id=? AND ${agentCompletionWakeSql('anchor')}='after_parent_turn'
      ORDER BY CASE WHEN call_position IS NOT NULL THEN model.rowid ELSE tool.rowid END,
        call_position,tool.rowid,peer.rowid`,
    result.executionId,
    targetRunId,
  );
  const members: NonNullable<AgentResult['completionBatch']> = [];
  for (const row of rows) {
    const outcome = row.state;
    if (outcome !== 'succeeded' && outcome !== 'failed' && outcome !== 'cancelled') return;
    const reason = childBatchMemberReason(db, row);
    members.push({
      executionId: String(row.id),
      childSessionId: String(row.child_session_id),
      name: String(row.title),
      outcome,
      ...(reason ? { reason } : {}),
    });
  }
  const anchor = members.find(({ executionId }) => executionId === result.executionId);
  if (
    members.length > 1 &&
    anchor?.childSessionId === result.childSessionId &&
    anchor.outcome === result.outcome
  )
    return members;
  return undefined;
}

export function* readPublicMessages(
  db: SqliteOperations,
  sessionId: string,
  afterSeq: string,
  upperSeq: string,
  limit: number,
  ids?: string[],
  newestFirst = false,
): import('./read-plan').ReadPlan<MessageRecord[]> {
  return yield* projectPublicMessages(
    db,
    sessionId,
    yield* db.batch(
      ...publicMessagePositions(db, sessionId, afterSeq, upperSeq, limit, ids, newestFirst),
    ),
  );
}

export function* readPublicMessageWindow(
  db: SqliteOperations,
  sessionId: string,
  upperSeq: string,
  limit: number,
  { opening, anchor }: { opening: boolean; anchor?: 'turn' },
) {
  const positions = yield* db.batch(
    ...publicMessagePositions(db, sessionId, '0', upperSeq, limit + 1, undefined, true),
  );
  let hasEarlier = positions.length > limit;
  if (hasEarlier) positions.pop();
  const openingInputs = () =>
    readConversationOpeningInputs(
      db,
      sessionId,
      upperSeq,
      positions.map(({ id }) => String(id)),
    );
  let inputs = opening ? yield* openingInputs() : [];
  const oldest = positions.at(-1);
  const oldestSeq = oldest ? BigInt(String(oldest.seq)) : undefined;
  const input =
    oldestSeq === undefined
      ? undefined
      : inputs.filter((row) => BigInt(row.seq) < oldestSeq).at(-1);
  if (anchor === 'turn' && limit < 192 && oldestSeq !== undefined && input) {
    // Close the turn represented by the recent window using the same snapshot.
    // Read whole continuation blocks so a short turn still has nearby rows for layout.
    const block = 48;
    // An already included input anchors the recent view. Keep its lookbehind
    // bounded even when an older turn in the same suffix started much farther back.
    const hasRecentInput = BigInt(inputs.at(-1)!.seq) >= oldestSeq;
    const available = 192 - limit;
    const maximum = hasRecentInput ? Math.min(available, block) : available;
    const older = yield* db.batch(
      ...publicMessagePositions(
        db,
        sessionId,
        '0',
        String(oldestSeq - 1n),
        maximum + 1,
        undefined,
        true,
      ),
    );
    const inputIndex = older.findIndex((position) => position.id === input.id);
    const wanted =
      inputIndex < 0
        ? hasRecentInput
          ? 0
          : maximum
        : Math.min(maximum, Math.ceil((inputIndex + 1) / block) * block);
    const candidates = older.slice(0, wanted);
    const ids = (wanted ? [...positions, ...candidates] : [])
      .filter((row) => row.display_kind === 'message')
      .map((row) => row.id!);
    // Stored tool records include private execution data that the public page
    // projects away. Keep the raw work bounded independently of the wire budget.
    const sizes = new Map(
      ids.length
        ? (yield* db.batch(
            `SELECT m.id, length(CAST(m.source_json AS BLOB)) +
         COALESCE(CASE WHEN e.kind='tool' THEN min(98304,
           COALESCE(length(CAST(e.result_json AS BLOB)),0) + COALESCE(${intentBytesSql('e.intent_json')},0) +
           COALESCE(length(CAST(e.decision_source_json AS BLOB)),0)) END,0) AS bytes
       FROM message m LEFT JOIN execution e ON e.id=json_extract(m.source_json,'$.sourceIds[0]')
       WHERE m.id IN (${ids.map(() => '?').join(',')})`,
            ...ids,
          )).map((row) => [row.id, Number(row.bytes ?? 0)] as const)
        : [],
    );
    const rawByteLimit = 6 * 1024 * 1024;
    let bytes = positions.reduce((sum, row) => sum + (sizes.get(row.id) ?? 0), 0);
    let admitted = 0;
    for (const row of candidates) {
      bytes += sizes.get(row.id) ?? 0;
      if (bytes > rawByteLimit) break;
      positions.push(row);
      admitted++;
    }
    hasEarlier = admitted < older.length;
    if (admitted) inputs = yield* openingInputs();
  }
  return {
    messages: yield* projectPublicMessages(db, sessionId, positions),
    hasEarlier,
    openingInputs: inputs,
  };
}

/** Use the originating applied input for each represented Run, including sealed copies. */
function* readConversationOpeningInputs(
  db: SqliteOperations,
  sessionId: string,
  upperSeq: string,
  messageIds: readonly string[],
): import('./read-plan').ReadPlan<MessageRecord[]> {
  if (!messageIds.length) return [];
  const visible = conversationHistoryWhere(db, sessionId, 'stored.seq');
  return db.messageRecords(
    yield* db.batch(
      `WITH represented AS (
        SELECT DISTINCT coalesce(source.run_id, visible.run_id) AS run_id
        FROM message visible LEFT JOIN message source ON source.id=visible.fork_source_message_id
        WHERE visible.session_id=? AND visible.id IN (${messageIds.map(() => '?').join(',')})
      ), openings AS (
        SELECT stored.*, row_number() OVER (PARTITION BY turn.id ORDER BY stored.seq) AS position
        FROM message stored
        LEFT JOIN message source ON source.id=stored.fork_source_message_id AND source.role='user'
        JOIN run turn ON turn.id=coalesce(source.run_id, stored.run_id)
          AND turn.session_id=coalesce(source.session_id, stored.session_id)
        JOIN represented ON represented.run_id=turn.id
        JOIN command input ON input.id=turn.origin_command_id AND input.session_id=turn.session_id
          AND input.origin_store_id=turn.origin_store_id AND input.status='applied'
          AND input.root_work_command_id=turn.root_work_command_id AND input.root_work_seq=turn.root_work_seq
        WHERE stored.session_id=? AND stored.seq<=? AND stored.role='user' AND stored.status='complete'
          AND coalesce(source.seq, stored.seq)>input.seq AND ${visible.sql}
          AND json_extract(stored.source_json,'$.sourceIds[0]')=input.id
          AND ((input.kind IN ('run.start','input.follow_up')
              AND json_extract(stored.source_json,'$.originCommandId')=input.id
              AND json_array_length(stored.source_json,'$.sourceIds')=1)
            OR (input.kind='child.start' AND json_array_length(stored.source_json,'$.sourceIds')=2
              AND EXISTS (
                SELECT 1 FROM execution carrier JOIN session child ON child.id=turn.session_id
                WHERE carrier.id=json_extract(stored.source_json,'$.sourceIds[1]')
                  AND carrier.kind='job' AND input.id='child-start-'||carrier.id
                  AND (input.agent_carrier_execution_id IS NULL OR input.agent_carrier_execution_id=carrier.id)
                  AND carrier.child_session_id=child.id AND carrier.session_id=child.parent_id
                  AND carrier.root_session_id=child.root_id AND carrier.origin_store_id=turn.origin_store_id
                  AND carrier.root_work_command_id=turn.root_work_command_id AND carrier.root_work_seq=turn.root_work_seq
              )))
      ) SELECT * FROM openings WHERE position=1 ORDER BY seq`,
      sessionId,
      ...messageIds,
      sessionId,
      upperSeq,
      ...visible.args,
    ),
  );
}

function* projectPublicMessages(
  db: SqliteOperations,
  sessionId: string,
  rows: ReturnType<SqliteOperations['rows']>,
): import('./read-plan').ReadPlan<MessageRecord[]> {
  const messageIds = rows.filter((row) => row.display_kind === 'message').map((row) => row.id!);
  const messages = new Map(
    messageIds.length
      ? db
          .messageRecords(
            yield* db.batch(
              `SELECT * FROM message WHERE id IN (${messageIds.map(() => '?').join(',')})`,
              ...messageIds,
            ),
          )
          .map((message) => [message.id, message] as const)
      : [],
  );
  const projected = rows.map((row) => {
    if (row.display_kind === 'message') return messages.get(String(row.id))!;
    if (row.display_kind === 'manual_compression') return manualCompressionFailureMessage(row);
    if (row.display_kind === 'child_batch_summary') return readChildBatchSummary(db, row);
    // Read the same persisted source/carrier identities, never names claimed by result JSON.
    const source = db.row('SELECT * FROM context_snapshot WHERE id=?', row.id!)!;
    const execution = db.row('SELECT * FROM execution WHERE id=?', source.execution_id!)!;
    const child = db.row('SELECT * FROM session WHERE id=?', execution.child_session_id!)!;
    const request = JSON.parse(String(source.request_json)) as { targetRunId?: string | null };
    const result = JSON.parse(String(execution.result_json)) as {
      outcome: AgentResult['outcome'];
      content: string;
      modelContent?: unknown;
      details?: { runId?: string };
    };
    let childRunId: string | null = null;
    if (typeof result.details?.runId === 'string') {
      const childRun = db.row(
        'SELECT * FROM run WHERE id=? AND session_id=? AND origin_store_id=?',
        result.details.runId,
        child.id!,
        execution.origin_store_id!,
      );
      const childOrigin = childRun
        ? db.row('SELECT * FROM command WHERE id=?', childRun.origin_command_id!)
        : null;
      // This optional detail link cannot invalidate an otherwise proven result.
      // Damaged child-start/report proof leaves the Run identity unconfirmed.
      try {
        const carrier = childOrigin && db.childCarrier(childOrigin, String(childRun!.id));
        if (carrier?.id === execution.id) childRunId = String(childRun!.id);
      } catch {}
    }
    // The result Source and its continuation Run are published in one transaction.
    const recordedTime = String(row.result_created_at ?? '');
    const createdAt = /^\d+$/.test(recordedTime) ? Number(recordedTime) : NaN;
    const receipt = {
      executionId: String(execution.id),
      childSessionId: String(child.id),
      outcome: result.outcome,
    };
    const completionBatch = request.targetRunId
      ? readCompletionBatch(db, receipt, request.targetRunId)
      : undefined;
    return {
      id: String(source.id),
      seq: String(source.seq),
      sessionId,
      runId: request.targetRunId ?? null,
      role: 'system',
      status: 'complete',
      content: result.content,
      ...(Number.isSafeInteger(createdAt) ? { createdAt } : {}),
      sourceIds: [String(source.id)],
      agentResult: {
        ...receipt,
        sourceId: String(source.id),
        resultRevision: String(source.result_revision),
        childRunId,
        ...(row.parent_run_id === null ? {} : { parentRunId: String(row.parent_run_id) }),
        ...(typeof row.conversation_turn_id === 'string'
          ? { conversationTurnId: row.conversation_turn_id }
          : {}),
        name: String(child.title),
        contentComplete: result.modelContent === undefined,
        ...(completionBatch ? { completionBatch } : {}),
      },
    };
  });
  return projected.filter((value): value is MessageRecord => value !== null);
}
