import { expect, test } from 'bun:test';
import { type AgentClient, type Command, type Run, readOrdinaryCommandApplication } from '../src';

const command = {
  id: 'public',
  kind: 'run.start',
  sessionId: 's',
  originStoreId: 'store',
  subjectId: 'user',
  status: 'applied',
  cancelRequestedAt: null,
  receipt: {
    runId: 'run',
  },
} as Command;
const run = {
  id: 'run',
  sessionId: 's',
  originStoreId: 'store',
  originCommandId: 'public',
  status: 'completed',
  isActive: false,
} as Run;
const client = { getRun: async () => run } as Pick<AgentClient, 'getRun'>;
test('current start and steer bind only to the exact original Run', async () => {
  expect(await readOrdinaryCommandApplication(client, command)).toEqual({
    run,
    sourceCommandId: 'public',
  });
  const steer = { ...command, kind: 'input.steer' as const, id: 'steer' };
  expect(
    (await readOrdinaryCommandApplication(client, steer, { targetRunId: 'run' }))?.run,
  ).toEqual(run);
  await expect(
    readOrdinaryCommandApplication(client, steer, { targetRunId: 'other' }),
  ).rejects.toThrow();
  expect(
    await readOrdinaryCommandApplication(client, { ...command, status: 'accepted', receipt: null }),
  ).toBeNull();
});
test('foreign or forged Run facts cannot bind a public input', async () => {
  for (const patch of [
    { originStoreId: 'foreign' },
    { sessionId: 'foreign' },
    { originCommandId: 'other' },
    { id: 'other' },
  ])
    await expect(
      readOrdinaryCommandApplication({ getRun: async () => ({ ...run, ...patch }) }, command),
    ).rejects.toThrow();
});
test('retired input receipts are rejected before any lookup', async () => {
  for (const outcome of ['human_input_applied', 'human_input_observed', 'human_input_unresolved']) {
    await expect(
      readOrdinaryCommandApplication(
        {
          getRun: async () => {
            throw Error('unexpected_read');
          },
        },
        {
          ...command,
          status: outcome === 'human_input_unresolved' ? 'accepted' : 'applied',
          receipt: { outcome, runId: 'run', businessCommandId: 'other' },
        },
      ),
    ).rejects.toThrow('ordinary_command_format_unsupported');
  }
});
