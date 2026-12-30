import { expect, test } from 'bun:test';
import type { AgentClient, Command } from '@kite-ai/client';
import { run } from '../src';

const publicCommand = {
  id: 'public',
  kind: 'run.start',
  status: 'applied',
  sessionId: 's',
  originStoreId: 'store',
  subjectId: 'user',
  cancelRequestedAt: null,
  receipt: {
    runId: 'run',
  },
} as Command;
test('CLI ordinary input waits for the actual business Run and submits public intent once', async () => {
  let posts = 0,
    reads = 0;
  const lines: string[] = [];
  const client = {
    startRun: async () => {
      posts++;
      return publicCommand;
    },
    getCommand: async () => publicCommand,
    getRun: async () => {
      reads++;
      return {
        id: 'run',
        originCommandId: 'public',
        sessionId: 's',
        originStoreId: 'store',
        isActive: reads < 2,
        status: reads < 2 ? 'running' : 'completed',
      };
    },
  } as unknown as AgentClient;
  const outcome = await run(
    's',
    { kind: 'run.start', commandId: 'public', expectedStoreId: 'store', content: 'actual work' },
    { client, write: (line) => lines.push(line), pollIntervalMs: 0 },
  );
  expect(outcome.exitCode).toBe(0);
  expect(posts).toBe(1);
  expect(reads).toBe(2);
  expect(lines).toEqual(['accepted public', 'terminal public succeeded']);
});
for (const outcome of ['human_input_applied', 'human_input_observed', 'human_input_unresolved'])
  test('CLI refuses ' + outcome + ' without following its old target', async () => {
    let reads = 0;
    const client = {
      startRun: async () => publicCommand,
      getCommand: async () => ({
        ...publicCommand,
        status: outcome === 'human_input_unresolved' ? 'accepted' : 'applied',
        receipt: { outcome, runId: 'run' },
      }),
      getRun: async () => {
        reads++;
        throw Error('unexpected');
      },
    } as unknown as AgentClient;
    const result = await run(
      's',
      { kind: 'run.start', commandId: 'public', expectedStoreId: 'store', content: 'work' },
      { client, write() {}, pollIntervalMs: 0, timeoutMs: 1000 },
    );
    expect(result.status).toBe('outcome_unknown');
    expect(reads).toBe(0);
  });
