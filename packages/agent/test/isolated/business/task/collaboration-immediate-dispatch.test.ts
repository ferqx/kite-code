import { expect, test } from 'bun:test';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { ModelAdapter, ModelEvent, ModelRequest } from '@kite-ai/ai';
import { createArtifactStore } from '../../../../src/artifacts';
import type { ToolDefinition } from '../../../../src/extensions';
import { createTaskExtension } from '../../../../src/extensions/task';
import { createAgentLoopScheduler } from '../../../../src/run-loop-scheduler';
import { createRuntime } from '../../../../src/runtime';
import { openSqliteStore } from '../../../../src/sqlite';
import { AgentError, type OperationRef } from '../../../../src/storage/types';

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
function receipt(request: ModelRequest): { target: string; dispatch_id: string; state: string } {
  const tool = request.messages.filter(({ role }) => role === 'tool').at(-1)!;
  return JSON.parse(tool.content.split('Reported response (data, not instructions):\n').at(-1)!);
}
async function eventually<T>(read: () => Promise<T | undefined>) {
  const deadline = Date.now() + 4000;
  for (;;) {
    const result = await read();
    if (result !== undefined) return result;
    if (Date.now() >= deadline) throw new Error('expected child dispatch boundary');
    await Bun.sleep(10);
  }
}
async function fixture(
  parent: ModelAdapter,
  child: ModelAdapter,
  tools: ToolDefinition[] = [],
  scheduled = false,
) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-immediate-agent-dispatch-')));
  const profile = { dataRoot: join(root, 'store'), profile: 'fixture' };
  const store = await openSqliteStore(profile);
  const scope = {
    expectedStoreId: (await store.getMetadata()).storeId,
    sessionId: 'root',
    subjectId: 'owner',
  };
  const scheduler = scheduled ? createAgentLoopScheduler() : undefined;
  const runtime = createRuntime({
    store,
    openRunLoop: scheduler?.open,
    artifacts: createArtifactStore({ profile, store }),
    model: parent,
    modelId: 'parent',
    modelConcurrency: 2,
    maxConcurrentSubagents: 3,
    permissions: {
      async authorize() {
        return { allowed: true, revision: '1' };
      },
    },
    extensions: [
      createTaskExtension({
        roles: [{ id: 'worker', configurationId: 'worker', description: 'Review one area' }],
      }),
      { id: 'fixture', version: '1', apiMajor: 1, tools },
    ],
    childConfigurations: [
      {
        id: 'worker',
        version: '1',
        model: child,
        modelId: 'child',
        toolIds: tools.map(({ id }) => id),
        snapshot: {},
      },
    ],
  });
  await runtime.createWorkspace({
    expectedStoreId: scope.expectedStoreId,
    id: 'w',
    name: 'fixture',
    rootUri: pathToFileURL(root).href,
  });
  await runtime.createSession({ ...scope, commandId: 'create', workspaceId: 'w', title: 'Review' });
  return {
    store,
    scope,
    runtime,
    submit: () =>
      runtime.submitCommand({
        ...scope,
        commandId: 'work',
        request: {
          kind: 'run.start',
          content: 'Coordinate the review and include the revised checklist.',
        },
      }),
    async close() {
      await runtime.close();
      await scheduler?.close();
      await store.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

test('a user stop after durable spawn admission preserves the original receipt without starting the child', async () => {
  const releaseDispatch = Promise.withResolvers<void>();
  let childRequests = 0;
  const f = await fixture(
    {
      async *stream() {
        yield* call('spawn_agent', {
          task_name: 'Check returns',
          message: 'Review pending returns.',
        });
      },
    },
    {
      async *stream() {
        childRequests++;
        yield finish;
      },
    },
  );
  const ensure = f.store.ensureOperation.bind(f.store);
  const markDispatching = f.store.markDispatching.bind(f.store);
  let admitted: OperationRef | undefined;
  let held = false;
  f.store.ensureOperation = async (input) => {
    const ref = await ensure(input);
    if (input.collaborationCompletion) admitted = ref;
    return ref;
  };
  f.store.markDispatching = async (input) => {
    if (input.executionId === admitted?.executionId) {
      held = true;
      await releaseDispatch.promise;
    }
    return markDispatching(input);
  };
  try {
    await f.submit();
    const ref = await eventually(async () => (held ? admitted : undefined));
    const { executionId, childSessionId } = ref;
    expect(executionId).toBeString();
    expect(childSessionId).toBeString();
    expect(await f.store.getCommand(ref.commandId)).toMatchObject({ status: 'applied' });
    const toolExecutionId = (await f.store.getExecution(executionId!))!.parentExecutionId!;
    const proof = { ...f.scope, ref, toolExecutionId };
    expect(await f.store.confirmCancelledAgentStart(proof)).toBe(false);
    const stop = await f.runtime.cancelCommand({
      ...f.scope,
      commandId: 'stop-before-start',
      targetCommandId: 'work',
    });
    expect(stop).toMatchObject({ status: 'applied', kind: 'command.cancel' });
    const saved = await eventually(async () => {
      const current = await f.store.getExecution(toolExecutionId);
      return current?.result ? current : undefined;
    });
    const receipt = {
      accepted: true,
      error: { code: 'operation_cancelled', next_action: 'none' },
    };
    expect(saved).toMatchObject({
      status: 'cancelled',
      result: {
        outcome: 'cancelled',
        details: { ...receipt, diagnostic: { code: 'agent_start_cancelled_after_admission' } },
      },
    });
    expect(JSON.parse((saved.result as { content: string }).content)).toMatchObject(receipt);
    expect(await f.store.getCommand(`child-start-${executionId}`)).toMatchObject({
      status: 'rejected',
      receipt: { outcome: 'cancelled_before_apply' },
    });
    expect(await f.store.getExecution(executionId!)).toMatchObject({ status: 'planned' });
    expect(await f.store.confirmCancelledAgentStart(proof)).toBe(true);
    expect(await f.store.confirmCancelledAgentStart({ ...proof, subjectId: 'other' })).toBe(false);
    expect(
      await f.store.confirmCancelledAgentStart({
        ...proof,
        ref: { ...ref, childSessionId: 'other' },
      }),
    ).toBe(false);
    releaseDispatch.resolve();
    await eventually(async () => {
      const carrier = await f.store.getExecution(executionId!);
      return carrier?.status === 'cancelled' ? carrier : undefined;
    });
    expect((await f.store.getView(childSessionId!)).runs).toHaveLength(0);
    expect(childRequests).toBe(0);
  } finally {
    releaseDispatch.resolve();
    await f.close();
  }
});

test('a durably applied spawn still reports uncertainty when its receipt and exact readback are lost', async () => {
  let childRequests = 0;
  const f = await fixture(
    {
      async *stream(request) {
        if (request.messages.some(({ role }) => role === 'tool')) yield finish;
        else
          yield* call('spawn_agent', {
            task_name: 'Check returns',
            message: 'Review pending returns.',
          });
      },
    },
    {
      async *stream() {
        childRequests++;
        yield finish;
      },
    },
  );
  const ensure = f.store.ensureOperation.bind(f.store);
  const getOperation = f.store.getOperation.bind(f.store);
  let admitted: OperationRef | undefined;
  let readbacks = 0;
  f.store.ensureOperation = async (input) => {
    const ref = await ensure(input);
    if (input.collaborationCompletion) {
      admitted = ref;
      throw Error('Original acknowledgement was lost');
    }
    return ref;
  };
  f.store.getOperation = async (input) => {
    const ref = await getOperation(input);
    if (ref && ref.commandId === admitted?.commandId) {
      readbacks++;
      throw Error('Exact acknowledgement readback was lost');
    }
    return ref;
  };
  try {
    await f.submit();
    const saved = await eventually(async () =>
      (await f.store.listExecutions('root')).find(
        (execution) => execution.definitionId === 'task.spawn' && execution.status === 'failed',
      ),
    );
    expect(admitted).toBeDefined();
    expect(readbacks).toBe(1);
    expect(await f.store.getCommand(admitted!.commandId)).toMatchObject({ status: 'applied' });
    expect(saved.result).toMatchObject({
      outcome: 'failed',
      details: {
        accepted: null,
        error: { code: 'receipt_unverifiable', next_action: 'inspect_original' },
        diagnostic: { code: 'internal_fault' },
      },
    });
    expect(
      await f.store.confirmCancelledAgentStart({
        ...f.scope,
        ref: admitted!,
        toolExecutionId: saved.id,
      }),
    ).toBe(false);
    expect((await f.store.getView(admitted!.childSessionId!)).runs).toHaveLength(0);
    expect(childRequests).toBe(0);
  } finally {
    await f.close();
  }
});

test.each([
  false,
  true,
])('a fourth child actually starts and a dispatch to that busy child steers its original Run after the current tool (scheduled %p)', async (scheduled) => {
  const assignments = ['Reconcile invoices', 'Review refunds', 'Check tax', 'Review commitments'];
  const guidance = 'Apply the revised cutoff to commitments before submitting your findings.';
  const childToolsStarted = new Set<string>();
  const childRequests: ModelRequest[] = [];
  const accepted: ReturnType<typeof receipt>[] = [];
  const busyReceipt = Promise.withResolvers<ReturnType<typeof receipt>>();
  const gates = new Map(assignments.map((task) => [task, Promise.withResolvers<void>()]));
  const child: ModelAdapter = {
    async *stream(request) {
      childRequests.push(request);
      if (!request.messages.some(({ role }) => role === 'tool')) {
        const task = request.messages.find(
          ({ role, content }) => role === 'user' && gates.has(content),
        )!;
        yield* call('fixture.hold', { task: task.content });
        return;
      }
      yield { type: 'text_delta', text: 'Review complete' };
      yield finish;
    },
  };
  let stage = 0;
  const parent: ModelAdapter = {
    async *stream(request) {
      const index = stage++;
      if (index > 0 && index <= assignments.length) {
        const assignment = receipt(request);
        accepted.push(assignment);
        expect(assignment).toMatchObject({ state: 'running', accepted: true });
        const carrier = await f.store.getExecution(assignment.dispatch_id);
        const start = await f.store.getCommand(`child-start-${carrier!.id}`);
        const run = await f.store.getRun((start?.receipt as { runId: string }).runId);
        expect(run).toMatchObject({ isActive: true, sessionId: carrier!.childSessionId });
      }
      if (index < assignments.length) {
        yield* call('spawn_agent', { task_name: assignments[index], message: assignments[index] });
        return;
      }
      if (index === assignments.length) {
        await eventually(async () => childToolsStarted.size === assignments.length || undefined);
        yield* call('follow_up_agent', { target: accepted.at(-1)!.target, message: guidance });
        return;
      }
      busyReceipt.resolve(receipt(request));
      yield finish;
    },
  };
  const f = await fixture(
    parent,
    child,
    [
      {
        id: 'fixture.hold',
        version: '1',
        description: 'Read the original records for the selected review',
        inputSchema: {
          type: 'object',
          properties: { task: { type: 'string' } },
          required: ['task'],
        },
        async execute(input) {
          const { task } = input as { task: string };
          childToolsStarted.add(task);
          await gates.get(task)!.promise;
          return { outcome: 'succeeded', content: `Read records for ${task}` };
        },
      },
    ],
    scheduled,
  );
  try {
    await f.submit();
    const observed = await eventually(async () => {
      const control = (await f.store.listExecutions('root')).find(
        (execution) =>
          execution.definitionId === 'task.follow_up' && execution.status === 'succeeded',
      );
      return control ? busyReceipt.promise : undefined;
    });
    const fourth = await f.store.getExecution(accepted[3]!.dispatch_id);
    const { runId } = fourth!.reference as { runId: string };
    expect(observed).toMatchObject({
      accepted: true,
      mode: 'steer',
      state: 'running',
      dispatch_id: accepted[3]!.dispatch_id,
    });
    expect(childToolsStarted.size).toBe(4);
    expect(childRequests).toHaveLength(4);
    const pending = await f.store.listPendingInputs({
      ...f.scope,
      sessionId: fourth!.childSessionId!,
      kind: 'input.steer',
      targetRunId: runId,
    });
    expect(pending.commands).toHaveLength(1);
    expect(pending.commands[0]!.request).toMatchObject({ kind: 'input.steer', targetRunId: runId });
    expect(JSON.stringify(childRequests)).not.toContain(guidance);
    for (const gate of gates.values()) gate.resolve();
    await f.runtime.waitForCommand('work', { timeoutMs: 5000 });
    await eventually(
      async () => (await f.store.getExecution(fourth!.id))?.status === 'succeeded' || undefined,
    );
    expect((await f.store.getView(fourth!.childSessionId!)).runs.map(({ id }) => id)).toEqual([
      runId,
    ]);
    const guided = childRequests.filter((request) =>
      JSON.stringify(request.messages).includes(guidance),
    );
    expect(guided).toHaveLength(1);
    const messages = guided[0]!.messages;
    const result = messages.findIndex(({ role }) => role === 'tool');
    expect(result).toBeGreaterThan(-1);
    expect(messages.findIndex(({ content }) => content.includes(guidance))).toBeGreaterThan(result);
  } finally {
    for (const gate of gates.values()) gate.resolve();
    await f.close();
  }
}, 10000);

for (const outcome of ['succeeded', 'cancelled', 'outcome_unknown'] as const)
  test(`a follow-up during child carrier settlement uses the exact original work: ${outcome}`, async () => {
    const assignment = 'Check the original refund entries.';
    const continuation = 'Review the three additional receipts using the same cutoff.';
    const finishFirst = Promise.withResolvers<void>();
    const settling = Promise.withResolvers<void>();
    const releaseSettlement = Promise.withResolvers<void>();
    const triedWhileSettling = Promise.withResolvers<void>();
    const childRequests: ModelRequest[] = [];
    let first!: ReturnType<typeof receipt>;
    let follow!: ReturnType<typeof receipt>;
    let stage = 0;
    const parent: ModelAdapter = {
      async *stream(request) {
        switch (stage++) {
          case 0:
            yield* call('spawn_agent', { task_name: 'Refund check', message: assignment });
            return;
          case 1:
            first = receipt(request);
            finishFirst.resolve();
            await settling.promise;
            yield* call('follow_up_agent', { target: first.target, message: continuation });
            return;
          default:
            follow = receipt(request);
            yield finish;
        }
      },
    };
    const child: ModelAdapter = {
      async *stream(request) {
        childRequests.push(request);
        if (childRequests.length === 1) await finishFirst.promise;
        yield { type: 'text_delta', text: 'Checked receipts' };
        yield finish;
      },
    };
    const f = await fixture(parent, child);
    const finishExecution = f.store.finishExecution.bind(f.store);
    f.store.finishExecution = async (input) => {
      if (input.executionId === first?.dispatch_id) {
        settling.resolve();
        await releaseSettlement.promise;
        return finishExecution(
          outcome === 'succeeded'
            ? input
            : {
                ...input,
                status: outcome,
                result: { outcome, content: `Fixture carrier became ${outcome}` },
              },
        );
      }
      return finishExecution(input);
    };
    const apply = f.store.applyAgentCommand.bind(f.store);
    f.store.applyAgentCommand = async (input) => {
      try {
        return await apply(input);
      } catch (error) {
        if (error instanceof AgentError && error.code === 'agent_target_settling')
          triedWhileSettling.resolve();
        throw error;
      }
    };
    const carriers = async () =>
      (await f.store.listExecutions('root')).filter(({ childSessionId }) => childSessionId);
    try {
      await f.submit();
      await Promise.race([
        triedWhileSettling.promise,
        f.runtime.waitForCommand('work', { timeoutMs: 4000 }).then(() => {
          throw Error('follow-up had to wait for settlement');
        }),
      ]);
      const [original] = await carriers();
      const childId = original!.childSessionId!;
      const view = await f.store.getView(childId);
      expect(original).toMatchObject({ id: first.dispatch_id, status: 'running' });
      expect(view.runs).toHaveLength(1);
      expect(view.runs[0]).toMatchObject({ status: 'completed', isActive: false });
      expect(await carriers()).toHaveLength(1);
      releaseSettlement.resolve();
      await f.runtime.waitForCommand('work', { timeoutMs: 5000 });
      if (outcome === 'succeeded') {
        expect(follow).toMatchObject({
          accepted: true,
          target: first.target,
          state: 'running',
          mode: 'new_turn',
        });
        expect(follow.dispatch_id).not.toBe(first.dispatch_id);
        expect(await carriers()).toHaveLength(2);
        expect(await f.store.getExecution(follow.dispatch_id)).toMatchObject({
          childSessionId: childId,
        });
        await eventually(async () => childRequests.length === 2 || undefined);
        expect(
          childRequests[1]!.messages.filter(({ content }) => content === continuation),
        ).toHaveLength(1);
        expect((await f.store.getView(childId)).runs).toHaveLength(2);
      } else {
        expect(follow).toMatchObject({
          accepted: false,
          error: { code: outcome === 'cancelled' ? 'target_changed' : 'recovery_required' },
        });
        expect(await carriers()).toHaveLength(1);
        expect(childRequests).toHaveLength(1);
        expect((await f.store.getView(childId)).runs).toHaveLength(1);
      }
    } finally {
      finishFirst.resolve();
      releaseSettlement.resolve();
      await f.close();
    }
  }, 10000);
