import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { appendFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createFixedModel, type ModelEvent } from '@kite-ai/ai';
import type { Extension } from '../../../src/extensions';
import { createRuntime } from '../../../src/runtime';
import { openSqliteStore } from '../../../src/sqlite';

async function until<T>(read: () => Promise<T | undefined>): Promise<T> {
  const deadline = Date.now() + 7000;
  for (;;) {
    const value = await read();
    if (value !== undefined) return value;
    if (Date.now() >= deadline) throw Error('partial_effect_precondition_timeout');
    await Bun.sleep(10);
  }
}
const finish = {
  type: 'finish',
  reason: 'stop',
  usage: { inputTokens: 1, outputTokens: 1 },
} as const satisfies ModelEvent;
const sha = (data: Buffer) => createHash('sha256').update(data).digest('hex');
const expectedBytes = Buffer.from('A|雪🪁\n', 'utf8');
const committed = 'COMMITTED EFFECT A 731';
const incomplete = 'UNCOMMITTED STEP 731';
for (const mode of [
  'service_shutdown',
  'user_stop',
  'service_shutdown_dispatched_unknown',
] as const) {
  test(`same partial model step, actual effect remains once after cold empty continuation: ${mode}`, async () => {
    const unknown = mode === 'service_shutdown_dispatched_unknown';
    const root = mkdtempSync(join(tmpdir(), 'kite-partial-effect-'));
    const path = join(root, 'effects.txt');
    const unknownPath = join(root, 'unknown.txt');
    const profile = { dataRoot: join(root, 'data'), profile: 'owned' };
    let store = await openSqliteStore(profile);
    let runtime: ReturnType<typeof createRuntime> | undefined;
    const attempts = { a: 0, b: 0 };
    const extension: Extension = {
      id: 'partial.effect.fixture',
      version: '1',
      apiMajor: 1,
      tools: [
        {
          id: 'fixture.effect_a',
          version: '1',
          description: 'Append exact test effect A',
          inputSchema: { type: 'object', additionalProperties: false },
          async execute() {
            attempts.a++;
            appendFileSync(path, expectedBytes);
            return { outcome: 'succeeded', content: committed };
          },
        },
        {
          id: 'fixture.effect_b',
          version: '1',
          description: 'Independent test effect B, either held at permission or in adapter',
          inputSchema: { type: 'object', additionalProperties: false },
          async execute(_input, context) {
            attempts.b++;
            if (unknown) {
              appendFileSync(unknownPath, 'B|effect happened\n');
              await new Promise<void>((resolve) => {
                if (context.signal.aborted) resolve();
                else context.signal.addEventListener('abort', () => resolve(), { once: true });
              });
              context.signal.throwIfAborted();
              throw Error('fixture_unexpected_unabort');
            }
            appendFileSync(path, 'B|禁止\n');
            return { outcome: 'succeeded', content: 'UNEXPECTED B EFFECT' };
          },
        },
      ],
    };
    const firstModel = createFixedModel([
      [
        { type: 'text_delta', text: incomplete },
        { type: 'tool_call', id: 'effect-A', name: 'fixture.effect_a', arguments: '{}' },
        { type: 'tool_call', id: 'undispatched-B', name: 'fixture.effect_b', arguments: '{}' },
        { ...finish, reason: 'tool_calls' },
      ],
    ]);
    const nextModel = createFixedModel([[{ type: 'text_delta', text: 'Resumed.' }, finish]]);
    const permissions = {
      authorize: async (request: { definitionId: string }) =>
        !unknown && request.definitionId === 'fixture.effect_b'
          ? {
              allowed: false as const,
              revision: 'owned',
              approval: { request: { title: 'Hold B' } },
            }
          : { allowed: true as const, revision: 'owned' },
    };
    try {
      const expectedStoreId = (await store.getMetadata()).storeId;
      const base = { expectedStoreId, sessionId: 's', subjectId: 'owner' };
      runtime = createRuntime({
        store,
        model: firstModel,
        modelId: 'fixed',
        extensions: [extension],
        permissions,
      });
      await runtime.createWorkspace({
        expectedStoreId,
        id: 'w',
        name: 'owned',
        rootUri: pathToFileURL(root).href,
      });
      await runtime.createSession({
        ...base,
        commandId: 'create',
        workspaceId: 'w',
        title: 'owned',
      });
      await runtime.submitCommand({
        ...base,
        commandId: 'original',
        request: { kind: 'run.start', content: 'Original independent effects' },
      });
      // Exact durable A and independently blocked B. No sleep-based proof.
      const before = await until(async () => {
        const rows = await store.listExecutions('s');
        const a = rows.find((r) => r.callId === 'effect-A');
        const b = rows.find((r) => r.callId === 'undispatched-B');
        const messages = await store.listMessages('s');
        const receipt = messages.find((m) => m.toolCallId === 'effect-A');
        const cards = (
          await runtime!.listInteractions({ expectedStoreId, sessionId: 's', state: 'pending' })
        ).interactions;
        if (
          a?.status === 'succeeded' &&
          b &&
          receipt &&
          (unknown
            ? b.authorization?.dispatched === true && attempts.b === 1
            : b.status === 'planned' && cards.length)
        )
          return { a, b, receipt };
        return undefined;
      });
      expect(before.a.authorization?.dispatched).toBe(true);
      expect(before.b.authorization?.dispatched === true).toBe(unknown);
      expect(before.receipt.content).toBe(committed);
      expect(firstModel.requests).toHaveLength(1);
      expect(attempts).toEqual({ a: 1, b: unknown ? 1 : 0 });
      if (unknown) expect(readFileSync(unknownPath, 'utf8')).toBe('B|effect happened\n');
      expect(readFileSync(path)).toEqual(expectedBytes);
      const beforeSha = sha(readFileSync(path));
      if (mode === 'user_stop') {
        await runtime.cancelRun({ ...base, commandId: 'stop', runId: before.a.runId! });
        await until(async () => {
          const run = await store.getRun(before.a.runId!);
          return run && !run.isActive ? run : undefined;
        });
      }
      await runtime.close();
      runtime = undefined;
      store = await openSqliteStore(profile);
      const original = (await store.getRun(before.a.runId!))!;
      expect(original).toMatchObject({
        isActive: false,
        status: 'cancelled',
        reason: mode === 'user_stop' ? 'cancel_requested' : 'service_shutdown',
      });
      const originals = await store.listMessages('s');
      const oldHuman = originals.filter((m) => m.role === 'user');
      expect(oldHuman).toHaveLength(1);
      const coldA = await store.getExecution(before.a.id);
      expect(coldA).toMatchObject({
        id: before.a.id,
        status: 'succeeded',
        attempt: before.a.attempt,
        result: before.a.result,
        resultRevision: before.a.resultRevision,
        authorization: { dispatched: true },
      });
      const coldB = await store.getExecution(before.b.id);
      expect(coldB?.authorization?.dispatched === true).toBe(unknown);
      if (unknown) expect(coldB?.status).toBe('outcome_unknown');
      runtime = createRuntime({
        store,
        model: nextModel,
        modelId: 'fixed',
        extensions: [extension],
        permissions,
      });
      const request = {
        kind: 'run.start' as const,
        content: '',
        continuation: { runId: original.id, contextSelectionId: original.contextSelectionId },
      };
      const submission = { ...base, commandId: 'continue', request };
      await runtime.submitCommand(submission);
      const applied = await runtime.waitForCommand('continue', { timeoutMs: 7000 });
      expect(applied.status).toBe('applied');
      const successor = await until(async () => {
        const run = await store.getRun((applied.receipt as { runId: string }).runId);
        return run && !run.isActive ? run : undefined;
      });
      expect(successor).toMatchObject({
        status: 'completed',
        continuedFromRunId: original.id,
        conversationTurnId: original.id,
      });
      expect((await runtime.submitCommand(submission)).receipt).toEqual(applied.receipt);
      expect(nextModel.requests).toHaveLength(1);
      expect(attempts).toEqual({ a: 1, b: unknown ? 1 : 0 });
      if (unknown) expect(readFileSync(unknownPath, 'utf8')).toBe('B|effect happened\n');
      expect(sha(readFileSync(path))).toBe(beforeSha);
      expect(readFileSync(path)).toEqual(expectedBytes);
      const afterA = await store.getExecution(before.a.id);
      const afterB = await store.getExecution(before.b.id);
      expect(afterA).toEqual(coldA);
      expect(afterA).toEqual(before.a);
      expect(afterB?.authorization?.dispatched === true).toBe(unknown);
      if (unknown) expect(afterB).toEqual(coldB);
      const after = await store.listMessages('s');
      expect(after.filter((m) => m.role === 'user')).toEqual(oldHuman);
      const next = nextModel.requests[0]!.messages;
      const calls = next.flatMap((m) => m.toolCalls?.map((c) => c.id) ?? []);
      const results = next.filter((m) => m.role === 'tool');
      const resultIds = results.map((m) => m.toolCallId);
      expect(resultIds).toEqual(calls);
      expect(new Set(calls).size).toBe(calls.length);
      expect(next.filter((m) => m.content.includes(committed))).toHaveLength(1);
      console.log(
        JSON.stringify({
          mode,
          beforeSha,
          afterSha: sha(readFileSync(path)),
          attempts,
          original: { id: original.id, status: original.status, reason: original.reason },
          successor: { id: successor.id, continuedFromRunId: successor.continuedFromRunId },
          a: {
            id: before.a.id,
            status: afterA?.status,
            dispatched: afterA?.authorization?.dispatched,
            cancelRequestedAtBefore: before.a.cancelRequestedAt,
            cancelRequestedAtAfter: afterA?.cancelRequestedAt,
          },
          b: {
            id: before.b.id,
            status: afterB?.status,
            dispatched: afterB?.authorization?.dispatched ?? false,
          },
          originalReceipts: originals
            .filter((m) => m.role === 'tool')
            .map((m) => ({ id: m.toolCallId, content: m.content })),
          next: next.map((m) => ({
            role: m.role,
            content: m.content,
            toolCalls: m.toolCalls,
            toolCallId: m.toolCallId,
          })),
          userMessages: after.filter((m) => m.role === 'user').length,
        }),
      );
      if (mode !== 'user_stop') {
        expect(calls).toEqual([]);
        expect(results).toEqual([]);
        expect(next.some((m) => m.content.includes(incomplete))).toBe(false);
        expect(originals.filter((m) => m.role === 'tool').map((m) => m.toolCallId)).toEqual(
          unknown ? ['effect-A', 'undispatched-B'] : ['effect-A'],
        );
        if (unknown)
          expect(
            next.some(
              (m) =>
                m.content.includes('outcome_unknown') && m.content.includes('fixture.effect_b'),
            ),
          ).toBe(true);
      } else {
        expect(calls).toEqual(['effect-A', 'undispatched-B']);
        expect(results[0]?.content).toBe(committed);
        expect(results[1]?.content).toContain('用户停止了上一轮，此工具未执行');
      }
    } finally {
      await runtime?.close();
      await store.close();
      rmSync(root, { recursive: true, force: true });
    }
  }, 20000);
}
