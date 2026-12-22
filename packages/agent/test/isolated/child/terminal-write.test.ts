import { expect, test } from 'bun:test';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createFixedModel, type ModelEvent } from '@kite-ai/ai';
import { createRuntime } from '../../../src';
import type { OperationRef, ToolDefinition } from '../../../src/extensions';
import { canonicalJson } from '../../../src/json';
import { openSqliteStore } from '../../../src/sqlite';
import type { FinishExecutionInput, Store } from '../../../src/storage/port';
import {
  markStorageRequestSettled,
  markStorageTransactionUnconfirmed,
} from '../../../src/storage/transaction-state';
import { AgentError, type Json } from '../../../src/storage/types';

const finish: ModelEvent = {
  type: 'finish',
  reason: 'stop',
  usage: { inputTokens: 1, outputTokens: 1 },
};
const call = (name: string): ModelEvent[] => [
  { type: 'tool_call', id: crypto.randomUUID(), name, arguments: '{}' },
  { ...finish, reason: 'tool_calls' },
];
async function until(read: () => Promise<boolean>, label: string) {
  const deadline = Date.now() + 5000;
  while (!(await read())) {
    if (Date.now() >= deadline) throw Error(`child_terminal_write_fixture_timeout:${label}`);
    await Bun.sleep(5);
  }
}

for (const fault of [
  'rolled_back_busy',
  'lost_ack',
  'ambiguous_busy',
  'exhausted_busy',
  'true_unknown',
  'divergent_terminal',
] as const) {
  test(`exact child terminal settlement: ${fault}`, async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-child-terminal-write-')));
    const profile = { dataRoot: join(root, 'data'), profile: 'fixture' };
    const store = await openSqliteStore(profile);
    const expectedStoreId = (await store.getMetadata()).storeId;
    const identity = { expectedStoreId, sessionId: 'root', subjectId: 'owner' };
    const beforeCursor = (await store.getMetadata()).lastChangeCursor;
    let ref: OperationRef | undefined;
    let childEntered = false;
    let starts = 0;
    let request: FinishExecutionInput | undefined;
    const writes: string[] = [];
    const finishExecution: Store['finishExecution'] = async (input) => {
      if (input.executionId !== ref?.executionId) return store.finishExecution(input);
      writes.push(canonicalJson(input as unknown as Json));
      request = input;
      if (fault === 'exhausted_busy')
        throw markStorageRequestSettled(new AgentError('SQLITE_BUSY_TIMEOUT'));
      if (writes.length === 1) {
        if (fault === 'rolled_back_busy')
          throw markStorageRequestSettled(new AgentError('SQLITE_BUSY_SNAPSHOT'));
        if (fault === 'ambiguous_busy')
          throw markStorageTransactionUnconfirmed(new AgentError('SQLITE_BUSY'));
        if (fault === 'lost_ack' || fault === 'divergent_terminal') {
          await store.finishExecution(input);
          throw new AgentError('worker_unavailable');
        }
      }
      return store.finishExecution(input);
    };
    const faultingStore = new Proxy(store, {
      get(target, property) {
        return property === 'finishExecution' ? finishExecution : Reflect.get(target, property);
      },
    });
    const parent = createFixedModel([call('fixture.delegate'), [finish]]);
    const child = createFixedModel([call('fixture.hold'), [finish]]);
    const tools: ToolDefinition[] = [
      {
        id: 'fixture.delegate',
        version: '1',
        description: 'Delegate and cancel exactly one active child',
        inputSchema: { type: 'object', additionalProperties: false },
        async execute(_input, context) {
          ref = await context.operations.ensure({
            key: 'single-child',
            request: {
              kind: 'agent',
              configurationId: 'general',
              input: { content: 'one harmless controlled wait' },
            },
          });
          await until(async () => childEntered, 'child-entered');
          const run = (await store.getView(ref.childSessionId!)).runs.find(
            (item) => item.isActive,
          )!;
          await context.operations.interruptAgent!(ref, {
            commandId: 'cancel-exact-child',
            targetRunId: run.id,
          });
          return { outcome: 'succeeded', content: 'exact interrupt requested' };
        },
      },
      {
        id: 'fixture.hold',
        version: '1',
        description: 'Hold a controlled test Tool until the original scoped cancellation',
        inputSchema: { type: 'object', additionalProperties: false },
        async execute(_input, context) {
          starts++;
          childEntered = true;
          await new Promise<void>((resolve) => {
            if (context.signal.aborted) resolve();
            else context.signal.addEventListener('abort', () => resolve(), { once: true });
          });
          return fault === 'true_unknown' || fault === 'divergent_terminal'
            ? { outcome: 'outcome_unknown', content: 'synthetic uncertain effect' }
            : { outcome: 'cancelled', content: 'known stopped test observation' };
        },
      },
    ];
    const runtime = createRuntime({
      store: faultingStore,
      model: parent,
      modelId: 'root',
      modelConcurrency: 2,
      maxConcurrentSubagents: 1,
      permissions: { authorize: async () => ({ allowed: true, revision: 'fixture' }) },
      extensions: [{ id: 'fixture', version: '1', apiMajor: 1, tools }],
      childConfigurations: [
        {
          id: 'general',
          version: '1',
          model: child,
          modelId: 'general',
          toolIds: ['fixture.hold'],
          snapshot: { roleId: 'general' },
        },
      ],
    });
    try {
      await runtime.createWorkspace({
        expectedStoreId,
        id: 'w',
        name: 'isolated',
        rootUri: pathToFileURL(root).href,
      });
      await runtime.createSession({
        ...identity,
        commandId: 'create',
        workspaceId: 'w',
        title: 'root',
      });
      await runtime.submitCommand({
        ...identity,
        commandId: 'work',
        request: { kind: 'run.start', content: 'verify cancellation settlement' },
      });
      await runtime.waitForCommand('work', { timeoutMs: 5000 });
      const unknown = fault === 'true_unknown' || fault === 'divergent_terminal';
      const expected = unknown ? 'outcome_unknown' : 'cancelled';
      const writeCount = fault === 'exhausted_busy' ? 3 : fault === 'rolled_back_busy' ? 2 : 1;
      if (fault === 'ambiguous_busy' || fault === 'exhausted_busy') {
        await until(async () => writes.length >= writeCount, 'unsettled-final-attempt');
        // The execution remains unresolved. The original Store request might
        // still be live, so neither retry nor a terminal claim is legal.
        await Bun.sleep(100);
        expect(writes).toHaveLength(writeCount);
        expect(await store.getExecution(ref!.executionId!)).toMatchObject({
          status: 'running',
          resultRevision: '0',
        });
        // Test-only cleanup on the disposable Store: this injected fault
        // never sent a request, so release the verified original work.
        await store.finishExecution(request!);
      }
      await until(
        async () => (await store.getExecution(ref!.executionId!))?.status === expected,
        'carrier-terminal',
      );
      const carrier = (await store.getExecution(ref!.executionId!))!;
      expect(carrier).toMatchObject({ status: expected, resultRevision: '1' });
      const childRun = (await store.getView(ref!.childSessionId!)).runs[0]!;
      expect(childRun.status).toBe('cancelled');
      if (unknown)
        expect(carrier.result).toMatchObject({
          outcome: 'outcome_unknown',
          details: { childSettlement: 'attached_effect_unknown' },
        });
      expect(starts).toBe(1);
      expect(child.requests).toHaveLength(1);
      expect(parent.requests).toHaveLength(2);
      expect(writes).toHaveLength(writeCount);
      expect(new Set(writes).size).toBe(1);
      const { events } = await store.getChanges({
        after: beforeCursor,
        sessionIds: ['root'],
        limit: 500,
      });
      expect(
        events.filter(
          ({ type, objectId }) => type === 'execution.finished' && objectId === carrier.id,
        ),
      ).toHaveLength(1);
    } finally {
      await runtime.close();
      rmSync(root, { recursive: true, force: true });
    }
  }, 15000);
}
