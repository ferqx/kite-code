import { expect, test } from 'bun:test';
import { rmSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { temporaryDirectory } from '../../../../../tests/fixtures/test-filesystem';
import { createRuntime } from '../../../src';
import { openSqliteStore } from '../../../src/sqlite';
import { eventually, finish, permissionSnapshot } from './authorization-check/fixture';

test('independent automatic checks reach the model without a default queue but still gate each effect', async () => {
  const root = temporaryDirectory('kite-review-model-concurrency-');
  const store = await openSqliteStore({ dataRoot: root, profile: 'test' });
  const release = Promise.withResolvers<void>();
  const arrivals: string[] = [];
  const effects: string[] = [];
  const sessions = Array.from({ length: 11 }, (_, i) => `review-${i}`);
  const denied = sessions.at(-1)!;
  const toolId = 'fixture.effect';
  const runtime = createRuntime({
    store,
    modelId: 'main',
    model: {
      async *stream(input) {
        if (!input.messages.some(({ role }) => role === 'tool')) {
          const label = input.messages.find(({ role }) => role === 'user')?.content;
          yield {
            type: 'tool_call',
            id: 'effect',
            name: toolId,
            arguments: JSON.stringify({ label }),
          };
          yield { ...finish, reason: 'tool_calls' };
        } else {
          yield finish;
        }
      },
    },
    authorizationCheck: {
      id: 'checker',
      version: '1',
      modelId: 'reviewer',
      model: {
        async *stream(input) {
          expect(input.tools).toEqual([]);
          const payload = JSON.parse(input.messages.find(({ role }) => role === 'user')!.content!);
          const label = payload.target.input.label;
          expect(sessions).toContain(label);
          expect(payload.target.sessionId).toBe(label);
          arrivals.push(label);
          await release.promise;
          yield {
            type: 'text_delta',
            text: JSON.stringify({
              decision: label === denied ? 'reject' : 'approve_once',
              reason: 'Exact independent fixture operation',
            }),
          };
          yield finish;
        },
      },
    },
    permissions: {
      async authorize(request) {
        return request.definitionId === toolId
          ? {
              allowed: false,
              revision: 'review',
              snapshot: permissionSnapshot,
              check: { request: request.input },
            }
          : { allowed: true, revision: 'fixture' };
      },
    },
    extensions: [
      {
        id: 'fixture',
        version: '1',
        apiMajor: 1,
        tools: [
          {
            id: toolId,
            version: '1',
            description: 'Record one harmless fixture effect',
            inputSchema: { type: 'object', properties: { label: { type: 'string' } } },
            async execute(input) {
              effects.push((input as { label: string }).label);
              return { outcome: 'succeeded', content: 'recorded' };
            },
          },
        ],
      },
    ],
  });
  try {
    const expectedStoreId = (await store.getMetadata()).storeId;
    await runtime.createWorkspace({
      expectedStoreId,
      id: 'w',
      name: 'review fixture',
      rootUri: pathToFileURL(root).href,
    });
    const base = { expectedStoreId, subjectId: 'owner' };
    await Promise.all(
      sessions.map(async (sessionId) => {
        await runtime.createSession({
          ...base,
          sessionId,
          workspaceId: 'w',
          commandId: `create-${sessionId}`,
          title: sessionId,
        });
        await runtime.submitCommand({
          ...base,
          sessionId,
          commandId: `work-${sessionId}`,
          request: { kind: 'run.start', content: sessionId },
        });
      }),
    );
    await eventually(async () => (arrivals.length === sessions.length ? true : null));
    expect([...arrivals].sort()).toEqual([...sessions].sort());
    expect(effects).toEqual([]);
    const executing = await Promise.all(sessions.map((id) => store.listExecutions(id)));
    expect(
      executing.every((list) =>
        list.some(
          (execution) =>
            execution.kind === 'tool' &&
            execution.status === 'planned' &&
            execution.authorization?.check?.status === 'running',
        ),
      ),
    ).toBe(true);

    release.resolve();
    await Promise.all(sessions.map((id) => runtime.waitForCommand(`work-${id}`)));
    expect([...effects].sort()).toEqual(sessions.filter((id) => id !== denied).sort());
    const rejected = (await store.listExecutions(denied)).find(({ kind }) => kind === 'tool');
    expect(rejected).toMatchObject({
      status: 'failed',
      authorization: { dispatched: false, check: { decision: 'reject' } },
    });
  } finally {
    release.resolve();
    try {
      await runtime.close();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
}, 12000);
