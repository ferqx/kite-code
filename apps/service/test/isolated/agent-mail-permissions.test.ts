import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRuntime } from '@kite-ai/agent';
import { createArtifactStore } from '@kite-ai/agent/artifacts';
import { createTemporaryCredentialBackend } from '@kite-ai/agent/config';
import { selectProfile } from '@kite-ai/agent/profile';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import type { ModelAdapter, ModelEvent, ModelRequest } from '@kite-ai/ai';
import {
  privateDirectory,
  removeTemporaryDirectory,
  temporaryDirectory,
} from '../../../../tests/fixtures/test-filesystem';
import { createDefaultProcessConfiguration } from '../../src/configuration';
import { routeId } from '../../src/user-configuration';
import { historyReview } from '../fixtures/history-review';
import { initializeLivePermissionFixture } from '../fixtures/live-permission-fixture';

function finish(reason: 'stop' | 'tool_calls'): ModelEvent {
  return { type: 'finish', reason, usage: { inputTokens: 1, outputTokens: 1 } };
}

function call(name: string, input: object): ModelEvent[] {
  return [
    { type: 'tool_call', id: crypto.randomUUID(), name, arguments: JSON.stringify(input) },
    finish('tool_calls'),
  ];
}

async function until<T>(label: string, read: () => Promise<T | undefined>) {
  const deadline = Date.now() + 7_000;
  while (true) {
    const value = await read();
    if (value !== undefined) return value;
    if (Date.now() > deadline) throw Error(`agent_mail_permission_deadline:${label}`);
    await Bun.sleep(10);
  }
}

async function openMailFixture(custom: boolean, parent: ModelAdapter, child: ModelAdapter) {
  const root = temporaryDirectory('kite-agent-mail-permissions-');
  const workspace = join(root, 'work');
  const profile = selectProfile({ dataRoot: join(root, 'data'), profile: 'owned' });
  privateDirectory(workspace);
  privateDirectory(profile.profilePath);
  const userConfigurationPath = join(profile.profilePath, 'config.jsonc');
  writeFileSync(
    userConfigurationPath,
    JSON.stringify({
      providers: {
        local: {
          type: 'openai-compatible',
          baseURL: 'http://127.0.0.1:9/v1',
          models: { fixture: {} },
        },
      },
      agent: {
        tools: {
          mode: 'selected',
          include: ['task.spawn', 'task.message', 'task.follow_up', 'task.list', 'task.interrupt'],
        },
      },
    }),
  );
  // A reviewer that would refuse every delegation must never see internal mail.
  const assignments = historyReview(false);
  const host = createDefaultProcessConfiguration({
    profile,
    userConfigurationPath,
    localCodex: false,
    browser: false,
    ...(custom ? { child: [{ id: 'worker', version: '7', toolPolicy: 'parent' as const }] } : {}),
    credentialBackend: createTemporaryCredentialBackend(),
  });
  const store = await openSqliteStore(profile);
  const identity = {
    expectedStoreId: (await store.getMetadata()).storeId,
    subjectId: 'owner',
    sessionId: 'root',
  };
  const runtime = createRuntime({
    ...host,
    store,
    permissions: host.permissions!,
    artifacts: createArtifactStore({ profile, store }),
    modelConcurrency: 3,
    resolveRunConfiguration: async (input) => ({
      ...assignments.delegation(await host.resolveRunConfiguration!(input)),
      model: parent,
    }),
    resolveChildRunConfiguration: async (input) => ({
      ...assignments.delegation(await host.resolveChildRunConfiguration!(input)),
      model: child,
    }),
  });

  async function initialize(mode: 'accept_edits' | 'auto' | 'full') {
    host.permissionManagement!(runtime);
    await runtime.createWorkspace({
      expectedStoreId: identity.expectedStoreId,
      id: 'w',
      name: 'Owned fixture',
      rootUri: pathToFileURL(workspace).href,
    });
    await runtime.createSession({
      ...identity,
      commandId: 'create',
      workspaceId: 'w',
      title: 'January reconciliation',
    });
    await initializeLivePermissionFixture({
      ...identity,
      runtime,
      profile,
      workspaceId: 'w',
      mode,
      trusted: true,
    });
  }
  function assertNoReview() {
    expect(assignments.inputs).toHaveLength(0);
    const database = new Database(profile.databasePath, { readonly: true });
    try {
      expect(
        database
          .query("SELECT count(*) AS count FROM shell_review WHERE action_domain='delegation'")
          .get(),
      ).toEqual({ count: 0 });
    } finally {
      database.close();
    }
  }
  async function close() {
    await runtime.close();
    await store.close();
    removeTemporaryDirectory(root);
  }
  return { store, identity, profile, runtime, assignments, initialize, assertNoReview, close };
}

for (const [mode, custom] of [
  ['accept_edits', false],
  ['auto', false],
  ['full', false],
  ['accept_edits', true],
  ['auto', true],
] as const) {
  test(`${mode} sends both ways and starts explicit follow-up without reviewing coordination, custom=${custom}`, async () => {
    let continueCurrent = false;
    const sameWork = 'Check the March item.';
    const upwardBody = 'Finance has not supplied the final cutoff.';
    const downwardBody = 'Use the payment timestamp when the new statement arrives.';
    const parentRequests: ModelRequest[] = [];
    const childRequests: ModelRequest[] = [];
    const parentActions = new Map<string, ModelEvent[]>();
    const parent: ModelAdapter = {
      async *stream(request) {
        parentRequests.push(request);
        const input = request.messages.find(
          ({ role, content }) => role === 'user' && parentActions.has(content),
        );
        if (input) {
          const action = parentActions.get(input.content)!;
          parentActions.delete(input.content);
          yield* action;
        } else if (
          continueCurrent &&
          (await store.getExecution(request.requestId))?.originCommandId === 'same-work'
        ) {
          const child = (
            await store.listStableAgents({ ...identity, extensionId: 'builtin.task' })
          ).items.at(-1)!;
          const target = `a${child.seq}`;
          continueCurrent = false;
          yield* call('follow_up_agent', { target, message: sameWork });
        } else {
          yield { type: 'text_delta', text: 'Recorded.' };
          yield finish('stop');
        }
      },
    };
    const child: ModelAdapter = {
      async *stream(request) {
        childRequests.push(request);
        if (childRequests.length === 1) {
          yield* call('send_agent_message', { target: 'parent', message: upwardBody });
        } else {
          yield { type: 'text_delta', text: 'The requested review is complete.' };
          yield finish('stop');
        }
      },
    };

    const { store, identity, profile, runtime, assignments, initialize, assertNoReview, close } =
      await openMailFixture(custom, parent, child);
    const begin = (id: string, content: string, action: ModelEvent[]) => {
      parentActions.set(content, action);
      return runtime.submitCommand({
        ...identity,
        commandId: id,
        request: { kind: 'run.start', modelId: routeId('local', 'fixture'), content },
      });
    };
    const settled = async (id: string) => {
      const command = await runtime.waitForCommand(id, { timeoutMs: 7_000 });
      expect(command.status).toBe('applied');
      expect((await store.getRun((command.receipt as { runId: string }).runId))?.status).toBe(
        'completed',
      );
    };
    try {
      await initialize(mode);
      await begin(
        'original',
        'Ask a collaborator to check the original statement.',
        call('spawn_agent', { task_name: 'Statement review', message: 'Check the statement.' }),
      );
      await settled('original');
      const directory = () => store.listStableAgents({ ...identity, extensionId: 'builtin.task' });
      const original = await until('original-child-idle', async () =>
        (await directory()).items.find(({ state }) => state === 'idle'),
      );
      await runtime.waitForCommand(`child-start-${original.ref.executionId}`, {
        timeoutMs: 7_000,
      });
      const childSessionId = original.agentId;
      const target = `a${original.seq}`;
      const childIdentity = { ...identity, sessionId: childSessionId };
      const mailTo = async (recipient: typeof identity) =>
        (await store.listAgentMessages(recipient)).items.filter(({ kind }) => kind === 'message');
      const assertMail = async (senderSession: string, recipient: typeof identity) => {
        const sends = (await store.listExecutions(senderSession)).filter(
          ({ definitionId }) => definitionId === 'task.message',
        );
        expect(sends).toMatchObject([
          {
            status: 'succeeded',
            authorization: { dispatched: true },
            result: { details: { accepted: true, delivery: 'queued' } },
          },
        ]);
        expect(sends[0]!.authorization?.human).toBeUndefined();
        expect(sends[0]!.authorization?.check).toBeUndefined();
        expect(await mailTo(recipient)).toMatchObject([
          { sourceExecutionId: sends[0]!.id, sourceSessionId: senderSession },
        ]);
        expect(
          (
            await store.listInteractions({
              expectedStoreId: identity.expectedStoreId,
              sessionId: senderSession,
            })
          ).interactions.filter(({ definitionId }) => definitionId === 'task.message'),
        ).toEqual([]);
        return sends[0]!;
      };

      await assertMail(childSessionId, identity);
      // A completion may carry the in-flight message or a successor parent turn
      // can adopt it. The real parent Model sees the same original sender mail.
      const { id: upwardId, receivedRunId: upwardRun } = await until('parent-received', async () =>
        (await mailTo(identity)).find(({ state }) => state === 'received'),
      );
      await until('parent-model-consumed', async () =>
        parentRequests.some(({ messages }) =>
          messages.some(
            ({ content, sourceIds }) =>
              sourceIds?.includes(upwardId) && content.includes(upwardBody),
          ),
        )
          ? true
          : undefined,
      );
      const before = (await store.getView(childSessionId)).runs.map(({ id }) => id);
      const childCalls = childRequests.length;
      expect(before).toHaveLength(1);
      expect(upwardRun).not.toBeNull();
      await begin(
        'relay',
        'Relay the settled cutoff without starting any new review.',
        call('send_agent_message', { target, message: downwardBody }),
      );
      await settled('relay');
      await assertMail('root', childIdentity);
      expect(await mailTo(childIdentity)).toMatchObject([
        { state: 'accepted', targetRunId: null, receivedRunId: null },
      ]);
      expect((await directory()).items).toMatchObject([{ agentId: childSessionId, state: 'idle' }]);
      expect((await store.getView(childSessionId)).runs.map(({ id }) => id)).toEqual(before);
      expect(childRequests).toHaveLength(childCalls);
      expect(assignments.inputs).toEqual([]);

      await begin(
        'follow',
        'The new statement is ready. Continue the review.',
        call('follow_up_agent', {
          target,
          message: 'Review the new confidential: FIXTURE_STATEMENT.',
        }),
      );
      await settled('follow');
      expect(assignments.inputs).toEqual([]);

      const received = await until('child-received', async () =>
        (await mailTo(childIdentity)).find(({ state }) => state === 'received'),
      );
      await until('child-model-consumed', async () =>
        childRequests[childCalls]?.messages.some(
          ({ sourceIds, content }) =>
            sourceIds?.includes(received.id) && content.includes(downwardBody),
        )
          ? true
          : undefined,
      );
      const after = (await store.getView(childSessionId)).runs.map(({ id }) => id);
      expect(after).toHaveLength(2);
      expect(JSON.stringify(childRequests[childCalls]?.messages)).toContain('FIXTURE_STATEMENT');
      expect(after).toContain(before[0]!);
      expect(received.receivedRunId).toBe(after.find((id) => !before.includes(id))!);
      expect(
        (await store.listMessages(childSessionId)).filter(({ sourceIds }) =>
          sourceIds?.includes(received.id),
        ),
      ).toHaveLength(1);

      await begin(
        'foreign',
        'Try a target outside this conversation.',
        call('send_agent_message', { target: 'parent', message: 'Unavailable target.' }),
      );
      await settled('foreign');
      expect(
        (await store.listExecutions('root')).filter(
          ({ definitionId }) => definitionId === 'task.message',
        ),
      ).toMatchObject([{ status: 'succeeded' }, { status: 'failed' }]);
      expect(await mailTo(identity)).toHaveLength(1);
      expect(await mailTo(childIdentity)).toHaveLength(1);
      expect(assignments.inputs).toHaveLength(0);

      await until('follow-up settled', async () =>
        (await directory()).items.find(({ state }) => state === 'idle'),
      );
      await begin('directory', 'List the collaborators.', call('list_agents', {}));
      await settled('directory');
      await begin(
        'interrupt',
        'Interrupt the selected collaborator.',
        call('interrupt_agent', { target }),
      );
      await settled('interrupt');
      const work = await store.listExecutions('root');
      for (const definitionId of [
        'task.spawn',
        'task.follow_up',
        'task.list',
        'task.interrupt',
        custom ? 'agent/worker' : 'agent/general',
      ]) {
        const command = work.find((row) => row.definitionId === definitionId);
        expect(command).toMatchObject({ status: 'succeeded', authorization: { dispatched: true } });
        expect(command?.authorization?.human).toBeUndefined();
        expect(command?.authorization?.check).toBeUndefined();
        if (definitionId.startsWith('agent/'))
          expect(command?.definitionVersion).toBe(custom ? '7' : '1');
      }
      expect((await store.listInteractions(identity)).interactions).toEqual([]);
      expect((await store.listInteractions(childIdentity)).interactions).toEqual([]);
      if (!custom && mode === 'auto') {
        await begin(
          'invalid-title',
          'Attempt a credential-bearing title.',
          call('spawn_agent', { task_name: 'token=fixture', message: 'Review the statement.' }),
        );
        await settled('invalid-title');
        expect(
          (await store.listExecutions('root')).find(
            (row) => row.definitionId === 'task.spawn' && row.rootWorkCommandId === 'invalid-title',
          ),
        ).toMatchObject({
          status: 'failed',
          authorization: { dispatched: false },
          result: {
            details: { code: 'permission_denied', reason: 'action_review_private_target' },
          },
        });
        expect((await directory()).items).toHaveLength(1);
      }
      if (mode === 'accept_edits' && !custom) {
        continueCurrent = true;
        await begin(
          'same-work',
          'Delegate March and ask for the same check again.',
          call('spawn_agent', {
            task_name: 'March check',
            message: sameWork,
            agent_type: 'explore',
          }),
        );
        await settled('same-work');
        expect(continueCurrent).toBe(false);
        const work = (await store.listExecutions('root')).filter(
          (row) => row.rootWorkCommandId === 'same-work',
        );
        expect(work.find((row) => row.definitionId === 'task.follow_up')).toMatchObject({
          status: 'succeeded',
          authorization: { dispatched: true },
        });
        expect(
          (await store.listInteractions(identity)).interactions.filter(
            (row) => row.definitionId === 'task.follow_up',
          ),
        ).toHaveLength(0);
      }

      await initializeLivePermissionFixture({
        ...identity,
        runtime,
        profile,
        workspaceId: 'w',
        mode,
        trusted: false,
      });
      await begin(
        'untrusted',
        'Send the collaborator an internal update.',
        call('send_agent_message', { target, message: 'No authority to queue this.' }),
      );
      await settled('untrusted');
      const denied = (await store.listExecutions('root')).find(
        ({ definitionId, rootWorkCommandId }) =>
          definitionId === 'task.message' && rootWorkCommandId === 'untrusted',
      );
      expect(denied).toMatchObject({
        status: 'failed',
        authorization: { dispatched: false },
        result: { details: { code: 'permission_denied', reason: 'workspace_untrusted' } },
      });
      expect(await mailTo(childIdentity)).toHaveLength(1);
      assertNoReview();
    } finally {
      await close();
    }
  }, 36_000);
}

test('a confirmed message to an active worker@7 wakes only that child once after its turn ends without approval', async () => {
  const ready = Promise.withResolvers<void>();
  const finishChild = Promise.withResolvers<void>();
  const content = 'The finance cutoff is now confirmed.';
  const childRequests: ModelRequest[] = [];
  let stage = 0;
  let targetId = '';
  let firstCarrier = '';
  const parent: ModelAdapter = {
    async *stream() {
      if (++stage === 1) {
        yield* call('spawn_agent', { task_name: 'Statement', message: 'Check the statement.' });
      } else if (stage === 2) {
        await ready.promise;
        const [target] = (
          await store.listStableAgents({ ...identity, extensionId: 'builtin.task' })
        ).items;
        firstCarrier = target!.ref.executionId!;
        targetId = target!.agentId;
        yield* call('send_agent_message', { target: `a${target!.seq}`, message: content });
      } else {
        yield { type: 'text_delta', text: 'Recorded.' };
        yield finish('stop');
      }
    },
  };
  const child: ModelAdapter = {
    async *stream(request) {
      childRequests.push(request);
      yield { type: 'text_delta', text: 'Checked.' };
      ready.resolve();
      if (childRequests.length === 1) await finishChild.promise;
      yield finish('stop');
    },
  };
  const { store, identity, runtime, initialize, assertNoReview, close } = await openMailFixture(
    true,
    parent,
    child,
  );
  const queue = store.queueAgentMessage.bind(store);
  let envelope = '';
  let originalRun = '';
  store.queueAgentMessage = async (input) => {
    const queued = await queue(input);
    if (input.stableTarget === targetId) {
      // Hold the sender between durable queue admission and sender confirmation.
      const mail = await store.getAgentMessage({
        ...identity,
        sessionId: targetId,
        messageId: queued.id,
      });
      expect(mail?.state).toBe('pending_sender');
      envelope = queued.id;
      originalRun = mail!.targetRunId!;
      finishChild.resolve();
      await until('original-carrier-completed', async () =>
        (await store.getExecution(firstCarrier))?.status === 'succeeded' ? true : undefined,
      );
    }
    return queued;
  };
  try {
    await initialize('auto');
    const command = {
      ...identity,
      commandId: 'late-fact',
      request: {
        kind: 'run.start' as const,
        modelId: routeId('local', 'fixture'),
        content: 'Review the statement.',
      },
    };
    await runtime.submitCommand(command);
    const applied = await runtime.waitForCommand(command.commandId, { timeoutMs: 7_000 });
    expect(applied.status).toBe('applied');
    expect(await runtime.submitCommand(command)).toEqual(applied);
    const work = await until('late-carrier-completed', async () => {
      const rows = await store.listExecutions(identity.sessionId);
      return rows.some(
        (row) =>
          row.id !== firstCarrier &&
          row.definitionId === 'agent/worker' &&
          row.status === 'succeeded',
      )
        ? rows
        : undefined;
    });
    const sends = work.filter((row) => row.definitionId === 'task.message');
    expect(sends).toHaveLength(1);
    const carriers = work.filter((row) => row.definitionId === 'agent/worker');
    expect(carriers).toHaveLength(2);
    expect(carriers[1]!.parentExecutionId).toBe(sends[0]!.id);
    for (const action of [...sends, ...carriers]) {
      expect(action).toMatchObject({ status: 'succeeded', authorization: { dispatched: true } });
      expect(action.authorization?.human).toBeUndefined();
      expect(action.authorization?.check).toBeUndefined();
    }
    for (const carrier of carriers)
      expect(carrier).toMatchObject({ definitionVersion: '7', childSessionId: targetId });
    const runs = (await store.getView(targetId)).runs;
    expect(runs).toHaveLength(2);
    expect(runs[0]!.id).toBe(originalRun);
    expect(runs[1]!.status).toBe('completed');
    const recipient = { ...identity, sessionId: targetId };
    expect((await store.listAgentMessages(recipient)).items).toMatchObject([
      {
        id: envelope,
        sourceExecutionId: sends[0]!.id,
        state: 'received',
        targetRunId: originalRun,
        receivedRunId: runs[1]!.id,
      },
    ]);
    expect(
      (await store.listMessages(targetId)).filter((item) => item.sourceIds?.includes(envelope)),
    ).toHaveLength(1);
    expect(childRequests).toHaveLength(2);
    expect(
      childRequests[1]!.messages.filter(
        (item) => item.sourceIds?.includes(envelope) && item.content.includes(content),
      ),
    ).toHaveLength(1);
    for (const scope of [identity, recipient])
      expect((await store.listInteractions(scope)).interactions).toEqual([]);
    assertNoReview();
  } finally {
    ready.resolve();
    finishChild.resolve();
    await close();
  }
}, 25_000);
