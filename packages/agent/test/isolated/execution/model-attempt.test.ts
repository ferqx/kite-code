import { expect, test } from 'bun:test';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  type ModelAdapter,
  ModelAttemptError,
  ModelRequestFormatError,
  ModelRequestLimitError,
  ModelRequestPreparationError,
} from '@kite-ai/ai';
import {
  matchesRetryPredecessor,
  readModelRetry,
  retryFromModelRecord,
  waitForModelRetry,
} from '../../../src/model-attempt';
import { openAgentLoopThread } from '../../../src/run-loop-thread';
import { createRuntime, type RuntimeOptions } from '../../../src/runtime';
import { openSqliteStore } from '../../../src/sqlite';
import { AgentError } from '../../../src/storage/types';

test('cold recovery keeps the recorded failure and recognizes only its exact retry predecessor', () => {
  for (const reason of [
    'connection_failed',
    'provider_unavailable',
    'stream_incomplete',
  ] as const) {
    const previous = {
      id: 'first',
      status: 'failed',
      result: { incomplete: true, code: `MODEL_ATTEMPT_RETRYABLE_FAILURE:${reason}` },
      decisionSource: { kind: 'model_request' },
    };
    const retry = retryFromModelRecord(previous, 1)!;
    expect(retry).toEqual({ previousExecutionId: 'first', attempt: 2, maxAttempts: null, reason });
    expect(matchesRetryPredecessor(retry, previous)).toBe(true);
    expect(matchesRetryPredecessor({ ...retry, attempt: 3 }, previous)).toBe(false);
    expect(matchesRetryPredecessor(retry, { ...previous, status: 'cancelled' })).toBe(false);
    expect(matchesRetryPredecessor(retry, { ...previous, id: 'elsewhere' })).toBe(false);
    expect(readModelRetry({ ...retry, maxAttempts: 1 }, 'next')).toBeUndefined();
    expect(
      readModelRetry({ ...retry, attempt: Number.MAX_SAFE_INTEGER + 1 }, 'next'),
    ).toBeUndefined();
    expect(readModelRetry({ ...retry }, 'first')).toBeUndefined();
    expect(
      retryFromModelRecord(
        { ...previous, result: { incomplete: true, code: 'native_search_outcome_unknown' } },
        1,
      ),
    ).toBeUndefined();
  }
});

test('a verified owner loss keeps its predecessor without inventing a Provider failure', () => {
  const running = { id: 'first', status: 'running', decisionSource: null, result: null };
  const retry = retryFromModelRecord(running, 1)!;
  expect(retry).toEqual({ previousExecutionId: 'first', attempt: 2, maxAttempts: null });
  const interrupted = {
    ...running,
    status: 'failed',
    result: { code: 'model_attempt_interrupted', incomplete: true },
  };
  expect(matchesRetryPredecessor(retry, interrupted)).toBe(true);
  expect(matchesRetryPredecessor({ ...retry, reason: 'stream_incomplete' }, interrupted)).toBe(
    false,
  );
});

async function fixture(
  model: ModelAdapter,
  options: Pick<RuntimeOptions, 'openRunLoop' | 'openModelStream'> = {},
) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-model-attempt-')));
  const store = await openSqliteStore({ dataRoot: join(root, 'data'), profile: 'test' });
  const expectedStoreId = (await store.getMetadata()).storeId;
  let effects = 0,
    authorizations = 0;
  const authorizationExecutions: string[] = [];
  const runtime = createRuntime({
    store,
    model,
    ...options,
    permissions: {
      async authorize(request) {
        authorizations++;
        authorizationExecutions.push(request.executionId);
        return { allowed: true, revision: 'actual' };
      },
    },
    extensions: [
      {
        id: 'test',
        version: '1',
        apiMajor: 1,
        tools: [
          {
            id: 'effect',
            version: '1',
            description: 'Count an actual test-owned local effect',
            inputSchema: { type: 'object' },
            async execute() {
              effects++;
              return { outcome: 'succeeded', content: 'actual' };
            },
          },
        ],
      },
    ],
  });
  const input = { expectedStoreId, sessionId: 'session', subjectId: 'owner' };
  await runtime.createWorkspace({
    expectedStoreId,
    id: 'workspace',
    rootUri: pathToFileURL(root).href,
    name: 'test',
  });
  await runtime.createSession({
    ...input,
    commandId: 'create',
    workspaceId: 'workspace',
    title: 'test',
  });
  return {
    store,
    runtime,
    input,
    get effects() {
      return effects;
    },
    get authorizations() {
      return authorizations;
    },
    authorizationExecutions,
    async close() {
      await runtime.close();
      await store.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

for (const end of ['failed', 'cancelled'] as const) {
  test(`a desktop stream keeps its last local text after handoff and ${end}`, async () => {
    const reachedTail = Promise.withResolvers<string>();
    const f = await fixture(
      {
        stream() {
          throw new Error('Unexpected local Provider request');
        },
      },
      {
        openRunLoop: openAgentLoopThread,
        async openModelStream(_model, _request, lane, signal) {
          let writesInline = true;
          return {
            writesInline: () => writesInline,
            events: {
              async *[Symbol.asyncIterator]() {
                const { expectedStoreId, owner, executionId, runId, sessionId } = lane;
                await f.store.persistModelPartial({
                  expectedStoreId,
                  owner,
                  executionId,
                  admittedLane: { runId, sessionId },
                  content: 'Worker prefix.',
                  firstOutput: 'content',
                });
                yield { type: 'text_delta', text: 'Worker prefix.' };
                writesInline = false;
                yield { type: 'text_delta', text: ' First local checkpoint.' };
                yield { type: 'text_delta', text: ' Local tail.' };
                if (end === 'failed') throw new AgentError('controlled_provider_failure');
                await new Promise<void>((_resolve, reject) => {
                  signal.addEventListener('abort', () => reject(signal.reason), { once: true });
                  reachedTail.resolve(runId);
                  if (signal.aborted) reject(signal.reason);
                });
              },
            },
          };
        },
      },
    );
    try {
      await f.runtime.submitCommand({
        ...f.input,
        commandId: 'work',
        request: { kind: 'run.start', content: 'Observe the interrupted output.' },
      });
      if (end === 'cancelled') {
        const runId = await reachedTail.promise;
        await f.runtime.cancelRun({ ...f.input, commandId: 'stop', runId });
      }
      await f.runtime.waitForCommand('work');
      const models = (await f.store.listExecutions(f.input.sessionId)).filter(
        ({ kind }) => kind === 'model',
      );
      expect(models).toHaveLength(1);
      expect(models[0]).toMatchObject({ status: end });
      const read = await f.store.getModelOutputSnapshot({ ...f.input, executionId: models[0]!.id });
      expect(read).toMatchObject({
        complete: false,
        content: 'Worker prefix. First local checkpoint. Local tail.',
      });
    } finally {
      await f.close();
    }
  });
}

test.each([
  'construct',
  'serialize',
  'decode',
] as const)('local %s failure settles once with the exact reason', async (stage) => {
  const failure = new ModelRequestPreparationError(stage);
  let calls = 0;
  const f = await fixture({
    stream() {
      calls++;
      throw failure;
    },
  });
  try {
    await f.runtime.submitCommand({
      ...f.input,
      commandId: 'local',
      request: { kind: 'run.start', content: 'local failure' },
    });
    await f.runtime.waitForCommand('local', { timeoutMs: 2000 });
    const view = await f.runtime.getView('session');
    expect(calls).toBe(1);
    expect(view.runs[0]).toMatchObject({ status: 'failed', reason: failure.code, isActive: false });
    expect(view.executions.filter((x) => x.kind === 'model')).toMatchObject([
      { status: 'failed', result: { code: failure.code } },
    ]);
  } finally {
    await f.close();
  }
});

test('a rejected identity fallback ends the run without a network retry', async () => {
  const f = await fixture({
    stream() {
      throw new ModelRequestFormatError();
    },
  });
  try {
    await f.runtime.submitCommand({
      ...f.input,
      commandId: 'format',
      request: { kind: 'run.start', content: 'request format' },
    });
    await f.runtime.waitForCommand('format', { timeoutMs: 2000 });
    const view = await f.runtime.getView('session');
    expect(view.runs[0]).toMatchObject({
      status: 'failed',
      reason: 'model_request_format_rejected',
    });
    expect(view.executions.filter((e) => e.kind === 'model')).toMatchObject([
      { status: 'failed', result: { code: 'model_request_format_rejected' } },
    ]);
  } finally {
    await f.close();
  }
});
test('an explicit 413 without an image window preserves the Run reason and does not resend', async () => {
  let attempts = 0;
  const f = await fixture({
    async *stream(request) {
      attempts++;
      expect(request.messages.every((message) => !message.images?.length)).toBe(true);
      throw new ModelRequestLimitError();
    },
  });
  try {
    await f.runtime.submitCommand({
      ...f.input,
      commandId: 'oversized',
      request: { kind: 'run.start', content: 'an ordinary text task' },
    });
    await f.runtime.waitForCommand('oversized');
    const view = await f.runtime.getView('session');
    expect(attempts).toBe(1);
    expect(f.effects).toBe(0);
    expect(view.runs[0]).toMatchObject({
      status: 'failed',
      reason: 'model_request_body_too_large',
      isActive: false,
    });
    const models = view.executions.filter((execution) => execution.kind === 'model');
    expect(models).toHaveLength(1);
    expect(models[0]).toMatchObject({
      status: 'failed',
      result: { code: 'model_request_body_too_large' },
    });
  } finally {
    await f.close();
  }
});

test('each safe transport attempt is a separate failed/successful execution with exact predecessor and no partial tool effect', async () => {
  let attempts = 0;
  const f = await fixture({
    async *stream() {
      attempts++;
      if (attempts === 1) {
        yield { type: 'text_delta', text: 'Original partial' };
        yield { type: 'tool_call', id: 'discarded', name: 'effect', arguments: '{}' };
        throw new ModelAttemptError('stream_incomplete');
      }
      yield { type: 'text_delta', text: 'Recovered' };
      yield { type: 'finish', reason: 'stop', usage: { inputTokens: 1, outputTokens: 1 } };
    },
  });
  try {
    await f.runtime.submitCommand({
      ...f.input,
      commandId: 'work',
      request: { kind: 'run.start', content: 'do work' },
    });
    await f.runtime.waitForCommand('work');
    const view = await f.runtime.getView('session');
    const models = view.executions.filter((e) => e.kind === 'model');
    expect(attempts).toBe(2);
    expect(f.effects).toBe(0);
    expect(f.authorizations).toBe(4);
    for (const model of models)
      expect(f.authorizationExecutions.filter((id) => id === model.id)).toHaveLength(2);
    expect(models.map((e) => e.status)).toEqual(['failed', 'succeeded']);
    expect(models[0]!.result).toMatchObject({
      content: 'Original partial',
      incomplete: true,
      code: 'MODEL_ATTEMPT_RETRYABLE_FAILURE:stream_incomplete',
    });
    expect(models[1]!.decisionSource).toMatchObject({
      retry: {
        previousExecutionId: models[0]!.id,
        attempt: 2,
        maxAttempts: null,
        reason: 'stream_incomplete',
      },
    });
    expect(view.runs[0]!.status).toBe('completed');
  } finally {
    await f.close();
  }
}, 12_000);

test('the fifth reconnection can succeed in the same Run and a new task starts its own request', async () => {
  let attempts = 0;
  const f = await fixture({
    async *stream() {
      attempts++;
      if (attempts <= 5) throw new ModelAttemptError('provider_unavailable');
      yield { type: 'text_delta', text: 'New user reply' };
      yield { type: 'finish', reason: 'stop', usage: { inputTokens: 1, outputTokens: 1 } };
    },
  });
  try {
    await f.runtime.submitCommand({
      ...f.input,
      commandId: 'work',
      request: { kind: 'run.start', content: 'fail' },
    });
    await f.runtime.waitForCommand('work', { timeoutMs: 35_000 });
    const first = await f.runtime.getView('session');
    expect(attempts).toBe(6);
    expect(
      first.executions.filter((e) => e.kind === 'model' && e.status === 'failed'),
    ).toHaveLength(5);
    expect(first.runs[0]!.status).toBe('completed');
    expect(first.runs).toHaveLength(1);
    expect(first.executions.at(-1)!.decisionSource).toMatchObject({
      retry: { attempt: 6, maxAttempts: null },
    });
    await f.runtime.submitCommand({
      ...f.input,
      commandId: 'followup',
      request: { kind: 'run.start', content: 'New task: new work' },
    });
    const followup = await f.runtime.waitForCommand('followup');
    const receipt = followup.receipt as { runId: string };
    const business = await f.runtime.getCommand(followup.id);
    expect(business?.receipt).toMatchObject({ runId: receipt.runId });
    expect(business?.id).toBe(followup.id);
    expect(receipt).not.toHaveProperty('businessCommandId');
    expect(attempts).toBe(7);
    expect(
      (await f.runtime.getView('session')).runs.find((r) => r.id === receipt.runId),
    ).toMatchObject({
      status: 'completed',
      originCommandId: business!.id,
      rootWorkCommandId: 'followup',
    });
  } finally {
    await f.close();
  }
}, 40_000);

test('stopping in the fixed retry interval preserves earlier failures without a third request', async () => {
  let attempts = 0;
  let recovered = false;
  const f = await fixture({
    async *stream() {
      attempts++;
      if (!recovered) {
        yield { type: 'text_delta', text: 'Original partial' };
        yield { type: 'tool_call', id: `discarded-${attempts}`, name: 'effect', arguments: '{}' };
        throw new ModelAttemptError('connection_failed', 'connection_timeout');
      }
      yield { type: 'text_delta', text: 'New explicit task' };
      yield { type: 'finish', reason: 'stop', usage: { inputTokens: 1, outputTokens: 1 } };
    },
  });
  try {
    await f.runtime.submitCommand({
      ...f.input,
      commandId: 'work',
      request: { kind: 'run.start', content: 'fail' },
    });
    const deadline = Date.now() + 8_000;
    let waiting = await f.runtime.getView('session');
    while (
      waiting.executions.filter(({ kind, status }) => kind === 'model' && status === 'failed')
        .length < 2
    ) {
      if (Date.now() >= deadline) throw Error('fixture_retry_wait_deadline');
      await Bun.sleep(10);
      waiting = await f.runtime.getView('session');
    }
    expect(waiting.runs[0]!.isActive).toBe(true);
    expect(attempts).toBe(2);
    await f.runtime.cancelRun({ ...f.input, commandId: 'stop-retry', runId: waiting.runs[0]!.id });
    await f.runtime.waitForCommand('work');
    const view = await f.runtime.getView('session');
    expect(attempts).toBe(2);
    expect(f.effects).toBe(0);
    expect(view.runs[0]).toMatchObject({ status: 'cancelled', isActive: false });
    const models = view.executions.filter((execution) => execution.kind === 'model');
    expect(models).toHaveLength(2);
    expect(models.every((execution) => execution.status === 'failed')).toBe(true);
    expect(models[1]!.decisionSource).toMatchObject({
      retry: { attempt: 2, maxAttempts: null, previousExecutionId: models[0]!.id },
    });
    expect(models[1]!.result).toMatchObject({
      incomplete: true,
      content: 'Original partial',
      modelFailure: { detail: 'connection_timeout' },
    });
    const original = (await f.store.getRun(view.runs[0]!.id))!;
    const session = (await f.store.getSession('session'))!;
    const resumeError = await f.runtime
      .resumeRun({
        ...f.input,
        runId: original.id,
        commandId: 'resume-stopped',
        expectedOwnerGeneration: session.ownerGeneration,
      })
      .catch((error) => error);
    expect(['owner_changed', 'run_not_active']).toContain(resumeError.code);
    expect(attempts).toBe(2);
    recovered = true;
    await f.runtime.submitCommand({
      ...f.input,
      commandId: 'new-work',
      request: { kind: 'run.start', content: 'New explicit task' },
    });
    await f.runtime.waitForCommand('new-work');
    expect(attempts).toBe(3);
    const after = await f.runtime.getView('session');
    expect(after.runs.find((run) => run.id === view.runs[0]!.id)?.status).toBe('cancelled');
    expect(after.runs.some((run) => run.status === 'completed')).toBe(true);
  } finally {
    await f.close();
  }
}, 12_000);

test('unclassified model failure is retained and never retried', async () => {
  let attempts = 0;
  const f = await fixture({
    async *stream() {
      attempts++;
      yield { type: 'text_delta', text: 'Original failure prefix' };
      throw new Error('invalid_model_tool_call');
    },
  });
  try {
    await f.runtime.submitCommand({
      ...f.input,
      commandId: 'work',
      request: { kind: 'run.start', content: 'invalid' },
    });
    await f.runtime.waitForCommand('work');
    expect(attempts).toBe(1);
    expect((await f.runtime.getView('session')).runs[0]!.status).toBe('failed');
  } finally {
    await f.close();
  }
});

test('retry backoff observes cancellation before the next Provider attempt', async () => {
  const controller = new AbortController();
  const wait = waitForModelRetry(7, controller.signal);
  controller.abort(new Error('cancel actual retry'));
  await expect(wait).rejects.toThrow('cancel actual retry');
});
