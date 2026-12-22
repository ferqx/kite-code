import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { ModelAdapter } from '@kite-ai/ai';
import { createArtifactStore } from '../../../src/artifacts';
import {
  computeContextProjection,
  contextCalibration,
  contextDecision,
  projectModelContextAsync,
} from '../../../src/context-estimate';
import { createRuntime } from '../../../src/runtime';
import { openSqliteStore } from '../../../src/sqlite';
import type { RunRecord } from '../../../src/storage/types';

test('committed model receipt teaches only its frozen connection, restored after SQLite reopen', async () => {
  const root = mkdtempSync(join(tmpdir(), 'kite-calibrate-'));
  const profile = { dataRoot: join(root, 'data'), profile: 'owned' };
  const store = await openSqliteStore(profile);
  const scope = {
    expectedStoreId: (await store.getMetadata()).storeId,
    sessionId: 's',
    subjectId: 'owner',
  };
  let missing = false;
  const model: ModelAdapter = {
    async *stream(request) {
      yield { type: 'text_delta', text: 'done' };
      const raw = computeContextProjection({ request }).projection.totalInputTokens;
      yield {
        type: 'finish',
        reason: 'stop',
        usage: missing
          ? { inputTokens: null, outputTokens: null }
          : { inputTokens: raw + 200, outputTokens: 1 },
      };
    },
  };
  const runtime = createRuntime({
    store,
    artifacts: createArtifactStore({ profile, store }),
    model,
    modelId: 'custom',
    permissions: { authorize: async () => ({ allowed: true, revision: 'fixed' }) },
    resolveRunConfiguration: async () => ({
      model,
      modelId: 'custom',
      snapshot: {
        modelBindingDigest: 'b'.repeat(64),
        configuration: {
          models: [
            {
              id: 'custom',
              model: 'custom-v1',
              modelCapabilities: { contextWindowTokens: 256000 },
            },
          ],
        },
      },
    }),
  });
  let saved: RunRecord;
  try {
    await runtime.createWorkspace({
      expectedStoreId: scope.expectedStoreId,
      id: 'w',
      name: 'calibration',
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
      commandId: 'go',
      request: { kind: 'run.start', content: '这是一个自定义模型的测试。'.repeat(350) },
    });
    const complete = await runtime.waitForCommand('go', { timeoutMs: 15000 });
    saved = (await store.getRun((complete.receipt as { runId: string }).runId))!;
    expect(saved.status).toBe('completed');
    const cal = await contextCalibration(store, saved, 'custom');
    expect(cal.key).toBeDefined();
    expect(cal.state?.count).toBe(1);
    const request = {
      modelId: 'custom',
      messages: [{ role: 'user' as const, content: 'text '.repeat(1500) }],
      tools: [],
    };
    const projection = await projectModelContextAsync(
      request,
      undefined,
      undefined,
      undefined,
      cal,
    );
    expect(contextDecision(projection)?.sample?.key).toBe(cal.key);
    expect(contextDecision(projection)?.buffer).toBeGreaterThan(0);
    expect(JSON.stringify(projection)).not.toContain('buffer');
    expect(JSON.stringify(projection)).not.toContain(cal.key!);
    for (const commandId of ['missing', 'restored']) {
      missing = commandId === 'missing';
      await runtime.submitCommand({
        ...scope,
        commandId,
        request: { kind: 'run.start', content: 'another custom request' },
      });
      const done = await runtime.waitForCommand(commandId, { timeoutMs: 15000 });
      expect((await store.getRun((done.receipt as { runId: string }).runId))?.status).toBe(
        'completed',
      );
      const next = await contextCalibration(store, saved, 'custom');
      expect(next.state?.usageMissing).toBe(missing ? true : undefined);
      expect(next.state?.count).toBe(1);
      const result = computeContextProjection({ request, calibration: next });
      expect(result.measurement?.unreliable).toBe(missing);
      expect(result.projection).toEqual(
        missing ? computeContextProjection({ request, calibration: {} }).projection : projection,
      );
    }
  } finally {
    await runtime.close();
  }
  const reopened = await openSqliteStore(profile);
  try {
    expect((await contextCalibration(reopened, saved, 'custom')).state?.count).toBe(1);
    expect((await contextCalibration(reopened, saved, 'other')).state).toBeUndefined();
  } finally {
    await reopened.close();
    rmSync(root, { recursive: true, force: true });
  }
}, 30000);
