import { expect, test } from 'bun:test';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createFixedModel, type ModelEvent } from '@kite-ai/ai';
import {
  removeTemporaryDirectory,
  temporaryDirectory,
} from '../../../../../../tests/fixtures/test-filesystem';
import { createRuntime } from '../../../../src';
import { createArtifactStore } from '../../../../src/artifacts';
import type { JobDefinition } from '../../../../src/extensions';
import { createTaskExtension } from '../../../../src/extensions/task';
import { openSqliteStore } from '../../../../src/sqlite';
import { createShellExtension } from '../../../../src/tools/shell';

const finish: ModelEvent = {
  type: 'finish',
  reason: 'stop',
  usage: { inputTokens: 1, outputTokens: 1 },
};

function batch(...calls: [string, Record<string, string | number | boolean>][]): ModelEvent[] {
  return [
    ...calls.map(([name, input]) => ({
      type: 'tool_call' as const,
      id: crypto.randomUUID(),
      name,
      arguments: JSON.stringify(input),
    })),
    { type: 'finish', reason: 'tool_calls', usage: { inputTokens: 1, outputTokens: 1 } },
  ];
}

function shellCalls(
  agent: string,
  count = 5,
): [string, Record<string, string | number | boolean>][] {
  return Array.from({ length: count }, (_, index) => [
    'exec_command',
    { cmd: `${agent}-${index + 1}`, background: true, wait_ms: 0 },
  ]);
}

async function until<T>(description: string, read: () => Promise<T | undefined>): Promise<T> {
  const deadline = performance.now() + 15000;
  for (;;) {
    const result = await read();
    if (result !== undefined) return result;
    if (performance.now() >= deadline) throw Error(description);
    await Bun.sleep(15);
  }
}

test('each root and sibling child Agent has four independent built-in Shell permits', async () => {
  const directory = temporaryDirectory('kite-shell-slots-');
  const profile = { dataRoot: join(directory, 'data'), profile: 'test' };
  const store = await openSqliteStore(profile);
  const held = new Map<string, ReturnType<typeof Promise.withResolvers<void>>>();
  const started = new Set<string>();
  const disposing = new Set<string>();
  const disposed = new Set<string>();
  const cleanupGates = new Map<string, ReturnType<typeof Promise.withResolvers<void>>>();
  const genericGate = Promise.withResolvers<void>();
  let closing = false;
  const shell: JobDefinition = {
    id: 'shell.command',
    version: '1',
    description: 'Controlled Shell observation',
    inputSchema: { type: 'object' },
    resources: { slot: 'process' },
    async start(_input, context) {
      started.add(context.executionId);
      const gate = Promise.withResolvers<void>();
      held.set(context.executionId, gate);
      if (closing) gate.resolve();
      return { reference: { executionId: context.executionId } };
    },
    async *observe(handle) {
      const id = (handle.reference as { executionId: string }).executionId;
      await held.get(id)!.promise;
      yield {
        type: 'terminal',
        supervision: 'ended',
        result: { outcome: 'succeeded', content: id },
      };
    },
    async cancel(handle) {
      held.get((handle.reference as { executionId: string }).executionId)?.resolve();
      return { status: 'stopped' };
    },
    async dispose(handle) {
      const id = (handle.reference as { executionId: string }).executionId;
      disposing.add(id);
      await cleanupGates.get(id)?.promise;
      disposed.add(id);
    },
  };
  const runtime = createRuntime({
    store,
    artifacts: createArtifactStore({ profile, store }),
    processConcurrency: 1,
    permissions: {
      toolDispatchOrder: 'model',
      async authorize() {
        return { allowed: true, revision: 'owned-fixture' };
      },
    },
    extensions: [
      createShellExtension({ job: shell }),
      createTaskExtension({
        roles: [{ id: 'worker', configurationId: 'child', description: 'Inspect one fixture' }],
      }),
      {
        id: 'fixture',
        version: '1',
        apiMajor: 1,
        tools: [
          {
            id: 'fixture.process',
            version: '1',
            description: 'Exercise the generic process pool',
            inputSchema: {
              type: 'object',
              properties: { hold: { type: 'boolean' } },
              additionalProperties: false,
            },
            resources: { slot: 'process' },
            async execute(input) {
              if ((input as { hold?: boolean }).hold) await genericGate.promise;
              return { outcome: 'succeeded', content: 'generic process ran' };
            },
          },
        ],
      },
    ],
    childConfigurations: [
      {
        id: 'child',
        version: '1',
        modelId: 'child-model',
        snapshot: {},
        model: {
          async *stream(request) {
            if (!request.messages.some(({ role }) => role === 'tool'))
              yield* batch(...shellCalls('child'), ['fixture.process', {}]);
            else yield finish;
          },
        },
        toolIds: ['shell.execute', 'fixture.process'],
      },
    ],
    async resolveRunConfiguration({ session, command }) {
      const response =
        session.id === 'generic-holder'
          ? batch(['fixture.process', { hold: true }])
          : session.id === 'root-one'
            ? batch(
                ['spawn_agent', { task_name: 'Shell child one', message: 'Run the fixture.' }],
                ['spawn_agent', { task_name: 'Shell child two', message: 'Run the fixture.' }],
                ...shellCalls(session.id),
              )
            : command.id === 'next-root-two'
              ? batch(...shellCalls('next-root-two', 1))
              : batch(...shellCalls(session.id, 4));
      return {
        model: createFixedModel([response, [finish], [finish]]),
        modelId: 'root-model',
        snapshot: {},
      };
    },
  });
  const expectedStoreId = (await store.getMetadata()).storeId;
  const scope = (sessionId: string) => ({ expectedStoreId, sessionId, subjectId: 'owner' });
  const jobs = async (id: string) =>
    (await store.listExecutions(id)).filter(({ definitionId }) => definitionId === 'shell.command');
  const generic = async (id: string) =>
    (await store.listExecutions(id)).find(({ definitionId }) => definitionId === 'fixture.process');
  try {
    await runtime.createWorkspace({
      expectedStoreId,
      id: 'w',
      name: 'fixture',
      rootUri: pathToFileURL(directory).href,
    });
    for (const id of ['generic-holder', 'root-one', 'root-two'])
      await runtime.createSession({
        ...scope(id),
        commandId: `create-${id}`,
        workspaceId: 'w',
        title: id,
      });
    const submit = (id: string, commandId = `work-${id}`) =>
      runtime.submitCommand({
        ...scope(id),
        commandId,
        request: { kind: 'run.start', content: 'Run the Shell fixture.' },
      });
    await submit('generic-holder');
    await until('generic process holds its only permit', async () => {
      const row = await generic('generic-holder');
      if (row && ['failed', 'succeeded'].includes(row.status))
        throw Error(`generic process finished unexpectedly: ${row.status}`);
      return row?.status === 'dispatching' ? row : undefined;
    });
    await Promise.all([submit('root-one'), submit('root-two')]);
    await runtime.waitForCommand('work-root-two', { timeoutMs: 15000 });
    await submit('root-two', 'next-root-two');
    const [childOne, childTwo] = await until(
      'same parent creates two distinct children',
      async () => {
        const carriers = await store.listExecutions('root-one');
        const [first, second, ...others] = new Set(
          carriers.flatMap(({ childSessionId }) => childSessionId ?? []),
        );
        return first && second && !others.length ? ([first, second] as const) : undefined;
      },
    );
    const sessions = ['root-one', 'root-two', childOne, childTwo];
    const [rootOneJobs, rootTwoJobs, childOneJobs, childTwoJobs] = await until(
      'all four Agents hold four Shell Jobs and queue their fifth',
      async () => {
        const groups = await Promise.all([
          jobs('root-one'),
          jobs('root-two'),
          jobs(childOne),
          jobs(childTwo),
        ]);
        return groups.every(
          (rows) =>
            rows.length === 5 &&
            rows.filter(({ status }) => status === 'running').length === 4 &&
            rows.filter(({ status }) => status === 'planned').length === 1,
        )
          ? groups
          : undefined;
      },
    );
    expect(started.size).toBe(16);
    expect((await store.getSession(childOne))?.parentSessionId).toBe('root-one');
    expect((await store.getSession(childTwo))?.parentSessionId).toBe('root-one');
    await until('both child generic tools still await the one generic permit', async () => {
      const tools = await Promise.all([generic(childOne), generic(childTwo)]);
      return tools.every((tool) => tool?.status === 'planned') ? tools : undefined;
    });
    expect((await generic('generic-holder'))?.status).toBe('dispatching');

    const activeRoot = rootOneJobs.find(({ status }) => status === 'running')!;
    const queuedRoot = rootOneJobs.find(({ status }) => status === 'planned')!;
    const queuedRootTwo = rootTwoJobs.find(({ status }) => status === 'planned')!;
    const queuedChild = childOneJobs.find(({ status }) => status === 'planned')!;
    const queuedSibling = childTwoJobs.find(({ status }) => status === 'planned')!;
    const queued = [queuedRoot, queuedRootTwo, queuedChild, queuedSibling];
    expect(queued.every(({ id }) => !started.has(id))).toBe(true);
    expect(queuedRootTwo.rootWorkCommandId).toBe('next-root-two');
    expect(
      rootTwoJobs.filter(
        ({ status, rootWorkCommandId }) =>
          status === 'running' && rootWorkCommandId === 'work-root-two',
      ),
    ).toHaveLength(4);
    const cleanup = Promise.withResolvers<void>();
    cleanupGates.set(activeRoot.id, cleanup);
    held.get(activeRoot.id)!.resolve();
    await until('finished root Job is still disposing its original handle', async () =>
      disposing.has(activeRoot.id) ? true : undefined,
    );
    expect((await store.getExecution(activeRoot.id))?.status).toBe('succeeded');
    expect(disposed.has(activeRoot.id)).toBe(false);
    expect((await store.getExecution(queuedRoot.id))?.status).toBe('planned');
    expect(started.has(queuedRoot.id)).toBe(false);
    cleanup.resolve();
    await until('fifth Job starts in its own Agent after confirmed disposal', async () => {
      const row = await store.getExecution(queuedRoot.id);
      return row?.status === 'running' && disposed.has(activeRoot.id) ? row : undefined;
    });

    await runtime.cancelExecution({
      ...scope(queuedChild.sessionId),
      commandId: 'cancel-queued-child',
      executionId: queuedChild.id,
    });
    await until('queued child stops before dispatch', async () => {
      const row = await store.getExecution(queuedChild.id);
      return row?.status === 'cancelled' ? row : undefined;
    });
    expect(started.has(queuedChild.id)).toBe(false);
    const finalGroups = await Promise.all(sessions.map(jobs));
    expect(finalGroups.map((rows) => rows.map(({ status }) => status).sort())).toEqual([
      ['running', 'running', 'running', 'running', 'succeeded'],
      ['planned', 'running', 'running', 'running', 'running'],
      ['cancelled', 'running', 'running', 'running', 'running'],
      ['planned', 'running', 'running', 'running', 'running'],
    ]);
    expect((await generic('generic-holder'))?.status).toBe('dispatching');
  } finally {
    // Close may admit a previously queued Job while cancelling the original holders.
    closing = true;
    genericGate.resolve();
    for (const gate of held.values()) gate.resolve();
    for (const gate of cleanupGates.values()) gate.resolve();
    try {
      await runtime.close();
    } finally {
      removeTemporaryDirectory(directory);
    }
  }
}, 60000);
