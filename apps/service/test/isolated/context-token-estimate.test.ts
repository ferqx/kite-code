import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { AgentError, type CompressionInput, createRuntime } from '@kite-ai/agent';
import { createArtifactStore } from '@kite-ai/agent/artifacts';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import { type ModelAdapter, ModelAttemptError } from '@kite-ai/ai';
import { createClient } from '@kite-ai/client';
import { SqliteOperations } from '../../../../packages/agent/src/storage/sqlite/operations';
import {
  removeTemporaryDirectory,
  temporaryDirectory,
} from '../../../../tests/fixtures/test-filesystem';
import { NativeCallerJournal } from '../../../desktop/electron/caller-journal';
import { NativeToolMessages } from '../../../desktop/electron/tool-messages';
import { memoryPrivateData } from '../../../desktop/test/private-data.fixture';
import { startService } from '../../src';
import { createSummaryCompressor } from '../../src/compression-configuration';
import { apiSchemas } from '../../src/http/schema';

for (const mode of ['high', 'zero', 'missing', 'many'] as const)
  test(`measured context projection, actual accounting and cold read remain separate: ${mode}`, async () => {
    const parent = realpathSync(tmpdir()),
      root = realpathSync(mkdtempSync(join(parent, 'kite-token-projection-')));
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
      if (mode === 'high') {
        const point = { ...scope, executionId: latest.id, includeBreakdown: true };
        const saved = await runtime.readContextEstimate({ ...point, atTurnEnd: true });
        const readSaved = store.readSavedTurnContext.bind(store);
        store.readSavedTurnContext = async () => null;
        try {
          expect(await runtime.readContextEstimate(point)).toMatchObject({
            totalInputTokens: saved.totalInputTokens,
            breakdown: saved.breakdown,
          });
        } finally {
          store.readSavedTurnContext = readSaved;
        }
      }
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
      expect(dirname(root).toLowerCase()).toBe(parent.toLowerCase());
      rmSync(root, { recursive: true, force: true });
    }
  }, 90000);

test('turn estimates keep their own settlement cut through later turns, failures, cancellation and rewind', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-turn-context-')));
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
    expect(reconnected.baselineExecutionId).toBe(modelIds[5]!);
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
    rmSync(root, { recursive: true, force: true });
  }
}, 15000);

test('a 4000-message context settles, forks and rewinds from verified incremental counts', async () => {
  const root = temporaryDirectory('kite-long-context-');
  const profile = { dataRoot: join(root, 'data'), profile: 'test' };
  const store = await openSqliteStore(profile);
  const scope = {
    expectedStoreId: (await store.getMetadata()).storeId,
    sessionId: 's',
    subjectId: 'owner',
  };
  const modelIds: string[] = [];
  const streaming = Promise.withResolvers<AbortSignal>();
  const checkpointStarted = Promise.withResolvers<void>();
  const completeCheckpoint = Promise.withResolvers<void>();
  let phase: 'warmup' | 'checkpoint' | 'loop' = 'warmup';
  let requestsInLoop = 0;
  let enteredAt = 0;
  let abortedAt = 0;
  const model: ModelAdapter = {
    async *stream(request, { signal }) {
      modelIds.push(request.requestId);
      if (phase === 'loop') {
        if (++requestsInLoop === 1) {
          yield { type: 'tool_call', name: 'fixture.read', id: 'read', arguments: '{}' };
          yield {
            type: 'finish',
            reason: 'tool_calls',
            usage: { inputTokens: 23000, outputTokens: 4 },
          };
          return;
        }
        yield { type: 'usage', usage: { inputTokens: 24000, outputTokens: 1 } };
        enteredAt = performance.now();
        streaming.resolve(signal);
        if (!signal.aborted)
          await new Promise<void>((resolve) =>
            signal.addEventListener(
              'abort',
              () => {
                abortedAt = performance.now();
                resolve();
              },
              { once: true },
            ),
          );
        signal.throwIfAborted();
      }
      if (phase === 'checkpoint') {
        checkpointStarted.resolve();
        await completeCheckpoint.promise;
      }
      yield { type: 'text_delta', text: phase === 'warmup' ? 'Warm.' : 'Saved boundary.' };
      yield { type: 'finish', reason: 'stop', usage: { inputTokens: 22000, outputTokens: 3 } };
    },
  };
  const runtime = createRuntime({
    store,
    model,
    modelId: 'fixed',
    artifacts: createArtifactStore({ profile, store }),
    permissions: { authorize: async () => ({ allowed: true, revision: 'owned' }) },
    extensions: [
      {
        id: 'fixture',
        version: '1',
        apiMajor: 1,
        tools: [
          {
            id: 'fixture.read',
            version: '1',
            description: 'Return selected fixture data',
            inputSchema: { type: 'object' },
            async execute() {
              return { outcome: 'succeeded', content: 'New result appended by this loop.' };
            },
          },
        ],
      },
    ],
  });
  const target = { dataRoot: profile.dataRoot, name: profile.profile, accessKey: 'fixture' };
  const service = await startService({
    runtime,
    profile: target,
    subjectId: scope.subjectId,
    buildId: 'long-context',
  });
  const client = createClient({
    endpoint: service.endpoint,
    token: service.bootstrap.token,
    expected: { profile: target, apiMajor: 1, requiredCapabilities: ['context'] },
  });
  const readContext = store.getModelContext.bind(store);
  const readOriginalInput = store.getModelInputSnapshot.bind(store);
  let observeSuffix = false;
  let fullReads = 0;
  let inputReads = 0;
  store.getModelContext = async (input) => {
    if (observeSuffix && (!input.afterSeq || input.afterSeq === '0')) fullReads++;
    return readContext(input);
  };
  store.getModelInputSnapshot = async (input) => {
    if (observeSuffix) inputReads++;
    return readOriginalInput(input);
  };
  const submit = (commandId: string) =>
    client.startRun(scope.sessionId, {
      kind: 'run.start',
      expectedStoreId: scope.expectedStoreId,
      commandId,
      content: commandId,
    });
  const getEstimate = (executionId: string, sessionId = scope.sessionId, historical = false) =>
    client.getContextEstimate(sessionId, {
      storeId: scope.expectedStoreId,
      executionId,
      includeBreakdown: 'true',
      ...(historical ? { atTurnEnd: 'true' } : {}),
    });
  try {
    await runtime.createWorkspace({
      expectedStoreId: scope.expectedStoreId,
      id: 'w',
      name: 'w',
      rootUri: pathToFileURL(root).href,
    });
    await runtime.createSession({ ...scope, commandId: 'create', workspaceId: 'w', title: 'Long' });
    await client.connect();
    await submit('warm');
    const warm = await runtime.waitForCommand('warm');
    const runId = (warm.receipt as { runId: string }).runId;
    const database = new Database(join(profile.dataRoot, 'test', 'core.db'));
    const sql = new SqliteOperations(database, false);
    try {
      database.transaction(() => {
        for (let i = 0; i < 4000; i++)
          sql.appendMessage(
            scope.sessionId,
            runId,
            { content: `Saved context entry ${i}.` },
            i % 2 ? 'assistant' : 'user',
          );
      })();
    } finally {
      sql.releaseStatements();
      database.close(true);
    }
    phase = 'checkpoint';
    await submit('checkpoint');
    await Promise.race([
      checkpointStarted.promise,
      runtime.waitForCommand('checkpoint').then(() => {
        throw Error('expected the checkpoint request to reach the model');
      }),
    ]);
    observeSuffix = true;
    completeCheckpoint.resolve();
    await runtime.waitForCommand('checkpoint');
    const checkpointId = modelIds[1]!;
    const checkpoint = await getEstimate(checkpointId, 's', true);
    expect(checkpoint).toMatchObject({ measuredInputTokens: 22000 });
    expect(checkpoint.estimatedInputTokens).toBeGreaterThan(0);
    expect([fullReads, inputReads]).toEqual([0, 0]);
    const point = (
      await store.listMessages(scope.sessionId, {
        afterSeq: String(BigInt(checkpoint.highWaterSeq) - 4n),
        limit: 8,
      })
    ).find((message) => message.content === 'Saved boundary.')!;
    expect(point).toBeDefined();
    observeSuffix = false;
    phase = 'loop';
    await submit('long-stop');
    const running = await Promise.race([
      streaming.promise,
      runtime.waitForCommand('long-stop').then(() => {
        throw Error('expected the second loop request to reach the model');
      }),
    ]);
    expect(running.aborted).toBe(false);
    const cancelledId = modelIds[3]!;
    observeSuffix = true;
    const live = await getEstimate(modelIds[2]!);
    expect(live.measuredInputTokens).toBe(23000);
    expect(live.estimatedInputTokens).toBeGreaterThan(0);
    const dispatchedAt = performance.now();
    const journal = new NativeCallerJournal(client, memoryPrivateData());
    await journal.prepare(scope.sessionId, {
      kind: 'command.cancel',
      expectedStoreId: scope.expectedStoreId,
      commandId: 'stop',
      targetCommandId: 'long-stop',
    });
    await journal.submit('stop');
    const stop = await runtime.waitForCommand('long-stop');
    const settledAt = performance.now();
    expect((await runtime.getRun((stop.receipt as { runId: string }).runId))?.status).toBe(
      'cancelled',
    );
    expect(abortedAt).toBeGreaterThanOrEqual(enteredAt);
    const saved = await getEstimate(cancelledId, 's', true);
    expect(saved).toMatchObject({
      measuredInputTokens: 24000,
      estimatedInputTokens: 0,
      totalInputTokens: 24000,
    });
    const desktopScope = {
      generation: 1,
      storeId: scope.expectedStoreId,
      sessionId: scope.sessionId,
      workspaceId: 'w',
      viewSelection: 2,
      historyEpoch: 0,
    };
    const desktop = new NativeToolMessages(
      client,
      () => desktopScope,
      () => new Map(),
    );
    const desktopReadStarted = performance.now();
    const desktopResult = await desktop.contextUsage({
      method: 'toolMessages.contextUsage',
      generation: desktopScope.generation,
      viewSelection: desktopScope.viewSelection,
      historyEpoch: desktopScope.historyEpoch,
      readId: 'stopped-context',
      messageIds: [],
    });
    const desktopReadElapsed = performance.now() - desktopReadStarted;
    expect(desktopResult.latest?.messageKey).toBe(`stopped:${cancelledId}`);
    expect(desktopResult.context).toMatchObject({
      totalInputTokens: saved.totalInputTokens,
      breakdown: saved.breakdown,
      contextSelectionId: saved.contextSelectionId,
    });
    expect([fullReads, inputReads]).toEqual([0, 0]);
    console.info(
      `long-context stop: signal ${Math.round(abortedAt - dispatchedAt)}ms, terminal ${Math.round(settledAt - dispatchedAt)}ms, Desktop forecast ${Math.round(desktopReadElapsed)}ms`,
    );
    const readSaved = store.readSavedTurnContext.bind(store);
    store.readSavedTurnContext = async () => null;
    try {
      const rebuilt = await getEstimate(cancelledId);
      expect(rebuilt).toMatchObject({
        breakdown: saved.breakdown,
        totalInputTokens: saved.totalInputTokens,
        source: saved.source,
      });
    } finally {
      store.readSavedTurnContext = readSaved;
    }
    fullReads = 0;
    inputReads = 0;
    const boundary = { messageId: point.id, seq: point.seq };
    await runtime.forkSession({
      expectedStoreId: scope.expectedStoreId,
      subjectId: scope.subjectId,
      sourceSessionId: scope.sessionId,
      expectedContextSelectionId: checkpoint.contextSelectionId,
      newSessionId: 'fork',
      commandId: 'fork',
      title: 'Fork',
      boundary,
    });
    expect(await getEstimate(checkpointId, 'fork')).toMatchObject({
      breakdown: checkpoint.breakdown,
      totalInputTokens: checkpoint.totalInputTokens,
      origin: { sessionId: scope.sessionId, cutSeq: point.seq },
    });
    const rewound = await runtime.selectContext({
      ...scope,
      commandId: 'rewind',
      expectedContextSelectionId: checkpoint.contextSelectionId,
      boundary,
    });
    expect((await client.getSessionState(scope.sessionId)).stoppedContext).toBeUndefined();
    expect(await getEstimate(checkpointId)).toMatchObject({
      contextSelectionId: rewound.selection.id,
      breakdown: checkpoint.breakdown,
      totalInputTokens: checkpoint.totalInputTokens,
    });
    expect([fullReads, inputReads]).toEqual([0, 0]);
    store.readSavedTurnContext = async () => null;
    try {
      expect(await getEstimate(checkpointId)).toMatchObject({
        breakdown: checkpoint.breakdown,
        totalInputTokens: checkpoint.totalInputTokens,
      });
      expect(fullReads).toBeGreaterThan(0);
    } finally {
      store.readSavedTurnContext = readSaved;
    }
  } finally {
    completeCheckpoint.resolve();
    client.disposeNetwork();
    await service.close();
    await runtime.close();
    removeTemporaryDirectory(root);
  }
}, 45_000);

for (const history of [
  'plain',
  'ordinary tool',
  'formatted tool',
  'manual compression',
  'legacy compression',
] as const)
  test(`rewinding ${history} history across compression respects the saved presentation evidence`, async () => {
    const manual = history === 'manual compression';
    const legacy = history === 'legacy compression';
    const withTool = history === 'ordinary tool' || history === 'formatted tool';
    const formatted = history === 'formatted tool';
    const root = temporaryDirectory('kite-expanded-turn-context-');
    const profile = { dataRoot: join(root, 'data'), profile: 'test' };
    const store = await openSqliteStore(profile);
    const scope = {
      expectedStoreId: (await store.getMetadata()).storeId,
      sessionId: 's',
      subjectId: 'owner',
    };
    const business: string[] = [];
    const fullRead = store.getModelContext.bind(store);
    let expandedFullReads = 0;
    let watchFirstDispatch = false;
    const releaseExpandedRead = Promise.withResolvers<void>();
    const firstStep = Promise.withResolvers<'provider' | 'expanded read'>();
    store.getModelContext = async (input) => {
      if (input.ignoreCompression && (!input.afterSeq || input.afterSeq === '0')) {
        expandedFullReads++;
        if (watchFirstDispatch) {
          firstStep.resolve('expanded read');
          await releaseExpandedRead.promise;
        }
      }
      return fullRead(input);
    };
    const compressor = createSummaryCompressor({ automatic: {} });
    let summaries = 0;
    const runtime = createRuntime({
      store,
      modelId: 'fixed',
      model: {
        async *stream(request) {
          const summarizing = request.messages.some(({ content }) =>
            content.startsWith('Summarize the preceding recorded conversation'),
          );
          if (summarizing) summaries++;
          else {
            business.push(request.requestId);
            if (watchFirstDispatch) firstStep.resolve('provider');
          }
          if (withTool && !summarizing && business.length === 1) {
            yield {
              type: 'tool_call',
              id: 'read-archive',
              name: request.tools[0]!.id,
              arguments: '{}',
            };
            yield {
              type: 'finish',
              reason: 'tool_calls',
              usage: { inputTokens: 67, outputTokens: 4 },
            };
            return;
          }
          yield {
            type: 'text_delta',
            text: summarizing
              ? 'A compact summary of the earlier notes.'
              : `Reply ${business.length}`,
          };
          yield { type: 'finish', reason: 'stop', usage: { inputTokens: 67, outputTokens: 4 } };
        },
      },
      artifacts: createArtifactStore({ profile, store }),
      permissions: { authorize: async () => ({ allowed: true, revision: 'owned' }) },
      extensions: withTool
        ? [
            {
              id: 'fixture',
              version: '1',
              apiMajor: 1,
              tools: [
                {
                  id: 'fixture.read',
                  version: '1',
                  description: 'Read archived notes',
                  inputSchema: { type: 'object' },
                  ...(formatted
                    ? {
                        model: { name: 'read_notes', resultVersion: '1' },
                        formatModelResult: () => 'The original formatted archive receipt.',
                      }
                    : {}),
                  async execute() {
                    return { outcome: 'succeeded', content: 'The original archived tool receipt.' };
                  },
                },
              ],
            },
          ]
        : [],
      compressor: {
        ...compressor,
        async shouldCompress({ command }) {
          return !manual && command.id === 'compressing' && summaries === 0;
        },
      },
    });
    try {
      await runtime.createWorkspace({
        expectedStoreId: scope.expectedStoreId,
        id: 'w',
        name: 'Workspace',
        rootUri: pathToFileURL(root).href,
      });
      await runtime.createSession({
        ...scope,
        commandId: 'create',
        workspaceId: 'w',
        title: 'Notes',
      });
      for (const [commandId, content] of [
        ['archive', 'An earlier note remains relevant after expansion. '.repeat(500)],
        ['compressing', 'Continue working with the selected history.'],
        ['after-compression', 'Use the compressed history for the next reply.'],
      ] as const) {
        if (legacy && commandId === 'after-compression') watchFirstDispatch = true;
        await runtime.submitCommand({
          ...scope,
          commandId,
          request: { kind: 'run.start', content },
        });
        if (watchFirstDispatch) {
          try {
            expect(
              await Promise.race([
                firstStep.promise,
                runtime.waitForCommand(commandId).then(() => 'settled'),
              ]),
            ).toBe('provider');
          } finally {
            watchFirstDispatch = false;
            releaseExpandedRead.resolve();
          }
        }
        await runtime.waitForCommand(commandId);
        if (legacy && commandId === 'compressing') {
          const database = new Database(join(profile.dataRoot, 'test', 'core.db'));
          try {
            expect(
              database.run(
                `UPDATE turn_context_estimate
              SET estimate_json=json_remove(estimate_json,'$.expandedBreakdown','$.expandedUnsupported')
              WHERE execution_id=? AND json_type(estimate_json,'$.expandedBreakdown') IS NOT NULL`,
                [business.at(-1)!],
              ).changes,
            ).toBe(1);
          } finally {
            database.close();
          }
        }
        if (manual && commandId === 'archive') {
          const session = (await runtime.getSession(scope.sessionId))!;
          await runtime.submitCommand({
            ...scope,
            commandId: 'compact',
            request: {
              kind: 'context.compress',
              expectedContextSelectionId: session.contextSelectionId,
            },
          });
          await runtime.waitForCommand('compact');
        }
      }
      expect(summaries).toBe(1);
      const attempts = withTool ? 4 : 3;
      expect(business).toHaveLength(attempts);
      expect(expandedFullReads).toBe(0);
      const query = { ...scope, executionId: business.at(-1)!, includeBreakdown: true };
      const saved = await runtime.readContextEstimate({ ...query, atTurnEnd: true });
      const reply = (await store.listMessages(scope.sessionId)).find(
        ({ content }) => content === `Reply ${attempts}`,
      )!;
      const boundary = { messageId: reply.id, seq: reply.seq };
      const fork = await runtime.forkSession({
        expectedStoreId: scope.expectedStoreId,
        subjectId: scope.subjectId,
        sourceSessionId: scope.sessionId,
        expectedContextSelectionId: saved.contextSelectionId,
        newSessionId: 'branch',
        commandId: 'fork',
        title: 'Branch',
        boundary,
      });
      const copied = (await store.listMessages('branch')).find(
        ({ content }) => content === `Reply ${attempts}`,
      )!;
      const readModelContext = store.getModelContext.bind(store);
      const readModelInput = store.getModelInputSnapshot.bind(store);
      store.getModelContext = async () => {
        throw Error('an accounted rewind must not reread conversation contents');
      };
      store.getModelInputSnapshot = async () => {
        throw Error('an accounted rewind must not reopen the sealed Model input');
      };
      const rewind = async (sessionId: string, contextSelectionId: string, message: typeof reply) =>
        runtime.selectContext({
          ...scope,
          sessionId,
          commandId: `rewind-${sessionId}`,
          expectedContextSelectionId: contextSelectionId,
          boundary: { messageId: message.id, seq: message.seq },
        });
      if (formatted || legacy) {
        store.getModelContext = readModelContext;
        store.getModelInputSnapshot = readModelInput;
        const selection = await rewind('s', saved.contextSelectionId, reply);
        expect(await store.readSavedTurnContext(query)).toBeNull();
        const expanded = await runtime.readContextEstimate(query);
        expect(expanded).toMatchObject({
          contextSelectionId: selection.selection.id,
          source: 'local_estimate',
        });
        if (legacy) expect(expanded.totalInputTokens).toBeGreaterThan(saved.totalInputTokens);
        expect(await runtime.readContextEstimate({ ...query, atTurnEnd: true })).toEqual(saved);
        return;
      }
      let expanded: Awaited<ReturnType<typeof runtime.readContextEstimate>>;
      try {
        const selection = await rewind('s', saved.contextSelectionId, reply);
        expanded = await runtime.readContextEstimate(query);
        expect(expanded.contextSelectionId).toBe(selection.selection.id);
        expect(expanded.source).toBe('local_estimate');
        expect(expanded.totalInputTokens).toBeGreaterThan(saved.totalInputTokens);
        expect(await runtime.readContextEstimate({ ...query, atTurnEnd: true })).toEqual(saved);
        const branch = await rewind('branch', fork.selection.id, copied);
        expect(await runtime.readContextEstimate({ ...query, sessionId: 'branch' })).toMatchObject({
          contextSelectionId: branch.selection.id,
          source: 'local_estimate',
          totalInputTokens: expanded.totalInputTokens,
          breakdown: expanded.breakdown,
        });
        expect(
          await runtime.readContextEstimate({ ...query, sessionId: 'branch', atTurnEnd: true }),
        ).toMatchObject({ source: saved.source, totalInputTokens: saved.totalInputTokens });
      } finally {
        store.getModelContext = readModelContext;
        store.getModelInputSnapshot = readModelInput;
      }
      const readSaved = store.readSavedTurnContext.bind(store);
      store.readSavedTurnContext = async () => null;
      try {
        expect(await runtime.readContextEstimate(query)).toMatchObject({
          totalInputTokens: expanded!.totalInputTokens,
          breakdown: expanded!.breakdown,
        });
      } finally {
        store.readSavedTurnContext = readSaved;
      }
      expect(business).toHaveLength(attempts);
    } finally {
      await runtime.close();
      removeTemporaryDirectory(root);
    }
  }, 20_000);

test('a committed suffix racing the estimate is counted once without replaying the request', async () => {
  const root = temporaryDirectory('kite-context-suffix-race-');
  const profile = { dataRoot: join(root, 'data'), profile: 'test' };
  const store = await openSqliteStore(profile);
  const scope = {
    expectedStoreId: (await store.getMetadata()).storeId,
    sessionId: 's',
    subjectId: 'owner',
  };
  let executionId = '';
  const runtime = createRuntime({
    store,
    modelId: 'fixed',
    model: {
      async *stream(request) {
        executionId = request.requestId;
        yield { type: 'text_delta', text: 'Original finished reply.' };
        yield { type: 'finish', reason: 'stop', usage: { inputTokens: 37, outputTokens: 3 } };
      },
    },
    permissions: { authorize: async () => ({ allowed: true, revision: 'owned' }) },
  });
  const read = store.getModelContext.bind(store);
  let lateSeq: string | undefined;
  const suffixReads: { after: string; through: string }[] = [];
  store.getModelContext = async (input) => {
    const page = await read(input);
    if (input.afterSourceSeq) {
      suffixReads.push({ after: input.afterSeq!, through: page.highWaterSeq });
      if (!lateSeq) {
        const reply = page.messages.find(({ content }) => content === 'Original finished reply.');
        if (!reply?.runId) throw Error('expected the original completed Model output');
        const connection = new Database(join(profile.dataRoot, 'test', 'core.db'));
        const sql = new SqliteOperations(connection, false);
        try {
          const id = connection.transaction(() =>
            sql.appendMessage(
              's',
              reply.runId!,
              { content: 'Context input committed during read.' },
              'user',
            ),
          )();
          lateSeq = String(sql.row('SELECT seq FROM message WHERE id=?', id)!.seq);
        } finally {
          sql.releaseStatements();
          connection.close(true);
        }
      }
    }
    return page;
  };
  try {
    await runtime.createWorkspace({
      expectedStoreId: scope.expectedStoreId,
      id: 'w',
      name: 'Workspace',
      rootUri: pathToFileURL(root).href,
    });
    await runtime.createSession({ ...scope, commandId: 'create', workspaceId: 'w', title: 'Race' });
    await runtime.submitCommand({
      ...scope,
      commandId: 'work',
      request: { kind: 'run.start', content: 'Beginning of the context.' },
    });
    await runtime.waitForCommand('work');
    if (!lateSeq) throw Error('expected the racing update to commit');
    expect(suffixReads).toHaveLength(2);
    expect(suffixReads[1]).toEqual({ after: suffixReads[0]!.through, through: lateSeq });
    const query = { ...scope, executionId, includeBreakdown: true };
    const saved = await runtime.readContextEstimate({ ...query, atTurnEnd: true });
    expect(saved).toMatchObject({ measuredInputTokens: 37, source: 'reported_baseline' });
    const readSaved = store.readSavedTurnContext.bind(store);
    store.readSavedTurnContext = async () => null;
    try {
      expect(await runtime.readContextEstimate(query)).toMatchObject({
        totalInputTokens: saved.totalInputTokens,
        estimatedInputTokens: saved.estimatedInputTokens,
        breakdown: saved.breakdown,
      });
    } finally {
      store.readSavedTurnContext = readSaved;
    }
  } finally {
    await runtime.close();
    removeTemporaryDirectory(root);
  }
}, 15_000);
