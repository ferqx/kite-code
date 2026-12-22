import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createArtifactStore } from '../../../src/artifacts';
import { createRuntime } from '../../../src/runtime';
import type { AgentRuntime } from '../../../src/runtime/core';
import { openSqliteStore } from '../../../src/sqlite';

for (const deferred of [false, true])
  test(`invalid terminal counts cannot be saved or served (deferred=${deferred})`, async () => {
    const root = mkdtempSync(join(tmpdir(), 'kite-count-integrity-'));
    const profile = { dataRoot: join(root, 'data'), profile: 'test' };
    const store = await openSqliteStore(profile);
    const scope = {
      expectedStoreId: (await store.getMetadata()).storeId,
      sessionId: 's',
      subjectId: 'owner',
    };
    let calls = 0,
      executionId = '';
    const runtime = createRuntime({
      store,
      artifacts: createArtifactStore({ profile, store }),
      deferTurnContext: deferred,
      modelId: 'mock',
      model: {
        async *stream(req) {
          executionId = req.requestId;
          calls++;
          yield { type: 'text_delta', text: 'ok' };
          yield { type: 'finish', reason: 'stop', usage: { inputTokens: 500, outputTokens: 1 } };
        },
      },
      permissions: { authorize: async () => ({ allowed: true, revision: 'mock' }) },
    }) as AgentRuntime;
    try {
      await runtime.createWorkspace({
        expectedStoreId: scope.expectedStoreId,
        id: 'w',
        name: 'test',
        rootUri: pathToFileURL(root).href,
      });
      await runtime.createSession({ ...scope, workspaceId: 'w', commandId: 'new', title: 'test' });
      const project = runtime.projectContextEstimate.bind(runtime);
      runtime.projectContextEstimate = async (...args) => {
        const value = await project(...args);
        return {
          ...value,
          measuredInputTokens: value.measuredInputTokens + 1,
          estimatedInputTokens: value.estimatedInputTokens - 1,
        };
      };
      await runtime.submitCommand({
        ...scope,
        commandId: 'go',
        request: { kind: 'run.start', content: 'test' },
      });
      const result = await runtime.waitForCommand('go');
      expect((await store.getRun((result.receipt as { runId: string }).runId))?.status).toBe(
        'completed',
      );
      const input = { ...scope, executionId, atTurnEnd: true };
      if (deferred)
        expect(await runtime.readContextEstimate(input).catch((error) => error)).toMatchObject({
          code: 'context_estimate_changed',
        });
      expect(await store.readSavedTurnContext(input)).toBeNull();
      runtime.projectContextEstimate = project;
      if (deferred) {
        const estimate = await runtime.readContextEstimate(input);
        expect(estimate.measuredInputTokens).toBe(500);
        expect(await store.readPendingTurnContext(input)).toBeNull();
      }
      expect(calls).toBe(1);
      await runtime.close();
      if (deferred) {
        const db = new Database(join(profile.dataRoot, profile.profile, 'core.db'));
        try {
          db.run(
            "UPDATE turn_context_estimate SET estimate_json=json_set(estimate_json,'$.totalInputTokens',-1) WHERE execution_id=?",
            [executionId],
          );
        } finally {
          db.close();
        }
        const cold = await openSqliteStore({ ...profile, mode: 'readonly' });
        try {
          expect(await cold.readSavedTurnContext(input).catch((error) => error)).toMatchObject({
            code: 'context_estimate_unavailable',
          });
        } finally {
          await cold.close();
        }
      }
    } finally {
      await runtime.close();
      rmSync(root, { recursive: true, force: true });
    }
  }, 25000);
