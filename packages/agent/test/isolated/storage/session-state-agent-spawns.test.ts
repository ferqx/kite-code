import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { temporaryDirectory } from '../../../../../tests/fixtures/test-filesystem';
import { createArtifactStore } from '../../../src/artifacts';
import { canonicalJson, semanticDigest } from '../../../src/json';
import { ModelOutputWriter } from '../../../src/model-output';
import { openSqliteStore } from '../../../src/sqlite';
import type { Json, ToolCall } from '../../../src/storage/types';

const spawn = { id: 'task.spawn', version: '1', extensionId: 'builtin.task' };
const calls: ToolCall[] = ['a', 'b', 'separator', 'c', 'd'].map((id) => ({
  id,
  name: id === 'separator' ? 'task.list' : 'task.spawn',
  arguments: '{"prompt":"saved private assignment"}',
}));

async function fixture() {
  const dataRoot = temporaryDirectory('kite-session-agent-spawns-');
  const profile = { dataRoot, profile: 'test' };
  const store = await openSqliteStore(profile);
  const expectedStoreId = (await store.getMetadata()).storeId;
  const sessionId = 'root';
  const subjectId = 'owner';
  const originCommandId = 'work';
  const scope = { expectedStoreId, sessionId, subjectId };
  await store.createWorkspace({
    expectedStoreId,
    id: 'w',
    rootUri: 'file:///fixture',
    name: 'fixture',
  });
  await store.createSession({ ...scope, workspaceId: 'w', commandId: 'create', title: 'fixture' });
  await store.acceptCommand({
    ...scope,
    commandId: originCommandId,
    request: { kind: 'run.start', content: 'work' },
  });
  const owner = (await store.acquireSessionOwner(sessionId, 'fixture'))!;
  const owned = { expectedStoreId, owner };
  const run = await store.startRun({ ...owned, commandId: originCommandId, configuration: {} });
  const database = new Database(join(dataRoot, profile.profile, 'core.db'));
  const artifacts = createArtifactStore({ profile, store });
  const modelId = 'model';
  const step = 'step';
  const source = { kind: 'model_request', toolBindings: [spawn] };
  const saveModel = async (body: 'inline' | 'artifact') => {
    await store.planExecution({
      ...owned,
      sessionId,
      runId: run.id,
      originCommandId,
      executionId: modelId,
      stepId: step,
      callId: modelId,
      kind: 'model',
      definitionId: 'model-adapter',
      definitionVersion: '1',
      input: {},
      decisionSource: source,
    });
    await store.markDispatching({
      ...owned,
      executionId: modelId,
      authorization: {
        allowed: true,
        revision: 'fixture',
        definitionVersion: '1',
        inputDigest: await semanticDigest({}),
      },
      requirements: [],
      freshness: { checked: true, source },
    });
    let result: Json = { content: '', toolCalls: calls as unknown as Json };
    if (body === 'artifact') {
      let seq = 0;
      const writer = new ModelOutputWriter(
        { storeId: expectedStoreId, sessionId, subjectId, executionId: modelId },
        (value) =>
          artifacts.publish({
            ...scope,
            refId: `output-${++seq}`,
            scope: { kind: 'execution', id: modelId },
            mediaType: 'application/vnd.kite.model-output+json',
            content: Buffer.from(canonicalJson(value)),
          }),
        (modelOutput) =>
          store.persistModelPartial({ ...owned, executionId: modelId, content: '', modelOutput }),
      );
      for (const call of calls) await writer.call(call);
      result = {
        content: '',
        toolCalls: [],
        modelOutput: writer.descriptor(true) as unknown as Json,
        modelToolCalls: await Promise.all(
          calls.map(async (call) => ({
            id: call.id,
            name: call.name,
            inputDigest: await semanticDigest(JSON.parse(call.arguments)),
          })),
        ),
      };
    }
    await store.finishExecution({ ...owned, executionId: modelId, status: 'succeeded', result });
    return result;
  };
  const tool = (callId: string, stepId = step, originModelId = modelId) =>
    store.planExecution({
      ...owned,
      sessionId,
      runId: run.id,
      originCommandId,
      executionId: `tool-${callId}`,
      stepId,
      callId,
      kind: 'tool',
      definitionId: 'task.spawn',
      definitionVersion: '1',
      input: { prompt: 'saved private assignment' },
      decisionSource: { kind: 'model_decision', modelExecutionId: originModelId },
    });
  const result = async () =>
    (await store.getSessionState(sessionId)).executions.find(({ id }) => id === modelId)?.result;
  return {
    database,
    profile,
    store,
    source,
    saveModel,
    tool,
    result,
    async close() {
      database.close();
      await artifacts.close();
      await store.close();
      rmSync(dataRoot, { recursive: true, force: true });
    },
  };
}

test('lightweight SessionState preserves sealed call order before spawn preparations and binds only exact original Tools', async () => {
  const f = await fixture();
  try {
    await f.saveModel('inline');
    expect(await f.result()).toEqual({
      agentSpawnBatches: [
        [{ callId: 'a' }, { callId: 'b' }],
        [{ callId: 'c' }, { callId: 'd' }],
      ],
    });
    // Tools may be prepared in a different order than the original Model emitted them.
    await f.tool('b');
    await f.tool('c', 'different-step');
    await f.tool('d', 'step', 'foreign-model');
    await f.tool('a');
    const expected = {
      agentSpawnBatches: [
        [
          { callId: 'a', executionId: 'tool-a' },
          { callId: 'b', executionId: 'tool-b' },
        ],
        [{ callId: 'c' }, { callId: 'd' }],
      ],
    };
    expect(await f.result()).toEqual(expected);
    expect(
      (await f.store.getSessionState('root')).executions.find(({ id }) => id === 'tool-b')?.result,
    ).toBeNull();
    for (const bindings of [[{ ...spawn, extensionId: 'another.extension' }], [spawn, spawn]]) {
      f.database.run("UPDATE execution SET decision_source_json=? WHERE id='model'", [
        JSON.stringify({ ...f.source, toolBindings: bindings }),
      ]);
      expect(await f.result()).toBeNull();
    }
    f.database.run("UPDATE execution SET decision_source_json=? WHERE id='model'", [
      JSON.stringify(f.source),
    ]);
    const reopened = await openSqliteStore({ ...f.profile, mode: 'readonly' });
    try {
      expect(
        (await reopened.getSessionState('root')).executions.find(({ id }) => id === 'model')
          ?.result,
      ).toEqual(expected);
    } finally {
      await reopened.close();
    }
  } finally {
    await f.close();
  }
});

test('lightweight SessionState uses the complete scoped artifact call manifest with no private output', async () => {
  const f = await fixture();
  try {
    const saved = (await f.saveModel('artifact')) as Record<string, Json>;
    await f.tool('b');
    expect(await f.result()).toEqual({
      agentSpawnBatches: [
        [{ callId: 'a' }, { callId: 'b', executionId: 'tool-b' }],
        [{ callId: 'c' }, { callId: 'd' }],
      ],
    });
    const descriptor = saved.modelOutput as Record<string, Json>;
    for (const modelOutput of [
      { ...descriptor, complete: false },
      { ...descriptor, toolCallCount: 2 },
    ]) {
      f.database.run("UPDATE execution SET result_json=? WHERE id='model'", [
        JSON.stringify({ ...saved, modelOutput }),
      ]);
      expect(await f.result()).toBeNull();
    }
    const manifest = saved.modelToolCalls as Json[];
    f.database.run("UPDATE execution SET result_json=? WHERE id='model'", [
      JSON.stringify({ ...saved, modelToolCalls: [manifest[0], ...manifest.slice(0, -1)] }),
    ]);
    expect(await f.result()).toBeNull();
  } finally {
    await f.close();
  }
});
