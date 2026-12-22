import { expect, spyOn, test } from 'bun:test';
import { MessageChannel, Worker } from 'node:worker_threads';
import { createModelWorkerPool } from '../../src/desktop-model-pool';

test('concurrent attempts keep independent cancellation, reuse clean ports and expire idle workers', async () => {
  const pool = createModelWorkerPool(
    new URL('../../src/desktop-model-worker.ts', import.meta.url),
    200,
  );
  const threads: Worker[] = [];
  const post = Worker.prototype.postMessage;
  const tracking = spyOn(Worker.prototype, 'postMessage').mockImplementation(function (
    this: Worker,
    message,
    transfer,
  ) {
    if (message?.data?.kind === 'desktop-model-stream') threads.push(this);
    post.call(this, message, transfer);
  });
  const start = () => {
    const { port1, port2 } = new MessageChannel();
    const lease = pool.start({
      kind: 'desktop-model-stream',
      binding: {
        provider: {
          baseURL: 'https://unused.invalid/v1',
          modelId: 'fixture',
          apiKey: 'fixture',
          name: 'openai-compatible',
          protocol: 'chat-completions',
        },
        preset: {},
        transport: { environment: {}, proxy: {} },
      },
      request: { modelId: 'fixture', requestId: 'test', messages: [], tools: [] },
      session: { storeId: 'test', sessionId: 'test' },
      lane: port2,
    });
    const admitted = Promise.withResolvers<void>();
    const frames: string[] = [];
    lease.port.on('message', (msg) => {
      frames.push(msg.kind);
      if (msg.kind === 'ready') admitted.resolve();
    });
    return {
      lease,
      frames,
      ready: admitted.promise,
      async cancel() {
        lease.port.postMessage({ kind: 'cancel' });
        await lease.release(true);
        port1.close();
        expect(frames).toEqual(['ready', 'failure']);
      },
    };
  };
  try {
    const a = start(),
      b = start();
    await Promise.all([a.ready, b.ready]);
    expect(threads[0]).toBe(threads[1]);
    await a.cancel();
    expect(b.frames).toEqual(['ready']);
    const rejected = start();
    await rejected.lease.release(false);
    expect(b.frames).toEqual(['ready']);
    const peers = Array.from({ length: 5 }, start);
    const extra = start();
    await Promise.all([...peers, extra].map((item) => item.ready));
    expect(new Set(threads.slice(0, -1)).size).toBe(1);
    const other = threads.at(-1)!;
    expect(other).not.toBe(threads[0]);
    await threads[0]!.terminate();
    await Promise.all(
      [b, ...peers].map(async ({ lease }) => {
        await lease.done;
        await lease.release(true);
      }),
    );
    expect(extra.frames).toEqual(['ready']);
    const next = start();
    await next.ready;
    expect(threads.at(-1)).toBe(other);
    await next.cancel();
    const expired = Promise.withResolvers<void>();
    other.once('exit', () => expired.resolve());
    await extra.cancel();
    await expired.promise;
    const d = start();
    await d.ready;
    expect(threads.at(-1)).not.toBe(other);
    // Simulate a missing cleanup ACK by keeping one admitted stream at its start gate.
    const stuck = start();
    await stuck.ready;
    const draining = threads.at(-1)!;
    expect(draining).toBe(threads.at(-2)!);
    await expect(stuck.lease.release(true)).rejects.toThrow('model_worker_cleanup_unconfirmed');
    expect(d.frames).toEqual(['ready']);
    const replacement = start();
    await replacement.ready;
    expect(threads.at(-1)).not.toBe(draining);
    const stopped = Promise.withResolvers<void>();
    draining.once('exit', () => stopped.resolve());
    await d.cancel();
    await stopped.promise;
    await replacement.cancel();
  } finally {
    tracking.mockRestore();
    await pool.close();
  }
}, 15000);

test('overlapping streams isolate cancellation, credentials, checkpoints and later attempts', async () => {
  const seen: string[] = [];
  const together = Promise.withResolvers<void>();
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      const name = request.headers.get('authorization')!.slice('Bearer '.length);
      seen.push(name);
      if (seen.length === 2) together.resolve();
      await together.promise;
      const chunk = (content: string) =>
        'data: ' +
        JSON.stringify({
          id: 'chatcmpl-test',
          model: 'fixture',
          created: 1,
          object: 'chat.completion.chunk',
          choices: [
            { index: 0, delta: content ? { content } : {}, finish_reason: content ? null : 'stop' },
          ],
        }) +
        '\n\n';
      return new Response(chunk(name) + chunk('!') + chunk('') + 'data: [DONE]\n\n', {
        headers: { 'Content-Type': 'text/event-stream' },
      });
    },
  });
  const pool = createModelWorkerPool(new URL('../../src/desktop-model-worker.ts', import.meta.url));
  async function run(id: string, cancel = false) {
    const { port1, port2 } = new MessageChannel();
    const checkpoints: string[] = [];
    const lease = pool.start({
      kind: 'desktop-model-stream',
      binding: {
        provider: {
          baseURL: 'http://127.0.0.1:' + server.port + '/v1',
          modelId: 'fixture',
          apiKey: id,
          protocol: 'chat-completions',
          name: 'openai-compatible',
        },
        preset: {},
        transport: { environment: {}, proxy: {} },
      },
      session: { storeId: 'fixture', sessionId: id },
      lane: port2,
      request: {
        modelId: 'fixture',
        requestId: id,
        messages: [{ role: 'user', content: id }],
        tools: [],
      },
    });
    const frames: string[] = [];
    port1.on('message', (message) => {
      checkpoints.push(message.content);
      if (cancel) lease.port.postMessage({ kind: 'cancel' });
      else port1.postMessage({});
    });
    lease.port.on('message', (frame) => {
      frames.push(frame.kind);
      if (frame.kind === 'ready') lease.port.postMessage({ kind: 'start' });
      if (frame.kind === 'event') lease.port.postMessage({ kind: 'applied', id: frame.id });
    });
    try {
      await lease.done;
      await lease.release(true);
      expect(frames.at(-1)).toBe(cancel ? 'failure' : 'end');
      expect(checkpoints).toEqual(cancel ? [id] : [id, id + '!']);
    } finally {
      port1.close();
    }
  }
  try {
    await Promise.all([run('cancel', true), run('peer')]);
    await run('next');
    expect(seen.sort()).toEqual(['cancel', 'next', 'peer']);
  } finally {
    together.resolve();
    await pool.close();
    server.stop(true);
  }
}, 15000);
