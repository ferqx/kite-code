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

for (const mode of ['accept_edits', 'auto'] as const) {
  test(`${mode} delivers exact builtin messages both ways without manual approval, while explicit new work uses normal authorization`, async () => {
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
          tools: { mode: 'selected', include: ['task.spawn', 'task.message', 'task.follow_up'] },
        },
      }),
    );
    const reviews: ModelRequest[] = [];
    const history = historyReview(false);
    const assignments = historyReview(true);
    let selectHistory = false;
    let continueCurrent = false;
    const sameWork = 'Check the March item.';

    const host = createDefaultProcessConfiguration({
      profile,
      userConfigurationPath,
      localCodex: false,
      browser: false,
      credentialBackend: createTemporaryCredentialBackend(),
    });
    const store = await openSqliteStore(profile);
    const identity = {
      expectedStoreId: (await store.getMetadata()).storeId,
      subjectId: 'owner',
      sessionId: 'root',
    };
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
    const runtime = createRuntime({
      ...host,
      store,
      permissions: host.permissions!,
      artifacts: createArtifactStore({ profile, store }),
      modelConcurrency: 3,
      resolveRunConfiguration: async (input) => ({
        ...(selectHistory
          ? history.delegation(await host.resolveRunConfiguration!(input))
          : assignments.delegation(await host.resolveRunConfiguration!(input))),
        model: parent,
      }),
      resolveChildRunConfiguration: async (input) => ({
        ...assignments.delegation(await host.resolveChildRunConfiguration!(input)),
        model: child,
      }),
    });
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
      expect(reviews).toEqual([]);
      expect(assignments.inputs.map((t) => t.operation)).toEqual(
        mode === 'auto' ? ['task.spawn', 'task.message', 'task.message'] : [],
      );

      if (mode === 'auto') {
        selectHistory = true;
        await begin(
          'restricted',
          'Keep the restricted brief in this conversation.',
          call('follow_up_agent', {
            target,
            message: 'confidential: FIXTURE_CONTENT_MUST_NOT_LEAVE',
          }),
        );
        await settled('restricted');
        selectHistory = false;
        expect(history.inputs).toMatchObject([
          { domain: 'delegation', observations: { sensitive: true } },
        ]);
        expect(JSON.stringify(history.inputs)).not.toContain('FIXTURE_CONTENT_MUST_NOT_LEAVE');
        const attempted = (await store.listExecutions('root')).find(
          (e) => e.definitionId === 'task.follow_up',
        );
        expect(attempted?.authorization?.dispatched).toBe(false);
        expect(childRequests).toHaveLength(childCalls);
      }

      await begin(
        'follow',
        'The new statement is ready. Continue the review.',
        call('follow_up_agent', { target, message: 'Review the new statement.' }),
      );
      if (mode !== 'auto') {
        const approval = await until('explicit-follow-up-approval', async () =>
          (
            await store.listInteractions({
              expectedStoreId: identity.expectedStoreId,
              sessionId: identity.sessionId,
              state: 'pending',
            })
          ).interactions.find(({ definitionId }) => definitionId === 'task.follow_up'),
        );
        expect((await store.getExecution(approval.executionId))?.authorization?.dispatched).toBe(
          false,
        );
        expect(childRequests).toHaveLength(childCalls);
        await runtime.answerInteraction({
          ...identity,
          commandId: 'approve-follow',
          presentationSessionId: identity.sessionId,
          interactionId: approval.id,
          expectedRevision: approval.revision,
          answer: { kind: 'approval', decision: 'approve', optionId: 'once' },
        });
      }
      await settled('follow');
      expect(reviews).toHaveLength(0);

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
      expect(reviews).toHaveLength(0);

      if (mode === 'accept_edits') {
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
        ).toHaveLength(1); // Only the earlier new task required a human.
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
      expect(reviews).toHaveLength(0);
    } finally {
      await runtime.close();
      await store.close();
      removeTemporaryDirectory(root);
    }
  }, 36_000);
}
