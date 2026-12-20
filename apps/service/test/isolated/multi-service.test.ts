import { expect, jest, mock, spyOn, test } from 'bun:test';
import { appendFileSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { AgentError, createRuntime } from '@kite-ai/agent';
import { defineExtension } from '@kite-ai/agent/extensions';
import { openSqliteStore, resolveProfile } from '@kite-ai/agent/sqlite';
import { createFixedModel, type ModelAdapter, type ModelEvent } from '@kite-ai/ai';
import { startService } from '../../src';
import { createEventFeed } from '../../src/event-feed';
import { createEventWatermark } from '../../src/event-watermark';

async function assertBusinessInput(
  runtime: ReturnType<typeof createRuntime>,
  commandId: string,
  content: string,
) {
  const command = (await runtime.getCommand(commandId))!;
  const receipt = command.receipt as { runId: string };
  expect(command).toMatchObject({
    id: commandId,
    status: 'applied',
    request: { kind: 'run.start', content },
  });
  expect(receipt.runId).toBeString();
  expect(receipt).not.toHaveProperty('businessCommandId');
  expect(receipt).not.toHaveProperty('humanInputCommandId');
  const run = (await runtime.getRun(receipt.runId))!;
  expect(run).toMatchObject({
    originCommandId: commandId,
    rootWorkCommandId: commandId,
  });
  const view = await runtime.getView('session');
  const model = view.executions.find((item) => item.kind === 'model' && item.runId === run.id)!;
  expect(model).toBeDefined();
  const input = await runtime.readModelInput({
    expectedStoreId: command.originStoreId,
    sessionId: 'session',
    subjectId: 'owner',
    executionId: model.id,
  });
  expect(input.confirmation).toBe('succeeded');
  const source = input.request.messages.find((message) => message.sourceIds?.includes(commandId));
  expect(source).toMatchObject({ content, sourceIds: [commandId] });
  return run;
}

function barrier() {
  let release!: () => void;
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { waiting, release };
}
const finish: ModelEvent = {
  type: 'finish',
  reason: 'stop',
  usage: { inputTokens: 1, outputTokens: 1 },
};
const toolResponse: ModelEvent[] = [
  { type: 'tool_call', id: 'count', name: 'fixture.count', arguments: '{}' },
  { ...finish, reason: 'tool_calls' },
];

async function pair(gate: 'model' | 'permission' = 'model', modelGateAt = 1) {
  const root = mkdtempSync(join(tmpdir(), 'kite-http-pair-'));
  const dataRoot = join(root, 'data');
  // Effects deliberately live outside the recoverable profile.
  const ledger = join(root, 'external-effects.jsonl');
  const entered = barrier();
  const proceed = barrier();
  const observedAbort = barrier();
  const waitAtGate = async (signal: AbortSignal) => {
    entered.release();
    await new Promise<void>((resolve, reject) => {
      const abort = () => {
        observedAbort.release();
        reject(signal.reason);
      };
      signal.addEventListener('abort', abort, { once: true });
      void proceed.waiting.then(() => {
        signal.removeEventListener('abort', abort);
        resolve();
      });
      if (signal.aborted) abort();
    });
  };
  const first = createFixedModel([toolResponse, [finish], toolResponse, [finish]]);
  const second = createFixedModel([toolResponse, [finish], toolResponse, [finish]]);
  let firstRequest = true;
  let modelRequests = 0;
  const gated: ModelAdapter = {
    async *stream(request, options) {
      if (gate === 'model' && ++modelRequests === modelGateAt) {
        firstRequest = false;
        await waitAtGate(options.signal);
      }
      yield* first.stream(request, options);
    },
  };
  const extension = defineExtension({
    id: 'fixture.pair',
    version: '1',
    apiMajor: 1,
    tools: [
      {
        id: 'fixture.count',
        version: '1',
        description: 'External effect counter',
        inputSchema: { type: 'object' },
        async execute(_input, context) {
          appendFileSync(ledger, `${JSON.stringify({ executionId: context.executionId })}\n`);
          return { outcome: 'succeeded', content: 'counted' };
        },
      },
    ],
  });
  const storeA = await openSqliteStore({ dataRoot, profile: 'disposable' });
  const storeB = await openSqliteStore({ dataRoot, profile: 'disposable' });
  const runtimeA = createRuntime({
    store: storeA,
    model: gated,
    modelId: 'fixed',
    instanceId: 'service-a',
    extensions: [extension],
    permissions: {
      async authorize(request) {
        if (firstRequest && gate === 'permission' && request.definitionId === 'fixture.count') {
          firstRequest = false;
          await waitAtGate(request.signal);
        }
        return { allowed: true, revision: '1' };
      },
    },
  });
  const runtimeB = createRuntime({
    store: storeB,
    model: second,
    modelId: 'fixed',
    instanceId: 'service-b',
    extensions: [extension],
    permissions: {
      async authorize() {
        return { allowed: true, revision: '1' };
      },
    },
  });
  const profile = {
    dataRoot: realpathSync(dataRoot),
    name: 'disposable',
    accessKey: resolveProfile({ dataRoot, profile: 'disposable' }).profileAccessKey,
  };
  const serviceA = await startService({
    runtime: runtimeA,
    profile,
    buildId: 'pair',
    subjectId: 'owner',
  });
  const serviceB = await startService({
    runtime: runtimeB,
    profile,
    buildId: 'pair',
    subjectId: 'owner',
  });
  const metadata = await storeA.getMetadata();
  const request = (service: typeof serviceA, path: string, init?: RequestInit) =>
    fetch(service.endpoint + path, {
      ...init,
      headers: { authorization: `Bearer ${service.bootstrap.token}`, ...init?.headers },
    });
  const post = (service: typeof serviceA, path: string, body: unknown) =>
    request(service, path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  expect(
    (
      await post(serviceA, '/v1/workspaces', {
        expectedStoreId: metadata.storeId,
        id: 'workspace',
        rootUri: pathToFileURL(root).href,
        name: 'Disposable',
      })
    ).status,
  ).toBe(201);
  expect(
    (
      await post(serviceA, '/v1/sessions', {
        expectedStoreId: metadata.storeId,
        commandId: 'create',
        sessionId: 'session',
        workspaceId: 'workspace',
        title: 'Pair',
      })
    ).status,
  ).toBe(201);
  return {
    storeA,
    storeB,
    runtimeA,
    runtimeB,
    serviceA,
    serviceB,
    metadata,
    entered,
    proceed,
    observedAbort,
    first,
    second,
    request,
    post,
    ledger,
    async close() {
      proceed.release();
      await Promise.all([serviceA.close(), serviceB.close()]);
      rmSync(root, { recursive: true, force: true });
    },
  };
}

async function ready(reader: ReadableStreamDefaultReader<Uint8Array>) {
  let text = '';
  const timer = setTimeout(() => {
    void reader.cancel('test deadline');
  }, 5000);
  try {
    while (!text.includes('event: ready')) {
      const chunk = await reader.read();
      if (chunk.done) throw new Error('Stream closed before ready');
      text += new TextDecoder().decode(chunk.value);
    }
  } finally {
    clearTimeout(timer);
  }
}

test('a local write wakes every backed-off stream on the next timer turn', async () => {
  jest.useFakeTimers();
  const controller = new AbortController();
  let cursor = '1';
  const read = mock(async () => ({
    storeId: 'store',
    formatMajor: 1,
    replayFloor: '0',
    lastChangeCursor: cursor,
    engine: { version: 'fixture', sourceId: 'fixture' },
  }));
  const watermark = createEventWatermark(read, () => false);
  try {
    for (const interval of [25, 25, 50, 100, 200]) {
      const head = watermark.next(controller.signal);
      jest.advanceTimersByTime(interval);
      expect((await head)?.lastChangeCursor).toBe('1');
    }
    const pending = [watermark.next(controller.signal), watermark.next(controller.signal)];
    jest.advanceTimersByTime(100);
    expect(read).toHaveBeenCalledTimes(5);
    cursor = '2';
    watermark.wake();
    watermark.wake();
    jest.advanceTimersByTime(1);
    expect((await Promise.all(pending)).map((head) => head?.lastChangeCursor)).toEqual(['2', '2']);
    expect(read).toHaveBeenCalledTimes(6);
  } finally {
    controller.abort();
    jest.useRealTimers();
  }
});

test('the last closed stream cancels its shared watermark read', async () => {
  jest.useFakeTimers();
  const first = new AbortController();
  const second = new AbortController();
  const readSignal = Promise.withResolvers<AbortSignal>();
  const watermark = createEventWatermark(
    async (signal) => {
      readSignal.resolve(signal);
      return new Promise<never>((_, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      });
    },
    () => false,
  );
  try {
    const firstWait = watermark.next(first.signal);
    const secondWait = watermark.next(second.signal);
    jest.advanceTimersByTime(25);
    const signal = await readSignal.promise;
    first.abort();
    expect(await firstWait).toBeUndefined();
    expect(signal.aborted).toBe(false);
    second.abort();
    expect(await secondWait).toBeUndefined();
    expect(signal.aborted).toBe(true);
  } finally {
    first.abort();
    second.abort();
    jest.useRealTimers();
  }
});

test('committed SSE batches preserve scope, recover gaps and enforce the replay floor', async () => {
  const metadata = {
    storeId: 'store',
    formatMajor: 1,
    replayFloor: '0',
    lastChangeCursor: '0',
    engine: { version: 'fixture', sourceId: 'fixture' },
  };
  const change = (cursor: string, sessionId: string | null = 'selected') => ({
    cursor,
    sessionId,
    objectId: 'message',
    revision: cursor,
    type: 'message.updated',
    payload: null,
  });
  const getNotifications = mock(async ({ after }: { after: string }) =>
    after === '0'
      ? { metadata, events: [] }
      : { metadata: { ...metadata, lastChangeCursor: '5' }, events: [change('4'), change('5')] },
  );
  const getMetadata = mock(async () => metadata);
  const feed = createEventFeed({ getNotifications, getMetadata }, () => false);
  try {
    const response = await feed.response(
      new Request('http://127.0.0.1/v1/events?storeId=store&sessionId=selected'),
      () => {},
    );
    const reader = response.body!.getReader();
    const frame = async () => new TextDecoder().decode((await reader.read()).value);
    expect(await frame()).toContain('event: ready');
    const packet = { storeId: 'store', replayFloor: '0' };
    feed.publish({ ...packet, events: [change('1'), change('2', 'other'), change('3', null)] });
    expect(await frame()).toContain('id: 1\nevent: change');
    expect(await frame()).toContain('id: 3\nevent: checkpoint');
    expect(getNotifications).toHaveBeenCalledTimes(1);
    expect(getMetadata).not.toHaveBeenCalled();
    feed.publish({ ...packet, events: [change('5')] });
    expect(await frame()).toContain('id: 4\nevent: change');
    expect(await frame()).toContain('id: 5\nevent: change');
    expect(getNotifications.mock.calls[1]![0]).toMatchObject({
      after: '3',
      sessionIds: ['selected'],
    });
    feed.publish({ ...packet, replayFloor: '6', events: [change('6')] });
    expect(await frame()).toContain('cursor_expired');
  } finally {
    await feed.close();
  }
});

test('disconnect and feed close cancel even an SSE read awaiting its baseline', async () => {
  const inputs: AbortSignal[] = [];
  const feed = createEventFeed(
    {
      async getNotifications(_input, signal) {
        inputs.push(signal!);
        return new Promise<never>((_, reject) => {
          signal!.addEventListener('abort', () => reject(signal!.reason), { once: true });
        });
      },
      async getMetadata() {
        throw new Error('unexpected metadata read');
      },
    },
    () => false,
  );
  const url = 'http://127.0.0.1/v1/events?storeId=store';
  const disconnected = new AbortController();
  const reason = new Error('disconnected before SSE response');
  const opening = feed.response(new Request(url, { signal: disconnected.signal }), () => {});
  const shutdown = feed.response(new Request(url), () => {});
  void shutdown.catch(() => {});
  disconnected.abort(reason);
  expect(inputs.map((signal) => signal.aborted)).toEqual([true, false]);
  await expect(opening).rejects.toBe(reason);
  await feed.close();
  await expect(shutdown).rejects.toMatchObject({ code: 'service_draining' });
  expect(inputs.map((signal) => signal.aborted)).toEqual([true, true]);
  await expect(feed.response(new Request(url), () => {})).rejects.toMatchObject({
    code: 'service_draining',
  });
  expect(inputs).toHaveLength(2);
});

test('a saturated SSE read closes at the last applied cursor without requesting a reset', async () => {
  const metadata = {
    storeId: 'store',
    formatMajor: 1,
    replayFloor: '0',
    lastChangeCursor: '0',
    engine: { version: 'fixture', sourceId: 'fixture' },
  };
  const feed = createEventFeed(
    {
      async getNotifications() {
        return { metadata, events: [] };
      },
      async getMetadata() {
        throw new AgentError('storage_queue_full');
      },
    },
    () => false,
  );
  const response = await feed.response(
    new Request('http://127.0.0.1/v1/events?storeId=store'),
    () => {},
  );
  const text = await response.text();
  await feed.close();
  expect(text).toContain('event: ready');
  expect(text).not.toContain('event: reset');
});

test('idle streams share a watermark and resume scoped replay after a peer writes', async () => {
  const data = await pair();
  const pages = spyOn(data.runtimeB, 'getChanges');
  const watermarks = spyOn(data.runtimeB, 'getEventWatermark');
  const readers: ReadableStreamDefaultReader<Uint8Array>[] = [];
  try {
    const head = (await data.storeB.getMetadata()).lastChangeCursor;
    for (const scope of ['', '&sessionId=other', '', '&sessionId=other']) {
      const response = await data.request(
        data.serviceB,
        `/v1/events?storeId=${data.metadata.storeId}&after=${head}${scope}`,
        { signal: AbortSignal.timeout(5000) },
      );
      const reader = response.body!.getReader();
      readers.push(reader);
      await ready(reader);
    }
    await Bun.sleep(750);
    expect(pages).toHaveBeenCalledTimes(4);
    expect(watermarks.mock.calls.length).toBeGreaterThan(0);
    expect(watermarks.mock.calls.length).toBeLessThan(20);
    await data.storeA.createSession({
      expectedStoreId: data.metadata.storeId,
      subjectId: 'owner',
      commandId: 'create-peer',
      sessionId: 'peer',
      workspaceId: 'workspace',
      title: 'Peer',
    });
    const latest = (await data.storeA.getMetadata()).lastChangeCursor;
    for (const [index, reader] of readers.entries()) {
      const next = new TextDecoder().decode((await reader.read()).value);
      expect(next).toContain(index % 2 ? 'event: checkpoint' : 'event: change');
      expect(next).toContain(`id: ${latest}\n`);
      if (index) await reader.cancel();
    }
    await Bun.sleep(750);
    const local = data.post(data.serviceB, '/v1/sessions/session/commands', {
      expectedStoreId: data.metadata.storeId,
      commandId: 'local-work',
      kind: 'run.start',
      content: 'local',
    });
    const firstChange = new TextDecoder().decode((await readers[0]!.read()).value);
    expect(firstChange).toContain('event: change');
    expect(firstChange).toContain('local-work');
    expect((await local).status).toBe(202);
    await readers[0]!.cancel();
    await Bun.sleep(300);
    const settled = watermarks.mock.calls.length;
    await Bun.sleep(300);
    expect(watermarks.mock.calls.length).toBe(settled);
  } finally {
    await Promise.allSettled(readers.map((reader) => reader.cancel()));
    pages.mockRestore();
    watermarks.mockRestore();
    await data.close();
  }
});

test('two real Services retain the waiting owner and consume another host accepted command exactly once', async () => {
  // The independent B intent may retire A's undispatched Tools. Hold A's next
  // Model after its first real effect, preserving both effects and the owner wait.
  const data = await pair('model', 2);
  const timings: Record<string, number> = {};
  const command = (id: string) => ({
    expectedStoreId: data.metadata.storeId,
    commandId: id,
    kind: 'run.start',
    content: id === 'second' ? 'New task: second' : id,
  });
  try {
    let start = performance.now();
    expect(
      (await data.post(data.serviceA, '/v1/sessions/session/commands', command('first'))).status,
    ).toBe(202);
    timings.firstHttpAcceptanceMs = performance.now() - start;
    await data.entered.waiting;
    expect(readFileSync(data.ledger, 'utf8').trim().split('\n')).toHaveLength(1);
    const owner = (await data.storeA.getView('session')).session;
    expect(owner.ownerInstanceId).toBe('service-a');
    start = performance.now();
    expect(
      (await data.post(data.serviceB, '/v1/sessions/session/commands', command('second'))).status,
    ).toBe(202);
    timings.secondHttpAcceptanceMs = performance.now() - start;
    // Repeated real HTTP and Worker roundtrips provide an explicit waiting phase,
    // without using elapsed sleeps as proof that ownership cannot be stolen.
    start = performance.now();
    for (let index = 0; index < 12; index++) {
      const current = (await data.storeB.getView('session')).session;
      expect(current.ownerInstanceId).toBe(owner.ownerInstanceId);
      expect(current.ownerGeneration).toBe(owner.ownerGeneration);
      expect((await data.request(data.serviceB, '/v1/commands/second')).status).toBe(200);
    }
    timings.ownerWaitingReadRoundtripsMs = performance.now() - start;
    expect(data.second.requests).toHaveLength(0);
    expect((await data.storeB.getCommand('second'))!.status).toBe('accepted');
    start = performance.now();
    await data.storeB.getChanges({ after: '0', limit: 100 });
    timings.workerAndSqlChangeReadMs = performance.now() - start;
    start = performance.now();
    data.proceed.release();
    await data.runtimeA.waitForCommand('first');
    await data.runtimeB.waitForCommand('second', { timeoutMs: 3000 });
    timings.gateReleaseToBothTerminalMs = performance.now() - start;
    expect(await assertBusinessInput(data.runtimeB, 'second', 'New task: second')).toMatchObject({
      status: 'completed',
    });
    const view = await data.storeB.getView('session');
    expect(view.runs).toHaveLength(2);
    expect(view.runs.every((run) => run.status === 'completed')).toBe(true);
    expect(view.executions.filter((execution) => execution.kind === 'tool')).toHaveLength(2);
    const effects = readFileSync(data.ledger, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    expect(effects).toHaveLength(2);
    expect(new Set(effects.map((effect) => effect.executionId)).size).toBe(2);
    console.info('W14-A pair measurements', JSON.stringify(timings));
  } finally {
    await data.close();
  }
}, 15_000);

async function within<T>(promise: Promise<T>, milliseconds: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(
          () => reject(new Error('Controlled event deadline exceeded')),
          milliseconds,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

test.each([
  'model',
  'permission',
] as const)('a different Service cancels the live owner at the %s barrier without stealing ownership', async (gate) => {
  const data = await pair(gate);
  try {
    expect(
      (
        await data.post(data.serviceA, '/v1/sessions/session/commands', {
          expectedStoreId: data.metadata.storeId,
          commandId: 'cancel-work',
          kind: 'run.start',
          content: 'gated',
        })
      ).status,
    ).toBe(202);
    await data.entered.waiting;
    const owner = (await data.storeA.getView('session')).session;
    const cancel = {
      expectedStoreId: data.metadata.storeId,
      commandId: 'cancel-from-b',
      kind: 'command.cancel',
      targetCommandId: 'cancel-work',
    };
    const started = performance.now();
    expect(
      (await within(data.post(data.serviceB, '/v1/sessions/session/commands', cancel), 1000))
        .status,
    ).toBe(202);
    const acceptanceMs = performance.now() - started;
    expect((await data.storeB.getCommand('cancel-work'))!.cancelRequestedAt).not.toBeNull();
    const current = (await data.storeB.getView('session')).session;
    expect(current.ownerGeneration).toBe(owner.ownerGeneration);
    expect(data.second.requests).toHaveLength(0);
    await within(data.observedAbort.waiting, 1000);
    await data.runtimeB.waitForCommand('cancel-work', { timeoutMs: 1000 });
    expect((await data.storeB.getView('session')).runs[0]!.status).toBe('cancelled');
    const acceptanceToObservedAbortAndTerminalMs = performance.now() - started - acceptanceMs;
    expect(
      (
        await data.post(data.serviceB, '/v1/sessions/session/commands', {
          expectedStoreId: data.metadata.storeId,
          commandId: 'after-cancel',
          kind: 'run.start',
          content: 'New task: later',
        })
      ).status,
    ).toBe(202);
    expect((await data.post(data.serviceB, '/v1/sessions/session/commands', cancel)).status).toBe(
      202,
    );
    await data.runtimeB.waitForCommand('after-cancel', { timeoutMs: 1000 });
    expect(
      await assertBusinessInput(data.runtimeB, 'after-cancel', 'New task: later'),
    ).toMatchObject({ status: 'completed' });
    expect(readFileSync(data.ledger, 'utf8').trim().split('\n')).toHaveLength(1);
    console.info(
      'W14-A cross-host cancellation measurements',
      JSON.stringify({ acceptanceMs, acceptanceToObservedAbortAndTerminalMs, gate }),
    );
  } finally {
    await data.close();
  }
}, 15_000);

test('an already accepted command advances on the surviving Service after its owner host closes', async () => {
  const data = await pair();
  try {
    expect(
      (
        await data.post(data.serviceA, '/v1/sessions/session/commands', {
          expectedStoreId: data.metadata.storeId,
          commandId: 'closing-owner',
          kind: 'run.start',
          content: 'gated',
        })
      ).status,
    ).toBe(202);
    await data.entered.waiting;
    expect(
      (
        await data.post(data.serviceB, '/v1/sessions/session/commands', {
          expectedStoreId: data.metadata.storeId,
          commandId: 'surviving-work',
          kind: 'run.start',
          content: 'New task: pending',
        })
      ).status,
    ).toBe(202);
    expect((await data.storeB.getCommand('surviving-work'))!.status).toBe('accepted');
    expect(data.second.requests).toHaveLength(0);
    await data.serviceA.close();
    await data.runtimeB.waitForCommand('surviving-work', { timeoutMs: 1000 });
    expect(
      await assertBusinessInput(data.runtimeB, 'surviving-work', 'New task: pending'),
    ).toMatchObject({ status: 'completed' });
    expect(readFileSync(data.ledger, 'utf8').trim().split('\n')).toHaveLength(1);
  } finally {
    await data.close();
  }
}, 15_000);

test('subscription switching and an unread replay remain local while the owner is gated', async () => {
  const data = await pair();
  const timings: Record<string, number> = {};
  let slowReader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  try {
    expect(
      (
        await data.post(data.serviceA, '/v1/sessions/session/commands', {
          expectedStoreId: data.metadata.storeId,
          commandId: 'stream-work',
          kind: 'run.start',
          content: 'stream work',
        })
      ).status,
    ).toBe(202);
    await data.entered.waiting;
    const cursor = (await data.storeB.getMetadata()).lastChangeCursor;
    const base = `/v1/events?storeId=${data.metadata.storeId}`;
    const slow = await data.request(data.serviceB, `${base}&after=0`);
    // Intentionally consume nothing until the execution has completed.
    slowReader = slow.body!.getReader();
    const start = performance.now();
    for (let index = 0; index < 16; index++) {
      const response = await data.request(
        index % 2 ? data.serviceA : data.serviceB,
        `${base}&after=${cursor}&sessionId=${index % 2 ? 'session' : 'unrelated'}`,
      );
      const reader = response.body!.getReader();
      await ready(reader);
      await reader.cancel();
      expect((await data.storeB.getView('session')).session.ownerInstanceId).toBe('service-a');
    }
    timings.subscriptionReadyConsumeAndDisconnectMs = performance.now() - start;
    expect(data.second.requests).toHaveLength(0);
    const release = performance.now();
    data.proceed.release();
    await data.runtimeA.waitForCommand('stream-work');
    timings.gateReleaseToTerminalMs = performance.now() - release;
    expect((await data.storeB.getView('session')).runs[0]!.status).toBe('completed');
    expect(readFileSync(data.ledger, 'utf8').trim().split('\n')).toHaveLength(1);
    const consume = performance.now();
    await ready(slowReader);
    timings.delayedReplayFirstReadyConsumeMs = performance.now() - consume;
    console.info('W14-A subscription measurements', JSON.stringify(timings));
  } finally {
    await slowReader?.cancel();
    await data.close();
  }
}, 15_000);

test('a bounded notification window resets stale SSE without moving the durable history floor', async () => {
  const metadata = {
    storeId: 'store',
    formatMajor: 1,
    replayFloor: '5',
    lastChangeCursor: '9007199254741999',
    engine: { version: 'fixture', sourceId: 'fixture' },
  };
  const feed = createEventFeed(
    {
      async getNotifications() {
        return { metadata: { ...metadata }, events: [] };
      },
      async getMetadata() {
        return { ...metadata };
      },
    },
    () => false,
    256 * 1024,
    10n,
  );
  const url = 'http://127.0.0.1/v1/events?storeId=store&after=';
  let refusal: unknown;
  try {
    await feed.response(new Request(`${url}9007199254741988`), () => {});
  } catch (error) {
    refusal = error;
  }
  expect(refusal).toMatchObject({ status: 410, code: 'cursor_expired' });
  const response = await feed.response(new Request(`${url}9007199254741989`), () => {});
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  try {
    let body = '';
    while (!body.includes('event: checkpoint')) {
      const next = await reader.read();
      if (next.done) throw Error('expected ready and checkpoint frames');
      body += decoder.decode(next.value);
    }
    expect(body).toContain('"replayFloor":"9007199254741989"');
    metadata.lastChangeCursor = '9007199254742010';
    feed.wake();
    let rest = '';
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      rest += decoder.decode(next.value);
    }
    expect(rest).toContain('event: reset');
    expect(rest).toContain('"code":"cursor_expired"');
    expect(rest).not.toContain('event: checkpoint');
    expect(metadata.replayFloor).toBe('5');
  } finally {
    await reader.cancel();
    await feed.close();
  }
}, 8000);

test.each([
  false,
  true,
])('desktop Store worker delivers a live SSE change without replay, then reconnects from SQLite (lean %p)', async (lean) => {
  const dataRoot = realpathSync(mkdtempSync(join(tmpdir(), 'kite-live-store-')));
  const store = await openSqliteStore({
    dataRoot: join(dataRoot, 'data'),
    profile: 'test',
    compactDesktopHistory: true,
    ...(lean ? { leanHistory: true as const } : {}),
  });
  const read = mock((input: Parameters<typeof store.getChanges>[0]) => store.getChanges(input));
  // Freeze polling at the baseline so only the worker notification can deliver live data.
  let baseline = await store.getMetadata();
  const feed = createEventFeed(
    { getNotifications: read, getMetadata: async () => baseline },
    () => false,
  );
  try {
    const expectedStoreId = (await store.getMetadata()).storeId;
    await store.createWorkspace({
      expectedStoreId,
      id: 'w',
      name: 'isolated',
      rootUri: pathToFileURL(dataRoot).href,
    });
    baseline = await store.getMetadata();
    const after = baseline.lastChangeCursor;
    const connect = async () => {
      const response = await feed.response(
        new Request('http://localhost/v1/events?storeId=' + expectedStoreId + '&after=' + after),
        () => {},
      );
      const reader = response.body!.getReader();
      const frame = async () => new TextDecoder().decode((await reader.read()).value);
      expect(await frame()).toContain('event: ready');
      return { reader, frame };
    };
    const first = await connect();
    await store.createSession({
      expectedStoreId,
      workspaceId: 'w',
      sessionId: 'session',
      subjectId: 'actor',
      commandId: 'create',
      title: 'private fixture',
    });
    const live = await first.frame();
    expect(live).toContain('session.created');
    expect(live).not.toContain('private fixture');
    expect(read).toHaveBeenCalledTimes(1);
    await first.reader.cancel();
    const retry = await connect();
    expect(await retry.frame()).toBe(live);
    expect(read).toHaveBeenCalledTimes(2);
    await retry.reader.cancel();
  } finally {
    await feed.close();
    await store.close();
    rmSync(dataRoot, { recursive: true, force: true });
  }
});
