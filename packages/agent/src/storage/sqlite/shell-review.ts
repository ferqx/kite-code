import { canonicalJson } from '../../json';
import { supportsAction } from '../../permissions/action-risk';
import { dispatchScopeLeaves } from '../../permissions/dispatch-scope';
import type { DispatchInput, ShellReviewInput, ShellReviewRecord } from '../port';
import { AgentError, type Json } from '../types';
import { actionReviewHistory } from './action-review-history';
import { currentTarget } from './authorization-policy-evidence';
import { verifyHostControlReads } from './host-control-dispatch';
import type { SqliteOperations } from './operations';
import { hash, type Row } from './operations/contracts';
import { shellAuthority } from './shell-authority';
import {
  appendInstruction,
  deliveredQuestion,
  earlierShellTurns,
  reviewAnswers,
  reviewText,
} from './shell-review-history';
import { precedingEffects, taskEffects } from './task-authorization';

const object = (v: Json | undefined) =>
  v && typeof v === 'object' && !Array.isArray(v) ? v : null;
function scope(
  db: SqliteOperations,
  job: Row,
  material = false,
  includeHistory = false,
  query = false,
  effect?: string,
  reuse = false,
  restore = false,
) {
  const authority = shellAuthority(db, job);
  const answers = reviewAnswers(authority.questionAnswers);
  const collect = (material || includeHistory) && !authority.pending;
  const parent = job.parent_execution_id
    ? db.row(
        `SELECT p.run_id,json_extract(p.intent_json,'$.description') AS description FROM execution p
     WHERE p.id=? AND p.origin_store_id=? AND p.session_id=? AND p.root_work_command_id=?
       AND p.kind='tool' AND p.adapter_id IN ('shell.execute','shell.launch') AND p.definition_version='1'
       AND json_extract(p.intent_json,'$.command')=json_extract(?,'$.command')`,
        job.parent_execution_id,
        job.origin_store_id!,
        job.session_id!,
        job.root_work_command_id!,
        job.intent_json!,
      )
    : undefined;
  const description =
    parent && typeof parent.description === 'string' ? parent.description : undefined;
  // An idle child can resume in the same session under a new assignment.
  // Select its actual run origin and delivered inputs, never a prior start.
  const runId = job.run_id ?? parent?.run_id ?? null;
  const earlier = earlierShellTurns(db, job, runId, collect, includeHistory);
  const rows = db.rows(
    `SELECT id,session_id,kind,request_digest,cancelled FROM command
     WHERE origin_store_id=? AND root_work_command_id=? AND (
       id=? OR id IN (SELECT value FROM json_each(?))
       OR (session_id=? AND kind='input.steer' AND status IN ('accepted','applied'))
       OR (session_id=? AND session_id<>? AND (
         (kind IN ('child.start','input.follow_up') AND status='applied'
           AND id=(SELECT origin_command_id FROM run WHERE id=? AND session_id=command.session_id))
         OR (input_target_run_id=? AND (
           (kind='agent.queued_input' AND status='applied')
           OR (kind='input.steer' AND status IN ('accepted','applied'))))
       ))
     ) ORDER BY CASE WHEN session_id=? THEN 0 ELSE 1 END,seq`,
    job.origin_store_id!,
    job.root_work_command_id!,
    job.root_work_command_id!,
    JSON.stringify([...answers.keys()]),
    job.root_session_id!,
    job.session_id!,
    job.root_session_id!,
    runId,
    runId,
    job.root_session_id!,
  );
  if (!rows.length) throw new AgentError('shell_review_context_unavailable');
  const effects = includeHistory && effect ? taskEffects(db, job, effect) : undefined;
  const previous =
    includeHistory && effect
      ? precedingEffects(db, job, effect, earlier.origins.at(-1)?.[0])
      : undefined;
  const deliveries: Json[] = [];
  for (const row of rows) {
    if (row.kind !== 'input.follow_up' && row.kind !== 'input.steer') continue;
    const delivery = deliveredQuestion(db, String(row.id));
    if (!delivery) continue;
    deliveries.push([delivery.id, String(row.id), delivery.answer]);
    answers.delete(delivery.id);
    answers.set(String(row.id), delivery.answer);
  }
  const digest = hash([
    rows.map((r) => [String(r.id), String(r.request_digest), Boolean(r.cancelled)]),
    authority.authorityDigest,
    ...deliveries,
    description ?? null,
    earlier.digest,
  ]);
  const context: Json[] = [];
  const origins: string[] = [];
  if (collect) {
    for (const row of rows) {
      const answer = answers.get(String(row.id));
      if (answer) {
        context.push(answer);
        if (includeHistory) origins.push(String(row.id));
        continue;
      }
      if (
        row.cancelled ||
        ![
          'run.start',
          'input.follow_up',
          'input.steer',
          'child.start',
          'agent.queued_input',
        ].includes(String(row.kind))
      )
        continue;
      const command = db.row('SELECT * FROM command WHERE id=?', row.id!);
      const request = command && object(db.command(command).request);
      const text = command && request && reviewText(command, request);
      const previous = context.length;
      if (typeof text === 'string')
        appendInstruction(context, {
          source:
            row.session_id === job.root_session_id && row.kind !== 'child.start'
              ? 'user'
              : 'delegated',
          text,
        });
      if (includeHistory && context.length > previous) origins.push(String(row.id));
    }
  }
  const evidence =
    includeHistory && collect
      ? actionReviewHistory(
          db,
          job,
          [...earlier.origins.flat(), ...origins],
          effect,
          reuse,
          restore,
        )
      : undefined;
  if (reuse && collect && !evidence?.decision)
    throw new AgentError('action_review_context_unverifiable');
  return {
    issuing: evidence?.decision,
    digest: includeHistory
      ? (query ? 'history:query:' : 'history:') +
        (reuse ? 'decision:' : '') +
        (restore ? 'proof:' : '') +
        hash([
          digest,
          evidence?.witness ?? null,
          effects?.witness ?? null,
          ...(previous ? [previous.witness] : []),
        ])
      : digest,
    context,
    description,
    earlierTurns: earlier.turns,
    history: evidence?.items,
    taskEffects: effects?.counts,
    precedingEffects: previous?.counts,
  };
}

export function shellReview(db: SqliteOperations, input: ShellReviewInput): ShellReviewRecord {
  return db.tx(() => {
    const target = currentTarget(
      db,
      { ...input, targetExecutionId: input.executionId },
      input.recovery ? 'shell_recovery' : 'planned',
    );
    if (
      (input.action
        ? !supportsAction(
            input.action.domain,
            String(target.kind),
            String(target.adapter_id),
            String(target.definition_version),
          ) ||
          (target.kind !== 'tool' &&
            !(
              target.kind === 'job' &&
              target.adapter_id === 'computer.action' &&
              input.action.domain === 'computer' &&
              target.definition_version === '1' &&
              db.row(
                `SELECT id FROM execution WHERE id=? AND id=json_extract(?,'$.parent') AND kind='tool'
          AND adapter_id='computer.execute' AND definition_version='1' AND session_id=? AND root_work_command_id=? AND dispatched=1`,
                target.parent_execution_id!,
                target.intent_json!,
                target.session_id!,
                target.root_work_command_id!,
              )
            )) ||
          input.recovery ||
          !/^[a-f0-9]{64}$/.test(input.action.fingerprint) ||
          !/^[a-f0-9]{64}$/.test(input.action.effect)
        : target.kind !== 'job' ||
          target.adapter_id !== 'shell.command' ||
          target.definition_version !== '1') ||
      Number(target.attempt) !== input.attempt ||
      hash(JSON.parse(String(target.intent_json))) !== input.inputDigest ||
      !/^[a-f0-9]{64}$/.test(input.binding)
    )
      throw new AgentError('shell_review_target_changed');
    verifyHostControlReads(db, target, input.expectedStoreId, input.controlReads);
    if (input.recovery) return recover(db, target, input, input.recovery);
    const prior = db.row('SELECT * FROM shell_review WHERE execution_id=?', input.executionId);
    const {
      context,
      digest,
      description,
      earlierTurns,
      history,
      issuing,
      taskEffects: counts,
      precedingEffects: previous,
    } = scope(
      db,
      target,
      !prior,
      !!input.action && !!input.actionHistory,
      input.action?.domain === 'mcp' && input.queryObservation === true,
      input.action?.effect,
      !!input.action && !!input.actionHistory && !!input.decisionContext,
      !!input.action && !!input.actionHistory && !!input.decisionContext && !!input.restoreEvidence,
    );
    if (!prior) {
      if (input.result || input.lookupOnly) throw new AgentError('shell_review_unavailable');
      if (input.action) {
        const { domain, effect, fingerprint } = input.action;
        // Delegating the same action cannot reset a denial. Only a change
        // in the root user's own instructions or accepted answers can.
        const evidence = hash(context.filter((c) => object(c)?.source === 'user'));
        db.run(
          "INSERT INTO shell_review(execution_id,attempt,policy,binding,context_digest,state,started_at,action_domain,action_fingerprint,action_effect,user_evidence) VALUES(?,?,?,?,?,'pending',?,?,?,?,?)",
          input.executionId,
          input.attempt,
          input.revision,
          input.binding,
          digest,
          Date.now(),
          domain,
          fingerprint,
          effect,
          evidence,
        );
        db.event(String(target.session_id), input.executionId, 'execution.review');
        const denied = db.row(
          `SELECT 1 FROM shell_review r JOIN execution e ON e.id=r.execution_id
          WHERE r.state='reject' AND r.action_domain IS NOT NULL AND r.action_effect=? AND r.user_evidence=?
          AND e.origin_store_id=? AND e.root_work_command_id=? AND e.root_session_id=? LIMIT 1`,
          effect,
          evidence,
          target.origin_store_id!,
          target.root_work_command_id!,
          target.root_session_id!,
        );
        if (denied) {
          db.run(
            "UPDATE shell_review SET state='reject',reason='action_review_repeated',ended_at=? WHERE execution_id=?",
            Date.now(),
            input.executionId,
          );
          return { state: 'reject' as const, reason: 'action_review_repeated' };
        }
      } else
        db.run(
          "INSERT INTO shell_review(execution_id,attempt,policy,binding,context_digest,state,started_at) VALUES(?,?,?,?,?,'pending',?)",
          input.executionId,
          input.attempt,
          input.revision,
          input.binding,
          digest,
          Date.now(),
        );
      return {
        state: 'reserved' as const,
        context,
        ...(history?.length ? { history } : {}),
        ...(issuing ? { issuing } : {}),
        ...(counts ? { taskEffects: counts } : {}),
        ...(previous ? { precedingEffects: previous } : {}),
        ...(earlierTurns.length ? { earlierTurns } : {}),
        ...(description ? { description } : {}),
      };
    }
    if (
      prior.action_domain !== (input.action?.domain ?? null) ||
      prior.action_fingerprint !== (input.action?.fingerprint ?? null) ||
      prior.action_effect !== (input.action?.effect ?? null) ||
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
      if (input.action) db.event(String(target.session_id), input.executionId, 'execution.review');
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
  if (job.kind === 'tool' || (job.kind === 'job' && job.adapter_id === 'computer.action')) {
    if (auth.shellReviewBinding) throw new AgentError('shell_review_target_changed');
    verifyActionReview(db, job, input);
    return;
  }
  if (auth.actionReviewBinding) throw new AgentError('action_review_target_changed');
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

export function verifyActionReview(db: SqliteOperations, target: Row, input: DispatchInput) {
  const auth = input.authorization;
  const record = auth.actionReviewBinding
    ? db.row('SELECT * FROM shell_review WHERE execution_id=?', input.executionId)
    : undefined;
  if (
    auth.actionReviewBinding &&
    (!record ||
      record.binding !== auth.actionReviewBinding ||
      record.policy !== auth.revision ||
      record.attempt !== target.attempt ||
      record.state !== 'approve_once' ||
      !record.action_domain ||
      !record.assessment_json ||
      auth.interactionId ||
      auth.grant ||
      record.context_digest !==
        scope(
          db,
          target,
          false,
          String(record.context_digest).startsWith('history:'),
          String(record.context_digest).startsWith('history:query:'),
          String(record.action_effect),
          /^history:(?:query:)?decision:/.test(String(record.context_digest)),
          /^history:(?:query:)?decision:proof:/.test(String(record.context_digest)),
        ).digest)
  )
    throw new AgentError('action_review_target_changed');
  let matched = false;
  if (
    auth.snapshot &&
    (record || JSON.stringify(auth.snapshot).includes('"actionRiskFingerprint"')) &&
    [
      'builtin.permissions',
      'builtin.business.permissions',
      'agent.permission-intersection',
    ].includes(auth.snapshot.namespace)
  ) {
    for (const leaf of dispatchScopeLeaves(auth.snapshot, 'action_review_unavailable')) {
      const capability = object(leaf.data.capability);
      if (!capability?.actionRiskFingerprint) continue;
      // An independent policy may have required the user's exact decision instead.
      if (auth.interactionId && !record) continue;
      if (
        !record ||
        leaf.data.mode !== 'auto' ||
        leaf.data.workspaceTrust !== true ||
        leaf.namespace !== 'builtin.permissions' ||
        capability.kind !== target.kind ||
        capability.definitionId !== target.adapter_id ||
        capability.definitionVersion !== target.definition_version ||
        capability.hardAllowed !== true ||
        capability.actionRiskFingerprint !== record.action_fingerprint ||
        capability.actionDomain !== record.action_domain
      )
        throw new AgentError('action_review_unavailable');
      matched = true;
    }
  }
  if (record && !matched) throw new AgentError('action_review_unavailable');
}

// Recording the first failure and authorizing a second process are distinct
// from the immutable original dispatch. A duplicate reservation is never a permit.
function recover(
  db: SqliteOperations,
  job: Row,
  input: ShellReviewInput,
  request: NonNullable<ShellReviewInput['recovery']>,
): ShellReviewRecord {
  const changed = () => new AgentError('shell_review_target_changed');
  const dispatch = JSON.parse(
    String(job.dispatch_authorization_json),
  ) as DispatchInput['authorization'];
  const ref = object(JSON.parse(String(job.reference_json)));
  const confinement = object(ref?.confinement);
  const result = object(request.original);
  const details = object(result?.details);
  const parent = db.row(
    "SELECT intent_json FROM execution WHERE id=? AND session_id=? AND kind='tool' AND adapter_id='shell.execute' AND root_work_command_id=? AND dispatched=1",
    job.parent_execution_id!,
    job.session_id!,
    job.root_work_command_id!,
  );
  const intent = parent && object(JSON.parse(String(parent.intent_json)));
  const raw = object(JSON.parse(String(job.intent_json)));
  if (
    !intent ||
    !raw ||
    intent.command !== raw.command ||
    intent.workdir !== raw.workdir ||
    intent.cancellation === 'detached' ||
    intent.execution_timeout_ms !== undefined ||
    intent.timeoutMs !== undefined ||
    ['access', 'network', 'permissions', 'filesystem', 'gui'].some(
      (k) => intent[k] !== undefined || raw[k] !== undefined,
    ) ||
    job.session_id !== job.root_session_id ||
    !job.cancel_with_parent ||
    dispatch.revision !== input.revision ||
    dispatch.inputDigest !== input.inputDigest ||
    !dispatch.snapshot ||
    dispatch.interactionId ||
    dispatch.grant ||
    ref?.executionId !== job.id ||
    result?.outcome !== 'failed' ||
    (request.proposal.exitCode === null
      ? ref?.preparation !== 'project_view_limit' ||
        ref.processStarted !== false ||
        !request.proposal.projectCopy ||
        request.proposal.grant.kind !== 'native' ||
        details?.processStarted !== false ||
        details.reason !== 'project_view_limit'
      : confinement?.backend !== 'macos-seatbelt' ||
        confinement.network !== 'none' ||
        confinement.filesystem !== 'workspace_write' ||
        confinement.subprocesses !== 'coalition_owned' ||
        details?.processTreeStopped !== true ||
        details.groupStopped !== true ||
        details.exitCode !== request.proposal.exitCode ||
        details.forced === true ||
        details.supervisorFailure ||
        !Number.isSafeInteger(request.proposal.exitCode) ||
        request.proposal.exitCode <= 0)
  )
    throw changed();
  const leaves = [...dispatchScopeLeaves(dispatch.snapshot, 'shell_review_target_changed')];
  if (
    !leaves.length ||
    leaves.some(
      ({ namespace, data }) =>
        namespace !== 'builtin.permissions' ||
        data.mode !== 'auto' ||
        data.workspaceTrust !== true ||
        object(data.capability)?.hardAllowed !== true,
    )
  )
    throw changed();
  verifyHostControlReads(db, job, input.expectedStoreId, dispatch.controlReads);
  const prior = db.row('SELECT * FROM shell_recovery WHERE execution_id=?', job.id!);
  const evidence = scope(db, job, !prior);
  const original = canonicalJson(request.original);
  const proposed = canonicalJson(request.proposal);
  if (!prior) {
    if (input.result || input.lookupOnly || request.startedReference) throw changed();
    db.run(
      "INSERT INTO shell_recovery(execution_id,binding,context_digest,request_json,original_result_json,output_seq,state,started_at) VALUES(?,?,?,?,?,?,'pending',?)",
      job.id!,
      input.binding,
      evidence.digest,
      proposed,
      original,
      job.output_seq!,
      Date.now(),
    );
    return {
      state: 'reserved',
      context: evidence.context,
      earlierTurns: evidence.earlierTurns,
      description: evidence.description,
    };
  }
  if (
    prior.context_digest !== evidence.digest ||
    prior.binding !== input.binding ||
    prior.request_json !== proposed ||
    prior.original_result_json !== original
  )
    throw changed();
  if (request.startedReference) {
    if (prior.state !== 'approve_once' || input.result || input.lookupOnly) throw changed();
    const next = object(request.startedReference);
    const nextScope = object(next?.confinement);
    if (
      !next ||
      !ref ||
      next.executionId !== job.id ||
      next.nonce === ref.nonce ||
      !nextScope?.recoveryGrant ||
      canonicalJson(nextScope.recoveryGrant) !== canonicalJson(request.proposal.grant)
    )
      throw changed();
    db.run(
      "UPDATE shell_recovery SET state='started', reference_json=? WHERE execution_id=?",
      canonicalJson(request.startedReference),
      job.id!,
    );
    return { state: 'approve_once' };
  }
  if (prior.state !== 'pending' || prior.output_seq !== job.output_seq) throw changed();
  if (input.lookupOnly) return { state: 'pending' };
  if (!input.result) throw changed();
  const review = input.result;
  if (
    review.decision === 'approve_once' &&
    (review.assessment?.recovery !== 'safe_to_repeat' ||
      review.assessment.prohibited ||
      review.assessment.scopeMatch === 'exceeded' ||
      !['medium', 'high'].includes(review.assessment.authorization))
  )
    throw changed();
  db.run(
    'UPDATE shell_recovery SET state=?,review_json=?,reviewed_at=? WHERE execution_id=?',
    review.decision,
    canonicalJson(review as unknown as Json),
    Date.now(),
    job.id!,
  );
  return {
    state: review.decision,
    reason: review.reason,
    recommendation: review.assessment?.recommendation,
  };
}
