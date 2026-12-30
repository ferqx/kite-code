import { expect, spyOn, test } from 'bun:test';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Worker } from 'node:worker_threads';
import { AgentError, type CompressionInput, createRuntime } from '@kite-ai/agent';
import { createArtifactStore } from '@kite-ai/agent/artifacts';
import {
  computeContextProjection,
  projectContextObservationAsync,
  projectModelContextAsync,
  registerBackgroundContextProjection,
} from '@kite-ai/agent/context-estimate';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import { type ModelAdapter, ModelAttemptError } from '@kite-ai/ai';
import { createClient } from '@kite-ai/client';
import {
  removeTemporaryDirectory,
  temporaryDirectory,
} from '../../../../tests/fixtures/test-filesystem';
import { startService } from '../../src';
import { createSummaryCompressor } from '../../src/compression-configuration';
import {
  startBackgroundContextProjection,
  startVerifiedContextProjection,
} from '../../src/context-projection-worker';
import { apiSchemas } from '../../src/http/schema';

for (const mode of ['high', 'zero', 'missing', 'many'] as const)
  test(`measured context projection, actual accounting and cold read remain separate: ${mode}`, async () => {
    const root = temporaryDirectory('kite-token-projection-');
    const profile = { dataRoot: join(root, 'data'), profile: 'test' };
    const store = await openSqliteStore(profile),
      expectedStoreId = (await store.getMetadata()).storeId;
    let calls = 0,
      normal = 0,
      summaries = 0;
    const observations: { baseline: number | undefined; compress: boolean }[] = [];
    const base = createSummaryCompressor({ automatic: {} });
    const archiveInput = 'Separate archived test evidence. '.repeat(1000);
    const model: ModelAdapter = {
      async *stream(request) {
        calls++;
        if (request.messages.at(-1)?.content === archiveInput) {
          yield { type: 'text_delta', text: 'Archived.' };
          yield { type: 'finish', reason: 'stop', usage: { inputTokens: 0, outputTokens: 5000 } };
          return;
        }
        const summary = request.messages.some((message) =>
          message.content.startsWith('Summarize the preceding recorded conversation'),
        );
        if (summary) summaries++;
        else normal++;
        const inputTokens = summary
          ? 3
          : normal === 1
            ? mode === 'high'
              ? 250000
              : mode === 'zero'
                ? 0
                : mode === 'many'
                  ? 5
                  : null
            : 5;
        if (!summary && normal < (mode === 'many' ? 205 : 2)) {
          yield { type: 'tool_call', id: `call-${normal}`, name: 'fixture.read', arguments: '{}' };
          yield {
            type: 'finish',
            reason: 'tool_calls',
            usage: { inputTokens, outputTokens: 5000, reasoningTokens: 2000 },
          };
        } else {
          yield {
            type: 'text_delta',
            text: summary ? 'Original task summarized with exact evidence.' : 'Finished.',
          };
          yield {
            type: 'finish',
            reason: 'stop',
            usage: { inputTokens, outputTokens: 5000, reasoningTokens: 2000 },
          };
        }
      },
    };
    const artifacts = createArtifactStore({ profile, store });
    const runtime = createRuntime({
      store,
      artifacts,
      model,
      modelId: 'unknown/custom-v9',
      permissions: {
        async authorize() {
          return { allowed: true, revision: 'owned' };
        },
      },
      extensions: [
        {
          id: 'fixture',
          version: '1',
          apiMajor: 1,
          tools: [
            {
              id: 'fixture.read',
              version: '1',
              description: 'Read fixture evidence',
              inputSchema: { type: 'object', additionalProperties: false },
              async execute() {
                return { outcome: 'succeeded', content: 'New tool evidence.' };
              },
            },
          ],
        },
      ],
      compressor: {
        ...base,
        async shouldCompress(input: CompressionInput) {
          const compress = await base.shouldCompress!(input);
          observations.push({ baseline: input.tokenBaseline?.inputTokens, compress });
          return compress;
        },
      },
    });
    const target = { dataRoot: profile.dataRoot, name: profile.profile, accessKey: 'fixture' };
    let service: Awaited<ReturnType<typeof startService>> | undefined;
    try {
      const scope = { expectedStoreId, sessionId: 's', subjectId: 'owner' };
      await runtime.createWorkspace({
        expectedStoreId,
        id: 'w',
        name: 'w',
        rootUri: pathToFileURL(root).href,
      });
      await runtime.createSession({
        ...scope,
        commandId: 'create',
        workspaceId: 'w',
        title: 'tokens',
      });
      if (mode === 'high') {
        await runtime.submitCommand({
          ...scope,
          commandId: 'archive',
          request: { kind: 'run.start', content: archiveInput },
        });
        await runtime.waitForCommand('archive', { timeoutMs: 8000 });
      }
      await runtime.submitCommand({
        ...scope,
        commandId: 'work',
        request: {
          kind: 'run.start',
          content: mode === 'zero' ? '中'.repeat(40000) : 'Read the evidence.',
        },
      });
      await runtime.waitForCommand('work', { timeoutMs: mode === 'many' ? 75000 : 10000 });
      const view = await runtime.getView('s');
      expect(view.runs[0]?.status).toBe('completed');
      expect(normal).toBe(mode === 'many' ? 205 : 2);
      expect(summaries).toBe(mode === 'high' ? 1 : 0);
      expect(
        observations.some(
          (value) =>
            value.baseline === (mode === 'high' ? 250000 : mode === 'zero' ? 0 : undefined) &&
            value.compress === (mode === 'high'),
        ),
      ).toBe(true);
      const latest = view.executions.filter((execution) => execution.kind === 'model').at(-1)!;
      const query = { storeId: expectedStoreId, executionId: latest.id };
      const direct = await runtime.readContextEstimate({ ...scope, executionId: latest.id });
      const validated = apiSchemas.ContextEstimate.safeParse(direct);
      if (!validated.success) throw Error(validated.error.message);
      service = await startService({
        runtime,
        profile: target,
        buildId: 'token-projection',
        subjectId: 'owner',
      });
      const client = createClient({
        endpoint: service.endpoint,
        token: service.bootstrap.token,
        expected: { profile: target, apiMajor: 1, requiredCapabilities: ['context'] },
      });
      await client.connect();
      const cursor = (await runtime.getMetadata()).lastChangeCursor;
      const projected = await client.getContextEstimate('s', query);
      expect(projected.breakdown).toBeUndefined();
      if (mode === 'high') {
        const state = await client.getSessionState('s');
        const tail = await client.listMessages('s', {
          newestFirst: true,
          upperSeq: state.session.nextSeq,
          previews: true,
          limit: 24,
        });
        expect(
          tail.find((message) => message.role === 'assistant' && !message.compression)?.sourceIds,
        ).toEqual([latest.id]);
        const detailed = await client.getContextEstimate('s', {
          ...query,
          includeBreakdown: 'true',
        });
        expect(detailed.totalInputTokens).toBe(projected.totalInputTokens);
        expect(detailed.snapshotCursor).toBe(state.snapshotCursor);
        expect(detailed.breakdown?.messages).toBeGreaterThan(0);
        expect(detailed.breakdown?.systemTools).toBeGreaterThan(0);
        const completed = await client.getContextEstimate('s', {
          ...query,
          atTurnEnd: 'true',
          includeBreakdown: 'true',
        });
        expect(completed.breakdown).toEqual(detailed.breakdown);
        expect(completed.totalInputTokens).toBe(detailed.totalInputTokens);
      }
      expect(projected.measuredInputTokens).toBe(5);
      expect(projected.totalInputTokens).toBeGreaterThan(5);
      expect(projected.totalInputTokens).toBeLessThan(1000);
      expect(projected.cumulativeUsage).toMatchObject({
        executionCount: calls,
        outputTokens: 5000 * calls,
        missingInputCount: mode === 'missing' ? 1 : 0,
      });
      expect(projected.cumulativeUsage.inputTokens).toBe(
        mode === 'high' ? 250008 : mode === 'many' ? 1025 : 5,
      );
      if (mode === 'many')
        expect(projected.cumulativeUsage.executionCount).toBeGreaterThan(
          view.executions.filter((e) => e.kind === 'model').length,
        );
      expect(projected.contextWindowTokens).toBeUndefined();
      await expect(client.getContextEstimate('other', query)).rejects.toThrow();
      if (mode === 'high') {
        let distortion: 'sum' | 'scope' | 'coverage' = 'sum';
        const endpoint = service.endpoint;
        const proxy = Bun.serve({
          hostname: '127.0.0.1',
          port: 0,
          async fetch(request) {
            const url = new URL(request.url);
            const headers = new Headers(request.headers);
            headers.delete('host');
            const response = await fetch(new URL(url.pathname + url.search, endpoint), {
              headers,
              signal: request.signal,
            });
            if (!url.pathname.endsWith('/context/estimate')) return response;
            const body = await response.json();
            if (distortion === 'sum') body.totalInputTokens++;
            if (distortion === 'scope') body.sessionId = 'other';
            if (distortion === 'coverage')
              body.cumulativeUsage.missingInputCount = body.cumulativeUsage.executionCount + 1;
            return Response.json(body);
          },
        });
        const guarded = createClient({
          endpoint: proxy.url.href,
          token: service.bootstrap.token,
          expected: { profile: target, apiMajor: 1, requiredCapabilities: ['context'] },
        });
        try {
          await guarded.connect();
          for (const fault of ['sum', 'scope', 'coverage'] as const) {
            distortion = fault;
            await expect(guarded.getContextEstimate('s', query)).rejects.toThrow(
              'invalid_response',
            );
          }
        } finally {
          guarded.disposeNetwork();
          proxy.stop(true);
        }
      }
      expect((await runtime.getMetadata()).lastChangeCursor).toBe(cursor);
      const before = calls;
      client.disposeNetwork();
      await service.close();
      service = undefined;
      const coldStore = await openSqliteStore({ ...profile, mode: 'readonly' });
      coldStore.getModelInputSnapshot = async () => {
        throw Error('a saved turn estimate must not reopen the original model input');
      };
      const cold = createRuntime({
        store: coldStore,
        artifacts: createArtifactStore({ profile, store: coldStore }),
        permissions: {
          async authorize() {
            throw Error('read-only forecast must not authorize');
          },
        },
      });
      try {
        const restored = await cold.readContextEstimate({ ...scope, executionId: latest.id });
        expect(restored).toEqual(projected);
        expect(calls).toBe(before);
      } finally {
        await cold.close();
      }
    } finally {
      if (service) await service.close();
      else await runtime.close();
      removeTemporaryDirectory(root);
    }
  }, 90000);

test.each([
  false,
  true,
])('turn estimates keep their settlement cut through failures, cancellation and rewind, deferred=%s', async (deferTurnContext) => {
  const root = temporaryDirectory('kite-turn-context-');
  const profile = { dataRoot: join(root, 'data'), profile: 'test' };
  const store = await openSqliteStore(profile);
  const scope = {
    expectedStoreId: (await store.getMetadata()).storeId,
    sessionId: 's',
    subjectId: 'owner',
  };
  const modelIds: string[] = [];
  const streaming = Promise.withResolvers<void>();
  const model: ModelAdapter = {
    async *stream(request, { signal }) {
      modelIds.push(request.requestId);
      const attempt = modelIds.length;
      const usage = { inputTokens: attempt * 100, outputTokens: attempt };
      if ([3, 4, 5].includes(attempt)) {
        yield { type: 'usage', usage };
        if (attempt === 3) throw new AgentError('fixture_model_failure');
        if (attempt === 5) throw new ModelAttemptError('provider_unavailable');
        streaming.resolve();
        if (!signal.aborted)
          await new Promise<void>((resolve) =>
            signal.addEventListener('abort', () => resolve(), { once: true }),
          );
        signal.throwIfAborted();
      }
      yield { type: 'text_delta', text: `Reply ${attempt}` };
      yield { type: 'finish', reason: 'stop', usage };
    },
  };
  const runtime = createRuntime({
    store,
    model,
    modelId: 'fixed',
    deferTurnContext,
    permissions: { authorize: async () => ({ allowed: true, revision: 'owned' }) },
  });
  const submit = (id: string) =>
    runtime.submitCommand({
      ...scope,
      commandId: id,
      request: { kind: 'run.start', content: id },
    });
  const read = (index: number, atTurnEnd = true) =>
    runtime.readContextEstimate({
      ...scope,
      executionId: modelIds[index]!,
      atTurnEnd,
      includeBreakdown: true,
    });
  try {
    await runtime.createWorkspace({
      expectedStoreId: scope.expectedStoreId,
      id: 'w',
      name: 'w',
      rootUri: pathToFileURL(root).href,
    });
    await runtime.createSession({
      ...scope,
      commandId: 'create',
      workspaceId: 'w',
      title: 'turns',
    });
    await submit('first');
    await runtime.waitForCommand('first');
    const first = await read(0);
    expect(first.measuredInputTokens).toBe(100);
    expect(first.breakdown?.messages).toBeGreaterThan(0);
    const firstReply = (await runtime.getView('s')).messages.find(
      (message) => message.content === 'Reply 1',
    )!;
    expect(firstReply.sourceIds).toEqual([first.modelInputExecutionId]);
    await runtime.renameSession({
      ...scope,
      commandId: 'rename',
      ifRevision: (await runtime.getSession('s'))!.controlRevision,
      title: 'renamed',
    });
    const readOriginal = store.getModelInputSnapshot.bind(store);
    store.getModelInputSnapshot = async () => {
      throw Error('renaming the session must not rebuild the context');
    };
    try {
      const renamed = await read(0, false);
      expect(renamed.totalInputTokens).toBe(first.totalInputTokens);
      expect(BigInt(renamed.snapshotCursor)).toBeGreaterThan(BigInt(first.snapshotCursor));
    } finally {
      store.getModelInputSnapshot = readOriginal;
    }
    await submit('second');
    await runtime.waitForCommand('second');
    const second = await read(1);
    expect(second.runId).not.toBe(first.runId);
    expect(second.measuredInputTokens).toBe(200);
    expect(second.cumulativeUsage.executionCount).toBe(2);
    expect(await read(0)).toEqual(first);
    expect((await read(0, false)).highWaterSeq).toBe(second.highWaterSeq);
    const denied = await runtime
      .readContextEstimate({
        ...scope,
        subjectId: 'another-owner',
        executionId: first.modelInputExecutionId,
        atTurnEnd: true,
      })
      .catch((error: AgentError) => error.code);
    expect(denied).toBe('model_input_scope_denied');

    await submit('failed');
    await runtime.waitForCommand('failed');
    const failed = await read(2);
    expect((await runtime.getRun(failed.runId))?.status).toBe('failed');
    expect(failed.measuredInputTokens).toBe(300);
    expect(failed.cumulativeUsage.executionCount).toBe(3);

    await submit('stopped');
    await Promise.race([
      streaming.promise,
      runtime.waitForCommand('stopped', { signal: AbortSignal.timeout(3000) }).then(() => {
        throw new Error('expected a streaming model before stopping');
      }),
    ]);
    expect(await read(3).catch((error: AgentError) => error.code)).toBe(
      'context_estimate_unavailable',
    );
    const running = await store.getExecution(modelIds[3]!);
    await runtime.cancelRun({ ...scope, commandId: 'stop', runId: running!.runId! });
    await runtime.waitForCommand('stopped');
    const cancelled = await read(3);
    expect((await runtime.getRun(cancelled.runId))?.status).toBe('cancelled');
    expect(cancelled.measuredInputTokens).toBe(400);
    expect(cancelled.cumulativeUsage).toMatchObject({ executionCount: 4, inputTokens: 1000 });

    await submit('reconnect');
    await runtime.waitForCommand('reconnect');
    const reconnected = await read(5);
    const originalAttempt = await store.getExecution(modelIds[4]!);
    expect(originalAttempt).toMatchObject({ runId: reconnected.runId, status: 'failed' });
    expect(await read(4).catch((error: AgentError) => error.code)).toBe(
      'context_estimate_unavailable',
    );
    expect(reconnected.measuredInputTokens).toBe(600);
    expect(reconnected.cumulativeUsage).toMatchObject({ executionCount: 6, inputTokens: 2100 });

    const selection = await runtime.selectContext({
      ...scope,
      commandId: 'rewind',
      expectedContextSelectionId: cancelled.contextSelectionId,
      boundary: { messageId: firstReply.id, seq: firstReply.seq },
    });
    const current = await read(0, false);
    expect(current.contextSelectionId).toBe(selection.selection.id);
    expect(current.totalInputTokens).toBe(first.totalInputTokens);
    expect(current.cumulativeUsage.executionCount).toBe(6);
    expect(await read(0)).toEqual(first);
    expect(await read(1)).toEqual(second);
    expect(await read(3)).toEqual(cancelled);
    expect(modelIds).toHaveLength(6);
  } finally {
    await runtime.close();
    removeTemporaryDirectory(root);
  }
}, 15000);

test('the context endpoint can estimate a dispatched request before its first reply', async () => {
  const root = temporaryDirectory('kite-active-turn-context-');
  const profile = { dataRoot: join(root, 'data'), profile: 'test' };
  const store = await openSqliteStore(profile);
  const scope = {
    expectedStoreId: (await store.getMetadata()).storeId,
    sessionId: 's',
    subjectId: 'owner',
  };
  const started = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  const runtime = createRuntime({
    store,
    modelId: 'custom/no-window',
    deferTurnContext: true,
    permissions: { authorize: async () => ({ allowed: true, revision: 'owned' }) },
    model: {
      async *stream() {
        started.resolve();
        await finish.promise;
        yield { type: 'text_delta', text: 'Finished.' };
        yield { type: 'finish', reason: 'stop', usage: { inputTokens: 200, outputTokens: 2 } };
      },
    },
  });
  const target = { dataRoot: profile.dataRoot, name: profile.profile, accessKey: 'fixture' };
  let service: Awaited<ReturnType<typeof startService>> | undefined;
  try {
    await runtime.createWorkspace({
      expectedStoreId: scope.expectedStoreId,
      id: 'w',
      name: 'w',
      rootUri: pathToFileURL(root).href,
    });
    await runtime.createSession({
      ...scope,
      commandId: 'session',
      workspaceId: 'w',
      title: 'first',
    });
    service = await startService({
      runtime,
      profile: target,
      buildId: 'active-context',
      subjectId: 'owner',
    });
    const client = createClient({
      endpoint: service.endpoint,
      token: service.bootstrap.token,
      expected: { profile: target, apiMajor: 1, requiredCapabilities: ['context'] },
    });
    await client.connect();
    await runtime.submitCommand({
      ...scope,
      commandId: 'turn',
      request: { kind: 'run.start', content: 'Estimate this already dispatched model input.' },
    });
    await started.promise;
    const view = await runtime.getView(scope.sessionId);
    const active = view.executions.find((execution) => execution.kind === 'model')!;
    expect(['dispatching', 'running']).toContain(active.status);
    expect(view.messages.some((message) => message.role === 'assistant')).toBe(false);
    const estimate = await client.getContextEstimate(scope.sessionId, {
      storeId: scope.expectedStoreId,
      executionId: active.id,
      includeBreakdown: 'true',
    });
    expect(estimate.runId).toBe(active.runId!);
    expect(estimate.totalInputTokens).toBeGreaterThan(0);
    expect(estimate.breakdown?.messages).toBeGreaterThan(0);
    expect(estimate.contextWindowTokens).toBeUndefined();
    finish.resolve();
    await runtime.waitForCommand('turn');
  } finally {
    finish.resolve();
    await service?.close();
    await runtime.close();
    removeTemporaryDirectory(root);
  }
}, 15000);

test('startup verifies actual observation and compression messages and closes the worker', async () => {
  const close = await startVerifiedContextProjection();
  await close();
});

test('idle projection releases its worker, queues across retirement and rewarms without dropping estimates', async () => {
  const instances = new Set<Worker>();
  const post = Worker.prototype.postMessage;
  const send = spyOn(Worker.prototype, 'postMessage').mockImplementation(function (
    this: Worker,
    message,
  ) {
    instances.add(this);
    post.call(this, message);
  });
  const request = {
    modelId: 'probe',
    messages: [{ role: 'user' as const, content: 'resume' }],
    tools: [],
  };
  const expected = computeContextProjection({ request }).projection;
  const retiring = Promise.withResolvers<void>();
  const terminate = Worker.prototype.terminate;
  const retirement = spyOn(Worker.prototype, 'terminate').mockImplementation(function (
    this: Worker,
  ) {
    retiring.resolve();
    return terminate.call(this);
  });
  try {
    const close = await startVerifiedContextProjection(undefined, 100);
    try {
      expect(instances.size).toBe(1);
      await retiring.promise;
      expect(await projectModelContextAsync(request)).toEqual(expected);
      expect(instances.size).toBe(2);
      const exited = Promise.withResolvers<void>();
      [...instances][1]!.once('exit', () => exited.resolve());
      await exited.promise;
      close.warm();
      close.warm();
      expect(await projectModelContextAsync(request)).toEqual(expected);
      expect(instances.size).toBe(3);
    } finally {
      await close();
    }
    close.warm();
    expect(retirement).toHaveBeenCalledTimes(3);
  } finally {
    send.mockRestore();
    retirement.mockRestore();
  }
}, 15000);

for (const failed of ['observation', 'compression'] as const)
  test(`startup reports a broken ${failed} queue and releases the local estimator`, async () => {
    const post = Worker.prototype.postMessage;
    const intercepted = spyOn(Worker.prototype, 'postMessage').mockImplementation(function (
      this: Worker,
      message,
    ) {
      if (Boolean(message.input.breakdown) === (failed === 'observation'))
        throw Error('injected_worker_failure');
      post.call(this, message);
    });
    try {
      await expect(startVerifiedContextProjection()).rejects.toThrow(
        `context_worker_${failed}_failed`,
      );
      const request = {
        modelId: 'probe',
        messages: [{ role: 'user' as const, content: 'hello' }],
        tools: [],
      };
      const local = await projectContextObservationAsync({ request }, () => 1);
      expect(local?.projection.totalInputTokens).toBeGreaterThan(0);
    } finally {
      intercepted.mockRestore();
    }
  });

test('shutdown can cancel worker verification without blocking on a silent worker', async () => {
  const intercepted = spyOn(Worker.prototype, 'postMessage').mockImplementation(() => {});
  try {
    const controller = new AbortController();
    const ready = startVerifiedContextProjection(controller.signal);
    controller.abort();
    await expect(ready).rejects.toThrow('context_worker_observation_failed');
  } finally {
    intercepted.mockRestore();
  }
});

test('the estimator cancels queued observations and gives the next slot to model work', async () => {
  const request = {
    modelId: 'model',
    messages: [
      { role: 'system' as const, content: 'Project instructions.', sourceIds: ['project:w:notes'] },
      { role: 'user' as const, content: 'Observed question.' },
    ],
    tools: [],
  };
  const input = {
    request,
    breakdown: {
      sourceIds: new Set(['project:w:notes']),
      workspaceId: 'w',
      toolBindings: [],
      publicToolOrder: true,
    },
  };
  const expected = computeContextProjection(input);
  const stop = startBackgroundContextProjection();
  const order: string[] = [];
  const count = () => {
    throw new Error('Observation must be computed off the Service thread');
  };
  const observe = (name: string, signal?: AbortSignal) =>
    projectContextObservationAsync(input, count, signal).then((result) => {
      order.push(name);
      return result;
    });
  try {
    const first = observe('first');
    const observer = new AbortController();
    const cancelled = observe('cancelled', observer.signal);
    const reason = new Error('view switched');
    observer.abort(reason);
    const second = observe('second');
    const compression = projectModelContextAsync(request).then((result) => {
      order.push('compression');
      return result;
    });
    await expect(cancelled).rejects.toBe(reason);
    expect(await Promise.all([first, second, compression])).toEqual([
      expected,
      expected,
      expected.projection,
    ]);
    expect(order).toEqual(['first', 'compression', 'second']);
  } finally {
    await stop();
  }
});

for (const end of ['deadline', 'cancel'] as const)
  test(`the estimator replaces a silent active Worker after ${end}`, async () => {
    let firstThread: number | undefined;
    let nextThread: number | undefined;
    const post = Worker.prototype.postMessage;
    const intercepted = spyOn(Worker.prototype, 'postMessage').mockImplementation(function (
      this: Worker,
      message: Parameters<Worker['postMessage']>[0],
    ) {
      if (firstThread === undefined) {
        firstThread = this.threadId;
        return;
      }
      nextThread = this.threadId;
      post.call(this, message);
    });
    const stop = startBackgroundContextProjection(1500);
    const request = {
      modelId: 'model',
      messages: [{ role: 'user' as const, content: 'Observed question.' }],
      tools: [],
    };
    const count = () => {
      throw new Error('Failed observations must not occupy the Service thread');
    };
    const signal = new AbortController();
    try {
      const first = projectContextObservationAsync({ request }, count, signal.signal);
      const second = projectContextObservationAsync({ request }, count);
      if (end === 'cancel') {
        const reason = new Error('run cancelled');
        signal.abort(reason);
        await expect(first).rejects.toBe(reason);
      } else expect(await first).toBeUndefined();
      expect(await second).toEqual(computeContextProjection({ request }));
      expect(firstThread).toBeDefined();
      expect(nextThread).toBeDefined();
      expect(nextThread).not.toBe(firstThread);
    } finally {
      await stop();
      intercepted.mockRestore();
    }
  });

test('paired desktop commits terminal state while estimation is unavailable and restarts the same estimation once', async () => {
  const root = temporaryDirectory('kite-pending-turn-context-');
  const profile = { dataRoot: join(root, 'data'), profile: 'test' };
  const options = {
    model: {
      async *stream() {
        yield { type: 'text_delta', text: 'Stored answer' };
        yield { type: 'finish', reason: 'stop', usage: { inputTokens: 100, outputTokens: 20 } };
      },
    } satisfies ModelAdapter,
    modelId: 'fixed',
    deferTurnContext: true,
    permissions: { authorize: async () => ({ allowed: true, revision: 'owned' }) },
  };
  const store = await openSqliteStore(profile);
  const initial = createRuntime({ ...options, store });
  let reopened: typeof initial | undefined;
  let unregister: (() => void) | undefined;
  let stopWorker: (() => Promise<void>) | undefined;
  const firstObservation = Promise.withResolvers<void>();
  const calculate = Promise.withResolvers<void>();
  try {
    const scope = {
      expectedStoreId: (await store.getMetadata()).storeId,
      sessionId: 's',
      subjectId: 'owner',
    };
    await initial.createWorkspace({
      expectedStoreId: scope.expectedStoreId,
      id: 'w',
      name: 'w',
      rootUri: pathToFileURL(root).href,
    });
    await initial.createSession({
      ...scope,
      commandId: 'session',
      workspaceId: 'w',
      title: 'pending',
    });
    const originalReader = store.getModelInputSnapshot.bind(store);
    store.getModelInputSnapshot = async () => {
      throw new AgentError('storage_queue_full');
    };
    await initial.submitCommand({
      ...scope,
      commandId: 'turn',
      request: { kind: 'run.start', content: 'Stored question' },
    });
    await initial.waitForCommand('turn');
    const [seed] = await store.listPendingTurnContexts({
      expectedStoreId: scope.expectedStoreId,
      afterCursor: '0',
    });
    expect(seed).toBeDefined();
    const original = {
      ...scope,
      executionId: seed!.executionId,
      atTurnEnd: true,
      includeBreakdown: true,
    };
    expect((await store.getRun(seed!.runId))?.status).toBe('completed');
    expect(await store.readSavedTurnContext(original)).toBeNull();
    const storageFailure = await initial.readContextEstimate(original).catch((error) => error);
    expect(storageFailure).toMatchObject({ code: 'storage_queue_full' });
    store.getModelInputSnapshot = originalReader;
    unregister = registerBackgroundContextProjection(async () => undefined);
    const projectionFailure = await initial.readContextEstimate(original).catch((error) => error);
    expect(projectionFailure).toMatchObject({
      code: 'context_estimate_unavailable',
      retryable: true,
    });
    expect(
      await store.readPendingTurnContext({ ...scope, executionId: seed!.executionId }),
    ).toMatchObject({
      snapshotCursor: seed!.snapshotCursor,
    });
    const rewind = await initial.selectContext({
      ...scope,
      commandId: 'rewind-before-estimate',
      expectedContextSelectionId: seed!.contextSelectionId,
      boundary: null,
    });
    expect(rewind.selection.id).not.toBe(seed!.contextSelectionId);
    await initial.close();

    unregister?.();
    stopWorker = startBackgroundContextProjection();
    const restoredStore = await openSqliteStore(profile);
    const getOriginal = restoredStore.getModelInputSnapshot.bind(restoredStore);
    let projections = 0;
    restoredStore.getModelInputSnapshot = async (...args) => {
      projections++;
      firstObservation.resolve();
      await calculate.promise;
      return getOriginal(...args);
    };
    reopened = createRuntime({ ...options, store: restoredStore });
    reopened.startDesktopRecovery(scope.subjectId);
    await firstObservation.promise;
    const observer = new AbortController();
    const interrupted = reopened
      .readContextEstimate({ ...original, signal: observer.signal })
      .catch((error: Error) => error.message);
    // Commit between the reader's two observations. The old saved-first order
    // saw neither the new estimate nor its now-deleted pending record.
    const published = Promise.withResolvers<void>();
    const settle = restoredStore.settlePendingTurnContext.bind(restoredStore);
    restoredStore.settlePendingTurnContext = async (input) => {
      await settle(input);
      published.resolve();
    };
    const publishAfterRead = async <T>(observed: T) => {
      calculate.resolve();
      await published.promise;
      return observed;
    };
    const pending = restoredStore.readPendingTurnContext.bind(restoredStore);
    const saved = restoredStore.readSavedTurnContext.bind(restoredStore);
    restoredStore.readPendingTurnContext = async (input) => publishAfterRead(await pending(input));
    restoredStore.readSavedTurnContext = async (input) => publishAfterRead(await saved(input));
    const joined = reopened.readContextEstimate(original);
    observer.abort(new Error('view switched'));
    expect(await interrupted).toBe('view switched');
    const result = await joined;
    expect(result).toMatchObject({
      snapshotCursor: seed!.snapshotCursor,
      contextSelectionId: seed!.contextSelectionId,
      highWaterSeq: seed!.highWaterSeq,
      measuredInputTokens: 100,
    });
    expect(await reopened.readContextEstimate(original)).toEqual(result);
    expect(
      await restoredStore.listPendingTurnContexts({
        expectedStoreId: scope.expectedStoreId,
        afterCursor: '0',
      }),
    ).toEqual([]);
    expect(projections).toBe(1);
  } finally {
    calculate.resolve();
    if (reopened) await reopened.close();
    else await initial.close();
    await stopWorker?.();
    unregister?.();
    removeTemporaryDirectory(root);
  }
}, 15000);
