import type { Json } from '../types';
import type { SqliteOperations } from './operations';

type Row = Record<string, string | number | bigint | null>;
const object = (value: unknown): Record<string, Json> => {
  try {
    const parsed = JSON.parse(String(value));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
};
/** Fetch direct input proofs in one page of the root Session context. */
export function readInputProofPage(db: SqliteOperations, sessionId: string, messages: Row[]) {
  const commandIds = new Set<string>();
  const runIds = new Set<string>();
  for (const message of messages) {
    if (message.role !== 'user' || message.fork_source_message_id || message.run_id === null)
      continue;
    const { sourceIds } = object(message.source_json);
    if (!Array.isArray(sourceIds) || sourceIds.length !== 1 || typeof sourceIds[0] !== 'string')
      continue;
    commandIds.add(sourceIds[0]);
    runIds.add(String(message.run_id));
  }
  if (!runIds.size) return;
  const runKeys = JSON.stringify([...runIds]);
  const runs = db.rows(
    'SELECT * FROM run WHERE session_id=? AND id IN (SELECT value FROM json_each(?))',
    sessionId,
    runKeys,
  );
  for (const run of runs) commandIds.add(String(run.origin_command_id));
  const commands = db.rows(
    'SELECT * FROM command WHERE id IN (SELECT value FROM json_each(?))',
    JSON.stringify([...commandIds]),
  );
  // Session sequence is unique, so SQLite returns the id from the row with min(seq).
  const firstInputs = db.rows(
    `SELECT run_id, id, min(seq) FROM message
     WHERE session_id=? AND role='user' AND run_id IN (SELECT value FROM json_each(?))
     GROUP BY run_id`,
    sessionId,
    runKeys,
  );
  return {
    commands: new Map(commands.map((command) => [String(command.id), command])),
    runs: new Map(runs.map((run) => [String(run.id), run])),
    firstInputs: new Map(firstInputs.map((input) => [String(input.run_id), input.id])),
  };
}

export type InputProofPage = NonNullable<ReturnType<typeof readInputProofPage>>;
