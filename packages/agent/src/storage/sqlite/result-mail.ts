import { groupedReportRunSql, reportGroupParentsSql } from './agent-report-groups';
import type { SqliteOperations } from './operations';

type Row = Record<string, string | number | bigint | null>;

function dispatchSnapshotSql(c: string, expression: string): string {
  return `(SELECT ${expression}
    FROM run parent WHERE parent.id=${parentRun(c)}
      AND parent.session_id=${c}.session_id AND parent.origin_store_id=${c}.origin_store_id
      AND parent.root_work_command_id=${c}.root_work_command_id
      AND parent.root_work_seq=${c}.root_work_seq)`;
}

const config = (run: string) =>
  `CASE WHEN json_valid(${run}.config_json) THEN ${run}.config_json END`;

/** Wake policy belongs to the original dispatch Run, even during later work. */
export function agentCompletionWakeSql(c: string): string {
  return dispatchSnapshotSql(
    c,
    `json_extract(${config('parent')},'$.snapshot.agentCompletionWake')`,
  );
}

export function dispatchHasBatchStatusSql(command: string): string {
  return dispatchSnapshotSql(command, groupedReportRunSql('parent'));
}

/** Granted grouped mail stays with its original work. Queue-only mail can reach an ordinary Run. */
export function resultFitsActiveRunSql(c: string, e: string, run: string): string {
  const reportTurn = `SELECT 1 FROM command anchor WHERE anchor.id=${run}.origin_command_id
    AND anchor.kind IN('job.report','job.report.continue')`;
  return `(${run}.id=${parentRun(c)} OR EXISTS(${reportTurn} AND ${parentRun('anchor')}=${parentRun(c)})
    OR ${linkedReportFitsActiveRunSql(c, e, run)}
    OR (NOT (COALESCE(${dispatchHasBatchStatusSql(c)},0) AND ${idleWakeGrantSql(c, e)})
      AND NOT (${groupedReportRunSql(run)} AND EXISTS(${reportTurn}))))`;
}

const parentRun = (command: string) =>
  `json_extract(CASE WHEN json_valid(${command}.request_json) THEN ${command}.request_json END,'$.parentRunId')`;

/** Only a verified automatic continuation may receive reports across a linked dispatch. */
export function linkedReportFitsActiveRunSql(c: string, e: string, run: string): string {
  return `(${dispatchHasBatchStatusSql(c)} AND ${idleWakeGrantSql(c, e)} AND EXISTS(
    SELECT 1 FROM command anchor JOIN execution anchor_execution ON anchor_execution.id=anchor.agent_source_execution_id
    WHERE anchor.id=${run}.origin_command_id AND anchor.status='applied' AND anchor.subject_id=${c}.subject_id
      AND anchor.mail_received_run_id=${run}.id AND anchor.mail_received_selection_id=${run}.context_selection_id
      AND ${resultMailPredicate('anchor', 'anchor_execution')} AND ${dispatchHasBatchStatusSql('anchor')}
      AND ${parentRun('anchor')}<>${parentRun(c)} AND ${parentRun('anchor')} IN (${reportGroupParentsSql(c)})))`;
}

export function idleWakeGrantSql(c: string, e: string): string {
  const subscription = `CASE WHEN json_valid(${e}.after_turn_json) THEN ${e}.after_turn_json END`;
  const receipt = `CASE WHEN json_valid(${c}.receipt_json) THEN ${c}.receipt_json END`;
  return `(COALESCE(json_type(${subscription},'$.authorization'),'')='object'
    AND COALESCE(json_extract(${receipt},'$.reason'),'')<>'idle_authorization_denied'
    AND COALESCE(json_type(${receipt},'$.idleAuthorizationDenied'),'')<>'true')`;
}

/** Individual results with an idle-wake grant have their own Run. */
export function separateResultRunSql(c: string, e: string): string {
  return `(COALESCE(${agentCompletionWakeSql(c)},'')='per_result' AND ${idleWakeGrantSql(c, e)})`;
}

/** This marker selects a protocol, never supplies result admission authority. */
export function resultMailMarker(c = 'c'): string {
  return `(${c}.kind IN('job.report','job.report.continue') AND COALESCE(json_extract(CASE WHEN json_valid(${c}.request_json) THEN ${c}.request_json ELSE '{}' END,'$.mailboxVersion')=1,0))`;
}

/** Damaged or unsupported result mail cannot downgrade into the historical report protocol. */
export function resultMailEnvelope(c = 'c'): string {
  const request = `CASE WHEN json_valid(${c}.request_json) THEN ${c}.request_json ELSE '{}' END`;
  return `(${c}.kind IN('job.report','job.report.continue') AND (
    json_type(${request},'$.mailboxVersion') IS NOT NULL
    OR ${c}.agent_source_execution_id IS NOT NULL OR ${c}.mail_target_session_id IS NOT NULL
    OR ${c}.mail_selection_id IS NOT NULL OR ${c}.mail_confirmed<>0
    OR ${c}.mail_target_run_id IS NOT NULL OR ${c}.mail_received_run_id IS NOT NULL
    OR ${c}.mail_received_selection_id IS NOT NULL OR ${c}.mail_received_message_id IS NOT NULL))`;
}

/** Mail identity is sealed against the actual child carrier and its subscription. */
export function resultMailPredicate(c = 'c', e = 'e'): string {
  const request = `CASE WHEN json_valid(${c}.request_json) THEN ${c}.request_json ELSE '{}' END`;
  const subscription = `CASE WHEN json_valid(${e}.after_turn_json) THEN ${e}.after_turn_json ELSE '{}' END`;
  return `(${resultMailMarker(c)} AND ${e}.kind='job' AND ${e}.child_session_id IS NOT NULL
    AND json_extract(${subscription},'$.kind')='agent_completion'
    AND ${c}.agent_source_execution_id=${e}.id AND ${c}.mail_confirmed=1
    AND ${c}.mail_received_message_id IS NULL
    AND ${c}.session_id=${e}.session_id AND ${c}.mail_target_session_id=${e}.session_id
    AND ${c}.origin_store_id=${e}.origin_store_id
    AND ${c}.root_work_command_id=${e}.root_work_command_id AND ${c}.root_work_seq=${e}.root_work_seq
    AND ${c}.mail_selection_id=json_extract(${subscription},'$.contextSelectionId')
    AND json_extract(${request},'$.executionId')=${e}.id
    AND json_extract(${request},'$.resultRevision')=CAST(${e}.result_revision AS TEXT)
    AND json_extract(${request},'$.contextSelectionId')=${c}.mail_selection_id
    AND json_extract(${request},'$.parentRunId')=json_extract(${subscription},'$.parentRunId')
    AND EXISTS(SELECT 1 FROM session child WHERE child.id=${e}.child_session_id
      AND child.parent_id=${e}.session_id AND child.root_id=${e}.root_session_id)
    AND EXISTS(SELECT 1 FROM command origin WHERE origin.id=${e}.origin_command_id
      AND origin.kind='operation.agent' AND origin.subject_id=${c}.subject_id
      AND origin.session_id=${e}.session_id AND origin.origin_store_id=${e}.origin_store_id))`;
}

export function pendingResultDeliverySql(c: string, e: string): string {
  return `((${e}.state IN('succeeded','failed','cancelled') AND ${e}.cancel_requested=0 AND ${e}.delivery='pending')
    OR (${e}.state='cancelled' AND ${e}.delivery='suppressed' AND ${e}.delivery_reason='execution_cancel')
    OR (${c}.kind='job.report.continue' AND ${e}.state IN('succeeded','failed','cancelled')
      AND ${e}.cancel_requested=0 AND ${e}.delivery='suppressed'
      AND ${e}.delivery_reason IN('work_paused','continuation_required')))`;
}

/** Called in the carrier terminal/continuation transaction, before any observer can see it. */
export function sealResultMail(db: SqliteOperations, commandId: string, execution: Row): void {
  db.run(
    'UPDATE command SET agent_source_execution_id=?,mail_target_session_id=?,mail_selection_id=?,mail_confirmed=1 WHERE id=?',
    execution.id!,
    execution.session_id!,
    JSON.parse(String(execution.after_turn_json)).contextSelectionId,
    commandId,
  );
  if (db.row('SELECT status FROM command WHERE id=?', commandId)?.status === 'accepted')
    db.event(String(execution.session_id), commandId, 'agent.message_ready');
}
