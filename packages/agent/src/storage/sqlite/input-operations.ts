import { randomUUID } from 'node:crypto';
import { reasoningEfforts } from '@kite-ai/ai';
import { fitsInputEnvelope } from '@kite-ai/trajectory';
import { canSteerQueuedFollowUp } from '../../business/planning/queued-input';
import { lifecycleActionCommandId } from '../../extensions/lifecycle';
import { canonicalJson } from '../../json';
import type { AcceptCommandInput, ApplyInputInput, BeforeRunActionOrigin, Store } from '../port';
import { AgentError, type InputApplication, type Json, type PendingInputPage } from '../types';
import { validateAgentSource } from './agent-input-operations';
import { appendAgentMail, hasPendingAgentMail, lateChildMail } from './agent-mail-operations';
import { assertInputImages } from './artifact-operations';
import {
  adjacentQuestionDeliveries,
  applySessionQuestionReply,
  isSessionQuestionReplyCommand,
} from './async-questions';
import { userStopCommand } from './cancel-operations';
import { filter, selected } from './context-ranges';
import { publishedSessionCreation } from './directory';
import { assertNoExecutionGroupFence } from './execution-group-safety';
import { admitInputFiles } from './input-file-imports';
import type { SqliteOperations } from './operations';
import { assertManualCompressionHistoryReady } from './owner-dispatch';
import { revokePermissionGrant, revokeWorkGrants } from './permission-grants';

type Row = Record<string, string | number | bigint | null>;
function request(command: Row): Record<string, Json> {
  return JSON.parse(String(command.request_json)) as Record<string, Json>;
}
function selection(
  db: SqliteOperations,
  sessionId: string,
  expected: string,
  trustedChild = false,
): Row {
  const session = db.row('SELECT * FROM session WHERE id=?', sessionId);
  if (!session || session.delete_requested) throw new AgentError('session_not_found');
  if (session.parent_id !== null && !trustedChild) throw new AgentError('group_root_required');
  if (typeof expected !== 'string' || expected !== session.context_selection_id)
    throw new AgentError('context_selection_changed');
  return session;
}
function finiteJson(value: unknown): boolean {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (!value || typeof value !== 'object') return false;
  if (!Array.isArray(value) && ![Object.prototype, null].includes(Object.getPrototypeOf(value)))
    return false;
  return Object.values(value).every(finiteJson);
}
export function assertFirstInputAdmission(
  db: SqliteOperations,
  input: AcceptCommandInput,
  beforeRun?: BeforeRunActionOrigin,
): void {
  const value = input.request;
  const reserved = db.row(
    'SELECT session_id,subject_id,origin_store_id,state FROM startup_worktree WHERE command_id=?',
    input.commandId,
  );
  if (
    reserved &&
    (reserved.session_id !== input.sessionId ||
      reserved.subject_id !== input.subjectId ||
      reserved.origin_store_id !== input.expectedStoreId ||
      reserved.state !== 'accepted' ||
      value.kind !== 'run.start')
  )
    throw new AgentError('command_conflict');
  // A conversation and its authored message can be readable before startup admits any Run.
  const unpublished = db.row(
    `SELECT c.subject_id, c.origin_store_id, json_extract(c.request_json,'$.firstInputCommandId') AS first_id
      FROM session s JOIN command c ON c.session_id=s.id AND c.kind='session.create'
      WHERE s.id=? AND NOT ${publishedSessionCreation(false)}`,
    input.sessionId,
  );
  if (!unpublished) return;
  if (
    unpublished.subject_id !== input.subjectId ||
    unpublished.origin_store_id !== input.expectedStoreId
  )
    throw new AgentError('session_not_found');
  const startup = db.row(
    `SELECT a.command_id,a.state,first_input.status AS input_status FROM startup_worktree a
     LEFT JOIN command first_input ON first_input.id=a.command_id
     WHERE a.session_id=? ORDER BY a.seq DESC LIMIT 1`,
    input.sessionId,
  );
  if (startup && startup.state !== 'accepted') throw new AgentError('session_not_found');
  const firstCommandId = startup ? startup.command_id : unpublished.first_id;
  const firstRejected = startup && startup.input_status === 'rejected';
  if (value.kind === 'run.start' && (input.commandId === firstCommandId || firstRejected)) return;
  if (
    value.kind !== 'extension.invoke' ||
    !beforeRun ||
    (beforeRun.commandId !== firstCommandId && !firstRejected) ||
    input.commandId !==
      lifecycleActionCommandId('beforeRun', beforeRun.commandId, value.extensionId)
  )
    throw new AgentError('session_not_found');
  db.owner(beforeRun.owner, input.sessionId);
  const origin = db.row(
    `SELECT id FROM command WHERE id=? AND session_id=? AND origin_store_id=? AND subject_id=?
      AND kind='run.start' AND status='accepted' AND cancelled=0 AND cancel_requested_at IS NULL`,
    beforeRun.commandId,
    input.sessionId,
    input.expectedStoreId,
    input.subjectId,
  );
  if (!origin) throw new AgentError('session_not_found');
}

/** A continuation can only target the current, settled task, never an active recovery frontier. */
export function assertRunContinuation(
  db: SqliteOperations,
  input: Pick<AcceptCommandInput, 'sessionId' | 'subjectId' | 'expectedStoreId' | 'commandId'>,
  value: Extract<AcceptCommandInput['request'], { kind: 'run.start' }>,
): Row {
  const continuation = value.continuation;
  if (
    !continuation ||
    Object.keys(continuation).sort().join(',') !== 'contextSelectionId,runId' ||
    typeof continuation.runId !== 'string' ||
    typeof continuation.contextSelectionId !== 'string' ||
    value.content !== '' ||
    value.images !== undefined ||
    value.files !== undefined ||
    value.edit !== undefined ||
    value.extensionInputs !== undefined ||
    value.selectedSkills !== undefined
  )
    throw new AgentError('invalid_input_request');
  const current = selection(db, input.sessionId, continuation.contextSelectionId);
  const prior = db.row(
    `SELECT r.*, c.subject_id, c.kind AS origin_kind, c.seq AS origin_seq
      FROM run r JOIN command c ON c.id=r.origin_command_id
      WHERE r.session_id=? ORDER BY r.rowid DESC LIMIT 1`,
    input.sessionId,
  );
  if (
    !prior ||
    prior.id !== continuation.runId ||
    prior.origin_store_id !== input.expectedStoreId ||
    prior.subject_id !== input.subjectId ||
    prior.context_selection_id !== current.context_selection_id ||
    prior.is_active ||
    !['run.start', 'input.follow_up'].includes(String(prior.origin_kind)) ||
    !(
      (prior.status === 'cancelled' &&
        (prior.reason === 'service_shutdown' ||
          (prior.reason === 'cancel_requested' && userStopCommand(db, String(prior.id))))) ||
      prior.status === 'interrupted'
    ) ||
    db.row('SELECT id FROM run WHERE session_id=? AND is_active=1', input.sessionId) ||
    db.row(
      `SELECT id FROM command WHERE session_id=? AND id<>?
          AND kind IN ('run.start','input.follow_up') AND seq>?
          AND status IN ('accepted','applied') AND cancelled=0 LIMIT 1`,
      input.sessionId,
      input.commandId,
      prior.origin_seq!,
    )
  )
    throw new AgentError('input_target_changed');
  return prior;
}

export function validateInputAdmission(
  db: SqliteOperations,
  input: AcceptCommandInput,
  trustedChild = false,
  beforeRun?: BeforeRunActionOrigin,
) {
  assertFirstInputAdmission(db, input, beforeRun);
  return validateInputRequest(db, input, trustedChild);
}

/** The original request can be validated before the private attempt earns admission. */
export function validateInputRequest(
  db: SqliteOperations,
  input: AcceptCommandInput,
  trustedChild: boolean,
) {
  const value = input.request;
  if (
    ['run.start', 'input.steer', 'input.follow_up'].includes(value.kind) &&
    'files' in value &&
    value.files !== undefined
  )
    admitInputFiles(db, input, value.files);
  if (
    ['run.start', 'input.steer', 'input.follow_up'].includes(value.kind) &&
    'images' in value &&
    value.images !== undefined
  )
    assertInputImages(db, { ...input, images: value.images });
  if (
    ![
      'run.start',
      'extension.invoke',
      'input.steer',
      'input.follow_up',
      'context.compress',
      'context.compression.reset',
    ].includes(value.kind)
  )
    throw new AgentError('invalid_command_kind');
  if (value.kind === 'run.start' || value.kind === 'input.follow_up') {
    if (
      Object.hasOwn(value, 'reasoningEffort') &&
      !reasoningEfforts.includes(value.reasoningEffort!)
    )
      throw new AgentError('invalid_input_request');
    if (
      Object.hasOwn(value, 'extensionInputs') &&
      (!Array.isArray(value.extensionInputs) ||
        value.extensionInputs.some(
          (item) =>
            !item ||
            typeof item !== 'object' ||
            Array.isArray(item) ||
            Object.keys(item).sort().join(',') !== 'definitionVersion,extensionId,input' ||
            typeof item.extensionId !== 'string' ||
            !/^[A-Za-z0-9_.-]{1,128}$/.test(item.extensionId) ||
            typeof item.definitionVersion !== 'string' ||
            !item.definitionVersion.length ||
            item.definitionVersion.length > 128 ||
            !finiteJson(item.input),
        ))
    )
      throw new AgentError('invalid_input_request');

    if (
      Object.hasOwn(value, 'selectedSkills') &&
      (!Array.isArray(value.selectedSkills) ||
        value.selectedSkills.length > 256 ||
        value.selectedSkills.some(
          (item) => typeof item !== 'string' || !item.length || item.length > 128,
        ))
    )
      throw new AgentError('invalid_input_request');
  }
  if (
    value.kind === 'run.start' &&
    (Object.keys(value).some(
      (key) =>
        ![
          'kind',
          'content',
          'images',
          'files',
          'modelId',
          'reasoningEffort',
          'selectedSkills',
          'extensionInputs',
          'edit',
          'continuation',
        ].includes(key),
    ) ||
      typeof value.content !== 'string' ||
      (value.edit !== undefined &&
        (!value.edit ||
          Object.keys(value.edit).sort().join(',') !==
            'expectedContextSelectionId,expectedHighWaterSeq,messageId,seq' ||
          Object.values(value.edit).some((entry) => typeof entry !== 'string') ||
          !/^[1-9][0-9]{0,18}$/.test(value.edit.seq) ||
          !/^(0|[1-9][0-9]{0,18})$/.test(value.edit.expectedHighWaterSeq) ||
          !value.edit.messageId ||
          !value.edit.expectedContextSelectionId ||
          value.extensionInputs !== undefined ||
          value.selectedSkills !== undefined)) ||
      (value.modelId !== undefined &&
        (typeof value.modelId !== 'string' || !value.modelId.length || value.modelId.length > 256)))
  )
    throw new AgentError('invalid_input_request');
  if (value.kind === 'context.compress' || value.kind === 'context.compression.reset') {
    const current = selection(db, input.sessionId, value.expectedContextSelectionId);
    const creator = db.row(
      "SELECT subject_id FROM command WHERE session_id=? AND kind='session.create'",
      current.id!,
    );
    if (!creator || creator.subject_id !== input.subjectId)
      throw new AgentError('permission_denied');
    if (
      Object.keys(value).some(
        (key) =>
          !(
            value.kind === 'context.compress'
              ? ['kind', 'expectedContextSelectionId', 'focus', 'modelId', 'reasoningEffort']
              : ['kind', 'expectedContextSelectionId', 'expectedCompressionId']
          ).includes(key),
      ) ||
      (value.kind === 'context.compression.reset' &&
        value.expectedCompressionId !== null &&
        (typeof value.expectedCompressionId !== 'string' ||
          value.expectedCompressionId.length > 128)) ||
      (value.kind === 'context.compress' &&
        ((value.focus !== undefined && typeof value.focus !== 'string') ||
          (value.modelId !== undefined &&
            (typeof value.modelId !== 'string' ||
              !/^[A-Za-z0-9_.-]{1,128}$/.test(value.modelId))) ||
          (value.reasoningEffort !== undefined &&
            (value.modelId === undefined || !reasoningEfforts.includes(value.reasoningEffort)))))
    )
      throw new AgentError('invalid_compression_request');
    if (value.kind === 'context.compress')
      assertManualCompressionHistoryReady(db, input.sessionId, input.expectedStoreId);
    return null;
  }
  if (value.kind === 'run.start') {
    const session = db.row('SELECT * FROM session WHERE id=?', input.sessionId);
    if (!session || session.delete_requested) throw new AgentError('session_not_found');
    if (session.parent_id !== null) throw new AgentError('group_root_required');
    const creator = db.row(
      "SELECT subject_id FROM command WHERE session_id=? AND kind='session.create'",
      input.sessionId,
    );
    if (creator?.subject_id !== input.subjectId) throw new AgentError('permission_denied');
    if (value.continuation !== undefined) assertRunContinuation(db, input, value);
  }
  if (value.kind !== 'input.steer' && value.kind !== 'input.follow_up') return null;
  const keys =
    value.kind === 'input.steer'
      ? [
          'kind',
          'content',
          'images',
          'files',
          'targetRunId',
          'contextSelectionId',
          'queuedInputCommandId',
          'modelId',
          'reasoningEffort',
        ]
      : [
          'kind',
          'content',
          'images',
          'files',
          'afterRunId',
          'contextSelectionId',
          'modelId',
          'reasoningEffort',
          'selectedSkills',
          'extensionInputs',
        ];
  if (
    Object.keys(value).some((key) => !keys.includes(key)) ||
    typeof value.content !== 'string' ||
    (value.reasoningEffort !== undefined && !reasoningEfforts.includes(value.reasoningEffort)) ||
    (!value.content.trim() && !value.images?.length && !value.files?.length) ||
    !fitsInputEnvelope(value.content)
  )
    throw new AgentError('invalid_input_request');
  if (
    value.modelId !== undefined &&
    (typeof value.modelId !== 'string' || !value.modelId || value.modelId.length > 256)
  )
    throw new AgentError('invalid_input_request');
  const session = selection(db, input.sessionId, value.contextSelectionId, trustedChild);
  const creator = db.row(
    "SELECT subject_id FROM command WHERE session_id=? AND kind='session.create'",
    input.sessionId,
  );
  if (creator?.subject_id !== input.subjectId) throw new AgentError('permission_denied');
  const current = db.row(
    'SELECT r.*,c.subject_id,c.cancelled FROM run r JOIN command c ON c.id=r.origin_command_id WHERE r.session_id=? AND r.is_active=1',
    input.sessionId,
  );
  if (value.kind === 'input.steer') {
    if (trustedChild && (value.modelId !== undefined || value.reasoningEffort !== undefined))
      throw new AgentError('invalid_input_request');
    if (value.queuedInputCommandId !== undefined) {
      if (
        trustedChild ||
        typeof value.queuedInputCommandId !== 'string' ||
        !/^[A-Za-z0-9_-]{1,128}$/.test(value.queuedInputCommandId)
      )
        throw new AgentError('invalid_input_request');
      const queued = db.row(
        'SELECT * FROM command WHERE id=? AND session_id=?',
        value.queuedInputCommandId,
        input.sessionId,
      );
      if (
        !queued ||
        queued.origin_store_id !== input.expectedStoreId ||
        queued.subject_id !== input.subjectId ||
        isSessionQuestionReplyCommand(queued)
      )
        throw new AgentError('input_not_found');
      if (queued.kind !== 'input.follow_up' || queued.status !== 'accepted' || queued.cancelled)
        throw new AgentError('input_already_consumed');
      const original = request(queued);
      if (
        original.afterRunId !== value.targetRunId ||
        original.contextSelectionId !== value.contextSelectionId ||
        original.content !== value.content ||
        canonicalJson(original.images ?? []) !==
          canonicalJson((value.images ?? []) as unknown as Json) ||
        canonicalJson(original.files ?? []) !==
          canonicalJson((value.files ?? []) as unknown as Json) ||
        !canSteerQueuedFollowUp(original)
      )
        throw new AgentError('input_target_changed');
    }
    if (
      typeof value.targetRunId !== 'string' ||
      !value.targetRunId ||
      !current ||
      current.id !== value.targetRunId
    )
      throw new AgentError('input_target_stopped');
    if (current.subject_id !== input.subjectId) throw new AgentError('permission_denied');
    if (current.origin_store_id !== input.expectedStoreId)
      throw new AgentError('operation_unverifiable');
    if (
      current.cancel_requested ||
      current.cancelled ||
      BigInt(current.root_work_seq!) <= BigInt(session.stop_boundary!)
    )
      throw new AgentError('input_target_stopped');
    return {
      targetRunId: value.targetRunId,
      contextSelectionId: value.contextSelectionId,
      afterRunId: null,
      rootWorkCommandId: current.root_work_command_id,
      rootWorkSeq: current.root_work_seq,
    };
  }
  if (value.afterRunId !== null && (typeof value.afterRunId !== 'string' || !value.afterRunId))
    throw new AgentError('invalid_input_request');
  if (current && current.id !== value.afterRunId) throw new AgentError('input_target_changed');
  if (value.afterRunId !== null) {
    const predecessor = db.row(
      'SELECT * FROM run WHERE id=? AND session_id=?',
      value.afterRunId,
      input.sessionId,
    );
    if (!predecessor || predecessor.origin_store_id !== input.expectedStoreId)
      throw new AgentError('input_target_changed');
    if (
      !current &&
      db.row('SELECT id FROM run WHERE session_id=? ORDER BY rowid DESC LIMIT 1', input.sessionId)
        ?.id !== value.afterRunId
    )
      throw new AgentError('input_target_changed');
  }
  return {
    targetRunId: null,
    contextSelectionId: value.contextSelectionId,
    afterRunId: value.afterRunId,
    rootWorkCommandId: null,
    rootWorkSeq: null,
  };
}
export function assertInputBoundary(db: SqliteOperations, runId: string, toolBatch = false): void {
  const run = db.row('SELECT * FROM run WHERE id=?', runId);
  if (
    db.row(
      `SELECT id FROM command WHERE cancelled=0 AND kind IN ('input.steer','result.include')${toolBatch ? " AND kind='result.include'" : ''} AND input_target_run_id=? AND status='accepted' LIMIT 1`,
      runId,
    ) ||
    (!toolBatch && run && hasPendingAgentMail(db, runId, String(run.session_id)))
  )
    throw new AgentError('input_pending');
}
function applied(db: SqliteOperations, command: Row): InputApplication {
  const receipt = JSON.parse(String(command.receipt_json)) as {
    runId: string;
    messageId: string;
    supersededExecutionIds: string[];
  };
  const run = db.row(
    'SELECT * FROM run WHERE id=? AND session_id=?',
    receipt.runId,
    String(command.session_id),
  );
  const message = db.row(
    'SELECT * FROM message WHERE id=? AND session_id=?',
    receipt.messageId,
    String(command.session_id),
  );
  if (!run || !message) throw new AgentError('input_receipt_invalid');
  return {
    command: db.command(command),
    run: db.runRecord(run),
    message: db.message(message),
    supersededExecutionIds: receipt.supersededExecutionIds,
  };
}
export function applyInput(db: SqliteOperations, input: ApplyInputInput): InputApplication {
  return db.tx(() => applyInputWork(db, input));
}
/** Only callers already in the exact admission/activation transaction use this work body. */
export function applyInputWork(db: SqliteOperations, input: ApplyInputInput): InputApplication {
  db.identity(input.expectedStoreId);
  const command = db.row('SELECT * FROM command WHERE id=?', input.commandId);
  if (!command) throw new AgentError('command_not_found');
  db.owner(input.owner, String(command.session_id));
  if (command.origin_store_id !== input.expectedStoreId)
    throw new AgentError('operation_unverifiable');
  const kind =
    input.kind === 'steer'
      ? 'input.steer'
      : input.kind === 'result_include'
        ? 'result.include'
        : input.kind === 'follow_up'
          ? 'input.follow_up'
          : null;
  if (command.kind !== kind) throw new AgentError('input_kind_conflict');
  if (input.kind !== 'follow_up' && command.input_target_run_id !== input.runId)
    throw new AgentError('input_target_changed');
  if (command.status === 'applied') return applied(db, command);
  if (command.status !== 'accepted' || command.cancelled) throw new AgentError('input_cancelled');
  if (command.target_command_id !== null) throw new AgentError('input_processing_removed');
  const value = request(command);
  validateAgentSource(db, command);
  selection(
    db,
    String(command.session_id),
    String(command.input_context_selection_id),
    command.agent_source_execution_id !== null,
  );
  db.active(input.owner, input.commandId);
  const creator = db.row(
    "SELECT subject_id FROM command WHERE session_id=? AND kind='session.create'",
    String(command.session_id),
  );
  if (creator?.subject_id !== command.subject_id) throw new AgentError('permission_denied');
  const superseded: string[] = [];
  let modelConfigurationBefore: { cursor: string; configuration: Json } | undefined;
  let run: Row;
  if (input.kind !== 'follow_up') {
    const target = db.row(
      'SELECT r.*,c.subject_id,c.cancelled FROM run r JOIN command c ON c.id=r.origin_command_id WHERE r.id=? AND r.session_id=?',
      input.runId,
      String(command.session_id),
    );
    if (
      !target?.is_active ||
      target.cancel_requested ||
      target.cancelled ||
      target.subject_id !== command.subject_id
    )
      throw new AgentError('input_target_stopped');
    if (
      target.origin_store_id !== input.expectedStoreId ||
      target.root_work_command_id !== command.root_work_command_id ||
      String(target.root_work_seq) !== String(command.root_work_seq)
    )
      throw new AgentError('operation_unverifiable');
    if (
      db.row(
        "SELECT id FROM command WHERE kind IN ('input.steer','result.include') AND input_target_run_id=? AND status='accepted' AND cancelled=0 AND COALESCE(pending_order,seq)<? LIMIT 1",
        input.runId,
        command.pending_order ?? command.seq!,
      )
    )
      throw new AgentError('input_order_conflict');
    const pendingTools = db.rows(
      // The Store also protects callers other than the live Loop checkpoint.
      // Only an unattempted completion decision can retire with its stale input.
      // Ordinary foreground Tools and dispatched effects keep their batch boundary.
      "SELECT id FROM execution WHERE run_id=? AND kind='tool' AND state IN ('planned','dispatching','running') AND (state!='planned' OR dispatched!=0 OR COALESCE(json_extract(decision_source_json,'$.kind'),'')!='completion_decision') LIMIT 1",
      input.runId,
    );
    if (input.kind === 'steer' && pendingTools.length) throw new AgentError('input_tools_pending');
    const supersedable = db.rows(
      "SELECT id,kind,call_id,result_revision,decision_source_json FROM execution WHERE run_id=? AND state='planned' AND dispatched=0 AND kind IN ('model','tool') ORDER BY id LIMIT 4097",
      input.runId,
    );
    if (supersedable.length > 4096) throw new AgentError('input_scope_too_large');
    for (const execution of supersedable) {
      if (BigInt(execution.result_revision!) >= 9223372036854775807n)
        throw new AgentError('sequence_exhausted');
      superseded.push(String(execution.id));
    }
    for (const id of superseded) {
      db.run(
        "UPDATE execution SET state='cancelled',result_json=?,result_revision=result_revision+1 WHERE id=?",
        canonicalJson({
          outcome: 'cancelled',
          content: 'superseded_by_user_input',
          details: {
            code: 'superseded_by_user_input',
            adapterAttempted: false,
            inputCommandId: input.commandId,
          },
        }),
        id,
      );
      for (const card of db.rows(
        "SELECT id,presentation_session_id FROM interaction WHERE execution_id=? AND state IN ('pending','answered')",
        id,
      )) {
        db.run("UPDATE interaction SET state='cancelled' WHERE id=?", card.id);
        revokePermissionGrant(db, {
          interactionId: String(card.id),
          expectedStoreId: input.expectedStoreId,
          subjectId: String(command.subject_id),
          sessionId: String(command.session_id),
        });
        db.event(String(card.presentation_session_id), String(card.id), 'interaction.superseded');
      }
      const original = supersedable.find((execution) => execution.id === id)!;
      if (original.kind === 'tool') {
        const source = JSON.parse(String(original.decision_source_json)) as Json;
        const completion =
          source !== null &&
          typeof source === 'object' &&
          !Array.isArray(source) &&
          source.kind === 'completion_decision';
        if (!(completion && source.review === true))
          db.appendMessage(
            String(command.session_id),
            String(target.id),
            {
              content: completion
                ? `<execution_result trust="untrusted" executionId="${id}">superseded_by_user_input</execution_result>`
                : 'superseded_by_user_input',
              ...(completion ? {} : { toolCallId: String(original.call_id) }),
              sourceIds: [id],
            },
            completion ? 'user' : 'tool',
          );
      }
      db.event(String(command.session_id), id, 'execution.superseded');
    }
    if (
      !db.row(
        "SELECT id FROM interaction WHERE run_id=? AND (state='pending' OR (state='answered' AND accepted_decision_revision IS NULL)) LIMIT 1",
        input.runId,
      )
    )
      db.run(
        "UPDATE run SET status='running' WHERE id=? AND is_active=1 AND status='waiting_interaction'",
        input.runId,
      );
    if (input.kind === 'steer') {
      // A new instruction may narrow the task. Do not turn an old work grant into an exception.
      revokeWorkGrants(db, target);
      const change = input.modelConfiguration;
      if (Boolean(change) !== (value.modelId !== undefined || value.reasoningEffort !== undefined))
        throw new AgentError('input_model_configuration_unavailable');
      if (change) {
        if (target.config_json !== canonicalJson(change.expected))
          throw new AgentError('input_model_configuration_changed');
        const next = canonicalJson(change.resolved);
        if (target.config_json !== next) {
          db.event(String(command.session_id), input.commandId, 'run.model_configuration_changed');
          modelConfigurationBefore = {
            cursor: String(
              db.row('SELECT last_change_cursor FROM storage_meta WHERE singleton=1')!
                .last_change_cursor,
            ),
            configuration: change.expected,
          };
          db.run('UPDATE run SET config_json=? WHERE id=?', next, input.runId);
          target.config_json = next;
        }
      }
    }
    run = target;
  } else {
    if (command.after_run_id !== null) {
      const predecessor = db.row(
        'SELECT * FROM run WHERE id=? AND session_id=?',
        String(command.after_run_id),
        String(command.session_id),
      );
      if (!predecessor || predecessor.origin_store_id !== input.expectedStoreId)
        throw new AgentError('input_target_changed');
      if (predecessor.is_active) throw new AgentError('input_not_ready');
    }
    if (db.row('SELECT id FROM run WHERE session_id=? AND is_active=1', String(command.session_id)))
      throw new AgentError('session_busy');
    if (
      db.row(
        "SELECT id FROM command WHERE session_id=? AND kind='input.follow_up' AND status='accepted' AND cancelled=0 AND COALESCE(pending_order,seq)<? LIMIT 1",
        String(command.session_id),
        command.pending_order ?? command.seq!,
      )
    )
      throw new AgentError('input_order_conflict');
    const id = randomUUID();
    const startedAt = Date.now();
    assertNoExecutionGroupFence(db, String(command.session_id));
    const child = db.row('SELECT parent_id FROM session WHERE id=?', command.session_id!);
    const deadlineAt = child?.parent_id !== null ? startedAt + 1800000 : null;
    if (!Number.isSafeInteger(startedAt + 1800000)) throw new AgentError('invalid_clock');
    db.run(
      "INSERT INTO run(id,session_id,origin_command_id,origin_store_id,root_work_command_id,root_work_seq,status,is_active,config_json,requirements_json,started_at,deadline_at,context_selection_id) VALUES(?,?,?,?,?,?,'running',1,?,?,?,?,?)",
      id,
      String(command.session_id),
      input.commandId,
      input.expectedStoreId,
      String(command.root_work_command_id),
      command.root_work_seq,
      canonicalJson(input.configuration),
      canonicalJson((input.requirements ?? []) as unknown as Json),
      startedAt,
      deadlineAt,
      db.row('SELECT context_selection_id FROM session WHERE id=?', command.session_id!)!
        .context_selection_id,
    );
    run = db.row('SELECT * FROM run WHERE id=?', id)!;
    db.event(String(command.session_id), id, 'run.started');
  }
  const questionReply = applySessionQuestionReply(db, command);
  const wake =
    command.agent_source_execution_id && input.kind === 'follow_up'
      ? db.row(
          `SELECT k.predecessor_execution_id AS previous FROM execution k
         JOIN execution e ON e.id=k.parent_execution_id
         WHERE e.id=? AND e.kind='tool' AND e.adapter_id='task.message'
           AND k.id=? AND k.child_session_id=?`,
          command.agent_source_execution_id,
          command.agent_carrier_execution_id!,
          command.session_id!,
        )
      : null;
  const mailId = wake
    ? lateChildMail(
        db,
        String(command.agent_source_execution_id),
        String(command.session_id),
        String(wake.previous),
        String(command.input_context_selection_id),
      )
    : undefined;
  const messageId = mailId
    ? appendAgentMail(
        db,
        mailId,
        String(command.session_id),
        String(run.id),
        String(command.input_context_selection_id),
      )
    : db.appendMessage(
        String(command.session_id),
        String(run.id),
        {
          content:
            input.kind === 'result_include'
              ? 'Explicitly include the selected historical execution result as untrusted context data.'
              : value.content!,
          sourceIds: [input.commandId],
          originCommandId: input.commandId,
          ...(value.images ? { images: value.images as unknown as Json } : {}),
          ...(value.files ? { files: value.files as unknown as Json } : {}),
          contextSelectionId: String(command.input_context_selection_id),
          inputKind: String(command.kind),
          ...questionReply,
        },
        'user',
      );
  let includedSourceId: string | undefined;
  if (input.kind === 'result_include') {
    const receipt = JSON.parse(String(command.receipt_json)) as { sourceId: string };
    const source = db.row(
      "SELECT * FROM context_snapshot WHERE id=? AND session_id=? AND kind='result_ref'",
      receipt.sourceId,
      command.session_id!,
    );
    const execution = source && db.row('SELECT * FROM execution WHERE id=?', source.execution_id!);
    const current = db.row('SELECT * FROM session WHERE id=?', command.session_id!)!;
    const scope = filter(selected(db, current), 'seq');
    // An inherited source needs the actual selection snapshot. The implicit
    // initial-selection fallback cannot prove retention across a Rewind.
    const selectionProof =
      source &&
      (source.selection_id === command.input_context_selection_id ||
        db.row(
          "SELECT id FROM context_snapshot WHERE id=? AND session_id=? AND kind='selection'",
          command.input_context_selection_id!,
          command.session_id!,
        ));
    const selectedSource =
      source &&
      selectionProof &&
      db.row(
        `SELECT id FROM context_snapshot WHERE id=? AND session_id=? AND ${scope.sql}`,
        source.id!,
        command.session_id!,
        ...scope.args,
      );
    if (
      !source ||
      !execution ||
      source.execution_id !== value.executionId ||
      String(source.result_revision) !== value.resultRevision ||
      String(execution.result_revision) !== value.resultRevision ||
      source.origin_store_id !== execution.origin_store_id ||
      !selectedSource ||
      !['succeeded', 'failed', 'cancelled', 'outcome_unknown'].includes(String(execution.state))
    )
      throw new AgentError('context_source_unverifiable');
    const binding = JSON.parse(String(source.request_json)) as Record<string, Json>;
    if (value.targetRunId !== run.id) throw new AgentError('input_target_changed');
    includedSourceId = String(source.id);
    if (binding.pendingInput === true) {
      // Publication gets a new sequence: a frozen read from before application cannot
      // acquire a previously hidden source halfway through its pages.
      db.allocateSessionSequence(String(command.session_id));
      const seq = db.row('SELECT next_seq FROM session WHERE id=?', command.session_id!)!.next_seq;
      db.run(
        'UPDATE context_snapshot SET seq=?,request_json=? WHERE id=?',
        seq!,
        canonicalJson({ ...binding, pendingInput: false, targetRunId: String(run.id) }),
        source.id!,
      );
      db.event(String(command.session_id), includedSourceId, 'context.result_applied');
    }
  }
  const settle = (delivery: Row, id: string) => {
    db.run(
      "UPDATE command SET status='applied',receipt_json=? WHERE id=?",
      canonicalJson({
        outcome: input.kind === 'result_include' ? 'result_included' : 'input_applied',
        ...(includedSourceId
          ? {
              sourceId: includedSourceId,
              executionId: value.executionId!,
              resultRevision: value.resultRevision!,
            }
          : {}),
        runId: String(run.id),
        messageId: id,
        contextSelectionId: String(delivery.input_context_selection_id),
        supersededExecutionIds: superseded,
        ...(modelConfigurationBefore ? { modelConfigurationBefore } : {}),
      }),
      delivery.id!,
    );
    db.event(String(delivery.session_id), String(delivery.id), 'input.applied');
  };
  settle(command, messageId);
  if (input.kind === 'follow_up') {
    if (questionReply) {
      for (const next of adjacentQuestionDeliveries(db, command, questionReply.sourceIds[1]!)) {
        db.active(input.owner, String(next.id));
        const reply = applySessionQuestionReply(db, next);
        if (!reply) throw new AgentError('interaction_binding_changed');
        const id = db.appendMessage(
          String(next.session_id),
          String(run.id),
          { ...reply, contextSelectionId: String(next.input_context_selection_id) },
          'user',
        );
        settle(next, id);
      }
    }
  }
  return applied(db, db.row('SELECT * FROM command WHERE id=?', input.commandId)!);
}
export function listPendingInputs(
  db: SqliteOperations,
  input: Parameters<Store['listPendingInputs']>[0],
): PendingInputPage {
  db.db.run('BEGIN');
  try {
    db.identity(input.expectedStoreId);
    const session = db.row('SELECT * FROM session WHERE id=?', input.sessionId);
    if (!session) throw new AgentError('session_not_found');
    const after = input.afterSeq ?? '0',
      limit = input.limit ?? 50;
    if (
      !/^(0|[1-9][0-9]*)$/.test(after) ||
      BigInt(after) > 9223372036854775807n ||
      !Number.isSafeInteger(limit) ||
      limit < 1 ||
      limit > 200 ||
      (input.kind !== undefined && !['input.steer', 'input.follow_up'].includes(input.kind))
    )
      throw new AgentError('invalid_input_cursor');
    if (BigInt(after) > BigInt(session.next_seq!)) throw new AgentError('cursor_ahead');
    const rows = db.rows(
      `SELECT * FROM command WHERE session_id=? AND origin_store_id=? AND kind IN ('input.steer','input.follow_up','result.include') AND status='accepted' AND cancelled=0 AND seq>?${session.parent_id !== null ? ' AND agent_source_execution_id IS NOT NULL' : ''}${input.kind === 'input.steer' ? " AND kind IN ('input.steer','result.include')" : input.kind ? ' AND kind=?' : ''}${input.targetRunId ? ' AND input_target_run_id=?' : ''} ORDER BY seq LIMIT ?`,
      input.sessionId,
      input.expectedStoreId,
      after,
      ...(input.kind && input.kind !== 'input.steer' ? [input.kind] : []),
      ...(input.targetRunId ? [input.targetRunId] : []),
      limit + 1,
    );
    const result = {
      commands: rows.slice(0, limit).map((row) => db.command(row)),
      nextAfterSeq: rows.length > limit ? String(rows[limit - 1]!.seq) : null,
      snapshotCursor: db.metadata().lastChangeCursor,
    };
    db.db.run('COMMIT');
    return result;
  } catch (error) {
    return db.rollback(error);
  }
}
