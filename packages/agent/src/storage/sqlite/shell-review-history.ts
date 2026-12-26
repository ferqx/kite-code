import { createHash } from 'node:crypto';
import { AgentError, type Json } from '../types';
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

// A follow-up creates its own execution root. Read the user's original inputs
// in conversation order, independent of the model transcript and compaction.
// Never carry decisions, agent messages, copied fork history or tool output.
export function earlierShellTurns(db: SqliteOperations, job: Row, material: boolean) {
  const turns: Json[][] = [];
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
  if (!current) return { turns, digest: null };

  // A queued follow-up can have a lower command sequence than the answer to
  // its predecessor. Order turns by the applied user message, then by command.
  const rows = historyRows(
    db,
    `SELECT r.root_work_command_id,r.root_work_seq,r.origin_store_id,r.session_id,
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
  const digest = createHash('sha256');
  let turn: Json[] = [];
  let answers: Map<string, Json> | undefined;
  let root: Row[string] | undefined;
  // Stop at a missing or unverifiable turn. Skipping a newer restriction
  // while retaining an older permission would change the user's instruction.
  for (const row of rows) {
    if (
      row.subject_id !== current.subject_id ||
      row.cancelled ||
      (root && row.root_work_command_id !== root)
    )
      break;
    root = row.root_work_command_id;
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
      if (
        input?.kind !== row.kind ||
        typeof input?.content !== 'string' ||
        !input.content.trim() ||
        hash(request) !== row.request_digest
      )
        break;
      const delivery = row.kind === 'run.start' ? undefined : deliveredQuestion(db, String(row.id));
      if (delivery) {
        if (material) turn.push(delivery.answer);
        digest.update(hash(delivery.answer));
      } else if (material) appendInstruction(turn, { source: 'user', text: input.content });
    }
    digest.update(JSON.stringify([root, row.id, row.request_digest]));
    if (row.id === root) {
      if (material) {
        const text = object(turn[0])?.text;
        const next = turns.at(-1);
        if (turn.length !== 1 || !text || next?.length !== 1 || object(next[0])?.text !== text)
          turns.push(turn.reverse());
      }
      turn = [];
      root = undefined;
      answers = undefined;
    }
  }
  return { turns: turns.reverse(), digest: digest.digest('hex') };
}
