import { expect, test } from 'bun:test';
import type { Message } from '@kite-ai/client';
import { prepareAgentMarkdown, prepareNativeHistoryPage } from '../src/native-history-preparation';
import { NativeAgentReadWorkers, NativeReadWorker } from '../src/native-read-worker';

type TextJob = { id: number; text: string };

class TestWorker {
  readonly messages: TextJob[] = [];
  stopped = false;
  onmessage?: ((event: { data: TextJob }) => void) | null;
  onmessageerror?: (() => void) | null;
  onerror?: (() => void) | null;

  postMessage(message: TextJob) {
    this.messages.push(message);
  }

  reply() {
    this.onmessage?.({ data: this.messages.at(-1)! });
  }

  terminate() {
    this.stopped = true;
  }
}

function testWorkers() {
  const workers: TestWorker[] = [];
  const create = () => {
    const worker = new TestWorker();
    workers.push(worker);
    return worker as unknown as Worker;
  };
  return { create, workers };
}

test('cancelling one read terminates only its active computation and keeps unrelated queued work in order', async () => {
  const { create, workers } = testWorkers();
  const queue = new NativeReadWorker<{ text: string }, TextJob>(create);
  const departing = new AbortController();
  const other = new AbortController();
  const begun = queue.run({ text: 'begun' }, departing.signal, 1000).catch((error) => error);
  const sibling = queue.run({ text: 'same scope' }, departing.signal, 1000).catch((error) => error);
  const waiting = queue.run({ text: 'first remaining' }, other.signal, 1000);
  const last = queue.run({ text: 'second remaining' }, other.signal, 1000);
  expect(workers[0]?.messages.map(({ text }) => text)).toEqual(['begun']);
  const late = workers[0]!.onmessage;
  departing.abort(new Error('view changed'));
  expect((await begun).message).toBe('view changed');
  expect((await sibling).message).toBe('view changed');
  expect(workers[0]?.stopped).toBe(true);
  expect(workers[1]?.messages.map(({ text }) => text)).toEqual(['first remaining']);
  late?.({ data: { ...workers[0]!.messages[0]!, text: 'late' } });
  workers[1]!.reply();
  expect(await waiting).toMatchObject({ text: 'first remaining' });
  workers[1]!.reply();
  expect(await last).toMatchObject({ text: 'second remaining' });
  expect(workers).toHaveLength(2);
});

test('a queued cancellation frees its bytes and job slot without recycling the active Worker', async () => {
  const { create, workers } = testWorkers();
  const queue = new NativeReadWorker<{ text: string }, TextJob>(create, 20);
  const pending = new AbortController();
  const active = queue.run({ text: 'one' }, new AbortController().signal, 1000, { bytes: 100 });
  const remove = queue
    .run({ text: 'two' }, pending.signal, 1000, { bytes: 20 })
    .catch((error) => error);
  await expect(
    queue.run({ text: 'too much' }, new AbortController().signal, 1000, { bytes: 1 }),
  ).rejects.toMatchObject({ code: 'native_read_worker_busy' });
  pending.abort(Error('cancel queued'));
  expect(await remove).toMatchObject({ message: 'cancel queued' });
  const next = queue.run({ text: 'three' }, new AbortController().signal, 1000, { bytes: 20 });
  workers[0]!.reply();
  expect(await active).toMatchObject({ text: 'one' });
  workers[0]!.reply();
  expect(await next).toMatchObject({ text: 'three' });
  expect(workers).toHaveLength(1);
  expect(workers[0]?.stopped).toBe(false);
});

test('timeout and a Worker message fault recover the FIFO without replaying either failed work item', async () => {
  const { create, workers } = testWorkers();
  const queue = new NativeReadWorker<{ text: string }, TextJob>(create);
  const signal = new AbortController().signal;
  const held = queue.run({ text: 'timed-out' }, signal, 20).catch((error) => error);
  const fault = queue.run({ text: 'faulty' }, signal, 1000).catch((error) => error);
  const remaining = queue.run({ text: 'still reads' }, signal, 1000);
  expect(await held).toMatchObject({ name: 'TimeoutError' });
  expect(workers[0]?.stopped).toBe(true);
  expect(workers[1]?.messages.map(({ text }) => text)).toEqual(['faulty']);
  workers[1]!.onmessageerror!();
  expect(await fault).toMatchObject({ code: 'native_read_worker_unavailable' });
  expect(workers[1]?.stopped).toBe(true);
  workers[2]!.reply();
  expect(await remaining).toMatchObject({ text: 'still reads' });
});

test('each Store and Session owns a queue and only two inactive Workers stay warm', async () => {
  const { create, workers } = testWorkers();
  const pool = new NativeAgentReadWorkers<{ text: string }, TextJob>(create);
  const signal = new AbortController().signal;
  const first = { storeId: 's', sessionId: 'one' };
  const second = { storeId: 's', sessionId: 'two' };
  const differentStore = { storeId: 'different-store', sessionId: 'one' };
  expect(pool.warm(first)).toBe(true);
  expect(pool.warm(second)).toBe(true);
  const started = pool.run(first, { text: 'busy' }, signal, 1000);
  expect(pool.warm(differentStore)).toBe(true);
  expect(workers).toHaveLength(3);
  expect(workers.every((worker) => !worker.stopped)).toBe(true);
  workers[0]!.reply();
  await started;
  expect(workers.map(({ stopped }) => stopped)).toEqual([false, true, false]);
  expect(pool.warm(first)).toBe(true);
  expect(workers).toHaveLength(3);
});

type PresentationJob = TextJob & { kind: 'history' | 'markdown'; messages?: readonly Message[] };

class PresentationWorker {
  static instances: PresentationWorker[] = [];
  readonly messages: PresentationJob[] = [];
  stopped = false;
  onmessage?: (event: { data: unknown }) => void;
  onerror?: () => void;

  constructor() {
    PresentationWorker.instances.push(this);
  }

  postMessage(input: PresentationJob) {
    this.messages.push(input);
  }

  reply() {
    const { id, text, kind } = this.messages.at(-1)!;
    this.onmessage?.({
      data:
        kind === 'history'
          ? { id, result: { rows: [], markdown: [] } }
          : { id, text, tree: { type: 'root', children: [] } },
    });
  }

  terminate() {
    this.stopped = true;
  }
}

test('distinct display bodies and history from the same Agent finish independently', async () => {
  const original = globalThis.Worker;
  globalThis.Worker = PresentationWorker as unknown as typeof Worker;
  PresentationWorker.instances.length = 0;
  const read = new AbortController();
  try {
    const scope = { storeId: 'presentation-test', sessionId: 'mixed-work' };
    const bodyA = prepareAgentMarkdown(scope, 'table for A', read.signal);
    const page = prepareNativeHistoryPage(
      scope,
      [{ id: 'older', content: 'old' } as Message],
      read.signal,
    );
    const bodyB = prepareAgentMarkdown(scope, 'link for B', read.signal);
    const worker = PresentationWorker.instances[0]!;
    expect(worker.messages.map(({ kind }) => kind)).toEqual(['markdown']);
    worker.reply();
    await bodyA;
    expect(worker.messages.map(({ kind }) => kind)).toEqual(['markdown', 'history']);
    worker.reply();
    await page;
    expect(worker.messages.map(({ kind }) => kind)).toEqual(['markdown', 'history', 'markdown']);
    worker.reply();
    expect(await bodyB).toEqual({ type: 'root', children: [] });
    expect(PresentationWorker.instances).toHaveLength(1);
  } finally {
    read.abort();
    globalThis.Worker = original;
  }
});

test('parent and child presentation jobs use separate Workers and cancel independently', async () => {
  const original = globalThis.Worker;
  globalThis.Worker = PresentationWorker as unknown as typeof Worker;
  const workers = PresentationWorker.instances;
  workers.length = 0;
  const parentRead = new AbortController();
  const childRead = new AbortController();
  try {
    const parent = { storeId: 'presentation-test', sessionId: 'parent' };
    const child = { storeId: parent.storeId, sessionId: 'child' };
    const held = prepareAgentMarkdown(parent, 'held parent', parentRead.signal).catch(
      (error: unknown) => error,
    );
    const ready = prepareAgentMarkdown(child, 'first child', childRead.signal);
    expect(workers).toHaveLength(2);
    expect(workers[0]?.messages[0]?.text).toBe('held parent');
    expect(workers[1]?.messages[0]?.text).toBe('first child');
    workers[1]!.reply();
    expect(await ready).toEqual({ type: 'root', children: [] });
    const next = prepareAgentMarkdown(child, 'next child', childRead.signal);
    parentRead.abort(new Error('parent retired'));
    expect(await held).toMatchObject({ message: 'parent retired' });
    expect(workers[0]?.stopped).toBe(true);
    expect(workers[1]?.stopped).toBe(false);
    expect(workers).toHaveLength(2);
    workers[1]!.reply();
    expect(await next).toEqual({ type: 'root', children: [] });
  } finally {
    parentRead.abort();
    childRead.abort();
    globalThis.Worker = original;
  }
});
