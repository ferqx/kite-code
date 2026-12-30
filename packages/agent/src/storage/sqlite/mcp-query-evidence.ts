import { canonicalJson } from '../../json';
import { mcpQueryEvidence } from '../../permissions/mcp-evidence';
import type { DispatchInput, ShellReviewInput } from '../port';
import type { Json } from '../types';
import type { SqliteOperations } from './operations';
import { hash, type Row } from './operations/contracts';

type Query = Pick<ShellReviewInput, 'queryReviewerDigest' | 'queryEvidence'>;
const object = (v: Json | undefined) =>
  v && typeof v === 'object' && !Array.isArray(v) ? v : undefined;
function commonScope(local: Json | undefined) {
  const offers = Array.isArray(local) ? local : [local];
  let value: string | undefined;
  for (const item of offers) {
    const scope = object(object(item)?.scope);
    if (
      !scope ||
      typeof scope.mcpReadProof !== 'string' ||
      !/^[a-f0-9]{64}$/.test(scope.mcpReadProof)
    )
      return;
    const current = canonicalJson({ ...scope, registration: null });
    if (value && value !== current) return;
    value = current;
  }
  return value;
}

// Child authority is independent of the other reader's. Limit cross-actor reuse
// to a direct, originally reviewed assignment with the same literal objective.
// A queued change, a follow-up, or unverifiable provenance falls back to review.
function assignment(db: SqliteOperations, row: Row) {
  if (!row.run_id || row.cancel_requested) return;
  const actor = db.row(
    `SELECT c.id,c.kind,c.request_json,c.subject_id,s.workspace_id
     FROM run r JOIN session s ON s.id=r.session_id
     JOIN session root ON root.id=s.root_id AND root.parent_id IS NULL AND root.workspace_id=s.workspace_id
     JOIN command sponsor ON sponsor.id=r.root_work_command_id AND sponsor.session_id=root.id
     JOIN command c ON c.id=r.origin_command_id AND c.session_id=s.id
       AND sponsor.subject_id=c.subject_id AND sponsor.origin_store_id=r.origin_store_id
     WHERE r.id=? AND r.session_id=? AND r.origin_store_id=? AND c.origin_store_id=r.origin_store_id
       AND c.status='applied' AND c.cancelled=0 AND r.cancel_requested=0 AND s.delete_requested=0
       AND sponsor.cancelled=0 AND root.delete_requested=0
       AND root.stop_boundary<r.root_work_seq AND s.stop_boundary<r.root_work_seq
       AND r.root_work_command_id=? AND r.root_work_seq=? AND s.root_id=?
       AND (s.id=s.root_id OR s.parent_id=s.root_id)
       AND NOT EXISTS (SELECT 1 FROM command h WHERE h.session_id IN (s.id,root.id) AND h.origin_store_id=r.origin_store_id
         AND h.root_work_command_id=r.root_work_command_id AND h.root_work_seq=r.root_work_seq
         AND h.kind IN ('input.steer','agent.queued_input') AND h.status IN ('accepted','applied'))`,
    row.run_id,
    row.session_id!,
    row.origin_store_id!,
    row.root_work_command_id!,
    row.root_work_seq!,
    row.root_session_id!,
  );
  if (!actor) return;
  const request = object(JSON.parse(String(actor.request_json)));
  if (!request) return;
  const root = row.root_session_id === row.session_id;
  const text = root ? request.content : object(request.input)?.content;
  if (typeof text !== 'string' || !text.trim()) return;
  if (root) {
    if (
      row.parent_execution_id ||
      actor.id !== row.root_work_command_id ||
      !['run.start', 'input.follow_up'].includes(String(actor.kind))
    )
      return;
  } else if (
    actor.kind !== 'child.start' ||
    row.parent_execution_id !== request.parentExecutionId ||
    typeof request.parentExecutionId !== 'string' ||
    !db.row(
      `SELECT 1 FROM execution c JOIN execution p ON p.id=c.parent_execution_id
      JOIN run parent ON parent.id=p.run_id AND parent.session_id=c.session_id
      JOIN command issuer ON issuer.id=parent.origin_command_id AND issuer.session_id=c.session_id
      JOIN shell_review r ON r.execution_id=p.id AND r.attempt=p.attempt
         AND r.binding=json_extract(p.dispatch_authorization_json,'$.actionReviewBinding')
         AND r.policy=json_extract(p.dispatch_authorization_json,'$.revision')
      WHERE c.id=? AND c.child_session_id=? AND c.session_id=? AND c.origin_store_id=?
        AND c.root_work_command_id=? AND c.root_work_seq=? AND c.dispatched=1 AND c.cancel_requested=0
        AND c.kind='job' AND c.adapter_id IN ('agent/explore','agent/general') AND c.state IN ('running','succeeded')
        AND parent.origin_store_id=c.origin_store_id AND parent.root_work_command_id=c.root_work_command_id
        AND parent.root_work_seq=c.root_work_seq AND parent.cancel_requested=0
        AND (parent.is_active=1 OR parent.status='completed')
        AND issuer.subject_id=? AND issuer.origin_store_id=c.origin_store_id AND issuer.cancelled=0
        AND p.session_id=c.session_id AND p.origin_store_id=c.origin_store_id AND p.root_work_command_id=c.root_work_command_id
        AND p.root_work_seq=c.root_work_seq AND p.dispatched=1 AND p.cancel_requested=0
        AND p.adapter_id='task.spawn' AND p.kind='tool' AND p.state='succeeded'
        AND json_extract(p.intent_json,'$.prompt')=? AND json_extract(c.intent_json,'$.content')=?
        AND r.action_domain='delegation' AND r.state='approve_once'
        AND json_extract(r.assessment_json,'$.authorization')='high'
        AND json_extract(r.assessment_json,'$.scopeMatch')='matched'
        AND json_extract(r.assessment_json,'$.prohibited')=0`,
      request.parentExecutionId,
      row.session_id!,
      row.root_session_id!,
      row.origin_store_id!,
      row.root_work_command_id!,
      row.root_work_seq!,
      actor.subject_id!,
      text,
      text,
    )
  )
    return;
  return hash([String(actor.subject_id), String(actor.workspace_id), text]);
}

export function queryEpoch(db: SqliteOperations, job: Row) {
  return (
    ':clear:' +
    String(
      db.row(
        `SELECT CAST(MAX(seq) AS TEXT) AS seq FROM permission_grant_change
     WHERE origin_store_id=? AND session_id IN (?,?) AND kind='clear'`,
        job.origin_store_id!,
        job.session_id!,
        job.root_session_id!,
      )?.seq ?? '0',
    )
  );
}

// Only a successful original assessment may be the source. The lookup retains
// the original Session + Run checks for unshared evidence and verifies the
// source again at dispatch when using another caller's observation.
export function originalQuery(
  db: SqliteOperations,
  target: Row,
  current: Row,
  query: Query,
  sourceBinding?: string,
) {
  if (
    !query.queryEvidence ||
    !query.queryReviewerDigest ||
    !target.run_id ||
    !/^[a-f0-9]{64}$/.test(query.queryReviewerDigest)
  )
    return;
  const shared = commonScope(query.queryEvidence);
  const identity = shared && assignment(db, target);
  if (target.parent_execution_id && !identity) return;
  const epoch = queryEpoch(db, target);
  const candidates = db.rows(
    `SELECT e.*,r.binding AS original_binding,r.assessment_json AS original_assessment,
         r.action_fingerprint AS original_fingerprint,r.policy AS original_policy
       FROM execution e JOIN shell_review r ON e.id=r.execution_id AND r.attempt=e.attempt
       WHERE e.origin_store_id=? AND e.root_work_command_id=? AND e.root_work_seq=? AND e.root_session_id=?
         AND e.adapter_id=? AND e.definition_version=? AND e.intent_json=?
         AND e.dispatched=1 AND e.state='succeeded' AND e.cancel_requested=0
         AND json_extract(e.result_json,'$.outcome')='succeeded'
         AND r.action_domain='mcp' AND r.state='approve_once' AND r.user_evidence=? AND r.action_effect=?
         AND r.reason<>'mcp_query_evidence_reused' AND r.context_digest GLOB ?
         AND json_extract(r.assessment_json,'$.risk')='low'
         AND json_extract(r.assessment_json,'$.authorization')='high'
         AND json_extract(r.assessment_json,'$.scopeMatch')='matched'
         AND json_extract(r.assessment_json,'$.prohibited')=0
         AND ((e.run_id=? AND e.session_id=? AND r.policy=? AND r.action_fingerprint=?) OR
           (?=1 AND e.session_id<>?)) AND (? IS NULL OR r.binding=?)
       ORDER BY r.ended_at DESC LIMIT 16`,
    target.origin_store_id!,
    target.root_work_command_id!,
    target.root_work_seq!,
    target.root_session_id!,
    target.adapter_id!,
    target.definition_version!,
    target.intent_json!,
    current.user_evidence!,
    current.action_effect!,
    '*:reviewer:' + query.queryReviewerDigest + epoch,
    target.run_id,
    target.session_id!,
    current.policy!,
    current.action_fingerprint!,
    identity ? 1 : 0,
    target.session_id!,
    sourceBinding ?? null,
    sourceBinding ?? null,
  );
  for (const candidate of candidates) {
    if (!candidate.dispatch_authorization_json || epoch !== queryEpoch(db, candidate)) continue;
    const accepted = JSON.parse(
      String(candidate.dispatch_authorization_json),
    ) as DispatchInput['authorization'];
    if (
      candidate.original_binding !== accepted.actionReviewBinding ||
      candidate.original_policy !== accepted.revision
    )
      continue;
    const evidence = mcpQueryEvidence(accepted.snapshot, String(candidate.original_fingerprint));
    if (!evidence) continue;
    if (candidate.session_id === target.session_id) {
      if (candidate.parent_execution_id !== target.parent_execution_id) continue;
      if (canonicalJson(evidence.local) !== canonicalJson(query.queryEvidence)) continue;
    } else if (
      !identity ||
      !shared ||
      !evidence.common ||
      canonicalJson(evidence.common) !== shared ||
      identity !== assignment(db, candidate)
    )
      continue;
    return {
      binding: String(candidate.original_binding),
      assessment: String(candidate.original_assessment),
    };
  }
  return;
}
