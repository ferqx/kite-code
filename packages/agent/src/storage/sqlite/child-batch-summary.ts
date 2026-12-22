import { createHash } from 'node:crypto';
import { canonicalJson } from '../../json';
import { reportAuthorizedAtDispatch } from '../agent-collaboration';
import type { DispatchInput } from '../port';
import { AgentError, type Json, type MessageRecord } from '../types';
import { groupedReportRunSql } from './agent-report-groups';
import { verifyHostControlDispatch } from './host-control-dispatch';
import { readWorkEligibility } from './human-work-control';
import type { SqliteOperations } from './operations';
import { resultMailPredicate } from './result-mail';

type Row = Record<string, string | number | bigint | null>;
type Summary = NonNullable<MessageRecord['childBatchSummary']>;
type Outcome = Summary['members'][number]['outcome'];
const trustedTerminalReasons = new Set([
  'cancel_requested',
  'provider_request_failed',
  'model_response_incomplete',
  'model_context_limit',
  'child_deadline_exceeded',
  'step_limit',
  'run_start_failed',
  'stream_incomplete',
  'execution_failed',
  'tool_batch_failed',
]);
function sha(value: Json) {
  return createHash('sha256').update(canonicalJson(value)).digest('hex');
}

const storedSummary = `CASE WHEN json_valid(c.request_json) THEN c.request_json END`;
export const childBatchSummaryPositionsSql = `
  SELECT c.id,c.seq,c.session_id,p.id AS parent_run_id
  FROM command c JOIN run p ON p.id=json_extract(${storedSummary},'$.parentRunId')
    AND p.session_id=c.session_id AND p.origin_store_id=c.origin_store_id
    AND p.root_work_command_id=c.root_work_command_id AND p.root_work_seq=c.root_work_seq
    AND p.context_selection_id=json_extract(${storedSummary},'$.contextSelectionId')
  JOIN session visible ON visible.id=p.session_id AND visible.context_selection_id=p.context_selection_id
    AND visible.delete_requested=0
  JOIN command creator ON creator.session_id=p.session_id AND creator.kind='session.create'
    AND creator.status='applied' AND creator.subject_id=c.subject_id
  WHERE c.session_id=? AND c.seq>? AND c.seq<=?
    AND c.kind='job.report.batch_display' AND c.status='applied'
    AND p.status='completed' AND p.is_active=0 AND ${groupedReportRunSql('p')}
`;

function isTerminal(state: unknown): state is Outcome {
  return (
    state === 'succeeded' ||
    state === 'failed' ||
    state === 'cancelled' ||
    state === 'outcome_unknown'
  );
}

/** Only show an allowlisted code proven against the exact child Run; never show adapter text. */
export function childBatchMemberReason(db: SqliteOperations, execution: Row): string | undefined {
  if (execution.state === 'outcome_unknown') return 'outcome_unknown';
  if (execution.state === 'cancelled' && execution.delivery_reason === 'execution_cancel')
    return 'execution_cancel';
  if (execution.state !== 'cancelled' && execution.state !== 'failed') return;
  if (!execution.result_json) return;
  const result = JSON.parse(String(execution.result_json));
  const details = result?.details;
  if (
    result?.outcome !== execution.state ||
    typeof details?.runId !== 'string' ||
    typeof details?.reason !== 'string' ||
    !trustedTerminalReasons.has(details.reason) ||
    details.childSessionId !== execution.child_session_id
  )
    return;
  const run = db.row(
    'SELECT * FROM run WHERE id=? AND session_id=? AND origin_store_id=? AND is_active=0 AND status=? AND reason=?',
    details.runId,
    execution.child_session_id!,
    execution.origin_store_id!,
    execution.state,
    details.reason,
  );
  if (!run) return;
  const origin = db.row('SELECT * FROM command WHERE id=?', run.origin_command_id!);
  if (!origin) return;
  try {
    if (db.childCarrier(origin, String(run.id))?.id === execution.id) return details.reason;
  } catch (error) {
    if (!(error instanceof AgentError)) throw error;
  }
  return undefined;
}

/** Invoked only at one original parent/child's new terminal transition. No history scan or wake. */
export function registerChildBatchSummary(db: SqliteOperations, parentRunId: string): void {
  const storeId = db.metadata().storeId;
  const parent = db.row(
    `SELECT p.*,origin.subject_id FROM run p
    JOIN session s ON s.id=p.session_id AND s.parent_id IS NULL AND s.root_id=s.id
      AND s.context_selection_id=p.context_selection_id AND s.delete_requested=0
    JOIN command origin ON origin.id=p.origin_command_id AND origin.session_id=s.id
      AND origin.origin_store_id=p.origin_store_id AND origin.status='applied'
      AND origin.kind IN('run.start','input.follow_up')
    JOIN command creator ON creator.session_id=s.id AND creator.kind='session.create'
      AND creator.status='applied' AND creator.subject_id=origin.subject_id
    WHERE p.id=? AND p.origin_store_id=? AND p.status='completed' AND p.is_active=0
      AND p.cancel_requested=0 AND ${groupedReportRunSql('p')}
      AND EXISTS (SELECT 1 FROM execution tool JOIN execution child ON child.parent_execution_id=tool.id
        WHERE tool.run_id=p.id AND tool.session_id=p.session_id AND tool.origin_store_id=p.origin_store_id
          AND tool.kind='tool' AND child.kind='job' AND child.child_session_id IS NOT NULL
          AND child.state='outcome_unknown')`,
    parentRunId,
    storeId,
  );
  if (!parent) return;
  const sessionId = String(parent.session_id);
  const commandId = `child-batch-summary-${sha([storeId, sessionId, parentRunId])}`;
  if (db.row('SELECT id FROM command WHERE id=?', commandId)) return;
  const contextSelectionId = String(parent.context_selection_id);
  if (
    readWorkEligibility(db, {
      sessionId,
      contextSelectionId,
      rootWorkCommandId: String(parent.root_work_command_id),
      rootWorkSeq: String(parent.root_work_seq),
    }).state !== 'eligible'
  )
    return;
  // Start with every carrier from this dispatch, including planned/running states, so a
  // missing terminal receipt or report can never make an incomplete cohort look complete.
  const rows = db.rows(
    `SELECT e.id,e.result_revision,e.session_id,e.root_session_id,e.origin_store_id,
        e.root_work_command_id,e.root_work_seq,e.child_session_id,e.after_turn_json,e.state,
        e.delivery,e.cancel_requested,e.delivery_reason,
        CASE WHEN e.state IN ('failed','cancelled') THEN e.result_json END AS result_json,
        CASE WHEN json_valid(e.result_json) THEN json_extract(e.result_json,'$.outcome') END AS result_outcome,
        tool.id AS source_id,report.id AS report_id,report.status AS report_status,
        (SELECT MIN(CAST(call.key AS INTEGER)) FROM json_each(CASE WHEN json_valid(model.result_json)
          THEN model.result_json END,'$.toolCalls') call
         WHERE json_extract(CASE WHEN json_valid(call.value) THEN call.value END,'$.id')=tool.call_id
           AND json_extract(CASE WHEN json_valid(call.value) THEN call.value END,'$.name')=tool.adapter_id
         HAVING COUNT(*)=1) AS call_position,
        report.receipt_json AS report_receipt,report.mail_received_run_id AS received_run
    FROM execution tool JOIN execution e ON e.parent_execution_id=tool.id
      AND e.kind='job' AND e.child_session_id IS NOT NULL
    LEFT JOIN execution model ON model.id=json_extract(CASE WHEN json_valid(tool.decision_source_json)
        THEN tool.decision_source_json END,'$.modelExecutionId')
      AND model.kind='model' AND model.state='succeeded' AND model.dispatched=1
      AND model.session_id=tool.session_id AND model.run_id=tool.run_id
      AND model.origin_store_id=tool.origin_store_id AND model.origin_command_id=tool.origin_command_id
      AND model.root_work_command_id=tool.root_work_command_id AND model.root_work_seq=tool.root_work_seq
      AND model.step_id=tool.step_id
    LEFT JOIN command report ON report.kind='job.report' AND report.subject_id=?
      AND report.cancelled=0 AND ${resultMailPredicate('report', 'e')}
      AND json_extract(report.request_json,'$.parentRunId')=?
      AND report.mail_selection_id=?
    WHERE tool.run_id=? AND tool.kind='tool'
      AND tool.session_id=? AND tool.origin_store_id=?
    ORDER BY CASE WHEN call_position IS NOT NULL THEN model.rowid ELSE tool.rowid END,
      call_position,tool.rowid,e.rowid`,
    parent.subject_id!,
    parentRunId,
    contextSelectionId,
    parentRunId,
    sessionId,
    storeId,
  );
  if (rows.length < 2) return;
  const counts = { succeeded: 0, failed: 0, cancelled: 0, outcome_unknown: 0 };
  const distinct = new Set<string>();
  const members: {
    executionId: string;
    childSessionId: string;
    resultRevision: string;
    outcome: Outcome;
    reason?: string;
  }[] = [];
  for (const member of rows) {
    if (
      !isTerminal(member.state) ||
      typeof member.id !== 'string' ||
      member.report_id !== `report-${sha([storeId, member.id, String(member.result_revision)])}` ||
      member.session_id !== sessionId ||
      member.root_session_id !== sessionId ||
      member.origin_store_id !== storeId ||
      member.root_work_command_id !== parent.root_work_command_id ||
      member.root_work_seq !== parent.root_work_seq ||
      !member.after_turn_json ||
      !member.report_receipt ||
      member.received_run !== null ||
      distinct.has(member.id)
    )
      return;
    const subscription = JSON.parse(String(member.after_turn_json));
    const receipt = JSON.parse(String(member.report_receipt));
    if (
      subscription.sourceExecutionId !== member.source_id ||
      !reportAuthorizedAtDispatch(subscription)
    )
      return;
    const source = db.row('SELECT * FROM execution WHERE id=?', member.source_id!);
    if (
      source?.state !== 'succeeded' ||
      source.cancel_requested ||
      source.adapter_id !== subscription.definitionId ||
      source.definition_version !== subscription.definitionVersion ||
      !source.intent_json ||
      sha(JSON.parse(String(source.intent_json))) !== subscription.inputDigest ||
      source.root_work_command_id !== parent.root_work_command_id ||
      source.root_work_seq !== parent.root_work_seq
    )
      return;
    try {
      verifyHostControlDispatch(db, source, {
        expectedStoreId: storeId,
        authorization: {
          allowed: true,
          revision: subscription.authorization.revision,
          controlReads: subscription.authorization.controlReads,
        },
      } as DispatchInput);
    } catch (error) {
      if (error instanceof AgentError) return;
      throw error;
    }
    if (
      member.state === 'outcome_unknown'
        ? member.report_status !== 'rejected' || receipt.reason !== 'outcome_unknown'
        : member.report_status !== 'accepted'
    )
      return;
    if (
      member.state === 'succeeded' &&
      (member.delivery !== 'pending' ||
        member.cancel_requested ||
        member.result_outcome !== 'succeeded')
    )
      return;
    const reason = childBatchMemberReason(db, member);
    distinct.add(member.id);
    counts[member.state]++;
    members.push({
      executionId: String(member.id),
      childSessionId: String(member.child_session_id),
      resultRevision: String(member.result_revision),
      outcome: member.state,
      ...(reason ? { reason } : {}),
    });
  }
  if (counts.succeeded === 0 || counts.outcome_unknown === 0) return;
  const request = { kind: 'job.report.batch_display', parentRunId, contextSelectionId };
  db.insertCommand(
    { expectedStoreId: storeId, commandId, sessionId, subjectId: String(parent.subject_id) },
    request,
    sha(request),
    'applied',
    { members, counts },
  );
  db.run(
    'UPDATE command SET root_work_command_id=?,root_work_seq=? WHERE id=?',
    parent.root_work_command_id!,
    parent.root_work_seq!,
    commandId,
  );
  // This wakes the durable history reader, not the runtime or a model.
  db.event(sessionId, commandId, 'job.report_batch_display');
}

export function readChildBatchSummary(db: SqliteOperations, row: Row): MessageRecord | null {
  const command = db.row(
    "SELECT * FROM command WHERE id=? AND kind='job.report.batch_display'",
    row.id!,
  );
  const parentRunId = String(row.parent_run_id);
  if (
    !command?.request_json ||
    !command.receipt_json ||
    command.id !==
      `child-batch-summary-${sha([String(command.origin_store_id), String(command.session_id), parentRunId])}`
  )
    return null;
  const request = JSON.parse(String(command.request_json));
  if (request.parentRunId !== parentRunId || command.request_digest !== sha(request)) return null;
  const scope = JSON.parse(String(command.receipt_json)) as {
    members: (Omit<Summary['members'][number], 'name' | 'content' | 'contentTruncated'> & {
      resultRevision: string;
    })[];
    counts: Summary['counts'];
  };
  if (!Array.isArray(scope?.members) || scope.members.length < 2) return null;
  let remainingBytes = 32_768;
  const members: Summary['members'] = [];
  const counts = { succeeded: 0, failed: 0, cancelled: 0, outcome_unknown: 0 };
  const distinct = new Set<string>();
  for (const member of scope.members) {
    if (
      !member ||
      typeof member.executionId !== 'string' ||
      typeof member.childSessionId !== 'string' ||
      typeof member.resultRevision !== 'string' ||
      !isTerminal(member.outcome) ||
      distinct.has(member.executionId)
    )
      return null;
    distinct.add(member.executionId);
    const execution = db.row(
      `SELECT e.*,child.title FROM execution e JOIN session child ON child.id=e.child_session_id
       WHERE e.id=? AND e.child_session_id=? AND e.session_id=? AND e.root_session_id=e.session_id
         AND child.parent_id=e.session_id AND child.root_id=e.session_id AND e.origin_store_id=?
         AND e.root_work_command_id=? AND e.root_work_seq=? AND e.result_revision=? AND e.state=?
         AND json_extract(e.after_turn_json,'$.parentRunId')=?`,
      member.executionId,
      member.childSessionId,
      command.session_id!,
      command.origin_store_id!,
      command.root_work_command_id!,
      command.root_work_seq!,
      member.resultRevision,
      member.outcome,
      parentRunId,
    );
    if (!execution) return null;
    counts[member.outcome]++;
    let content: string | undefined;
    let contentTruncated = false;
    if (member.outcome === 'succeeded' && execution.result_json) {
      const result = JSON.parse(String(execution.result_json));
      const text = result.outcome === 'succeeded' ? result.content : undefined;
      if (typeof text === 'string') {
        // Do not split a Unicode scalar or expose an artifact's placeholder text.
        if (result.modelContent !== undefined) contentTruncated = true;
        else {
          const prefix = Buffer.from(text.slice(0, 2048).replace(/[\uD800-\uDBFF]$/u, ''), 'utf8');
          let size = Math.min(prefix.length, remainingBytes);
          while (size < prefix.length && size > 0 && (prefix[size]! & 0xc0) === 0x80) size--;
          if (size > 0 || text.length === 0) content = prefix.subarray(0, size).toString('utf8');
          contentTruncated = content !== text;
          remainingBytes -= size;
        }
      }
    }
    members.push({
      executionId: member.executionId,
      childSessionId: member.childSessionId,
      outcome: member.outcome,
      name: String(execution.title).slice(0, 256),
      ...(content === undefined ? {} : { content }),
      ...(contentTruncated ? { contentTruncated: true as const } : {}),
      ...(member.reason && childBatchMemberReason(db, execution) === member.reason
        ? { reason: member.reason }
        : {}),
    });
  }
  if (
    members.length !== scope.members.length ||
    counts.succeeded === 0 ||
    counts.outcome_unknown === 0 ||
    canonicalJson(counts) !== canonicalJson(scope.counts ?? null)
  )
    return null;
  return {
    id: String(row.id),
    sessionId: String(row.session_id),
    runId: null,
    seq: String(row.seq),
    role: 'system',
    status: 'complete',
    content: '',
    childBatchSummary: { parentRunId, members, counts: scope.counts },
  };
}
