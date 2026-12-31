import { expect, test } from 'bun:test';
import { rmSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { createFixedModel, type ModelEvent } from '@kite-ai/ai';
import { temporaryDirectory } from '../../../../../tests/fixtures/test-filesystem';
import { createRuntime } from '../../../src';
import { ExecutionResources, hostResourceBudget } from '../../../src/execution/resources';
import type { ResourceRequest } from '../../../src/extensions';
import { createShellJob } from '../../../src/jobs/shell';
import { createMcpLifecycle } from '../../../src/mcp';
import { openSqliteStore } from '../../../src/sqlite';

function gate() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}
const finish: ModelEvent = {
  type: 'finish',
  reason: 'stop',
  usage: { inputTokens: 1, outputTokens: 1 },
};

test.each([
  1, 99,
])('an explicit host limit retains title bounds independent of business capacity: %s', async (modelSlots) => {
  const resources = new ExecutionResources(modelSlots);
  const titles = Math.min(modelSlots, 4);
  const held = [];
  const waits = [];
  const controllers: AbortController[] = [];
  try {
    for (let i = 0; i < titles; i++)
      held.push(await resources.acquireTitleModel(new AbortController().signal));
    for (let i = 0; i < titles * 7; i++) {
      const controller = new AbortController();
      controllers.push(controller);
      waits.push(resources.acquireTitleModel(controller.signal).catch((error) => error));
    }
    expect(
      (await resources.acquireTitleModel(new AbortController().signal).catch((error) => error))
        .code,
    ).toBe('session_title_capacity_exceeded');
    const business = await resources.acquire(
      { slot: 'model' },
      { sessionId: 'business', workspaceId: 'w' },
      AbortSignal.timeout(250),
    );
    business();
    for (const controller of controllers) controller.abort(new Error('retire title waiter'));
    const results = await Promise.all(waits);
    expect(results.every((result, i) => result === controllers[i]!.signal.reason)).toBe(true);
  } finally {
    for (const controller of controllers) controller.abort();
    await Promise.all(waits);
    for (const release of held) release();
  }
  const next = await resources.acquireTitleModel(AbortSignal.timeout(250));
  next();
});

test('host CPU and memory bound default capacity while an explicit process limit wins', () => {
  const gibibyte = 1024 ** 3;
  expect(hostResourceBudget(64, 512 * 1024 ** 2)).toEqual({ process: 1, modelPreparation: 1 });
  expect(hostResourceBudget(4, 64 * gibibyte)).toEqual({ process: 2, modelPreparation: 4 });
  expect(hostResourceBudget(128, 128 * gibibyte)).toEqual({ process: 64, modelPreparation: 128 });
  expect(hostResourceBudget(128, 48.5 * gibibyte)).toEqual({ process: 48, modelPreparation: 48 });
  expect(new ExecutionResources(undefined, 3).capacity.process).toBe(3);
});

test('no default model or title queue, and cancellation still rejects both admissions', async () => {
  const resources = new ExecutionResources();
  const scope = { sessionId: 'scope', workspaceId: 'workspace' };
  const expectedCapacity = { process: hostResourceBudget().process };
  expect(resources.capacity).toEqual(expectedCapacity);
  expect(JSON.parse(JSON.stringify(resources.capacity))).toEqual(expectedCapacity);
  const signal = AbortSignal.timeout(500);
  const held: (() => void)[] = [];
  try {
    for (let index = 0; index < 40; index++) {
      held.push(await resources.acquire({ slot: 'model' }, scope, signal));
      held.push(await resources.acquireTitleModel(signal));
    }
    expect(held).toHaveLength(80);
    const reason = new Error('already cancelled');
    const aborted = AbortSignal.abort(reason);
    expect(await resources.acquire({ slot: 'model' }, scope, aborted).catch((e) => e)).toBe(reason);
    expect(await resources.acquireTitleModel(aborted).catch((e) => e)).toBe(reason);
  } finally {
    for (const release of held) release();
  }
});

test('title queue timeout retires admission without consuming a later call signal or permit', async () => {
  const resources = new ExecutionResources(1);
  const signal = new AbortController().signal;
  const held = await resources.acquireTitleModel(signal);
  try {
    const began = performance.now();
    const error = await resources.acquireTitleModel(signal).catch((error) => error);
    expect(error.code).toBe('session_title_queue_timeout');
    expect(performance.now() - began).toBeGreaterThanOrEqual(7900);
    expect(signal.aborted).toBe(false);
  } finally {
    held();
  }
  const next = await resources.acquireTitleModel(signal);
  next();
}, 10000);

test('resource capacity is a frozen total and remains unchanged while permits are held or queued', async () => {
  const resources = new ExecutionResources(3, 2);
  const scope = { sessionId: 'capacity', workspaceId: 'capacity' };
  const signal = new AbortController().signal;
  const first = await resources.acquire({ slot: 'process' }, scope, signal);
  const second = await resources.acquire({ slot: 'process' }, scope, signal);
  const waiting = new AbortController();
  const queued = resources
    .acquire({ slot: 'process' }, scope, waiting.signal)
    .catch((error: unknown) => error);
  try {
    expect(resources.capacity).toEqual({ model: 3, process: 2 });
    expect(Object.isFrozen(resources.capacity)).toBe(true);
    expect(Reflect.set(resources.capacity, 'process', 99)).toBe(false);
    expect(resources.capacity.process).toBe(2);
    waiting.abort(Error('cancel capacity fixture waiter'));
    expect(await queued).toBe(waiting.signal.reason);
    expect(resources.capacity).toEqual({ model: 3, process: 2 });
  } finally {
    waiting.abort();
    first();
    second();
  }
});
const call: ModelEvent[] = [
  { type: 'tool_call', id: 'serial-call', name: 'fixture.serial', arguments: '{}' },
  { ...finish, reason: 'tool_calls' },
];

test('ordinary serial Tool completion and cancellation preserve original cold results and ignore legacy serial keys', async () => {
  const root = temporaryDirectory('kite-serial-resource-');
  let ownedStore: Awaited<ReturnType<typeof openSqliteStore>> | undefined;
  let ownedRuntime: ReturnType<typeof createRuntime> | undefined;
  let cold: Awaited<ReturnType<typeof openSqliteStore>> | undefined;
  const manual = new AbortController();
  const permits: (() => void)[] = [];
  const pending: Promise<() => void>[] = [];
  const failures: unknown[] = [];
  try {
    const store = await openSqliteStore({ dataRoot: root, profile: 'test' });
    ownedStore = store;
    const model = createFixedModel([call, [finish], call]);
    const entered = gate();
    const body = '原完整结果🙂'.repeat(2048);
    let toolCalls = 0;
    const runtime = createRuntime({
      store,
      model,
      modelId: 'fixed',
      permissions: {
        async authorize() {
          return { allowed: true, revision: 'serial' };
        },
      },
      extensions: [
        {
          id: 'fixture',
          version: '1',
          apiMajor: 1,
          tools: [
            {
              id: 'fixture.serial',
              version: '1',
              description: 'original serial tool',
              inputSchema: { type: 'object', additionalProperties: false },
              resources: { serial: { scope: 'session', key: 'ordinary' }, slot: 'process' },
              async execute(_input, context) {
                expect(context.resourceCapacity).toBe(resources.capacity);
                expect(context.resourceCapacity).toEqual({ process: hostResourceBudget().process });
                expect(Object.isFrozen(context.resourceCapacity)).toBe(true);
                toolCalls++;
                if (toolCalls === 2) {
                  entered.release();
                  await new Promise<void>((_resolve, reject) => {
                    if (context.signal.aborted) reject(context.signal.reason);
                    else
                      context.signal.addEventListener(
                        'abort',
                        () => reject(context.signal.reason),
                        {
                          once: true,
                        },
                      );
                  });
                }
                return { outcome: 'succeeded', content: body };
              },
            },
          ],
        },
      ],
    });
    ownedRuntime = runtime;
    const resources = Reflect.get(
      Reflect.get(Reflect.get(runtime, 'execution'), 'options'),
      'resources',
    ) as ExecutionResources;

    const storeId = (await store.getMetadata()).storeId;
    await runtime.createWorkspace({
      expectedStoreId: storeId,
      id: 'w',
      rootUri: pathToFileURL(root).href,
      name: 'original',
    });
    await runtime.createSession({
      expectedStoreId: storeId,
      commandId: 'create',
      sessionId: 's',
      workspaceId: 'w',
      subjectId: 'owner',
      title: 'original',
    });
    const submit = (commandId: string, content = commandId) =>
      runtime.submitCommand({
        expectedStoreId: storeId,
        sessionId: 's',
        commandId,
        subjectId: 'owner',
        request: { kind: 'run.start', content },
      });
    await submit('complete');
    await runtime.waitForCommand('complete');
    const completed = (await store.getView('s')).executions.find((row) => row.kind === 'tool')!;
    expect(completed.status).toBe('succeeded');
    expect(completed.result).toMatchObject({ content: body });
    await submit('cancelled', 'New task: cancelled');
    await entered.promise;
    const publicCommand = (await store.getCommand('cancelled'))!;
    const receipt = publicCommand.receipt as { runId: string };
    const business = (await store.getCommand(publicCommand.id))!;
    expect(publicCommand).toMatchObject({
      status: 'applied',
      kind: 'run.start',
      receipt: { runId: receipt.runId },
    });
    expect(business).toMatchObject({
      status: 'applied',
      kind: 'run.start',
      request: { content: 'New task: cancelled' },
      originStoreId: storeId,
      sessionId: 's',
      subjectId: 'owner',
      rootWorkCommandId: 'cancelled',
      receipt: { runId: receipt.runId },
    });
    expect(await store.getRun(receipt.runId)).toMatchObject({
      originCommandId: business.id,
      sessionId: 's',
      isActive: true,
    });
    expect(
      (await store.listExecutions('s')).find(
        (execution) => execution.runId === receipt.runId && execution.kind === 'tool',
      ),
    ).toMatchObject({
      definitionId: 'fixture.serial',
      status: 'dispatching',
      authorization: { dispatched: true },
      originCommandId: business.id,
      rootWorkCommandId: 'cancelled',
    });
    await runtime.cancelCommand({
      expectedStoreId: storeId,
      sessionId: 's',
      subjectId: 'owner',
      commandId: 'cancel',
      targetCommandId: 'cancelled',
    });
    await runtime.waitForCommand('cancelled');
    expect(
      (await store.getView('s')).executions
        .filter((row) => row.kind === 'tool')
        .map((row) => row.status),
    ).toContain('outcome_unknown');

    // Exercise the same Runtime owner, without any serial coordinator.
    const scope = { sessionId: 's', workspaceId: 'w' };
    const request = {
      serial: { scope: 'runtime' as const, key: 'handoff' },
      slot: 'process' as const,
    };
    const signal = manual.signal;
    const acquire = (request: ResourceRequest, selectedSignal = signal) => {
      const task = resources
        .acquire(request, scope, AbortSignal.any([signal, selectedSignal]))
        .then((release) => {
          permits.push(release);
          return release;
        });
      pending.push(task);
      void task.catch(() => {});
      return task;
    };
    for (const keyScope of ['runtime', 'workspace', 'session'] as const) {
      const legacy = { serial: { scope: keyScope, key: 'handoff' } };
      const first = await acquire(legacy);
      const second = await acquire(legacy, AbortSignal.timeout(500));
      second();
      first();
    }
    const reason = Error('cancelled');
    expect(await acquire(request, AbortSignal.abort(reason)).catch((error) => error)).toBe(reason);
    const original = await store.getView('s');
    const metadata = await store.getMetadata();
    expect(toolCalls).toBe(2);
    expect(model.requests).toHaveLength(3);

    await runtime.close();
    cold = await openSqliteStore({ dataRoot: root, profile: 'test', mode: 'readonly' });
    expect(await cold.getMetadata()).toEqual(metadata);
    expect(await cold.getView('s')).toEqual(original);
    expect(model.requests).toHaveLength(3);
  } catch (error) {
    failures.push(error);
  } finally {
    manual.abort(Error('manual fixture cleanup'));
    await Promise.allSettled(pending);
    for (const release of permits.reverse()) release();
    for (const close of [
      () => ownedRuntime?.close(),
      () => ownedStore?.close(),
      () => cold?.close(),
    ]) {
      try {
        await close();
      } catch (error) {
        failures.push(error);
      }
    }
    if (!failures.length) rmSync(root, { recursive: true, force: true });
  }
  if (failures.length === 1) throw failures[0];
  if (failures.length) throw new AggregateError(failures, 'serial fixture cleanup failed');
});

for (const transport of ['static-stdio', 'scoped-source'] as const)
  test(`four idle ${transport} connection Job lifetimes do not starve Shell or a fifth connection in the default resource manager`, async () => {
    const lifecycle = createMcpLifecycle({
      servers:
        transport === 'static-stdio'
          ? [
              {
                id: 'owned',
                transport: {
                  type: 'stdio',
                  command: process.execPath,
                  args: [],
                  cwd: process.cwd(),
                  env: {},
                },
              },
            ]
          : [],
      ...(transport === 'scoped-source'
        ? {
            scopedSources: {
              async resolve() {
                throw Error('factory inspection must not resolve or open a transport');
              },
            },
          }
        : {}),
    });
    const job = lifecycle.extension.jobs![0]!;
    const shell = createShellJob({ cwd: process.cwd(), env: {} });
    const resources = new ExecutionResources();
    const scope = { sessionId: 'owned-session', workspaceId: 'owned-workspace' };
    const held: (() => void)[] = [];
    const controller = new AbortController();
    try {
      expect(shell.resources).toBeUndefined();
      const generic = { slot: 'process' as const };
      // Keep the permits for the complete connection lifetimes, just as ExecutionCoordinator does.
      for (let index = 0; index < 4; index++)
        held.push(await resources.acquire(job.resources, scope, controller.signal));
      const genericPermit = await resources.acquire(generic, scope, AbortSignal.timeout(250));
      genericPermit();
      const fifthConnection = await resources.acquire(
        job.resources,
        scope,
        AbortSignal.timeout(250),
      );
      fifthConnection();
      // Exhaust the host's actual process capacity while every connection stays idle.
      for (let index = 0; index < hostResourceBudget().process; index++)
        held.push(await resources.acquire(generic, scope, AbortSignal.timeout(250)));
      const cancelled = new AbortController();
      const queued = resources.acquire(generic, scope, cancelled.signal);
      cancelled.abort(Error('owned waiting Shell cancellation'));
      await expect(queued).rejects.toThrow('owned waiting Shell cancellation');
    } finally {
      controller.abort();
      for (const release of held.reverse()) release();
      await lifecycle.close();
    }
  });

test('legacy serial requests never touch a broken lock backend and the loop continues after a busy file', async () => {
  const root = temporaryDirectory('kite-unlocked-loop-');
  const store = await openSqliteStore({ dataRoot: root, profile: 'test' });
  const expectedStoreId = (await store.getMetadata()).storeId;
  const model = createFixedModel([
    call,
    [{ type: 'text_delta', text: 'File busy, no change.' }, finish],
  ]);
  let locks = 0,
    calls = 0;
  const runtime = createRuntime({
    store,
    model,
    modelId: 'fixed',
    workspaceSerialLocks: {
      async acquire() {
        locks++;
        throw Error('lock unavailable');
      },
    },
    permissions: {
      async authorize() {
        return { allowed: true, revision: 'test' };
      },
    },
    extensions: [
      {
        id: 'fixture',
        version: '1',
        apiMajor: 1,
        tools: [
          {
            id: 'fixture.serial',
            version: '1',
            description: 'File operation',
            inputSchema: { type: 'object' },
            resources: { serial: { scope: 'workspace', key: 'legacy' } },
            async execute() {
              calls++;
              return { outcome: 'failed', content: 'EBUSY' };
            },
          },
        ],
      },
    ],
  });
  try {
    const identity = { expectedStoreId, sessionId: 's', subjectId: 'owner' };
    await runtime.createWorkspace({
      expectedStoreId,
      id: 'w',
      name: 'workspace',
      rootUri: pathToFileURL(root).href,
    });
    await runtime.createSession({
      ...identity,
      workspaceId: 'w',
      commandId: 'create',
      title: 'unlocked',
    });
    await runtime.submitCommand({
      ...identity,
      commandId: 'work',
      request: { kind: 'run.start', content: 'check file' },
    });
    await runtime.waitForCommand('work');
    const view = await store.getView('s');
    expect(locks).toBe(0);
    expect(calls).toBe(1);
    expect(view.runs[0]?.status).toBe('completed');
    expect(view.executions.find((e) => e.kind === 'tool')).toMatchObject({
      status: 'failed',
      result: { content: 'EBUSY' },
    });
    expect(view.messages.at(-1)?.content).toBe('File busy, no change.');
  } finally {
    await runtime.close();
    await store.close();
    rmSync(root, { recursive: true, force: true });
  }
});
