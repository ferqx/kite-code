import type { AgentSummaryScope } from '../types';
import { reportGroupParentsSql } from './agent-report-groups';
import type { SqliteOperations } from './operations';

function excerpt(value: unknown, limit: number): string | undefined {
  if (typeof value !== 'string' || !value.trim()) return;
  const trimmed = value.trim();
  if (trimmed.length <= limit) return trimmed;
  return `${trimmed.slice(0, limit).replace(/[\uD800-\uDBFF]$/u, '')}…`;
}

/** Derive bounded model-facing data from the admitted report's own work, never the latest display Turn. */
export function agentReportContext(
  db: SqliteOperations,
  reportId: string,
  receivingRunId: string,
  pending: boolean,
): AgentSummaryScope | undefined {
  const report = db.row(
    `SELECT c.session_id,c.origin_store_id,c.subject_id,c.mail_selection_id,
      dispatch.id AS dispatch_run_id, dispatch.root_work_seq,
      COALESCE(json_extract(tool.intent_json,'$.prompt'),json_extract(tool.intent_json,'$.content')) AS assignment,
      EXISTS(SELECT 1 FROM command prior WHERE prior.session_id=c.session_id
        AND prior.origin_store_id=c.origin_store_id AND prior.subject_id=c.subject_id
        AND prior.kind IN('job.report','job.report.continue') AND prior.status='applied'
        AND prior.mail_selection_id=c.mail_selection_id
        AND json_extract(prior.receipt_json,'$.runId')=?
        AND json_extract(prior.receipt_json,'$.agentSummaryScope.dispatchRunId')=dispatch.id) AS has_scope
     FROM command c JOIN execution carrier ON carrier.id=c.agent_source_execution_id
     JOIN execution tool ON tool.id=carrier.parent_execution_id AND tool.kind='tool'
       AND tool.session_id=c.session_id AND tool.origin_store_id=c.origin_store_id
       AND tool.root_work_command_id=c.root_work_command_id AND tool.root_work_seq=c.root_work_seq
       AND tool.adapter_id IN('task.spawn','task.follow_up')
     JOIN run dispatch ON dispatch.id=tool.run_id AND dispatch.origin_command_id=tool.origin_command_id
       AND dispatch.id=json_extract(c.request_json,'$.parentRunId') AND dispatch.context_selection_id=c.mail_selection_id
     WHERE c.id=?`,
    receivingRunId,
    reportId,
  );
  if (!report) return;
  const dispatchRunId = String(report.dispatch_run_id);
  const assignment = excerpt(report.assignment, 200);
  const scope = { dispatchRunId, pending, ...(assignment ? { assignment } : {}) };
  // The closing receipt is the model's current reply target. Include the
  // request again here even if older partial receipts already introduced it.
  if (report.has_scope && pending) return scope;

  const requests = db.rows(
    `SELECT candidate.id AS run_id, human.kind,
      substr(json_extract(m.source_json,'$.content'),1,513) AS content
     FROM command c JOIN run candidate ON candidate.id IN (${reportGroupParentsSql('c')})
       AND candidate.session_id=c.session_id AND candidate.origin_store_id=c.origin_store_id
       AND candidate.context_selection_id=c.mail_selection_id
     JOIN command human ON human.session_id=c.session_id AND human.origin_store_id=c.origin_store_id
       AND human.subject_id=c.subject_id AND human.status='applied' AND human.cancelled=0
       AND human.agent_source_execution_id IS NULL
       AND ((human.id=candidate.origin_command_id AND human.kind IN('run.start','input.follow_up'))
         OR (human.kind='input.steer' AND human.input_target_run_id=candidate.id
           AND human.input_context_selection_id=c.mail_selection_id))
     JOIN message m ON m.run_id=candidate.id AND m.session_id=c.session_id AND m.role='user'
       AND m.status='complete' AND m.fork_source_message_id IS NULL
       AND json_extract(m.source_json,'$.sourceIds[0]')=human.id
     WHERE c.id=? AND (candidate.id=? OR candidate.root_work_seq>?)
     ORDER BY human.seq DESC`,
    reportId,
    dispatchRunId,
    report.root_work_seq!,
  );
  const original = requests.find(
    ({ run_id, kind }) => run_id === dispatchRunId && kind !== 'input.steer',
  );
  const request = excerpt(original?.content, 512);
  const adjustment = requests[0] === original ? undefined : excerpt(requests[0]?.content, 512);
  return { ...scope, ...(request ? { request } : {}), ...(adjustment ? { adjustment } : {}) };
}
