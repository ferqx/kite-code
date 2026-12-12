import { expect, test } from 'bun:test';
import { join } from 'node:path';
import {
  removeTemporaryDirectory,
  temporaryDirectory,
} from '../../../../../tests/fixtures/test-filesystem';
import { createSqliteReadLane, openSqliteStore } from '../../../src/sqlite';

test('a lost read Worker settles the request on a new verified connection', async () => {
  const directory = temporaryDirectory('kite-reader-exit-');
  const profile = { dataRoot: join(directory, 'data'), profile: 'store' };
  const writer = await openSqliteStore(profile);
  const lane = createSqliteReadLane(profile);
  const original = Worker.prototype.postMessage;
  try {
    const first = await lane.store.getMetadata();
    let terminated = false;
    Worker.prototype.postMessage = function (message, options) {
      if (!terminated && message?.method === 'getMetadata') {
        terminated = true;
        this.terminate();
        return;
      }
      return original.call(this, message, Array.isArray(options) ? { transfer: options } : options);
    };
    expect((await lane.store.getMetadata()).storeId).toBe(first.storeId);
    expect(terminated).toBe(true);
    expect((await lane.store.getMetadata()).storeId).toBe(first.storeId);
    await lane.store.close();
    expect((await writer.getMetadata()).storeId).toBe(first.storeId);
  } finally {
    Worker.prototype.postMessage = original;
    await lane.store.close();
    await writer.close();
    removeTemporaryDirectory(directory);
  }
});

test('a cancelled read frees its waiter promptly and retains any posted slot until ACK', async () => {
  const directory = temporaryDirectory('kite-reader-backpressure-');
  const profile = { dataRoot: join(directory, 'data'), profile: 'store' };
  const writer = await openSqliteStore(profile);
  const lane = createSqliteReadLane(profile);
  const original = Worker.prototype.postMessage;
  const posted = new AbortController();
  const waiting = new AbortController();
  const parked: (() => void)[] = [];
  const requests: Promise<unknown>[] = [];
  let cancelled: Int32Array | undefined;
  const reason = new Error('switched-conversation');
  const read = (signal?: AbortSignal) => {
    const result = lane.store.getChanges({ after: '0', limit: 1 }, signal);
    requests.push(result);
    void result.catch(() => {});
    return result;
  };
  try {
    await lane.warm();
    Worker.prototype.postMessage = function (message, options) {
      const forward = () =>
        original.call(this, message, Array.isArray(options) ? { transfer: options } : options);
      if (message?.method === 'getChanges') {
        cancelled ??= message.cancelled;
        parked.push(forward);
      } else forward();
    };
    const postedRead = read(posted.signal);
    await Bun.sleep(0);
    for (let index = 1; index < 224; index++) read();
    await Bun.sleep(0);
    const waitingRead = read(waiting.signal);
    await Bun.sleep(0);
    for (let index = 1; index < 128; index++) read();
    await Bun.sleep(0);
    await expect(read()).rejects.toMatchObject({ code: 'storage_queue_full' });
    expect(parked).toHaveLength(224);

    waiting.abort(reason);
    await expect(waitingRead).rejects.toBe(reason);
    const replacement = read();
    posted.abort(reason);
    await expect(postedRead).rejects.toBe(reason);
    expect(Atomics.load(cancelled!, 0)).toBe(1);
    await Bun.sleep(0);
    await expect(read()).rejects.toMatchObject({ code: 'storage_queue_full' });
    expect(parked).toHaveLength(224);

    Worker.prototype.postMessage = original;
    for (const forward of parked.splice(0)) forward();
    await expect(replacement).resolves.toMatchObject({ events: [] });
    await Promise.allSettled(requests);
  } finally {
    Worker.prototype.postMessage = original;
    for (const forward of parked) forward();
    await lane.store.close();
    await writer.close();
    removeTemporaryDirectory(directory);
  }
});

test('a cancelled cold read detaches while the shared Worker still opens', async () => {
  const directory = temporaryDirectory('kite-reader-open-cancel-');
  const profile = { dataRoot: join(directory, 'data'), profile: 'store' };
  const writer = await openSqliteStore(profile);
  const lane = createSqliteReadLane(profile);
  const original = Worker.prototype.postMessage;
  const parked = Promise.withResolvers<() => void>();
  const controller = new AbortController();
  const reason = new Error('closed-while-opening-reader');
  let forward: (() => void) | undefined;
  try {
    Worker.prototype.postMessage = function (message, options) {
      const post = () =>
        original.call(this, message, Array.isArray(options) ? { transfer: options } : options);
      if (message?.method === 'open') parked.resolve(post);
      else post();
    };
    const read = lane.store.getMetadata(controller.signal);
    void read.catch(() => {});
    forward = await parked.promise;
    controller.abort(reason);
    await expect(read).rejects.toBe(reason);
    Worker.prototype.postMessage = original;
    forward();
    forward = undefined;
    expect((await lane.store.getMetadata()).storeId).toBe((await writer.getMetadata()).storeId);
  } finally {
    Worker.prototype.postMessage = original;
    forward?.();
    await lane.store.close();
    await writer.close();
    removeTemporaryDirectory(directory);
  }
});
