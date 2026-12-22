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
      expect(code).not.toContain('@kite-ai/agent/sqlite');
      expect(code).not.toContain('openModelPartialLane');
    }
    expect(code).not.toContain(unrelatedWorkload);
    expect(code).not.toContain('service_process_failed');
  }
});

test('the event stream does not load child conversation schemas until requested', async () => {
  const bundle = await Bun.build({
    entrypoints: [join(import.meta.dir, '../../src/desktop-event-worker.ts')],
    target: 'node',
    splitting: true,
    metafile: true,
    external: ['@kite-ai/*', 'undici', 'ws', 'koffi', 'jsonc-parser'],
  });
  expect(bundle.success).toBe(true);
  const outputs = bundle.metafile!.outputs;
  const visited = new Set<string>();
  const visit = (path: string) => {
    if (visited.has(path)) return;
    visited.add(path);
    for (const dependency of outputs[path]!.imports)
      if (Object.hasOwn(outputs, dependency.path) && dependency.kind !== 'dynamic-import')
        visit(dependency.path);
  };
  visit('./desktop-event-worker.js');
  const sources = (paths: Iterable<string>) =>
    [...paths].flatMap((path) =>
      Object.keys(outputs[path]!.inputs).map((name) => name.replaceAll('\\', '/')),
    );
  expect(sources(visited).some((name) => name.endsWith('/http/schema/event-stream.ts'))).toBe(true);
  const all = sources(Object.keys(outputs));
  expect(all.some((name) => name.endsWith('/http/schema/contracts.ts'))).toBe(false);
  expect(all.some((name) => name.endsWith('/http/schema/index.ts'))).toBe(false);
  expect(all.some((name) => name.endsWith('/http/schema/conversation.ts'))).toBe(true);
  for (const output of Object.values(outputs))
    expect(output.imports.some((item) => item.path === '@kite-ai/agent')).toBe(false);
  for (const suffix of ['/http/schema/conversation-records.ts', '/conversation-window.ts']) {
    expect(sources(visited).some((name) => name.endsWith(suffix))).toBe(false);
    expect(sources(Object.keys(outputs)).some((name) => name.endsWith(suffix))).toBe(true);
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

test('stream byte limits match the whole prefix across split Unicode characters', async () => {
  const { appendedUtf8Bytes } = await import('../../src/desktop-model-stream');
  let text = '',
    bytes = 0;
  for (const delta of [
    'a'.repeat(65532),
    '\ud83d',
    '',
    '\udc26',
    '中',
    '\ud800',
    'a',
    '\udc00',
    '\ud800\udc00',
    '\ud83d',
    '\ud83d',
    '\udc26',
  ]) {
    bytes += appendedUtf8Bytes(text, delta);
    text += delta;
    expect(bytes).toBe(Buffer.byteLength(text));
  }
});
