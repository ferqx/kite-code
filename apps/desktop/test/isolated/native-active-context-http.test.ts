import { expect, test } from 'bun:test';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRuntime } from '@kite-ai/agent';
import { createArtifactStore } from '@kite-ai/agent/artifacts';
import { defineExtension } from '@kite-ai/agent/extensions';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import type { ModelAdapter, ModelRequest } from '@kite-ai/ai';
import { createClient } from '@kite-ai/client';
import { startService } from '@kite-ai/service';
import { deliverMcpToolResult } from '../../../../packages/agent/src/mcp/result-delivery';
import {
  removeTemporaryDirectory,
  temporaryDirectory,
} from '../../../../tests/fixtures/test-filesystem';
import { startVerifiedContextProjection } from '../../../service/src/context-projection-worker';
import { NativeToolMessages } from '../../electron/tool-messages';
import { activeContextModel } from '../../src/tool-messages-bridge';

const png =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aXioAAAAASUVORK5CYII=';
async function until<T>(read: () => Promise<T | undefined>): Promise<T> {
  const deadline = Date.now() + 10000;
  for (;;) {
    const value = await read();
    if (value !== undefined) return value;
    if (Date.now() >= deadline) throw Error('native_active_context_deadline');
    await Bun.sleep(10);
  }
}

for (const deferTurnContext of [false, true]) {
  test(`actual Native Main HTTP context usage keeps numeric active, waiting and cold projections (deferred=${deferTurnContext})`, async () => {
    const root = temporaryDirectory('kite-native-active-context-');
    const profile = { dataRoot: join(root, 'data'), profile: 'fixture' };
    const store = await openSqliteStore(profile);
    const storeId = (await store.getMetadata()).storeId;
    const scope = { expectedStoreId: storeId, sessionId: 's', subjectId: 'owner' };
    const target = { dataRoot: profile.dataRoot, name: profile.profile, accessKey: 'fixture' };
    const requests: ModelRequest[] = [];
    const entered = Promise.withResolvers<void>();
    const finishStream = Promise.withResolvers<void>();
    const continueStream = Promise.withResolvers<void>();
    const streamed = Promise.withResolvers<void>();
    const ext = defineExtension({
      id: 'fixture.mcp',
      version: '1',
      apiMajor: 1,
      tools: [
        {
          id: `mcp.fixture.${'a'.repeat(32)}`,
          version: 'test',
          description: 'Screenshot',
          model: { name: 'mcp_capture_fixture' },
          inputSchema: { type: 'object', properties: {}, additionalProperties: false },
          async execute(_input, context) {
            return deliverMcpToolResult(
              { content: [{ type: 'image', mimeType: 'image/png', data: png }] },
              context,
              'succeeded',
            );
          },
        },
      ],
    });
    // Measure a genuinely waiting Run. Native ask_user posts asynchronously.
    const ask = defineExtension({
      id: 'fixture.question',
      version: '1',
      apiMajor: 1,
      tools: [
        {
          id: 'fixture.question',
          version: '1',
          model: { name: 'wait_for_choice' },
          description: 'Wait for a choice before continuing',
          inputSchema: { type: 'object', properties: {}, additionalProperties: false },
          async execute(_, context) {
            const answer = await context.requestInput({
              title: 'Continue?',
              schema: {
                type: 'object',
                required: ['q1'],
                additionalProperties: false,
                properties: { q1: { type: 'string', enum: ['q1-o1', 'q1-o2'] } },
              },
            });
            return { outcome: 'succeeded', content: JSON.stringify(answer) };
          },
        },
      ],
    });
    const model: ModelAdapter = {
      async *stream(request, { signal }) {
        requests.push(request);
        if (requests.length === 1) {
          yield { type: 'tool_call', id: 'shot', name: 'mcp_capture_fixture', arguments: '{}' };
          yield {
            type: 'finish',
            reason: 'tool_calls',
            usage: { inputTokens: 1000, cachedInputTokens: 800, outputTokens: 10 },
          };
          return;
        }
        if (requests.length === 2) {
          yield { type: 'text_delta', text: 'Checking first screenshot.' };
          entered.resolve();
          await continueStream.promise;
          signal.throwIfAborted();
          yield { type: 'text_delta', text: ' More streamed evidence.' };
          streamed.resolve();
          await finishStream.promise;
          signal.throwIfAborted();
          yield {
            type: 'tool_call',
            id: 'ask',
            name: 'wait_for_choice',
            arguments: '{}',
          };
          yield {
            type: 'finish',
            reason: 'tool_calls',
            usage: { inputTokens: 4200, cachedInputTokens: 1000, outputTokens: 100 },
          };
          return;
        }
        yield { type: 'text_delta', text: 'Done.' };
        yield {
          type: 'finish',
          reason: 'stop',
          usage: { inputTokens: 4300, cachedInputTokens: 4200, outputTokens: 5 },
        };
      },
    };
    const runtime = createRuntime({
      store,
      artifacts: createArtifactStore({ profile, store }),
      model,
      modelId: 'fixed',
      deferTurnContext,
      permissions: { authorize: async () => ({ allowed: true, revision: 'fixture' }) },
      resolveRunConfiguration: async () => ({
        model,
        modelId: 'fixed',
        snapshot: {
          configuration: {
            models: [
              {
                id: 'fixed',
                modelCapabilities: { contextWindowTokens: 262144, maxOutputTokens: 4096 },
              },
            ],
          },
        },
        extensions: [ask],
        readStepCapabilities: async () => ({
          extensions: [ask, ext],
          snapshot: { catalogue: 'selected' },
        }),
      }),
    });
    let service: Awaited<ReturnType<typeof startService>> | undefined;
    let client: ReturnType<typeof createClient> | undefined;
    let stopWorker: Awaited<ReturnType<typeof startVerifiedContextProjection>> | undefined;
    try {
      if (deferTurnContext) stopWorker = await startVerifiedContextProjection();
      await runtime.createWorkspace({
        expectedStoreId: storeId,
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
      service = await startService({
        runtime,
        profile: target,
        buildId: 'native-active-context-http',
        subjectId: 'owner',
      });
      const connected = createClient({
        endpoint: service.endpoint,
        token: service.bootstrap.token,
        expected: {
          profile: target,
          apiMajor: 1,
          requiredCapabilities: ['context', 'session_state'],
        },
      });
      client = connected;
      await connected.connect();
      const nativeScope = {
        generation: 1,
        viewSelection: 1,
        historyEpoch: 0,
        storeId,
        sessionId: 's',
        workspaceId: 'w',
      };
      const manager = new NativeToolMessages(
        connected,
        () => nativeScope,
        () => new Map(),
      );
      const getActive = async () => {
        const view = await connected.getSessionState('s');
        return activeContextModel({
          sessionId: 's',
          storeId,
          runs: view.runs,
          executions: view.executions,
        });
      };
      const getHttp = async (executionId: string) => {
        const query = { storeId, executionId };
        const plain = await connected.getContextEstimate('s', query);
        const detailed = await connected.getContextEstimate('s', {
          ...query,
          includeBreakdown: 'true',
        });
        expect(plain.totalInputTokens).toBeGreaterThan(0);
        expect(plain.contextWindowTokens).toBe(262144);
        expect(plain.breakdown).toBeUndefined();
        expect(detailed.totalInputTokens).toBe(plain.totalInputTokens);
        expect(detailed.breakdown?.messages).toBeGreaterThan(0);
        expect(plain).not.toHaveProperty('accountingVersion');
        expect(detailed).not.toHaveProperty('accountingVersion');
        return detailed;
      };
      const activeProjection = async () => {
        const active = await until(getActive);
        const direct = await runtime.readContextEstimate({
          ...scope,
          executionId: active.id,
          includeBreakdown: true,
        });
        expect(direct.totalInputTokens).toBeGreaterThan(0);
        const detailed = await getHttp(active.id);
        expect(direct).not.toHaveProperty('accountingVersion');
        const page = await manager.contextUsage(
          {
            method: 'toolMessages.contextUsage',
            generation: 1,
            viewSelection: 1,
            historyEpoch: 0,
            readId: crypto.randomUUID(),
            messageIds: [],
            activeExecutionId: active.id,
          },
          active,
        );
        expect(page.context?.totalInputTokens).toBe(detailed.totalInputTokens);
        expect(page.context?.contextWindowTokens).toBe(262144);
        return active.id;
      };
      await runtime.submitCommand({
        ...scope,
        commandId: 'work',
        request: { kind: 'run.start', content: 'View test screenshot and ask the user.' },
      });
      await until(async () => (requests.length === 2 ? true : undefined));
      await entered.promise;
      expect(requests[1]?.messages.some((message) => message.images?.length)).toBe(true);
      const first = await activeProjection();
      expect((await getActive())?.status).toMatch(/running|dispatching/);
      const streamingEstimate = await getHttp(first);
      expect(streamingEstimate.lastActualInput).toEqual({
        executionId: requests[0]!.requestId,
        inputTokens: 1000,
      });
      expect(streamingEstimate.baselineExecutionId).not.toBe(first);
      continueStream.resolve();
      await streamed.promise;
      expect(await activeProjection()).toBe(first);
      finishStream.resolve();
      const pending = await until(
        async () =>
          (await runtime.listInteractions({ ...scope, state: 'pending' })).interactions[0],
      );
      expect((await connected.getSessionState('s')).runs[0]?.status).toBe('waiting_interaction');
      expect(await activeProjection()).toBe(first);
      expect(await activeProjection()).toBe(first);
      expect(requests).toHaveLength(2);
      await runtime.answerInteraction({
        ...scope,
        commandId: 'answer',
        presentationSessionId: 's',
        interactionId: pending.id,
        expectedRevision: pending.revision,
        answer: { kind: 'question', answers: { q1: 'q1-o1' } },
      });
      await runtime.waitForCommand('work', { timeoutMs: 10000 });
      const view = await connected.getSessionState('s');
      expect(view.runs[0]?.status).toBe('completed');
      const latest = view.executions.filter((execution) => execution.kind === 'model').at(-1)!;
      const terminal = await getHttp(latest.id);
      expect(terminal.lastActualInput).toBeUndefined();
      const history = await connected.getContextEstimate('s', {
        storeId,
        executionId: latest.id,
        atTurnEnd: 'true',
      });
      expect(history.lastActualInput).toBeUndefined();
      if (history.source === 'reported_baseline')
        expect(history.baselineExecutionId).toBe(latest.id);
      const settledView = await connected.getSessionState('s');
      const terminalPage = await manager.contextUsage({
        method: 'toolMessages.contextUsage',
        generation: 1,
        viewSelection: 1,
        historyEpoch: 0,
        readId: crypto.randomUUID(),
        messageIds: [],
      });
      expect(terminalPage.context?.totalInputTokens).toBe(terminal.totalInputTokens);
      expect((await connected.getSessionState('s')).snapshotCursor).toBe(
        settledView.snapshotCursor,
      );
      expect(requests).toHaveLength(3);
      connected.disposeNetwork();
      client = undefined;
      await service.close();
      service = undefined;
      const coldStore = await openSqliteStore({ ...profile, mode: 'readonly' });
      const cold = createRuntime({
        store: coldStore,
        artifacts: createArtifactStore({ profile, store: coldStore }),
        permissions: {
          async authorize() {
            throw Error('unexpected_cold_authorization');
          },
        },
      });
      try {
        const restored = await cold.readContextEstimate({
          ...scope,
          executionId: latest.id,
          includeBreakdown: true,
        });
        expect(restored).toEqual(terminal);
        expect(requests).toHaveLength(3);
      } finally {
        await cold.close();
      }
    } finally {
      continueStream.resolve();
      finishStream.resolve();
      client?.disposeNetwork();
      if (service) await service.close();
      else await runtime.close();
      await stopWorker?.();
      removeTemporaryDirectory(root);
    }
  }, 45000);
}
