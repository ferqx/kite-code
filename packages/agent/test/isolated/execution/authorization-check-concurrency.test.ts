import { expect, test } from 'bun:test';
import { rmSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { temporaryDirectory } from '../../../../../tests/fixtures/test-filesystem';
import { createRuntime } from '../../../src';
import { openSqliteStore } from '../../../src/sqlite';
import { finish, permissionSnapshot } from './authorization-check/fixture';

test('concurrent legacy checks fail closed without scheduling any reviewer or dispatching effects', async () => {
  const root = temporaryDirectory('kite-review-model-concurrency-');
  const store = await openSqliteStore({ dataRoot: root, profile: 'test' });
  const arrivals: string[] = [];
  const effects: string[] = [];
  const sessions = Array.from({ length: 11 }, (_, i) => `review-${i}`);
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
        async *stream() {
          arrivals.push('unexpected');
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
    await Promise.all(sessions.map((id) => runtime.waitForCommand(`work-${id}`)));
    expect(arrivals).toEqual([]);
    expect(effects).toEqual([]);
    for (const id of sessions) {
      const rows = await store.listExecutions(id);
      expect(rows.filter((row) => row.kind === 'model').map((row) => row.definitionId)).toEqual([
        'main',
        'main',
      ]);
      const tool = rows.find((row) => row.definitionId === toolId);
      expect(tool?.status).toBe('failed');
      expect(tool?.authorization?.check).toBeUndefined();
      expect((await runtime.getExecution(tool!.id))?.result).toMatchObject({
        details: { reason: 'authorization_check_unavailable' },
      });
    }
  } finally {
    try {
      await runtime.close();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
}, 12000);
