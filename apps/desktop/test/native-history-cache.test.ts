import { expect, test } from 'bun:test';
import type { AgentClient, Message } from '@kite-ai/client';
import { NativeMessageHistoryResume } from '../electron/message-history-resume';
import {
  estimateNativeSnapshotBytes,
  NativeHistoryCache,
  type NativeHistoryReading,
} from '../src/native-history-cache';

const reading = (content = 'cached'): NativeHistoryReading => ({
  messages: [{ id: 'm', content }] as Message[],
  historyStart: 'included',
});

test('Main only resumes from complete observed rows and reconciles removals before restoring read access', async () => {
  const cache = new NativeMessageHistoryResume();
  const kept = { id: 'same', seq: '1' } as Message;
  const before = { id: 'changed', seq: '2', content: 'before' } as Message;
  const after = { ...before, content: 'after' };
  const removed = { id: 'gone', seq: '3' } as Message;
  let partial = false;
  const cursors: string[] = [];
  const client: Pick<AgentClient, 'listMessageChanges'> = {
    listMessageChanges: async (
      _session: string,
      options: { afterCursor: string; upperCursor: string },
    ) => {
      cursors.push(options.afterCursor);
      return {
        ...options,
        storeId: 'store',
        sessionId: _session,
        highWaterSeq: '3',
        nextCursor: options.upperCursor,
        nextAfterSeq: partial ? '2' : null,
        messages: [after],
        removedIds: [removed.id],
      };
    },
  };
  const read = (key: string, cursor: string, upper: string) =>
    cache.read(
      client,
      key,
      'a',
      'store',
      '3',
      { afterCursor: cursor, upperCursor: upper },
      true,
      new AbortController().signal,
    );
  cache.complete('original', '10', '3', [kept, before, removed]);
  expect(await read('other', '10', '11')).toBeUndefined();
  expect(await read('original', '9', '10')).toBeUndefined();
  const resumed = await read('original', '10', '11');
  expect([...resumed!.rows.keys()]).toEqual(['same', 'changed']);
  expect(resumed!.rows.get('same')).toBe(kept);
  expect(resumed!.rows.get('changed')).toEqual(after);
  expect(resumed!.rows.get('changed')).not.toBe(resumed!.page.messages[0]);
  expect(cursors).toEqual(['10']);
  partial = true;
  expect(await read('original', '10', '12')).toBeUndefined();
  cache.advance(
    'original',
    { afterCursor: '10', nextCursor: '12', highWaterSeq: '3', nextAfterSeq: '2' },
    '0',
  );
  cache.hold(resumed!.rows);
  expect(await read('original', '12', '12')).toBeUndefined();
  expect(cursors.at(-1)).toBe('10');
  cache.clear();
  expect(await read('original', '10', '10')).toBeUndefined();
});

test('inactive Native histories transfer ownership, including loaded empty snapshots', () => {
  const cache = new NativeHistoryCache();
  const snapshot = reading();
  const empty = { messages: [], historyStart: 'included' } as const satisfies NativeHistoryReading;
  cache.save('store', 'session', snapshot);
  cache.save('store', 'empty', empty);
  expect(cache.take('store', 'session')).toBe(snapshot);
  expect(cache.take('store', 'session')).toBeUndefined();
  expect(cache.take('store', 'empty')).toBe(empty);
});

test('revisiting the same immutable history estimates its payload only once', () => {
  const cache = new NativeHistoryCache();
  let visits = 0;
  const snapshot = reading();
  Object.defineProperty(snapshot.messages[0]!, 'content', {
    get: () => {
      visits++;
      return 'retained original';
    },
  });
  cache.save('store', 'session', snapshot);
  expect(cache.take('store', 'session')).toBe(snapshot);
  cache.save('store', 'session', snapshot);
  expect(cache.take('store', 'session')).toBe(snapshot);
  expect(visits).toBe(1);
});

test('100 departed Native sessions retain 12 histories and revisits refresh eviction order', () => {
  const cache = new NativeHistoryCache();
  for (let index = 0; index < 100; index++) cache.save('store', String(index), reading());
  for (let index = 0; index < 88; index++)
    expect(cache.take('store', String(index))).toBeUndefined();
  const revisited = cache.take('store', '88')!;
  cache.save('store', '88', revisited);
  cache.save('store', '100', reading());
  expect(cache.take('store', '89')).toBeUndefined();
  expect(cache.take('store', '88')).toBe(revisited);
  for (let index = 90; index <= 100; index++)
    expect(cache.take('store', String(index))).toBeDefined();
});

test('Native byte budgets evict before count limit and oversized replacement drops prior data', () => {
  const cache = new NativeHistoryCache();
  const large = reading('x'.repeat(6 * 1024 * 1024));
  for (let index = 0; index < 6; index++) cache.save('store', String(index), large);
  expect(cache.take('store', '0')).toBeUndefined();
  for (let index = 1; index < 6; index++) expect(cache.take('store', String(index))).toBe(large);
  cache.save('store', 'oversized', reading());
  cache.save('store', 'oversized', reading('x'.repeat(8 * 1024 * 1024)));
  expect(cache.take('store', 'oversized')).toBeUndefined();
});

test('Native cache Store keys cannot collide and removal frees only the named Store', () => {
  const cache = new NativeHistoryCache();
  const one = reading('first');
  const two = reading('second');
  cache.save('a/b', 'c', one);
  cache.save('a', 'b/c', two);
  expect(cache.take('a/b', 'c')).toBe(one);
  expect(cache.take('a', 'b/c')).toBe(two);
  cache.save('a', 'session', one);
  cache.save('b', 'session', two);
  cache.evictStore('a');
  expect(cache.take('a', 'session')).toBeUndefined();
  expect(cache.take('b', 'session')).toBe(two);
  cache.save('b', 'session', two);
  cache.clear();
  expect(cache.take('b', 'session')).toBeUndefined();
});

test('Native snapshot budgets include nested tool arguments and source IDs and stop after the budget', () => {
  const metadata = {
    sourceIds: ['source-id'.repeat(16)],
    modelOutputs: [{ output: { toolCalls: [{ arguments: 'arguments'.repeat(16) }] } }],
  };
  expect(estimateNativeSnapshotBytes(metadata)).toBeGreaterThan(576);
  let visitedTail = false;
  const oversized = {
    content: 'body'.repeat(1024),
    get tail() {
      visitedTail = true;
      return metadata;
    },
  };
  expect(estimateNativeSnapshotBytes(oversized, 256)).toBeGreaterThan(256);
  expect(visitedTail).toBe(false);
});
