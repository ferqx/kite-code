import type { OperationRef } from '../types';
import type { SqliteOperations } from './operations';

type Row = Record<string, string | number | bigint | null>;
const safeJson = (column: string) => `CASE WHEN json_valid(${column}) THEN ${column} END`;

export function groupedReportRunSql(run: string): string {
  const configuration = safeJson(`${run}.config_json`);
  return `COALESCE(json_extract(${configuration},'$.snapshot.agentCompletionWake')='after_parent_turn'
    AND json_type(${configuration},'$.snapshot.agentCompletionBatchStatus')='true',0)`;
}

/** Retain the earlier dispatch only when an effective follow-up continues unfinished work. */
export function sealReportFollowUp(
  db: SqliteOperations,
  source: Row,
  previous: OperationRef,
  subjectId: string,
) {
  if (
    source.kind !== 'tool' ||
    source.adapter_id !== 'task.follow_up' ||
    source.definition_version !== '1'
  )
    return;
  const subscription = safeJson('carrier.after_turn_json');
  const linked = db.row(
    `SELECT earlier.id FROM execution carrier
      JOIN execution dispatch ON dispatch.id=carrier.parent_execution_id AND dispatch.kind='tool'
      JOIN run earlier ON earlier.id=dispatch.run_id AND earlier.id=json_extract(${subscription},'$.parentRunId')
      JOIN run later ON later.id=? AND later.id<>earlier.id AND later.session_id=earlier.session_id
        AND later.origin_store_id=earlier.origin_store_id
        AND later.context_selection_id=earlier.context_selection_id AND later.config_json=earlier.config_json
      JOIN command laterOrigin ON laterOrigin.id=later.origin_command_id AND laterOrigin.subject_id=?
        AND laterOrigin.kind IN ('run.start','input.follow_up')
      JOIN command earlierOrigin ON earlierOrigin.id=earlier.origin_command_id
        AND earlierOrigin.subject_id=laterOrigin.subject_id AND earlierOrigin.kind IN ('run.start','input.follow_up')
      JOIN session parent ON parent.id=earlier.session_id AND parent.parent_id IS NULL
        AND parent.context_selection_id=earlier.context_selection_id
      WHERE carrier.id=? AND carrier.origin_command_id=? AND carrier.session_id=earlier.session_id
        AND carrier.origin_store_id=earlier.origin_store_id AND carrier.child_session_id=?
        AND carrier.root_work_command_id=earlier.root_work_command_id AND carrier.root_work_seq=earlier.root_work_seq
        AND dispatch.session_id=carrier.session_id AND dispatch.origin_store_id=carrier.origin_store_id
        AND dispatch.root_work_command_id=carrier.root_work_command_id AND dispatch.root_work_seq=carrier.root_work_seq
        AND dispatch.state='succeeded' AND dispatch.cancel_requested=0
        AND dispatch.id=json_extract(${subscription},'$.sourceExecutionId')
        AND carrier.cancel_requested=0 AND (carrier.state IN ('planned','dispatching','running') OR carrier.delivery='pending')
        AND json_extract(${subscription},'$.kind')='agent_completion'
        AND json_extract(${subscription},'$.contextSelectionId')=earlier.context_selection_id
        AND json_type(${subscription},'$.authorization')='object'
        AND earlier.status='completed' AND earlier.is_active=0 AND earlier.cancel_requested=0
        AND later.is_active=1 AND later.cancel_requested=0 AND earlier.root_work_seq<later.root_work_seq
        AND earlier.root_work_seq>parent.stop_boundary AND ${groupedReportRunSql('later')}`,
    source.run_id!,
    subjectId,
    previous.executionId!,
    previous.commandId,
    previous.childSessionId!,
  );
  return linked
    ? {
        previousParentRunId: String(linked.id),
        previousCarrierId: previous.executionId!,
        laterParentRunId: String(source.run_id),
      }
    : undefined;
}

/** A grouping edge never changes a report's original parent, authority, or Source identity. */
export function reportGroupParentsSql(report: string): string {
  const request = safeJson(`${report}.request_json`);
  const receipt = safeJson('link.receipt_json');
  const later = `json_extract(${receipt},'$.reportLink.laterParentRunId')`;
  const earlier = `json_extract(${receipt},'$.reportLink.previousParentRunId')`;
  const previousCarrier = `json_extract(${receipt},'$.reportLink.previousCarrierId')`;
  return `WITH RECURSIVE report_group(id) AS (
    SELECT json_extract(${request},'$.parentRunId')
    UNION
    SELECT CASE WHEN report_group.id=latest.id THEN prior.id ELSE latest.id END
    FROM report_group
    JOIN command link ON link.kind='agent.control' AND link.status='applied' AND link.cancelled=0
      AND link.extension_id='builtin.task' AND link.session_id=${report}.session_id
      AND link.origin_store_id=${report}.origin_store_id AND link.subject_id=${report}.subject_id
      AND json_extract(${safeJson('link.request_json')},'$.action')='follow_up'
      AND json_extract(${receipt},'$.accepted')=1
    JOIN execution source ON source.id=link.agent_source_execution_id AND source.kind='tool'
      AND source.adapter_id='task.follow_up' AND source.definition_version='1' AND source.state='succeeded'
      AND source.cancel_requested=0 AND source.session_id=link.session_id AND source.origin_store_id=link.origin_store_id
      AND source.root_work_command_id=link.root_work_command_id AND source.root_work_seq=link.root_work_seq
      AND source.id=json_extract(${safeJson('link.request_json')},'$.sourceExecutionId')
    JOIN run latest ON latest.id=source.run_id AND latest.id=${later} AND latest.origin_command_id=source.origin_command_id
      AND latest.session_id=source.session_id AND latest.origin_store_id=source.origin_store_id
      AND latest.root_work_command_id=source.root_work_command_id AND latest.root_work_seq=source.root_work_seq
      AND latest.context_selection_id=${report}.mail_selection_id AND latest.status IN ('running','waiting_interaction','waiting_execution','completed')
      AND latest.cancel_requested=0
    JOIN run prior ON prior.id=${earlier} AND prior.session_id=latest.session_id
      AND prior.origin_store_id=latest.origin_store_id AND prior.context_selection_id=latest.context_selection_id
      AND prior.config_json=latest.config_json AND prior.status='completed' AND prior.cancel_requested=0
    JOIN session parent ON parent.id=latest.session_id AND parent.parent_id IS NULL AND parent.delete_requested=0
      AND parent.context_selection_id=latest.context_selection_id AND prior.root_work_seq>parent.stop_boundary
      AND latest.root_work_seq>parent.stop_boundary
    JOIN execution older ON older.id=${previousCarrier} AND older.session_id=prior.session_id
      AND older.origin_store_id=prior.origin_store_id AND older.root_work_command_id=prior.root_work_command_id
      AND older.root_work_seq=prior.root_work_seq AND older.child_session_id=json_extract(${receipt},'$.agentId')
    WHERE report_group.id IN (latest.id,prior.id) AND prior.root_work_seq<latest.root_work_seq
      AND (
        (json_extract(${receipt},'$.mode')='steer' AND link.agent_carrier_execution_id=older.id AND EXISTS(
          SELECT 1 FROM command steer WHERE steer.id=link.id||'-input' AND steer.kind='input.steer'
            AND steer.session_id=older.child_session_id AND steer.agent_source_execution_id=source.id
            AND steer.agent_carrier_execution_id=older.id AND steer.status IN ('accepted','applied') AND steer.cancelled=0))
        OR (json_extract(${receipt},'$.mode')='new_turn' AND EXISTS(
          SELECT 1 FROM execution child WHERE child.id=link.agent_carrier_execution_id
            AND child.kind='job' AND child.parent_execution_id=source.id AND child.predecessor_execution_id=older.id
            AND child.child_session_id=older.child_session_id AND child.session_id=source.session_id
            AND child.origin_store_id=source.origin_store_id AND child.root_work_command_id=source.root_work_command_id
            AND child.root_work_seq=source.root_work_seq))
      )
  ) SELECT id FROM report_group`;
}
