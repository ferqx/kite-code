import { expect, test } from 'bun:test';
import { existsSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createFixedModel, type ModelEvent } from '@kite-ai/ai';
import {
  privateDirectory,
  removeTemporaryDirectory,
  temporaryDirectory,
} from '../../../../../../tests/fixtures/test-filesystem';
import { createRuntime } from '../../../../src';
import { createArtifactStore } from '../../../../src/artifacts';
import type { JobDefinition } from '../../../../src/extensions';
import { createTaskExtension } from '../../../../src/extensions/task';
import { createShellJob } from '../../../../src/jobs/shell';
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
  count = 8,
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

test('root and sibling Agents start all built-in Shell Jobs without acquiring generic process permits', async () => {
  const directory = temporaryDirectory('kite-shell-slots-');
  const profile = { dataRoot: join(directory, 'data'), profile: 'test' };
  const store = await openSqliteStore(profile);
  const held = new Map<string, ReturnType<typeof Promise.withResolvers<void>>>();
  const started = new Set<string>();
  const disposing = new Set<string>();
  const disposed = new Set<string>();
  const stopped = new Set<string>();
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
        result: { outcome: stopped.has(id) ? 'cancelled' : 'succeeded', content: id },
      };
    },
    async cancel(handle) {
      const id = (handle.reference as { executionId: string }).executionId;
      stopped.add(id);
      held.get(id)?.resolve();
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
              : batch(...shellCalls(session.id, 7));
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
      'all four Agents run eight Shell Jobs even while the generic process permit is held',
      async () => {
        const groups = await Promise.all([
          jobs('root-one'),
          jobs('root-two'),
          jobs(childOne),
          jobs(childTwo),
        ]);
        return groups.every(
          (rows) => rows.length === 8 && rows.every(({ status }) => status === 'running'),
        )
          ? groups
          : undefined;
      },
    );
    expect(started.size).toBe(32);
    expect((await store.getSession(childOne))?.parentSessionId).toBe('root-one');
    expect((await store.getSession(childTwo))?.parentSessionId).toBe('root-one');
    await until('both child generic tools still await the one generic permit', async () => {
      const tools = await Promise.all([generic(childOne), generic(childTwo)]);
      return tools.every((tool) => tool?.status === 'planned') ? tools : undefined;
    });
    expect((await generic('generic-holder'))?.status).toBe('dispatching');

    const [activeRoot] = rootOneJobs;
    const [activeChild] = childOneJobs;
    expect(
      rootTwoJobs.filter(({ rootWorkCommandId }) => rootWorkCommandId === 'next-root-two'),
    ).toHaveLength(1);
    expect(
      rootTwoJobs.filter(({ rootWorkCommandId }) => rootWorkCommandId === 'work-root-two'),
    ).toHaveLength(7);
    const cleanup = Promise.withResolvers<void>();
    cleanupGates.set(activeRoot!.id, cleanup);
    held.get(activeRoot!.id)!.resolve();
    await until('finished root Job is still disposing its original handle', async () =>
      disposing.has(activeRoot!.id) ? true : undefined,
    );
    expect((await store.getExecution(activeRoot!.id))?.status).toBe('succeeded');
    expect(disposed.has(activeRoot!.id)).toBe(false);
    expect((await jobs('root-one')).filter(({ status }) => status === 'running')).toHaveLength(7);

    await runtime.cancelExecution({
      ...scope(activeChild!.sessionId),
      commandId: 'cancel-active-child-job',
      executionId: activeChild!.id,
    });
    await until('exact child Job and its handle are cancelled and disposed', async () => {
      const row = await store.getExecution(activeChild!.id);
      return row?.status === 'cancelled' && disposed.has(activeChild!.id) ? row : undefined;
    });
    cleanup.resolve();
    await until('successful job finishes its own cleanup', async () =>
      disposed.has(activeRoot!.id) ? true : undefined,
    );
    const finalGroups = await Promise.all(sessions.map(jobs));
    expect(
      finalGroups.map((rows) => rows.filter(({ status }) => status === 'running').length),
    ).toEqual([7, 8, 7, 8]);
    expect((await store.getExecution(childTwoJobs[0]!.id))?.status).toBe('running');
    expect((await generic('generic-holder'))?.status).toBe('dispatching');
  } finally {
    // Resolve fixture gates while closing still-active Jobs.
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

test.skipIf(process.platform !== 'darwin')(
  'one macOS Agent starts six real Shell processes before any finishes',
  async () => {
    const directory = realpathSync.native(temporaryDirectory('kite-native-shell-parallel-'));
    const workspace = join(directory, 'workspace');
    privateDirectory(workspace);
    const built = await Bun.build({
      entrypoints: [join(import.meta.dir, '../../../../src/platform/process/shell-supervisor.ts')],
      outdir: directory,
      target: 'bun',
      naming: 'guardian.js',
    });
    expect(built.success).toBe(true);
    const profile = { dataRoot: join(directory, 'data'), profile: 'test' };
    const store = await openSqliteStore(profile);
    const markers = Array.from({ length: 6 }, (_, i) => `ready-${i}`);
    const calls: [string, Record<string, string | number | boolean>][] = markers.map((marker) => [
      'exec_command',
      {
        cmd: `printf ready > ${marker}; i=0; while [ ! -e release ]; do i=$((i+1)); [ "$i" -lt 400 ] || exit 9; /bin/sleep 0.1; done; printf done`,
        background: true,
        wait_ms: 0,
      },
    ]);
    const runtime = createRuntime({
      store,
      artifacts: createArtifactStore({ profile, store }),
      processConcurrency: 1,
      model: createFixedModel([batch(...calls), [finish]]),
      modelId: 'fixed',
      permissions: {
        async authorize() {
          return { allowed: true, revision: 'fixture' };
        },
      },
      extensions: [
        createShellExtension({
          job: createShellJob({
            cwd: workspace,
            env: { PATH: '/usr/bin:/bin' },
            supervisorPath: join(directory, 'guardian.js'),
            shellExecutable: '/bin/sh',
          }),
        }),
      ],
    });
    const expectedStoreId = (await store.getMetadata()).storeId;
    const scope = { expectedStoreId, sessionId: 'single', subjectId: 'owner' };
    const jobs = async () =>
      (await store.listExecutions(scope.sessionId)).filter(
        ({ definitionId }) => definitionId === 'shell.command',
      );
    try {
      await runtime.createWorkspace({
        expectedStoreId,
        id: 'w',
        name: 'fixture',
        rootUri: pathToFileURL(workspace).href,
      });
      await runtime.createSession({
        ...scope,
        workspaceId: 'w',
        title: 'fixture',
        commandId: 'new',
      });
      await runtime.submitCommand({
        ...scope,
        commandId: 'start',
        request: { kind: 'run.start', content: 'Start six local Shell processes.' },
      });
      const running = await until(
        'six real processes must all run before the release',
        async () => {
          const current = await jobs();
          const failed = current.find(({ status }) =>
            ['failed', 'outcome_unknown'].includes(status),
          );
          if (failed) throw Error(JSON.stringify(failed.result));
          return current.length === 6 &&
            current.every(({ status }) => status === 'running') &&
            markers.every((marker) => existsSync(join(workspace, marker)))
            ? current
            : undefined;
        },
      );
      expect(
        new Set(
          running.map(({ reference }) => (reference as { supervisorPid: number }).supervisorPid),
        ).size,
      ).toBe(6);
      writeFileSync(join(workspace, 'release'), 'release');
      const ended = await until('all six jobs close', async () => {
        const current = await jobs();
        return current.length === 6 && current.every(({ status }) => status === 'succeeded')
          ? current
          : undefined;
      });
      for (const job of ended)
        expect(job.result).toMatchObject({ outcome: 'succeeded', details: { groupStopped: true } });
    } finally {
      writeFileSync(join(workspace, 'release'), 'release');
      try {
        await runtime.close();
      } finally {
        removeTemporaryDirectory(directory);
      }
    }
  },
  45000,
);
