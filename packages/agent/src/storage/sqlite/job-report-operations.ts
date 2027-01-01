import { createHash, randomUUID } from 'node:crypto';
import { canonicalJson } from '../../json';
import { reportAuthorizedAtDispatch } from '../agent-collaboration';
import type { DispatchInput, Store } from '../port';
import { type AfterTurnAuthorization, AgentError, type Json } from '../types';
import {
  associateAgentMailWithResult,
  receiveAgentMessages,
  sealParentAgentMailAdoption,
} from './agent-mail-operations';
import { agentReportContext } from './agent-report-context';
import { groupedReportRunSql, reportGroupParentsSql } from './agent-report-groups';
import { latestReportConversationTurn } from './agent-result-display';
import { registerChildBatchSummary } from './child-batch-summary';
import { verifyFirstActivation } from './child-first-activation';
import { callContextSelection } from './context-selection-operations';
import { assertNoExecutionGroupFence } from './execution-group-safety';
import { verifyHostControlDispatch } from './host-control-dispatch';
import { readWorkEligibility } from './human-work-control';
import type { SqliteOperations } from './operations';
import {
  agentCompletionWakeSql,
  dispatchHasBatchStatusSql,
  idleWakeGrantSql,
  linkedReportFitsActiveRunSql,
  pendingResultDeliverySql,
  resultFitsActiveRunSql,
  resultMailEnvelope,
  resultMailPredicate,
  sealResultMail,
  separateResultRunSql,
} from './result-mail';

type Row = Record<string, string | number | bigint | null>;
const parse = (value: Row[string] | undefined) => JSON.parse(String(value)) as Record<string, Json>;
const digest = (value: Json) => createHash('sha256').update(canonicalJson(value)).digest('hex');

function queuedHumanBusinessSql(c: string): string {
  return `(SELECT MAX(b.seq) FROM command b
    WHERE b.session_id=${c}.session_id AND b.origin_store_id=${c}.origin_store_id
      AND b.kind IN('run.start','input.follow_up','input.steer')
      AND b.status='accepted' AND b.cancelled=0 AND b.agent_source_execution_id IS NULL)`;
}

function childBatchPendingSql(c: string, includeUnreceived = false): string {
  const children = `FROM execution source JOIN execution child ON child.parent_execution_id=source.id
    JOIN run dispatch ON dispatch.id=source.run_id AND dispatch.origin_command_id=source.origin_command_id
      AND dispatch.root_work_command_id=source.root_work_command_id AND dispatch.root_work_seq=source.root_work_seq
      AND dispatch.session_id=source.session_id AND dispatch.origin_store_id=source.origin_store_id
    JOIN session child_session ON child_session.id=child.child_session_id
    WHERE source.run_id IN (${reportGroupParentsSql(c)})
      AND source.kind='tool' AND source.session_id=${c}.session_id
      AND source.origin_store_id=${c}.origin_store_id
      AND dispatch.context_selection_id=${c}.mail_selection_id
      AND child.kind='job' AND child.session_id=source.session_id
      AND child.origin_store_id=source.origin_store_id
      AND child.root_work_command_id=source.root_work_command_id AND child.root_work_seq=source.root_work_seq
      AND child.root_session_id=source.root_session_id
      AND child_session.parent_id=source.session_id AND child_session.root_id=child.root_session_id
      AND (child.state IN('planned','dispatching','running')${
        includeUnreceived
          ? ` OR (child.id<>${c}.agent_source_execution_id AND EXISTS(
            SELECT 1 FROM command sibling WHERE sibling.status='accepted' AND sibling.cancelled=0
              AND sibling.subject_id=${c}.subject_id AND sibling.mail_selection_id=${c}.mail_selection_id
              AND ${resultMailPredicate('sibling', 'child')}
              AND ${pendingResultDeliverySql('child')}
              AND (source.run_id=json_extract(${c}.request_json,'$.parentRunId') OR ${idleWakeGrantSql('sibling', 'child')})
          ))`
          : ''
      })
      AND json_extract(child.after_turn_json,'$.kind')='agent_completion'
      AND json_extract(child.after_turn_json,'$.parentRunId')=source.run_id
      AND json_extract(child.after_turn_json,'$.sourceExecutionId')=source.id
      AND json_extract(child.after_turn_json,'$.contextSelectionId')=json_extract(${c}.request_json,'$.contextSelectionId')`;
  const pending = includeUnreceived
    ? `(SELECT COUNT(*) ${children})`
    : `EXISTS(SELECT 1 ${children})`;
  return `CASE WHEN ${agentCompletionWakeSql(c)}='after_parent_turn' THEN ${pending} ELSE 0 END`;
}

/** Start from a report of the latest linked dispatch when it can acquire its own idle Run. */
function laterGroupAnchorSql(c: string): string {
  return `CASE WHEN ${dispatchHasBatchStatusSql(c)} THEN (
    SELECT parent.id FROM command sibling
    JOIN execution member ON member.id=sibling.agent_source_execution_id AND ${resultMailPredicate('sibling', 'member')}
    JOIN run parent ON parent.id=json_extract(sibling.request_json,'$.parentRunId')
      AND parent.session_id=sibling.session_id AND parent.origin_store_id=sibling.origin_store_id
      AND parent.root_work_command_id=sibling.root_work_command_id AND parent.root_work_seq=sibling.root_work_seq
      AND parent.context_selection_id=sibling.mail_selection_id AND parent.status='completed' AND parent.cancel_requested=0
    WHERE sibling.session_id=${c}.session_id AND sibling.origin_store_id=${c}.origin_store_id
      AND sibling.subject_id=${c}.subject_id AND sibling.mail_selection_id=${c}.mail_selection_id
      AND sibling.root_work_seq>${c}.root_work_seq AND sibling.status='accepted' AND sibling.cancelled=0
      AND sibling.mail_received_run_id IS NULL AND ${idleWakeGrantSql('sibling', 'member')}
      AND ${pendingResultDeliverySql('member')} AND parent.id IN (${reportGroupParentsSql(c)})
    ORDER BY parent.root_work_seq DESC,sibling.seq LIMIT 1
  ) END`;
}

/** Count each sibling until it has delivered its report or can no longer do so. */
function outstandingChildReports(db: SqliteOperations, command: Row, execution: Row) {
  const parentRunId = String(parse(command.request_json).parentRunId);
  const count = db.row(
    `SELECT COUNT(*) AS remaining FROM execution source
      JOIN execution peer ON peer.parent_execution_id=source.id AND peer.kind='job'
        AND peer.session_id=source.session_id AND peer.origin_store_id=source.origin_store_id
        AND peer.root_work_command_id=source.root_work_command_id AND peer.root_work_seq=source.root_work_seq
        AND peer.root_session_id=source.root_session_id
      JOIN session child ON child.id=peer.child_session_id AND child.parent_id=peer.session_id
        AND child.root_id=peer.root_session_id
      JOIN command origin ON origin.id=peer.origin_command_id AND origin.kind='operation.agent'
        AND origin.session_id=peer.session_id AND origin.origin_store_id=peer.origin_store_id
        AND origin.root_work_command_id=peer.root_work_command_id AND origin.root_work_seq=peer.root_work_seq
      WHERE source.run_id=? AND source.kind='tool' AND source.state='succeeded'
        AND source.session_id=? AND source.origin_store_id=?
        AND source.root_work_command_id=? AND source.root_work_seq=? AND origin.subject_id=?
        AND peer.id<>? AND json_extract(peer.after_turn_json,'$.kind')='agent_completion'
        AND json_extract(peer.after_turn_json,'$.parentRunId')=source.run_id
        AND json_extract(peer.after_turn_json,'$.sourceExecutionId')=source.id
        AND json_extract(peer.after_turn_json,'$.contextSelectionId')=?
        AND (peer.state IN('planned','dispatching','running') OR (peer.delivery<>'consumed' AND EXISTS(
          SELECT 1 FROM command sibling WHERE sibling.status IN('accepted','needs_review')
            AND sibling.cancelled=0 AND sibling.subject_id=origin.subject_id AND ${resultMailPredicate('sibling', 'peer')}
        )))`,
    parentRunId,
    command.session_id!,
    command.origin_store_id!,
    command.root_work_command_id!,
    command.root_work_seq!,
    command.subject_id!,
    execution.id!,
    command.mail_selection_id!,
  )!;
  return { dispatchRunId: parentRunId, remaining: Number(count.remaining) };
}

/** A deferred result becomes runnable only when its actual admission inputs change. */
function reportWaitStateSql(c: string): string {
  return `json_object(
    'control',(SELECT control_revision FROM session WHERE id=(SELECT root_id FROM session WHERE id=${c}.session_id)),
    'selection',(SELECT context_selection_id FROM session WHERE id=${c}.session_id),
    'stop',(SELECT stop_boundary FROM session WHERE id=(SELECT root_id FROM session WHERE id=${c}.session_id)),
    'selected',(SELECT MAX(seq) FROM command WHERE session_id=(SELECT root_id FROM session WHERE id=${c}.session_id) AND
      kind IN('run.start','input.follow_up') AND agent_source_execution_id IS NULL AND target_command_id IS NULL),
    'active',(SELECT id||':'||status FROM run WHERE session_id=${c}.session_id AND is_active=1),
    'humanBusiness',${queuedHumanBusinessSql(c)},
    'parent',(SELECT status||':'||cancel_requested FROM run WHERE id=json_extract(${c}.request_json,'$.parentRunId')),
    'childBatchPending',${childBatchPendingSql(c)},
    'laterGroupAnchor',${laterGroupAnchorSql(c)},
    'carriers',(WITH RECURSIVE ancestry(kind,request_json,carrier_id,depth) AS (
      SELECT o.kind,o.request_json,o.agent_carrier_execution_id,0 FROM run p JOIN command o ON o.id=p.origin_command_id
      WHERE p.id=json_extract(${c}.request_json,'$.parentRunId') AND p.session_id=${c}.session_id
      UNION ALL
      SELECT o.kind,o.request_json,o.agent_carrier_execution_id,a.depth+1 FROM ancestry a
      JOIN run p ON p.id=json_extract(a.request_json,'$.parentRunId') AND p.session_id=${c}.session_id
      JOIN command o ON o.id=p.origin_command_id
      WHERE a.kind ='job.report' AND a.depth<63)
      SELECT json_group_array(json_array(e.id,e.state,e.cancel_requested)) FROM ancestry a JOIN execution e
      ON e.id=CASE WHEN a.kind='input.follow_up' THEN a.carrier_id
        WHEN a.kind='child.start' THEN json_extract(a.request_json,'$.parentExecutionId') END
      WHERE e.child_session_id=${c}.session_id),
    'cancelled',${c}.cancelled,
    'result',(SELECT state||':'||delivery||':'||cancel_requested FROM execution WHERE id=json_extract(${c}.request_json,'$.executionId')),
    'policy',(SELECT COALESCE(MAX(rowid),0) FROM host_mutation WHERE origin_store_id=${c}.origin_store_id AND subject_id=${c}.subject_id AND state='applied'
      AND((kind='permission.mode' AND(scope='session:'||(SELECT root_id FROM session WHERE id=${c}.session_id) OR json_extract(safe_request_json,'$.makeDefault')=1))
       OR(kind='workspace.trust' AND scope='workspace:'||(SELECT workspace_id FROM session WHERE id=${c}.session_id)))))`;
}
export function runnableCommandPredicate(c = 'command'): string {
  return `(${c}.kind<>'job.report' OR COALESCE(json_extract(${c}.receipt_json,'$.outcome'),'')<>'report_deferred'
    OR COALESCE(json_extract(${c}.receipt_json,'$.waitState'),'')<>${reportWaitStateSql(c)})`;
}
function deferReport(db: SqliteOperations, command: Row, reason: string) {
  const { waitState, batchStatus } = db.row(
    `SELECT ${reportWaitStateSql('c')} AS waitState, ${dispatchHasBatchStatusSql('c')} AS batchStatus
      FROM command c WHERE c.id=?`,
    command.id!,
  )!;
  const prior = parse(command.receipt_json);
  const receipt: Json = {
    outcome: 'report_deferred',
    reason,
    executionId: parse(command.request_json).executionId!,
    controlRevision: String(
      db.row('SELECT control_revision FROM session WHERE id=?', command.session_id!)!
        .control_revision,
    ),
    waitState: String(waitState),
    ...(batchStatus &&
    (reason === 'idle_authorization_denied' || prior.idleAuthorizationDenied === true)
      ? { idleAuthorizationDenied: true }
      : {}),
  };
  if (canonicalJson(prior) !== canonicalJson(receipt)) {
    db.run('UPDATE command SET receipt_json=? WHERE id=?', canonicalJson(receipt), command.id!);
    db.event(String(command.session_id), String(command.id), 'job.report_deferred');
  }
  return {
    command: db.command(db.row('SELECT * FROM command WHERE id=?', command.id!)!),
    run: null,
    started: false,
  };
}
/** Read exact ancestry without granting dispatch authority while its carrier settles. */
function childReportCarrierProof(db: SqliteOperations, report: Row, seen = new Set<string>()): Row {
  if (seen.has(String(report.id)) || seen.size >= 64) throw new AgentError('report_unverifiable');
  seen.add(String(report.id));
  const request = parse(report.request_json);
  const result = db.row('SELECT * FROM execution WHERE id=?', String(request.executionId));
  const binding = result?.after_turn_json ? parse(result.after_turn_json) : null;
  if (binding?.kind !== 'agent_completion') throw new AgentError('report_unverifiable');
  const parent =
    binding &&
    db.row(
      'SELECT * FROM run WHERE id=? AND session_id=?',
      String(binding.parentRunId),
      report.session_id!,
    );
  const start =
    parent &&
    db.row(
      "SELECT * FROM command WHERE id=? AND kind IN('child.start','input.follow_up','job.report')",
      parent.origin_command_id!,
    );
  const startBody = start && parse(start.request_json);
  const reportOrigin = start && start.kind === 'job.report';
  if (reportOrigin && parse(start.receipt_json).runId !== parent?.id)
    throw new AgentError('report_unverifiable');
  const inherited = reportOrigin ? childReportCarrierProof(db, start, seen) : null;
  const carrierId =
    start?.kind === 'input.follow_up'
      ? start.agent_carrier_execution_id
      : start?.kind === 'child.start'
        ? startBody?.parentExecutionId
        : null;
  const carrier =
    inherited ||
    (startBody && typeof carrierId === 'string'
      ? db.row(
          'SELECT * FROM execution WHERE id=? AND child_session_id=?',
          String(carrierId),
          report.session_id!,
        )
      : null);
  if (carrier && start?.kind === 'child.start') verifyFirstActivation(db, carrier, start);
  if (
    !result ||
    !binding ||
    !parent ||
    !start ||
    !carrier ||
    report.kind !== 'job.report' ||
    !['accepted', 'applied'].includes(String(report.status)) ||
    report.id !==
      `report-${digest([String(result.origin_store_id), String(result.id), String(result.result_revision)])}` ||
    report.session_id !== result.session_id ||
    parent.id !== request.parentRunId ||
    (start.kind !== 'job.report' && start.id !== `child-start-${carrier.id}`) ||
    (start.kind === 'input.follow_up' &&
      (start.agent_source_execution_id !== carrier.parent_execution_id ||
        start.input_context_selection_id !== parent.context_selection_id ||
        !carrier.predecessor_execution_id ||
        db.row(
          'SELECT child_session_id FROM execution WHERE id=?',
          carrier.predecessor_execution_id,
        )?.child_session_id !== parent.session_id)) ||
    parent.status !== 'completed' ||
    parent.cancel_requested ||
    carrier.origin_store_id !== db.metadata().storeId ||
    carrier.cancel_requested ||
    !['dispatching', 'running', 'succeeded', 'failed'].includes(String(carrier.state)) ||
    result.origin_store_id !== report.origin_store_id ||
    start.subject_id !== report.subject_id ||
    parent.root_work_command_id !== report.root_work_command_id ||
    String(parent.root_work_seq) !== String(report.root_work_seq) ||
    carrier.root_work_command_id !== report.root_work_command_id ||
    String(carrier.root_work_seq) !== String(report.root_work_seq)
  )
    throw new AgentError('report_unverifiable');
  return {
    ...carrier,
    report_deadline_at: parent.deadline_at ?? null,
    report_command_id: report.id!,
  };
}
/** Only an actual sealed report may retain its completed child origin as ancestry. */
export function childReportCarrier(
  db: SqliteOperations,
  report: Row,
  seen = new Set<string>(),
): Row {
  const carrier = childReportCarrierProof(db, report, seen);
  if (!['succeeded', 'failed'].includes(String(carrier.state)))
    throw new AgentError('report_unverifiable');
  return carrier;
}
export function validateAfterTurnAuthorization(
  db: SqliteOperations,
  parent: Row,
  authorization: AfterTurnAuthorization,
): void {
  if (
    !authorization ||
    Object.keys(authorization).some(
      (key) => !['revision', 'controlReads', 'reuseForDelivery'].includes(key),
    ) ||
    (authorization.reuseForDelivery !== undefined && authorization.reuseForDelivery !== true) ||
    typeof authorization.revision !== 'string' ||
    !authorization.revision ||
    authorization.revision.length > 4096
  )
    throw new AgentError('after_turn_authorization_invalid');
  verifyHostControlDispatch(db, parent, {
    expectedStoreId: String(parent.origin_store_id),
    authorization: {
      allowed: true,
      revision: authorization.revision,
      controlReads: authorization.controlReads,
    },
  } as DispatchInput);
}
export function sealAfterTurn(
  db: SqliteOperations,
  parent: Row,
  input: { afterTurnAuthorization?: AfterTurnAuthorization; collaborationCompletion?: true },
  configuration: Json,
): Json | null {
  if (!input.collaborationCompletion) return null;
  const session = db.row('SELECT * FROM session WHERE id=?', parent.session_id!);
  const run =
    parent.run_id !== null &&
    db.row('SELECT * FROM run WHERE id=? AND session_id=?', parent.run_id!, parent.session_id!);
  if (
    !session ||
    parent.kind !== 'tool' ||
    !run ||
    !run.is_active ||
    run.cancel_requested ||
    parent.cancel_requested
  )
    throw new AgentError('after_turn_scope_unsupported');
  const origin = db.row('SELECT kind FROM command WHERE id=?', run.origin_command_id!);
  if (
    !origin ||
    !['run.start', 'input.follow_up', 'child.start', 'job.report'].includes(String(origin.kind))
  )
    throw new AgentError('after_turn_scope_unsupported');
  if (input.afterTurnAuthorization)
    validateAfterTurnAuthorization(db, parent, input.afterTurnAuthorization);
  return {
    kind: 'agent_completion',
    parentRunId: String(run.id),
    sourceExecutionId: String(parent.id),
    definitionId: String(parent.adapter_id),
    definitionVersion: String(parent.definition_version),
    inputDigest: digest(parse(parent.intent_json)),
    configuration,
    contextSelectionId: String(session.context_selection_id),
    authorization: (input.afterTurnAuthorization ?? null) as unknown as Json,
  };
}
function cancelledChildResult(execution: Row): boolean {
  // The original parent may observe a child-specific Stop as a cancelled result.
  return (
    execution.state === 'cancelled' &&
    execution.delivery === 'suppressed' &&
    execution.delivery_reason === 'execution_cancel'
  );
}

function suppression(
  db: SqliteOperations,
  execution: Row,
  binding: Record<string, Json>,
): string | null {
  const session = db.row('SELECT * FROM session WHERE id=?', execution.session_id!);
  const parent = db.row(
    'SELECT * FROM run WHERE id=? AND session_id=?',
    String(binding.parentRunId),
    execution.session_id!,
  );
  if (!session || session.delete_requested) return 'session_deleted';
  if (execution.origin_store_id !== db.metadata().storeId) return 'origin_store_changed';
  if (session.context_selection_id !== binding.contextSelectionId) return 'context_rewound';
  if (BigInt(execution.root_work_seq!) <= BigInt(session.stop_boundary!)) return 'cancelled';
  const verifiedParent =
    parent &&
    parent.origin_store_id === execution.origin_store_id &&
    parent.root_work_command_id === execution.root_work_command_id &&
    String(parent.root_work_seq) === String(execution.root_work_seq)
      ? parent
      : null;
  const reportCancellation =
    cancelledChildResult(execution) &&
    verifiedParent !== null &&
    Boolean(
      db.row(
        `SELECT (COALESCE(json_extract(CASE WHEN json_valid(r.config_json) THEN r.config_json END,'$.snapshot.agentCompletionWake'),'')='per_result'
        OR ${groupedReportRunSql('r')}) AS allowed FROM run r WHERE r.id=?`,
        verifiedParent.id!,
      )?.allowed,
    );
  if (execution.cancel_requested && !reportCancellation) return 'cancelled';
  if (execution.state === 'outcome_unknown') return 'outcome_unknown';
  if (!['succeeded', 'failed', 'cancelled'].includes(String(execution.state)))
    return 'result_unsettled';
  if (!verifiedParent) return 'parent_unverifiable';
  if (
    verifiedParent.cancel_requested ||
    ['failed', 'cancelled', 'interrupted'].includes(String(verifiedParent.status))
  )
    return 'parent_stopped';
  if (
    verifiedParent.deadline_at !== null &&
    BigInt(verifiedParent.deadline_at!) <= BigInt(Date.now())
  )
    return 'child_deadline_exceeded';
  if (execution.delivery !== 'pending' && !reportCancellation) return 'result_not_pending';
  return null;
}
function startReportRun(
  db: SqliteOperations,
  command: Row,
  parent: Row,
  runId: string,
  selectionId: string,
) {
  db.run(
    "INSERT INTO run(id,session_id,origin_command_id,origin_store_id,root_work_command_id,root_work_seq,status,is_active,config_json,requirements_json,started_at,deadline_at,context_selection_id) VALUES(?,?,?,?,?,?,'running',1,?,?,?,?,?)",
    runId,
    command.session_id!,
    command.id!,
    command.origin_store_id!,
    command.root_work_command_id!,
    command.root_work_seq!,
    parent.config_json!,
    parent.requirements_json!,
    Date.now(),
    parent.deadline_at!,
    selectionId,
  );
}

// Confirmed questions use the same continuation authority as the original
// assignment, but never claim or consume a child completion.
export function registerQuestionReport(db: SqliteOperations, mail: Row, sender: Row) {
  const envelope = parse(mail.request_json);
  const carrier = db.row('SELECT * FROM execution WHERE id=?', String(envelope.carrierExecutionId));
  if (
    !carrier?.after_turn_json ||
    carrier.child_session_id !== sender.session_id ||
    carrier.session_id !== mail.mail_target_session_id ||
    carrier.cancel_requested ||
    carrier.session_id !== carrier.root_session_id ||
    !sender.dispatched ||
    sender.cancel_requested
  )
    return;
  const binding = parse(carrier.after_turn_json);
  if (
    binding.kind !== 'agent_completion' ||
    !binding.authorization ||
    binding.contextSelectionId !== mail.mail_selection_id
  )
    return;
  const commandId = 'question-' + String(mail.id);
  const request: Json = {
    kind: 'job.report',
    blockingMessageId: String(mail.id),
    parentRunId: binding.parentRunId!,
    executionId: String(carrier.id),
    contextSelectionId: binding.contextSelectionId!,
  };
  db.insertCommand(
    {
      expectedStoreId: String(mail.origin_store_id),
      commandId,
      sessionId: String(carrier.session_id),
      subjectId: String(mail.subject_id),
    } as Parameters<SqliteOperations['insertCommand']>[0],
    request,
    digest(request),
    'accepted',
    { outcome: 'question_pending' },
  );
  db.run(
    'UPDATE command SET root_work_command_id=?,root_work_seq=? WHERE id=?',
    carrier.root_work_command_id!,
    carrier.root_work_seq!,
    commandId,
  );
  db.event(String(carrier.session_id), commandId, 'job.report_registered');
}

function applyQuestionReport(
  db: SqliteOperations,
  command: Row,
  input: Parameters<Store['applyJobReport']>[0],
) {
  const request = parse(command.request_json);
  const id = String(request.blockingMessageId);
  const mail = db.row("SELECT * FROM command WHERE kind='agent.message' AND id=?", id);
  const carrier = db.row('SELECT * FROM execution WHERE id=?', String(request.executionId));
  const parent = db.row('SELECT * FROM run WHERE id=?', String(request.parentRunId));
  const binding = carrier?.after_turn_json ? parse(carrier.after_turn_json) : undefined;
  const source =
    carrier && db.row('SELECT * FROM execution WHERE id=?', carrier.parent_execution_id!);
  const done = (reason: string) => {
    db.run(
      "UPDATE command SET status='rejected',receipt_json=? WHERE id=?",
      canonicalJson({ outcome: 'suppressed', reason }),
      command.id!,
    );
    db.event(String(command.session_id), String(command.id), 'command.settled');
    return {
      command: db.command(db.row('SELECT * FROM command WHERE id=?', command.id!)!),
      run: null,
      started: false,
    };
  };
  if (
    !mail ||
    !parent ||
    !carrier ||
    !source ||
    !binding ||
    command.id !== 'question-' + id ||
    mail.extension_id !== 'builtin.task' ||
    !mail.mail_confirmed ||
    mail.status !== 'applied' ||
    mail.mail_received_message_id ||
    mail.cancelled ||
    command.cancelled ||
    mail.subject_id !== command.subject_id ||
    mail.mail_target_session_id !== command.session_id ||
    carrier.session_id !== command.session_id ||
    carrier.child_session_id !== mail.session_id ||
    carrier.cancel_requested ||
    !['dispatching', 'running'].includes(String(carrier.state)) ||
    binding.kind !== 'agent_completion' ||
    binding.parentRunId !== parent.id ||
    binding.sourceExecutionId !== source.id ||
    source.state !== 'succeeded' ||
    source.cancel_requested ||
    source.run_id !== parent.id ||
    source.session_id !== parent.session_id ||
    parent.session_id !== command.session_id ||
    parent.status !== 'completed' ||
    parent.cancel_requested ||
    parent.context_selection_id !== mail.mail_selection_id ||
    binding.contextSelectionId !== mail.mail_selection_id ||
    [parent, carrier, source, mail].some(
      (row) =>
        row.origin_store_id !== input.expectedStoreId ||
        row.root_work_command_id !== command.root_work_command_id ||
        row.root_work_seq !== command.root_work_seq,
    ) ||
    parse(mail.request_json).carrierExecutionId !== carrier.id ||
    db.row('SELECT id FROM run WHERE session_id=? AND is_active=1', command.session_id!) ||
    db.row(
      "SELECT id FROM command WHERE session_id=? AND kind IN('run.start','input.follow_up','input.steer') AND agent_source_execution_id IS NULL AND cancelled=0 AND (status='accepted' OR seq>?)",
      command.session_id!,
      command.root_work_seq!,
    )
  )
    return done('question_not_current');
  const eligibility = readWorkEligibility(db, {
    sessionId: String(command.session_id),
    rootWorkCommandId: String(command.root_work_command_id),
    rootWorkSeq: String(command.root_work_seq),
    contextSelectionId: String(mail.mail_selection_id),
  });
  const authorization = reportAuthorizedAtDispatch(binding)
    ? (binding.authorization as unknown as AfterTurnAuthorization)
    : input.authorization;
  if (eligibility.state !== 'eligible' || !authorization || input.recovery || input.activeOnly)
    return done('question_wake_denied');
  validateAfterTurnAuthorization(db, source, authorization);
  assertNoExecutionGroupFence(db, String(command.session_id));
  db.active(input.owner, String(command.id));
  const runId = randomUUID();
  startReportRun(db, command, parent, runId, String(mail.mail_selection_id));
  const received = receiveAgentMessages(
    db,
    { owner: input.owner, expectedStoreId: input.expectedStoreId, runId, messageIds: [id] },
    true,
  );
  if (received.length !== 1) throw new AgentError('agent_message_unverifiable');
  db.run(
    "UPDATE command SET status='applied',receipt_json=? WHERE id=?",
    canonicalJson({
      runId,
      executionId: String(carrier.id),
      contextSelectionId: String(mail.mail_selection_id),
      mode: 'idle_new_turn',
      outcome: 'question_received',
      receivedMessageId: received[0]!,
      generation: input.owner.generation,
      controlRevision: eligibility.controlRevision,
    }),
    command.id!,
  );
  db.event(String(command.session_id), runId, 'run.started');
  return {
    command: db.command(db.row('SELECT * FROM command WHERE id=?', command.id!)!),
    run: db.runRecord(db.row('SELECT * FROM run WHERE id=?', runId)!),
    started: true,
  };
}

export function registerJobReport(db: SqliteOperations, executionId: string): void {
  const execution = db.row('SELECT * FROM execution WHERE id=?', executionId);
  if (!execution?.after_turn_json) return;
  const binding = parse(execution.after_turn_json),
    origin = db.row('SELECT * FROM command WHERE id=?', execution.origin_command_id!)!;
  if (binding.kind !== 'agent_completion') throw new AgentError('report_unverifiable');
  const commandId = `report-${digest([String(execution.origin_store_id), executionId, String(execution.result_revision)])}`;
  if (db.row('SELECT id FROM command WHERE id=?', commandId)) return;
  const reason = suppression(db, execution, binding);
  const request: Json = {
    kind: 'job.report',
    mailboxVersion: 1,
    executionId,
    resultRevision: String(execution.result_revision),
    contextSelectionId: binding.contextSelectionId!,
    parentRunId: binding.parentRunId!,
    authorization: binding.authorization!,
  };
  db.insertCommand(
    {
      expectedStoreId: String(execution.origin_store_id),
      commandId,
      sessionId: String(execution.session_id),
      subjectId: String(origin.subject_id),
    } as Parameters<SqliteOperations['insertCommand']>[0],
    request,
    digest(request),
    reason ? 'rejected' : 'accepted',
    {
      executionId,
      outcome: reason ? 'suppressed' : 'report_pending',
      ...(reason ? { reason } : {}),
    },
  );
  db.run(
    'UPDATE command SET root_work_command_id=?,root_work_seq=? WHERE id=?',
    execution.root_work_command_id!,
    execution.root_work_seq!,
    commandId,
  );
  sealResultMail(db, commandId, execution);
  if (reason && execution.delivery === 'pending')
    db.run(
      "UPDATE execution SET delivery='suppressed',delivery_reason=? WHERE id=?",
      reason,
      executionId,
    );
  db.event(String(execution.session_id), commandId, 'job.report_registered');
  registerChildBatchSummary(db, String(binding.parentRunId));
}
export function listPendingJobReports(
  db: SqliteOperations,
  input: Parameters<Store['listPendingJobReports']>[0],
) {
  db.db.run('BEGIN');
  try {
    db.identity(input.expectedStoreId);
    const decimal = (value: string) => {
      if (!/^(0|[1-9][0-9]*)$/.test(value) || BigInt(value) > 9223372036854775807n)
        throw new AgentError('invalid_cursor');
      return BigInt(value);
    };
    const water = String(
        db.row(
          "SELECT COALESCE(MAX(seq),0) AS seq FROM command WHERE session_id=? AND kind ='job.report'",
          input.sessionId,
        )!.seq,
      ),
      upper = decimal(input.upperSeq ?? water),
      after = decimal(input.afterSeq ?? '0'),
      limit = input.limit ?? 50;
    if (after > upper || upper > decimal(water)) throw new AgentError('cursor_ahead');
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new AgentError('invalid_limit');
    const rows = db.rows(
        `SELECT * FROM command WHERE session_id=? AND kind ='job.report' AND NOT ${resultMailEnvelope('command')} AND status='accepted' AND seq>? AND seq<=? ORDER BY seq LIMIT ?`,
        input.sessionId,
        after,
        upper,
        limit + 1,
      ),
      page = rows.slice(0, limit);
    const result = {
      commands: page.map((row) => db.command(row)),
      upperSeq: String(upper),
      highWaterSeq: water,
      nextAfterSeq: rows.length > limit ? String(page.at(-1)!.seq) : null,
    };
    db.db.run('COMMIT');
    return result;
  } catch (error) {
    return db.rollback(error);
  }
}
export interface JobReportRecovery {
  commandId: string;
  subjectId: string;
  expectedConfiguration: Json;
}
function prepareReportRecovery(db: SqliteOperations, report: Row, recovery: JobReportRecovery) {
  if (
    !recovery ||
    Object.keys(recovery).some(
      (key) => !['commandId', 'subjectId', 'expectedConfiguration'].includes(key),
    ) ||
    typeof recovery.commandId !== 'string' ||
    !recovery.commandId ||
    recovery.commandId.length > 256 ||
    typeof recovery.subjectId !== 'string' ||
    !recovery.subjectId ||
    recovery.subjectId.length > 256 ||
    !Object.hasOwn(recovery, 'expectedConfiguration') ||
    recovery.expectedConfiguration === undefined
  )
    throw new AgentError('invalid_report_recovery');
  const session = db.row('SELECT * FROM session WHERE id=?', report.session_id!);
  if (!session || session.parent_id !== null || session.root_id !== session.id)
    throw new AgentError('group_root_required');
  const creator = db.row(
    "SELECT subject_id FROM command WHERE session_id=? AND kind='session.create'",
    report.session_id!,
  );
  if (creator?.subject_id !== recovery.subjectId || report.subject_id !== recovery.subjectId)
    throw new AgentError('permission_denied');
  const request: Json = {
    kind: 'job.report.resume',
    originalReportCommandId: String(report.id),
    expectedConfiguration: recovery.expectedConfiguration,
  };
  const prior = db.row('SELECT * FROM command WHERE id=?', recovery.commandId);
  if (prior) {
    if (
      prior.kind !== 'job.report.resume' ||
      prior.session_id !== report.session_id ||
      prior.subject_id !== recovery.subjectId ||
      prior.origin_store_id !== report.origin_store_id ||
      prior.request_digest !== digest(request) ||
      prior.status !== 'applied'
    )
      throw new AgentError('command_conflict');
    return { request, prior: true };
  }
  if (!['accepted', 'applied', 'needs_review'].includes(String(report.status)))
    throw new AgentError('report_recovery_unavailable');
  if (report.status === 'needs_review') {
    const receipt = parse(report.receipt_json);
    const recovered =
      typeof receipt.recoveryCommandId === 'string'
        ? db.row(
            "SELECT * FROM command WHERE id=? AND kind='session.recover' AND status='applied'",
            receipt.recoveryCommandId,
          )
        : null;
    const recoveredReceipt = recovered ? parse(recovered.receipt_json) : null;
    const recoveredRequest = recovered ? parse(recovered.request_json) : null;
    const legitimateRecovery =
      recovered &&
      recovered.session_id === report.session_id &&
      recovered.origin_store_id === report.origin_store_id &&
      recovered.subject_id === recovery.subjectId &&
      BigInt(recovered.seq!) > BigInt(report.seq!) &&
      recoveredRequest?.decision === 'interrupt' &&
      recoveredReceipt?.sessionId === report.session_id &&
      recoveredReceipt?.storeId === report.origin_store_id;
    if (receipt.reason !== 'report_recovery_required' && !legitimateRecovery)
      throw new AgentError('report_recovery_unavailable');
  }
  const body = parse(report.request_json);
  const parent = db.row(
    'SELECT * FROM run WHERE id=? AND session_id=?',
    String(body.parentRunId),
    report.session_id!,
  );
  if (!parent || parent.origin_store_id !== report.origin_store_id)
    throw new AgentError('report_unverifiable');
  if (canonicalJson(recovery.expectedConfiguration) !== canonicalJson(parse(parent.config_json)))
    throw new AgentError('report_configuration_mismatch');
  return { request, prior: false };
}
/** Verify recovery admission before restoring any host resources; apply still repeats all checks. */
export function verifyJobReportRecovery(
  db: SqliteOperations,
  input: Parameters<Store['verifyJobReportRecovery']>[0],
): void {
  db.db.run('BEGIN');
  try {
    db.identity(input.expectedStoreId);
    const report = db.row(
      "SELECT * FROM command WHERE id=? AND kind ='job.report'",
      input.reportCommandId,
    );
    if (
      !report ||
      report.session_id !== input.sessionId ||
      report.origin_store_id !== input.expectedStoreId
    )
      throw new AgentError('report_recovery_unavailable');
    prepareReportRecovery(db, report, input.recovery);
    db.db.run('COMMIT');
  } catch (error) {
    db.rollback(error);
  }
}
function recordReportRecovery(
  db: SqliteOperations,
  report: Row,
  recovery: JobReportRecovery | undefined,
  prepared: { request: Json; prior: boolean } | undefined,
  run: Row | null,
  reason?: string,
  deferred = false,
) {
  if (!recovery || !prepared || prepared.prior) return;
  db.insertCommand(
    {
      expectedStoreId: String(report.origin_store_id),
      commandId: recovery.commandId,
      sessionId: String(report.session_id),
      subjectId: recovery.subjectId,
    } as Parameters<SqliteOperations['insertCommand']>[0],
    prepared.request,
    digest(prepared.request),
    'applied',
    {
      reportCommandId: String(report.id),
      runId: run ? String(run.id) : null,
      outcome: deferred ? 'report_deferred' : reason ? 'report_suppressed' : 'report_resumed',
      ...(reason ? { reason } : {}),
    },
  );
  db.event(String(report.session_id), recovery.commandId, 'job.report_recovered');
}
export function applyJobReport(
  db: SqliteOperations,
  input: Parameters<Store['applyJobReport']>[0] & {
    recovery?: JobReportRecovery;
    carriedMessageIds?: string[];
  },
  inTransaction = false,
) {
  const apply = () => {
    db.identity(input.expectedStoreId);
    const command = db.row(
      "SELECT * FROM command WHERE id=? AND kind ='job.report'",
      input.commandId,
    );
    if (!command) throw new AgentError('command_not_found');
    db.owner(input.owner, String(command.session_id));
    if (command.origin_store_id !== input.expectedStoreId)
      throw new AgentError('operation_unverifiable');
    if (
      db.row(`SELECT c.id FROM command c WHERE c.id=? AND ${resultMailEnvelope()}`, command.id!) &&
      !db.row(
        `SELECT c.id FROM command c JOIN execution e ON e.id=c.agent_source_execution_id WHERE c.id=? AND ${resultMailPredicate()}`,
        command.id!,
      )
    )
      throw new AgentError('result_mail_unverifiable');
    const prepared = input.recovery
      ? prepareReportRecovery(db, command, input.recovery)
      : undefined;
    const defer = (reason: string) => {
      if (input.recovery && command.status === 'needs_review')
        db.run("UPDATE command SET status='accepted' WHERE id=?", command.id!);
      const result = deferReport(db, command, reason);
      recordReportRecovery(db, command, input.recovery, prepared, null, reason, true);
      return result;
    };
    if (
      prepared?.prior ||
      command.status === 'applied' ||
      (command.status !== 'accepted' && !input.recovery)
    ) {
      const receipt = parse(command.receipt_json);
      const run =
        typeof receipt.runId === 'string'
          ? db.row(
              'SELECT * FROM run WHERE id=? AND session_id=?',
              receipt.runId,
              command.session_id!,
            )
          : db.row('SELECT * FROM run WHERE origin_command_id=?', command.id!);
      recordReportRecovery(db, command, input.recovery, prepared, run);
      return { command: db.command(command), run: run ? db.runRecord(run) : null, started: false };
    }
    const request = parse(command.request_json);
    if (typeof request.blockingMessageId === 'string')
      return applyQuestionReport(db, command, input);
    const execution = db.row('SELECT * FROM execution WHERE id=?', String(request.executionId));
    if (!execution?.after_turn_json || String(execution.result_revision) !== request.resultRevision)
      throw new AgentError('report_unverifiable');
    const binding = parse(execution.after_turn_json);
    if (binding.kind !== 'agent_completion' || request.mailboxVersion !== 1)
      throw new AgentError('report_unverifiable');
    const parent = db.row('SELECT * FROM run WHERE id=?', String(binding.parentRunId));
    const source = db.row('SELECT * FROM execution WHERE id=?', String(binding.sourceExecutionId));
    let reason = command.cancelled ? 'cancelled' : suppression(db, execution, binding);
    if (
      !source ||
      !parent ||
      command.id !==
        `report-${digest([String(execution.origin_store_id), String(execution.id), String(execution.result_revision)])}` ||
      parent.id !== request.parentRunId ||
      parent.session_id !== execution.session_id ||
      request.contextSelectionId !== binding.contextSelectionId ||
      canonicalJson(request.authorization!) !== canonicalJson(binding.authorization!) ||
      db.row('SELECT subject_id FROM command WHERE id=?', parent.origin_command_id!)?.subject_id !==
        command.subject_id ||
      execution.parent_execution_id !== source.id ||
      source.run_id !== parent.id ||
      source.session_id !== execution.session_id ||
      source.origin_store_id !== execution.origin_store_id ||
      source.root_work_command_id !== execution.root_work_command_id ||
      String(source.root_work_seq) !== String(execution.root_work_seq) ||
      command.session_id !== execution.session_id ||
      command.root_work_command_id !== execution.root_work_command_id ||
      String(command.root_work_seq) !== String(execution.root_work_seq) ||
      canonicalJson(parse(execution.child_configuration_json)) !==
        canonicalJson(binding.configuration!) ||
      source.adapter_id !== binding.definitionId ||
      source.definition_version !== binding.definitionVersion ||
      digest(parse(source.intent_json)) !== binding.inputDigest ||
      source.state !== 'succeeded' ||
      source.cancel_requested
    )
      reason ??= 'source_unverifiable';
    const eligibility = readWorkEligibility(db, {
      sessionId: String(command.session_id),
      rootWorkCommandId: String(command.root_work_command_id),
      rootWorkSeq: String(command.root_work_seq),
      contextSelectionId: String(binding.contextSelectionId),
    });
    if (eligibility.state === 'revoked') reason = eligibility.reason ?? reason ?? 'work_revoked';
    if (reason) {
      db.run(
        "UPDATE command SET status='rejected',receipt_json=? WHERE id=?",
        canonicalJson({ executionId: request.executionId!, outcome: 'suppressed', reason }),
        command.id!,
      );
      if (execution.delivery === 'pending')
        db.run(
          "UPDATE execution SET delivery='suppressed',delivery_reason=? WHERE id=?",
          reason,
          execution.id!,
        );
      db.event(String(command.session_id), String(command.id), 'job.report_suppressed');
      recordReportRecovery(db, command, input.recovery, prepared, null, reason);
      return {
        command: db.command(db.row('SELECT * FROM command WHERE id=?', command.id!)!),
        run: null,
        started: false,
      };
    }
    const { wake, separate, batchStatus } =
      db.row(
        `SELECT ${agentCompletionWakeSql('c')} AS wake, ${separateResultRunSql('c', 'e')} AS separate,
          ${groupedReportRunSql('p')} AS batchStatus
        FROM command c JOIN execution e ON e.id=c.agent_source_execution_id, run p
        WHERE c.id=? AND p.id=?`,
        command.id!,
        parent!.id!,
      ) ?? {};
    const reportCancellation =
      (wake === 'per_result' || Boolean(batchStatus)) && cancelledChildResult(execution);
    const dispatchAuthorized = !input.recovery && reportAuthorizedAtDispatch(binding);
    const active = db.row(
      'SELECT * FROM run WHERE session_id=? AND is_active=1',
      command.session_id!,
    );
    // A queued prompt owns the next idle admission. Results still reach the
    // current Run, so a queued follow-up cannot deadlock work awaiting a child.
    if (
      binding.kind === 'agent_completion' &&
      !active &&
      db.row(
        `SELECT ${queuedHumanBusinessSql('c')} AS seq FROM command c WHERE c.id=?`,
        command.id!,
      )?.seq !== null
    )
      return defer('human_business_queued');

    if (active) {
      const admission =
        !separate &&
        !active.cancel_requested &&
        active.context_selection_id === binding.contextSelectionId &&
        db.row(
          `SELECT ${linkedReportFitsActiveRunSql('c', 'e', 'r')} AS linked
            FROM command c JOIN execution e ON e.id=c.agent_source_execution_id, run r
            WHERE c.id=? AND r.id=? AND ${resultFitsActiveRunSql('c', 'e', 'r')}`,
          command.id!,
          active.id!,
        );
      if (!admission) return defer('session_busy');
      if (admission.linked && !dispatchAuthorized && !input.authorization)
        return defer(
          input.activeOnly ? 'linked_report_authorization_required' : 'idle_authorization_denied',
        );
    } else {
      const readiness = db.row(
        `SELECT ${childBatchPendingSql('c')} AS pending, ${laterGroupAnchorSql('c')} AS anchor
          FROM command c WHERE c.id=?`,
        command.id!,
      )!;
      if (readiness.pending) return defer('child_batch_pending');
      if (readiness.anchor) return defer('related_report_anchor');
    }
    // Idle wake requires an authorized delivery.
    if (!active && batchStatus && binding.authorization === null)
      return defer('idle_authorization_required');
    if (!active && (input.activeOnly || (!dispatchAuthorized && !input.authorization)))
      return defer(
        (wake === 'per_result' || batchStatus) &&
          !input.activeOnly &&
          binding.authorization !== null
          ? 'idle_authorization_denied'
          : 'idle_authorization_required',
      );
    if (input.authorization && source) {
      try {
        validateAfterTurnAuthorization(db, source, input.authorization);
      } catch (error) {
        if (!(error instanceof AgentError) || error.code !== 'permission_control_changed')
          throw error;
        return defer('permission_control_changed');
      }
    }

    assertNoExecutionGroupFence(db, String(command.session_id));
    if (!active && (!parent || parent.is_active || parent.status !== 'completed'))
      return defer('report_parent_active');
    if (
      !active &&
      db.row('SELECT parent_id FROM session WHERE id=?', command.session_id!)?.parent_id !== null
    ) {
      const enclosing = childReportCarrierProof(db, command);
      if (['dispatching', 'running'].includes(String(enclosing.state)))
        return defer('report_carrier_active');
    }
    if (active) db.active(input.owner, String(active.origin_command_id), String(active.id));
    else db.active(input.owner, String(command.id));
    const conversationTurnId = !active
      ? latestReportConversationTurn(db, {
          sessionId: String(command.session_id),
          storeId: String(command.origin_store_id),
          subjectId: String(command.subject_id),
          selectionId: String(binding.contextSelectionId),
        })
      : undefined;
    const runId = active ? String(active.id) : randomUUID();
    if (!active) startReportRun(db, command, parent!, runId, String(binding.contextSelectionId));
    // The target and ack exist only in this transaction; Source publication below
    // rolls back the Run and this binding together on any failure.
    const batchRemaining = batchStatus
      ? Number(
          db.row(
            `SELECT ${childBatchPendingSql('c', true)} AS pending FROM command c WHERE c.id=?`,
            command.id!,
          )!.pending,
        )
      : undefined;
    const agentSummaryScope =
      batchRemaining === undefined
        ? undefined
        : agentReportContext(db, String(command.id), runId, batchRemaining > 0);
    const receipt = {
      runId,
      executionId: String(execution.id),
      resultRevision: String(execution.result_revision),
      contextSelectionId: String(binding.contextSelectionId),
      generation: input.owner.generation,
      controlRevision: eligibility.controlRevision,
      mode: active ? 'active' : 'idle_new_turn',
      outcome: active ? 'report_received' : 'report_started',
      ...(conversationTurnId ? { conversationTurnId } : {}),
      ...(reportCancellation ? { reportCancellation: true } : {}),
      ...(agentSummaryScope ? { agentSummaryScope } : {}),
      ...(!active && (wake === 'per_result' || batchStatus)
        ? {
            agentCompletion:
              batchRemaining !== undefined
                ? { dispatchRunId: String(binding.parentRunId), remaining: batchRemaining }
                : outstandingChildReports(db, command, execution),
          }
        : {}),
    };
    db.run(
      "UPDATE command SET status='applied',receipt_json=? WHERE id=?",
      canonicalJson(receipt),
      command.id!,
    );
    if (reportCancellation && execution.delivery === 'suppressed')
      db.run(
        "UPDATE execution SET delivery='pending',delivery_reason=NULL WHERE id=?",
        execution.id!,
      );
    const consumed = callContextSelection(
      db,
      'consumeJobResult',
      [
        {
          expectedStoreId: input.expectedStoreId,
          owner: input.owner,
          commandId: `consume-${command.id}`,
          sessionId: String(command.session_id),
          executionId: String(execution.id),
          resultRevision: String(execution.result_revision),
          contextSelectionId: String(binding.contextSelectionId),
          targetRunId: runId,
        },
      ],
      true,
    ) as {
      command: import('../types').CommandRecord;
      source: import('../types').ResultContextSource;
    };
    const resultMail = request.mailboxVersion === 1 && binding.kind === 'agent_completion';
    db.run(
      'UPDATE command SET receipt_json=?,mail_target_run_id=CASE WHEN ? THEN ? ELSE mail_target_run_id END,mail_received_run_id=CASE WHEN ? THEN ? ELSE mail_received_run_id END,mail_received_selection_id=CASE WHEN ? THEN ? ELSE mail_received_selection_id END WHERE id=?',
      canonicalJson({
        ...receipt,
        sourceId: consumed.source.id,
        ...(resultMail ? { receivedSourceId: consumed.source.id } : {}),
      }),
      resultMail ? 1 : 0,
      runId,
      resultMail ? 1 : 0,
      runId,
      resultMail ? 1 : 0,
      String(binding.contextSelectionId),
      command.id!,
    );
    if (!active)
      sealParentAgentMailAdoption(db, {
        runId,
        parentRunId: String(parent!.id),
        carrierExecutionId: String(execution.id),
      });
    associateAgentMailWithResult(db, {
      runId,
      carrierExecutionId: String(execution.id),
      resultRevision: String(execution.result_revision),
      sourceId: consumed.source.id,
      messageIds: input.carriedMessageIds ?? [],
    });
    db.event(String(command.session_id), String(command.id), 'job.report_received');
    if (resultMail)
      db.event(String(command.session_id), String(command.id), 'agent.message_received');
    if (!active) db.event(String(command.session_id), runId, 'run.started');
    const run = db.row('SELECT * FROM run WHERE id=?', runId)!;
    recordReportRecovery(db, command, input.recovery, prepared, run);
    return {
      command: db.command(db.row('SELECT * FROM command WHERE id=?', command.id!)!),
      run: db.runRecord(run),
      started: !active,
    };
  };
  return inTransaction ? apply() : db.tx(apply);
}
