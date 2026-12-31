import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createFixedModel } from '@kite-ai/ai';
import { temporaryDirectory } from '../../../../../tests/fixtures/test-filesystem';
import { createArtifactStore } from '../../../src/artifacts';
import { canonicalJson } from '../../../src/json';
import { ModelOutputWriter } from '../../../src/model-output';
import { grantDigest } from '../../../src/permission-grants';
import { createRuntime } from '../../../src/runtime';
import { openSqliteStore } from '../../../src/sqlite';
import type { Json, ToolCall } from '../../../src/storage/types';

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

async function archiveCalls(f: Awaited<ReturnType<typeof fixture>>, calls: ToolCall[]) {
  const artifacts = createArtifactStore({
    profile: { dataRoot: f.dataRoot, profile: 'test' },
    store: f.store,
  });
  try {
    let seq = 0;
    const writer = new ModelOutputWriter(
      { storeId: f.scope.expectedStoreId, sessionId: 's', subjectId: 'user', executionId: 'model' },
      (value) =>
        artifacts.publish({
          ...f.scope,
          refId: `segment-${++seq}`,
          scope: { kind: 'execution', id: 'model' },
          mediaType: 'application/vnd.kite.model-output+json',
          content: Buffer.from(canonicalJson(value)),
        }),
      (modelOutput) =>
        f.store.persistModelPartial({ ...f.owned, executionId: 'model', content: '', modelOutput }),
    );
    for (const call of calls) await writer.call(call);
    return writer.descriptor(true)!;
  } finally {
    await artifacts.close();
  }
}

for (const mode of [
  'succeeded',
  'archived',
  'missing manifest',
  'outcome_unknown',
  'recovered unknown',
  'wrong leader',
  'denied',
  'wrong digest',
  'wrong call',
] as const)
  test(`interrupted model step identifies each covered edit without a second dispatch: ${mode}`, async () => {
    const f = await fixture();
    try {
      const modelSource = { kind: 'model_request', requestId: 'model' };
      await f.plan('model', 'model', modelSource);
      await f.dispatch('model', modelSource);
      const edits = [
        { path: 'sample.txt', find: 'a = 1', replace: 'a = 11' },
        {
          path: 'sample.txt',
          find: `b = 2${'x'.repeat(3500)}`,
          replace: `b = 22${'y'.repeat(3500)}`,
        },
      ];
      const calls = edits.map((input, index) => ({
        id: `call-${index}`,
        name: 'files.edit',
        arguments: JSON.stringify(mode === 'wrong call' && index === 1 ? edits[0] : input),
      }));
      calls.push({ id: 'untouched', name: 'fixture.effect', arguments: '{}' });
      const archive =
        mode === 'archived' || mode === 'missing manifest' ? await archiveCalls(f, calls) : null;
      const output = {
        content: '',
        toolCalls: archive ? [] : calls,
        ...(archive ? { modelOutput: archive } : {}),
      };
      await f.store.finishExecution({
        ...f.owned,
        executionId: 'model',
        status: 'succeeded',
        result: {
          ...output,
          ...(mode === 'archived'
            ? {
                modelToolCalls: calls.map((call) => ({
                  id: call.id,
                  name: call.name,
                  inputDigest: grantDigest(JSON.parse(call.arguments)),
                })),
              }
            : {}),
        } as unknown as Json,
        message: { role: 'assistant', ...output, sourceIds: ['model'] },
      });
      const digest = grantDigest(edits);
      const source = {
        kind: 'model_decision',
        modelExecutionId: 'model',
        fileEditBatch: {
          kind: 'file_edit_batch@1',
          modelExecutionId: 'model',
          leaderExecutionId: 'edit-0',
          digest,
          members: edits.map((input, index) => ({
            callId: calls[index]!.id,
            inputDigest: grantDigest(input),
          })),
        },
      };
      for (const [index, input] of edits.entries())
        await f.store.planExecution({
          ...f.owned,
          executionId: `edit-${index}`,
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
      if (mode !== 'denied')
        await f.store.markDispatching({
          ...f.owned,
          executionId: 'edit-0',
          authorization: {
            allowed: true,
            revision: 'policy',
            definitionVersion: '2',
            inputDigest: grantDigest(edits[0]!),
          },
          requirements: [],
          freshness: { checked: true, source },
        });
      const recovered = mode === 'recovered unknown' || mode === 'wrong leader';
      const status =
        mode === 'denied'
          ? 'failed'
          : recovered || mode === 'outcome_unknown'
            ? 'outcome_unknown'
            : 'succeeded';
      const content = mode === 'denied' ? 'approval_denied' : 'shared edit result';
      const details: Json = recovered
        ? {
            kind: 'file_edit_batch@1',
            digest,
            leaderExecutionId: mode === 'wrong leader' ? 'other' : 'edit-0',
            code: 'recovery_outcome_unknown',
          }
        : status === 'outcome_unknown'
          ? { code: 'file_publish_outcome_unknown' }
          : mode === 'denied'
            ? { code: 'approval_denied' }
            : { fileEditBatchDigest: digest };
      await f.store.finishExecution({
        ...f.owned,
        executionId: 'edit-0',
        status,
        result: {
          outcome: status,
          content,
          ...(recovered ? { code: 'recovery_outcome_unknown' } : {}),
          details,
        },
        message: { role: 'tool', content, toolCallId: 'call-0', sourceIds: ['edit-0'] },
      });
      if (mode === 'wrong digest')
        f.database.run(
          "UPDATE execution SET result_json=json_set(result_json,'$.details.digest',?) WHERE id='edit-1'",
          [grantDigest('unrelated')],
        );
      await f.plan('untouched');
      await f.store.cancelCommand({ ...f.scope, commandId: 'shutdown', targetCommandId: 'A' });
      const [history] = await f.store.readStoppedModelHistory({ ...f.scope, runId: f.run.id });
      await f.store.finishRun({
        ...f.owned,
        runId: f.run.id,
        status: 'cancelled',
        reason: 'service_shutdown',
        requirements: [],
        stoppedModelOutput: { ...history!, calls: calls.map(({ id, name }) => ({ id, name })) },
      });
      const raw = await f.store.listMessages('s');
      expect(
        raw.filter((message) => message.role === 'tool').map((message) => message.toolCallId),
      ).toEqual(['call-0', 'call-1']);
      const context = (await f.store.getModelContext(f.scope)).messages;
      expect((await f.store.getExpandedContext(f.scope)).messages).toEqual(context);
      expect(context.some((message) => message.toolCalls?.length || message.toolCallId)).toBe(
        false,
      );
      const summary = context.filter((message) => message.modelStepProjection);
      expect(summary).toHaveLength(1);
      const { effects } = JSON.parse(summary[0]!.content.split('\n').at(-1)!);
      expect(summary[0]!.content).not.toContain('untouched');
      if (mode === 'denied' || mode === 'missing manifest' || mode.startsWith('wrong')) {
        expect(summary[0]!.content).not.toContain('b = 22');
        expect(summary[0]!.content).not.toContain('leaderExecutionId');
        if (mode === 'denied') expect(summary[0]!.content).not.toContain('a = 11');
      } else {
        expect(effects).toHaveLength(2);
        for (const index of [0, 1]) {
          expect(effects[index]).toMatchObject({
            executionId: `edit-${index}`,
            callId: `call-${index}`,
            leaderExecutionId: 'edit-0',
            dispatched: index === 0,
            status,
          });
          expect(effects[index].input).toContain(index ? 'b = 22' : 'a = 11');
          expect(effects[index].input.length).toBeLessThanOrEqual(2060);
        }
      }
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
