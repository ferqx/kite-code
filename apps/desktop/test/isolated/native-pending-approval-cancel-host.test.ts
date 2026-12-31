import { expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Interaction } from '@kite-ai/client';
import { NativeCaller } from '../../electron/native-caller';
import { attachAndSelectSession } from '../native-caller/fixture';
import { memoryPrivateData } from '../private-data.fixture';

test('real service cancels the exact pending approval tool without answering it or stopping the Run', async () => {
  const { recoveryProfile, untilRecovery } = await import(
    resolve(import.meta.dir, '../../../cli/test/fixtures/recovery-profile.ts')
  );
  const fixture = await recoveryProfile();
  let host: Awaited<ReturnType<typeof fixture.launch>> | undefined;
  let caller: NativeCaller | undefined;
  try {
    host = await fixture.launch();
    const client = host.client;
    await client.resumeRun('s', {
      kind: 'run.resume',
      expectedStoreId: fixture.storeId,
      commandId: 'resume-for-cancel',
      runId: fixture.run.id,
    });
    await untilRecovery(async () => {
      const run = await client.getRun(fixture.run.id);
      if (!run.isActive || run.status !== 'waiting_interaction') return false;
      return (
        await client.listInteractions('s', { storeId: fixture.storeId, state: 'pending' })
      ).interactions.some((card: Interaction) => card.executionId === fixture.card.executionId);
    });
    const card = (
      await client.listInteractions('s', {
        storeId: fixture.storeId,
        state: 'pending',
      })
    ).interactions.find((entry: Interaction) => entry.executionId === fixture.card.executionId)!;
    expect(card).toBeDefined();
    caller = new NativeCaller(client, () => {}, memoryPrivateData());
    const { generation } = await attachAndSelectSession(caller, 's');
    const prepared = await caller.invoke({
      method: 'caller.prepare',
      generation,
      sessionId: 's',
      intent: {
        kind: 'execution.cancel',
        commandId: 'exact-pending-stop',
        expectedStoreId: fixture.storeId,
        executionId: card.executionId,
      },
    });
    expect(prepared).toMatchObject({ target: { kind: 'execution', id: card.executionId } });
    const command = await caller.invoke({
      method: 'caller.submit',
      generation,
      commandId: 'exact-pending-stop',
    });
    expect(command).toMatchObject({ phase: 'applied' });
    await untilRecovery(
      async () => (await client.getExecution(card.executionId)).status === 'cancelled',
    );
    const result = await client.getInteraction('s', card.id, {
      storeId: fixture.storeId,
      origin: 'current',
    });
    expect(result.state).toBe('cancelled');
    expect(result.answer).toBeNull();
    expect(existsSync(join(fixture.workspace, 'effect'))).toBe(false);
    expect(
      fixture.rows("SELECT cancel_requested FROM run WHERE id='" + fixture.run.id + "'"),
    ).toEqual([{ cancel_requested: 0 }]);
    await expect(
      caller.invoke({
        method: 'caller.prepare',
        generation,
        sessionId: 's',
        intent: {
          kind: 'execution.cancel',
          commandId: 'late-approval-stop',
          expectedStoreId: fixture.storeId,
          executionId: card.executionId,
        },
      }),
    ).rejects.toThrow();
  } finally {
    await caller?.close().catch(() => {});
    await host?.close().catch(() => {});
    fixture.close();
  }
}, 120000);
