import { createHash } from 'node:crypto';
import { AgentError, type Json } from '../types';
import { has, selected } from './context-ranges';
import type { SqliteOperations } from './operations';
import { hash, parse, type Row } from './operations/contracts';
import { restoreRequests } from './request-bodies';
import { acceptedQuestions } from './shell-authority';

const object = (v: Json | undefined) =>
  v && typeof v === 'object' && !Array.isArray(v) ? v : null;

// Only the actually selected options or typed answer belong in review input.
export function reviewAnswers(answers: Json[]) {
  const result = new Map<string, Json>();
  for (const answer of answers) {
    const entry = object(answer);
    if (
      entry?.authorization === 'task_clarification' &&
      typeof entry.commandId === 'string' &&
      Array.isArray(entry.questions)
    ) {
      const questions = entry.questions.map((value) => {
        const q = object(value);
        return {
          question: q?.question ?? null,
          ...(q?.selectedOptions ? { selectedOptions: q.selectedOptions } : {}),
          ...(q?.text ? { text: q.text } : {}),
        };
      });
      result.set(entry.commandId, { source: 'user', kind: 'ask_user', questions });
    }
  }
  return result;
}

// A session answer may arrive in another Run. Its applied input owns the
// ordering, while only the original accepted interaction can supply the answer.
export function deliveredQuestion(db: SqliteOperations, commandId: string) {
  const row = db.row(
    `SELECT a.id,a.origin_store_id,a.session_id,a.subject_id,a.root_work_command_id,a.root_work_seq
    FROM command d JOIN message m ON m.id=json_extract(d.receipt_json,'$.messageId')
      AND m.session_id=d.session_id AND m.run_id=json_extract(d.receipt_json,'$.runId')
      AND m.role='user' AND m.status='complete' AND m.fork_source_message_id IS NULL
    JOIN command a ON a.id=json_extract(m.source_json,'$.sourceIds[0]')
      AND a.kind='interaction.answer' AND a.origin_store_id=d.origin_store_id
      AND a.session_id=d.session_id AND a.subject_id=d.subject_id
      AND json_extract(a.receipt_json,'$.deliveryCommandId')=d.id
    JOIN interaction i ON i.id=json_extract(a.receipt_json,'$.interactionId')
      AND json_extract(m.source_json,'$.sourceIds')=json_array(a.id,i.execution_id)
    JOIN run original ON original.id=i.run_id AND original.session_id=d.session_id
      AND original.context_selection_id=d.input_context_selection_id
    WHERE d.id=? AND d.status='applied' AND d.cancelled=0 AND d.kind IN ('input.follow_up','input.steer')`,
    commandId,
  );
  if (!row) return;
  const answers = acceptedQuestions(
    db,
    { ...row, root_session_id: row.session_id! },
    undefined,
    true,
  );
  const answer = reviewAnswers(answers).get(String(row.id));
  if (!answer) throw new AgentError('shell_review_context_unavailable');
  return { id: String(row.id), answer };
}

// Adjacent identical text carries the same instruction. Never deduplicate
// across an intervening correction, answer, delegation or different instruction.
export function appendInstruction(entries: Json[], value: Json) {
  const last = object(entries.at(-1));
  const next = object(value);
  if (
    next?.source === 'user' &&
    typeof next.text === 'string' &&
    last?.source === 'user' &&
    last.text === next.text
  )
    return;
  entries.push(value);
}

// Consume a cursor inside the current transaction. A batch size or the
// model's input budget must not determine when an instruction expires.
function* historyRows(
  db: SqliteOperations,
  ...[sql, ...bindings]: Parameters<SqliteOperations['rows']>
) {
  const query = db.db.prepare<Row, typeof bindings>(sql);
  (query as typeof query & { safeIntegers(value: boolean): typeof query }).safeIntegers(true);
  try {
    for (const row of query.iterate(...bindings)) {
      restoreRequests(db.db, row);
      yield row;
    }
  } finally {
    query.finalize();
  }
}

// A continuation has two independently recorded links: the previous Run and
// the job that delivered it. Follow them together, never the parent's history.
// Use local delivery order (including questions answered in the root UI).
function* delegatedRows(db: SqliteOperations, job: Row, runId: Row[string]): Generator<Row> {
  const session = db.row(
    'SELECT id,parent_id,context_selection_id FROM session WHERE id=? AND root_id=? AND parent_id IS NOT NULL',
    job.session_id!,
    job.root_session_id!,
  );
  if (!session || !runId) return;
  const selection = selected(db, session);
  let next: Row | undefined;
  let before: bigint | undefined;
  while (runId) {
    const start: Row | null = db.row(
      `SELECT c.*,r.id AS run_id,r.is_active,k.id AS carrier,k.predecessor_execution_id,k.state,
        m.seq AS position,m.source_json
       FROM run r JOIN command c ON c.id=r.origin_command_id AND c.session_id=r.session_id
        AND c.origin_store_id=r.origin_store_id AND c.root_work_command_id=r.root_work_command_id
        AND c.root_work_seq=r.root_work_seq AND c.status='applied' AND c.cancelled=0
       JOIN execution k ON k.id=coalesce(c.agent_carrier_execution_id,json_extract(c.request_json,'$.parentExecutionId'))
        AND k.child_session_id=r.session_id AND k.session_id=? AND k.root_session_id=? AND k.origin_store_id=r.origin_store_id
        AND k.kind='job' AND k.dispatched=1 AND k.cancel_requested=0
        AND k.root_work_command_id=r.root_work_command_id AND k.root_work_seq=r.root_work_seq
       JOIN message m ON m.run_id=r.id AND m.session_id=r.session_id AND m.role='user'
        AND m.status='complete' AND m.fork_source_message_id IS NULL
        AND ((c.kind='child.start' AND json_extract(m.source_json,'$.sourceIds')=json_array(c.id,k.id))
          OR (c.kind='input.follow_up' AND c.agent_source_execution_id=k.parent_execution_id AND m.id=json_extract(c.receipt_json,'$.messageId')
            AND json_extract(m.source_json,'$.sourceIds')=json_array(c.id)))
       WHERE r.id=? AND r.session_id=? AND r.origin_store_id=? AND r.context_selection_id=?
         AND r.cancel_requested=0 AND r.id=json_extract(c.receipt_json,'$.runId')`,
      session.parent_id!,
      job.root_session_id!,
      runId,
      session.id!,
      job.origin_store_id!,
      session.context_selection_id!,
    );
    if (
      !start ||
      !has(selection, String(start.position)) ||
      start.id !== 'child-start-' + start.carrier
    )
      return;
    const request = parse(start.request_json);
    const input = object(request);
    const follow = start.kind === 'input.follow_up';
    if (
      !input ||
      input.kind !== start.kind ||
      hash(request) !== start.request_digest ||
      instruction(input) !== object(parse(start.source_json))?.content ||
      (follow
        ? !start.after_run_id ||
          input.afterRunId !== start.after_run_id ||
          input.contextSelectionId !== session.context_selection_id ||
          start.input_context_selection_id !== session.context_selection_id
        : input.parentExecutionId !== start.carrier)
    )
      return;
    if (!next) {
      if (
        !follow ||
        start.root_work_command_id !== job.root_work_command_id ||
        start.root_work_seq !== job.root_work_seq
      )
        return;
    } else {
      if (
        start.subject_id !== next.subject_id ||
        start.carrier !== next.predecessor_execution_id ||
        start.is_active ||
        start.state !== 'succeeded' ||
        start.position! >= next.position!
      )
        return;
      const rows = historyRows(
        db,
        `SELECT c.id,c.subject_id,c.kind,c.cancelled,c.request_digest,c.request_json,
          c.agent_carrier_execution_id,c.agent_source_execution_id,m.seq AS position,m.source_json,m.fork_source_message_id,m.status
        FROM command c
        LEFT JOIN interaction i ON c.kind='interaction.answer' AND i.id=json_extract(c.receipt_json,'$.interactionId')
          AND i.presentation_session_id=c.session_id AND i.session_id=? AND i.run_id=? AND i.kind='question' AND i.definition_id='ask_user'
        LEFT JOIN message m ON m.session_id=? AND m.run_id=? AND (
          (m.role='user' AND json_extract(m.source_json,'$.sourceIds')=json_array(c.id))
          OR (m.role='tool' AND json_extract(m.source_json,'$.sourceIds')=json_array(i.execution_id)))
        WHERE c.origin_store_id=? AND c.root_work_command_id=? AND c.root_work_seq=? AND c.status='applied'
          AND ((c.session_id=? AND c.input_target_run_id=? AND c.kind IN ('agent.queued_input','input.steer'))
            OR (i.id IS NOT NULL AND c.root_work_command_id<>? AND json_type(c.request_json,'$.answer.answers')='object'))
        ORDER BY m.seq DESC`,
        session.id!,
        runId,
        session.id!,
        runId,
        job.origin_store_id!,
        start.root_work_command_id!,
        start.root_work_seq!,
        session.id!,
        runId,
        job.root_work_command_id!,
      );
      for (const row of rows) {
        if (
          row.subject_id !== start.subject_id ||
          row.status !== 'complete' ||
          row.fork_source_message_id ||
          !has(selection, String(row.position)) ||
          row.position! <= start.position! ||
          BigInt(row.position!) >= before! ||
          (row.kind !== 'interaction.answer' &&
            (row.agent_carrier_execution_id !== start.carrier ||
              object(parse(row.request_json))?.content !== object(parse(row.source_json))?.content))
        )
          return;
        yield { ...start, ...row, turn_id: start.id!, delegated: 1 };
        before = BigInt(row.position!);
      }
      yield { ...start, turn_id: start.id!, delegated: 1 };
    }
    if (!follow) return;
    before = BigInt(start.position!);
    next = start;
    runId = start.after_run_id!;
  }
}

function instruction(input: Record<string, Json>) {
  if (input.kind !== 'child.start') return input.content;
  return typeof input.input === 'string' ? input.input : object(input.input)?.content;
}

// Transport metadata identifies an applied collaboration message. Never parse
// arbitrary user prose or the contents of the assignment as another envelope.
export function reviewText(command: Row, input: Record<string, Json>) {
  const text = instruction(input);
  if (
    (command.kind !== 'agent.queued_input' && command.kind !== 'input.steer') ||
    !command.agent_source_execution_id ||
    !command.agent_carrier_execution_id ||
    typeof text !== 'string'
  )
    return text;
  const envelope = object(parse(text));
  if (
    envelope?.kind !== 'agent_message' ||
    envelope.sourceExecutionId !== command.agent_source_execution_id ||
    envelope.carrierExecutionId !== command.agent_carrier_execution_id ||
    typeof envelope.content !== 'string'
  )
    throw new AgentError('shell_review_context_unavailable');
  return envelope.content;
}

function userRows(db: SqliteOperations, job: Row) {
  const current = db.row(
    `SELECT c.subject_id, r.context_selection_id, m.seq FROM command c
     JOIN run r ON r.origin_command_id=c.id AND r.session_id=c.session_id AND r.origin_store_id=c.origin_store_id
     JOIN session s ON s.id=r.session_id AND s.parent_id IS NULL AND s.context_selection_id=r.context_selection_id
     JOIN message m ON m.session_id=r.session_id AND m.run_id=r.id AND m.role='user'
       AND m.status='complete' AND m.fork_source_message_id IS NULL
       AND (json_extract(m.source_json,'$.sourceIds')=json_array(c.id) OR (c.kind='input.follow_up' AND m.id=json_extract(c.receipt_json,'$.messageId') AND json_extract(m.source_json,'$.inputKind')='interaction.answer'))
     WHERE c.id=? AND c.session_id=? AND c.origin_store_id=? AND c.root_work_seq=?
       AND c.kind IN ('run.start','input.follow_up') AND c.status='applied' AND c.cancelled=0`,
    job.root_work_command_id!,
    job.root_session_id!,
    job.origin_store_id!,
    job.root_work_seq!,
  );
  if (!current) return;

  // A queued follow-up can have a lower command sequence than the answer to
  // its predecessor. Order turns by the applied user message, then by command.
  const rows = historyRows(
    db,
    `SELECT r.root_work_command_id,r.root_work_seq,r.origin_store_id,r.session_id,r.origin_command_id AS turn_id,
            c.id,c.subject_id,c.kind,c.cancelled,c.request_digest,c.request_json
     FROM message m
     JOIN run r ON r.id=m.run_id AND r.session_id=m.session_id
       AND r.origin_command_id=r.root_work_command_id AND r.origin_store_id=? AND r.context_selection_id=?
     JOIN command origin ON origin.id=r.origin_command_id
     JOIN command c ON c.origin_store_id=r.origin_store_id AND c.session_id=r.session_id
       AND c.root_work_command_id=r.root_work_command_id AND c.root_work_seq=r.root_work_seq
     WHERE m.session_id=? AND m.seq<? AND m.role='user' AND m.status='complete'
       AND m.fork_source_message_id IS NULL AND (json_extract(m.source_json,'$.sourceIds')=json_array(r.origin_command_id) OR (origin.kind='input.follow_up' AND m.id=json_extract(origin.receipt_json,'$.messageId') AND json_extract(m.source_json,'$.inputKind')='interaction.answer'))
       AND c.status='applied' AND c.agent_source_execution_id IS NULL AND c.agent_carrier_execution_id IS NULL
       AND (c.kind IN ('run.start','input.follow_up','input.steer')
         OR (c.kind='interaction.answer' AND json_extract(c.request_json,'$.answer.kind')='question' AND json_extract(c.receipt_json,'$.deliveryCommandId') IS NULL AND json_type(c.request_json,'$.answer.answers')='object'))
     ORDER BY m.seq DESC,c.seq DESC`,
    job.origin_store_id!,
    current.context_selection_id!,
    job.root_session_id!,
    current.seq!,
  );
  return { subject: current.subject_id, rows };
}

// Read only applied originals. Source adapters establish the local turn
// boundary; selection, ordering, evidence and revalidation are shared.
export function earlierShellTurns(
  db: SqliteOperations,
  job: Row,
  runId: Row[string],
  material: boolean,
  trackOrigins = false,
) {
  const turns: Json[][] = [];
  const origins: string[][] = [];
  const digest = createHash('sha256');
  const source =
    job.session_id === job.root_session_id
      ? userRows(db, job)
      : { subject: undefined, rows: delegatedRows(db, job, runId) };
  if (!source) return { turns, origins, digest: null };
  let ids: string[] = [];
  let turn: Json[] = [];
  let answers: Map<string, Json> | undefined;
  let root: Row[string] | undefined;
  // Stop at a missing or unverifiable turn. Skipping a newer restriction
  // while retaining an older permission would change the user's instruction.
  for (const row of source.rows) {
    if (
      (source.subject !== undefined && row.subject_id !== source.subject) ||
      row.cancelled ||
      (root && row.turn_id !== root)
    )
      break;
    root = row.turn_id;
    const previous = turn.length;
    if (row.kind === 'interaction.answer') {
      answers ??= reviewAnswers(
        acceptedQuestions(db, { ...row, root_session_id: job.root_session_id! }, undefined, true),
      );
      const answer = answers.get(String(row.id));
      if (!answer) break;
      if (material) turn.push(answer);
      digest.update(hash(answer));
    } else {
      const request = parse(row.request_json);
      const input = object(request);
      const text = input && reviewText(row, input);
      if (
        input?.kind !== row.kind ||
        typeof text !== 'string' ||
        !text.trim() ||
        hash(request) !== row.request_digest
      )
        break;
      const delivery =
        row.delegated || row.kind === 'run.start'
          ? undefined
          : deliveredQuestion(db, String(row.id));
      if (delivery) {
        if (material) turn.push(delivery.answer);
        digest.update(hash(delivery.answer));
      } else if (material)
        appendInstruction(turn, { source: row.delegated ? 'delegated' : 'user', text });
    }
    if (trackOrigins && turn.length > previous) ids.push(String(row.id));
    digest.update(JSON.stringify([root, row.id, row.request_digest]));
    if (row.delegated)
      digest.update(JSON.stringify([row.run_id, row.carrier, String(row.position)]));
    if (row.id === root) {
      if (material) {
        const text = object(turn[0])?.text;
        const next = turns.at(-1);
        if (
          row.delegated ||
          turn.length !== 1 ||
          !text ||
          next?.length !== 1 ||
          object(next[0])?.text !== text
        ) {
          turns.push(turn.reverse());
          if (trackOrigins) origins.push(ids.reverse());
        }
      }
      turn = [];
      if (trackOrigins) ids = [];
      root = undefined;
      answers = undefined;
    }
  }
  return { turns: turns.reverse(), origins: origins.reverse(), digest: digest.digest('hex') };
}
