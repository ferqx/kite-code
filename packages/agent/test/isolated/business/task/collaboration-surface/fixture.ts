import { Database } from 'bun:sqlite';
import type { ModelEvent } from '@kite-ai/ai';

export const finish: Extract<ModelEvent, { type: 'finish' }> = {
  type: 'finish',
  reason: 'stop',
  usage: { inputTokens: 1, outputTokens: 1 },
};
export function openFaultDatabase(path: string) {
  const database = new Database(path);
  // Match the live engine's bounded writer policy for isolated SQL fault setup.
  database.run('PRAGMA busy_timeout=1000');
  return database;
}
export const call = (
  name: string,
  input: unknown,
  id: string = crypto.randomUUID(),
): ModelEvent[] => [
  { type: 'tool_call', id, name, arguments: JSON.stringify(input) },
  { ...finish, reason: 'tool_calls' },
];
