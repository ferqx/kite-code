import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { ModelAdapter, ModelRequest } from '@kite-ai/ai';
import { createArtifactStore } from '../../../src/artifacts';
import { registerBackgroundContextProjection } from '../../../src/context-estimate';
import { defineExtension } from '../../../src/extensions';
import { createRuntime } from '../../../src/runtime';
import type { AgentRuntime } from '../../../src/runtime/core';
import { openSqliteStore } from '../../../src/sqlite';
import { AgentError } from '../../../src/storage/types';

for (const fault of ['old-body', 'receipt-config', 'worker-unavailable'] as const)
  test('optional calibration ' + fault + ' does not block the next actual Model', async () => {
    const root = mkdtempSync(join(tmpdir(), 'kite-optional-context-'));
    const profile = { dataRoot: join(root, 'data'), profile: 'owned' };
    const store = await openSqliteStore(profile),
      artifacts = createArtifactStore({ profile, store });
    const scope = {
      expectedStoreId: (await store.getMetadata()).storeId,
      sessionId: 's',
      subjectId: 'owner',
    };
    let calls = 0,
      failures = 0;
    const requests: ModelRequest[] = [];
    const ext = defineExtension({
      id: 'fixture.read',
      version: '1',
      apiMajor: 1,
      tools: [
        {
          id: 'fixture.read',
          version: '1',
          description: 'Read fact',
          model: { name: 'fixture_read' },
          inputSchema: { type: 'object', properties: {}, additionalProperties: false },
          async execute() {
            calls++;
            return { outcome: 'succeeded', content: 'new fact' };
          },
        },
      ],
    });
    const model: ModelAdapter = {
      async *stream(request) {
        requests.push(structuredClone(request));
        if (requests.length === 1) {
          yield { type: 'tool_call', name: 'fixture_read', id: 'call1', arguments: '{}' };
          yield {
            type: 'finish',
            reason: 'tool_calls',
            usage: { inputTokens: 1000, outputTokens: 10 },
            continuation: {
              format: 'deepseek-chat-reasoning-v1',
              route: 'fixed',
              binding: 'fixture',
              reasoning: 'short',
              mac: 'fixture',
            },
          };
          return;
        }
        yield { type: 'text_delta', text: 'done' };
        yield { type: 'finish', reason: 'stop', usage: { inputTokens: 1300, outputTokens: 1 } };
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
        snapshot: {
          configuration: {
            models: [
              {
                id: 'fixed',
                modelCapabilities: { contextWindowTokens: 32000, maxOutputTokens: 1024 },
              },
            ],
          },
        },
        extensions: [ext],
      }),
    }) as AgentRuntime;
    const original = runtime.readOriginalModelInput.bind(runtime),
      settled = runtime.tokenRunAtExecution.bind(runtime);
    if (fault === 'old-body')
      runtime.readOriginalModelInput = async (input) => {
        if (requests[0]?.requestId === input.executionId) {
          failures++;
          throw new AgentError('artifact_content_unavailable');
        }
        return original(input);
      };
    if (fault === 'receipt-config')
      runtime.tokenRunAtExecution = async (runId, id) => {
        if (requests[0]?.requestId === id) {
          failures++;
          throw new AgentError('run_configuration_unverifiable');
        }
        return settled(runId, id);
      };
    const unregister =
      fault === 'worker-unavailable'
        ? registerBackgroundContextProjection(async () => {
            failures++;
            return undefined;
          })
        : () => {};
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
      await runtime.submitCommand({
        ...scope,
        commandId: 'run',
        request: { kind: 'run.start', content: 'Read one fact' },
      });
      const completed = await runtime.waitForCommand('run', { timeoutMs: 10000 });
      const run = await store.getRun((completed.receipt as { runId: string }).runId);
      expect(run?.status).toBe('completed');
      expect(calls).toBe(1);
      expect(requests).toHaveLength(2);
      expect(failures).toBeGreaterThan(0);
      expect(requests[1]!.messages.some((m) => m.content === 'new fact')).toBe(true);
    } finally {
      unregister();
      await runtime.close();
      rmSync(root, { recursive: true, force: true });
    }
  }, 15000);
