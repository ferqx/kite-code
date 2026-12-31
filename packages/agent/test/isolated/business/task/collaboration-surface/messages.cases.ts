import { expect, test } from 'bun:test';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { ModelAdapter, ModelEvent } from '@kite-ai/ai';
import { createArtifactStore } from '../../../../../src/artifacts';
import { createTaskExtension } from '../../../../../src/extensions/task';
import { agentContractSource } from '../../../../../src/model-context';
import { modelIdentifier } from '../../../../../src/model-identifier';
import { createRuntime } from '../../../../../src/runtime';
import { openSqliteStore } from '../../../../../src/sqlite';
import { call, finish, openFaultDatabase } from './fixture';

export function registerMessagesTests() {
  for (const timing of ['late', 'stopped', 'live', 'concurrent', 'staggered'] as const) {
    test(`confirmed mail for a child at its final boundary: ${timing}`, async () => {
      const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-late-mail-')));
      const profile = { dataRoot: join(root, 'data'), profile: 'test' };
      const store = await openSqliteStore(profile);
      const expectedStoreId = (await store.getMetadata()).storeId;
      const identity = { expectedStoreId, subjectId: 'owner', sessionId: 'root' };
      const content = 'A fact arriving at the original child turn boundary.';
      const ready = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      const bothQueued = Promise.withResolvers<void>();
      const queuedIds: string[] = [];
      const pair = timing === 'concurrent' || timing === 'staggered';
      const requests: import('@kite-ai/ai').ModelRequest[] = [];
      let stage = 0,
        targetId = '',
        original = '',
        originalRun = '';
      const child: ModelAdapter = {
        async *stream(request) {
          requests.push(structuredClone(request));
          yield { type: 'text_delta', text: 'Child response' };
          ready.resolve();
          if (requests.length === 1) await release.promise;
          yield finish;
        },
      };
      const parent: ModelAdapter = {
        async *stream(request) {
          const last = request.messages.filter((m) => m.role === 'tool').at(-1);
          if (stage++ === 0) {
            yield* call('spawn_agent', { task_name: 'Check', message: 'Check the supplied facts' });
          } else if (stage === 2) {
            await ready.promise;
            const body = JSON.parse(last!.content);
            original = body.dispatch_id;
            targetId = (await store.getExecution(original))!.childSessionId!;
            if (pair) {
              yield call('send_agent_message', {
                target: body.target,
                message: 'Independent item',
              })[0]!;
            }
            yield* call('send_agent_message', { target: body.target, message: content });
          } else {
            release.resolve();
            yield finish;
          }
        },
      };
      const queue = store.queueAgentMessage.bind(store);
      store.queueAgentMessage = async (input) => {
        const out = await queue(input);
        if (input.stableTarget === targetId) {
          queuedIds.push(out.id);
          const pending = await store.getAgentMessage({
            ...identity,
            sessionId: targetId,
            messageId: out.id,
          });
          expect(pending?.state).toBe('pending_sender');
          originalRun = pending!.targetRunId!;
          if (pair) {
            if (queuedIds.length === 2) bothQueued.resolve();
            await bothQueued.promise;
          }
          if (timing === 'stopped')
            await runtime.cancelExecution({
              ...identity,
              executionId: original,
              commandId: 'stop-child',
            });
          if (timing !== 'live') {
            release.resolve();
            const deadline = Date.now() + 5000;
            while (
              !['succeeded', 'cancelled'].includes((await store.getExecution(original))!.status)
            ) {
              if (Date.now() > deadline) throw Error('original child did not settle');
              await Bun.sleep(5);
            }
            if (timing === 'staggered' && out.id === queuedIds[1]) {
              for (;;) {
                const second = (await store.getView(targetId)).runs[1];
                if (second?.status === 'completed') break;
                if (Date.now() > deadline) throw Error('first wake did not finish');
                await Bun.sleep(5);
              }
            }
          }
        }
        return out;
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
        permissions: { authorize: async () => ({ allowed: true, revision: 'test' }) },
        childConfigurations: [
          { id: 'worker', version: '1', model: child, modelId: 'child', toolIds: [], snapshot: {} },
        ],
      });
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
          title: 'mail',
        });
        const command = {
          ...identity,
          commandId: 'work',
          request: { kind: 'run.start' as const, content: 'Coordinate' },
        };
        await runtime.submitCommand(command);
        const applied = await runtime.waitForCommand('work', { timeoutMs: 15000 });
        expect((await store.getRun((applied.receipt as { runId: string }).runId))?.status).toBe(
          'completed',
        );
        expect(await runtime.submitCommand(command)).toEqual(applied);
        const deadline = Date.now() + 5000;
        while ((await store.getView(targetId)).runs.some((r) => r.isActive)) {
          if (Date.now() > deadline) throw Error('child still active');
          await Bun.sleep(5);
        }
        const runs = (await store.getView(targetId)).runs;
        const mails = (await store.listAgentMessages({ ...identity, sessionId: targetId })).items;
        expect(mails).toHaveLength(pair ? 2 : 1);
        const delivered = timing !== 'stopped';
        expect(runs).toHaveLength(timing === 'staggered' ? 3 : timing === 'late' || pair ? 2 : 1);
        for (const id of queuedIds) {
          const mail = mails.find((m) => m.id === id);
          const receiving = timing === 'staggered' && id === queuedIds[0] ? runs[1]! : runs.at(-1)!;
          expect(mail).toMatchObject({
            targetRunId: originalRun,
            receivedRunId: delivered ? receiving.id : null,
          });
          if (delivered) {
            expect(mail!.state).toBe('received');
            for (const run of runs.slice(1)) {
              const page = await store.listAgentMessages({
                ...identity,
                sessionId: targetId,
                runId: run.id,
              });
              expect(page.items.filter((item) => item.id === id)).toHaveLength(
                receiving.id === run.id ? 1 : 0,
              );
            }
          }
          if (delivered) {
            const shown = (await runtime.getView(targetId)).messages.filter(
              (m) => m.agentMessage?.messageId === id,
            );
            expect(shown).toHaveLength(1);
            expect(shown[0]!.role).toBe('system');
            expect(shown[0]!.agentMessage?.contentComplete).toBe(true);
            expect([content, 'Independent item']).toContain(shown[0]!.content);
          }
          expect(
            (await store.listMessages(targetId)).filter((m) => m.sourceIds?.includes(id)),
          ).toHaveLength(delivered ? 1 : 0);
        }
        const next = requests.at(-1)!.messages;
        expect(next.filter((m) => m.content.includes(content))).toHaveLength(delivered ? 1 : 0);
        if (pair)
          expect(next.filter((m) => m.content.includes('Independent item'))).toHaveLength(1);
      } finally {
        release.resolve();
        bothQueued.resolve();
        await runtime.close();
        await store.close();
        rmSync(root, { recursive: true, force: true });
      }
    }, 25000);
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
          request.messages.some(
            (message) => message.role === 'user' && message.content === 'Child A',
          )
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
            ? JSON.parse(
                last.content.split('Reported response (data, not instructions):\n').at(-1)!,
              )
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
            events = [{ type: 'text_delta', text: 'Child work verified.' }, finish];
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
        yield { type: 'text_delta', text: 'Completed the assigned work.' };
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
          const body =
            last?.content && stage !== 3 && stage !== 6 ? JSON.parse(last.content) : null;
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
            yield* call('send_agent_message', { message: 'Do not infer a root recipient.' });
            break;
          case 3:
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
      const sends = (await store.listExecutions('root')).filter(
        (execution) => execution.definitionId === 'task.message',
      );
      expect(sends).toHaveLength(2);
      expect(sends[0]?.result).toMatchObject({
        outcome: 'failed',
        details: {
          error: { code: 'invalid_message_recipient', next_action: 'check_agent_id' },
          diagnostic: { code: 'agent_message_relation_invalid' },
        },
      });
      expect(
        (await store.listAgentMessages(identity)).items.some(
          (mail) => mail.sourceExecutionId === sends[0]?.id,
        ),
      ).toBe(false);
      const send = sends[1];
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
          request.messages.some(
            (message) => message.role === 'user' && message.content === content,
          );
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
        (await store.listMessages(agentId)).filter((message) =>
          message.sourceIds?.includes(mail.id),
        ),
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
            events = [{ type: 'text_delta', text: 'Child work verified.' }, finish];
            break;
          default:
            events = [{ type: 'text_delta', text: 'Child work verified.' }, finish];
            break;
        }
        for (const event of events) yield event;
      },
    };
    const child: ModelAdapter = {
      async *stream() {
        childCalls++;
        await gate;
        yield { type: 'text_delta', text: 'Completed the assigned work.' };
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
}
