import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createFixedModel, type ModelAdapter, type ModelEvent } from '@kite-ai/ai';
import { createArtifactStore } from '../../../../src/artifacts';
import { createTaskExtension } from '../../../../src/extensions/task';
import { agentContractSource } from '../../../../src/model-context';
import { modelIdentifier } from '../../../../src/model-identifier';
import { createRuntime } from '../../../../src/runtime';
import { openSqliteStore } from '../../../../src/sqlite';

const finish: Extract<ModelEvent, { type: 'finish' }> = {
  type: 'finish',
  reason: 'stop',
  usage: { inputTokens: 1, outputTokens: 1 },
};
function openFaultDatabase(path: string) {
  const database = new Database(path);
  // Match the live engine's bounded writer policy for isolated SQL fault setup.
  database.run('PRAGMA busy_timeout=1000');
  return database;
}
const call = (name: string, input: unknown, id: string = crypto.randomUUID()): ModelEvent[] => [
  { type: 'tool_call', id, name, arguments: JSON.stringify(input) },
  { ...finish, reason: 'tool_calls' },
];

// Only these private owner-contract tests may address the exact work reference and cursor.
// Keep production extension/tool identity, schema, dispatch, result and recovery intact;
// expose them to the fixed fixture model under distinct names, never as public Agent tools.
function createExactTaskFixture(options: Parameters<typeof createTaskExtension>[0]) {
  const task = createTaskExtension(options);
  const names: Record<string, string> = {
    'task.spawn': 'fixture_exact_spawn_agent',
    'task.follow_up': 'fixture_exact_follow_up_agent',
    'task.interrupt': 'fixture_exact_interrupt_agent',
    'task.events': 'fixture_exact_wait_agent_events',
    'task.list': 'fixture_exact_list_agents',
  };
  return {
    ...task,
    tools: task.tools?.map((tool) => {
      const name = names[tool.id];
      return name
        ? {
            ...tool,
            model: { name, snakeCase: true, resultVersion: 'fixture-1' },
            formatModelResult: undefined,
          }
        : tool;
    }),
  };
}

test('managed Agent waits isolate target sets and resume committed receipts after reopening SQLite', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-agent-wait-resume-')));
  const profile = { dataRoot: join(root, 'data'), profile: 'test' };
  let store = await openSqliteStore(profile);
  const expectedStoreId = (await store.getMetadata()).storeId;
  const identity = { expectedStoreId, sessionId: 'root', subjectId: 'owner' };
  const mailbox = { ...identity, extensionId: 'builtin.task' };
  const childAGate = Promise.withResolvers<void>();
  let childA = { id: '', work: '' };
  let childB = { id: '', work: '' };
  let checkedBeforeCommit = false;
  let initialStage = 0;
  let resumedStage = 0;

  const child: ModelAdapter = {
    async *stream(request) {
      if (
        request.messages.some((message) => message.role === 'user' && message.content === 'Child A')
      )
        await childAGate.promise;
      yield { type: 'text_delta', text: 'Completed the assigned work.' };
      yield finish;
    },
  };
  const startRuntime = (model: ModelAdapter) =>
    createRuntime({
      store,
      artifacts: createArtifactStore({ profile, store }),
      model,
      modelId: 'parent',
      modelConcurrency: 4,
      sources: { capture: async () => [agentContractSource(root)] },
      extensions: [
        createExactTaskFixture({
          roles: [{ id: 'worker', configurationId: 'worker', description: 'Worker' }],
        }),
      ],
      permissions: { authorize: async () => ({ allowed: true, revision: 'actual' }) },
      childConfigurations: [
        { id: 'worker', version: '1', model: child, modelId: 'child', toolIds: [], snapshot: {} },
      ],
    });
  const readCompletions = async (count: number) => {
    const deadline = Date.now() + 4000;
    do {
      const { events } = await store.listAgentEvents(mailbox);
      const completed = events.filter((event) => event.kind === 'completed');
      if (completed.length >= count) return completed;
      await Bun.sleep(10);
    } while (Date.now() < deadline);
    throw Error(`Expected ${count} persisted child completions`);
  };
  const wait = (workRefs?: string[], id?: string) =>
    call(
      'fixture_exact_wait_agent_events',
      { ...(workRefs ? { work_refs: workRefs } : {}), wait_ms: 0 },
      id,
    );
  const receipt = (request: Parameters<ModelAdapter['stream']>[0]) => {
    const tool = request.messages.filter((message) => message.role === 'tool').at(-1);
    return tool ? JSON.parse(tool.content) : undefined;
  };
  const expectWait = (body: ReturnType<typeof JSON.parse>, work: string[]) => {
    expect(body).not.toHaveProperty('next_cursor');
    expect(body).not.toHaveProperty('agentEventObservation');
    expect(body.events.map((event: { work_ref: string }) => event.work_ref)).toEqual(work);
  };
  const finishExecution = store.finishExecution.bind(store);
  store.finishExecution = async (input) => {
    if (input.message?.toolCallId === 'observe-a' && input.status === 'succeeded') {
      const session = (await store.getSession('root'))!;
      const completed = (await readCompletions(2)).find((event) => event.agentId === childA.id)!;
      const page = await store.listAgentEvents({
        ...mailbox,
        observation: {
          contextSelectionId: session.contextSelectionId,
          targets: [{ executionId: completed.workRef!.executionId!, childSessionId: childA.id }],
        },
      });
      expect(page.events.map((event) => event.agentId)).toEqual([childA.id]);
      expect(input.result).toMatchObject({
        details: { agentEventObservation: { nextSeq: completed.seq } },
      });
      checkedBeforeCommit = true;
    }
    return finishExecution(input);
  };
  let runtime = startRuntime({
    async *stream(request) {
      const body = receipt(request);
      switch (initialStage++) {
        case 0: {
          const definition = request.tools.find(
            (tool) => tool.id === 'fixture_exact_wait_agent_events',
          )!;
          expect(Object.keys(definition.inputSchema.properties!)).toEqual([
            'work_refs',
            'cursor',
            'wait_ms',
          ]);
          const instructions = request.messages
            .filter((message) => message.role === 'system')
            .map((message) => message.content)
            .join('\n');
          expect(definition.inputSchema.properties).toMatchObject({ work_refs: { type: 'array' } });
          expect(definition.description).toContain(
            'An empty timeout does not establish failure or completion',
          );
          expect(instructions).not.toContain('An empty timeout');
          expect(instructions).not.toContain('next_cursor');
          yield* call('fixture_exact_spawn_agent', { prompt: 'Child A' });
          break;
        }
        case 1:
          childA = { id: body.agent_id, work: body.work_ref };
          yield* call('fixture_exact_spawn_agent', { prompt: 'Child B' });
          break;
        case 2:
          childB = { id: body.agent_id, work: body.work_ref };
          expect((await readCompletions(1)).map((event) => event.agentId)).toEqual([childB.id]);
          childAGate.resolve();
          expect((await readCompletions(2)).map((event) => event.agentId)).toEqual([
            childB.id,
            childA.id,
          ]);
          yield* wait([childA.work], 'observe-a');
          break;
        case 3:
          expectWait(body, [childA.work]);
          yield* wait([childB.work]);
          break;
        case 4:
          expectWait(body, [childB.work]);
          yield* wait([childA.work, childB.work]);
          break;
        case 5:
          expectWait(body, [childB.work, childA.work]);
          yield* wait([childB.work, childA.work]);
          break;
        case 6:
          expect(body).toEqual({ reason: 'completed', events: [] });
          yield* wait();
          break;
        case 7:
          expectWait(body, [childB.work, childA.work]);
          yield finish;
          break;
        default:
          throw Error('Unexpected initial model request');
      }
    },
  });
  const run = async (commandId: string) => {
    await runtime.submitCommand({
      ...identity,
      commandId,
      request: { kind: 'run.start', content: commandId },
    });
    const completed = await runtime.waitForCommand(commandId, { timeoutMs: 12000 });
    expect(await store.getRun((completed.receipt as { runId: string }).runId)).toMatchObject({
      status: 'completed',
    });
  };
  try {
    await runtime.createWorkspace({
      expectedStoreId,
      id: 'w',
      rootUri: pathToFileURL(root).href,
      name: 'test',
    });
    await runtime.createSession({
      ...identity,
      commandId: 'create',
      workspaceId: 'w',
      title: 'Waits',
    });
    await run('Observe A then B');
    expect(initialStage).toBe(8);
    expect(checkedBeforeCommit).toBe(true);
    await runtime.close();
    await store.close();

    store = await openSqliteStore(profile);
    let childCWork = '';
    runtime = startRuntime({
      async *stream(request) {
        const body = receipt(request);
        switch (resumedStage++) {
          case 0:
            yield* wait([childA.work]);
            break;
          case 1:
            expect(body).toEqual({ reason: 'completed', events: [] });
            yield* call('fixture_exact_spawn_agent', { prompt: 'Child C' });
            break;
          case 2:
            childCWork = body.work_ref;
            await readCompletions(3);
            yield* wait();
            break;
          case 3:
            expectWait(body, [childCWork]);
            yield finish;
            break;
          default:
            throw Error('Unexpected resumed model request');
        }
      },
    });
    await run('Continue observations after restart');
    expect(resumedStage).toBe(4);
  } finally {
    childAGate.resolve();
    await runtime.close();
    await store.close();
    rmSync(root, { recursive: true, force: true });
  }
}, 25000);

test('exact work references keep old completion separate and cannot interrupt a new active turn', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-exact-agent-work-')));
  const profile = { dataRoot: join(root, 'data'), profile: 'test' };
  const store = await openSqliteStore(profile);
  const storeId = (await store.getMetadata()).storeId;
  let stage = 0,
    childCalls = 0,
    agentId = '',
    oldWork = '',
    newWork = '',
    interrupted = false;
  let active!: () => void;
  const childActive = new Promise<void>((resolve) => {
    active = resolve;
  });
  let snapshotStarted = 0;
  const parent: ModelAdapter = {
    async *stream(request) {
      const last = request.messages.filter((message) => message.role === 'tool').at(-1);
      const encoded = last?.content.includes('Complete artifact body:\n')
        ? last.content.split('Complete artifact body:\n')[1]!
        : last?.content;
      let body: {
        agent_id: string;
        work_ref: string;
        items: { work_ref: string; last_result_work_ref: string }[];
        accepted: boolean;
        reason: string;
      };
      try {
        body = encoded ? JSON.parse(encoded) : null;
      } catch {
        const result = (await store.listExecutions('root'))
          .filter((row) => row.kind === 'tool')
          .at(-1)?.result as { content: string };
        body = JSON.parse(result.content);
      }
      let events: ModelEvent[];
      switch (stage++) {
        case 0:
          events = call('fixture_exact_spawn_agent', { prompt: 'Finish first work' });
          break;
        case 1:
          agentId = body.agent_id;
          oldWork = body.work_ref;
          events = call('fixture_exact_wait_agent_events', {
            work_refs: [oldWork],
            wait_ms: 10000,
          });
          break;
        case 2:
          events = call('fixture_exact_follow_up_agent', {
            agent_id: agentId,
            content: 'Wait until interrupted',
          });
          break;
        case 3:
          newWork = body.work_ref;
          expect(newWork.length).toBeLessThan(35);
          expect(newWork).not.toBe(oldWork);
          await childActive;
          events = call('fixture_exact_interrupt_agent', {
            agent_id: agentId,
            work_ref: `aw_${modelIdentifier('00000000-0000-0000-0000-000000000000')}`,
          });
          break;
        case 4:
          expect(body).toMatchObject({
            accepted: false,
            error: { code: 'invalid_work_reference' },
          });
          expect(interrupted).toBe(false);
          events = call('fixture_exact_list_agents', { agent_ids: [agentId] });
          break;
        case 5:
          expect(body.items[0]).toMatchObject({ work_ref: newWork, last_result_work_ref: oldWork });
          events = call('fixture_exact_interrupt_agent', { agent_id: agentId, work_ref: oldWork });
          break;
        case 6:
          expect(body).toMatchObject({ accepted: false, error: { code: 'target_changed' } });
          expect(interrupted).toBe(false);
          snapshotStarted = Date.now();
          events = call('fixture_exact_wait_agent_events', {
            work_refs: [oldWork],
            wait_ms: 30000,
          });
          break;
        case 7:
          expect(Date.now() - snapshotStarted).toBeLessThan(1500);
          expect(body.reason).toBe('completed');
          expect(interrupted).toBe(false);
          events = call('fixture_exact_interrupt_agent', { agent_id: agentId, work_ref: newWork });
          break;
        case 8:
          expect(body.accepted).toBe(true);
          events = call('fixture_exact_wait_agent_events', {
            work_refs: [newWork],
            wait_ms: 10000,
          });
          break;
        default:
          expect(interrupted).toBe(true);
          events = [finish];
      }
      for (const event of events) yield event;
    },
  };
  const child: ModelAdapter = {
    async *stream(_request, options) {
      if (++childCalls === 2) {
        active();
        await new Promise<void>((resolve) => {
          const stop = () => {
            interrupted = true;
            resolve();
          };
          if (options.signal.aborted) stop();
          else options.signal.addEventListener('abort', stop, { once: true });
        });
        options.signal.throwIfAborted();
      }
      yield finish;
    },
  };
  const runtime = createRuntime({
    store,
    artifacts: createArtifactStore({ profile, store }),
    model: parent,
    modelId: 'parent',
    modelConcurrency: 2,
    extensions: [
      createExactTaskFixture({
        roles: [{ id: 'worker', configurationId: 'worker', description: 'Worker' }],
      }),
    ],
    permissions: { authorize: async () => ({ allowed: true, revision: 'actual' }) },
    childConfigurations: [
      { id: 'worker', version: '1', model: child, modelId: 'child', toolIds: [], snapshot: {} },
    ],
  });
  try {
    await runtime.createWorkspace({
      expectedStoreId: storeId,
      id: 'w',
      rootUri: pathToFileURL(root).href,
      name: 'test',
    });
    await runtime.createSession({
      expectedStoreId: storeId,
      commandId: 'create',
      sessionId: 'root',
      workspaceId: 'w',
      subjectId: 'owner',
      title: 'work refs',
    });
    await runtime.submitCommand({
      expectedStoreId: storeId,
      commandId: 'work',
      sessionId: 'root',
      subjectId: 'owner',
      request: { kind: 'run.start', content: 'Check exact child work' },
    });
    const command = await runtime.waitForCommand('work', { timeoutMs: 10000 });
    expect(
      (await store.listExecutions('root'))
        .filter((row) => row.kind === 'model' && row.status !== 'succeeded')
        .map((row) => row.result),
    ).toEqual([]);
    expect(await store.getRun((command.receipt as { runId: string }).runId)).toMatchObject({
      status: 'completed',
    });
    expect(stage).toBe(10);
    expect(childCalls).toBe(2);
  } finally {
    await runtime.close();
    await store.close();
    rmSync(root, { recursive: true, force: true });
  }
}, 15000);

test('public collaboration tools reuse one child Session, preserve responsibility and observe real completion without consuming it', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-collaboration-')));
  const store = await openSqliteStore({ dataRoot: join(root, 'data'), profile: 'test' });
  const storeId = (await store.getMetadata()).storeId;
  let lostSpawnResponse = false,
    lostFollowUpResponse = false;
  let originalFollowUpInput: Parameters<typeof store.applyAgentCommand>[0] | undefined;
  const ensureOperation = store.ensureOperation.bind(store);
  store.ensureOperation = async (input) => {
    const receipt = await ensureOperation(input);
    if (input.collaborationCompletion && !lostSpawnResponse) {
      lostSpawnResponse = true;
      throw Error('isolated response lost after durable spawn commit');
    }
    return receipt;
  };
  const applyAgentCommand = store.applyAgentCommand.bind(store);
  store.applyAgentCommand = async (input) => {
    originalFollowUpInput ??= input;
    const receipt = await applyAgentCommand(input);
    if (!lostFollowUpResponse) {
      lostFollowUpResponse = true;
      throw Error('isolated response lost after durable follow-up commit');
    }
    return receipt;
  };
  const originalAssignment = `First precise assignment without a name: ${'complete responsibility source '.repeat(1500)} END_ASSIGNMENT`;
  let stage = 0,
    childCalls = 0,
    childId = '',
    childTarget = '',
    firstDispatch = '',
    secondDispatch = '',
    firstWaitSeq = '0';
  const expectedNames = [
    'follow_up_agent',
    'interrupt_agent',
    'list_agents',
    'send_agent_message',
    'spawn_agent',
    'wait_agent',
  ];
  let parentFailure: unknown;
  const parent: ModelAdapter = {
    async *stream(request) {
      try {
        expect(request.tools.map((tool) => tool.id).sort()).toEqual(expectedNames);
        const spawn = request.tools.find((tool) => tool.id === 'spawn_agent')!;
        expect(spawn.description).toContain('Default role worker: General trusted child');
        expect(spawn.inputSchema).toMatchObject({
          properties: {
            agent_type: {
              enum: ['investigator'],
              description: expect.stringContaining('investigator: Custom read-only capabilities'),
            },
          },
        });
        expect(spawn.description).not.toContain('Unopened private role');
        expect(JSON.stringify(spawn.inputSchema)).not.toContain('Unopened private role');
        const last = request.messages.filter((message) => message.role === 'tool').at(-1);
        const encoded = last?.content.includes('Complete artifact body:\n')
          ? last.content.split('Complete artifact body:\n')[1]!
          : last?.content.startsWith('Immutable content references')
            ? last.content.split('\n').at(-1)!
            : last?.content;
        const body = encoded ? JSON.parse(encoded) : null;
        let events: ModelEvent[];
        switch (stage++) {
          case 0:
            events = call('spawn_agent', { message: originalAssignment, task_name: '交付复核' });
            break;
          case 1: {
            expect(body).toMatchObject({ accepted: true, state: 'queued' });
            childTarget = body.target;
            firstDispatch = body.dispatch_id;
            const directory = await store.listStableAgents({
              expectedStoreId: storeId,
              sessionId: 'root',
              subjectId: 'owner',
              extensionId: 'builtin.task',
            });
            childId = directory.items[0]!.agentId;
            expect(childTarget).toBe(`a${directory.items[0]!.seq}`);
            events = call('wait_agent', { timeout_ms: 10000 });
            break;
          }
          case 2: {
            expect(body.reason).toBe('events');
            expect(body.events).toContainEqual(
              expect.objectContaining({
                kind: 'completed',
                target: childTarget,
                dispatch_id: firstDispatch,
              }),
            );
            expect(body).not.toHaveProperty('next_cursor');
            const execution = await store.getExecution(last!.sourceIds![0]!);
            firstWaitSeq = (
              execution?.result as { details: { agentEventObservation: { nextSeq: string } } }
            ).details.agentEventObservation.nextSeq;
            expect(firstWaitSeq).toMatch(/^[1-9][0-9]*$/);
            events = call('list_agents', {});
            break;
          }
          case 3:
            expect(body.items).toHaveLength(1);
            expect(body).not.toHaveProperty('next_cursor');
            expect(body.items[0]).toMatchObject({
              target: childTarget,
              task_name: '交付复核',
              assignment_source: { content: originalAssignment },
              last_outcome: 'succeeded',
            });
            events = call('follow_up_agent', {
              target: childTarget,
              message: 'Continue in the same saved Session',
            });
            break;
          case 4:
            expect(body).toMatchObject({
              accepted: true,
              target: childTarget,
              mode: 'new_turn',
              state: 'queued',
            });
            secondDispatch = body.dispatch_id;
            expect(secondDispatch).not.toBe(firstDispatch);
            events = call('wait_agent', { timeout_ms: 10000 });
            break;
          case 5:
            expect(body.reason).toBe('events');
            expect(body.events).toContainEqual(
              expect.objectContaining({
                kind: 'completed',
                target: childTarget,
                dispatch_id: secondDispatch,
              }),
            );
            expect(body.events).not.toContainEqual(
              expect.objectContaining({ dispatch_id: firstDispatch }),
            );
            events = call('list_agents', {});
            break;
          case 6: {
            expect(body.items).toHaveLength(1);
            expect(body.items[0].target).toBe(childTarget);
            expect(body.items[0].task_name).toBe('交付复核');
            expect((await store.getSession(childId))?.title).toBe('交付复核');
            expect(body.items[0].assignment_source.content).toBe(originalAssignment);
            expect(body.items[0].current_work_source.content).toBe(
              'Continue in the same saved Session',
            );
            expect(body).not.toHaveProperty('next_cursor');
            const replayCursor = (await store.getMetadata()).lastChangeCursor;
            const replay = await applyAgentCommand(originalFollowUpInput!);
            expect(replay.receipt).toMatchObject({
              accepted: true,
              agentId: childId,
              mode: 'new_turn',
              state: 'queued',
            });
            expect((await store.getMetadata()).lastChangeCursor).toBe(replayCursor);
            expect(
              (await store.listExecutions('root')).filter(
                (execution) => execution.childSessionId === childId,
              ),
            ).toHaveLength(2);
            events = [finish];
            break;
          }
          default:
            events = [finish];
            break;
        }
        for (const event of events) yield event;
      } catch (error) {
        parentFailure = error;
        throw error;
      }
    },
  };
  const child: ModelAdapter = {
    async *stream() {
      childCalls++;
      yield { type: 'text_delta', text: `Real child result ${childCalls}` };
      yield finish;
    },
  };
  const extension = createTaskExtension({
    roles: [
      { id: 'worker', configurationId: 'worker', description: 'General trusted child' },
      {
        id: 'investigator',
        configurationId: 'worker',
        description: 'Custom read-only capabilities',
      },
      { id: 'private', configurationId: 'worker', description: 'Unopened private role' },
    ],
    presets: ['investigator'],
  });
  const runtime = createRuntime({
    store,
    artifacts: createArtifactStore({
      profile: { dataRoot: join(root, 'data'), profile: 'test' },
      store,
    }),
    model: parent,
    modelId: 'parent',
    extensions: [extension],
    modelConcurrency: 1,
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
      title: 'collaboration',
    });
    await runtime.submitCommand({
      expectedStoreId: storeId,
      commandId: 'work',
      sessionId: 'root',
      subjectId: 'owner',
      request: { kind: 'run.start', content: 'coordinate' },
    });
    const result = await runtime.waitForCommand('work', { timeoutMs: 25000 });
    if (parentFailure) throw parentFailure;
    expect((await store.getRun((result.receipt as { runId: string }).runId))?.status).toBe(
      'completed',
    );
    const mailbox = {
      expectedStoreId: storeId,
      sessionId: 'root',
      subjectId: 'owner',
      extensionId: 'builtin.task',
    };
    expect(
      await store
        .listAgentEvents({ ...mailbox, afterSeq: '9223372036854775807' })
        .catch((error: unknown) => error),
    ).toMatchObject({ code: 'invalid_cursor' });
    expect(
      await store
        .listAgentEvents({ ...mailbox, subjectId: 'foreign', afterSeq: firstWaitSeq })
        .catch((error: unknown) => error),
    ).toMatchObject({ code: 'permission_denied' });
    expect(childCalls).toBe(2);
    const directoryTools = (await store.listExecutions('root')).filter(
      (execution) => execution.definitionId === 'task.list',
    );
    expect(directoryTools.length).toBeGreaterThan(0);
    expect(
      directoryTools.every(
        (execution) =>
          (execution.result as { modelContent?: { kind: string } }).modelContent?.kind ===
          'artifact',
      ),
    ).toBe(true);
    expect(lostSpawnResponse).toBe(true);
    expect(lostFollowUpResponse).toBe(true);
    // Isolated directory-only sequence placement: this does not claim whole-context large-sequence qualification.
    const database = openFaultDatabase(join(root, 'data', 'test', 'core.db'));
    const commands = database
      .query(
        "SELECT id,seq FROM command WHERE session_id='root' AND kind='operation.agent' ORDER BY seq",
      )
      .all() as { id: string; seq: number }[];
    const originalSequence = (
      database.query("SELECT next_seq FROM session WHERE id='root'").get() as { next_seq: number }
    ).next_seq;
    for (const [index, command] of commands.entries())
      database.run('UPDATE command SET seq=? WHERE id=?', [
        9007199254740993n + BigInt(index),
        command.id,
      ]);
    database.run("UPDATE session SET next_seq=9007199254741000 WHERE id='root'");
    database.close();
    const anchor = '9007199254740993';
    const target = { agentId: childId, seq: anchor };
    const [directory, byId, byAnchor, laterDispatch, childScope, foreignSubject] =
      await Promise.allSettled([
        store.listStableAgents({ ...mailbox, limit: 1 }),
        store.readAgentTargets({ ...mailbox, agentIds: [childId] }),
        store.readAgentTargets({ ...mailbox, anchor }),
        store.readAgentTargets({ ...mailbox, anchor: '9007199254740994' }),
        store.readAgentTargets({ ...mailbox, sessionId: childId, anchor }),
        store.readAgentTargets({ ...mailbox, subjectId: 'foreign', agentIds: [childId] }),
      ]);
    const restore = openFaultDatabase(join(root, 'data', 'test', 'core.db'));
    for (const command of commands)
      restore.run('UPDATE command SET seq=? WHERE id=?', [command.seq, command.id]);
    restore.run("UPDATE session SET next_seq=? WHERE id='root'", [originalSequence]);
    restore.close();
    expect(byId).toEqual({ status: 'fulfilled', value: [target] });
    expect(byAnchor).toEqual({ status: 'fulfilled', value: [target] });
    expect(laterDispatch).toEqual({ status: 'fulfilled', value: [] });
    expect(childScope).toEqual({ status: 'fulfilled', value: [] });
    expect(foreignSubject).toMatchObject({
      status: 'rejected',
      reason: { code: 'agent_unavailable' },
    });
    if (directory.status === 'rejected') throw directory.reason;
    const page = directory.value;
    expect(page.items).toHaveLength(1);
    expect(page.items[0]?.agentId).toBe(childId);
    expect(page.nextAfterSeq).toBeNull();
    expect(BigInt(page.upperSeq)).toBeGreaterThan(9007199254740992n);
    expect(BigInt(page.items[0]!.seq)).toBeGreaterThan(9007199254740992n);

    for (const [ids, code] of [
      [[childId, 'inaccessible'], 'agent_unavailable'],
      [[childId, childId], 'invalid_request'],
    ] as const) {
      let failure: unknown;
      try {
        await store.listStableAgents({
          expectedStoreId: storeId,
          sessionId: 'root',
          extensionId: 'builtin.task',
          subjectId: 'owner',
          agentIds: [...ids],
        });
      } catch (error) {
        failure = error;
      }
      expect((failure as { code?: string })?.code).toBe(code);
    }
    const eventPage1 = await store.listAgentEvents({
      expectedStoreId: storeId,
      sessionId: 'root',
      extensionId: 'builtin.task',
      subjectId: 'owner',
      limit: 1,
    });
    const eventPage2 = await store.listAgentEvents({
      expectedStoreId: storeId,
      sessionId: 'root',
      extensionId: 'builtin.task',
      subjectId: 'owner',
      afterSeq: eventPage1.nextSeq,
      limit: 1,
    });
    const emptyPage = await store.listAgentEvents({
      expectedStoreId: storeId,
      sessionId: 'root',
      extensionId: 'builtin.task',
      subjectId: 'owner',
      afterSeq: eventPage2.nextSeq,
      limit: 1,
    });
    expect(eventPage1.events).toHaveLength(1);
    expect(eventPage2.events).toHaveLength(1);
    expect(BigInt(eventPage2.nextSeq)).toBeGreaterThan(BigInt(eventPage1.nextSeq));
    expect(emptyPage.events).toHaveLength(0);
    expect(emptyPage.nextSeq).toBe(eventPage2.nextSeq);
    expect(eventPage1.nextSeq).toBe(eventPage1.events[0]!.seq);
    const floorDb = openFaultDatabase(join(root, 'data', 'test', 'core.db'));
    floorDb.run('UPDATE storage_meta SET replay_floor=? WHERE singleton=1', [
      BigInt(eventPage1.nextSeq),
    ]);
    let missingEvents: unknown;
    try {
      await store.listAgentEvents({
        expectedStoreId: storeId,
        sessionId: 'root',
        extensionId: 'builtin.task',
        subjectId: 'owner',
        afterSeq: '0',
      });
    } catch (error) {
      missingEvents = error;
    }
    floorDb.run('UPDATE storage_meta SET replay_floor=0 WHERE singleton=1');
    floorDb.close();
    expect((missingEvents as { code?: string })?.code).toBe('cursor_expired');
    expect((missingEvents as Error)?.message).toBe(eventPage1.nextSeq);
    const cursor = (await store.getMetadata()).lastChangeCursor;
    await store.listStableAgents({
      expectedStoreId: storeId,
      sessionId: 'root',
      extensionId: 'builtin.task',
      subjectId: 'owner',
      agentIds: [childId],
    });
    expect((await store.getMetadata()).lastChangeCursor).toBe(cursor);
  } finally {
    await runtime.close();
    await store.close();
    rmSync(root, { recursive: true, force: true });
  }
}, 30000);

test('idle child mail sent in one ordinary parent turn is adopted once by a later explicit follow-up', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-cross-turn-mail-')));
  const profile = { dataRoot: join(root, 'data'), profile: 'test' };
  const store = await openSqliteStore(profile);
  const storeId = (await store.getMetadata()).storeId;
  const identity = { expectedStoreId: storeId, subjectId: 'owner', sessionId: 'root' };
  const mailContent = 'Use the complete instruction stored only in this queued mail';
  const childRequests: import('@kite-ai/ai').ModelRequest[] = [];
  const stages = { A: 0, B: 0, C: 0 };
  let agentId = '';
  let target = '';
  const parent: ModelAdapter = {
    async *stream(request) {
      const hasInput = (content: string) =>
        request.messages.some((message) => message.role === 'user' && message.content === content);
      const turn = hasInput('C') ? 'C' : hasInput('B') ? 'B' : 'A';
      const last = request.messages.filter((message) => message.role === 'tool').at(-1);
      if (last) {
        const body = JSON.parse(last.content);
        if (turn === 'A' && body.accepted === true) {
          const { items } = await store.listStableAgents({
            ...identity,
            extensionId: 'builtin.task',
          });
          expect(items).toHaveLength(1);
          agentId = items[0]!.agentId;
          expect(body.target).toBe(`a${items[0]!.seq}`);
          target = body.target;
        }
      }
      const events =
        stages[turn]++ > 0
          ? [finish]
          : turn === 'A'
            ? call('spawn_agent', { message: 'Original assignment', task_name: 'original' })
            : turn === 'B'
              ? call('send_agent_message', { target, message: mailContent })
              : call('follow_up_agent', {
                  target,
                  message: 'Continue using your queued instruction',
                });
      for (const event of events) yield event;
    },
  };
  const child: ModelAdapter = {
    async *stream(request) {
      childRequests.push(structuredClone(request));
      yield { type: 'text_delta', text: 'Child turn completed' };
      yield finish;
    },
  };
  const runtime = createRuntime({
    store,
    artifacts: createArtifactStore({ profile, store }),
    model: parent,
    modelId: 'parent',
    modelConcurrency: 3,
    extensions: [
      createTaskExtension({
        roles: [{ id: 'worker', configurationId: 'worker', description: 'General child' }],
      }),
    ],
    permissions: { authorize: async () => ({ allowed: true, revision: 'cross-turn-mail' }) },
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
      title: 'cross-turn mail',
    });
    for (const turn of ['A', 'B', 'C'] as const) {
      await runtime.submitCommand({
        ...identity,
        commandId: turn,
        request: { kind: 'run.start', content: turn },
      });
      const command = await runtime.waitForCommand(turn, { timeoutMs: 10000 });
      expect((await store.getRun((command.receipt as { runId: string }).runId))?.status).toBe(
        'completed',
      );
      if (turn !== 'B') {
        const deadline = Date.now() + 10000;
        for (;;) {
          const item = (
            await store.listStableAgents({
              ...identity,
              extensionId: 'builtin.task',
              agentIds: [agentId],
            })
          ).items[0];
          if (item?.state === 'idle') break;
          if (Date.now() >= deadline) throw Error('cross_turn_child_timeout');
          await Bun.sleep(5);
        }
      } else {
        const mails = await store.listAgentMessages({ ...identity, sessionId: agentId });
        expect(mails.items).toHaveLength(1);
        expect(mails.items[0]).toMatchObject({ state: 'accepted', targetRunId: null });
        expect(childRequests).toHaveLength(1);
      }
    }
    expect(childRequests).toHaveLength(2);
    const mail = (await store.listAgentMessages({ ...identity, sessionId: agentId })).items[0]!;
    const successor = (await store.getView(agentId)).runs[1]!;
    expect((await store.getCommand(mail.id))?.rootWorkCommandId).toBe('B');
    expect(successor.rootWorkCommandId).toBe('C');
    expect(mail).toMatchObject({
      state: 'received',
      targetRunId: null,
      receivedRunId: successor.id,
      receivedContextSelectionId: successor.contextSelectionId,
    });
    const adopted = childRequests[1]!.messages.filter((message) =>
      message.sourceIds?.includes(mail.id),
    );
    expect(adopted).toHaveLength(1);
    expect(adopted[0]!.content).toContain(mailContent);
    expect(
      (await store.listMessages(agentId)).filter((message) => message.sourceIds?.includes(mail.id)),
    ).toHaveLength(1);
    const execution = (await store.listExecutions(agentId)).find(
      (item) => item.kind === 'model' && item.runId === successor.id,
    )!;
    const saved = await runtime.readModelInput({
      ...identity,
      sessionId: agentId,
      executionId: execution.id,
    });
    expect(
      saved.request.messages.filter((message) => message.sourceIds?.includes(mail.id)),
    ).toHaveLength(1);
  } finally {
    await runtime.close();
    await store.close();
    rmSync(root, { recursive: true, force: true });
  }
}, 30000);

test('queued guidance pins the original carrier; interrupt prevents late activation without destroying the stable Agent', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-collaboration-queued-')));
  const store = await openSqliteStore({ dataRoot: join(root, 'data'), profile: 'test' });
  const storeId = (await store.getMetadata()).storeId;
  let stage = 0,
    childCalls = 0,
    queuedId = '',
    queuedTarget = '';
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const parent: ModelAdapter = {
    async *stream(request) {
      const last = request.messages.filter((message) => message.role === 'tool').at(-1);
      const body = last ? JSON.parse(last.content) : null;
      let events: ModelEvent[];
      switch (stage++) {
        case 0:
          events = call('spawn_agent', {
            message: 'Hold the first real child slot',
            task_name: 'Hold slot',
          });
          break;
        case 1:
          events = call('spawn_agent', { message: 'Must remain queued', task_name: 'Queued slot' });
          break;
        case 2: {
          queuedTarget = body.target;
          const entry = (
            await store.listStableAgents({
              expectedStoreId: storeId,
              sessionId: 'root',
              subjectId: 'owner',
              extensionId: 'builtin.task',
            })
          ).items.find((item) => `a${item.seq}` === queuedTarget);
          expect(entry).toBeDefined();
          queuedId = entry!.agentId;
          expect(body).toMatchObject({ state: 'queued', accepted: true });
          events = call('follow_up_agent', {
            target: queuedTarget,
            message: 'Guidance for this exact queued generation',
          });
          break;
        }
        case 3:
          expect(body).toMatchObject({
            target: queuedTarget,
            accepted: true,
            mode: 'steer',
            state: 'queued',
          });
          events = call('interrupt_agent', { target: queuedTarget });
          break;
        case 4:
          expect(body).toMatchObject({
            target: queuedTarget,
            accepted: true,
            outcome: 'cancel_requested',
          });
          release();
          events = call('wait_agent', { timeout_ms: 10000 });
          break;
        case 5:
          events = call('list_agents', {});
          break;
        case 6:
          expect(
            body.items.find((item: { target: string }) => item.target === queuedTarget),
          ).toMatchObject({
            target: queuedTarget,
            last_outcome: 'cancelled',
            state: 'idle',
          });
          events = [finish];
          break;
        default:
          events = [finish];
          break;
      }
      for (const event of events) yield event;
    },
  };
  const child: ModelAdapter = {
    async *stream() {
      childCalls++;
      await gate;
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
    maxConcurrentSubagents: 1,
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
      title: 'queued',
    });
    await runtime.submitCommand({
      expectedStoreId: storeId,
      commandId: 'work',
      sessionId: 'root',
      subjectId: 'owner',
      request: { kind: 'run.start', content: 'coordinate' },
    });
    const result = await runtime.waitForCommand('work', { timeoutMs: 25000 });
    expect((await store.getRun((result.receipt as { runId: string }).runId))?.status).toBe(
      'completed',
    );
    expect(childCalls).toBe(1);
    const carriers = (await store.listExecutions('root')).filter(
      (execution) => execution.childSessionId === queuedId,
    );
    expect(carriers).toHaveLength(1);
    expect(carriers[0]?.status).toBe('cancelled');
    expect((await store.getView(queuedId)).runs).toHaveLength(0);
  } finally {
    release();
    await runtime.close();
    await store.close();
    rmSync(root, { recursive: true, force: true });
  }
}, 30000);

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
            message: 'Original A assignment',
            task_name: 'Original A',
          });
        else {
          target = body.target;
          const entry = (
            await store.listStableAgents({
              expectedStoreId: storeId,
              sessionId: 'root',
              subjectId: 'owner',
              extensionId: 'builtin.task',
            })
          ).items.find((item) => `a${item.seq}` === target);
          expect(entry).toBeDefined();
          agentId = entry!.agentId;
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
    expect(results.slice(0, 3)).toHaveLength(3);
    for (const result of results.slice(0, 3)) expect(result).toMatchObject({ accepted: true });
    expect(results[0]).toMatchObject({ state: 'queued', target });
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
  expect(spawn.description).toContain('Default role worker: General child');
  expect(spawn.description).not.toContain('Trusted read-only preset');
  const followUp = general.tools.find((tool) => tool.id === 'follow_up_agent')!;
  expect(followUp.inputSchema.required).toEqual(['target', 'message']);
  expect(followUp.inputSchema.additionalProperties).toBe(false);
  expect(followUp.description).toContain('same Session');
  const message = general.tools.find((tool) => tool.id === 'send_agent_message')!;
  expect(message.description).toContain('acknowledges queue acceptance only');
  expect(message.description).toContain(
    'does not confirm that the recipient received, read or acted',
  );
  expect(message.description).toContain('Do not wait for an additional message acknowledgment');
  expect(message.description).toContain('Continue independent authorized work');
  expect(message.description).toContain('pending-decision result containing the complete question');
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
        yield* call('spawn_agent', {
          message: 'Wait for cancellation',
          task_name: 'wait-for-cancellation',
        });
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
            message: 'Inspect without modifications',
            task_name: 'inspect',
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
  const mailContent = 'Keep this complete idle-only instruction for the next explicit turn';
  const followUp = 'Continue the same assignment using the queued instruction';
  const childRequests: import('@kite-ai/ai').ModelRequest[] = [];
  let stage = 0,
    agentId = '',
    target = '',
    initialDispatch = '',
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
      const body = last ? JSON.parse(last.content) : null;
      let events: ModelEvent[];
      switch (stage++) {
        case 0:
          events = call('spawn_agent', { message: assignment, task_name: 'Original assignment' });
          break;
        case 1: {
          expect(body).toMatchObject({ accepted: true, state: 'queued' });
          target = body.target;
          const entry = (
            await store.listStableAgents({
              expectedStoreId: storeId,
              sessionId: 'root',
              subjectId: 'owner',
              extensionId: 'builtin.task',
            })
          ).items.find((item) => `a${item.seq}` === target);
          expect(entry).toBeDefined();
          agentId = entry!.agentId;
          initialDispatch = body.dispatch_id;
          events = call('wait_agent', { timeout_ms: 10000 });
          break;
        }
        case 2:
          expect(body.reason).toBe('events');
          expect(body.events).toContainEqual(
            expect.objectContaining({ target, dispatch_id: initialDispatch, kind: 'completed' }),
          );
          events = call('list_agents', {});
          break;
        case 3: {
          expect(body.items).toHaveLength(1);
          expect(body.items[0]).toMatchObject({
            target,
            state: 'idle',
            last_outcome: 'succeeded',
          });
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
          expect(body).toEqual({ accepted: true, delivery: 'queued' });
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
          expect(nextDispatch).not.toBe(initialDispatch);
          events = call('wait_agent', { timeout_ms: 10000 });
          break;
        case 6:
          expect(body.events).toContainEqual(
            expect.objectContaining({ target, dispatch_id: nextDispatch, kind: 'completed' }),
          );
          events = call('list_agents', {});
          break;
        case 7:
          expect(body.items[0]).toMatchObject({
            target,
            state: 'idle',
            assignment_source: { content: assignment },
            current_work_source: { content: followUp },
          });
          events = [finish];
          break;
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
