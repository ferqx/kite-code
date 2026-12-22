// Electron in Node mode, with the staged @kite-ai/service directory as the argument.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { MessageChannel, Worker } from 'node:worker_threads';

assert.equal(process.platform, 'win32');
assert.ok(process.versions.electron);
const entry = pathToFileURL(resolve(process.argv[2], 'desktop-model-worker.js'));
const { createModelWorkerPool } = await import(new URL('./desktop-model-pool.js', entry).href);
const pool = createModelWorkerPool(entry);
const workers = new Set();
const post = Worker.prototype.postMessage;
Worker.prototype.postMessage = function (message, ...args) {
  if (message?.data?.kind === 'desktop-model-stream') workers.add(this);
  return post.call(this, message, ...args);
};
const calls = [];
const server = createServer((req, res) => {
  req.resume();
  const id = req.headers.authorization.slice(7);
  calls.push(id);
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  const chunk = (text) =>
    'data: ' +
    JSON.stringify({
      id: 'chatcmpl-test',
      model: 'fixture',
      created: 1,
      object: 'chat.completion.chunk',
      choices: [
        { index: 0, delta: text ? { content: text } : {}, finish_reason: text ? null : 'stop' },
      ],
    }) +
    '\n\n';
  if (id === 'blocked') res.write(chunk('x').repeat(300));
  else if (id === 'lost') res.write(chunk('received'));
  else res.end(chunk(id) + chunk('') + 'data: [DONE]\n\n');
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const watchdog = setTimeout(() => {
  throw Error('model_pool_probe_timeout');
}, 60000);
function stream(id) {
  const { port1, port2 } = new MessageChannel();
  const lease = pool.start({
    kind: 'desktop-model-stream',
    binding: {
      provider: {
        baseURL: 'http://127.0.0.1:' + server.address().port + '/v1',
        apiKey: id,
        modelId: 'fixture',
        name: 'openai-compatible',
        protocol: 'chat-completions',
      },
      preset: {},
      transport: { environment: {}, proxy: {} },
    },
    request: {
      modelId: 'fixture',
      requestId: id,
      messages: [{ role: 'user', content: id }],
      tools: [],
    },
    session: { storeId: 'test', sessionId: id },
    lane: port2,
  });
  const gate = Promise.withResolvers();
  let count = 0,
    text = '',
    last = '';
  port1.on('message', () => port1.postMessage({}));
  lease.port.on('message', (frame) => {
    last = frame.kind;
    if (frame.kind === 'ready') lease.port.postMessage({ kind: 'start' });
    if (frame.kind !== 'event') return;
    if (frame.event.type === 'text_delta') text += frame.event.text;
    count++;
    if (id !== 'blocked') lease.port.postMessage({ kind: 'applied', id: frame.id });
    if ((id === 'blocked' && count === 256) || (id === 'lost' && text)) gate.resolve();
  });
  return {
    gate: gate.promise,
    cancel: () => lease.port.postMessage({ kind: 'cancel' }),
    async result() {
      await lease.done;
      await lease.release(true);
      port1.close();
      return { text, last, count };
    },
  };
}
try {
  const blocked = stream('blocked');
  await blocked.gate;
  const peer = await stream('peer').result();
  assert.equal(peer.text, 'peer');
  assert.equal(peer.last, 'end');
  assert.equal(workers.size, 1);
  blocked.cancel();
  const cancelled = await blocked.result();
  assert.equal(cancelled.count, 256);
  assert.equal(cancelled.last, 'failure');
  const lost = stream('lost');
  await lost.gate;
  await [...workers][0].terminate();
  assert.equal((await lost.result()).last, 'event');
  assert.equal((await stream('recovered').result()).text, 'recovered');
  assert.equal(workers.size, 2);
  const start = Date.now();
  await once([...workers][1], 'exit');
  const elapsed = Date.now() - start;
  assert.ok(elapsed >= 29500 && elapsed < 45000);
  assert.equal((await stream('reopened').result()).text, 'reopened');
  assert.equal(workers.size, 3);
  assert.deepEqual(calls, ['blocked', 'peer', 'lost', 'recovered', 'reopened']);
  console.log({ calls, elapsed });
} finally {
  clearTimeout(watchdog);
  await pool.close();
  Worker.prototype.postMessage = post;
  server.closeAllConnections();
  server.close();
}
