import { expect, test } from 'bun:test';
import { join } from 'node:path';
import { MessageChannel, Worker } from 'node:worker_threads';

test('desktop workers bundle their own workload without the Service entry', async () => {
  const workerEntrypoints = [
    ['desktop-model-worker', 'desktop-model-stream', 'desktop-event-feed'],
    ['desktop-event-worker', 'desktop-event-feed', 'desktop-model-stream'],
  ] as const;

  for (const [entrypoint, workload, unrelatedWorkload] of workerEntrypoints) {
    const bundle = await Bun.build({
      entrypoints: [join(import.meta.dir, '../../src', `${entrypoint}.ts`)],
      target: 'node',
      packages: 'bundle',
      external: ['@kite-ai/*', 'undici', 'ws', 'koffi', 'jsonc-parser'],
    });
    expect(bundle.success).toBe(true);
    const code = await bundle.outputs[0]!.text();
    expect(code).toContain(workload);
    if (entrypoint === 'desktop-model-worker') {
      expect(code).not.toMatch(/from ["']@kite-ai\/agent["']/);
      expect(code).not.toContain('@kite-ai/agent/config');
    }
    expect(code).not.toContain(unrelatedWorkload);
    expect(code).not.toContain('service_process_failed');
  }
});

test('a model worker admits an isolated request and exits when cancelled before start', async () => {
  const { port1, port2 } = new MessageChannel();
  const worker = new Worker(join(import.meta.dir, '../../src/desktop-model-worker.ts'), {
    workerData: {
      kind: 'desktop-model-stream',
      binding: {
        provider: { baseURL: 'https://unused.invalid/v1', modelId: 'fixture' },
        preset: {},
        transport: { environment: {}, proxy: {} },
      },
      request: { modelId: 'fixture' },
      session: { storeId: 'fixture', sessionId: 'fixture' },
      lane: port2,
    },
    transferList: [port2],
  });
  const exited = Promise.withResolvers<number>();
  const messages: unknown[] = [];
  worker.once('error', exited.reject);
  worker.once('exit', exited.resolve);
  worker.on('message', (message: { kind?: unknown }) => {
    messages.push(message);
    if (message.kind === 'ready') worker.postMessage({ kind: 'cancel' });
  });
  try {
    expect(await Promise.race([exited.promise, Bun.sleep(2500).then(() => -1)])).toBe(0);
    expect(messages).toEqual([{ kind: 'ready' }, { kind: 'failure', fault: { kind: 'failed' } }]);
  } finally {
    port1.close();
    await worker.terminate();
  }
});
