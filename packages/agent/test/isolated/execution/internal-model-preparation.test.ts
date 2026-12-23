import { expect, test } from 'bun:test';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createFixedModel, type ModelAdapter } from '@kite-ai/ai';
import { type AgentRuntime, createRuntime } from '../../../src';
import { openSqliteStore } from '../../../src/sqlite';
import type { Store } from '../../../src/storage/port';

const finish = {
  type: 'finish',
  reason: 'stop',
  usage: { inputTokens: 1, outputTokens: 1 },
} as const;
async function fixture(
  checker: ModelAdapter,
  options: {
    cancelAtDispatchRead?: boolean;
    requireApproval?: boolean;
    perRunDispose?(): Promise<void>;
    plannedCommandRead?: { entered(): void; released: Promise<void> };
  } = {},
) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-internal-model-preparation-')));
  const profile = { dataRoot: join(root, 'data'), profile: 'new' };
  const store = await openSqliteStore(profile);
  let effects = 0;
  const model = createFixedModel([
    [
      { type: 'tool_call', id: 'effect', name: 'fixture.effect', arguments: '{"value":"exact"}' },
      { ...finish, reason: 'tool_calls' },
    ],
    [finish],
  ]);
  let runtime!: AgentRuntime;
  let cancelledAtDispatchRead = false;
  let heldPlannedCommand = false;
  const runtimeStore = new Proxy(store, {
    get(target, key) {
      if (key === 'getCommand')
        return async (...args: Parameters<Store['getCommand']>) => {
          const command = await target.getCommand(...args);
          if (
            options.plannedCommandRead &&
            !heldPlannedCommand &&
            command?.kind === 'authorization.check'
          ) {
            const execution = (await target.listExecutions(command.sessionId)).find(
              (item) => item.originCommandId === command.id,
            );
            if (execution?.status === 'planned') {
              heldPlannedCommand = true;
              options.plannedCommandRead.entered();
              await options.plannedCommandRead.released;
            }
          }

          if (
            options.cancelAtDispatchRead &&
            !cancelledAtDispatchRead &&
            command?.kind === 'authorization.check'
          ) {
            const execution = (await target.listExecutions(command.sessionId)).find(
              (item) => item.originCommandId === command.id,
            );
            if (execution?.status === 'dispatching') {
              cancelledAtDispatchRead = true;
              await runtime.cancelCommand({
                expectedStoreId: command.originStoreId,
                sessionId: command.sessionId,
                subjectId: command.subjectId,
                commandId: 'cancel-after-check-dispatch',
                targetCommandId: 'work',
              });
            }
          }
          return command;
        };
      const value = Reflect.get(target, key);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  runtime = createRuntime({
    store: runtimeStore,
    model,
    modelId: 'fixture-model',
    ...(options.perRunDispose
      ? {
          resolveRunConfiguration: async () => ({
            model,
            modelId: 'fixture-model',
            toolIds: ['fixture.effect'],
            snapshot: null,
            dispose: options.perRunDispose,
          }),
        }
      : {}),
    modelConcurrency: 1,
    authorizationCheck: { id: 'checker', version: '1', modelId: 'check-model', model: checker },
    permissions: {
      async authorize(request) {
        return request.definitionId === 'fixture.effect'
          ? {
              allowed: false,
              revision: 'policy',
              check: {
                request: { task: 'exact operation', input: request.input },
                ...(options.requireApproval ? { requireApproval: true } : {}),
              },
            }
          : { allowed: true, revision: 'policy' };
      },
    },
    extensions: [
      {
        id: 'fixture',
        version: '1',
        apiMajor: 1,
        tools: [
          {
            id: 'fixture.effect',
            version: '1',
            description: 'Bound effect',
            inputSchema: { type: 'object' },
            async execute() {
              effects++;
              return { outcome: 'succeeded', content: 'effect complete' };
            },
          },
        ],
      },
    ],
  });
  const expectedStoreId = (await store.getMetadata()).storeId;
  const base = { expectedStoreId, sessionId: 'session', subjectId: 'owner' };
  await runtime.createWorkspace({
    expectedStoreId,
    id: 'workspace',
    name: 'fixture',
    rootUri: pathToFileURL(root).href,
  });
  await runtime.createSession({
    ...base,
    commandId: 'create',
    workspaceId: 'workspace',
    title: 'fixture',
  });
  await runtime.submitCommand({
    ...base,
    commandId: 'work',
    request: { kind: 'run.start', content: 'perform the exact effect' },
  });
  return {
    store,
    profile,
    runtime,
    model,
    base,
    effects: () => effects,
    cancelledAtDispatchRead: () => cancelledAtDispatchRead,
    async close() {
      await runtime.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}
for (const requireApproval of [false, true])
  test(`retired metadata hook remains unused without inventing a human fallback (independent approval: ${requireApproval})`, async () => {
    let calls = 0;
    const f = await fixture(
      {
        describeRequest() {
          calls++;
          throw new Error('fixture metadata unavailable');
        },
        async *stream() {
          calls++;
          yield finish;
        },
      },
      { requireApproval },
    );
    try {
      await f.runtime.waitForCommand('work');
      const executions = await f.store.listExecutions('session');
      const checks = executions.filter((e) => e.kind === 'model' && e.runId === null);
      expect(checks).toHaveLength(0);
      expect(calls).toBe(0);
      expect(f.effects()).toBe(0);
      const tool = executions.find((item) => item.callId === 'effect')!;
      expect(tool.status).toBe('failed');
      expect(tool.authorization?.check).toBeUndefined();
      expect((await f.store.getExecution(tool.id))?.result).toMatchObject({
        details: { reason: 'authorization_check_unavailable' },
      });
      expect((await f.runtime.listInteractions(f.base)).interactions).toHaveLength(0);
      expect(f.model.requests).toHaveLength(2);
    } finally {
      await f.close();
    }
  });
test('no internal approval preparation holds a configuration lease after completion', async () => {
  let disposed = 0;
  let entered = 0;
  const f = await fixture(
    {
      async *stream() {
        entered++;
        yield finish;
      },
    },
    {
      cancelAtDispatchRead: true,
      plannedCommandRead: {
        entered() {
          entered++;
        },
        released: Promise.resolve(),
      },
      async perRunDispose() {
        disposed++;
      },
    },
  );
  try {
    await f.runtime.waitForCommand('work');
    expect(f.cancelledAtDispatchRead()).toBe(false);
    expect(f.effects()).toBe(0);
  } finally {
    await f.close();
  }
  expect(disposed).toBe(1);
  expect(entered).toBe(0);
});
