import { createHash } from 'node:crypto';
import { canonicalJson } from '../../json';
import type { Json } from '../types';
import { mcpArgumentMatches } from './authorization-mcp-matches';
import { originalCompressionInput } from './compression-inputs';
import { historyOnlyCompression } from './compression-operations';
import { messageOriginRow } from './context-lineage';
import { selected as contextSelection, filter } from './context-ranges';
import { verifyModelOutput } from './model-output';
import type { SqliteOperations } from './operations';

type Row = Record<string, string | number | bigint | null>;
const object = (value: unknown): Record<string, Json> | undefined =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, Json>)
    : undefined;
const parse = (value: unknown): Json => JSON.parse(String(value));
const hash = (value: Json) => createHash('sha256').update(canonicalJson(value)).digest('hex');

/** Only the exact ordinary Model's selected sources may contribute conversation history. */
function selectedSources(db: SqliteOperations, target: Row) {
  const modelId = object(parse(target.decision_source_json))?.modelExecutionId;
  if (typeof modelId !== 'string' || target.run_id === null) return;
  const model = db.row(
    `SELECT e.*,c.subject_id FROM execution e JOIN command c ON c.id=e.origin_command_id
     WHERE e.id=? AND e.kind='model' AND e.state='succeeded' AND e.run_id=? AND e.step_id=?
       AND e.session_id=? AND e.root_session_id=? AND e.origin_store_id=?
       AND e.root_work_command_id=? AND e.root_work_seq=? AND e.origin_command_id=?
       AND c.session_id=e.session_id AND c.origin_store_id=e.origin_store_id`,
    modelId,
    target.run_id!,
    target.step_id!,
    target.session_id!,
    target.root_session_id!,
    target.origin_store_id!,
    target.root_work_command_id!,
    target.root_work_seq!,
    target.origin_command_id!,
  );
  const sources = model && object(parse(model.decision_source_json))?.sourceIds;
  if (!model || !Array.isArray(sources) || !sources.length) return;
  return { model, sources: canonicalJson(sources) };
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
    const selectedOptions: Json[] = [];
    for (const value of ids) {
      const option = options.find((candidate) => candidate?.const === value);
      if (typeof option?.title !== 'string' || typeof option.description !== 'string') return;
      selectedOptions.push({ label: option.title, description: option.description });
    }
    const text = typeof custom?.text === 'string' ? custom.text : undefined;
    if (!selectedOptions.length && text === undefined) return;
    result.push({
      question: question.title,
      ...(includeOptions
        ? {
            options: options.flatMap((option) =>
              typeof option?.title === 'string' && typeof option.description === 'string'
                ? [{ label: option.title, description: option.description }]
                : [],
            ),
          }
        : {}),
      ...(selectedOptions.length ? { selectedOptions } : {}),
      ...(text === undefined ? {} : { text }),
    });
  }
  return result.length ? result : undefined;
}

function acceptedQuestions(db: SqliteOperations, model: Row, sources?: string): Json[] {
  const evidence: Json[] = [];
  const seen = new Set<string>();
  for (const row of db.rows(
    `SELECT i.*,e.intent_json,e.root_work_command_id,a.id AS command_id,a.seq AS command_seq,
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
     WHERE e.session_id=? AND e.root_session_id=? AND e.origin_store_id=? AND e.completed_cursor<?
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
    model.completed_cursor!,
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

/** Freeze visible conversation at the issuing Model's output, outside its compressed input window. */
export function authorizationConversation(db: SqliteOperations, target: Row) {
  const issuing = selectedSources(db, target);
  if (!issuing) return null;
  const { model } = issuing;
  const session = db.row('SELECT * FROM session WHERE id=?', model.session_id!);
  const run = db.row('SELECT context_selection_id FROM run WHERE id=?', model.run_id!);
  if (!session || !run || run.context_selection_id !== session.context_selection_id) return null;
  const selection = contextSelection(db, session);
  const { sql, args } = filter(selection, 'm.seq');
  const anchor = db.row(
    `SELECT seq FROM message m WHERE session_id=? AND run_id=? AND role='assistant'
       AND status='complete' AND fork_source_message_id IS NULL AND ${sql}
       AND json_extract(source_json,'$.sourceIds')=json_array(?)`,
    model.session_id!,
    model.run_id!,
    ...args,
    model.id!,
  );
  if (!anchor) return null;
  const entries: { sequence: bigint; material: Json }[] = [];
  const subjectId = String(model.subject_id);
  const positions = new Map<string, bigint>();
  const rootSessions = new Set([String(model.root_session_id)]);
  for (const row of db.rows(
    `SELECT m.*,json_extract(reply.result_json,'$.finishReason') AS finish_reason,
         origin_run.status AS input_run_status
       FROM message m
       LEFT JOIN message original ON original.id=m.fork_source_message_id
       LEFT JOIN run origin_run ON m.role='user' AND origin_run.id=coalesce(original.run_id,m.run_id)
         AND origin_run.session_id=coalesce(original.session_id,m.session_id)
         AND origin_run.origin_store_id=? AND origin_run.is_active=0
       LEFT JOIN execution reply ON m.role='assistant' AND reply.kind='model' AND reply.state='succeeded'
         AND reply.session_id=coalesce(original.session_id,m.session_id)
         AND reply.run_id=coalesce(original.run_id,m.run_id) AND reply.origin_store_id=?
         AND reply.id=json_extract(m.source_json,'$.sourceIds[0]')
         AND json_array_length(m.source_json,'$.sourceIds')=1
       WHERE m.session_id=? AND m.seq<=? AND m.role IN ('user','assistant','tool')
       AND m.status IN ('complete','incomplete') AND ${sql} AND ${historyOnlyCompression('m')}
       ORDER BY m.seq`,
    model.origin_store_id!,
    model.origin_store_id!,
    model.session_id!,
    anchor.seq!,
    ...args,
  )) {
    // Historical tool bodies stay private. Only a confirmed questionnaire below uses their positions.
    if (row.role === 'tool') {
      positions.set(String(row.fork_source_message_id ?? row.id), BigInt(row.seq!));
      continue;
    }
    const original = row.fork_source_message_id ? messageOriginRow(db, row, subjectId) : row;
    if (row.fork_source_message_id) rootSessions.add(String(original.session_id));
    const source = object(parse(original.source_json));
    if (!source || typeof source.content !== 'string') return null;
    const sequence = BigInt(row.seq!);
    positions.set(String(original.id), sequence);
    if (row.role === 'user') {
      const proof = originalCompressionInput(db, row, subjectId);
      if (!proof) return null;
      if (proof.duplicateOfMessageId || !source.content) continue;
      entries.push({
        sequence,
        material: {
          messageId: String(row.id),
          role: row.fork_source_message_id
            ? 'inherited_user'
            : session.parent_id
              ? 'delegation'
              : 'user',
          ...(['interrupted', 'cancelled', 'failed'].includes(String(row.input_run_status))
            ? { historicalRunStatus: String(row.input_run_status) }
            : {}),
          content: source.content,
        },
      });
      continue;
    }
    if (!source.content && source.modelOutput === undefined) continue;
    const outputId =
      Array.isArray(source.sourceIds) && source.sourceIds.length === 1
        ? source.sourceIds[0]
        : undefined;
    let archived: Json | undefined;
    if (source.modelOutput !== undefined) {
      const output =
        typeof outputId === 'string' &&
        db.row(
          `SELECT e.* FROM execution e JOIN command c ON c.id=e.origin_command_id
         WHERE e.id=? AND e.kind='model' AND e.session_id=? AND e.run_id=?
           AND c.subject_id=? AND c.session_id=e.session_id AND c.origin_store_id=e.origin_store_id`,
          outputId,
          original.session_id!,
          original.run_id!,
          subjectId,
        );
      if (!output) return null;
      const descriptor = verifyModelOutput(db, source.modelOutput, output);
      if (descriptor.contentBytes === '0') continue;
      if (String(Buffer.byteLength(source.content)) !== descriptor.contentBytes) {
        archived = { executionId: outputId!, output: source.modelOutput };
      }
    }
    if (!source.content && !archived) continue;
    entries.push({
      sequence,
      material: {
        messageId: String(row.id),
        role: 'assistant',
        ...(row.status === 'incomplete' || row.finish_reason === 'length' ? { partial: true } : {}),
        ...(archived ? { archived } : { content: source.content }),
      },
    });
  }
  for (const root of rootSessions) {
    const inherited = root !== model.root_session_id;
    const scope = inherited ? { ...model, session_id: root, root_session_id: root } : model;
    for (const item of acceptedQuestions(db, scope)) {
      const question = object(item)!;
      const answerPosition = positions.get(String(question.answerMessageId));
      if (answerPosition === undefined) continue;
      const questionPosition = positions.get(String(question.questionMessageId));
      if (questionPosition === undefined) continue;
      if (inherited) {
        const copiedAnswer = db.row(
          'SELECT * FROM message WHERE session_id=? AND seq=? AND fork_source_message_id=?',
          model.session_id!,
          answerPosition,
          String(question.answerMessageId),
        );
        if (!copiedAnswer) return null;
        messageOriginRow(db, copiedAnswer, subjectId);
      }
      const material = { interactionId: question.interactionId!, questions: question.questions! };
      entries.push(
        { sequence: questionPosition, material: { ...material, role: 'structured_question' } },
        {
          sequence: answerPosition,
          material: { ...material, role: inherited ? 'inherited_answer' : 'structured_answer' },
        },
      );
    }
  }
  const conversation = entries
    .sort((a, b) => (a.sequence < b.sequence ? -1 : a.sequence > b.sequence ? 1 : 0))
    .map(({ material }) => material);
  return { conversation, matches: mcpArgumentMatches(db, target, model, issuing.sources) };
}

/** A cached task approval may not predate or omit an accepted clarification seen by the actor. */
export function authorizationQuestionAnswers(db: SqliteOperations, target: Row): Json[] {
  const selected = selectedSources(db, target);
  return selected ? acceptedQuestions(db, selected.model, selected.sources) : [];
}

export function authorizationUserEvidence(db: SqliteOperations, target: Row): Record<string, Json> {
  const selected = selectedSources(db, target);
  if (!selected) return {};
  const { model, sources } = selected;
  const priorUserInputs: Json[] = [];
  for (const row of db.rows(
    `SELECT m.*,c.id AS command_id,c.seq AS command_seq,c.kind AS command_kind
     FROM command c JOIN session s ON s.id=c.session_id AND s.parent_id IS NULL
     JOIN message m ON m.session_id=c.session_id AND m.fork_source_message_id IS NULL
       AND m.role='user' AND m.status='complete' AND json_extract(m.source_json,'$.sourceIds[0]')=c.id
     WHERE c.session_id=? AND c.origin_store_id=? AND c.subject_id=? AND c.status='applied'
       AND c.root_work_seq<? AND c.kind IN ('run.start','input.follow_up','input.steer')
       AND c.id IN (SELECT value FROM json_each(?) WHERE type='text') ORDER BY c.seq`,
    model.session_id!,
    model.origin_store_id!,
    model.subject_id!,
    model.root_work_seq!,
    sources,
  )) {
    const provenance = originalCompressionInput(db, row, String(model.subject_id));
    if (!provenance || provenance.duplicateOfMessageId) continue;
    const content = object(parse(row.source_json))?.content;
    if (typeof content !== 'string') continue;
    priorUserInputs.push({
      commandId: String(row.command_id),
      sessionId: String(row.session_id),
      runId: String(row.run_id),
      sequence: String(row.command_seq),
      kind: String(row.command_kind),
      content,
      source: 'user',
      authorization: 'context_only',
    });
  }
  const questionAnswers = acceptedQuestions(db, model, sources);
  return {
    ...(priorUserInputs.length ? { priorUserInputs } : {}),
    ...(questionAnswers.length ? { questionAnswers } : {}),
  };
}
