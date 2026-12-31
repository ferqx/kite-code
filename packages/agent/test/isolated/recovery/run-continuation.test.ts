import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { ModelRequest } from '@kite-ai/ai';
import { createRuntime } from '../../../src/runtime';
import { openSqliteStore } from '../../../src/sqlite';

async function until<T>(read: () => Promise<T | undefined>) {
  const deadline = Date.now() + 10_000;
  for (;;) {
    const value = await read();
    if (value !== undefined) return value;
    if (Date.now() >= deadline) throw new Error('continuation_test_deadline');
    await Bun.sleep(10);
  }
}

for (const terminal of ['user_stop', 'service_shutdown', 'interrupted'] as const) {
  test(`empty continuation targets the stopped task without a new human message: ${terminal}`, async () => {
    const directory = mkdtempSync(join(tmpdir(), 'kite-continue-'));
    const profile = { dataRoot: directory, profile: 'owned' };
    let store = await openSqliteStore(profile);
    let runtime: ReturnType<typeof createRuntime> | undefined;
    const requests: ModelRequest[] = [];
    try {
      const expectedStoreId = (await store.getMetadata()).storeId;
      const base = { expectedStoreId, sessionId: 's', subjectId: 'owner' };
      await store.createWorkspace({
        expectedStoreId,
        id: 'w',
        name: 'w',
        rootUri: pathToFileURL(directory).href,
      });
      await store.createSession({ ...base, commandId: 'create', workspaceId: 'w', title: 's' });
      const input = {
        ...base,
        commandId: 'original',
        request: { kind: 'run.start' as const, content: 'Original task 雪🙂' },
      };
      let original: NonNullable<Awaited<ReturnType<typeof store.getRun>>>;
      if (terminal === 'user_stop') {
        let started = false;
        runtime = createRuntime({
          store,
          modelId: 'fixed',
          permissions: { authorize: async () => ({ allowed: true, revision: '1' }) },
          model: {
            async *stream(_request, { signal }) {
              started = true;
              await new Promise<void>((resolve) => {
                if (signal.aborted) resolve();
                else signal.addEventListener('abort', () => resolve(), { once: true });
              });
              signal.throwIfAborted();
              yield { type: 'finish', reason: 'stop', usage: { inputTokens: 1, outputTokens: 1 } };
            },
          },
        });
        await runtime.submitCommand(input);
        await until(async () => (started ? true : undefined));
        const active = (await store.getView('s')).runs.find((r) => r.isActive)!;
        await runtime.cancelRun({ ...base, commandId: 'stop', runId: active.id });
        original = await until(async () => {
          const run = await store.getRun(active.id);
          return run && !run.isActive ? run : undefined;
        });
        expect(original).toMatchObject({ status: 'cancelled', reason: 'cancel_requested' });
      } else {
        await store.acceptCommand(input);
        const owner = (await store.acquireSessionOwner('s', 'fixture'))!;
        const active = await store.startRun({
          expectedStoreId,
          owner,
          commandId: 'original',
          configuration: {},
        });
        original = await store.finishRun({
          expectedStoreId,
          owner,
          runId: active.id,
          requirements: [],
          status: terminal === 'interrupted' ? 'interrupted' : 'cancelled',
          reason: terminal === 'interrupted' ? 'owner_lost' : 'service_shutdown',
        });
        await store.releaseSessionOwner(owner);
      }
      const oldMessages = await store.listMessages('s');
      const oldExecutions = (await store.getView('s')).executions;
      if (runtime) {
        await runtime.close();
        runtime = undefined;
      } else await store.close();
      store = await openSqliteStore(profile);
      runtime = createRuntime({
        store,
        modelId: 'fixed',
        permissions: { authorize: async () => ({ allowed: true, revision: '1' }) },
        model: {
          async *stream(request) {
            requests.push(structuredClone(request));
            yield { type: 'text_delta', text: 'Resumed work finished' };
            yield { type: 'finish', reason: 'stop', usage: { inputTokens: 1, outputTokens: 1 } };
          },
        },
      });
      const continuation = { runId: original.id, contextSelectionId: original.contextSelectionId };
      const request = { kind: 'run.start' as const, content: '', continuation };
      for (const [commandId, invalid, errorCode] of [
        [
          'wrong-context',
          { ...request, continuation: { ...continuation, contextSelectionId: 'wrong' } },
          'context_selection_changed',
        ],
        ['not-empty', { ...request, content: 'not a continuation' }, 'invalid_input_request'],
        ['empty-attachment', { ...request, images: [] }, 'invalid_input_request'],
      ] as const) {
        const rejected = await runtime.submitCommand({ ...base, commandId, request: invalid }).then(
          () => 'unexpected_success',
          (error: unknown) => (error as { code?: string }).code,
        );
        expect(rejected).toBe(errorCode);
      }
      const submission = { ...base, commandId: 'continue', request };
      await runtime.submitCommand(submission);
      const applied = await runtime.waitForCommand('continue');
      expect(applied.status).toBe('applied');
      const runId = (applied.receipt as { runId: string }).runId;
      const completed = await until(async () => {
        const run = await store.getRun(runId);
        return run && !run.isActive ? run : undefined;
      });
      expect(completed).toMatchObject({
        continuedFromRunId: original.id,
        conversationTurnId: original.id,
        status: 'completed',
      });
      expect(BigInt(completed.rootWorkSeq)).toBeGreaterThan(BigInt(original.rootWorkSeq));
      expect(requests).toHaveLength(1);
      expect(
        requests[0]!.messages.find((message) => message.sourceIds?.includes('original'))?.content,
      ).toContain('Original task 雪🙂');
      expect(
        requests[0]!.messages.filter((message) => message.sourceIds?.includes('continue')),
      ).toHaveLength(0);
      expect((await store.listMessages('s')).filter((message) => message.role === 'user')).toEqual(
        oldMessages.filter((message) => message.role === 'user'),
      );
      expect(
        (await store.listMessages('s')).filter((message) => message.runId === original.id),
      ).toEqual(oldMessages.filter((message) => message.runId === original.id));
      expect(
        (await store.getView('s')).executions.filter(
          (execution) => execution.runId === original.id,
        ),
      ).toEqual(oldExecutions);
      expect((await runtime.submitCommand(submission)).receipt).toEqual(applied.receipt);
      const duplicate = await runtime
        .submitCommand({ ...submission, commandId: 'double-click' })
        .then(
          () => 'unexpected_success',
          (error: unknown) => (error as { code?: string }).code,
        );
      expect(duplicate).toBe('input_target_changed');
      expect(requests).toHaveLength(1);
    } finally {
      await runtime?.close();
      await store.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });
}
