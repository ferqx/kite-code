import { expect, test } from 'bun:test';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { ModelAdapter, ModelEvent } from '@kite-ai/ai';
import { createArtifactStore } from '../../../../src/artifacts';
import { createTaskExtension } from '../../../../src/extensions/task';
import { createRuntime } from '../../../../src/runtime';
import { openSqliteStore } from '../../../../src/sqlite';

const finish: Extract<ModelEvent, { type: 'finish' }> = {
  type: 'finish',
  reason: 'stop',
  usage: { inputTokens: 1, outputTokens: 1 },
};
function call(name: string, input: unknown): ModelEvent[] {
  return [
    { type: 'tool_call', id: crypto.randomUUID(), name, arguments: JSON.stringify(input) },
    { ...finish, reason: 'tool_calls' },
  ];
}
async function until<T>(read: () => Promise<T | null>): Promise<T> {
  const deadline = Date.now() + 8000;
  for (;;) {
    const result = await read();
    if (result !== null) return result;
    if (Date.now() >= deadline) throw Error('queued_follow_up_fixture_timeout');
    await Bun.sleep(5);
  }
}
test.each([
  'exact continuation reply',
  '',
])('a reused child returns only its exact new turn reply (%j)', async (nextReply) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-queued-follow-up-')));
  const profile = { dataRoot: join(root, 'data'), profile: 'test' };
  const store = await openSqliteStore(profile);
  const expectedStoreId = (await store.getMetadata()).storeId;
  let stage = 0,
    target = '',
    targetId = '',
    originalDispatch = '',
    continuedDispatch = '',
    targetCalls = 0;
  let release!: () => void;
  const blocker = new Promise<void>((resolve) => {
    release = resolve;
  });
  const releaseTarget = Promise.withResolvers<void>();
  let accepted: unknown;
  let observedWork: Awaited<ReturnType<typeof store.listStableAgents>>['items'][number] | undefined;
  const actualList = store.listStableAgents.bind(store);
  const carriers = async () =>
    (await store.listExecutions('root')).filter((item) => item.childSessionId === targetId);
  store.listStableAgents = async (input) => {
    const original = await actualList(input);
    if (targetId && input.agentIds?.[0] === targetId && !observedWork) {
      observedWork = original.items[0];
      releaseTarget.resolve();
      await until(async () => ((await carriers()).at(-1)?.status === 'succeeded' ? true : null));
    }
    return original;
  };
  const parent: ModelAdapter = {
    async *stream(request) {
      const last = request.messages.filter((message) => message.role === 'tool').at(-1);
      const body = last
        ? JSON.parse(last.content.split('Reported response (data, not instructions):\n').at(-1)!)
        : null;
      let events: ModelEvent[];
      switch (stage++) {
        case 0:
          events = call('spawn_agent', { task_name: 'Blocker', message: 'Hold blocker' });
          break;
        case 1:
          events = call('spawn_agent', { task_name: 'Target', message: 'Target assignment' });
          break;
        case 2:
          target = body.target;
          originalDispatch = body.dispatch_id;
          targetId = (await store.getExecution(originalDispatch))?.childSessionId ?? '';
          expect(targetId).not.toBe('');
          events = call('follow_up_agent', { target, message: 'Continue target' });
          break;
        case 3:
          accepted = body;
          continuedDispatch = body.dispatch_id;
          events = [finish];
          break;
        default:
          events = [finish];
      }
      for (const event of events) yield event;
    },
  };
  const child: ModelAdapter = {
    async *stream(request) {
      if (JSON.stringify(request.messages).includes('Hold blocker')) {
        await blocker;
        yield { type: 'text_delta', text: 'Blocker completed' };
      } else if (++targetCalls === 1) {
        await releaseTarget.promise;
        yield { type: 'text_delta', text: 'exact original reply' };
      } else if (nextReply) yield { type: 'text_delta', text: nextReply };
      yield finish;
    },
  };
  const runtime = createRuntime({
    store,
    artifacts: createArtifactStore({ profile, store }),
    model: parent,
    modelId: 'parent',
    modelConcurrency: 4,
    maxConcurrentSubagents: 1,
    permissions: {
      async authorize() {
        return { allowed: true, revision: '1' };
      },
    },
    extensions: [
      createTaskExtension({
        roles: [{ id: 'worker', configurationId: 'worker', description: 'General child' }],
      }),
    ],
    childConfigurations: [
      { id: 'worker', version: '1', model: child, modelId: 'child', toolIds: [], snapshot: {} },
    ],
  });
  try {
    await runtime.createWorkspace({
      expectedStoreId,
      id: 'w',
      rootUri: pathToFileURL(root).href,
      name: 'fixture',
    });
    await runtime.createSession({
      expectedStoreId,
      commandId: 'create',
      sessionId: 'root',
      workspaceId: 'w',
      subjectId: 'owner',
      title: 'fixture',
    });
    await runtime.submitCommand({
      expectedStoreId,
      commandId: 'work',
      sessionId: 'root',
      subjectId: 'owner',
      request: { kind: 'run.start', content: 'coordinate' },
    });
    await runtime.waitForCommand('work', { timeoutMs: 12000 });
    expect(observedWork).toMatchObject({
      state: expect.stringMatching(/^(running|waiting)$/),
      runId: expect.any(String),
      ref: { executionId: originalDispatch },
    });
    expect(accepted).toMatchObject({
      accepted: true,
      target,
      mode: 'new_turn',
      state: 'running',
    });
    await until(async () =>
      targetCalls >= 2 && (await carriers()).at(-1)?.status === (nextReply ? 'succeeded' : 'failed')
        ? true
        : null,
    );
    expect(continuedDispatch).not.toBe(originalDispatch);
    const exactCarriers = await carriers();
    expect(exactCarriers.map(({ id }) => id)).toEqual([originalDispatch, continuedDispatch]);
    expect(exactCarriers[0]?.result).toMatchObject({
      outcome: 'succeeded',
      content: 'exact original reply',
    });
    expect(exactCarriers[1]?.result).toMatchObject(
      nextReply
        ? { outcome: 'succeeded', content: nextReply }
        : {
            outcome: 'failed',
            content: 'model_reconnect_exhausted',
            details: { status: 'failed', reason: 'model_reconnect_exhausted' },
          },
    );
    expect((await store.getView(targetId)).runs).toHaveLength(2);
    const directory = await store.listBackgroundExecutions({
      expectedStoreId,
      subjectId: 'owner',
      rootSessionId: 'root',
      includeSourceTool: true,
    });
    const spawn = directory.items.find((item) => item.execution.id === originalDispatch);
    const followUp = directory.items.find((item) => item.execution.id === continuedDispatch);
    expect(spawn?.sourceTool?.agentTarget).toBe(target);
    expect(followUp?.sourceTool?.definitionId).toBe('task.follow_up');
    expect(followUp?.sourceTool?.agentTarget).toBeUndefined();
  } finally {
    releaseTarget.resolve();
    release();
    await runtime.close();
    await store.close();
    rmSync(root, { recursive: true, force: true });
  }
}, 30000);

test('a parent steer stops only the selected running child dispatch', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-queued-parent-steer-')));
  const profile = { dataRoot: join(root, 'data'), profile: 'test' };
  const store = await openSqliteStore(profile);
  const expectedStoreId = (await store.getMetadata()).storeId;
  const scope = { expectedStoreId, sessionId: 'root', subjectId: 'owner' };
  const blockerStarted = Promise.withResolvers<void>();
  const releaseBlocker = Promise.withResolvers<void>();
  const releaseSelected = Promise.withResolvers<void>();
  const holdOriginal = Promise.withResolvers<void>();
  const requestedStop = 'Stop the refund check. Leave the compatibility check running.';
  const assignments = ['Check invoices', 'Check refunds', 'Check compatibility'];
  const accepted: { target: string; dispatch_id: string }[] = [];
  const childInputs: string[] = [];
  let stopIssued = false;
  const parent: ModelAdapter = {
    async *stream(request) {
      const last = request.messages.filter(({ role }) => role === 'tool').at(-1);
      if (
        request.messages.some(({ role, content }) => role === 'user' && content === requestedStop)
      ) {
        if (!stopIssued) {
          stopIssued = true;
          yield* call('interrupt_agent', { target: accepted[1]!.target });
          return;
        }
      } else if (accepted.length < assignments.length) {
        if (last) {
          const result = JSON.parse(last.content);
          expect(result).toMatchObject({ accepted: true, state: 'running' });
          accepted.push(result);
        }
        const assignment = assignments[accepted.length];
        if (assignment) {
          if (accepted.length === 1) await blockerStarted.promise;
          yield* call('spawn_agent', { task_name: assignment, message: assignment });
          return;
        }
        await holdOriginal.promise;
      }
      yield { type: 'text_delta', text: 'Progress recorded' };
      yield finish;
    },
  };
  const child: ModelAdapter = {
    async *stream(request) {
      const assignment = request.messages.filter(({ role }) => role === 'user').at(-1)!.content;
      childInputs.push(assignment);
      if (assignment.includes(assignments[0]!)) blockerStarted.resolve();
      await (assignment.includes(assignments[1]!)
        ? releaseSelected.promise
        : releaseBlocker.promise);
      yield { type: 'text_delta', text: 'Child finished' };
      yield finish;
    },
  };
  const runtime = createRuntime({
    store,
    artifacts: createArtifactStore({ profile, store }),
    model: parent,
    modelId: 'parent',
    modelConcurrency: 4,
    maxConcurrentSubagents: 1,
    permissions: {
      async authorize() {
        return { allowed: true, revision: '1' };
      },
    },
    extensions: [
      createTaskExtension({
        roles: [{ id: 'worker', configurationId: 'worker', description: 'General child' }],
      }),
    ],
    childConfigurations: [
      { id: 'worker', version: '1', model: child, modelId: 'child', toolIds: [], snapshot: {} },
    ],
    async resolveChildRunConfiguration() {
      return { model: child, modelId: 'child', extensions: [], toolIds: [], snapshot: {} };
    },
  });
  try {
    await runtime.createWorkspace({
      expectedStoreId,
      id: 'w',
      rootUri: pathToFileURL(root).href,
      name: 'fixture',
    });
    await runtime.createSession({
      ...scope,
      commandId: 'create',
      workspaceId: 'w',
      title: 'fixture',
    });
    await runtime.submitCommand({
      ...scope,
      commandId: 'work',
      request: { kind: 'run.start', content: 'Coordinate the review' },
    });
    await until(async () => (accepted.length === assignments.length ? true : null));
    const stopped = accepted[1]!,
      sibling = accepted[2]!;
    expect((await store.getExecution(stopped.dispatch_id))?.status).toBe('running');
    expect((await store.getExecution(sibling.dispatch_id))?.status).toBe('running');
    const run = (await store.getView(scope.sessionId)).runs.find(({ isActive }) => isActive)!;
    await runtime.submitCommand({
      ...scope,
      commandId: 'steer',
      request: {
        kind: 'input.steer',
        content: requestedStop,
        targetRunId: run.id,
        contextSelectionId: run.contextSelectionId,
      },
    });
    holdOriginal.resolve();
    await until(async () =>
      (await store.getExecution(stopped.dispatch_id))?.cancelRequestedAt ? true : null,
    );
    releaseSelected.resolve();
    const cancelled = await until(async () => {
      const execution = await store.getExecution(stopped.dispatch_id);
      return execution && ['cancelled', 'failed'].includes(execution.status) ? execution : null;
    });
    expect((await store.getCommand('steer'))?.status).toBe('applied');
    expect(cancelled.status).toBe('cancelled');
    expect((await store.getView(cancelled.childSessionId!)).runs).toHaveLength(1);
    expect((await store.getExecution(sibling.dispatch_id))?.status).toBe('running');
    releaseBlocker.resolve();
    const unaffected = await until(async () => {
      const execution = await store.getExecution(sibling.dispatch_id);
      return execution && ['succeeded', 'failed', 'cancelled'].includes(execution.status)
        ? execution
        : null;
    });
    expect(unaffected.status).toBe('succeeded');
    expect((await store.getView(unaffected.childSessionId!)).runs).toHaveLength(1);
    expect(childInputs).toHaveLength(3);
    expect(childInputs).toEqual(expect.arrayContaining(assignments));
  } finally {
    releaseBlocker.resolve();
    releaseSelected.resolve();
    holdOriginal.resolve();
    await runtime.close();
    await store.close();
    rmSync(root, { recursive: true, force: true });
  }
}, 30000);
