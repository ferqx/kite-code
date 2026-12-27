import { Database } from 'bun:sqlite';
import type { ModelEvent } from '@kite-ai/ai';
import type { ToolDefinition } from '../../../../../src/extensions';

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

// Seed a pre-change inbox through the trusted host only. The current parent has
// no send_agent_message tool, but a later follow-up must still adopt original mail.
export const legacyChildMail: ToolDefinition = {
  id: 'fixture.legacy_mail',
  version: '1',
  description: 'Queue historical child mail for adoption tests.',
  model: { name: 'queue_legacy_mail' },
  inputSchema: {
    type: 'object',
    properties: { target: { type: 'string' }, message: { type: 'string' } },
    required: ['target', 'message'],
    additionalProperties: false,
  },
  async execute(input, { operations }) {
    const { target, message } = input as { target: string; message: string };
    const [child] = await operations.readAgentTargets!({ anchor: target.slice(1) });
    if (!child || target !== `a${child.seq}`) throw Error('legacy_mail_target_missing');
    await operations.sendStableAgentMessage!(child.agentId, message);
    const details = { accepted: true, delivery: 'queued' };
    return { outcome: 'succeeded', content: JSON.stringify(details), details };
  },
};
