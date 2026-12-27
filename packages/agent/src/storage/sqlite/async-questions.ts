import { createHash } from 'node:crypto';
import { canonicalJson } from '../../json';
import type { Store } from '../port';
import { AgentError, type Json } from '../types';
import type { SqliteOperations } from './operations';
import type { Row } from './operations/contracts';

export const asyncQuestionPolicyRevision = 'information-async-question-1';
export const sessionQuestionPolicyRevision = 'information-async-question-2';
export const isAsyncQuestionPolicy = (revision: unknown) =>
  revision === asyncQuestionPolicyRevision || revision === sessionQuestionPolicyRevision;

const object = (value: Json | undefined): Record<string, Json> | undefined =>
  value && typeof value === 'object' && !Array.isArray(value) ? value : undefined;
const decode = (value: Row[string] | undefined): Json => JSON.parse(String(value)) as Json;
const outstanding =
  "state IN ('pending','answered') AND (state='pending' OR accepted_decision_revision IS NULL)";

export function assertAsyncQuestionOrigin(
  db: SqliteOperations,
  execution: Row,
  input: Parameters<Store['requestInteraction']>[0],
  ancestry: string[],
): void {
  const source = object(input.source);
  const model =
    typeof source?.modelExecutionId === 'string'
      ? db.row('SELECT * FROM execution WHERE id=?', source.modelExecutionId)
      : null;
  const bindings = model && object(decode(model.decision_source_json))?.toolBindings;
  const stated = Array.isArray(bindings)
    ? bindings.map(object).filter((item) => item?.id === 'ask_user' && item.version === '1')
    : [];
  if (
    input.kind !== 'question' ||
    !input.informationPermission ||
    !object(input.request)?.schema ||
    input.definitionId !== 'ask_user' ||
    input.definitionVersion !== '1' ||
    execution.kind !== 'tool' ||
    execution.run_id === null ||
    !execution.call_id ||
    ancestry.length !== 1 ||
    execution.session_id !== input.owner.sessionId ||
    source?.kind !== 'model_decision' ||
    model?.kind !== 'model' ||
    model.state !== 'succeeded' ||
    ![
      'run_id',
      'origin_store_id',
      'session_id',
      'root_session_id',
      'root_work_command_id',
      'root_work_seq',
      'step_id',
    ].every((field) => model[field] === execution[field]) ||
    stated.length !== 1 ||
    stated[0]?.extensionId !== 'builtin.ask-user'
  )
    throw new AgentError('interaction_binding_changed');
}

/** Explicit adoption never replays a question: it can retain only a proven original card. */
export function isSettledAsyncQuestion(
  db: SqliteOperations,
  interaction: Row,
  execution: Row | null,
): boolean {
  if (
    !isAsyncQuestionPolicy(interaction.policy_revision) ||
    interaction.kind !== 'question' ||
    !interaction.information_permission_json ||
    interaction.definition_id !== 'ask_user' ||
    interaction.definition_version !== '1' ||
    interaction.session_id !== interaction.presentation_session_id ||
    execution?.state !== 'succeeded' ||
    Number(execution.dispatched) !== 1 ||
    execution.kind !== 'tool' ||
    execution.id !== interaction.execution_id ||
    execution.adapter_id !== 'ask_user' ||
    execution.definition_version !== '1' ||
    execution.origin_store_id !== interaction.origin_store_id ||
    execution.run_id !== interaction.run_id ||
    execution.session_id !== interaction.session_id ||
    execution.attempt !== interaction.attempt ||
    execution.cancel_requested ||
    execution.root_session_id !== interaction.session_id ||
    interaction.source_json !== execution.decision_source_json ||
    !execution.result_json ||
    db.row('SELECT parent_id FROM session WHERE id=?', execution.session_id!)?.parent_id !== null
  )
    return false;
  const result = object(decode(execution.result_json));
  const details = object(result?.details);
  return (
    result?.outcome === 'succeeded' &&
    details?.status === 'pending' &&
    (details.interactionId === interaction.id || exactQuestionMember(details, interaction))
  );
}

function exactQuestionMember(details: Record<string, Json>, interaction: Row): boolean {
  const members = details.questions;
  if (!Array.isArray(members) || members.length < 2 || members.length > 3) return false;
  if (
    !members.every((entry, index) => {
      const member = object(entry);
      return (
        member && member.questionId === `q${index + 1}` && typeof member.interactionId === 'string'
      );
    })
  )
    return false;
  const ids = members.map((entry) => object(entry)!.interactionId);
  if (new Set(ids).size !== ids.length) return false;
  const index = ids.indexOf(String(interaction.id));
  if (index < 0) return false;
  return isIndividualQuestionRequest(decode(interaction.request_json), index);
}

export function isIndividualQuestionRequest(raw: Json, index: number): boolean {
  const request = object(raw);
  const schema = object(request?.schema);
  const form = Array.isArray(schema?.oneOf) ? object(schema.oneOf[0]) : undefined;
  return (
    Array.isArray(form?.required) &&
    form.required.length === 1 &&
    form.required[0] === `q${index + 1}` &&
    Object.keys(object(form.properties) ?? {}).join() === `q${index + 1}` &&
    form.additionalProperties === false
  );
}

export function hasOutstandingAsyncQuestion(db: SqliteOperations, storeId: string, runId: string) {
  return !!db.row(
    `SELECT id FROM interaction WHERE origin_store_id=? AND run_id=? AND policy_revision=? AND kind='question' AND ${outstanding} LIMIT 1`,
    storeId,
    runId,
    asyncQuestionPolicyRevision,
  );
}

export function hasAnsweredAsyncQuestion(db: SqliteOperations, storeId: string, runId: string) {
  return !!db.row(
    "SELECT id FROM interaction WHERE origin_store_id=? AND run_id=? AND policy_revision=? AND kind='question' AND state='answered' AND accepted_decision_revision IS NULL LIMIT 1",
    storeId,
    runId,
    asyncQuestionPolicyRevision,
  );
}

export function closeOutstandingAsyncQuestions(
  db: SqliteOperations,
  storeId: string,
  sessionId: string,
  runId: string,
  executionId?: string,
): void {
  const rows = db.rows(
    `SELECT id FROM interaction WHERE origin_store_id=? AND run_id=? AND policy_revision IN (?,?) AND kind='question' AND ${outstanding}${executionId ? ' AND execution_id=?' : ''}`,
    storeId,
    runId,
    asyncQuestionPolicyRevision,
    sessionQuestionPolicyRevision,
    ...(executionId ? [executionId] : []),
  );
  for (const { id } of rows) {
    db.run("UPDATE interaction SET state='cancelled' WHERE id=?", id!);
    db.event(sessionId, String(id), 'interaction.cancelled');
  }
}

/** Called after schema validation. A missing required key is never a skip. */
export function skippedSessionAnswer(answers: Json): boolean {
  if (answers === null) return true;
  const values = Object.values(object(answers) ?? {});
  return values.length > 1 && values.every((value) => value === null);
}

function describeAnswer(question: Row): string {
  const answer = object(decode(question.answer_json))?.answers;
  const schema = object(object(decode(question.request_json))?.schema);
  const questionRows = Array.isArray(schema?.oneOf) ? object(schema.oneOf[0]) : schema;
  const properties = object(questionRows?.properties) ?? {};
  const entries = object(answer) ?? {};
  const answered = Object.entries(properties).filter(([id]) => entries[id] !== null);
  const questions = answered.map(([id, entry]) => {
    const property = object(entry);
    const options = new Map<string, string>();
    function collect(value: Json) {
      const rule = object(value);
      if (!rule) return;
      if (typeof rule.const === 'string' && typeof rule.title === 'string')
        options.set(rule.const, rule.title);
      for (const choices of [rule.anyOf, rule.oneOf])
        if (Array.isArray(choices)) for (const choice of choices) collect(choice);
      if (rule.items !== undefined) collect(rule.items);
    }
    if (property) collect(property);
    const choice = (value: Json) =>
      typeof value === 'string' ? (options.get(value) ?? value) : value;
    const value = entries[id] ?? null;
    const custom = object(value);
    const normalized: Json = Array.isArray(value)
      ? value.map(choice)
      : custom && typeof custom.text === 'string'
        ? {
            text: custom.text,
            ...(Array.isArray(custom.choices) ? { choices: custom.choices.map(choice) } : {}),
          }
        : choice(value);
    return {
      questionId: id,
      question: typeof property?.title === 'string' ? property.title : id,
      answer: normalized,
    };
  });
  return canonicalJson({
    kind: 'ask_user.reply',
    interactionId: String(question.id),
    ...(question.policy_revision === sessionQuestionPolicyRevision
      ? { originRunId: String(question.run_id) }
      : {}),
    ...(answer === null
      ? {
          status: 'declined_to_answer',
          ...(question.policy_revision === sessionQuestionPolicyRevision ? { questions } : {}),
        }
      : {
          status: 'answered',
          questions,
          ...(questions.length ? {} : { answers: answer ?? null }),
        }),
  });
}

export function receiveAsyncQuestions(
  db: SqliteOperations,
  input: Parameters<Store['receiveAsyncQuestions']>[0],
): { received: number; pending: boolean } {
  return db.tx(() => {
    db.identity(input.expectedStoreId);
    const run = db.row('SELECT * FROM run WHERE id=?', input.runId);
    if (!run?.is_active) throw new AgentError('run_not_active');
    const session = db.owner(input.owner, String(run.session_id));
    if (session.parent_id !== null || session.id !== input.owner.sessionId)
      throw new AgentError('interaction_scope_denied');
    db.active(input.owner, String(run.origin_command_id), input.runId);

    const pending = !!db.row(
      "SELECT id FROM interaction WHERE run_id=? AND origin_store_id=? AND policy_revision=? AND kind='question' AND state='pending' LIMIT 1",
      input.runId,
      input.expectedStoreId,
      asyncQuestionPolicyRevision,
    );
    const replies = db.rows(
      `SELECT i.*,c.id AS answer_command_id FROM interaction i JOIN command c
        ON c.id = (SELECT a.id FROM command a
          WHERE a.kind='interaction.answer' AND a.status='applied' AND a.origin_store_id=i.origin_store_id
          AND a.session_id=i.session_id AND a.subject_id=i.subject_id
          AND a.root_work_command_id=? AND a.root_work_seq=?
          AND json_extract(a.receipt_json,'$.interactionId')=i.id
          AND json_extract(a.receipt_json,'$.decisionRevision')=CAST(i.revision AS TEXT)
          AND json_extract(a.receipt_json,'$.outcome')='answer_saved'
          AND json_type(a.receipt_json,'$.cancelled')='false'
          ORDER BY a.seq LIMIT 1)
        WHERE i.run_id=? AND i.session_id=? AND i.presentation_session_id=? AND i.origin_store_id=?
          AND i.policy_revision=? AND i.kind='question' AND i.state='answered' AND i.accepted_decision_revision IS NULL
        ORDER BY c.seq`,
      run.root_work_command_id!,
      run.root_work_seq!,
      input.runId,
      session.id!,
      session.id!,
      input.expectedStoreId,
      asyncQuestionPolicyRevision,
    );
    if (!replies.length && hasAnsweredAsyncQuestion(db, input.expectedStoreId, input.runId))
      throw new AgentError('interaction_binding_changed');
    if (
      ((input.park && pending) || replies.length) &&
      db.row(
        "SELECT id FROM execution WHERE run_id=? AND state IN ('planned','dispatching','running') LIMIT 1",
        input.runId,
      )
    )
      throw new AgentError('execution_unsettled');
    for (const reply of replies) {
      const execution = db.row('SELECT * FROM execution WHERE id=?', reply.execution_id!);
      if (!isSettledAsyncQuestion(db, reply, execution))
        throw new AgentError('interaction_binding_changed');
      const commandId = String(reply.answer_command_id);
      db.appendMessage(
        String(session.id),
        input.runId,
        {
          content: describeAnswer(reply),
          inputKind: 'interaction.answer',
          originCommandId: commandId,
          sourceIds: [commandId, String(reply.execution_id)],
        },
        'user',
      );
      db.run('UPDATE interaction SET accepted_decision_revision=revision WHERE id=?', reply.id!);
      db.event(String(session.id), String(reply.id), 'interaction.accepted');
    }
    if (input.park && pending && !replies.length && run.status === 'running') {
      db.run("UPDATE run SET status='waiting_interaction' WHERE id=?", input.runId);
      db.event(String(session.id), input.runId, 'run.question_wait_changed');
    } else if (
      run.status === 'waiting_interaction' &&
      (replies.length ||
        db.row(
          'SELECT id FROM interaction WHERE run_id=? AND origin_store_id=? AND policy_revision=? LIMIT 1',
          input.runId,
          input.expectedStoreId,
          asyncQuestionPolicyRevision,
        )) &&
      (!pending || replies.length) &&
      !db.row(
        `SELECT id FROM interaction WHERE run_id=? AND policy_revision<>? AND ${outstanding} LIMIT 1`,
        input.runId,
        asyncQuestionPolicyRevision,
      )
    ) {
      db.run("UPDATE run SET status='running' WHERE id=?", input.runId);
      db.event(String(session.id), input.runId, 'run.question_wait_changed');
    }
    return { received: replies.length, pending };
  });
}

/** Link a V2 answer and its only executable delivery in the answer transaction. */
export function queueSessionQuestionReply(
  db: SqliteOperations,
  question: Row,
  answerCommandId: string,
) {
  const sessionId = String(question.session_id);
  const subjectId = String(question.subject_id);
  const expectedStoreId = String(question.origin_store_id);
  const session = db.row('SELECT * FROM session WHERE id=?', sessionId);
  if (!session || session.delete_requested || session.parent_id !== null)
    throw new AgentError('interaction_scope_denied');
  const active = db.row('SELECT * FROM run WHERE session_id=? AND is_active=1', sessionId);
  if (active?.cancel_requested) throw new AgentError('input_target_stopped');
  const last =
    active ?? db.row('SELECT * FROM run WHERE session_id=? ORDER BY rowid DESC LIMIT 1', sessionId);
  const commandId =
    'question-reply-' +
    createHash('sha256')
      .update(
        canonicalJson([expectedStoreId, sessionId, String(question.id), String(question.revision)]),
      )
      .digest('hex');
  const answers = object(decode(question.answer_json))?.answers;
  const content = canonicalJson({ kind: 'ask_user.reply', answer: answers ?? null });
  const request: Json = {
    content,
    contextSelectionId: String(session.context_selection_id),
    ...(active
      ? { kind: 'input.steer', targetRunId: String(active.id) }
      : { kind: 'input.follow_up', afterRunId: last ? String(last.id) : null }),
  };
  db.insertCommand(
    { expectedStoreId, sessionId, subjectId, commandId },
    request,
    createHash('sha256').update(canonicalJson(request)).digest('hex'),
    'accepted',
    { commandId, questionAnswerCommandId: answerCommandId },
  );
  db.run(
    'UPDATE command SET input_target_run_id=?, input_context_selection_id=?, after_run_id=?, root_work_command_id=COALESCE(?,root_work_command_id), root_work_seq=COALESCE(?,root_work_seq) WHERE id=?',
    active?.id ?? null,
    session.context_selection_id!,
    active ? null : (last?.id ?? null),
    active?.root_work_command_id ?? null,
    active?.root_work_seq ?? null,
    commandId,
  );
  db.event(sessionId, commandId, 'command.accepted');
  return { deliveryCommandId: commandId, deliveryTargetRunId: active ? String(active.id) : null };
}

/** Recover the actual delivery even for history written before the desktop
 * distinguished the two cases. Multiple follow-ups can start the same Run. */
export function questionDeliveryKind(db: SqliteOperations, row: Row, source: Record<string, Json>) {
  const ids = source.sourceIds;
  if (
    row.role !== 'user' ||
    source.inputKind !== 'interaction.answer' ||
    !row.run_id ||
    row.fork_source_message_id ||
    !Array.isArray(ids) ||
    ids.length !== 2 ||
    typeof ids[0] !== 'string' ||
    ids[0] !== source.originCommandId ||
    typeof ids[1] !== 'string'
  )
    return;
  const delivery = db.row(
    `SELECT d.kind FROM command a
     JOIN command d ON d.id=json_extract(a.receipt_json,'$.deliveryCommandId')
       AND d.session_id=a.session_id AND d.subject_id=a.subject_id AND d.origin_store_id=a.origin_store_id
     JOIN interaction q ON q.id=json_extract(a.receipt_json,'$.interactionId')
       AND q.session_id=a.session_id AND q.origin_store_id=a.origin_store_id
       AND q.execution_id=? AND q.policy_revision=?
     WHERE a.id=? AND a.session_id=? AND a.kind='interaction.answer'
       AND a.status='applied' AND a.cancelled=0 AND d.status='applied' AND d.cancelled=0
       AND json_extract(d.receipt_json,'$.messageId')=?
       AND json_extract(d.receipt_json,'$.runId')=?
       AND ((d.kind='input.steer' AND d.input_target_run_id=?)
         OR (d.kind='input.follow_up' AND d.input_target_run_id IS NULL))`,
    ids[1],
    sessionQuestionPolicyRevision,
    ids[0],
    row.session_id!,
    row.id!,
    row.run_id,
    row.run_id,
  );
  const kind = delivery?.kind;
  return kind === 'input.steer' || kind === 'input.follow_up' ? kind : undefined;
}

/** Uses only the receipt written by the answer transaction, not requester-supplied content. */
export function isSessionQuestionReplyCommand(command: Row): boolean {
  return (
    typeof command.receipt_json === 'string' &&
    typeof object(decode(command.receipt_json))?.questionAnswerCommandId === 'string'
  );
}

/** Two answers can both commit before the first delivery creates its Run.
 * Look only at consecutive entries of the same ask_user (at most three cards).
 * Never scan past an ordinary queued input or wait for an unanswered card. */
export function adjacentQuestionDeliveries(db: SqliteOperations, first: Row, executionId: string) {
  const rows = db.rows(
    `SELECT c.*, q.execution_id AS question_execution_id
       FROM command c
       LEFT JOIN command a ON a.id=json_extract(c.receipt_json,'$.questionAnswerCommandId')
       LEFT JOIN interaction q ON q.id=json_extract(a.receipt_json,'$.interactionId')
       WHERE c.session_id=? AND c.kind='input.follow_up' AND c.status='accepted'
         AND c.cancelled=0 AND COALESCE(c.pending_order,c.seq)>?
       ORDER BY COALESCE(c.pending_order,c.seq),c.seq LIMIT 2`,
    first.session_id!,
    first.pending_order ?? first.seq!,
  );
  const adjacent: Row[] = [];
  for (const row of rows) {
    if (
      row.question_execution_id !== executionId ||
      row.subject_id !== first.subject_id ||
      row.origin_store_id !== first.origin_store_id ||
      row.input_context_selection_id !== first.input_context_selection_id ||
      row.after_run_id !== first.after_run_id ||
      row.cancel_requested_at !== null
    )
      break;
    adjacent.push(row);
  }
  return adjacent;
}

export function applySessionQuestionReply(
  db: SqliteOperations,
  command: Row,
):
  | { content: string; inputKind: string; originCommandId: string; sourceIds: string[] }
  | undefined {
  const marker = object(decode(command.receipt_json))?.questionAnswerCommandId;
  if (typeof marker !== 'string') return undefined;
  const answer = db.row(
    "SELECT * FROM command WHERE id=? AND kind='interaction.answer' AND status='applied' AND cancelled=0",
    marker,
  );
  const receipt = answer && object(decode(answer.receipt_json));
  const question =
    typeof receipt?.interactionId === 'string'
      ? db.row('SELECT * FROM interaction WHERE id=?', receipt.interactionId)
      : null;
  const execution =
    question && db.row('SELECT * FROM execution WHERE id=?', question.execution_id!);
  if (
    !answer ||
    receipt?.outcome !== 'answer_saved' ||
    receipt.cancelled !== false ||
    receipt.deliveryCommandId !== command.id ||
    answer.session_id !== command.session_id ||
    answer.subject_id !== command.subject_id ||
    answer.origin_store_id !== command.origin_store_id ||
    question?.policy_revision !== sessionQuestionPolicyRevision ||
    question.origin_store_id !== command.origin_store_id ||
    question.session_id !== command.session_id ||
    question.subject_id !== command.subject_id ||
    question.state !== 'answered' ||
    question.accepted_decision_revision !== null ||
    receipt.decisionRevision !== String(question.revision) ||
    !isSettledAsyncQuestion(db, question, execution)
  )
    throw new AgentError('interaction_binding_changed');
  db.run('UPDATE interaction SET accepted_decision_revision=revision WHERE id=?', question.id!);
  db.event(String(question.session_id), String(question.id), 'interaction.accepted');
  return {
    content: describeAnswer(question),
    inputKind: 'interaction.answer',
    originCommandId: marker,
    sourceIds: [marker, String(question.execution_id)],
  };
}
