import { expect, test } from 'bun:test';
import type { AgentClient, Message } from '@kite-ai/client';
import { NativeMessageHistoryResume } from '../electron/message-history-resume';
import { NativeCaller } from '../electron/native-caller';
import { decodeNativeEvent, type NativeEvent } from '../src/native-bridge';
import {
  estimateNativeSnapshotBytes,
  NativeHistoryCache,
  type NativeHistoryReading,
} from '../src/native-history-cache';
import { client as connectionFixture } from './native-caller/fixture';
import { sessionChange } from './native-change.fixture';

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

test('a fresh original selection confirms only the exact saved history before reconciliation finishes', async () => {
  const connection = connectionFixture();
  connection.serverInfo!.capabilities.push(
    'session_state',
    'message_changes',
    'conversation_window',
    'session_reconciliation',
  );
  const hold = Promise.withResolvers<void>();
  const checked = Promise.withResolvers<void>();
  connection.reconcileSessionState = async (id, options) => {
    const view = { ...(await connection.getView(id)), snapshotCursor: '7' };
    options?.onOriginalView?.(view);
    await hold.promise;
    return view;
  };
  const events: NativeEvent[] = [];
  const caller = new NativeCaller(connection, (event) => {
    if (event.kind === 'history.checked') {
      events.push(event);
      checked.resolve();
    }
  });
  try {
    await caller.invoke({ method: 'attach' });
    const key = JSON.stringify([caller.generation, 'store', 'w', 's', caller.historyEpoch, true]);
    caller.historyResume.complete(key, '7', '0', []);
    const result = caller.invoke({
      method: 'select',
      generation: 1,
      activationId: 3,
      sessionId: 's',
    });
    await Promise.race([checked.promise, Bun.sleep(300)]);
    expect(events).toHaveLength(1);
    const event = events[0]!;
    expect(decodeNativeEvent(event)).toMatchObject({
      kind: 'history.checked',
      activationId: 3,
      sessionId: 's',
      cursor: '7',
      contextSelectionId: 'selection',
      upperSeq: '0',
    });
    expect(decodeNativeEvent({ ...event, activationId: 0 })).toBeUndefined();
    expect(decodeNativeEvent({ ...event, upperSeq: 'invalid' })).toBeUndefined();
    expect(caller.observedMessages.size).toBe(0);
    hold.resolve();
    await result;
  } finally {
    hold.resolve();
    await caller.close();
  }
});

test('cache display verification rejects same-sequence edits, deletions, partial reads and cancellation', async () => {
  const cache = new NativeMessageHistoryResume();
  cache.complete('key', '7', '2', []);
  const controller = new AbortController();
  const check = (
    patch: Partial<Awaited<ReturnType<AgentClient['listMessageChanges']>>>,
    upperSeq = '2',
  ) =>
    cache.unchangedCursor(
      {
        async listMessageChanges() {
          return {
            sessionId: 's',
            storeId: 'store',
            afterCursor: '7',
            upperCursor: '9',
            nextCursor: '9',
            highWaterSeq: '2',
            nextAfterSeq: null,
            messages: [],
            removedIds: [],
            ...patch,
          };
        },
      },
      'key',
      'store',
      's',
      upperSeq,
      '9',
      controller.signal,
    );
  expect(await check({})).toBe('7');
  expect(await check({}, '3')).toBeUndefined();
  expect(await check({ messages: reading('new').messages })).toBeUndefined();
  expect(await check({ removedIds: ['m'] })).toBeUndefined();
  expect(await check({ nextCursor: '8' })).toBeUndefined();
  expect(await check({ nextAfterSeq: '1' })).toBeUndefined();
  const late = check({});
  controller.abort();
  expect(await late).toBeUndefined();
});

test('watch only departed history, revoke once on background edits and retire on disconnect', async () => {
  const connection = connectionFixture();
  connection.serverInfo!.capabilities.push('session_state', 'message_changes');
  const ready = Promise.withResolvers<void>();
  let observe!: Parameters<AgentClient['observe']>[0];
  connection.observe = async (options) => {
    observe = options;
    await options.onReady?.({ storeId: 'store', replayFloor: '0', highWaterCursor: '1' });
    ready.resolve();
    await new Promise<void>((resolve) =>
      options.signal!.addEventListener('abort', () => resolve(), { once: true }),
    );
  };
  Object.assign(connection, { getSessionState: connection.getView.bind(connection) });
  const retired: string[] = [];
  const caller = new NativeCaller(connection, (event) => {
    if (event.kind === 'history.invalidated' && decodeNativeEvent(event))
      retired.push(event.sessionId);
  });
  const select = (sessionId: string) =>
    caller.invoke({ method: 'select', generation: 1, sessionId });
  try {
    await caller.invoke({ method: 'attach' });
    await ready.promise;
    await select('a');
    expect(caller.state().selection?.historyTracked).toBe(true);
    await select('b');
    await select('c');
    const update = (sessionId: string, cursor: string) =>
      observe.onChange({ ...sessionChange(sessionId, cursor), type: 'message.updated' });
    await update('other', '2');
    expect(retired).toEqual([]);
    await update('a', '3');
    await update('a', '4');
    expect(retired).toEqual(['a']);
    await observe.onReset?.('cursor_expired');
    expect(retired).toContain('b');
    expect(caller.state().selection?.historyTracked).toBeFalsy();
  } finally {
    await caller.close();
  }
});
