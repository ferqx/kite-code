import { expect, test } from 'bun:test';
import { decodeNativeRequest } from '../../electron/decode-native-request';
import { NativeCaller } from '../../electron/native-caller';
import type { NativeResult } from '../../src/native-bridge';
import { followReplyPreview, type ReplyPreview } from '../../src/native-reply-preview';
import { client } from '../native-caller/fixture';

const scope: ReplyPreview['scope'] = {
  generation: 1,
  viewSelection: 2,
  historyEpoch: 0,
  expectedStoreId: 'store',
  sessionId: 'session',
  runId: 'run',
  executionId: 'execution',
  messageId: 'message',
};
test('preview requests are scoped and reject unknown channels or invalid offsets', () => {
  const input = { ...scope, method: 'reply.preview', offset: 0 } as const;
  expect(decodeNativeRequest(input)).toEqual(input);
  for (const change of [
    { offset: -1 },
    { offset: 1.5 },
    { viewSelection: 0 },
    { historyEpoch: -1 },
    { messageId: '' },
    { channel: 'reasoning' },
  ]) {
    expect(() => decodeNativeRequest({ ...input, ...change })).toThrow();
  }
});
test('only the addressed row publishes once per frame and a late reply after disposal cannot paint', async () => {
  const pending: ReturnType<typeof Promise.withResolvers<NativeResult>>[] = [];
  const offsets: number[] = [];
  const frames = new Map<number, FrameRequestCallback>();
  const painted: string[] = [];
  const start = () =>
    followReplyPreview(
      {
        scope,
        bridge: {
          request(input) {
            if (input.method !== 'reply.preview') throw Error('unexpected');
            offsets.push(input.offset);
            const reply = Promise.withResolvers<NativeResult>();
            pending.push(reply);
            return reply.promise;
          },
        },
      },
      (text) => painted.push(text),
      {
        requestAnimationFrame(fn) {
          frames.set(1, fn);
          return 1;
        },
        cancelAnimationFrame(id) {
          frames.delete(id);
        },
      },
    );
  const send = async (text: string) => {
    pending.at(-1)!.resolve({ kind: 'reply.preview', text, done: false });
    await Promise.resolve();
  };
  const tick = () => {
    const run = frames.get(1)!;
    frames.clear();
    run(0);
  };
  const stop = start();
  await send('one');
  expect(painted).toEqual([]);
  expect(offsets).toEqual([0]);
  tick();
  await send(' two');
  expect(painted).toEqual(['one']);
  tick();
  expect(offsets).toEqual([0, 3, 7]);
  expect(painted).toEqual(['one', 'one two']);
  stop();
  await send(' late');
  expect(frames.size).toBe(0);
  const close = start();
  await send('different view');
  close();
  expect(frames.size).toBe(0);
  expect(painted).toEqual(['one', 'one two']);
});

test('Main admits the exact observed assistant only and rechecks authority after a pending read', async () => {
  const connection = client();
  Object.assign(connection.serverInfo!, { capabilities: ['model_outputs'] });
  const caller = new NativeCaller(connection, () => {});
  const held = Promise.withResolvers<{ kind: 'reply.preview'; done: boolean; text: string }>();
  let reads = 0;
  Object.assign(caller, {
    readReplyPreview: () => {
      reads++;
      return held.promise;
    },
  });
  try {
    await caller.invoke({ method: 'attach' });
    await caller.invoke({ method: 'select', generation: 1, sessionId: scope.sessionId });
    const input = {
      ...scope,
      method: 'reply.preview',
      offset: 0,
      viewSelection: caller.selection,
      historyEpoch: caller.historyEpoch,
    } as const;
    expect(await caller.invoke(input)).toBeNull();
    caller.observedMessages.set(scope.messageId, {
      id: scope.messageId,
      sessionId: scope.sessionId,
      role: 'assistant',
      seq: '2',
      status: 'incomplete',
      content: 'start',
      runId: scope.runId,
      sourceIds: [scope.executionId],
    });
    for (const change of [
      { messageId: 'sibling' },
      { executionId: 'other' },
      { runId: 'other' },
      { historyEpoch: input.historyEpoch + 1 },
    ]) {
      expect(await caller.invoke({ ...input, ...change })).toBeNull();
    }
    expect(reads).toBe(0);
    const pending = caller.invoke(input);
    await Promise.resolve();
    expect(reads).toBe(1);
    caller.permissionUnavailable = true;
    held.resolve({ kind: 'reply.preview', done: false, text: 'late' });
    expect(await pending).toBeNull();
  } finally {
    await caller.close();
  }
});
