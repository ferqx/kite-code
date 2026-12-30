import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { type ModelAdapter, ModelContextOverflowError, type ModelRequest } from '@kite-ai/ai';
import { createArtifactStore } from '../../../../packages/agent/src/artifacts';
import { estimateModelContext } from '../../../../packages/agent/src/context-estimate';
import { createRuntime } from '../../../../packages/agent/src/runtime';
import { openSqliteStore } from '../../../../packages/agent/src/sqlite';
import { createSummaryCompressor } from '../../src/compression-configuration';

for (const providerOverflow of [false, true])
  test(`verified ${providerOverflow ? 'provider overflow' : 'final wire local refusal'} triggers standard compression without replay`, async () => {
    const goal = 'Check results then summarize. ' + 'word '.repeat(providerOverflow ? 3100 : 3530);
    const id = 'fixture.capture';
    const root = mkdtempSync(join(tmpdir(), 'kite-visual-compression-'));
    const profile = { dataRoot: join(root, 'data'), profile: 'fixture' };
    const store = await openSqliteStore(profile);
    const artifacts = createArtifactStore({ profile, store });
    const requests: ModelRequest[] = [];
    const summaries: ModelRequest[] = [];
    const afterCompression = Promise.withResolvers<string>();
    const finish = Promise.withResolvers<void>();
    let calls = 0,
      business = 0;
    const capabilities = {
      contextWindowTokens: providerOverflow ? 128000 : 6500,
      maxOutputTokens: 500,
    };
    const model: ModelAdapter = {
      // The second request retains its private history. The third loses the
      // binding at dispatch and must fit without the prior measured prefix.
      privateHistoryBinding: async () =>
        !providerOverflow && business === 1 ? 'synthetic-binding' : undefined,
      async *stream(request) {
        requests.push(structuredClone(request));
        if (!request.tools.length) {
          summaries.push(structuredClone(request));
          yield {
            type: 'text_delta',
            text: 'Earlier results were presented; keep the original task and continue its pending image.',
          };
          yield { type: 'finish', reason: 'stop', usage: { inputTokens: 1000, outputTokens: 10 } };
          return;
        }
        business++;
        if (business <= 2) {
          yield {
            type: 'tool_call',
            id: 'visual-' + business,
            name: 'capture_fixture',
            arguments:
              !providerOverflow && business === 2
                ? JSON.stringify({ topic: 'word '.repeat(190) })
                : '{}',
          };
          yield {
            type: 'finish',
            reason: 'tool_calls',
            usage: {
              inputTokens: providerOverflow ? business * 100 : business === 1 ? 2980 : 3260,
              outputTokens: 1,
            },
            continuation: {
              format: 'deepseek-chat-reasoning-v1',
              route: 'fixed',
              binding: 'synthetic-binding',
              reasoning: 'short',
              mac: 'fixture',
            },
          };
          return;
        }
        if (providerOverflow && business === 3) throw new ModelContextOverflowError();
        afterCompression.resolve(request.requestId);
        await finish.promise;
        yield { type: 'text_delta', text: 'Completed' };
        yield { type: 'finish', reason: 'stop', usage: { inputTokens: 500, outputTokens: 1 } };
      },
    };
    const runtime = createRuntime({
      store,
      artifacts,
      model,
      modelId: 'fixed',
      permissions: { authorize: async () => ({ allowed: true, revision: 'fixture' }) },
      resolveRunConfiguration: async () => ({
        model,
        modelId: 'fixed',
        snapshot: { configuration: { models: [{ id: 'fixed', modelCapabilities: capabilities }] } },
        compressor: createSummaryCompressor({
          automatic: { ...capabilities, thresholdTokens: providerOverflow ? 100000 : 4800 },
        }),
        extensions: [
          {
            id: 'fixture.visual',
            version: '1',
            apiMajor: 1,
            tools: [
              {
                id,
                version: '1',
                description: 'capture image',
                model: { name: 'capture_fixture' },
                inputSchema: { type: 'object' },
                async execute(_input, _context) {
                  calls++;
                  // Keep the first result below the excerpt limit so that preflight still
                  // matches the measured prefix until the private binding is removed.
                  const words = providerOverflow ? 600 : calls === 1 ? 440 : 680;
                  return {
                    outcome: 'succeeded',
                    content: ('word' + calls + ' ').repeat(words),
                  };
                },
              },
            ],
          },
        ],
      }),
    });
    const scope = {
      expectedStoreId: (await store.getMetadata()).storeId,
      sessionId: 's',
      subjectId: 'owner',
    };
    try {
      await runtime.createWorkspace({
        expectedStoreId: scope.expectedStoreId,
        id: 'w',
        name: 'fixture',
        rootUri: pathToFileURL(root).href,
      });
      await runtime.createSession({
        ...scope,
        commandId: 'create',
        workspaceId: 'w',
        title: 'fixture',
      });
      await runtime.submitCommand({
        ...scope,
        commandId: 'run',
        request: { kind: 'run.start', content: goal },
      });
      const latest = await Promise.race([
        afterCompression.promise,
        Bun.sleep(8000).then(() => {
          throw Error('fixture_deadline');
        }),
      ]);
      const next = await runtime.readContextEstimate({ ...scope, executionId: latest });
      expect(next.lastActualInput).toBeUndefined();
      expect(next.baselineExecutionId).toBeUndefined();
      expect(next.source).toBe('local_estimate');
      finish.resolve();
      const command = await runtime.waitForCommand('run', { timeoutMs: 10000 });
      const run = await store.getRun((command.receipt as { runId: string }).runId);
      expect(run?.status).toBe('completed');
      expect(business).toBe(providerOverflow ? 4 : 3);
      expect(calls).toBe(2);
      expect(summaries).toHaveLength(1);
      if (!providerOverflow) {
        const refused = (await store.listExecutions('s')).filter(
          (e) => e.kind === 'model' && e.status === 'failed',
        );
        expect(refused).toHaveLength(1);
        expect(refused[0]).toMatchObject({
          modelDispatched: false,
          result: { code: 'compression_insufficient_space' },
        });
      }
      expect(
        requests
          .map((request) => estimateModelContext(request).estimate.totalInputTokens)
          .every((tokens) => tokens <= (providerOverflow ? 128000 : 4976)),
      ).toBe(true);
      expect(requests.at(-1)?.messages.some((message) => message.content === goal)).toBe(true);
    } finally {
      finish.resolve();
      await runtime.close();
      rmSync(root, { recursive: true, force: true });
    }
  }, 30000);
