import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { ModelAdapter, ModelRequest } from '@kite-ai/ai';
import { createArtifactStore } from '../../../src/artifacts';
import { createRuntime } from '../../../src/runtime';
import { openSqliteStore } from '../../../src/sqlite';

test('cold read lazily replaces stale derived estimate without changing historical receipts or invoking model', async () => {
  const root = mkdtempSync(join(tmpdir(), 'kite-estimate-upgrade-'));
  const profile = { dataRoot: join(root, 'data'), profile: 'test' };
  let store = await openSqliteStore(profile);
  const scope = {
    expectedStoreId: (await store.getMetadata()).storeId,
    sessionId: 'session',
    subjectId: 'owner',
  };
  const requests: ModelRequest[] = [];
  const model: ModelAdapter = {
    async *stream(req) {
      requests.push(req);
      yield { type: 'text_delta', text: 'answer' };
      yield { type: 'finish', reason: 'stop', usage: { inputTokens: 500, outputTokens: 20 } };
    },
  };
  const make = () =>
    createRuntime({
      store,
      artifacts: createArtifactStore({ profile, store }),
      model,
      modelId: 'fixed',
      permissions: { authorize: async () => ({ allowed: true, revision: 'test' }) },
    });
  let runtime = make();
  try {
    await runtime.createWorkspace({
      expectedStoreId: scope.expectedStoreId,
      id: 'w',
      name: 'w',
      rootUri: pathToFileURL(root).href,
    });
    await runtime.createSession({ ...scope, commandId: 'create', workspaceId: 'w', title: 't' });
    await runtime.submitCommand({
      ...scope,
      commandId: 'start',
      request: { kind: 'run.start', content: 'task' },
    });
    await runtime.waitForCommand('start', { timeoutMs: 10000 });
    const input = { ...scope, executionId: requests.at(-1)!.requestId };
    const actual = await runtime.readContextEstimate({ ...input, atTurnEnd: true });
    const modelInput = await runtime.readModelInput(input);
    expect(requests).toHaveLength(1);
    await runtime.close();
    const db = new Database(join(profile.dataRoot, profile.profile, 'core.db'));
    const old = db
      .query('SELECT estimate_json FROM turn_context_estimate WHERE execution_id=?')
      .get(input.executionId) as { estimate_json: string };
    const stale = JSON.parse(old.estimate_json);
    delete stale.accountingVersion;
    stale.source = 'local_estimate';
    stale.totalInputTokens = 80634;
    stale.measuredInputTokens = 0;
    stale.estimatedInputTokens = 80634;
    delete stale.baselineExecutionId;
    db.query('UPDATE turn_context_estimate SET estimate_json=? WHERE execution_id=?').run(
      JSON.stringify(stale),
      input.executionId,
    );
    db.close();
    store = await openSqliteStore(profile);
    runtime = make();
    const restored = await runtime.readContextEstimate({ ...input, atTurnEnd: true });
    expect(restored.totalInputTokens).toBe(actual.totalInputTokens);
    expect(restored.cumulativeUsage).toEqual(actual.cumulativeUsage);
    expect(restored.snapshotCursor).toBe(actual.snapshotCursor);
    expect(await runtime.readModelInput(input)).toEqual(modelInput);
    expect((await runtime.readContextEstimate(input)).totalInputTokens).toBe(
      actual.totalInputTokens,
    );
    expect(requests).toHaveLength(1);
    const unchanged = await store.readSavedTurnContext({ ...input, atTurnEnd: true });
    expect(unchanged?.totalInputTokens).toBe(80634); // original derived record remains, no DB rewrite
    await runtime.submitCommand({
      ...scope,
      commandId: 'next',
      request: { kind: 'run.start', content: 'new request' },
    });
    await runtime.waitForCommand('next', { timeoutMs: 10000 });
    expect(
      (await runtime.readContextEstimate({ ...input, atTurnEnd: true })).totalInputTokens,
    ).toBe(80634);
    expect(requests).toHaveLength(2);
  } finally {
    await runtime.close();
    rmSync(root, { recursive: true, force: true });
  }
});
