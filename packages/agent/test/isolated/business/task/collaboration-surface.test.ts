import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createFixedModel, type ModelAdapter, type ModelEvent } from '@kite-ai/ai';
import { createArtifactStore } from '../../../../src/artifacts';
import { createTaskExtension } from '../../../../src/extensions/task';
import { createRuntime } from '../../../../src/runtime';
import { openSqliteStore } from '../../../../src/sqlite';
import { call, finish } from './collaboration-surface/fixture';
import { registerMessagesTests } from './collaboration-surface/messages.cases';

registerMessagesTests();

for (const confirmed of [false, true])
  test(`parent sees ${confirmed ? 'confirmed cancellation' : 'only the pending stop'} on the next Model request`, async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-agent-interrupt-model-')));
    const profile = { dataRoot: join(root, 'data'), profile: 'test' };
    const store = await openSqliteStore(profile);
    const expectedStoreId = (await store.getMetadata()).storeId;
    const identity = { expectedStoreId, sessionId: 'root', subjectId: 'owner' };
    const childStarted = Promise.withResolvers<void>();
    const childMayStop = Promise.withResolvers<void>();
    let selectedInterrupt = false;
    let childStoppedDuringAssembly = false;
    let dispatchId = '';
    let parentStep = 0;
    const parentRequests: Parameters<ModelAdapter['stream']>[0][] = [];
    const getModelContext = store.getModelContext.bind(store);
    store.getModelContext = async (query) => {
      const page = await getModelContext(query);
      if (
        confirmed &&
        query.sessionId === 'root' &&
        page.messages.some(({ toolCallId }) => toolCallId === 'stop-review')
      )
        selectedInterrupt = true;
      return page;
    };
    const runtime = createRuntime({
      store,
      artifacts: createArtifactStore({ profile, store }),
      model: {
        async *stream(request) {
          parentRequests.push(request);
          const step = parentStep++;
          if (step === 0) {
            yield* call('spawn_agent', { task_name: 'Refund review', message: 'Check refunds.' });
            return;
          }
          if (step === 1) {
            const spawn = JSON.parse(request.messages.find(({ role }) => role === 'tool')!.content);
            dispatchId = spawn.dispatch_id;
            await childStarted.promise;
            yield* call('interrupt_agent', { target: spawn.target }, 'stop-review');
            return;
          }
          if (step === 2)
            expect((await store.getExecution(dispatchId))?.status).toBe(
              confirmed ? 'cancelled' : 'running',
            );
          yield { type: 'text_delta', text: 'I have recorded the status of the refund review.' };
          yield finish;
        },
      },
      modelId: 'parent',
      modelConcurrency: 2,
      sources: {
        async capture(request) {
          if (request.sessionId === 'root' && selectedInterrupt && !childStoppedDuringAssembly) {
            expect((await store.getExecution(dispatchId))?.status).toBe('running');
            childMayStop.resolve();
            const deadline = Date.now() + 3000;
            while ((await store.getExecution(dispatchId))?.status !== 'cancelled') {
              if (Date.now() >= deadline) throw Error('The original child did not stop.');
              await Bun.sleep(10);
            }
            childStoppedDuringAssembly = true;
          }
          return [];
        },
      },
      extensions: [
        createTaskExtension({
          roles: [{ id: 'worker', configurationId: 'worker', description: 'Review records' }],
        }),
      ],
      permissions: { authorize: async () => ({ allowed: true, revision: 'test' }) },
      childConfigurations: [
        {
          id: 'worker',
          version: '1',
          model: {
            async *stream() {
              childStarted.resolve();
              await childMayStop.promise;
              yield finish;
            },
          },
          modelId: 'child',
          toolIds: [],
          snapshot: {},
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
        title: 'Review',
      });
      await runtime.submitCommand({
        ...identity,
        commandId: 'work',
        request: {
          kind: 'run.start',
          content: 'Coordinate the review and stop it if it is running.',
        },
      });
      const command = await runtime.waitForCommand('work', { timeoutMs: 6000 });
      expect((await store.getRun((command.receipt as { runId: string }).runId))?.status).toBe(
        'completed',
      );
      expect(childStoppedDuringAssembly).toBe(confirmed);
      const stop = (await store.listExecutions('root')).find(
        ({ callId }) => callId === 'stop-review',
      )!;
      const saved = stop.result as { content: string };
      expect(JSON.parse(saved.content)).toMatchObject({
        state: 'running',
        outcome: 'cancel_requested',
      });
      expect(saved.content).not.toContain('observed_outcome');
      const nextRequest = parentRequests[2]!;
      const next = nextRequest.messages.find(({ toolCallId }) => toolCallId === 'stop-review')!;
      expect(next.sourceIds).toEqual([stop.id]);
      const body = JSON.parse(next.content);
      expect(body).toMatchObject({
        state: 'running',
        outcome: 'cancel_requested',
        dispatch_id: dispatchId,
      });
      expect(body.observed_outcome).toBe(confirmed ? 'cancelled' : undefined);
      expect(body.status_note).toBe(
        confirmed ? 'The child Agent has stopped this assignment.' : undefined,
      );
      const sealed = await runtime.readModelInput({
        ...identity,
        executionId: nextRequest.requestId,
      });
      expect(
        sealed.request.messages.find(({ toolCallId }) => toolCallId === 'stop-review'),
      ).toEqual(next);
    } finally {
      childMayStop.resolve();
      await runtime.close();
      await store.close();
      rmSync(root, { recursive: true, force: true });
    }
  }, 12000);

test('later ordinary turn can guide, message and interrupt its existing direct child with current tool authority', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-collaboration-work-')));
  const store = await openSqliteStore({ dataRoot: join(root, 'data'), profile: 'test' });
  const storeId = (await store.getMetadata()).storeId;
  let a = 0,
    b = 0,
    childCalls = 0,
    agentId = '',
    target = '';
  const results: unknown[] = [];
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const parent: ModelAdapter = {
    async *stream(request) {
      const last = request.messages.filter((message) => message.role === 'tool').at(-1);
      const body = last ? JSON.parse(last.content) : null;
      const isB = request.messages.some(
        (message) => message.role === 'user' && message.content === 'New task: Independent B',
      );
      let events: ModelEvent[];
      if (!isB) {
        if (a++ === 0)
          events = call('spawn_agent', {
            task_name: 'Assignment A',
            message: 'Original A assignment',
          });
        else {
          target = body.target;
          agentId = (await store.getExecution(body.dispatch_id))!.childSessionId!;
          events = [finish];
        }
      } else {
        if (body) results.push(body);
        switch (b++) {
          case 0:
            events = call('follow_up_agent', {
              target,
              message: 'Guide the existing child',
            });
            break;
          case 1:
            events = call('send_agent_message', {
              target,
              message: 'Context from the current parent turn',
            });
            break;
          case 2:
            events = call('interrupt_agent', { target });
            break;
          default:
            release();
            events = [finish];
        }
      }
      for (const event of events) yield event;
    },
  };
  const child: ModelAdapter = {
    async *stream() {
      if (++childCalls === 1) await gate;
      yield finish;
    },
  };
  const runtime = createRuntime({
    store,
    artifacts: createArtifactStore({
      profile: { dataRoot: join(root, 'data'), profile: 'test' },
      store,
    }),
    model: parent,
    modelId: 'parent',
    modelConcurrency: 3,
    extensions: [
      createTaskExtension({
        roles: [{ id: 'worker', configurationId: 'worker', description: 'General child' }],
      }),
    ],
    permissions: {
      async authorize() {
        return { allowed: true, revision: '1' };
      },
    },
    childConfigurations: [
      { id: 'worker', version: '1', model: child, modelId: 'child', toolIds: [], snapshot: {} },
    ],
  });
  try {
    await runtime.createWorkspace({
      expectedStoreId: storeId,
      id: 'w',
      rootUri: pathToFileURL(root).href,
      name: 'temp',
    });
    await runtime.createSession({
      expectedStoreId: storeId,
      commandId: 'create',
      sessionId: 'root',
      workspaceId: 'w',
      subjectId: 'owner',
      title: 'work',
    });
    await runtime.submitCommand({
      expectedStoreId: storeId,
      commandId: 'A',
      sessionId: 'root',
      subjectId: 'owner',
      request: { kind: 'run.start', content: 'Original A' },
    });
    await runtime.waitForCommand('A', { timeoutMs: 10000 });
    const activeDeadline = Date.now() + 5000;
    while (childCalls !== 1 && Date.now() < activeDeadline) await Bun.sleep(5);
    expect(childCalls).toBe(1);
    await runtime.submitCommand({
      expectedStoreId: storeId,
      commandId: 'B',
      sessionId: 'root',
      subjectId: 'owner',
      request: { kind: 'run.start', content: 'New task: Independent B' },
    });
    const result = await runtime.waitForCommand('B', { timeoutMs: 25000 });
    expect(results).toEqual([
      expect.objectContaining({ accepted: true, target, state: 'running' }),
      expect.objectContaining({ accepted: true, target, mode: 'steer' }),
      expect.objectContaining({ accepted: true, delivery: 'queued' }),
      expect.objectContaining({ accepted: true, target, outcome: 'cancel_requested' }),
    ]);
    expect((await store.getRun((result.receipt as { runId: string }).runId))?.status).toBe(
      'completed',
    );
    expect(childCalls).toBe(1);
    const carriers = (await store.listExecutions('root')).filter(
      (execution) => execution.childSessionId === agentId,
    );
    expect(carriers).toHaveLength(1);
    expect(carriers[0]).toMatchObject({ rootWorkCommandId: 'A', status: 'cancelled' });
    expect(
      (
        await store.listAgentMessages({
          expectedStoreId: storeId,
          sessionId: agentId,
          subjectId: 'owner',
        })
      ).items,
    ).toHaveLength(1);
  } finally {
    release();
    await runtime.close();
    await store.close();
    rmSync(root, { recursive: true, force: true });
  }
}, 30000);

test('public schema is exactly six closed collaboration tools, with optional registered agent types and sustained mailbox waiting', async () => {
  const { createModelToolSurface } = await import('../../../../src/model-tools');
  const surface = (presets?: string[]) => {
    const tools = createTaskExtension({
      roles: [
        { id: 'worker', configurationId: 'worker', description: 'General child' },
        { id: 'read_only', configurationId: 'read_only', description: 'Trusted read-only preset' },
      ],
      ...(presets ? { presets } : {}),
    }).tools!;
    return createModelToolSurface(
      {
        modelId: 'fixed',
        requestId: 'schema',
        messages: [],
        tools: tools.map((tool) => ({
          id: tool.id,
          definitionVersion: tool.version,
          description: tool.description,
          inputSchema: tool.inputSchema,
        })),
      },
      new Map(tools.map((tool) => [tool.id, tool])),
    );
  };
  const general = surface();
  expect(general.tools.map((tool) => tool.id).sort()).toEqual([
    'follow_up_agent',
    'interrupt_agent',
    'list_agents',
    'send_agent_message',
    'spawn_agent',
    'wait_agent',
  ]);
  const spawn = general.tools.find((tool) => tool.id === 'spawn_agent')!;
  expect(spawn.inputSchema.required).toEqual(['message', 'task_name']);
  expect(Object.keys(spawn.inputSchema.properties!)).toEqual(['message', 'task_name']);
  expect(spawn.inputSchema.additionalProperties).toBe(false);
  expect(spawn.description).toContain('Pass task_name and message at the top level.');
  expect(spawn.description).toContain('Default role worker: General child');
  expect(spawn.description).not.toContain('Trusted read-only preset');
  const followUp = general.tools.find((tool) => tool.id === 'follow_up_agent')!;
  expect(followUp.inputSchema.required).toEqual(['target', 'message']);
  expect(followUp.inputSchema.additionalProperties).toBe(false);
  expect(followUp.description).toContain('same session');
  expect(followUp.description).toContain('Pass only target and message.');
  const message = general.tools.find((tool) => tool.id === 'send_agent_message')!;
  expect(message.inputSchema.required).toEqual(['message']);
  expect(message.inputSchema.additionalProperties).toBe(false);
  expect(message.description).toContain('just message to reach its direct parent');
  expect(message.description).toContain('A main agent specifies the direct child as target');
  expect(message.description).toContain('does not start a new turn');
  expect(message.description).toContain('Use follow_up_agent to assign work');
  expect(message.description).toContain('final reply delivers its completed work separately');
  expect(message.description).not.toContain('30000');
  const preset = surface(['read_only']);
  expect(
    preset.tools.find((tool) => tool.id === 'spawn_agent')!.inputSchema.properties,
  ).toMatchObject({
    agent_type: {
      enum: ['read_only'],
      description: expect.stringContaining('read_only: Trusted read-only preset'),
    },
  });
  for (const name of [
    'run_agent',
    'read_agent',
    'followup_agent',
    'wait_agents',
    'wait_agent_event',
    'cancel_agent_task',
  ])
    expect(general.decode({ id: 'old', name, arguments: '{}' }).model?.error).toBe(
      'tool_not_available',
    );
  expect(
    preset.decode({
      id: 'unknown',
      name: 'spawn_agent',
      arguments: '{"task_name":"Verify","message":"read","agent_type":"invented"}',
    }).model?.error,
  ).toBe('invalid_tool_arguments');
  expect(
    general.decode({
      id: 'identity',
      name: 'spawn_agent',
      arguments: '{"task_name":"Verify","message":"read","key":"forged"}',
    }).model?.error,
  ).toBe('invalid_tool_arguments');
  for (const input of [{}, { timeout_ms: 0 }, { timeout_ms: 30001 }])
    expect(
      general.decode({ id: 'wait', name: 'wait_agent', arguments: JSON.stringify(input) }).model
        ?.error,
    ).toBeUndefined();
  expect(
    general.tools.find((tool) => tool.id === 'wait_agent')!.inputSchema.properties,
  ).not.toHaveProperty('task_ids');
});

test('wrapped spawn arguments produce a targeted model error and only valid calls start children', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-spawn-argument-feedback-')));
  const store = await openSqliteStore({ dataRoot: join(root, 'data'), profile: 'fixture' });
  const expectedStoreId = (await store.getMetadata()).storeId;
  const assignments = [
    { task_name: '金额对账', message: '核对支付金额和退款流水。' },
    { task_name: '旧版兼容', message: '检查旧客户端的退款状态。' },
    { task_name: '回滚方案', message: '检查回滚步骤能否保留已入账退款。' },
    { task_name: '客服口径', message: '核对退款状态与客服说明。' },
  ].map((input) => ({ ...input, agent_type: 'explore' }));
  const wrapped = assignments.slice(2).map((parameters) => ({
    agent_type: parameters.agent_type,
    parameters,
    task_name: parameters.task_name,
  }));
  const finishChildren = Promise.withResolvers<void>();
  const model = createFixedModel([
    [
      call('spawn_agent', assignments[0], 'reconcile')[0]!,
      call('spawn_agent', assignments[1], 'compatibility')[0]!,
      call('spawn_agent', wrapped[0], 'wrapped-rollback')[0]!,
      call('spawn_agent', wrapped[1], 'wrapped-support')[0]!,
      { ...finish, reason: 'tool_calls' },
    ],
    [
      call('spawn_agent', assignments[2], 'rollback')[0]!,
      call('spawn_agent', assignments[3], 'support')[0]!,
      { ...finish, reason: 'tool_calls' },
    ],
    [{ type: 'text_delta', text: '四项核查均已分派。' }, finish],
  ]);
  const runtime = createRuntime({
    store,
    model,
    modelId: 'parent',
    modelConcurrency: 5,
    extensions: [
      createTaskExtension({
        roles: [{ id: 'explore', configurationId: 'explore', description: 'Read-only review' }],
        presets: ['explore'],
      }),
    ],
    permissions: { authorize: async () => ({ allowed: true, revision: 'owned-fixture' }) },
    childConfigurations: [
      {
        id: 'explore',
        version: '1',
        model: {
          async *stream() {
            await finishChildren.promise;
            yield { type: 'text_delta', text: '完成。' };
            yield finish;
          },
        },
        modelId: 'child',
        toolIds: [],
        snapshot: {},
      },
    ],
  });
  try {
    await runtime.createWorkspace({
      expectedStoreId,
      id: 'w',
      rootUri: pathToFileURL(root).href,
      name: 'fixture',
    });
    const identity = { expectedStoreId, sessionId: 'root', subjectId: 'owner' };
    await runtime.createSession({
      ...identity,
      commandId: 'create',
      workspaceId: 'w',
      title: '退款上线评审',
    });
    await runtime.submitCommand({
      ...identity,
      commandId: 'work',
      request: { kind: 'run.start', content: '请让子 Agent 分头查退款上线的四项准备。' },
    });
    const command = await runtime.waitForCommand('work', { timeoutMs: 5000 });
    expect(await store.getRun((command.receipt as { runId: string }).runId)).toMatchObject({
      status: 'completed',
    });

    const requests = model.requests;
    expect(requests).toHaveLength(3);
    const spawn = requests[0]!.tools.find(({ id }) => id === 'spawn_agent')!;
    expect(spawn.description).toContain(
      'Pass task_name, message, and optional agent_type at the top level.',
    );
    const executions = await store.listExecutions('root');
    const calls = executions.filter(({ definitionId }) => definitionId === 'task.spawn');
    expect(calls).toHaveLength(6);
    const carriers = executions.filter(({ childSessionId }) => childSessionId);
    expect(carriers).toHaveLength(4);
    const savedSlots = [];
    for (const carrier of carriers) {
      const spawn = await store.getExecution(carrier.parentExecutionId!);
      expect(spawn?.agentSpawnDisplay).toMatchObject({
        dispatchId: carrier.id,
        childSessionId: carrier.childSessionId,
      });
      savedSlots.push(spawn?.agentSpawnDisplay?.iconSlot);
    }
    expect([...savedSlots].sort()).toEqual([0, 1, 2, 3]);
    const db = new Database(join(root, 'data', 'fixture', 'core.db'));
    try {
      // Simulate an older store without the saved slot, retaining the original carrier order.
      expect(
        db.run(`UPDATE command SET receipt_json=json_remove(receipt_json,'$.iconSlot')
        WHERE kind='operation.agent' AND json_type(receipt_json,'$.iconSlot')='integer'`).changes,
      ).toBe(4);
    } finally {
      db.close();
    }
    for (const [index, carrier] of carriers.entries()) {
      const spawn = await store.getExecution(carrier.parentExecutionId!);
      expect(spawn?.agentSpawnDisplay?.iconSlot).toBe(savedSlots[index]);
    }
    const schemaError =
      'The required message field belongs at the top level. Move it out of parameters and omit the parameters object.';
    for (const [index, id] of ['wrapped-rollback', 'wrapped-support'].entries()) {
      const execution = calls.find(({ callId }) => callId === id)!;
      expect(execution).toMatchObject({
        status: 'failed',
        input: wrapped[index]!,
        result: {
          content: 'invalid_tool_arguments',
          details: { code: 'invalid_tool_arguments', schemaError },
        },
      });
      expect(execution.authorization?.dispatched).not.toBe(true);
      expect(carriers.some(({ parentExecutionId }) => parentExecutionId === execution.id)).toBe(
        false,
      );
      const message = requests[1]!.messages.find(({ toolCallId }) => toolCallId === id)!;
      expect(message.sourceIds).toEqual([execution.id]);
      expect(message.content).toContain(schemaError);
      expect(message.content).not.toContain(wrapped[index]!.parameters.message);
    }
    for (const id of ['reconcile', 'compatibility', 'rollback', 'support']) {
      const execution = calls.find(({ callId }) => callId === id)!;
      expect(execution.status).toBe('succeeded');
      expect(
        carriers.filter(({ parentExecutionId }) => parentExecutionId === execution.id),
      ).toHaveLength(1);
    }
  } finally {
    finishChildren.resolve();
    await runtime.close();
    await store.close();
    rmSync(root, { recursive: true, force: true });
  }
}, 10000);

test('mailbox wait wakes for a durable raw human input before business application', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-collaboration-human-wait-')));
  const store = await openSqliteStore({ dataRoot: join(root, 'data'), profile: 'test' });
  const expectedStoreId = (await store.getMetadata()).storeId;
  const identity = { expectedStoreId, sessionId: 'parent', subjectId: 'owner' };
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let calls = 0;
  const parent: ModelAdapter = {
    async *stream() {
      const turn = calls++;
      if (turn === 0) {
        yield* call('spawn_agent', { task_name: 'Held child', message: 'Wait for cancellation' });
      } else if (turn === 1) yield* call('wait_agent', { timeout_ms: 30000 });
      else {
        await gate;
        yield { type: 'text_delta', text: 'finished' };
        yield finish;
      }
    },
  };
  const runtime = createRuntime({
    store,
    artifacts: createArtifactStore({
      profile: { dataRoot: join(root, 'data'), profile: 'test' },
      store,
    }),
    model: parent,
    modelId: 'parent',
    extensions: [
      createTaskExtension({
        roles: [{ id: 'worker', configurationId: 'worker', description: 'trusted' }],
      }),
    ],
    permissions: {
      async authorize() {
        return { allowed: true, revision: 'fixture' };
      },
    },
    modelConcurrency: 2,
    childConfigurations: [
      {
        id: 'worker',
        version: '1',
        model: {
          async *stream() {
            await gate;
            yield finish;
          },
        },
        modelId: 'child',
        toolIds: [],
        snapshot: {},
      },
    ],
  });
  const until = async <T>(read: () => Promise<T | undefined>): Promise<T> => {
    const end = Date.now() + 4000;
    for (;;) {
      const value = await read();
      if (value !== undefined) return value;
      if (Date.now() >= end) throw Error('human_wait_deadline');
      await Bun.sleep(5);
    }
  };
  try {
    await runtime.createWorkspace({
      expectedStoreId,
      id: 'w',
      name: 'private',
      rootUri: pathToFileURL(root).href,
    });
    await runtime.createSession({
      ...identity,
      commandId: 'create',
      workspaceId: 'w',
      title: 'wait',
    });
    await runtime.submitCommand({
      ...identity,
      commandId: 'work',
      request: { kind: 'run.start', content: 'Wait for collaborator events' },
    });
    const waiting = await until(async () =>
      (await store.listExecutions('parent')).find(
        (execution) =>
          execution.definitionId === 'task.events' &&
          ['running', 'dispatching'].includes(execution.status),
      ),
    );
    const run = (await store.getRun(waiting.runId!))!;
    const raw = await store.registerHumanCommand({
      ...identity,
      commandId: 'public-input',
      request: {
        kind: 'input.steer',
        content: 'Consider this input now',
        targetRunId: run.id,
        contextSelectionId: run.contextSelectionId,
      },
    });
    expect(raw.receipt).toMatchObject({ outcome: 'human_input_pending' });
    expect(
      (await store.listPendingInputs({ ...identity, kind: 'input.steer', targetRunId: run.id }))
        .commands,
    ).toHaveLength(0);
    const settled = await until(async () => {
      const execution = await store.getExecution(waiting.id);
      return execution?.status === 'succeeded' ? execution : undefined;
    });
    expect(JSON.parse((settled.result as { content: string }).content)).toEqual({
      reason: 'input',
      events: [],
    });
    expect((await store.getCommand('public-input'))!.receipt).toMatchObject({
      outcome: 'human_input_pending',
    });
    await runtime.cancelRun({ ...identity, commandId: 'cancel', runId: run.id });
    release();
    await runtime.waitForCommand('work', { timeoutMs: 4000 });
  } finally {
    release();
    await runtime.close();
    await store.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('command error projection distinguishes rejected and unverified receipts without leaking diagnostics to the model', async () => {
  const { AgentError } = await import('../../../../src/storage/types');
  const extension = createTaskExtension({
    roles: [{ id: 'worker', configurationId: 'worker', description: 'trusted' }],
  });
  const spawn = extension.tools!.find((tool) => tool.id === 'task.spawn')!;
  const list = extension.tools!.find((tool) => tool.id === 'task.list')!;
  for (const [error, accepted, code, next] of [
    [
      new AgentError('permission_denied', 'private policy /root/secret'),
      false,
      'permission_denied',
      'resolve_permission',
    ],
    [
      new Error('credential=private-secret; uncertain storage acknowledgement'),
      null,
      'receipt_unverifiable',
      'inspect_original',
    ],
    [new AgentError('cancel_requested'), null, 'receipt_unverifiable', 'inspect_original'],
  ] as const) {
    const context = {
      executionId: 'invocation',
      operations: {
        async ensure() {
          throw error;
        },
      },
    } as unknown as import('../../../../src/extensions').ToolContext;
    const result = await spawn.execute({ prompt: 'bounded child request' }, context);
    const body = JSON.parse(result.content);
    expect(body).toMatchObject({ accepted, error: { code, next_action: next } });
    if (accepted === false) expect(body.error.message).toContain('was not accepted');
    else {
      expect(body.error.message).toContain('Acceptance of this Agent request is unknown');
      expect(body.error.message).toContain('Do not repeat it or create a new operation identity');
    }
    expect(result.content).not.toContain('private');
    expect(result.content).not.toContain('credential');
  }
  const result = await list.execute({}, {
    operations: {
      async listStableAgents() {
        throw new AgentError('invalid_cursor');
      },
    },
  } as unknown as import('../../../../src/extensions').ToolContext);
  expect(JSON.parse(result.content)).toMatchObject({
    error: { code: 'invalid_cursor', next_action: 'restart_observation' },
  });
  expect(JSON.parse(result.content)).not.toHaveProperty('accepted');
  expect(JSON.parse(result.content).error.message).toContain('cursor is invalid or ahead');
  const events = extension.tools!.find((tool) => tool.id === 'task.events')!;
  const cancelled = await events.execute({}, {
    operations: {
      async waitAgentEvents() {
        throw new AgentError('cancel_requested');
      },
    },
  } as unknown as import('../../../../src/extensions').ToolContext);
  expect(JSON.parse(cancelled.content)).toEqual({
    error: {
      code: 'operation_cancelled',
      message: 'Agent observation was cancelled.',
      next_action: 'none',
    },
  });
  expect(JSON.parse(cancelled.content)).not.toHaveProperty('accepted');
  expect(JSON.parse(cancelled.content)).not.toHaveProperty('diagnostic');
});

for (const unknown of [false, true])
  test(`actual Task failure explains ${unknown ? 'unknown acceptance' : 'known nonacceptance'} to the next Model without private exception text`, async () => {
    const { AgentError } = await import('../../../../src/storage/types');
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-task-failure-feedback-')));
    const store = await openSqliteStore({ dataRoot: join(root, 'data'), profile: 'fixture' });
    const expectedStoreId = (await store.getMetadata()).storeId;
    const privateMarker = 'PRIVATE_TASK_RECEIPT_FAILURE_DO_NOT_PUBLISH';
    let admissions = 0;
    store.ensureOperation = async () => {
      admissions++;
      throw unknown ? new Error(privateMarker) : new AgentError('permission_denied', privateMarker);
    };
    const model = createFixedModel([
      [
        {
          type: 'tool_call',
          id: 'original-task-call',
          name: 'spawn_agent',
          arguments: JSON.stringify({
            task_name: 'Inspection',
            message: 'Inspect without modifications',
          }),
        },
        { ...finish, reason: 'tool_calls' },
      ],
      [finish],
    ]);
    const runtime = createRuntime({
      store,
      model,
      modelId: 'parent',
      extensions: [
        createTaskExtension({
          roles: [
            { id: 'worker', configurationId: 'worker', description: 'General trusted child' },
          ],
        }),
      ],
      permissions: { authorize: async () => ({ allowed: true, revision: 'owned-fixture' }) },
      childConfigurations: [
        {
          id: 'worker',
          version: '1',
          model: createFixedModel([[finish]]),
          modelId: 'child',
          toolIds: [],
          snapshot: {},
        },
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
        title: 'task receipt failure',
      });
      await runtime.submitCommand({
        expectedStoreId,
        commandId: 'work',
        sessionId: 'root',
        subjectId: 'owner',
        request: { kind: 'run.start', content: 'Delegate one bounded inspection.' },
      });
      await runtime.waitForCommand('work', { timeoutMs: 5000 });
      const execution = (await store.listExecutions('root')).find(
        (item) => item.definitionId === 'task.spawn',
      )!;
      expect(execution.status).toBe('failed');
      const raw = (execution.result as { content: string }).content;
      expect(JSON.parse(raw)).toMatchObject({
        accepted: unknown ? null : false,
        error: { code: unknown ? 'receipt_unverifiable' : 'permission_denied' },
      });
      expect(model.requests).toHaveLength(2);
      const message = model.requests[1]!.messages.find((entry) => entry.role === 'tool')!;
      expect(message).toMatchObject({
        toolCallId: 'original-task-call',
        sourceIds: [execution.id],
      });
      expect(message.content).toContain(raw);
      expect(message.content).toContain(
        unknown
          ? 'Acceptance of this Agent request is unknown'
          : 'This Agent request was not accepted',
      );
      if (unknown)
        expect(message.content).toContain('Do not repeat it or create a new operation identity');
      expect(message.content).not.toContain(privateMarker);
      expect(admissions).toBe(1);
      expect(
        (await store.listExecutions('root')).filter((item) => item.childSessionId),
      ).toHaveLength(0);
    } finally {
      await runtime.close();
      rmSync(root, { recursive: true, force: true });
    }
  });

test('stable idle child mail queues without activation and is adopted once by the exact same-configuration follow-up', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-idle-mail-')));
  const profile = { dataRoot: join(root, 'data'), profile: 'test' };
  const store = await openSqliteStore(profile);
  const storeId = (await store.getMetadata()).storeId;
  const identity = { expectedStoreId: storeId, sessionId: 'root', subjectId: 'owner' };
  const assignment = 'Inspect the original synthetic assignment';
  const taskName = 'Original inspection';
  const mailContent = 'Keep this complete idle-only instruction for the next explicit turn';
  const followUp = 'Continue the same assignment using the queued instruction';
  const childRequests: import('@kite-ai/ai').ModelRequest[] = [];
  let stage = 0,
    agentId = '',
    target = '',
    firstDispatch = '',
    nextDispatch = '';
  let firstCarrier: Awaited<ReturnType<typeof store.getExecution>> = null;
  let firstRunId: string | null = null;
  let queuedMailId = '';
  const child: ModelAdapter = {
    async *stream(request) {
      childRequests.push(structuredClone(request));
      yield { type: 'text_delta', text: `Verified child turn ${childRequests.length}` };
      yield finish;
    },
  };
  const parent: ModelAdapter = {
    async *stream(request) {
      const last = request.messages.filter((message) => message.role === 'tool').at(-1);
      const body = last && stage !== 3 && stage !== 7 ? JSON.parse(last.content) : null;
      let events: ModelEvent[];
      switch (stage++) {
        case 0:
          events = call('spawn_agent', { task_name: taskName, message: assignment });
          break;
        case 1:
          expect(body).toMatchObject({ accepted: true, state: 'running' });
          target = body.target;
          firstDispatch = body.dispatch_id;
          agentId = (await store.getExecution(firstDispatch))!.childSessionId!;
          events = call('wait_agent', { dispatch_ids: [firstDispatch] });
          break;
        case 2:
          // A terminal original carrier returns immediately even before its mailbox notice arrives.
          expect(
            body.reason === 'completed' ||
              body.events.some(
                (event: { dispatch_id: string; kind: string }) =>
                  event.dispatch_id === firstDispatch && event.kind === 'completed',
              ),
          ).toBe(true);
          events = call('list_agents', {});
          break;
        case 3: {
          expect(last?.content).toBe(`${taskName} [${target}] — idle · succeeded`);
          const entry = (
            await store.listStableAgents({
              ...identity,
              extensionId: 'builtin.task',
              agentIds: [agentId],
            })
          ).items[0]!;
          firstCarrier = await store.getExecution(entry.ref.executionId!);
          firstRunId = entry.runId;
          expect(firstCarrier?.status).toBe('succeeded');
          expect((await store.getRun(firstRunId!))?.status).toBe('completed');
          expect(childRequests).toHaveLength(1);
          events = call('send_agent_message', { target, message: mailContent });
          break;
        }
        case 4: {
          // Preserve the actual failed Tool result for the outer red assertion.
          if (body?.accepted !== true) {
            events = [finish];
            break;
          }
          expect(body).toMatchObject({
            accepted: true,
            delivery: 'queued',
            status_note: expect.stringContaining('An idle child stays idle'),
          });
          const mails = await store.listAgentMessages({
            expectedStoreId: storeId,
            sessionId: agentId,
            subjectId: 'owner',
          });
          expect(mails.items).toHaveLength(1);
          const mail = mails.items[0]!;
          queuedMailId = mail.id;
          expect(mail.state).toBe('accepted');
          expect(mail.targetSessionId).toBe(agentId);
          expect(mail.targetRunId).toBeNull();
          const command = (await store.getCommand(mail.id))!;
          expect(command.request).toMatchObject({
            targetRunId: null,
            carrierExecutionId: firstCarrier!.id,
          });
          expect(childRequests).toHaveLength(1);
          expect((await store.getView(agentId)).runs).toHaveLength(1);
          expect((await store.getExecution(firstCarrier!.id))?.status).toBe('succeeded');
          events = call('follow_up_agent', { target, message: followUp });
          break;
        }
        case 5:
          expect(body).toMatchObject({ accepted: true, target, mode: 'new_turn' });
          nextDispatch = body.dispatch_id;
          events = call('wait_agent', { dispatch_ids: [nextDispatch] });
          break;
        case 6:
          expect(body.events).toContainEqual(
            expect.objectContaining({ dispatch_id: nextDispatch, target, kind: 'completed' }),
          );
          events = call('list_agents', {});
          break;
        case 7: {
          expect(last?.content).toBe(`${taskName} [${target}] — idle · succeeded`);
          const { items } = await store.listStableAgents({
            ...identity,
            extensionId: 'builtin.task',
          });
          expect(items).toHaveLength(1);
          expect(items[0]).toMatchObject({
            agentId,
            state: 'idle',
            assignmentSource: { content: assignment },
            currentWorkSource: { content: followUp },
          });
          events = [finish];
          break;
        }
        default:
          throw Error('idle_mail_unexpected_parent_turn');
      }
      for (const event of events) yield event;
    },
  };
  const runtime = createRuntime({
    store,
    artifacts: createArtifactStore({ profile, store }),
    model: parent,
    modelId: 'parent',
    modelConcurrency: 1,
    extensions: [
      createTaskExtension({
        roles: [{ id: 'worker', configurationId: 'worker', description: 'Trusted general child' }],
      }),
    ],
    permissions: { authorize: async () => ({ allowed: true, revision: 'owned-idle-mail' }) },
    childConfigurations: [
      { id: 'worker', version: '1', model: child, modelId: 'child', toolIds: [], snapshot: {} },
    ],
  });
  try {
    await runtime.createWorkspace({
      expectedStoreId: storeId,
      id: 'w',
      name: 'private',
      rootUri: pathToFileURL(root).href,
    });
    await runtime.createSession({
      ...identity,
      commandId: 'create',
      workspaceId: 'w',
      title: 'idle mail',
    });
    await runtime.submitCommand({
      ...identity,
      commandId: 'work',
      request: { kind: 'run.start', content: 'Coordinate the original assignment' },
    });
    const command = await runtime.waitForCommand('work', { timeoutMs: 25000 });
    const executions = await store.listExecutions('root');
    const messageExecution = executions.find(
      (execution) => execution.definitionId === 'task.message',
    );
    expect(messageExecution?.result).toMatchObject({
      outcome: 'succeeded',
      details: { accepted: true, delivery: 'queued' },
    });
    expect((await store.getRun((command.receipt as { runId: string }).runId))?.status).toBe(
      'completed',
    );
    expect(stage).toBe(8);
    expect(childRequests).toHaveLength(2);
    const carriers = executions.filter((execution) => execution.childSessionId === agentId);
    expect(carriers).toHaveLength(2);
    expect(carriers.every((execution) => execution.status === 'succeeded')).toBe(true);
    expect(carriers[0]!.id).toBe(firstCarrier!.id);
    expect(carriers[1]!.id).not.toBe(firstCarrier!.id);
    expect(carriers[1]!.childConfiguration).toEqual(firstCarrier!.childConfiguration);
    expect(carriers[1]!.rootWorkCommandId).toBe(firstCarrier!.rootWorkCommandId);
    expect((await store.getExecution(firstCarrier!.id))?.result).toEqual(firstCarrier!.result);
    const childRuns = (await store.getView(agentId)).runs;
    expect(childRuns).toHaveLength(2);
    const successor = childRuns.find((run) => run.id !== firstRunId)!;
    expect(successor.status).toBe('completed');
    const adopted = childRequests[1]!.messages.filter((message) =>
      message.sourceIds?.includes(queuedMailId),
    );
    expect(adopted).toHaveLength(1);
    expect(adopted[0]!.content).toContain(mailContent);
    expect(
      childRequests[0]!.messages.some((message) => message.sourceIds?.includes(queuedMailId)),
    ).toBe(false);
    expect(
      (await store.listMessages(agentId)).filter((message) =>
        message.sourceIds?.includes(queuedMailId),
      ),
    ).toHaveLength(1);
    const mails = await store.listAgentMessages({
      expectedStoreId: storeId,
      sessionId: agentId,
      subjectId: 'owner',
    });
    expect(mails.items).toHaveLength(1);
    expect(mails.items[0]).toMatchObject({
      id: queuedMailId,
      state: 'received',
      targetRunId: null,
      receivedRunId: successor.id,
    });
    const childModel = (await store.listExecutions(agentId)).filter(
      (execution) => execution.kind === 'model' && execution.runId === successor.id,
    );
    expect(childModel).toHaveLength(1);
    const saved = await runtime.readModelInput({
      expectedStoreId: storeId,
      sessionId: agentId,
      subjectId: 'owner',
      executionId: childModel[0]!.id,
    });
    expect(
      saved.request.messages.filter((message) => message.sourceIds?.includes(queuedMailId)),
    ).toHaveLength(1);
  } finally {
    await runtime.close();
    await store.close();
    rmSync(root, { recursive: true, force: true });
  }
}, 30000);
