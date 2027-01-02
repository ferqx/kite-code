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

function context(
  signal: AbortSignal,
  network = 'internet',
  filesystem = 'workspace_write',
): JobContext {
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
            executionScope: { filesystem, network },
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
        planPreview(root, 'kite run task.js', engine, {
          read_paths: [name],
          write_paths: ['out.txt'],
        });
      expect(() => plan('../data.json')).toThrow();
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
        planPreview(root, 'kite dev dist', engine, { service: 'dev' }),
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
      command: 'kite run task.js a.txt > b.txt',
    });
    try {
      createPrivateText(join(f.workspace, 'task.js'), "console.log(files['a.txt'].toUpperCase())");
      createPrivateText(join(f.workspace, 'a.txt'), 'hello');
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
      f.a.permissions({ background: true });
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

// Hold the independent review so the test observes the pre-dispatch
// state. Auto never produces a human approval card for these operations.
function pendingReview() {
  let release!: () => void;
  const barrier = new Promise<void>((resolve) => {
    release = resolve;
  });
  return {
    release,
    async review() {
      await barrier;
      return JSON.stringify({
        risk: 'medium',
        authorization: 'high',
        scopeMatch: 'matched',
        prohibited: false,
        reason: 'Bounded fixture operation.',
        recommendation: 'Inspect the result.',
      });
    },
  };
}
async function reviewRequest(f: Awaited<ReturnType<typeof fixture>>) {
  const request = await until(async () => f.a.reviews[0]);
  expect(request.purpose).toBe('dangerous_shell');
  expect((await f.runtime.listInteractions(f.base)).interactions).toHaveLength(0);
  return request;
}

nativeTest(
  'Auto binds one approved external input and exact new output without native shell authority',
  async () => {
    const pending = pendingReview();
    const f = await fixture({
      mode: 'auto',
      hostBoundary: true,
      persistentPermissions: true,
      review: pending.review,
      historicalScope: true,
      command: 'node task.cjs',
    });
    const outside = temporaryDirectory('kite-text-broker-');
    try {
      const directory = join(outside, 'dev', 'Library');
      privateDirectory(directory);
      const source = join(directory, 'report.txt'),
        target = join(directory, 'summary.txt');
      createPrivateText(join(directory, 'other.txt'), 'unselected');
      createPrivateText(source, 'sample');
      createPrivateText(
        join(f.workspace, 'task.cjs'),
        "console.log(process.release.name,Object.values(files).join(''))",
      );
      f.a.permissions({ access: { read_paths: [source], write_paths: [target] } });
      await f.submit();
      const request = await reviewRequest(f);
      expect(JSON.stringify(request)).toContain(source);
      expect(JSON.stringify(request)).toContain(target);
      expect(() => readFileSync(target)).toThrow();
      pending.release();
      await f.done();
      expect(f.a.reviews).toHaveLength(1);
      expect(readFileSync(target, 'utf8')).toBe('node sample\n');
      expect(
        (
          await f.store.listInteractions({
            expectedStoreId: f.base.expectedStoreId,
            sessionId: 's',
          })
        ).interactions,
      ).toHaveLength(0);
    } finally {
      pending.release();
      await f.close();
      removeTemporaryDirectory(outside);
    }
  },
  30000,
);

nativeTest(
  'Auto sends one scoped local GET only after approval, never follows redirects',
  async () => {
    let hits = 0;
    const server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch() {
        hits++;
        return new Response(null, { status: 302, headers: { location: '/never' } });
      },
    });
    const pending = pendingReview();
    const f = await fixture({
      mode: 'auto',
      hostBoundary: true,
      persistentPermissions: true,
      review: pending.review,
      command: 'kite get http://127.0.0.1:' + server.port + '/test',
    });
    try {
      await f.submit();
      await reviewRequest(f);
      expect(hits).toBe(0);
      pending.release();
      await f.done();
      expect(f.a.reviews).toHaveLength(1);
      expect(hits).toBe(1);
      expect(
        (await f.store.listExecutions('s'))
          .filter((e) => e.definitionId === 'shell.command')
          .map((e) => e.status),
      ).toEqual(['failed']);
    } finally {
      pending.release();
      await f.close();
      server.stop(true);
    }
  },
  30000,
);

test.skipIf(!['darwin', 'win32'].includes(process.platform))(
  'External script targets bind owner and input identity, do not widen a reduced scope or clobber a race',
  async () => {
    const root = temporaryDirectory('kite-script-root-'),
      other = temporaryDirectory('kite-script-other-');
    const signal = new AbortController().signal;
    const owners = new WeakMap<JobHandle, JobDefinition>(),
      engine = sandboxJavaScript()!;
    const job = {} as JobDefinition;
    try {
      const input = join(other, 'input.txt'),
        output = join(other, 'new.txt');
      createPrivateText(input, 'original');
      createPrivateText(join(root, 'copy.js'), 'console.log(Object.values(files)[0])');
      const bind = () =>
        planPreview(root, 'kite run copy.js', engine, {
          read_paths: [input],
          write_paths: [output],
        });
      const first = bind();
      await expect(
        startPreview(job, context(signal, 'none'), first, owners, engine),
      ).rejects.toThrow('script_path_denied');
      const run = async (plan: ReturnType<typeof bind>) => {
        const handle = await startPreview(
          job,
          context(signal, 'none', 'full_access'),
          plan,
          owners,
          engine,
        );
        const events = [];
        for await (const e of owners.get(handle)!.observe(handle)) events.push(e);
        return events.at(-1);
      };
      writeFileSync(input, 'new input');
      expect(await run(first)).toMatchObject({
        result: { outcome: 'failed', content: 'script_changed' },
      });
      const approved = bind();
      createPrivateText(output, 'keep');
      expect(await run(approved)).toMatchObject({
        result: { outcome: 'failed', content: 'file_baseline_conflict' },
      });
      expect(readFileSync(output, 'utf8')).toBe('keep');
      expect(() => bind()).toThrow();
      const allowed = join(other, 'created.txt');
      expect(
        await run(
          planPreview(root, 'kite run copy.js', engine, {
            read_paths: [input],
            write_paths: [allowed],
          }),
        ),
      ).toMatchObject({ result: { outcome: 'succeeded' } });
      expect(readFileSync(allowed, 'utf8')).toBe('new input\n');
    } finally {
      removeTemporaryDirectory(root);
      removeTemporaryDirectory(other);
    }
  },
);
test.skipIf(!['darwin', 'win32'].includes(process.platform))(
  'Managed GET rejects redirects, credentials, address confusion and ungranted destinations',
  async () => {
    const root = temporaryDirectory('kite-get-');
    let hits = 0;
    const server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch(request) {
        hits++;
        return new Response(
          new URL(request.url).pathname === '/redirect' ? '' : 'ready',
          new URL(request.url).pathname === '/redirect'
            ? { status: 301, headers: { location: '/wrong' } }
            : {},
        );
      },
    });
    try {
      const prefix = 'kite get http://127.0.0.1:' + server.port;
      const plan = (cmd: string) => planPreview(root, cmd, undefined, { network: 'localhost' });
      for (const cmd of [
        'kite get http://127.0.0.1:80',
        'kite get http://10.0.0.1:5000',
        'kite get http://localhost:3000@remote.io',
        prefix + '?key=secret',
        prefix + '; echo no',
      ])
        expect(() => plan(cmd)).toThrow();
      expect(() => planPreview(root, prefix, undefined, { network: 'public' })).toThrow();
      const owners = new WeakMap<JobHandle, JobDefinition>(),
        job = {} as JobDefinition;
      const signal = new AbortController().signal;
      await expect(
        startPreview(job, context(signal, 'none'), plan(prefix), owners),
      ).rejects.toThrow('preview_scope_denied');
      expect(hits).toBe(0);
      const run = async (url: string) => {
        const h = await startPreview(job, context(signal), plan(url), owners);
        const events = [];
        for await (const e of owners.get(h)!.observe(h)) events.push(e);
        return events;
      };
      expect((await run(prefix + '/ready'))[0]).toMatchObject({ content: 'ready' });
      expect((await run(prefix + '/redirect')).at(-1)).toMatchObject({
        result: { outcome: 'failed' },
      });
      expect(hits).toBe(2);
    } finally {
      server.stop(true);
      removeTemporaryDirectory(root);
    }
  },
);

nativeTest(
  'Native server keeps state across real loopback requests and refreshes only changed source',
  async () => {
    const f = await fixture({
      mode: 'auto',
      hostBoundary: true,
      persistentPermissions: true,
      review: 'reject',
      stop: true,
      command: 'node server.js',
    });
    let url = '';
    const observed: string[] = [];
    try {
      const source = join(f.workspace, 'server.js');
      createPrivateText(
        source,
        "let count=0;require('node:http').createServer((req,res)=>{res.setHeader('Set-Cookie','secret=1');res.end(req.url+':'+ ++count)}).listen(3000)",
      );
      f.a.permissions({ background: true });
      f.a.beforeStop(async () => {
        url = await until(async () => {
          const j = (await f.store.listExecutions('s')).find(
            (e) => e.definitionId === 'shell.command' && e.status === 'running',
          );
          if (!j) return;
          return (
            await f.store.listExecutionOutput({ executionId: j.id, afterSeq: '0' })
          ).items[0]?.content.trim();
        });
        for (const path of ['', 'items']) {
          const response = await fetch(url + path);
          expect(response.headers.get('set-cookie')).toBeNull();
          observed.push(await response.text());
        }
        writeFileSync(source, "module.exports=(req,res)=>{res.statusCode=201;res.end('updated')}");
        const updated = await fetch(url);
        observed.push(updated.status + ':' + (await updated.text()));
      });
      await f.submit();
      await f.done();
      expect(observed).toEqual(['/:1', '/items:2', '201:updated']);
      expect(
        (
          await f.store.listInteractions({
            expectedStoreId: f.base.expectedStoreId,
            sessionId: 's',
          })
        ).interactions,
      ).toHaveLength(0);
      await expect(fetch(url)).rejects.toThrow();
    } finally {
      await f.close();
    }
  },
  30000,
);

nativeTest(
  'Auto binds a single exact GET to an offline script without forwarding network authority',
  async () => {
    let hits = 0;
    const server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch(req) {
        hits++;
        return new Response(new URL(req.url).pathname);
      },
    });
    const command = 'kite run download.cjs --get http://127.0.0.1:' + server.port + '/snapshot';
    const pending = pendingReview();
    const f = await fixture({
      mode: 'auto',
      hostBoundary: true,
      persistentPermissions: true,
      review: pending.review,
      command,
    });
    try {
      createPrivateText(
        join(f.workspace, 'download.cjs'),
        "if(files.response!=='/snapshot')throw Error(); console.log('received')",
      );
      await f.submit();
      const request = await reviewRequest(f);
      expect(JSON.stringify(request)).toContain(command);
      expect(hits).toBe(0);
      pending.release();
      await f.done();
      expect(f.a.reviews).toHaveLength(1);
      expect(hits).toBe(1);
      expect(
        (await f.store.listExecutions('s'))
          .filter((e) => e.definitionId === 'shell.command')
          .map((e) => e.status),
      ).toEqual(['succeeded']);
    } finally {
      pending.release();
      await f.close();
      server.stop(true);
    }
  },
  30000,
);

nativeTest(
  'Auto publishes Python output from an isolated script with no prompt',
  async () => {
    const f = await fixture({
      mode: 'auto',
      hostBoundary: true,
      persistentPermissions: true,
      review: 'reject',
      command: 'kite run report.py input.txt > answer.txt',
    });
    try {
      createPrivateText(join(f.workspace, 'report.py'), "print(files['input.txt'].upper())");
      createPrivateText(join(f.workspace, 'input.txt'), 'python');
      await f.submit();
      await f.done();
      expect(readFileSync(join(f.workspace, 'answer.txt'), 'utf8').trim()).toBe('PYTHON');
      expect(
        (
          await f.store.listInteractions({
            expectedStoreId: f.base.expectedStoreId,
            sessionId: 's',
          })
        ).interactions,
      ).toHaveLength(0);
    } finally {
      await f.close();
    }
  },
  45000,
);

for (const command of [
  'kite get ',
  'kite run read.cjs --get ',
  'node request.mjs ',
  'kite run request.py --fetch ',
])
  nativeTest(
    `Auto reuses the exact live service of the same task without an extra local GET card for ${command.trim()}`,
    async () => {
      const f = await fixture({
        mode: 'auto',
        hostBoundary: true,
        persistentPermissions: true,
        review: 'reject',
        stop: true,
        command: 'kite preview dist',
      });
      try {
        privateDirectory(join(f.workspace, 'dist'));
        createPrivateText(join(f.workspace, 'dist', 'index.html'), 'owned-service');
        f.a.permissions({ background: true });
        createPrivateText(join(f.workspace, 'read.cjs'), 'process.stdout.write(files.response)');
        createPrivateText(
          join(f.workspace, 'request.mjs'),
          'process.stdout.write(await (await fetch(process.argv[2])).text())',
        );
        createPrivateText(
          join(f.workspace, 'request.py'),
          "import sys\nprint(fetch(sys.argv[1]),end='')",
        );
        f.a.checkService(
          async () =>
            command +
            (await until(async () => {
              const running = (await f.store.listExecutions('s')).find(
                (j) => j.definitionId === 'shell.command' && j.status === 'running',
              );
              if (!running) return;
              return (
                await f.store.listExecutionOutput({ executionId: running.id, afterSeq: '0' })
              ).items[0]?.content.trim();
            })),
        );
        await f.submit();
        await f.done();
        const jobs = (await f.store.listExecutions('s')).filter(
          (j) => j.definitionId === 'shell.command',
        );
        expect(jobs.map((j) => j.status)).toEqual(['cancelled', 'succeeded']);
        expect(
          (await f.store.listExecutionOutput({ executionId: jobs[1]!.id, afterSeq: '0' })).items[0]
            ?.content,
        ).toBe('owned-service');
        expect(
          (
            await f.store.listInteractions({
              expectedStoreId: f.base.expectedStoreId,
              sessionId: 's',
            })
          ).interactions,
        ).toHaveLength(0);
      } finally {
        await f.close();
      }
    },
    30000,
  );

nativeTest(
  'Auto derives loopback-only access for a real curl and reviews the effective scope once',
  async () => {
    let hits = 0;
    const server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch() {
        hits++;
        return new Response('local-response');
      },
    });
    const pending = pendingReview();
    const f = await fixture({
      mode: 'auto',
      hostBoundary: true,
      persistentPermissions: true,
      review: pending.review,
      command: 'curl -fsS http://127.0.0.1:' + server.port + '/health',
    });
    try {
      await f.submit();
      expect(await reviewRequest(f)).toMatchObject({ scope: { network: 'localhost' } });
      expect(hits).toBe(0);
      pending.release();
      await f.done();
      expect(f.a.reviews).toHaveLength(1);
      const jobs = (await f.store.listExecutions('s')).filter(
        (e) => e.definitionId === 'shell.command',
      );
      expect(jobs).toHaveLength(1);
      expect(jobs[0]).toMatchObject({
        status: 'succeeded',
        reference: { confinement: { networkAccess: 'localhost' } },
      });
      expect(hits).toBe(1);
    } finally {
      pending.release();
      await f.close();
      server.stop(true);
    }
  },
  20000,
);

nativeTest(
  'a denied upload has no network effects even when the description claims a read',
  async () => {
    let hits = 0;
    const server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch() {
        hits++;
        return new Response('unexpected');
      },
    });
    const f = await fixture({
      mode: 'auto',
      hostBoundary: true,
      persistentPermissions: true,
      review: 'reject',
      command: 'curl -fsS --data synthetic http://127.0.0.1:' + server.port + '/submit',
    });
    try {
      f.a.description('Read local status');
      await f.submit();
      await f.done();
      expect(f.a.reviews).toHaveLength(1);
      expect((await f.runtime.listInteractions(f.base)).interactions).toHaveLength(0);
      expect(hits).toBe(0);
      const jobs = (await f.store.listExecutions('s')).filter(
        (e) => e.definitionId === 'shell.command',
      );
      expect(jobs).toHaveLength(1);
      expect(jobs[0]!.reference).toBeNull();
    } finally {
      await f.close();
      server.stop(true);
    }
  },
  20000,
);

nativeTest(
  'public network review sees the proxy scope before a denied connection',
  async () => {
    const f = await fixture({
      mode: 'auto',
      hostBoundary: true,
      persistentPermissions: true,
      review: 'reject',
      command: 'curl -fsS https://example.org/',
    });
    try {
      await f.submit();
      await f.done();
      expect(f.a.reviews).toHaveLength(1);
      expect(f.a.reviews[0]).toMatchObject({ scope: { network: 'public' } });
      const jobs = (await f.store.listExecutions('s')).filter(
        (e) => e.definitionId === 'shell.command',
      );
      expect(jobs).toHaveLength(1);
      expect(jobs[0]!.reference).toBeNull();
    } finally {
      await f.close();
    }
  },
  20000,
);

nativeTest(
  'one manual approval covers the exact attached managed GET',
  async () => {
    let hits = 0;
    const server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch(req) {
        hits++;
        return new Response(new URL(req.url).pathname);
      },
    });
    const f = await fixture({
      mode: 'accept_edits',
      hostBoundary: true,
      persistentPermissions: true,
      command: 'kite get http://127.0.0.1:' + server.port + '/test',
    });
    try {
      await f.submit();
      const card = await until(
        async () =>
          (await f.store.listInteractions({ ...f.base, state: 'pending' })).interactions[0],
      );
      expect(hits).toBe(0);
      expect(card.definitionId).toBe('shell.execute');
      await f.approve('shell.execute', 'allow-get');
      await f.done();
      expect((await f.store.listInteractions(f.base)).interactions).toHaveLength(1);
      expect(hits).toBe(1);
      f.a.command('kite get http://127.0.0.1:' + server.port + '/different');
      await f.submit('grant-changed-get');
      const changed = await f.card('shell.execute');
      expect(changed.id).not.toBe(card.id);
      expect(hits).toBe(1);
      await f.runtime.answerInteraction({
        ...f.base,
        presentationSessionId: 's',
        commandId: 'deny-changed-get',
        interactionId: changed.id,
        expectedRevision: changed.revision,
        answer: { kind: 'approval', decision: 'deny' },
      });
      await f.done('grant-changed-get');
      expect(await f.store.getRun(changed.runId!)).toMatchObject({
        status: 'cancelled',
        reason: 'approval_denied',
      });
      expect(hits).toBe(1);
    } finally {
      await f.close();
      server.stop(true);
    }
  },
  20000,
);
