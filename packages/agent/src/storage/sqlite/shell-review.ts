import { createHash } from 'node:crypto';
import { canonicalJson } from '../../json';
import { dispatchScopeLeaves } from '../../permissions/dispatch-scope';
import type { DispatchInput, ShellReviewInput, ShellReviewRecord } from '../port';
import { AgentError, type Json } from '../types';
import { currentTarget } from './authorization-policy-evidence';
import { verifyHostControlReads } from './host-control-dispatch';
import type { SqliteOperations } from './operations';
import type { Row } from './operations/contracts';
import { shellAuthority } from './shell-authority';

const hash = (data: Json) => createHash('sha256').update(canonicalJson(data)).digest('hex');
const object = (v: Json | undefined) =>
  v && typeof v === 'object' && !Array.isArray(v) ? v : null;
function scope(db: SqliteOperations, job: Row, material = false) {
  const authority = shellAuthority(db, job);
  const answers = new Map<string, Json>();
  for (const answer of authority.questionAnswers) {
    const entry = object(answer);
    if (
      entry?.authorization === 'task_clarification' &&
      typeof entry.commandId === 'string' &&
      Array.isArray(entry.questions)
    ) {
      answers.set(
        entry.commandId,
        entry.questions.map((value) => {
          const q = object(value);
          return {
            question: q?.question ?? null,
            ...(q?.selectedOptions ? { selectedOptions: q.selectedOptions } : {}),
            ...(q?.text ? { text: q.text } : {}),
          };
        }),
      );
    }
  }
  const parent =
    job.parent_execution_id &&
    db.row(
      `SELECT json_extract(p.intent_json,'$.description') AS description FROM execution p
     WHERE p.id=? AND p.origin_store_id=? AND p.session_id=? AND p.root_work_command_id=?
       AND p.kind='tool' AND p.adapter_id IN ('shell.execute','shell.launch') AND p.definition_version='1'
       AND json_extract(p.intent_json,'$.command')=json_extract(?,'$.command')`,
      job.parent_execution_id,
      job.origin_store_id!,
      job.session_id!,
      job.root_work_command_id!,
      job.intent_json!,
    );
  const description =
    parent && typeof parent.description === 'string' ? parent.description : undefined;
  const rows = db.rows(
    "SELECT id,session_id,kind,request_digest,cancelled FROM command WHERE origin_store_id=? AND root_work_command_id=? AND (id=? OR id IN (SELECT value FROM json_each(?)) OR (session_id=? AND kind='child.start') OR (kind='input.steer' AND session_id IN (?,?) AND status IN ('accepted','applied'))) ORDER BY CASE WHEN session_id=? THEN 0 ELSE 1 END,seq LIMIT 66",
    job.origin_store_id!,
    job.root_work_command_id!,
    job.root_work_command_id!,
    JSON.stringify([...answers.keys()]),
    job.session_id!,
    job.session_id!,
    job.root_session_id!,
    job.root_session_id!,
  );
  if (!rows.length || rows.length > 65) throw new AgentError('shell_review_context_unavailable');
  const digest = hash([
    rows.map((r) => [String(r.id), String(r.request_digest), Boolean(r.cancelled)]),
    authority.authorityDigest,
    description ?? null,
  ]);
  const context: Json[] = [];
  if (material && !authority.pending) {
    for (const row of rows) {
      const questions = answers.get(String(row.id));
      if (questions) {
        context.push({ source: 'user', kind: 'ask_user', questions });
        continue;
      }
      if (
        row.cancelled ||
        !['run.start', 'input.follow_up', 'input.steer', 'child.start'].includes(String(row.kind))
      )
        continue;
      const command = db.row('SELECT * FROM command WHERE id=?', row.id!);
      const request = command && object(db.command(command).request);
      const text = row.kind === 'child.start' ? object(request?.input)?.content : request?.content;
      if (typeof text === 'string')
        context.push({
          source:
            row.session_id === job.root_session_id && row.kind !== 'child.start'
              ? 'user'
              : 'delegated',
          text,
        });
    }
  }
  return { digest, context, description };
}

export function shellReview(db: SqliteOperations, input: ShellReviewInput): ShellReviewRecord {
  return db.tx(() => {
    const target = currentTarget(db, { ...input, targetExecutionId: input.executionId });
    if (
      target.kind !== 'job' ||
      target.adapter_id !== 'shell.command' ||
      target.definition_version !== '1' ||
      Number(target.attempt) !== input.attempt ||
      hash(JSON.parse(String(target.intent_json))) !== input.inputDigest ||
      !/^[a-f0-9]{64}$/.test(input.binding)
    )
      throw new AgentError('shell_review_target_changed');
    verifyHostControlReads(db, target, input.expectedStoreId, input.controlReads);
    const prior = db.row('SELECT * FROM shell_review WHERE execution_id=?', input.executionId);
    const { context, digest, description } = scope(db, target, !prior);
    if (!prior) {
      if (input.result || input.lookupOnly) throw new AgentError('shell_review_unavailable');
      db.run(
        "INSERT INTO shell_review(execution_id,attempt,policy,binding,context_digest,state,started_at) VALUES(?,?,?,?,?,'pending',?)",
        input.executionId,
        input.attempt,
        input.revision,
        input.binding,
        digest,
        Date.now(),
      );
      return { state: 'reserved' as const, context, ...(description ? { description } : {}) };
    }
    if (
      prior.policy !== input.revision ||
      prior.binding !== input.binding ||
      Number(prior.attempt) !== input.attempt ||
      prior.context_digest !== digest
    )
      throw new AgentError('shell_review_target_changed');
    if (input.result) {
      if (prior.state !== 'pending') throw new AgentError('shell_review_already_settled');
      db.run(
        "UPDATE shell_review SET state=?,reason=?,usage_json=?,assessment_json=?,ended_at=? WHERE execution_id=? AND state='pending'",
        input.result.decision,
        input.result.reason.slice(0, 512),
        JSON.stringify(input.result.usage ?? null),
        input.result.assessment ? JSON.stringify(input.result.assessment) : null,
        Date.now(),
        input.executionId,
      );
      return {
        state: input.result.decision,
        reason: input.result.reason,
        recommendation: input.result.assessment?.recommendation,
      };
    }
    const recommendation = prior.assessment_json
      ? object(JSON.parse(String(prior.assessment_json)))?.recommendation
      : undefined;
    return {
      state: prior.state as ShellReviewRecord['state'],
      reason: String(prior.reason ?? ''),
      ...(typeof recommendation === 'string' ? { recommendation } : {}),
    };
  });
}

export function verifyShellReview(db: SqliteOperations, job: Row, input: DispatchInput) {
  const auth = input.authorization;
  if (job.kind !== 'job' || job.adapter_id !== 'shell.command') {
    if (auth.shellReviewBinding) throw new AgentError('shell_review_target_changed');
    return;
  }
  const record = db.row('SELECT * FROM shell_review WHERE execution_id=?', input.executionId);
  if (record) {
    if (
      auth.shellReviewBinding !== record.binding ||
      record.policy !== auth.revision ||
      record.context_digest !== scope(db, job).digest ||
      record.state !== 'approve_once' ||
      !record.assessment_json ||
      auth.interactionId
    )
      throw new AgentError('shell_review_target_changed');
  } else if (auth.shellReviewBinding) throw new AgentError('shell_review_unavailable');
  if (
    !record &&
    auth.snapshot &&
    [
      'builtin.permissions',
      'builtin.business.permissions',
      'agent.permission-intersection',
    ].includes(auth.snapshot.namespace)
  ) {
    for (const { data } of dispatchScopeLeaves(auth.snapshot, 'shell_review_target_changed')) {
      if (data.mode === 'auto' && object(data.capability)?.shellRiskFingerprint)
        throw new AgentError('shell_review_unavailable');
    }
  }
  return 'classified';
}
