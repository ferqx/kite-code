import { Database } from 'bun:sqlite';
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

const finish: ModelEvent = {
  type: 'finish',
  reason: 'stop',
  usage: { inputTokens: 1, outputTokens: 1 },
};
const call = (name: string, input: unknown): ModelEvent[] => [
  { type: 'tool_call', id: crypto.randomUUID(), name, arguments: JSON.stringify(input) },
  { ...finish, reason: 'tool_calls' },
];

test('stable directory survives followup, spawn and compression while managed waits recover past a mailbox gap', async () => {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), 'kite-collaboration-observation-')));
  const profile = { dataRoot: join(directory, 'data'), profile: 'test' };
  const store = await openSqliteStore(profile);
  const expectedStoreId = (await store.getMetadata()).storeId;
  const scope = {
    expectedStoreId,
    sessionId: 'root',
    subjectId: 'owner',
    extensionId: 'builtin.task',
  };
  const shared = 'Inspect the same component and preserve the exact assignment. '.repeat(700);
  const assignments = [`${shared}UNIQUE_LEFT_TAIL`, `${shared}UNIQUE_RIGHT_TAIL`];
  const followup = 'Recheck only the left component using the saved original assignment.';
  const summary =
    'Two collaborators retain independent exact responsibility sources; inspect the directory before following either.';
  let stage = 0,
    foreignStage = 0,
    providerCalls = 0,
    childCalls = 0;
  let a = '',
    b = '',
    c = '',
    foreign = '',
    leftTarget = '',
    rightTarget = '',
    thirdTarget = '',
    leftDispatch = '',
    rightDispatch = '';
  let triggerCompression = false,
    compressed = false;
  let beforeGapFacts = '';
  const childSession = async (dispatch: string) =>
    (await store.getExecution(dispatch))!.childSessionId!;
  const checkDirectory = (directory: string, third = false) => {
    expect(directory.split('\n')).toEqual([
      `Left [${leftTarget}] — idle · succeeded`,
      `Right [${rightTarget}] — idle · succeeded`,
      ...(third ? [`Third [${thirdTarget}] — idle · succeeded`] : []),
    ]);
    expect(directory).not.toContain('UNIQUE_LEFT_TAIL');
    expect(directory).not.toContain('UNIQUE_RIGHT_TAIL');
    expect(directory).not.toContain('Foreign');
  };
  const facts = async () =>
    JSON.stringify(
      (await store.listExecutions('root'))
        .filter((e) => e.childSessionId)
        .map((e) => ({ id: e.id, acceptance: e.resultAcceptance })),
    );
  const model: ModelAdapter = {
    async *stream(request) {
      providerCalls++;
      if (request.messages.some((m) => m.content.includes('OBSERVATION_SUMMARY_REQUEST'))) {
        expect(request.tools).toHaveLength(0);
        yield { type: 'text_delta', text: summary };
        yield finish;
        return;
      }
      const last = request.messages.filter((m) => m.role === 'tool').at(-1);
      const encoded = last?.content.includes('Complete artifact body:\n')
        ? last.content.split('Complete artifact body:\n')[1]!
        : last?.content;
      const body = !encoded
        ? null
        : encoded.startsWith('{')
          ? JSON.parse(encoded)
          : { directory: encoded };
      if (request.messages.some((m) => m.role === 'user' && m.content === 'foreign work')) {
        if (foreignStage++ === 0) {
          for (const e of call('spawn_agent', {
            task_name: 'Foreign',
            message: 'Foreign direct child',
          }))
            yield e;
        } else {
          foreign = await childSession(body.dispatch_id);
          yield { type: 'text_delta', text: 'Foreign inspection dispatched.' };
          yield finish;
        }
        return;
      }
      let events: ModelEvent[];
      switch (stage++) {
        case 0:
          events = call('spawn_agent', { task_name: 'Left', message: assignments[0] });
          break;
        case 1:
          leftTarget = body.target;
          leftDispatch = body.dispatch_id;
          a = await childSession(leftDispatch);
          events = call('spawn_agent', { task_name: 'Right', message: assignments[1] });
          break;
        case 2:
          rightTarget = body.target;
          rightDispatch = body.dispatch_id;
          b = await childSession(rightDispatch);
          events = call('wait_agent', { dispatch_ids: [leftDispatch, rightDispatch] });
          break;
        case 3:
          expect(body.reason).toBe('completed');
          expect(body.dispatches).toEqual(
            expect.arrayContaining([
              { dispatch_id: leftDispatch, status: 'succeeded' },
              { dispatch_id: rightDispatch, status: 'succeeded' },
            ]),
          );
          events = call('list_agents', {});
          break;
        case 4:
          checkDirectory(body.directory);
          triggerCompression = true;
          events = call('list_agents', {});
          break;
        case 5:
          expect(request.messages.some((m) => m.content.includes(summary))).toBe(true);
          stage = 50;
          events = call('list_agents', {});
          break;
        case 50:
          checkDirectory(body.directory);
          stage = 6;
          events = call('follow_up_agent', { target: leftTarget, message: followup });
          break;
        case 6:
          expect(body).toMatchObject({ accepted: true, target: leftTarget, mode: 'new_turn' });
          events = call('wait_agent', { dispatch_ids: [body.dispatch_id] });
          break;
        case 7:
          expect(body.reason).toBe('completed');
          events = call('spawn_agent', { task_name: 'Third', message: 'Third later collaborator' });
          break;
        case 8:
          thirdTarget = body.target;
          c = await childSession(body.dispatch_id);
          events = call('wait_agent', { dispatch_ids: [body.dispatch_id] });
          break;
        case 9:
          expect(body.reason).toBe('completed');
          events = call('list_agents', {});
          break;
        case 10: {
          checkDirectory(body.directory, true);
          // Only the host directory supports filters, pagination and full source bodies.
          const page = await store.listStableAgents({ ...scope, limit: 1 });
          expect(page.items[0]!.agentId).toBe(a);
          expect(page.items[0]!.assignmentSource.content).toBe(assignments[0]!);
          expect(page.items[0]!.currentWorkSource.content).toBe(followup);
          const next = await store.listStableAgents({
            ...scope,
            afterSeq: page.nextAfterSeq!,
            upperSeq: page.upperSeq,
          });
          expect(next.items.map((item) => item.agentId)).toEqual([b, c]);
          expect(next.items[0]!.assignmentSource.content).toBe(assignments[1]!);
          beforeGapFacts = await facts();
          // A replay gap is a property of the mailbox page. Keep the live
          // control observer independent from this simulated compaction.
          const listEvents = store.listAgentEvents.bind(store);
          store.listAgentEvents = async (input) => {
            store.listAgentEvents = listEvents;
            const page = await listEvents({
              ...input,
              afterSeq: (await store.getMetadata()).lastChangeCursor,
            });
            return { ...page, historyGap: true };
          };
          events = call('wait_agent', { timeout_ms: 0 });
          break;
        }
        case 11:
          expect(body).toEqual({ reason: 'timeout', events: [], history_gap: true });
          expect(await facts()).toBe(beforeGapFacts);
          events = call('wait_agent', { timeout_ms: 0 });
          break;
        case 12:
          expect(body).toEqual({ reason: 'timeout', events: [] });
          expect(await facts()).toBe(beforeGapFacts);
          events = [{ type: 'text_delta', text: 'All inspections accounted for.' }, finish];
          break;
        default:
          throw Error(`unexpected observation stage ${stage}`);
      }
      for (const e of events) yield e;
    },
  };
  const child: ModelAdapter = {
    async *stream() {
      childCalls++;
      yield { type: 'text_delta', text: 'Exact completed inspection.' };
      yield finish;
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
        roles: [{ id: 'worker', configurationId: 'worker', description: 'general' }],
      }),
    ],
    permissions: {
      async authorize() {
        return { allowed: true, revision: 'current' };
      },
    },
    compressor: {
      id: 'observation.summary',
      version: '1',
      async shouldCompress(input) {
        return input.session.id === 'root' && triggerCompression && !compressed;
      },
      async prepare() {
        compressed = true;
        return {
          instructions: 'OBSERVATION_SUMMARY_REQUEST preserve responsibility references',
          snapshot: {},
        };
      },
      async validateSummary(input) {
        return input.summary === summary;
      },
    },
    childConfigurations: [
      { id: 'worker', version: '1', model: child, modelId: 'child', toolIds: [], snapshot: {} },
    ],
  });
  try {
    await runtime.createWorkspace({
      expectedStoreId,
      id: 'w',
      name: 'temp',
      rootUri: pathToFileURL(directory).href,
    });
    for (const sessionId of ['foreign-root', 'root'])
      await runtime.createSession({
        expectedStoreId,
        sessionId,
        workspaceId: 'w',
        subjectId: 'owner',
        commandId: `create-${sessionId}`,
        title: sessionId,
      });
    await runtime.submitCommand({
      expectedStoreId,
      sessionId: 'foreign-root',
      subjectId: 'owner',
      commandId: 'foreign-work',
      request: { kind: 'run.start', content: 'foreign work' },
    });
    await runtime.waitForCommand('foreign-work', { timeoutMs: 5000 });
    expect(foreign).toBeTruthy();
    const originalSelection = (await store.getSession('root'))!.contextSelectionId;
    await runtime.submitCommand({
      expectedStoreId,
      sessionId: 'root',
      subjectId: 'owner',
      commandId: 'work',
      request: { kind: 'run.start', content: 'Observe exact collaborator identities' },
    });
    await runtime.waitForCommand('work', { timeoutMs: 10000 });
    expect(stage).toBe(13);
    expect(childCalls).toBe(5);
    const selected = await store.getSelectedContext({ expectedStoreId, sessionId: 'root' });
    expect(selected.compression).toBeDefined();
    expect(selected.selection.id).toBe(originalSelection);
    const carriers = (await store.listExecutions('root')).filter((e) => e.childSessionId);
    expect(carriers.filter((e) => e.childSessionId === a)).toHaveLength(2);
    const directoryTools = (await store.listExecutions('root')).filter(
      (e) => e.definitionId === 'task.list' && e.status === 'succeeded',
    );
    expect(directoryTools).toHaveLength(4);
    for (const execution of directoryTools) {
      expect(execution.result).toMatchObject({ outcome: 'succeeded' });
      expect(JSON.stringify(execution.result)).not.toContain('UNIQUE_LEFT_TAIL');
    }
    await runtime.close();
    const db = new Database(join(profile.dataRoot, profile.profile, 'core.db'));
    // Directory-only placement above Number precision; no execution/context qualification is fabricated.
    const commands = db
      .query(
        "SELECT id FROM command WHERE session_id='root' AND kind='operation.agent' ORDER BY seq",
      )
      .all() as { id: string }[];
    commands.forEach((command, i) => {
      db.run('UPDATE command SET seq=? WHERE id=?', [9007199254740993n + BigInt(i), command.id]);
    });
    db.run("UPDATE session SET next_seq=9007199254741100 WHERE id='root'");
    db.close();
    const readonly = await openSqliteStore({ ...profile, mode: 'readonly' });
    try {
      const cursor = (await readonly.getMetadata()).lastChangeCursor,
        count = providerCalls,
        childCount = childCalls;
      const coldContext = await readonly.getSelectedContext({ expectedStoreId, sessionId: 'root' });
      expect(coldContext.compression?.id).toBe(selected.compression!.id);
      expect(coldContext.selection.id).toBe(originalSelection);
      const before = JSON.stringify(
        (await readonly.listExecutions('root')).map((e) => e.resultAcceptance),
      );
      const first = await readonly.listStableAgents({ ...scope, limit: 2 });
      expect(first.items.map((i) => i.agentId)).toEqual([a, b]);
      expect(first.nextAfterSeq).not.toBeNull();
      expect(BigInt(first.items[0]!.seq)).toBeGreaterThan(9007199254740992n);
      expect(first.items.map((i) => i.seq)).toEqual(['9007199254740993', '9007199254740994']);
      const last = await readonly.listStableAgents({
        ...scope,
        limit: 2,
        afterSeq: first.nextAfterSeq!,
        upperSeq: first.upperSeq,
      });
      expect(last.items.map((i) => i.agentId)).toEqual([c]);
      expect(last.nextAfterSeq).toBeNull();
      expect(first.items[0]!.assignmentSource.content).toBe(assignments[0]!);
      expect(first.items[0]!.currentWorkSource.content).toBe(followup);
      expect(first.items[1]!.assignmentSource.content).toBe(assignments[1]!);
      const empty = await readonly.listStableAgents({
        ...scope,
        afterSeq: first.upperSeq,
        upperSeq: first.upperSeq,
      });
      expect(empty.items).toHaveLength(0);
      expect(empty.nextAfterSeq).toBeNull();
      for (const [patch, code] of [
        [{ agentIds: [a, foreign] }, 'agent_unavailable'],
        [{ agentIds: [a, 'missing-agent'] }, 'agent_unavailable'],
        [{ agentIds: [a, a] }, 'invalid_request'],
        [{ afterSeq: '01' }, 'invalid_cursor'],
        [{ upperSeq: '9223372036854775807' }, 'invalid_cursor'],
      ] as [Partial<Parameters<typeof readonly.listStableAgents>[0]>, string][]) {
        let failure: unknown;
        try {
          await readonly.listStableAgents({
            ...scope,
            ...patch,
            ...('agentIds' in patch ? { agentIds: [...patch.agentIds!] } : {}),
          });
        } catch (error) {
          failure = error;
        }
        expect(failure).toMatchObject({ code });
      }
      const filteredFromStart = await readonly.listStableAgents({
        ...scope,
        agentIds: [b],
        limit: 1,
      });
      expect(filteredFromStart.items.map((i) => i.agentId)).toEqual([b]);
      expect(filteredFromStart.nextAfterSeq).toBeNull();
      const foreignPage = await readonly.listStableAgents({
        ...scope,
        sessionId: 'foreign-root',
        limit: 1,
      });
      expect(foreignPage.items.map((i) => i.agentId)).toEqual([foreign]);
      const numericCursor = await readonly.listStableAgents({
        ...scope,
        afterSeq: foreignPage.items[0]!.seq,
        limit: 2,
      });
      expect(numericCursor.items.map((i) => i.agentId)).toEqual([a, b]);
      expect(numericCursor.items.every((i) => i.agentId !== foreign)).toBe(true);

      expect((await readonly.getMetadata()).lastChangeCursor).toBe(cursor);
      expect(
        JSON.stringify((await readonly.listExecutions('root')).map((e) => e.resultAcceptance)),
      ).toBe(before);
      expect(providerCalls).toBe(count);
      expect(childCalls).toBe(childCount);
    } finally {
      await readonly.close();
    }
  } finally {
    await runtime.close();
    await store.close();
    rmSync(directory, { recursive: true, force: true });
  }
}, 20000);
