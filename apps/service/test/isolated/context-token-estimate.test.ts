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
