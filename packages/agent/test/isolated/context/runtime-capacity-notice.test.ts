import { expect, test } from 'bun:test';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { ModelAdapter, ModelRequest } from '@kite-ai/ai';
import { createArtifactStore } from '../../../src/artifacts';
import { computeContextProjection, projectModelContext } from '../../../src/context-estimate';
import { defineExtension } from '../../../src/extensions';
import { createTaskExtension } from '../../../src/extensions/task';
import { createRuntime } from '../../../src/runtime';
import { isChildCapacityNotice } from '../../../src/runtime/capabilities';
import type { AgentRuntime } from '../../../src/runtime/core';
import { openSqliteStore } from '../../../src/sqlite';

test('60 successive actual model requests carry no repeated unchanged capacity notice; active estimate follows wire', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-capacity-notice-')));
  const profile = { dataRoot: join(root, 'data'), profile: 'owned' };
  const store = await openSqliteStore(profile),
    artifacts = createArtifactStore({ profile, store });
  const expectedStoreId = (await store.getMetadata()).storeId;
  const scope = { expectedStoreId, sessionId: 's', subjectId: 'owner' };
  const requests: ModelRequest[] = [];
  const previews: (number | undefined)[] = [];
  let capacity = 3;
  const transitionEntered = Promise.withResolvers<void>(),
    transitionHeld = Promise.withResolvers<void>();
  let releaseSlot: () => void = () => {};
  let runtime: ReturnType<typeof createRuntime>;
  const entered = Promise.withResolvers<void>(),
    held = Promise.withResolvers<void>();
  const ext = defineExtension({
    id: 'fixture.read',
    version: '1',
    apiMajor: 1,
    tools: [
      {
        id: 'fixture.read',
        version: '1',
        description: 'Read a source',
        model: { name: 'fixture_read' },
        inputSchema: { type: 'object', properties: {}, additionalProperties: false },
        async execute() {
          if (requests.length === 30)
            releaseSlot = (runtime as AgentRuntime).occupySessionChildSlot('s', 3);
          if (requests.length === 45) releaseSlot();
          return { outcome: 'succeeded', content: 'A small factual result' };
        },
      },
    ],
  });
  const task = createTaskExtension({
    roles: [{ id: 'general', configurationId: 'general', description: 'Fixture' }],
  });
  const model: ModelAdapter = {
    async *stream(request) {
      requests.push(structuredClone(request));
      const n = requests.length;
      if (n === 31) {
        transitionEntered.resolve();
        await transitionHeld.promise;
      }
      if (n === 60 || n === 61) {
        entered.resolve();
        await held.promise;
        yield { type: 'text_delta', text: 'done' };
        yield { type: 'finish', reason: 'stop', usage: { inputTokens: 10000, outputTokens: 1 } };
        return;
      }
      yield { type: 'tool_call', id: 'call-' + n, name: 'fixture_read', arguments: '{}' };
      yield {
        type: 'finish',
        reason: 'tool_calls',
        usage: { inputTokens: 1000 + n * 10, outputTokens: 8 },
      };
    },
  };
  runtime = createRuntime({
    store,
    artifacts,
    model,
    modelId: 'fixed',
    extensions: [ext, task],
    readMaxConcurrentSubagents: () => capacity,
    permissions: { authorize: async () => ({ allowed: true, revision: 'fixture' }) },
    resolveRunConfiguration: async () => ({
      model,
      modelId: 'fixed',
      snapshot: {
        configuration: {
          models: [
            {
              id: 'fixed',
              modelCapabilities: { contextWindowTokens: 256000, maxOutputTokens: 1024 },
            },
          ],
        },
      },
      compressor: {
        id: 'forecast',
        version: '1',
        async shouldCompress(input) {
          previews.push(input.tokenProjection?.totalInputTokens);
          return false;
        },
        async prepare() {
          return null;
        },
      },
      sources: { freezeSessionSystem: true, capture: async () => [] },
      toolIds: ['fixture.read', 'task.spawn'],
    }),
  });
  try {
    await runtime.createWorkspace({
      expectedStoreId,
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
    await runtime.submitCommand({
      ...scope,
      commandId: 'run',
      request: { kind: 'run.start', content: 'Read 59 facts' },
    });
    await Promise.race([
      transitionEntered.promise,
      Bun.sleep(15000).then(() => {
        throw Error('transition_deadline');
      }),
    ]);
    const atChange = requests[29]!,
      next = requests[30]!;
    const changed = await runtime.readContextEstimate({
      ...scope,
      executionId: atChange.requestId,
    });
    expect(changed.forecastUnavailable).toBeUndefined();
    expect(changed.totalInputTokens).toBe(
      projectModelContext(next, {
        executionId: atChange.requestId,
        inputTokens: 1300,
        outputTokens: 8,
        request: atChange,
      }).totalInputTokens,
    );
    transitionHeld.resolve();
    await Promise.race([
      entered.promise,
      Bun.sleep(15000).then(() => {
        throw Error('fixture_deadline');
      }),
    ]);
    expect(requests).toHaveLength(60);
    for (let i = 0; i < 60; i++)
      expect(requests[i]!.messages.filter(isChildCapacityNotice)).toHaveLength(
        i < 30 ? 1 : i < 45 ? 2 : 3,
      );
    const prior = requests[58]!,
      current = requests[59]!;
    const result = await runtime.readContextEstimate({ ...scope, executionId: prior.requestId });
    const forecast = projectModelContext(current, {
      executionId: prior.requestId,
      inputTokens: 1590,
      outputTokens: 8,
      request: prior,
    });
    expect(result.forecastUnavailable).toBeUndefined();
    expect(result.lastActualInput).toEqual({ executionId: prior.requestId, inputTokens: 1590 });
    expect(result.totalInputTokens).toBe(forecast.totalInputTokens);
    // Between publication and the next dispatch the sealed anchor still
    // describes the previous window. Only modelMessages identifies a summary.
    const core = runtime as AgentRuntime;
    const original = core.modelMessages;
    const summary = { role: 'user' as const, sourceIds: ['checkpoint'], content: 'summary' };
    try {
      core.modelMessages = async (...args) => {
        args[8]?.push(summary);
        return [summary];
      };
      const replacement = await core.projectContextEstimate({
        ...scope,
        executionId: prior.requestId,
      });
      expect(replacement.source).toBe('local_estimate');
      expect(replacement.measuredInputTokens).toBe(0);
      expect(replacement.lastActualInput).toBeUndefined();
      expect(replacement.forecastUnavailable).toBeUndefined();
    } finally {
      core.modelMessages = original;
    }
    held.resolve();
    await runtime.waitForCommand('run', { timeoutMs: 10000 });
    capacity = 5;
    await runtime.submitCommand({
      ...scope,
      commandId: 'next',
      request: { kind: 'run.start', content: 'New user task' },
    });
    await runtime.waitForCommand('next', { timeoutMs: 10000 });
    expect(requests).toHaveLength(61);
    expect(previews).toHaveLength(61);
    for (const [i, request] of requests.entries()) {
      const previous = requests[i - 1];
      const forecast = computeContextProjection({
        request,
        calibration: {},
        baseline: previous
          ? {
              executionId: previous.requestId,
              request: previous,
              inputTokens: i === 60 ? 10000 : 1000 + i * 10,
              outputTokens: i === 60 ? 1 : 8,
            }
          : undefined,
      }).projection;
      expect({ i, total: previews[i] }).toEqual({ i, total: forecast.totalInputTokens });
    }
    expect(requests[60]!.messages.filter(isChildCapacityNotice).at(-1)?.content).toContain(
      'limit: 5. Available slots: 5.',
    );
  } finally {
    transitionHeld.resolve();
    held.resolve();
    await runtime.close();
    rmSync(root, { recursive: true, force: true });
  }
}, 30000);
