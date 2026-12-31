import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createFixedModel } from '@kite-ai/ai';
import { temporaryDirectory } from '../../../../../tests/fixtures/test-filesystem';
import { grantDigest } from '../../../src/permission-grants';
import { createRuntime } from '../../../src/runtime';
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
    rootUri: pathToFileURL(dataRoot).href,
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
    dataRoot,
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

for (const mode of ['unstarted', 'partial', 'complete'] as const)
  test(`system interruption retains only committed model-step history: ${mode}`, async () => {
    const f = await fixture();
    try {
      const source = { kind: 'model_request', requestId: 'model' };
      await f.plan('model', 'model', source);
      await f.dispatch('model', source);
      const calls = ['first', 'second', 'third'].map((id) => ({
        id,
        name: 'fixture.effect',
        arguments: '{}',
      }));
      await f.store.finishExecution({
        ...f.owned,
        executionId: 'model',
        status: 'succeeded',
        result: { content: 'UNCOMMITTED MODEL STEP', toolCalls: calls },
        message: {
          role: 'assistant',
          content: 'UNCOMMITTED MODEL STEP',
          toolCalls: calls,
          sourceIds: ['model'],
        },
      });
      if (mode !== 'unstarted') {
        const completed = mode === 'complete' ? calls : calls.slice(0, 1);
        for (const call of completed) {
          await f.plan(call.id);
          await f.dispatch(call.id);
          await f.store.finishExecution({
            ...f.owned,
            executionId: call.id,
            status: 'succeeded',
            result: { outcome: 'succeeded', content: 'COMMITTED EFFECT ' + call.id },
            message: {
              role: 'tool',
              content: 'COMMITTED EFFECT ' + call.id,
              toolCallId: call.id,
              sourceIds: [call.id],
            },
          });
        }
      }
      if (mode !== 'complete') await f.plan('second');
      await f.store.cancelCommand({
        ...f.scope,
        commandId: 'system-shutdown',
        targetCommandId: 'A',
      });
      const [history] = await f.store.readStoppedModelHistory({ ...f.scope, runId: f.run.id });
      expect(history?.executionId).toBe('model');
      await f.store.finishRun({
        ...f.owned,
        runId: f.run.id,
        status: 'cancelled',
        reason: 'service_shutdown',
        requirements: [],
        stoppedModelOutput: { ...history!, calls: calls.map(({ id, name }) => ({ id, name })) },
      });
      const terminal = await f.store.getRun(f.run.id);
      expect(terminal).toMatchObject({
        status: 'cancelled',
        reason: 'service_shutdown',
        isActive: false,
      });
      const raw = await f.store.listMessages('s');
      const context = (
        await f.store.getModelContext({ expectedStoreId: f.scope.expectedStoreId, sessionId: 's' })
      ).messages;
      expect(raw.filter((m) => m.role === 'tool')).toHaveLength(
        mode === 'complete' ? 3 : mode === 'partial' ? 1 : 0,
      );
      expect((await f.store.getExecution('third')) !== null).toBe(mode === 'complete');
      expect(context.some((m) => m.content.includes('UNCOMMITTED MODEL STEP'))).toBe(
        mode === 'complete',
      );
      expect(context.filter((m) => m.role === 'tool')).toHaveLength(mode === 'complete' ? 3 : 0);
      expect(context.some((m) => m.content.includes('COMMITTED EFFECT first'))).toBe(
        mode !== 'unstarted',
      );
      if (mode === 'partial')
        expect(await f.store.getExecution('first')).toMatchObject({
          status: 'succeeded',
          result: { outcome: 'succeeded', content: 'COMMITTED EFFECT first' },
        });
      // Read the same projection through cold Store, fork and actual next Model
      // dispatch. The original provider protocol must not reappear in either Run.
      if (mode !== 'complete') {
        expect(await f.store.releaseSessionOwner(f.owner)).toBe(true);
        const cold = await openSqliteStore({ dataRoot: f.dataRoot, profile: 'test' });
        const finish = {
          type: 'finish',
          reason: 'stop',
          usage: { inputTokens: 1, outputTokens: 1 },
        } as const;
        const model = createFixedModel([
          [{ type: 'text_delta', text: 'Continued' }, finish],
          [{ type: 'text_delta', text: 'Fork continued' }, finish],
        ]);
        const runtime = createRuntime({
          store: cold,
          model,
          modelId: 'fixed',
          permissions: {
            async authorize() {
              return { allowed: true, revision: '1' };
            },
          },
        });
        try {
          expect(
            (
              await cold.getModelContext({
                expectedStoreId: f.scope.expectedStoreId,
                sessionId: 's',
              })
            ).messages,
          ).toEqual(context);
          expect(
            (
              await cold.getExpandedContext({
                expectedStoreId: f.scope.expectedStoreId,
                sessionId: 's',
              })
            ).messages,
          ).toEqual(context);
          await runtime.forkSession({
            expectedStoreId: f.scope.expectedStoreId,
            sourceSessionId: 's',
            expectedContextSelectionId: (await cold.getSession('s'))!.contextSelectionId,
            newSessionId: 'fork',
            commandId: 'fork-command',
            subjectId: 'user',
            title: 'fork',
          });
          for (const sessionId of ['s', 'fork']) {
            const commandId = 'next-' + sessionId;
            await runtime.submitCommand({
              expectedStoreId: f.scope.expectedStoreId,
              sessionId,
              subjectId: 'user',
              commandId,
              request: { kind: 'run.start', content: 'Continue without repeating the prior work.' },
            });
            await runtime.waitForCommand(commandId, { timeoutMs: 10000 });
            expect(
              (await cold.getView(sessionId)).runs.find((run) => run.originCommandId === commandId)
                ?.status,
            ).toBe('completed');
          }
          expect(model.requests).toHaveLength(2);
          for (const request of model.requests) {
            expect(request.messages.some((m) => m.toolCalls?.length || m.toolCallId)).toBe(false);
            expect(request.messages.some((m) => m.content.includes('UNCOMMITTED MODEL STEP'))).toBe(
              false,
            );
            expect(
              request.messages.filter((m) => m.content.includes('COMMITTED EFFECT first')),
            ).toHaveLength(mode === 'partial' ? 1 : 0);
          }
        } finally {
          await runtime.close();
        }
      }
    } finally {
      await f.close();
    }
  });
