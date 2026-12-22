import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { ModelAdapter } from '@kite-ai/ai';
import { createArtifactStore } from '../../../src/artifacts';
import { createRuntime } from '../../../src/runtime';
import { openSqliteStore } from '../../../src/sqlite';

test('real final wire local refusal does not destroy canonical cache coverage', async () => {
  const root = mkdtempSync(join(tmpdir(), 'kite-usage-local-refusal-'));
  const profile = { dataRoot: join(root, 'data'), profile: 'fixture' };
  const store = await openSqliteStore(profile);
  // 3,776 usable tokens fit the first two requests and the measured preflight,
  // but not the third transformed wire after its measured prefix is invalidated.
  const capabilities = { contextWindowTokens: 5300, maxOutputTokens: 500 };
  let requests = 0;
  let tools = 0;
  const model: ModelAdapter = {
    async *stream() {
      const attempt = ++requests;
      if (attempt > 2) throw Error('unexpected over-budget provider invocation');
      yield {
        type: 'tool_call',
        id: `tool-${attempt}`,
        name: 'capture_fixture',
        arguments: '{}',
      };
      yield {
        type: 'finish',
        reason: 'tool_calls',
        usage: { inputTokens: attempt * 100, cachedInputTokens: attempt * 80, outputTokens: 1 },
        continuation: {
          format: 'deepseek-chat-reasoning-v1',
          route: 'fixed',
          binding: 'synthetic-binding',
          reasoning: 'short',
          mac: 'fixture',
        },
      };
    },
  };
  const runtime = createRuntime({
    store,
    artifacts: createArtifactStore({ profile, store }),
    model,
    modelId: 'fixed',
    permissions: { authorize: async () => ({ allowed: true, revision: 'fixture' }) },
    resolveRunConfiguration: async () => ({
      model,
      modelId: 'fixed',
      snapshot: { configuration: { models: [{ id: 'fixed', modelCapabilities: capabilities }] } },
      extensions: [
        {
          id: 'fixture.visual',
          version: '1',
          apiMajor: 1,
          tools: [
            {
              id: 'fixture.capture',
              version: '1',
              description: 'capture evidence',
              model: { name: 'capture_fixture' },
              inputSchema: { type: 'object' },
              async execute() {
                tools++;
                return { outcome: 'succeeded', content: `word${tools} `.repeat(600) };
              },
            },
          ],
        },
      ],
    }),
  });
  const expectedStoreId = (await store.getMetadata()).storeId;
  const scope = { expectedStoreId, sessionId: 's', subjectId: 'owner' };
  try {
    await runtime.createWorkspace({
      expectedStoreId,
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
      request: {
        kind: 'run.start',
        content: `Check results then summarize. ${'word '.repeat(3100)}`,
      },
    });
    const command = await runtime.waitForCommand('run', { timeoutMs: 10000 });
    const run = await store.getRun((command.receipt as { runId: string }).runId);
    const executions = await store.listExecutions('s');
    const refused = executions.filter(
      (execution) =>
        execution.kind === 'model' &&
        execution.status === 'failed' &&
        (execution.result as { dispatchCommitted?: boolean } | null)?.dispatchCommitted === false,
    );
    expect(run?.reason).toBe('compression_insufficient_space');
    expect(refused.length).toBeGreaterThan(0);
    expect(refused.every((execution) => !execution.authorization?.dispatched)).toBe(true);
    expect(requests).toBe(2);
    expect(tools).toBe(2);
    const expected = {
      executionCount: 2,
      inputTokens: 300,
      outputTokens: 2,
      cachedInputTokens: 240,
      missingInputCount: 0,
      missingOutputCount: 0,
    };
    expect(await store.getSessionTokenUsage(scope)).toEqual(expected);
    expect((await runtime.getSessionState('s')).sessionUsage).toEqual(expected);
    expect((await runtime.getView('s')).sessionUsage).toEqual(expected);
    const measured = executions
      .filter((execution) => execution.kind === 'model' && execution.status === 'succeeded')
      .at(-1)!;
    const selectedEstimate = await runtime.readContextEstimate({
      ...scope,
      executionId: measured.id,
      atTurnEnd: false,
    });
    expect(selectedEstimate.cumulativeUsage).toEqual(expected);
    await runtime.close();
    const cold = await openSqliteStore({ ...profile, mode: 'readonly' });
    try {
      expect((await cold.getSessionState('s')).sessionUsage).toEqual(expected);
      expect(await cold.getSessionTokenUsage(scope)).toEqual(expected);
    } finally {
      await cold.close();
    }
  } finally {
    await runtime.close();
    rmSync(root, { recursive: true, force: true });
  }
}, 20000);

test('cold current estimate uses canonical receipts without rewriting an old historical snapshot', async () => {
  const root = mkdtempSync(join(tmpdir(), 'kite-usage-old-snapshot-'));
  const profile = { dataRoot: join(root, 'data'), profile: 'fixture' };
  let store = await openSqliteStore(profile);
  let requests = 0;
  const model: ModelAdapter = {
    async *stream() {
      requests++;
      yield { type: 'text_delta', text: 'Finished.' };
      yield {
        type: 'finish',
        reason: 'stop',
        usage: { inputTokens: 100, cachedInputTokens: 80, outputTokens: 2 },
      };
    },
  };
  const make = () =>
    createRuntime({
      store,
      artifacts: createArtifactStore({ profile, store }),
      model,
      modelId: 'fixed',
      permissions: { authorize: async () => ({ allowed: true, revision: 'fixture' }) },
    });
  let runtime = make();
  const expectedStoreId = (await store.getMetadata()).storeId;
  const scope = { expectedStoreId, sessionId: 's', subjectId: 'owner' };
  try {
    await runtime.createWorkspace({
      expectedStoreId,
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
      commandId: 'work',
      request: { kind: 'run.start', content: 'Read evidence.' },
    });
    await runtime.waitForCommand('work');
    const modelExecution = (await store.listExecutions('s')).find((e) => e.kind === 'model')!;
    const input = { ...scope, executionId: modelExecution.id };
    const original = await store.readSavedTurnContext({ ...input, atTurnEnd: true });
    expect(original).not.toBeNull();
    if (!original) throw Error('missing original terminal estimate');
    const expected = original.cumulativeUsage;
    expect(expected).toMatchObject({ inputTokens: 100, cachedInputTokens: 80, executionCount: 1 });
    await runtime.close();
    // Synthetic prior-version accounting projection only; original Model usage unchanged.
    const legacyDb = new Database(join(profile.dataRoot, profile.profile, 'core.db'));
    const legacy = {
      ...original,
      cumulativeUsage: {
        executionCount: 2,
        inputTokens: 100,
        outputTokens: 2,
        missingInputCount: 1,
        missingOutputCount: 1,
      },
    };
    legacyDb
      .query('UPDATE turn_context_estimate SET estimate_json=? WHERE execution_id=?')
      .run(JSON.stringify(legacy), input.executionId);
    legacyDb.close();
    store = await openSqliteStore(profile);
    runtime = make();
    expect((await runtime.getSessionState('s')).sessionUsage).toEqual(expected);
    expect(
      (await runtime.readContextEstimate({ ...input, atTurnEnd: false })).cumulativeUsage,
    ).toEqual(expected);
    expect(
      (await runtime.readContextEstimate({ ...input, atTurnEnd: true })).cumulativeUsage,
    ).toEqual(legacy.cumulativeUsage);
    expect(await store.readSavedTurnContext({ ...input, atTurnEnd: true })).toEqual(legacy);
    expect(requests).toBe(1);
  } finally {
    await runtime.close();
    rmSync(root, { recursive: true, force: true });
  }
}, 20000);
