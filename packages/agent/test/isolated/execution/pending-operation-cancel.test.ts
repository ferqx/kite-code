import { expect, test } from 'bun:test';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createFixedModel, type ModelEvent } from '@kite-ai/ai';
import {
  removeTemporaryDirectory,
  temporaryDirectory,
} from '../../../../../tests/fixtures/test-filesystem';
import { createRuntime } from '../../../src';
import { defineExtension, type ToolDefinition } from '../../../src/extensions';
import { openSqliteStore } from '../../../src/sqlite';
import type { InteractionRecord } from '../../../src/storage/types';

test('exact cancellation of a runless pending approval preserves its parent and sibling', async () => {
  const root = temporaryDirectory('kite-pending-operation-cancel-');
  const store = await openSqliteStore({ dataRoot: join(root, 'db'), profile: 'owned' });
  const expectedStoreId = (await store.getMetadata()).storeId;
  const base = { expectedStoreId, sessionId: 's', subjectId: 'owner' };
  let pendingEffects = 0;
  let siblingEffects = 0;
  const finish: ModelEvent = {
    type: 'finish',
    reason: 'stop',
    usage: { inputTokens: 1, outputTokens: 1 },
  };
  const model = createFixedModel([
    [
      { type: 'tool_call', id: 'parent', name: 'fixture.parent', arguments: '{}' },
      { ...finish, reason: 'tool_calls' },
    ],
    [finish],
  ]);
  const tools: ToolDefinition[] = [
    {
      id: 'fixture.parent',
      version: '1',
      description: 'Run independent attached operations',
      inputSchema: { type: 'object' },
      async execute(_input, context) {
        const refs = await Promise.all(
          ['fixture.pending', 'fixture.sibling'].map((definitionId) =>
            context.operations.ensure({
              key: definitionId,
              cancellation: 'attached',
              request: { kind: 'tool', definitionId, definitionVersion: '1', input: {} },
            }),
          ),
        );
        const results = await Promise.all(
          refs.map((ref) => context.operations.wait(ref, { signal: context.signal })),
        );
        expect(results.map((r) => r.result)).toMatchObject([
          { outcome: 'cancelled' },
          { outcome: 'succeeded' },
        ]);
        return { outcome: 'succeeded', content: 'Sibling continued' };
      },
    },
    {
      id: 'fixture.pending',
      version: '1',
      description: 'Pending operation',
      inputSchema: { type: 'object' },
      async execute() {
        pendingEffects++;
        return { outcome: 'succeeded', content: 'must not execute' };
      },
    },
    {
      id: 'fixture.sibling',
      version: '1',
      description: 'Independent sibling',
      inputSchema: { type: 'object' },
      async execute() {
        siblingEffects++;
        return { outcome: 'succeeded', content: 'sibling completed' };
      },
    },
  ];
  const runtime = createRuntime({
    store,
    model,
    extensions: [defineExtension({ id: 'fixture', version: '1', apiMajor: 1, tools })],
    permissions: {
      async authorize(request) {
        return request.definitionId === 'fixture.pending'
          ? {
              allowed: false,
              revision: '1',
              approval: { request: { title: 'Exact operation approval' } },
            }
          : { allowed: true, revision: '1' };
      },
    },
  });
  try {
    await runtime.createWorkspace({
      expectedStoreId,
      id: 'w',
      name: 'owned',
      rootUri: pathToFileURL(root).href,
    });
    await runtime.createSession({
      ...base,
      commandId: 'create',
      workspaceId: 'w',
      title: 'cancel only original operation',
    });
    await runtime.submitCommand({
      ...base,
      commandId: 'work',
      request: { kind: 'run.start', content: 'Run both independent operations' },
    });
    const until = Date.now() + 5000;
    let original: InteractionRecord | undefined;
    while (Date.now() < until) {
      original = (await runtime.listInteractions({ ...base, state: 'pending' })).interactions[0];
      if (original && siblingEffects === 1) break;
      await Bun.sleep(10);
    }
    expect(original?.definitionId).toBe('fixture.pending');
    expect(original?.runId).toBeNull();
    expect(siblingEffects).toBe(1);
    expect(pendingEffects).toBe(0);
    await runtime.cancelExecution({
      ...base,
      commandId: 'cancel-exact',
      executionId: original!.executionId,
    });
    await runtime.waitForCommand('work', { timeoutMs: 5000 });
    const interactions = (await runtime.listInteractions(base)).interactions;
    expect(interactions.find((i) => i.id === original!.id)).toMatchObject({
      state: 'cancelled',
      answer: null,
    });
    const executions = await store.listExecutions('s');
    expect(executions.find((e) => e.id === original!.executionId)).toMatchObject({
      status: 'cancelled',
      authorization: { dispatched: false },
    });
    expect(executions.find((e) => e.definitionId === 'fixture.sibling')?.status).toBe('succeeded');
    expect(executions.find((e) => e.definitionId === 'fixture.parent')?.status).toBe('succeeded');
    expect(pendingEffects).toBe(0);
    expect(siblingEffects).toBe(1);
  } finally {
    await runtime.close();
    removeTemporaryDirectory(root);
  }
});
