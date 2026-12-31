import { expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { AgentClient, Interaction } from '@kite-ai/client';
import { decodeNativeRequest } from '../../electron/decode-native-request';
import { NativeCaller } from '../../electron/native-caller';
import { attachAndSelectSession } from '../native-caller/fixture';
import { memoryPrivateData } from '../private-data.fixture';

for (const scenario of ['stop', 'retry after read loss', 'answer first'] as const)
  test(`real service cancels only the exact pending approval tool: ${scenario}`, async () => {
    const { recoveryProfile, untilRecovery } = await import(
      resolve(import.meta.dir, '../../../cli/test/fixtures/recovery-profile.ts')
    );
    const fixture = await recoveryProfile();
    let host: Awaited<ReturnType<typeof fixture.launch>> | undefined;
    let caller: NativeCaller | undefined;
    try {
      host = await fixture.launch();
      const client: AgentClient = host.client;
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
      const data = memoryPrivateData();
      caller = new NativeCaller(client, () => {}, data);
      const { generation } = await attachAndSelectSession(caller, 's');
      const prepare = (commandId: string, interactionId = card.id, revision = card.revision) =>
        caller!.invoke(
          decodeNativeRequest({
            method: 'caller.prepare',
            generation,
            sessionId: 's',
            approval: { interactionId, revision },
            intent: {
              kind: 'execution.cancel',
              commandId,
              expectedStoreId: fixture.storeId,
              executionId: card.executionId,
            },
          }),
        );
      const cancel = client.cancelExecution.bind(client);
      const posts: string[] = [];
      client.cancelExecution = async (id, input, options) => {
        posts.push(input.commandId);
        expect(data.caller(input.commandId)?.phase).toBe('submitting');
        const response = await cancel(id, input, options);
        if (scenario === 'retry after read loss') throw Error('lost cancellation response');
        return response;
      };
      if (scenario === 'retry after read loss') {
        await expect(prepare('previous-card', 'stale-card')).rejects.toThrow();
        await expect(prepare('previous-revision', card.id, '99')).rejects.toThrow();
        expect(data.callers()).toEqual([]);
        await prepare('never-sent');
        const read = client.getExecution.bind(client);
        client.getExecution = async (id, options) => {
          if (id === card.executionId) throw Error('temporary preflight read failure');
          return read(id, options);
        };
        const failed = await caller.invoke({
          method: 'caller.submit',
          generation,
          commandId: 'never-sent',
        });
        client.getExecution = read;
        expect(posts).toEqual([]);
        expect(fixture.rows("SELECT id FROM command WHERE id='never-sent'")).toEqual([]);
        expect((await client.getExecution(card.executionId)).status).toBe('planned');
        expect(
          await client.getInteraction('s', card.id, {
            storeId: fixture.storeId,
            origin: 'current',
          }),
        ).toEqual(card);
        expect(failed).toMatchObject({ phase: 'rejected' });
        expect(data.caller('never-sent')?.phase).toBe('rejected');
        expect(
          await caller.invoke({ method: 'caller.lookup', generation, commandId: 'never-sent' }),
        ).toMatchObject({ phase: 'rejected' });
      }
      const prepared = await prepare('exact-pending-stop');
      expect(prepared).toMatchObject({ target: { kind: 'execution', id: card.executionId } });
      if (scenario === 'answer first') {
        const answer = await client.answerInteraction('s', card.id, {
          expectedStoreId: fixture.storeId,
          commandId: 'original-answer',
          expectedRevision: card.revision,
          answer: { kind: 'approval', decision: 'approve', optionId: 'once' },
        });
        expect(answer.status).toBe('applied');
      }
      const command = await caller.invoke({
        method: 'caller.submit',
        generation,
        commandId: 'exact-pending-stop',
      });
      if (scenario === 'answer first') {
        expect(posts).toEqual([]);
        expect(command).toMatchObject({ phase: 'rejected' });
        await untilRecovery(
          async () => (await client.getRun(fixture.run.id)).status === 'completed',
        );
        expect(readFileSync(join(fixture.workspace, 'effect'), 'utf8')).toBe(
          'ORIGINAL_EFFECT_ONCE',
        );
        expect(
          fixture.rows("SELECT state, dispatched FROM execution WHERE adapter_id='files.write'"),
        ).toEqual([{ state: 'succeeded', dispatched: 1 }]);
        expect(fixture.rows("SELECT id FROM command WHERE kind='execution.cancel'")).toEqual([]);
        return;
      }
      if (scenario === 'retry after read loss') {
        expect(command).toMatchObject({ phase: 'unknown' });
        expect(
          await caller.invoke({
            method: 'caller.lookup',
            generation,
            commandId: 'exact-pending-stop',
          }),
        ).toMatchObject({ phase: 'applied' });
      } else expect(command).toMatchObject({ phase: 'applied' });
      expect(posts).toEqual(['exact-pending-stop']);
      expect(fixture.rows("SELECT id FROM command WHERE kind='execution.cancel'")).toEqual([
        { id: 'exact-pending-stop' },
      ]);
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
