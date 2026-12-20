import { expect, test } from 'bun:test';
import { checkpointModelStream, ModelOutputWriter } from '../../../src/model-output';

const scope = { executionId: 'e', sessionId: 's', subjectId: 'user', storeId: 'store' };
function writer(checkpoint: () => Promise<void>) {
  const chunks: string[] = [];
  const output = new ModelOutputWriter(
    scope,
    async (node) => {
      chunks.push((node as { delta: { text: string } }).delta.text);
      return {
        ...scope,
        id: String(chunks.length),
        scope: { kind: 'execution', id: 'e' },
        hash: '0'.repeat(64),
        size: '1',
        mediaType: 'application/vnd.kite.model-output+json',
      };
    },
    checkpoint,
  );
  return { chunks, output };
}

test('a paused stream checkpoints its last burst before the next token and serializes later writes', async () => {
  const idle = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const saved = Promise.withResolvers<void>();
  let count = 0;
  const { output, chunks } = writer(async () => {
    if (++count === 2) {
      idle.resolve();
      await saved.promise;
    }
  });
  async function* source() {
    yield 'first';
    yield 'one';
    await Bun.sleep(2);
    yield 'two';
    await resume.promise;
    yield 'last';
  }
  const consume = (async () => {
    for await (const text of checkpointModelStream(
      source(),
      () => output,
      new AbortController().signal,
      new AbortController(),
    )) {
      await output.delta('text', text);
    }
    await output.flush();
  })();
  await idle.promise;
  expect(chunks).toEqual(['first', 'onetwo']);
  resume.resolve();
  await Bun.sleep(5);
  expect(chunks).toEqual(['first', 'onetwo']);
  saved.resolve();
  await consume;
  expect(chunks).toEqual(['first', 'onetwo', 'last']);
  expect(output.descriptor()?.contentBytes).toBe('15');
});

test('aborted output does not start another checkpoint for the pending suffix', async () => {
  const { output, chunks } = writer(async () => {});
  const owner = new AbortController();
  async function* source() {
    yield 'first';
    yield 'tail';
    owner.abort();
    await Bun.sleep(10);
  }
  const consume = async () => {
    for await (const text of checkpointModelStream(
      source(),
      () => output,
      owner.signal,
      new AbortController(),
    )) {
      await output.delta('reasoning', text);
    }
  };
  await expect(consume()).rejects.toThrow();
  expect(chunks).toEqual(['first']);
});

test('continuous tiny fragments share checkpoints even without an idle gap', async () => {
  const { output, chunks } = writer(async () => {});
  await output.delta('text', 'first');
  for (let i = 0; i < 65; i++) await output.delta('text', '雪');
  expect(chunks).toEqual(['first', '雪'.repeat(32), '雪'.repeat(32)]);
  await output.flush();
  expect(chunks.at(-1)).toBe('雪');
});

test('idle checkpoint failure interrupts a pending provider read without replay', async () => {
  const stop = new AbortController();
  let writes = 0;
  const { output, chunks } = writer(async () => {
    if (++writes === 2) throw new Error('checkpoint failed');
  });
  async function* source() {
    yield 'first';
    yield 'tail';
    await new Promise<void>((resolve) => stop.signal.addEventListener('abort', () => resolve()));
  }
  const consume = async () => {
    for await (const text of checkpointModelStream(source(), () => output, stop.signal, stop)) {
      await output.delta('text', text);
    }
  };
  await expect(consume()).rejects.toThrow('checkpoint failed');
  await output.flush();
  expect(chunks).toEqual(['first', 'tail']);
});
