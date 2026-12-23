import { expect, test } from 'bun:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type {
  JobContext,
  JobDefinition,
  JobHandle,
} from '../../../../packages/agent/src/extensions';
import { planPreview, startPreview } from '../../../../packages/agent/src/jobs/static-preview';
import {
  createPrivateText,
  privateDirectory,
  removeTemporaryDirectory,
  temporaryDirectory,
} from '../../../../tests/fixtures/test-filesystem';
import { sandboxJavaScript } from '../../src/sandbox-javascript';
import { fixture, nativeTest, until } from './shell-configuration.fixture';

function context(signal: AbortSignal, network = 'internet'): JobContext {
  return {
    sessionId: 's',
    executionId: 'e',
    signal,
    dispatchAuthorization: {
      revision: '1',
      snapshot: {
        version: '1',
        namespace: 'builtin.permissions',
        data: {
          mode: 'auto',
          workspaceTrust: true,
          capability: {
            kind: 'job',
            definitionId: 'shell.command',
            definitionVersion: '1',
            hardAllowed: true,
            executionScope: { filesystem: 'workspace_write', network },
          },
        },
      },
    },
  };
}
test('offline guest has no host bindings and enforces budgets and cancellation', async () => {
  const engine = sandboxJavaScript()!;
  const controller = new AbortController();
  const run = (source: string) => engine.evaluate(source, null, controller.signal);
  expect(
    await run(
      'console.log(typeof process,typeof require,typeof fetch,typeof Bun, typeof WebAssembly)',
    ),
  ).toBe('undefined undefined undefined undefined undefined\n');
  await expect(run('while(true){}')).rejects.toThrow('script_timeout');
  await expect(run("console.log('x'.repeat(70000))")).rejects.toThrow();
  controller.abort();
  await expect(run("console.log('never')")).rejects.toThrow();
});
test.skipIf(!['darwin', 'win32'].includes(process.platform))(
  'Rust scoped inputs and exclusive output, then live dynamic service and shutdown',
  async () => {
    const root = temporaryDirectory('kite-guest-');
    const engine = sandboxJavaScript()!;
    const owners = new WeakMap<JobHandle, JobDefinition>();
    const job = {} as JobDefinition;
    const controller = new AbortController();
    try {
      createPrivateText(join(root, 'task.js'), "console.log(JSON.parse(files['data.json']).n+1)");
      createPrivateText(join(root, 'data.json'), '{"n":41}');
      const plan = (name: string) =>
        planPreview(root, 'kite run task.js', [], engine, {
          read_paths: [name],
          write_paths: ['out.txt'],
        });
      expect(() => plan('../data.json')).toThrow();
      expect(() =>
        planPreview(root, 'kite run task.js', [join(root, 'DATA.json')], engine, {
          read_paths: ['data.json'],
        }),
      ).toThrow('preview_root_protected');
      const run = async (bound = plan('data.json')) => {
        const handle = await startPreview(
          job,
          context(controller.signal, 'none'),
          bound,
          owners,
          engine,
        );
        const events = [];
        for await (const event of owners.get(handle)!.observe(handle)) events.push(event);
        return events;
      };
      const stale = plan('data.json');
      writeFileSync(join(root, 'data.json'), '{"n": 41}');
      expect((await run(stale)).at(-1)).toMatchObject({
        result: { outcome: 'failed', content: 'script_changed' },
      });
      expect((await run()).at(-1)).toMatchObject({ result: { outcome: 'succeeded' } });
      expect(readFileSync(join(root, 'out.txt'), 'utf8')).toBe('42\n');
      expect((await run()).at(-1)).toMatchObject({
        result: { outcome: 'failed', content: 'file_baseline_conflict' },
      });
      const dir = join(root, 'dist');
      privateDirectory(dir);
      createPrivateText(join(dir, 'index.html'), 'hello');
      const handler = join(dir, 'server.js');
      createPrivateText(handler, 'function handle(r){return r}');
      const handle = await startPreview(
        job,
        context(controller.signal),
        planPreview(root, 'kite dev dist', [], engine, { service: 'dev' }),
        owners,
        engine,
      );
      const stream = owners.get(handle)!.observe(handle)[Symbol.asyncIterator]();
      const first = (await stream.next()).value;
      if (first?.type !== 'output') throw Error('missing_url');
      const url = first.content.trim();
      const query = url + 'api/test?x=1';
      expect(await (await fetch(query, { headers: { Cookie: 'secret' } })).json()).toEqual({
        path: '/api/test',
        method: 'GET',
        query: '?x=1',
      });
      expect((await fetch(url + 'server.js')).status).toBe(404);
      writeFileSync(handler, 'invalid code');
      expect((await fetch(query)).status).toBe(500);
      writeFileSync(handler, 'function handle(){return 7}');
      expect(await (await fetch(query)).json()).toBe(7);
      controller.abort();
      expect((await stream.next()).value).toMatchObject({ result: { outcome: 'cancelled' } });
      await expect(fetch(query)).rejects.toThrow();
    } finally {
      controller.abort();
      removeTemporaryDirectory(root);
    }
  },
);

nativeTest(
  'Auto executes a declared transformation in one job without review',
  async () => {
    const f = await fixture({
      mode: 'auto',
      hostBoundary: true,
      persistentPermissions: true,
      review: 'reject',
      command: 'kite run task.js',
    });
    try {
      createPrivateText(join(f.workspace, 'task.js'), "console.log(files['a.txt'].toUpperCase())");
      createPrivateText(join(f.workspace, 'a.txt'), 'hello');
      f.a.permissions({ access: { read_paths: ['a.txt'], write_paths: ['b.txt'] } });
      await f.submit();
      await f.done();
      expect(f.a.reviews).toEqual([]);
      expect(
        (
          await f.store.listInteractions({
            expectedStoreId: f.base.expectedStoreId,
            sessionId: 's',
          })
        ).interactions,
      ).toEqual([]);
      const jobs = (await f.store.listExecutions('s')).filter(
        (e) => e.definitionId === 'shell.command',
      );
      expect(jobs.map((e) => e.status)).toEqual(['succeeded']);
      expect(readFileSync(join(f.workspace, 'b.txt'), 'utf8')).toBe('HELLO\n');
    } finally {
      await f.close();
    }
  },
  20000,
);

nativeTest(
  'Auto serves a dynamic request without a card and stops the original job',
  async () => {
    const f = await fixture({
      mode: 'auto',
      hostBoundary: true,
      persistentPermissions: true,
      review: 'reject',
      stop: true,
      command: 'kite dev dist',
    });
    try {
      const dir = join(f.workspace, 'dist');
      privateDirectory(dir);
      createPrivateText(join(dir, 'index.html'), 'hello');
      createPrivateText(join(dir, 'server.js'), 'function handle(r){return r.path}');
      f.a.permissions({ access: { service: 'dev' } });
      let observed = '';
      f.a.beforeStop(async () => {
        const url = await until(async () => {
          const j = (await f.store.listExecutions('s')).find(
            (e) => e.definitionId === 'shell.command' && e.status === 'running',
          );
          if (!j) return;
          return (
            await f.store.listExecutionOutput({ executionId: j.id, afterSeq: '0' })
          ).items[0]?.content.trim();
        });
        observed = String(await (await fetch(url + 'api/live')).json());
      });
      await f.submit();
      await f.done();
      expect(observed).toBe('/api/live');
      expect(f.a.reviews).toEqual([]);
      expect(
        (
          await f.store.listInteractions({
            expectedStoreId: f.base.expectedStoreId,
            sessionId: 's',
          })
        ).interactions,
      ).toEqual([]);
      expect(
        (await f.store.listExecutions('s'))
          .filter((e) => e.definitionId === 'shell.command')
          .map((e) => e.status),
      ).toEqual(['cancelled']);
    } finally {
      await f.close();
    }
  },
  20000,
);
