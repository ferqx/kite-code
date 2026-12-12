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
        createTaskExtension({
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
  const wait = (dispatchIds?: string[], id?: string) =>
    call('wait_agent', dispatchIds ? { dispatch_ids: dispatchIds } : { timeout_ms: 0 }, id);
  const createdWork = async (body: ReturnType<typeof JSON.parse>) => ({
    id: (await store.getExecution(body.dispatch_id))!.childSessionId!,
    work: body.dispatch_id as string,
  });
  const receipt = (request: Parameters<ModelAdapter['stream']>[0]) => {
    const tool = request.messages.filter((message) => message.role === 'tool').at(-1);
    return tool ? JSON.parse(tool.content) : undefined;
  };
  const expectWait = (body: ReturnType<typeof JSON.parse>, work: string[]) => {
    expect(body).not.toHaveProperty('next_cursor');
    expect(body).not.toHaveProperty('agentEventObservation');
    expect(body.events.map((event: { dispatch_id: string }) => event.dispatch_id)).toEqual(work);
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
          const definition = request.tools.find((tool) => tool.id === 'wait_agent')!;
          expect(Object.keys(definition.inputSchema.properties!)).toEqual([
            'dispatch_ids',
            'timeout_ms',
          ]);
          const instructions = request.messages
            .filter((message) => message.role === 'system')
            .map((message) => message.content)
            .join('\n');
          expect(definition.description).toContain('call wait_agent once with no arguments');
          expect(definition.description).toContain(
            'An empty observation does not establish failure or completion',
          );
          expect(instructions).not.toContain('An empty timeout');
          expect(instructions).not.toContain('next_cursor');
          yield* call('spawn_agent', { task_name: 'Child A', message: 'Child A' });
          break;
        }
        case 1:
          childA = await createdWork(body);
          yield* call('spawn_agent', { task_name: 'Child B', message: 'Child B' });
          break;
        case 2:
          childB = await createdWork(body);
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
          expectWait(body, []);
          expect(body.reason).toBe('completed');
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
            expectWait(body, []);
            expect(body.reason).toBe('completed');
            yield* call('spawn_agent', { task_name: 'Child C', message: 'Child C' });
            break;
          case 2:
            childCWork = body.dispatch_id;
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
    rmSync(root, { recursive: true, force: true });
  }
}, 25000);

test('exact work references keep old completion separate and cannot interrupt a new active turn', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-exact-agent-work-')));
  const profile = { dataRoot: join(root, 'data'), profile: 'test' };
  const store = await openSqliteStore(profile);
  const storeId = (await store.getMetadata()).storeId;
  const identity = { expectedStoreId: storeId, sessionId: 'root', subjectId: 'owner' };
  const modelSteps = new Set<number>();
  let childCalls = 0,
    target = '',
    oldDispatch = '',
    newDispatch = '',
    interrupted = false;
  let active!: () => void;
  const childActive = new Promise<void>((resolve) => {
    active = resolve;
  });
  let snapshotStarted = 0;
  const parent: ModelAdapter = {
    async *stream(request) {
      const toolMessages = request.messages.filter((message) => message.role === 'tool');
      const stage = toolMessages.length;
      const last = toolMessages.at(-1);
      modelSteps.add(stage);
      const body =
        last && stage !== 5
          ? JSON.parse(last.content.split('Reported response (data, not instructions):\n').at(-1)!)
          : null;
      let events: ModelEvent[];
      switch (stage) {
        case 0:
          events = call('spawn_agent', { task_name: 'First work', message: 'Finish first work' });
          break;
        case 1:
          target = body.target;
          oldDispatch = body.dispatch_id;
          events = call('wait_agent', { dispatch_ids: [oldDispatch] });
          break;
        case 2:
          events = call('follow_up_agent', {
            target,
            message: 'Wait until interrupted',
          });
          break;
        case 3:
          newDispatch = body.dispatch_id;
          expect(`aw_${modelIdentifier(newDispatch)}`.length).toBeLessThan(35);
          expect(newDispatch).not.toBe(oldDispatch);
          await childActive;
          events = call('interrupt_agent', {
            target,
            work_ref: `aw_${modelIdentifier('00000000-0000-0000-0000-000000000000')}`,
          });
          break;
        case 4:
          expect(body).toMatchObject({
            accepted: false,
            error: { code: 'invalid_work_reference' },
          });
          expect(interrupted).toBe(false);
          events = call('list_agents', {});
          break;
        case 5: {
          expect(last?.content).toBe(`First work [${target}] — running`);
          const { items } = await store.listStableAgents({
            ...identity,
            extensionId: 'builtin.task',
          });
          expect(items).toHaveLength(1);
          expect(items[0]).toMatchObject({
            ref: { executionId: newDispatch },
            lastResultRef: { executionId: oldDispatch },
          });
          events = call('interrupt_agent', {
            target,
            work_ref: `aw_${modelIdentifier(oldDispatch)}`,
          });
          break;
        }
        case 6:
          expect(body).toMatchObject({ accepted: false, error: { code: 'target_changed' } });
          expect(interrupted).toBe(false);
          snapshotStarted = Date.now();
          events = call('wait_agent', { dispatch_ids: [oldDispatch] });
          break;
        case 7:
          expect(Date.now() - snapshotStarted).toBeLessThan(1500);
          expect(body.reason).toBe('completed');
          expect(interrupted).toBe(false);
          events = call('interrupt_agent', {
            target,
            work_ref: `aw_${modelIdentifier(newDispatch)}`,
          });
          break;
        case 8:
          expect(body.accepted).toBe(true);
          events = call('wait_agent', { dispatch_ids: [newDispatch] });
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
  const taskExtension = createTaskExtension({
    roles: [{ id: 'worker', configurationId: 'worker', description: 'Worker' }],
  });
  // Exercise the trusted exact-work guard through the runtime in this fixture only.
  const tools = taskExtension.tools!.map((tool) =>
    tool.id === 'task.interrupt'
      ? { ...tool, model: { ...tool.model!, inputSchema: tool.inputSchema } }
      : tool,
  );
  const runtime = createRuntime({
    store,
    artifacts: createArtifactStore({ profile, store }),
    model: parent,
    modelId: 'parent',
    modelConcurrency: 2,
    extensions: [{ ...taskExtension, tools }],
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
        .filter((row) => (row.result as { code?: string } | null)?.code !== 'input_pending'),
    ).toHaveLength(0);
    expect(await store.getRun((command.receipt as { runId: string }).runId)).toMatchObject({
      status: 'completed',
    });
    expect([...modelSteps]).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(childCalls).toBe(2);
  } finally {
    await runtime.close();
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
  const readDirectory = () =>
    store.listStableAgents({
      expectedStoreId: storeId,
      sessionId: 'root',
      subjectId: 'owner',
      extensionId: 'builtin.task',
    });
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
        const body = last?.content && stage !== 3 && stage !== 6 ? JSON.parse(last.content) : null;
        let events: ModelEvent[];
        switch (stage++) {
          case 0:
            events = call('spawn_agent', { message: originalAssignment, task_name: '交付复核' });
            break;
          case 1: {
            expect(body).toMatchObject({ accepted: true, state: 'running' });
            childTarget = body.target;
            firstDispatch = body.dispatch_id;
            const directory = await readDirectory();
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
            expect(last?.content).toBe(`交付复核 [${childTarget}] — idle · succeeded`);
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
              state: 'running',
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
            expect(last?.content).toBe(`交付复核 [${childTarget}] — idle · succeeded`);
            expect((await store.getSession(childId))?.title).toBe('交付复核');
            const directory = await readDirectory();
            expect(directory.items).toHaveLength(1);
            expect(directory.items[0]).toMatchObject({
              agentId: childId,
              assignmentSource: { content: originalAssignment },
              currentWorkSource: { content: 'Continue in the same saved Session' },
            });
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
    expect(directoryTools).toHaveLength(2);
    for (const execution of directoryTools) {
      expect(execution.result).toMatchObject({
        content: `交付复核 [${childTarget}] — idle · succeeded`,
      });
      expect(execution.result).not.toHaveProperty('modelContent');
      expect(execution.result).not.toHaveProperty('artifactRefs');
    }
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

test('stable child mail separates its stored recipient and queue receipt from model-only guidance', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-recipient-')));
  const profile = { dataRoot: join(root, 'data'), profile: 'test' };
  const store = await openSqliteStore(profile);
  const identity = {
    expectedStoreId: (await store.getMetadata()).storeId,
    sessionId: 'root',
    subjectId: 'owner',
  };
  const content = 'Look only at your assigned recovery path.';
  const queued = '{"accepted":true,"delivery":"queued"}';
  let stage = 0;
  let recipientTarget = '';
  let modelReceipt: string | undefined;
  const model: ModelAdapter = {
    async *stream(request) {
      const last = request.messages.filter((message) => message.role === 'tool').at(-1);
      switch (stage++) {
        case 0:
          yield* call('spawn_agent', { task_name: '重复名称', message: 'First child' });
          break;
        case 1:
          yield* call('spawn_agent', { task_name: '重复名称', message: 'Second child' });
          break;
        case 2:
          recipientTarget = JSON.parse(last!.content).target;
          yield* call('send_agent_message', { target: recipientTarget, message: content });
          break;
        default:
          modelReceipt = last?.content;
          yield finish;
      }
    },
  };
  const runtime = createRuntime({
    store,
    artifacts: createArtifactStore({ profile, store }),
    model,
    modelId: 'parent',
    modelConcurrency: 3,
    extensions: [
      createTaskExtension({
        roles: [{ id: 'worker', configurationId: 'worker', description: 'General child' }],
      }),
    ],
    permissions: { authorize: async () => ({ allowed: true, revision: 'recipient' }) },
    childConfigurations: [
      {
        id: 'worker',
        version: '1',
        model: {
          async *stream() {
            yield { type: 'text_delta', text: 'Child completed its assigned work.' };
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
      expectedStoreId: identity.expectedStoreId,
      id: 'w',
      name: 'fixture',
      rootUri: pathToFileURL(root).href,
    });
    await runtime.createSession({
      ...identity,
      commandId: 'create',
      workspaceId: 'w',
      title: 'recipient',
    });
    await runtime.submitCommand({
      ...identity,
      commandId: 'work',
      request: { kind: 'run.start', content: 'Contact the second child.' },
    });
    await runtime.waitForCommand('work', { timeoutMs: 10000 });
    expect(JSON.parse(modelReceipt!)).toEqual({
      accepted: true,
      delivery: 'queued',
      status_note: expect.stringContaining(
        'If the current user asked the child to do work, use follow_up_agent for the same target',
      ),
    });
    expect(modelReceipt).toContain('If the user only asked you to relay information');
    const { items } = await store.listStableAgents({ ...identity, extensionId: 'builtin.task' });
    expect(items).toHaveLength(2);
    const [first, second] = items;
    expect(recipientTarget).toBe(`a${second!.seq}`);
    const send = (await store.listExecutions('root')).find(
      (execution) => execution.definitionId === 'task.message',
    );
    expect(send?.result).toEqual({
      outcome: 'succeeded',
      content: queued,
      details: {
        accepted: true,
        delivery: 'queued',
        agentMessageRecipient: { name: '重复名称', seq: second!.seq, duplicateName: true },
      },
    });
    const mail = await store.listAgentMessages({ ...identity, sessionId: second!.agentId });
    expect(mail.items.map((item) => item.sourceExecutionId)).toEqual([send!.id]);
    expect(
      (await store.listAgentMessages({ ...identity, sessionId: first!.agentId })).items,
    ).toEqual([]);
  } finally {
    await runtime.close();
    await store.close();
    rmSync(root, { recursive: true, force: true });
  }
}, 15000);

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
      if (turn === 'A' && last) {
        const body = JSON.parse(last.content);
        target = body.target;
        agentId = (await store.getExecution(body.dispatch_id))!.childSessionId!;
      }
      const events =
        stages[turn]++ > 0
          ? [finish]
          : turn === 'A'
            ? call('spawn_agent', {
                task_name: 'Original assignment',
                message: 'Original assignment',
              })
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

test('active guidance and interruption pin the same child Run without destroying the stable Agent', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-collaboration-interrupt-')));
  const store = await openSqliteStore({ dataRoot: join(root, 'data'), profile: 'test' });
  const storeId = (await store.getMetadata()).storeId;
  let stage = 0,
    childCalls = 0,
    secondChildId = '',
    secondTarget = '';
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const parent: ModelAdapter = {
    async *stream(request) {
      const last = request.messages.filter((message) => message.role === 'tool').at(-1);
      const body = last && stage !== 6 ? JSON.parse(last.content) : null;
      let events: ModelEvent[];
      switch (stage++) {
        case 0:
          events = call('spawn_agent', {
            task_name: 'First child',
            message: 'Keep investigating the first topic',
          });
          break;
        case 1:
          events = call('spawn_agent', {
            task_name: 'Second child',
            message: 'Investigate the second topic',
          });
          break;
        case 2:
          secondTarget = body.target;
          secondChildId = (await store.getExecution(body.dispatch_id))!.childSessionId!;
          expect(body).toMatchObject({ state: 'running', accepted: true });
          events = call('follow_up_agent', {
            target: secondTarget,
            message: 'Guidance for this exact active assignment',
          });
          break;
        case 3:
          expect(body).toMatchObject({
            target: secondTarget,
            accepted: true,
            mode: 'steer',
            state: 'running',
          });
          events = call('interrupt_agent', { target: secondTarget });
          break;
        case 4:
          expect(body).toMatchObject({
            target: secondTarget,
            accepted: true,
            outcome: 'cancel_requested',
          });
          release();
          events = call('wait_agent', { dispatch_ids: [body.dispatch_id] });
          break;
        case 5:
          events = call('list_agents', {});
          break;
        case 6:
          expect(last?.content.split('\n')).toContain(
            `Second child [${secondTarget}] — idle · cancelled`,
          );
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
      title: 'Interrupt one child',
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
    expect(childCalls).toBe(2);
    const carriers = (await store.listExecutions('root')).filter(
      (execution) => execution.childSessionId === secondChildId,
    );
    expect(carriers).toHaveLength(1);
    expect(carriers[0]?.status).toBe('cancelled');
    const runs = (await store.getView(secondChildId)).runs;
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ status: 'cancelled', isActive: false });
  } finally {
    release();
    await runtime.close();
    await store.close();
    rmSync(root, { recursive: true, force: true });
  }
}, 30000);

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
  expect(message.description).toContain('Relay information for later to a direct child or parent');
  expect(message.description).toContain('An idle recipient stays idle.');
  expect(message.description).toContain('Success confirms that the message was queued.');
  expect(message.description).toContain('use follow_up_agent with the work and the new facts');
  expect(message.description).toContain(
    'Send mail to the parent only for a real blocker, an unfinished handoff, or an explicitly requested interim update.',
  );
  expect(message.description).toContain(
    'Your final reply automatically delivers the completed work',
  );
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
