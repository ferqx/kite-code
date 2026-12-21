import { expect, test } from 'bun:test';
import { desktopReplyPreviews, replyPreviewRequest } from '../../src/desktop-reply-preview';

const scope = {
  expectedStoreId: 'store',
  sessionId: 'session',
  runId: 'run',
  executionId: 'model',
};
test('a live reader sees only public text from its own execution, without a durable tick', async () => {
  const previews = desktopReplyPreviews();
  const owner = new AbortController();
  const reader = new AbortController();
  const row = previews.open(scope, owner.signal);
  const read = (offset: number) => previews.read({ ...scope, offset }, reader.signal);
  const first = read(0);
  row.update('a');
  row.update('ab');
  expect(await first).toEqual({ kind: 'reply.preview', text: 'ab', done: false });
  for (const field of Object.keys(scope)) {
    expect(await previews.read({ ...scope, [field]: 'other', offset: 0 }, reader.signal)).toEqual({
      kind: 'reply.preview',
      text: '',
      done: true,
    });
  }
  expect(replyPreviewRequest.safeParse({ ...scope, offset: 0, reasoning: true }).success).toBe(
    false,
  );
  const second = read(2);
  row.update('abc');
  expect((await second).text).toBe('c');
  const pending = read(3);
  owner.abort();
  expect((await pending).done).toBe(true);
  row.update('late');
  expect((await read(0)).text).toBe('');
});
test('reader cancellation leaves the producer active and pages never split a Unicode pair', async () => {
  const previews = desktopReplyPreviews();
  const owner = new AbortController();
  const reader = new AbortController();
  const row = previews.open(scope, owner.signal);
  const pending = previews.read({ ...scope, offset: 0 }, reader.signal);
  reader.abort();
  await expect(pending).rejects.toThrow();
  const prefix = 'x'.repeat(16383);
  row.update(`${prefix}🙂tail`);
  const read = (offset: number) => previews.read({ ...scope, offset }, owner.signal);
  expect((await read(0)).text).toBe(prefix);
  expect((await read(prefix.length)).text).toBe('🙂tail');
  row.update('x'.repeat(1048577));
  expect((await read(0)).done).toBe(true);
  row.close();
});
