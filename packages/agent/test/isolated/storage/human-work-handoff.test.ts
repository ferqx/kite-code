import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { temporaryDirectory } from '../../../../../tests/fixtures/test-filesystem';
import { grantDigest } from '../../../src/permission-grants';
import { openSqliteStore } from '../../../src/sqlite';
import type { Json } from '../../../src/storage/types';

async function fixture() {
  const dataRoot = temporaryDirectory('kite-stopped-input-');
  const store = await openSqliteStore({ dataRoot, profile: 'test' });
  const expectedStoreId = (await store.getMetadata()).storeId;
  const scope = { expectedStoreId, sessionId: 's', subjectId: 'user' };
  await store.createWorkspace({
    expectedStoreId,
    id: 'w',
    rootUri: 'file:///fixture',
    name: 'fixture',
  });
  await store.createSession({ ...scope, commandId: 'create', workspaceId: 'w', title: 's' });
  await store.acceptCommand({
    ...scope,
    commandId: 'A',
    request: { kind: 'run.start', content: 'Original A' },
  });
  const owner = (await store.acquireSessionOwner('s', 'fixture'))!;
  const owned = { expectedStoreId, owner };
  const run = await store.startRun({
    ...owned,
    commandId: 'A',
    configuration: {
      modelId: 'fixture',
      tools: [{ id: 'fixture.effect', version: '1', extensionId: 'fixture' }],
    },
  });
  const database = new Database(join(dataRoot, 'test', 'core.db'));
  const plan = (
    id: string,
    kind: 'model' | 'tool' = 'tool',
    source: Json = { kind: 'model_decision', modelExecutionId: 'model' },
  ) =>
    store.planExecution({
      ...owned,
      executionId: id,
      sessionId: 's',
      runId: run.id,
      originCommandId: 'A',
      stepId: 'step',
      callId: id,
      kind,
      definitionId: kind === 'model' ? 'fixture-model' : 'fixture.effect',
      definitionVersion: '1',
      input: {},
      decisionSource: source,
    });
  const dispatch = (
    id: string,
    source: Json = { kind: 'model_decision', modelExecutionId: 'model' },
  ) =>
    store.markDispatching({
      ...owned,
      executionId: id,
      authorization: {
        allowed: true,
        revision: 'policy',
        definitionVersion: '1',
        inputDigest: '44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a',
      },
      requirements: [],
      freshness: { checked: true, source },
    });
  return {
    store,
    database,
    scope,
    owned,
    owner,
    run,
    plan,
    dispatch,
    async close() {
      for (const execution of await store.listExecutions('s'))
        if (['planned', 'dispatching', 'running'].includes(execution.status))
          await store.finishExecution({
            ...owned,
            executionId: execution.id,
            status: 'cancelled',
            result: { content: 'isolated fixture cleanup' },
          });
      if ((await store.getRun(run.id))?.isActive)
        await store.finishRun({ ...owned, runId: run.id, status: 'cancelled', requirements: [] });
      database.close();
      await store.close();
      rmSync(dataRoot, { recursive: true, force: true });
    },
  };
}

test('explicit run stop preserves a confirmed file batch denial on every original call', async () => {
  const f = await fixture();
  try {
    const modelSource = { kind: 'model_request', requestId: 'model' };
    await f.plan('model', 'model', modelSource);
    await f.dispatch('model', modelSource);
    const inputs = [
      { path: 'sample.txt', old_string: 'a', new_string: 'A' },
      { path: 'sample.txt', old_string: 'b', new_string: 'B' },
    ];
    const calls = inputs.map((input, index) => ({
      id: 'edit-' + index,
      name: 'files.edit',
      arguments: JSON.stringify(input),
    }));
    await f.store.finishExecution({
      ...f.owned,
      executionId: 'model',
      status: 'succeeded',
      result: { content: '', toolCalls: calls },
      message: { role: 'assistant', content: '', toolCalls: calls, sourceIds: ['model'] },
    });
    const source = {
      kind: 'model_decision',
      modelExecutionId: 'model',
      fileEditBatch: {
        kind: 'file_edit_batch@1',
        modelExecutionId: 'model',
        leaderExecutionId: 'edit-0',
        digest: grantDigest({ test: 'exact-stopped-batch' }),
        members: inputs.map((input, i) => ({
          callId: calls[i]!.id,
          inputDigest: grantDigest(input),
        })),
      },
    };
    for (const [index, input] of inputs.entries())
      await f.store.planExecution({
        ...f.owned,
        executionId: calls[index]!.id,
        sessionId: 's',
        runId: f.run.id,
        originCommandId: 'A',
        stepId: 'step',
        callId: calls[index]!.id,
        kind: 'tool',
        definitionId: 'files.edit',
        definitionVersion: '2',
        input,
        decisionSource: source,
      });
    const card = await f.store.requestInteraction({
      ...f.owned,
      interactionId: 'batch-approval',
      executionId: 'edit-0',
      attempt: 1,
      kind: 'approval',
      definitionId: 'files.edit',
      definitionVersion: '2',
      inputDigest: grantDigest(inputs[0]!),
      policyRevision: 'policy',
      requiredRefs: [],
      source,
      request: {
        options: [
          { optionId: 'once', kind: 'once', presentation: { label: '仅此次', details: [] } },
        ],
      },
    });
    const answer = await f.store.answerInteraction({
      ...f.scope,
      commandId: 'deny-batch',
      presentationSessionId: 's',
      interactionId: card.id,
      expectedRevision: card.revision,
      answer: { kind: 'approval', decision: 'deny' },
    });
    expect(answer.status).toBe('applied');
    await f.store.cancelCommand({
      ...f.scope,
      commandId: 'stop-A-after-denial',
      targetCommandId: 'A',
    });
    const [history] = await f.store.readStoppedModelHistory({ ...f.scope, runId: f.run.id });
    expect(history?.executionId).toBe('model');
    const terminal = await f.store.finishRun({
      ...f.owned,
      runId: f.run.id,
      status: 'cancelled',
      requirements: [],
      stoppedModelOutput: {
        ...history!,
        calls: calls.map(({ id, name }) => ({ id, name })),
      },
    });
    expect(terminal.status).toBe('cancelled');
    const edits = await Promise.all(calls.map(({ id }) => f.store.getExecution(id)));
    expect(edits.map((row) => [row?.status, row?.authorization?.dispatched === true])).toEqual([
      ['failed', false],
      ['failed', false],
    ]);
    expect(edits[0]?.result).toMatchObject({ details: { code: 'approval_denied' } });
    expect(edits[1]?.result).toMatchObject({
      details: { code: 'approval_denied', kind: 'file_edit_batch@1', leaderExecutionId: 'edit-0' },
    });
  } finally {
    await f.close();
  }
});
