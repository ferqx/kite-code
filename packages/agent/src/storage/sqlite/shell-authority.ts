import { createHash } from 'node:crypto';
import { canonicalJson } from '../../json';
import type { Json } from '../types';
import type { SqliteOperations } from './operations';

type Row = Record<string, string | number | bigint | null>;
const object = (value: unknown): Record<string, Json> | undefined =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, Json>)
    : undefined;
const parse = (value: unknown): Json => JSON.parse(String(value));
const hash = (value: Json) => createHash('sha256').update(canonicalJson(value)).digest('hex');

function questionOption(option: Record<string, Json> | undefined): Json | undefined {
  if (
    typeof option?.title !== 'string' ||
    typeof option.const !== 'string' ||
    (option.description !== undefined && typeof option.description !== 'string')
  )
    return;
  return {
    label: option.title,
    ...(option.description === undefined ? {} : { description: option.description }),
  };
}

function questionSelections(
  request: Json,
  accepted: Json,
  includeOptions: boolean,
): Json[] | undefined {
  const schema = object(object(request)?.schema);
  const form = Array.isArray(schema?.oneOf) ? object(schema.oneOf[0]) : undefined;
  const questions = object(form?.properties);
  const answers = object(accepted);
  if (!questions || !answers || Object.keys(questions).length !== Object.keys(answers).length)
    return;
  const result: Json[] = [];
  for (const [id, value] of Object.entries(questions)) {
    const question = object(value);
    if (typeof question?.title !== 'string') return;
    const answer = answers[id];
    const custom = object(answer);
    const selected = custom ? custom.choices : answer;
    const ids = typeof selected === 'string' ? [selected] : Array.isArray(selected) ? selected : [];
    const branches = Array.isArray(question.anyOf) ? question.anyOf.map(object) : [];
    const multiple = object(branches.find((branch) => branch?.type === 'array')?.items)?.oneOf;
    const options = Array.isArray(multiple) ? multiple.map(object) : branches;
    if (options.some((option) => typeof option?.const === 'string' && !questionOption(option)))
      return;
    const selectedOptions: Json[] = [];
    for (const value of ids) {
      const option = questionOption(options.find((candidate) => candidate?.const === value));
      if (!option) return;
      selectedOptions.push(option);
    }
    const text = typeof custom?.text === 'string' ? custom.text : undefined;
    if (!selectedOptions.length && text === undefined) return;
    result.push({
      question: question.title,
      ...(includeOptions
        ? {
            options: options.map(questionOption).filter((option) => option !== undefined),
          }
        : {}),
      ...(selectedOptions.length ? { selectedOptions } : {}),
      ...(text === undefined ? {} : { text }),
    });
  }
  return result.length ? result : undefined;
}

export function acceptedQuestions(
  db: SqliteOperations,
  model: Row,
  sources?: string,
  taskOnly = false,
): Json[] {
  const evidence: Json[] = [];
  const seen = new Set<string>();
  for (const row of db.rows(
    `SELECT i.*,e.id AS intent_owner_id,e.intent_json,e.root_work_command_id,a.id AS command_id,a.seq AS command_seq,
            a.request_json AS answer_request,a.request_digest AS answer_digest,
            m.id AS answer_message_id,q.id AS question_message_id
     FROM execution e
     JOIN run r ON r.id=e.run_id AND r.session_id=e.session_id AND r.origin_store_id=e.origin_store_id
       AND r.root_work_command_id=e.root_work_command_id AND r.root_work_seq=e.root_work_seq
     JOIN command c ON c.id=e.origin_command_id AND c.id=r.origin_command_id AND c.session_id=e.session_id
       AND c.origin_store_id=e.origin_store_id AND c.subject_id=?
     JOIN interaction i ON i.execution_id=e.id AND i.session_id=e.session_id AND i.run_id=e.run_id
       AND i.origin_store_id=e.origin_store_id AND i.subject_id=c.subject_id AND i.attempt=e.attempt
       AND i.definition_id=e.adapter_id AND i.definition_version=e.definition_version
       AND i.source_json=e.decision_source_json AND i.presentation_session_id=e.root_session_id
     JOIN command a ON a.session_id=i.presentation_session_id AND a.subject_id=i.subject_id
       AND a.origin_store_id=i.origin_store_id AND a.root_work_command_id=e.root_work_command_id
       AND a.root_work_seq=e.root_work_seq AND a.kind='interaction.answer' AND a.status='applied'
       AND a.cancelled=0 AND json_extract(a.request_json,'$.interactionId')=i.id
       AND json_extract(a.request_json,'$.answer')=i.answer_json
       AND json_extract(a.request_json,'$.expectedRevision')=CAST(i.revision-1 AS TEXT)
       AND json_extract(a.receipt_json,'$.interactionId')=i.id
       AND json_extract(a.receipt_json,'$.decisionRevision')=CAST(i.revision AS TEXT)
       AND json_extract(a.receipt_json,'$.outcome')='answer_saved'
       AND json_type(a.receipt_json,'$.cancelled')='false'
     JOIN message m ON m.session_id=e.session_id AND m.run_id=e.run_id
       AND m.role='tool' AND m.status='complete' AND json_extract(m.source_json,'$.toolCallId')=e.call_id
       AND json_extract(m.source_json,'$.sourceIds')=json_array(e.id)
       AND json_extract(m.source_json,'$.content')=json_extract(e.result_json,'$.content')
     LEFT JOIN message q ON ${sources === undefined ? '1' : '0'} AND q.session_id=e.session_id
       AND q.run_id=e.run_id AND q.role='assistant' AND q.status='complete' AND q.seq<m.seq
       AND json_extract(q.source_json,'$.sourceIds')=json_array(json_extract(e.decision_source_json,'$.modelExecutionId'))
     WHERE e.session_id=? AND e.root_session_id=? AND e.origin_store_id=?
       AND ${taskOnly ? 'e.root_work_command_id=? AND e.root_work_seq=?' : 'e.completed_cursor<?'}
       AND ${sources === undefined ? '1' : "e.id IN (SELECT value FROM json_each(?) WHERE type='text')"}
       AND e.kind='tool' AND e.adapter_id='ask_user' AND e.definition_version='1'
       AND e.state='succeeded' AND e.dispatched=1 AND e.cancel_requested=0
       AND i.kind='question' AND i.state='answered' AND i.accepted_decision_revision=i.revision
       AND EXISTS (SELECT 1 FROM json_each(r.config_json,'$.tools') binding
         WHERE json_extract(binding.value,'$.extensionId')='builtin.ask-user'
           AND json_extract(binding.value,'$.id')=e.adapter_id
           AND json_extract(binding.value,'$.version')=e.definition_version)
     ORDER BY a.seq`,
    model.subject_id!,
    model.session_id!,
    model.root_session_id!,
    model.origin_store_id!,
    ...(taskOnly ? [model.root_work_command_id!, model.root_work_seq!] : [model.completed_cursor!]),
    ...(sources === undefined ? [] : [sources]),
  )) {
    const id = String(row.id);
    if (seen.has(id) || row.input_digest !== hash(parse(row.intent_json))) continue;
    const request = parse(row.request_json);
    if (
      row.answer_digest !== hash(parse(row.answer_request)) ||
      row.request_digest !==
        hash({
          executionId: String(row.execution_id),
          attempt: Number(row.attempt),
          kind: 'question',
          definitionId: String(row.definition_id),
          definitionVersion: String(row.definition_version),
          inputDigest: String(row.input_digest),
          policyRevision: String(row.policy_revision),
          requiredRefs: parse(row.required_refs_json),
          source: parse(row.source_json),
          request,
          ...(row.information_permission_json
            ? { informationPermission: parse(row.information_permission_json) }
            : {}),
        })
    )
      continue;
    const answer = object(parse(row.answer_json));
    const questions =
      answer?.kind === 'question' &&
      questionSelections(request, answer.answers!, sources === undefined);
    if (!questions) continue;
    seen.add(id);
    const sameWork = row.root_work_command_id === model.root_work_command_id;
    evidence.push({
      commandId: String(row.command_id),
      interactionId: id,
      executionId: String(row.execution_id),
      sessionId: String(row.session_id),
      runId: String(row.run_id),
      sequence: String(row.command_seq),
      ...(sources === undefined
        ? {
            answerMessageId: String(row.answer_message_id),
            questionMessageId:
              row.question_message_id === null ? null : String(row.question_message_id),
          }
        : {}),
      source: 'user',
      questionSource: 'assistant',
      workRelation: sameWork ? 'current' : 'prior',
      authorization: sameWork ? 'task_clarification' : 'context_only',
      questions,
    });
  }
  return evidence;
}

/** Keep same-work clarifications independently of the optional recent transcript window. */
function taskClarifications(
  db: SqliteOperations,
  target: Row,
  sessionIds: string[],
  subject: string,
) {
  return sessionIds.flatMap((sessionId) =>
    acceptedQuestions(
      db,
      { ...target, session_id: sessionId, subject_id: subject },
      undefined,
      true,
    ),
  );
}

/** A new instruction or accepted clarification revokes checks, including a pending handoff. */
export function shellAuthority(db: SqliteOperations, target: Row) {
  const commands = db.rows(
    `WITH RECURSIVE lineage(id,parent_id) AS (
       SELECT id,parent_id FROM session WHERE id=?
       UNION SELECT s.id,s.parent_id FROM session s JOIN lineage l ON s.id=l.parent_id
     )
     SELECT c.id,c.request_digest,c.cancelled,i.id AS question_id,i.session_id AS question_session,
            c.subject_id FROM command c
     LEFT JOIN interaction i ON c.kind='interaction.answer'
       AND i.id=json_extract(c.request_json,'$.interactionId') AND i.kind='question'
       AND i.state='answered' AND i.origin_store_id=c.origin_store_id
       AND i.session_id IN (SELECT id FROM lineage)
       AND i.definition_id='ask_user' AND i.definition_version='1'
       AND json_extract(i.answer_json,'$.kind')='question'
       AND json_type(i.answer_json,'$.answers')='object'
       AND EXISTS (
         SELECT 1 FROM execution e JOIN run r ON r.id=e.run_id AND r.session_id=e.session_id
           AND r.origin_store_id=e.origin_store_id JOIN json_each(r.config_json,'$.tools') binding
         WHERE e.id=i.execution_id AND e.session_id=i.session_id AND e.run_id=i.run_id
           AND e.origin_store_id=i.origin_store_id AND e.root_work_command_id=c.root_work_command_id
           AND e.root_work_seq=c.root_work_seq AND e.kind='tool' AND e.adapter_id=i.definition_id
           AND e.definition_version=i.definition_version AND e.attempt=i.attempt
           AND e.state NOT IN ('failed','cancelled','outcome_unknown')
           AND json_extract(binding.value,'$.extensionId')='builtin.ask-user'
           AND json_extract(binding.value,'$.id')=e.adapter_id
           AND json_extract(binding.value,'$.version')=e.definition_version
       )
     WHERE c.origin_store_id=? AND c.root_work_command_id=? AND c.root_work_seq=?
       AND c.status='applied' AND (
         (c.kind IN ('run.start','child.start','input.follow_up','input.steer','agent.queued_input')
          AND c.session_id IN (SELECT id FROM lineage))
         OR i.id IS NOT NULL)
     ORDER BY c.session_id,c.seq`,
    target.session_id!,
    target.origin_store_id!,
    target.root_work_command_id!,
    target.root_work_seq!,
  );
  const asked = commands.filter((row) => row.question_id !== null && !row.cancelled);
  const origin = commands.find((row) => row.id === target.root_work_command_id);
  const questionAnswers = taskClarifications(
    db,
    target,
    [...new Set(asked.map((row) => String(row.question_session)))],
    String(origin?.subject_id),
  );
  const pending = asked.some(
    (row) => !questionAnswers.some((entry) => object(entry)?.interactionId === row.question_id),
  );
  const planFeedback = db
    .rows(
      `WITH RECURSIVE lineage(id,parent_id) AS (
      SELECT id,parent_id FROM session WHERE id=?
      UNION SELECT s.id,s.parent_id FROM session s JOIN lineage l ON s.id=l.parent_id
    )
    SELECT c.id AS commandId, i.session_id AS sessionId, i.run_id AS runId,
       CAST(c.seq AS TEXT) AS sequence, json_extract(i.answer_json,'$.feedback') AS content
    FROM command c JOIN interaction i ON i.id=json_extract(c.request_json,'$.interactionId')
    JOIN execution e ON e.id=i.execution_id AND e.session_id=i.session_id AND e.run_id=i.run_id
      AND e.origin_store_id=i.origin_store_id AND e.attempt=i.attempt AND e.root_work_command_id=c.root_work_command_id AND e.root_work_seq=c.root_work_seq
    WHERE c.origin_store_id=? AND c.root_work_command_id=? AND c.root_work_seq=? AND c.subject_id=?
      AND c.kind='interaction.answer' AND c.status='applied' AND c.cancelled=0
      AND i.origin_store_id=c.origin_store_id AND i.subject_id=c.subject_id AND i.presentation_session_id=c.session_id
      AND i.session_id IN (SELECT id FROM lineage) AND i.kind='plan_review' AND i.state='answered'
      AND json_extract(c.request_json,'$.answer')=i.answer_json
      AND json_extract(c.receipt_json,'$.interactionId')=i.id AND json_extract(c.receipt_json,'$.outcome')='answer_saved'
      AND json_extract(c.receipt_json,'$.decisionRevision')=CAST(i.revision AS TEXT)
      AND json_extract(i.answer_json,'$.kind')='plan_review' AND json_type(i.answer_json,'$.feedback')='text'
      AND json_extract(i.answer_json,'$.decision') IN ('approve','revise')
    ORDER BY c.seq`,
      target.session_id!,
      target.origin_store_id!,
      target.root_work_command_id!,
      target.root_work_seq!,
      origin?.subject_id ?? null,
    )
    .map((row) => ({ ...row, kind: 'plan_review', source: 'user' }));
  const authorityDigest = createHash('sha256')
    .update(
      JSON.stringify([
        commands.map((c) => [c.id, c.request_digest, Boolean(c.cancelled)]),
        questionAnswers,
        planFeedback,
      ]),
    )
    .digest('hex');
  return { authorityDigest, questionAnswers, pending, planFeedback };
}
