import { expect, test } from 'bun:test';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { ModelEvent } from '@kite-ai/ai';
import { createArtifactStore } from '../../../../src/artifacts';
import { createTaskExtension } from '../../../../src/extensions/task';
import { createRuntime } from '../../../../src/runtime';
import { openSqliteStore } from '../../../../src/sqlite';
import { createShellExtension } from '../../../../src/tools/shell';

const finish: Extract<ModelEvent, { type: 'finish' }> = {
  type: 'finish',
  reason: 'stop',
  usage: { inputTokens: 1, outputTokens: 1 },
};
const call = (name: string, input: unknown): ModelEvent[] => [
  { type: 'tool_call', id: name, name, arguments: JSON.stringify(input) },
  { ...finish, reason: 'tool_calls' },
];

test('parent cancellation of a child inside poll_command settles the exact original child and Shell', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-child-shell-poll-cancel-')));
  const profile = { dataRoot: join(root, 'data'), profile: 'test' };
  const store = await openSqliteStore(profile);
  const expectedStoreId = (await store.getMetadata()).storeId;
  const identity = { expectedStoreId, sessionId: 'root', subjectId: 'owner' };
  const shellWait = Promise.withResolvers<void>();
  const pollEntered = Promise.withResolvers<void>();
  const listExecutionOutput = store.listExecutionOutput.bind(store);
  let polling = false;
  const started: string[] = [];
  const stopped: string[] = [];
  store.listExecutionOutput = async (query) => {
    const result = await listExecutionOutput(query);
    if (polling) pollEntered.resolve();
    return result;
  };
  const runtime = createRuntime({
    store,
    artifacts: createArtifactStore({ profile, store }),
    model: {
      async *stream(request) {
        const tools = request.messages.filter(({ role }) => role === 'tool');
        if (!tools.length)
          yield* call('spawn_agent', { task_name: 'Live shell', message: 'Test the owned wait.' });
        else if (tools.length === 1) {
          const { target } = JSON.parse(tools[0]!.content);
          await pollEntered.promise;
          yield* call('interrupt_agent', { target });
        } else {
          yield { type: 'text_delta', text: 'Interrupt requested.' };
          yield finish;
        }
      },
    },
    modelId: 'root',
    modelConcurrency: 2,
    permissions: { authorize: async () => ({ allowed: true, revision: 'test' }) },
    extensions: [
      createTaskExtension({
        roles: [{ id: 'worker', configurationId: 'worker', description: 'Controlled worker' }],
      }),
      createShellExtension({
        job: {
          id: 'shell.command',
          version: '1',
          description: 'Controlled original Shell lifetime',
          inputSchema: { type: 'object' },
          async start(_input, { executionId }) {
            started.push(executionId);
            return { reference: executionId };
          },
          async *observe() {
            await shellWait.promise;
            yield {
              type: 'terminal',
              supervision: 'ended',
              result: { outcome: 'cancelled', content: 'Shell stopped' },
            };
          },
          async cancel({ reference }) {
            stopped.push(String(reference));
            shellWait.resolve();
            return { status: 'stopped' };
          },
          async dispose() {},
        },
      }),
    ],
    childConfigurations: [
      {
        id: 'worker',
        version: '1',
        snapshot: {},
        modelId: 'child',
        toolIds: ['shell.execute', 'shell.read'],
        model: {
          async *stream(request) {
            const launch = request.messages.find(({ role }) => role === 'tool');
            if (!launch)
              yield* call('exec_command', { cmd: 'owned wait', background: true, wait_ms: 0 });
            else {
              polling = true;
              const { session_id } = JSON.parse(launch.content);
              yield* call('poll_command', { session_id, wait_ms: 30000 });
            }
          },
        },
      },
    ],
  });
  try {
    await runtime.createWorkspace({
      expectedStoreId,
      id: 'w',
      name: 'fixture',
      rootUri: pathToFileURL(root).href,
    });
    await runtime.createSession({
      ...identity,
      workspaceId: 'w',
      commandId: 'create',
      title: 'Shell poll fixture',
    });
    await runtime.submitCommand({
      ...identity,
      commandId: 'work',
      request: { kind: 'run.start', content: 'Coordinate the controlled wait.' },
    });
    await runtime.waitForCommand('work', { timeoutMs: 5000 });
    const carrier = (await store.listExecutions('root')).find(
      ({ childSessionId }) => childSessionId,
    )!;
    const childId = carrier.childSessionId!;
    const deadline = Date.now() + 4000;
    while (Date.now() < deadline && (await store.getExecution(carrier.id))?.status === 'running')
      await Bun.sleep(5);
    const children = await store.listExecutions(childId);
    const poll = children.find(({ definitionId }) => definitionId === 'shell.read')!;
    const shell = children.find(({ definitionId }) => definitionId === 'shell.command')!;
    expect(poll.authorization?.dispatched).toBe(true);
    expect(poll.result).toMatchObject({
      outcome: 'cancelled',
      details: { dispatchCommitted: true, adapterAttempted: true },
    });
    expect((await store.getRun(poll.runId!))?.status).toBe('cancelled');
    expect(shell.status).toBe('cancelled');
    expect(started).toEqual([shell.id]);
    expect(stopped).toEqual([shell.id]);
    expect(await store.getExecution(carrier.id)).toMatchObject({
      status: 'cancelled',
      resultRevision: '1',
      result: { outcome: 'cancelled' },
    });
  } finally {
    shellWait.resolve();
    await runtime.close();
    rmSync(root, { recursive: true, force: true });
  }
}, 15000);
