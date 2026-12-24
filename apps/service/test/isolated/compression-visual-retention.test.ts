import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRuntime } from '@kite-ai/agent';
import { createArtifactStore } from '@kite-ai/agent/artifacts';
import { effectiveModelInputCapacity, estimateModelContext } from '@kite-ai/agent/context-estimate';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import type { ModelAdapter, ModelRequest } from '@kite-ai/ai';
import { createSummaryCompressor } from '../../src/compression-configuration';

const png =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aXioAAAAASUVORK5CYII=';
const goal = 'Three screenshots, summarize.';
const mcp = 'mcp.fixture.' + 'a'.repeat(32);
for (const [id, window] of [
  [mcp, 6500],
  [mcp, 65536],
  ['fixture.capture', 6500],
] as const)
  test(`retire delivered inline tool images without replay: ${id}, window=${window}`, async () => {
    const root = mkdtempSync(join(tmpdir(), 'kite-visual-compression-'));
    const profile = { dataRoot: join(root, 'data'), profile: 'fixture' };
    const store = await openSqliteStore(profile);
    const artifacts = createArtifactStore({ profile, store });
    const requests: ModelRequest[] = [];
    const summaries: ModelRequest[] = [];
    let calls = 0,
      business = 0;
    const capabilities = { contextWindowTokens: window, maxOutputTokens: 500 };
    const visualBudgetOnly = id === mcp && window === 6500;
    const compressor = createSummaryCompressor({
      automatic: { ...capabilities, thresholdTokens: 4800 },
    });
    const model: ModelAdapter = {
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
        if (business <= 3) {
          yield {
            type: 'tool_call',
            id: 'visual-' + business,
            name: 'capture_fixture',
            arguments: '{}',
          };
          yield {
            type: 'finish',
            reason: 'tool_calls',
            usage: {
              inputTokens:
                window === 65536 && business === 3
                  ? estimateModelContext(request).estimate.totalInputTokens
                  : business * 100,
              outputTokens: 1,
            },
          };
          return;
        }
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
        // The small MCP budget already retires seen pixels before the summary
        // threshold. Isolate summary coverage in a larger window without an optional tail.
        compressor:
          window === 65536
            ? {
                ...compressor,
                windowBudget: { ...compressor.windowBudget, recentHistoryTokens: 0 },
              }
            : compressor,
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
                async execute(_input, context) {
                  calls++;
                  if (!context.artifacts) throw Error('fixture artifact writer missing');
                  const ref = await context.artifacts.publish({
                    key: 'capture.png',
                    mediaType: 'image/png',
                    content: Buffer.from(png, 'base64'),
                  });
                  return {
                    outcome: 'succeeded',
                    content: 'Native screenshot artifact remains available: ' + ref.id,
                    artifactRefs: [ref],
                    modelImages: [ref],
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
      const command = await runtime.waitForCommand('run', { timeoutMs: 10000 });
      const run = await store.getRun((command.receipt as { runId: string }).runId);
      expect(run?.status).toBe('completed');
      expect(business).toBe(4);
      expect(calls).toBe(3);
      const before = requests.filter((r) => r.tools.length).at(-2)!;
      const after = requests.at(-1)!;
      const old = before.messages.filter((m) => m.images?.length);
      const current = after.messages.filter((m) => m.images?.length);
      if (visualBudgetOnly) {
        expect(summaries).toHaveLength(0);
        expect(old).toHaveLength(1);
        expect(
          after.messages.filter((m) => m.role === 'tool' && m.content.includes('read_mcp_result')),
        ).toHaveLength(2);
        expect((await store.getSelectedContext(scope)).compression).toBeFalsy();
      } else {
        expect(summaries).toHaveLength(1);
        expect(old).toHaveLength(2);
        expect(summaries[0]!.messages.some((m) => m.images?.length)).toBe(false);
        expect(
          summaries[0]!.messages.some((m) =>
            m.content.includes('pixels omitted from this summary'),
          ),
        ).toBe(true);
      }
      expect(current).toHaveLength(1);
      expect(old.every((m) => m.sourceIds?.[0] !== current[0]!.sourceIds?.[0])).toBe(true);
      expect(current[0]!.images?.[0]?.data).toBe(png);
      expect(after.messages.some((m) => m.role === 'user' && m.content === goal)).toBe(true);
      const oldTools = (await store.listExecutions('s')).filter((e) => e.definitionId === id);
      expect(oldTools).toHaveLength(3);
      expect(oldTools.every((e) => e.status === 'succeeded')).toBe(true);
      const refs = new Set<string>();
      for (const tool of oldTools) {
        const ref = (
          tool.result as { modelImages: { id: string; scope: { kind: 'execution'; id: string } }[] }
        ).modelImages[0]!;
        refs.add(ref.id);
        expect(ref.scope.id).toBe(tool.id);
        const bytes = await artifacts.read({ ...scope, refId: ref.id, scope: ref.scope });
        expect(Buffer.from(bytes).toString('base64')).toBe(png);
      }
      expect(refs.size).toBe(3); // identical pixels, different receipt identity
      expect(estimateModelContext(after).estimate.totalInputTokens).toBeLessThan(
        effectiveModelInputCapacity(capabilities).usableInputTokens!,
      );
    } finally {
      await runtime.close();
      rmSync(root, { recursive: true, force: true });
    }
  }, 30000);
