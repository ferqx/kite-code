import { expect, test } from 'bun:test';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { AgentError, createRuntime } from '@kite-ai/agent';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import { createClient } from '@kite-ai/client';
import {
  removeTemporaryDirectory,
  temporaryDirectory,
} from '../../../../tests/fixtures/test-filesystem';
import { startService } from '../../src';

test('session state reports scoped actual receipts independently of an unavailable terminal forecast', async () => {
  const root = temporaryDirectory('kite-session-usage-');
  const profile = { dataRoot: join(root, 'data'), profile: 'test' };
  const store = await openSqliteStore(profile);
  const expectedStoreId = (await store.getMetadata()).storeId;
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let calls = 0;
  const runtime = createRuntime({
    store,
    modelId: 'fixture',
    deferTurnContext: true,
    permissions: { authorize: async () => ({ allowed: true, revision: 'owned' }) },
    model: {
      async *stream() {
        const attempt = ++calls;
        if (attempt === 2) {
          entered.resolve();
          await release.promise;
        }
        if (attempt === 5) throw new AgentError('fixture_missing_provider_usage');
        if (attempt === 4) {
          yield {
            type: 'usage',
            usage: { inputTokens: 400, cachedInputTokens: 320, outputTokens: 10 },
          };
          throw new AgentError('fixture_terminal_failure');
        }
        yield { type: 'text_delta', text: 'Finished.' };
        yield {
          type: 'finish',
          reason: 'stop',
          usage: { inputTokens: 100 * attempt, cachedInputTokens: 80 * attempt, outputTokens: 10 },
        };
      },
    },
  });
  const scope = (sessionId: string) => ({ expectedStoreId, sessionId, subjectId: 'owner' });
  const empty = { executionCount: 0, missingInputCount: 0, missingOutputCount: 0 };
  let service: Awaited<ReturnType<typeof startService>> | undefined;
  const submit = (sessionId: string, commandId: string) =>
    runtime.submitCommand({
      ...scope(sessionId),
      commandId,
      request: { kind: 'run.start', content: commandId },
    });
  try {
    await runtime.createWorkspace({
      expectedStoreId,
      id: 'w',
      name: 'w',
      rootUri: pathToFileURL(root).href,
    });
    for (const id of ['s', 'sibling']) {
      await runtime.createSession({
        ...scope(id),
        commandId: `create-${id}`,
        workspaceId: 'w',
        title: id,
      });
    }
    const target = { dataRoot: profile.dataRoot, name: profile.profile, accessKey: 'fixture' };
    service = await startService({
      runtime,
      profile: target,
      buildId: 'session-usage',
      subjectId: 'owner',
    });
    const client = createClient({
      endpoint: service.endpoint,
      token: service.bootstrap.token,
      expected: { profile: target, apiMajor: 1, requiredCapabilities: ['session_state'] },
    });
    await client.connect();
    expect((await client.getSessionState('s')).sessionUsage).toEqual(empty);
    await submit('s', 'first');
    await runtime.waitForCommand('first');
    const first = await client.getSessionState('s');
    const expectedFirst = {
      executionCount: 1,
      inputTokens: 100,
      cachedInputTokens: 80,
      outputTokens: 10,
      missingInputCount: 0,
      missingOutputCount: 0,
    };
    expect(first.sessionUsage).toEqual(expectedFirst);
    expect((await client.getView('s')).sessionUsage).toEqual(expectedFirst);
    const original = first.executions.find((e) => e.kind === 'model')!;
    const estimate = await client.getContextEstimate('s', {
      storeId: expectedStoreId,
      executionId: original.id,
      atTurnEnd: 'true',
    });
    expect(estimate.cumulativeUsage).toEqual(expectedFirst);
    await runtime.forkSession({
      expectedStoreId,
      sourceSessionId: 's',
      expectedContextSelectionId: first.session.contextSelectionId,
      newSessionId: 'fork',
      commandId: 'fork-command',
      subjectId: 'owner',
      title: 'fork',
    });
    expect((await client.getSessionState('fork')).sessionUsage).toEqual(empty);
    expect((await client.getSessionState('sibling')).sessionUsage).toEqual(empty);
    await submit('s', 'second');
    await Promise.race([
      entered.promise,
      runtime.waitForCommand('second', { signal: AbortSignal.timeout(5000) }).then(() => {
        throw Error('expected pending model execution');
      }),
    ]);
    const active = await client.getSessionState('s');
    const pending = active.executions.find((e) => e.kind === 'model' && e.id !== original.id)!;
    expect(['dispatching', 'running']).toContain(pending.status);
    await expect(
      client.getContextEstimate('s', {
        storeId: expectedStoreId,
        executionId: pending.id,
        atTurnEnd: 'true',
      }),
    ).rejects.toThrow();
    expect(active.sessionUsage).toEqual(expectedFirst);
    expect((await client.getSessionState('s')).sessionUsage).toEqual(expectedFirst);
    release.resolve();
    await runtime.waitForCommand('second');
    const second = await client.getSessionState('s');
    const expectedSecond = {
      ...expectedFirst,
      executionCount: 2,
      inputTokens: 300,
      cachedInputTokens: 240,
      outputTokens: 20,
    };
    expect(second.sessionUsage).toEqual(expectedSecond);
    await submit('sibling', 'sibling-work');
    await runtime.waitForCommand('sibling-work');
    expect((await client.getSessionState('sibling')).sessionUsage?.inputTokens).toBe(300);
    expect((await client.getSessionState('s')).sessionUsage).toEqual(expectedSecond);
    expect((await client.getSessionState('fork')).sessionUsage).toEqual(empty);
    await submit('s', 'failed-with-receipt');
    await runtime.waitForCommand('failed-with-receipt');
    const failed = await client.getSessionState('s');
    expect(failed.runs.at(-1)?.status).toBe('failed');
    expect(failed.sessionUsage).toEqual({
      ...expectedSecond,
      executionCount: 3,
      inputTokens: 700,
      cachedInputTokens: 560,
      outputTokens: 30,
    });
    await submit('s', 'failed-without-receipt');
    await runtime.waitForCommand('failed-without-receipt');
    const partial = {
      executionCount: 4,
      inputTokens: 700,
      outputTokens: 30,
      missingInputCount: 1,
      missingOutputCount: 1,
      reportedCache: {
        inputTokens: 700,
        cachedInputTokens: 560,
        executionCount: 3,
        missingCount: 1,
      },
    };
    expect((await client.getSessionState('s')).sessionUsage).toEqual(partial);
    expect((await client.getView('s')).sessionUsage).toEqual(partial);
    expect((await client.getSessionState('fork')).sessionUsage).toEqual(empty);
    expect(calls).toBe(5);
  } finally {
    release.resolve();
    await service?.close();
    await runtime.close();
    removeTemporaryDirectory(root);
  }
}, 20000);
