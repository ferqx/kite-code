import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { ModelAdapter, ModelMessage, ModelRequest } from '@kite-ai/ai';
import { createArtifactStore } from '../../../src/artifacts';
import { estimateModelContext } from '../../../src/context-estimate';
import { createRuntime } from '../../../src/runtime';
import {
  readMeasuredContinuationOutputs,
  terminalSealedReceiptMessages,
} from '../../../src/runtime/context-estimates';
import type { AgentRuntime } from '../../../src/runtime/core';
import { openSqliteStore } from '../../../src/sqlite';

test('retained opaque reasoning across ordinary turns uses its original measured output rather than encrypted bytes', async () => {
  const root = mkdtempSync(join(tmpdir(), 'kite-cross-run-opaque-'));
  const profile = { dataRoot: join(root, 'data'), profile: 'owned' };
  const store = await openSqliteStore(profile);
  const scope = {
    expectedStoreId: (await store.getMetadata()).storeId,
    sessionId: 's',
    subjectId: 'owner',
  };
  const requests: ModelRequest[] = [];
  const model: ModelAdapter = {
    async *stream(request) {
      requests.push(structuredClone(request));
      yield { type: 'text_delta', text: 'done' };
      yield {
        type: 'finish',
        reason: 'stop',
        usage: { inputTokens: requests.length === 1 ? 34728 : 35651, outputTokens: 100 },
        continuation: {
          protocol: 'responses',
          version: 1,
          binding: 'fixed',
          modelId: 'fixed',
          content: [
            {
              type: 'reasoning',
              text: '',
              providerOptions: {
                openai: { reasoningEncryptedContent: 'Abcdef1234'.repeat(20000) },
              },
            },
          ],
        },
      };
    },
  };
  const runtime = createRuntime({
    store,
    artifacts: createArtifactStore({ profile, store }),
    model,
    modelId: 'fixed',
    permissions: { authorize: async () => ({ allowed: true, revision: 'fixed' }) },
    resolveRunConfiguration: async () => ({
      model,
      modelId: 'fixed',
      snapshot: {
        contextTokenModelBindingDigest: (requests.length ? 'b' : 'a').repeat(64),
        modelBindingDigest: 'c'.repeat(64),
        configuration: {
          models: [
            {
              id: 'fixed',
              modelCapabilities: { contextWindowTokens: 256000, maxOutputTokens: 1024 },
            },
          ],
        },
      },
    }),
  }) as AgentRuntime;
  try {
    await runtime.createWorkspace({
      expectedStoreId: scope.expectedStoreId,
      id: 'w',
      name: 'fixture',
      rootUri: pathToFileURL(root).href,
    });
    await runtime.createSession({
      ...scope,
      workspaceId: 'w',
      commandId: 'create',
      title: 'fixture',
    });
    for (const commandId of ['first', 'second']) {
      await runtime.submitCommand({
        ...scope,
        commandId,
        request: { kind: 'run.start', content: commandId === 'first' ? 'Do work' : 'hello' },
      });
      const complete = await runtime.waitForCommand(commandId, { timeoutMs: 10000 });
      expect((await store.getRun((complete.receipt as { runId: string }).runId))?.status).toBe(
        'completed',
      );
    }
    expect(requests).toHaveLength(2);
    const fact = (await store.getExecution(requests[1]!.requestId))!;
    const run = (await store.getRun(fact.runId!))!;
    const prior = (await store.getExecution(requests[0]!.requestId))!;
    expect(prior.runId).not.toBe(run.id);
    expect(
      requests[1]!.messages.find((m) => m.sourceIds?.includes(prior.id))?.continuation,
    ).toBeDefined();
    const measured = await readMeasuredContinuationOutputs(
      runtime,
      run,
      'fixed',
      requests[1]!.messages,
    );
    expect(measured.get(prior.id)).toBe(100);
    const changedPreset = structuredClone(run.configuration) as {
      snapshot: { modelBindingDigest?: string };
    };
    for (const digest of ['d'.repeat(64), 'invalid', undefined]) {
      if (digest === undefined) delete changedPreset.snapshot.modelBindingDigest;
      else changedPreset.snapshot.modelBindingDigest = digest;
      const mismatch = await readMeasuredContinuationOutputs(
        runtime,
        { ...run, configuration: changedPreset },
        'fixed',
        requests[1]!.messages,
      );
      expect(mismatch.has(prior.id)).toBe(false);
    }
    const raw = estimateModelContext(requests[1]!).estimate.totalInputTokens;
    const calibrated = estimateModelContext(requests[1]!, undefined, undefined, undefined, measured)
      .estimate.totalInputTokens;
    expect(raw - calibrated).toBeGreaterThan(40000);
    const foreign = await readMeasuredContinuationOutputs(
      runtime,
      { ...run, contextSelectionId: 'other-selection' },
      'fixed',
      requests[1]!.messages,
    );
    expect(foreign.has(prior.id)).toBe(false);
    const wrongStore = await readMeasuredContinuationOutputs(
      runtime,
      { ...run, originStoreId: 'different-store' },
      'fixed',
      requests[1]!.messages,
    );
    expect(wrongStore.has(prior.id)).toBe(false);
    const wrongSession = await readMeasuredContinuationOutputs(
      runtime,
      { ...run, sessionId: 'different-session' },
      'fixed',
      requests[1]!.messages,
    );
    expect(wrongSession.has(prior.id)).toBe(false);
    const wrongRoute = await readMeasuredContinuationOutputs(
      runtime,
      run,
      'different-model',
      requests[1]!.messages,
    );
    expect(wrongRoute.has(prior.id)).toBe(false);
    const changedConfiguration = structuredClone(run.configuration) as {
      snapshot: {
        configuration: { models: { modelCapabilities: { contextWindowTokens: number } }[] };
      };
    };
    changedConfiguration.snapshot.configuration.models[0]!.modelCapabilities.contextWindowTokens =
      128000;
    const changed = await readMeasuredContinuationOutputs(
      runtime,
      { ...run, configuration: changedConfiguration },
      'fixed',
      requests[1]!.messages,
    );
    expect(changed.has(prior.id)).toBe(false);
    const noSource = await readMeasuredContinuationOutputs(
      runtime,
      run,
      'fixed',
      requests[1]!.messages.map((m) => ({ ...m, sourceIds: undefined })),
    );
    expect(noSource.size).toBe(0);
    const estimate = await runtime.readContextEstimate({ ...scope, executionId: fact.id });
    expect(estimate.totalInputTokens).toBe(35755);
    const retained = runtime.modelMessages.bind(runtime);
    runtime.modelMessages = async (...args) => {
      const messages = await retained(...args);
      // Simulate reconstruction moving previously verified historical messages;
      // only the latest exact model output is unchanged. No provider call.
      return [...messages.slice(0, -1).reverse(), messages.at(-1)!];
    };
    const reprojected = await runtime.projectContextEstimate({ ...scope, executionId: fact.id });
    expect(reprojected).toMatchObject({
      source: 'reported_baseline',
      measuredInputTokens: 35651,
      totalInputTokens: 35755,
      baselineExecutionId: fact.id,
    });
    runtime.modelMessages = async (...args) => {
      const messages = await retained(...args);
      const old = messages.slice(0, -1).reverse();
      return [
        ...old,
        { role: 'user', content: 'steered after dispatch', sourceIds: ['steer'] },
        messages.at(-1)!,
      ];
    };
    const steered = await runtime.projectContextEstimate({ ...scope, executionId: fact.id });
    expect(steered).toMatchObject({
      forecastUnavailable: true,
      lastActualInput: { executionId: fact.id, inputTokens: 35651 },
      totalInputTokens: 35651,
    });
    runtime.modelMessages = async (...args) => {
      const messages = await retained(...args);
      return [{ ...messages[0]!, content: 'changed earlier content' }, ...messages.slice(1)];
    };
    const changedForecast = await runtime.projectContextEstimate({
      ...scope,
      executionId: fact.id,
    });
    expect(changedForecast).toMatchObject({
      forecastUnavailable: true,
      lastActualInput: { executionId: fact.id, inputTokens: 35651 },
      totalInputTokens: 35651,
    });
    runtime.modelMessages = async (...args) => (await retained(...args)).slice(1);
    const removedForecast = await runtime.projectContextEstimate({
      ...scope,
      executionId: fact.id,
    });
    expect(removedForecast).toMatchObject({
      forecastUnavailable: true,
      lastActualInput: { executionId: fact.id, inputTokens: 35651 },
      totalInputTokens: 35651,
    });
    expect(requests).toHaveLength(2);
  } finally {
    await runtime.close();
    rmSync(root, { recursive: true, force: true });
  }
}, 30000);

test('terminal measured receipt never adds later input or crosses a compression epoch', () => {
  const user: ModelMessage = { role: 'user', content: 'hello', sourceIds: ['user'] };
  const final: ModelMessage = { role: 'assistant', content: 'done', sourceIds: ['model'] };
  const earlier: ModelMessage = { role: 'user', content: 'earlier', sourceIds: ['earlier'] };
  const original = [earlier, user];
  expect(
    terminalSealedReceiptMessages(
      original,
      [earlier, { ...user, content: 'changed' }, final],
      'model',
    ),
  ).toBeUndefined();
  expect(terminalSealedReceiptMessages(original, [user, final], 'model')).toBeUndefined();
  expect(
    terminalSealedReceiptMessages(
      original,
      [...original, { role: 'user', content: 'steer', sourceIds: ['steer'] }, final],
      'model',
    ),
  ).toBeUndefined();
  expect(terminalSealedReceiptMessages(original, [user, earlier, final], 'model')).toEqual([
    ...original,
    final,
  ]);
  expect(
    terminalSealedReceiptMessages(
      original,
      [...original, final, { role: 'user', content: 'later', sourceIds: ['later'] }],
      'model',
    ),
  ).toBeUndefined();
  expect(
    terminalSealedReceiptMessages(
      original,
      [...original, { ...final, sourceIds: ['other'] }],
      'model',
    ),
  ).toBeUndefined();
  expect(
    terminalSealedReceiptMessages(
      original,
      [...original, { ...final, toolCalls: [{ id: 'c', name: 'read', arguments: '{}' }] }],
      'model',
    ),
  ).toBeUndefined();
  expect(
    terminalSealedReceiptMessages(
      original,
      [{ role: 'user', content: 'summary', sourceIds: ['compression-new'] }, final],
      'model',
    ),
  ).toBeUndefined();
});
