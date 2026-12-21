import { expect, test } from 'bun:test';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { ModelAdapter, ModelRequest } from '@kite-ai/ai';
import { createArtifactStore } from '../../../src/artifacts';
import { type ContextTokenProjection, projectModelContext } from '../../../src/context-estimate';
import { defineExtension } from '../../../src/extensions';
import { deliverMcpToolResult } from '../../../src/mcp/result-delivery';
import { createRuntime } from '../../../src/runtime';
import { openSqliteStore } from '../../../src/sqlite';

const png =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aXioAAAAASUVORK5CYII=';
for (const mode of ['run', 'step'] as const)
  test(`live context estimates native MCP images with original ${mode} Tool owner and provider baseline`, async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-p9-live-mcp-context-'))),
      profile = { dataRoot: join(root, 'data'), profile: 'fixture' };
    const store = await openSqliteStore(profile);
    const artifacts = createArtifactStore({ profile, store });
    const requests: ModelRequest[] = [];
    let calls = 0;
    let enter!: () => void, release!: () => void;
    const entered = new Promise<void>((r) => (enter = r)),
      held = new Promise<void>((r) => (release = r));
    const model: ModelAdapter = {
      async *stream(request) {
        requests.push(structuredClone(request));
        if (requests.length === 1) {
          yield { type: 'tool_call', id: 'visual', name: 'mcp_capture_fixture', arguments: '{}' };
          yield {
            type: 'finish',
            reason: 'tool_calls',
            usage: { inputTokens: 1000, outputTokens: 11 },
          };
          return;
        }
        enter();
        await held;
        yield { type: 'text_delta', text: 'done' };
        yield { type: 'finish', reason: 'stop', usage: { inputTokens: 1400, outputTokens: 1 } };
      },
    };
    const toolId = 'mcp.fixture.' + 'a'.repeat(32);
    const ext = defineExtension({
      id: 'fixture.mcp',
      version: '1',
      apiMajor: 1,
      tools: [
        {
          id: toolId,
          version: 'test',
          description: 'Screenshot fixture',
          model: { name: 'mcp_capture_fixture' },
          inputSchema: { type: 'object', properties: {}, additionalProperties: false },
          async execute(_input, context) {
            calls++;
            return deliverMcpToolResult(
              { content: [{ type: 'image', mimeType: 'image/png', data: png }] },
              context,
              'succeeded',
            );
          },
        },
      ],
    });
    const gates: ContextTokenProjection[] = [];
    const compressor = defineExtension({
      id: 'fixture.compression',
      version: '1',
      apiMajor: 1,
      compression: {
        id: 'fixture.threshold',
        version: '1',
        async shouldCompress(input) {
          gates.push(
            projectModelContext(
              {
                modelId: input.modelId!,
                messages: [...input.messages],
                tools: [...(input.tools ?? [])],
              },
              input.tokenBaseline,
            ),
          );
          return false; // Observe the real gate input without dispatching a summary in this scenario.
        },
        async prepare() {
          throw Error('unexpected compression');
        },
      },
    });
    const runtime = createRuntime({
      store,
      artifacts,
      model,
      modelId: 'fixed',
      permissions: { authorize: async () => ({ allowed: true, revision: 'fixture' }) },
      resolveRunConfiguration: async () => ({
        model,
        modelId: 'fixed',
        snapshot: {},
        extensions: mode === 'run' ? [ext, compressor] : [compressor],
        ...(mode === 'step'
          ? {
              readStepCapabilities: async () => ({
                extensions: [ext, compressor],
                snapshot: { catalogue: 'selected' },
              }),
            }
          : {}),
      }),
    });
    try {
      const scope = {
        expectedStoreId: (await store.getMetadata()).storeId,
        sessionId: 's',
        subjectId: 'owner',
      };
      await runtime.createWorkspace({
        expectedStoreId: scope.expectedStoreId,
        id: 'w',
        name: 'fixture',
        rootUri: pathToFileURL(root).href,
      });
      await runtime.createSession({
        ...scope,
        commandId: 'session',
        workspaceId: 'w',
        title: 'fixture',
      });
      await runtime.submitCommand({
        ...scope,
        commandId: 'run',
        request: { kind: 'run.start', content: 'Read screenshot' },
      });
      await entered;
      expect(calls).toBe(1);
      expect(requests[0]!.messages.some((m) => m.images?.length)).toBe(false);
      expect(requests[1]!.messages.some((m) => m.images?.[0]?.data === png)).toBe(true);
      const prior = (await store.getExecution(requests[0]!.requestId))!;
      expect((prior.result as { usage: { inputTokens: number } }).usage.inputTokens).toBe(1000);
      const result = await runtime.readContextEstimate({
        ...scope,
        executionId: requests[0]!.requestId,
      });
      expect(result.source).toBe('reported_baseline');
      expect(result.measuredInputTokens).toBe(1000);
      expect(result.baselineExecutionId).toBe(requests[0]!.requestId);
      expect(result.estimatedInputTokens).toBeGreaterThan(0);
      expect(result.totalInputTokens).toBe(1000 + result.estimatedInputTokens);
      expect(gates).toHaveLength(2);
      expect(gates[1]!.source).toBe('reported_baseline');
      expect(gates[1]!.totalInputTokens).toBe(result.totalInputTokens);
      expect(gates[0]!.totalInputTokens).toBeLessThan(gates[1]!.totalInputTokens);
      const crossing = gates[0]!.totalInputTokens + 1;
      expect(gates[0]!.totalInputTokens >= crossing).toBe(false);
      expect(result.totalInputTokens >= crossing).toBe(true);
      expect(calls).toBe(1);
      expect(requests).toHaveLength(2);
      expect(
        (
          await runtime.readModelInput({ ...scope, executionId: requests[0]!.requestId })
        ).request.messages.some((m) => m.images?.length),
      ).toBe(false);
      release();
      await runtime.waitForCommand('run', { timeoutMs: 10000 });
      expect(calls).toBe(1);
      const terminal = await runtime.readContextEstimate({
        ...scope,
        executionId: requests[1]!.requestId,
        atTurnEnd: true,
      });
      expect(terminal.totalInputTokens).toBeGreaterThanOrEqual(1400);
    } finally {
      release();
      await runtime.waitForCommand('run', { timeoutMs: 10000 }).catch(() => {});
      await runtime.close();
      rmSync(root, { recursive: true, force: true });
    }
  }, 30000);
