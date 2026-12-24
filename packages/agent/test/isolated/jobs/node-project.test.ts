import { expect, test } from 'bun:test';
import {
  linkSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { release } from 'node:os';
import { join, resolve } from 'node:path';
import { WebSocket } from 'ws';
import {
  createPrivateText,
  privateDirectory,
  removeTemporaryDirectory,
  temporaryDirectory,
} from '../../../../../tests/fixtures/test-filesystem';
import type { JobContext, JobDefinition, JobHandle } from '../../../src/extensions';
import { frameworkHandler, nextCompilerInputs } from '../../../src/jobs/framework-service';
import { launchIdentity } from '../../../src/jobs/launch-identity';
import { nativeScriptEngine, scriptTimingUs } from '../../../src/jobs/native-script';
import {
  type NodeProject,
  projectInputs,
  projectMeasurements,
  scriptProject,
  sendProject,
} from '../../../src/jobs/node-project';
import { checkoutProject, releaseIdleProject } from '../../../src/jobs/project-lease';
import { pythonScriptEngine } from '../../../src/jobs/python-script';
import { planPreview, resolveFramework, startPreview } from '../../../src/jobs/static-preview';
import { verifyWindowsBaseline } from '../../../src/jobs/windows-baseline';
import { automaticProject } from '../../../src/permissions/shell-invocation';
import { frameworkCommand, parseShellCommandInput } from '../../../src/shell-input';
import { createProjectFiles, createWorkspaceFiles } from '../../../src/tools/files';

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

function runtime(build = nativeScriptEngine) {
  const path = resolve(
    import.meta.dir,
    '../../../dist/platform/process/windows-shell/kite-windows-runner.exe',
  );
  if (process.platform === 'win32') {
    const manifest = JSON.parse(readFileSync(resolve(path, '../manifest.json'), 'utf8'));
    verifyWindowsBaseline(manifest.minimumWindowsVersion, release());
  }
  return build({
    path,
    digest: process.platform === 'win32' ? launchIdentity(path, true).digest! : '',
  });
}
test.skipIf(!['win32', 'darwin'].includes(process.platform))(
  'offline project resolves ESM and a package without sharing host files',
  async () => {
    const root = temporaryDirectory('kite-esm-');
    try {
      const dir = join(root, 'node_modules', 'fixture');
      privateDirectory(dir);
      createPrivateText(join(dir, 'index.js'), "module.exports='installed'");
      createPrivateText(
        join(root, 'main.mjs'),
        "import value from 'fixture'; import fs from 'node:fs'; console.log(value,fs.existsSync('.env'))",
      );
      createPrivateText(join(root, '.env'), 'not-for-guest');
      const signal = new AbortController().signal;
      const snapshot = await projectInputs(launchIdentity(root), [], signal);
      expect([...snapshot.files.keys()].sort()).toEqual([
        'main.mjs',
        'node_modules/fixture/index.js',
      ]);
      const cmd = 'kite run main.mjs --project';
      expect(parseShellCommandInput({ command: cmd }, 'execute', true)).toBeDefined();
      expect(
        parseShellCommandInput({ command: cmd, access: { network: 'internet' } }, 'execute', true),
      ).toBeUndefined();
      const engine = runtime(),
        owners = new WeakMap<JobHandle, JobDefinition>();
      // Exercise the raw transport separately from the public Job receipt, which
      // deliberately omits interpreter diagnostics.
      expect(
        await engine.evaluate("console.log(require('fixture'))", null, signal, {}, snapshot.files),
      ).toBe('installed\n');
      const handle = await startPreview(
        {} as JobDefinition,
        context(signal, 'none'),
        planPreview(root, cmd, [], engine),
        owners,
        engine,
      );
      const events = [];
      for await (const event of owners.get(handle)!.observe(handle)) events.push(event);
      expect(events[0]).toMatchObject({ content: 'installed false\n' });
      expect(events.at(-1)).toMatchObject({ result: { outcome: 'succeeded' } });
      linkSync(join(dir, 'index.js'), join(root, 'alias.js'));
      await expect(projectInputs(launchIdentity(root), [], signal)).rejects.toThrow();
    } finally {
      removeTemporaryDirectory(root);
    }
  },
  60000,
);

test.skipIf(!['win32', 'darwin'].includes(process.platform))(
  'pnpm projects flatten local package edges and reject targets outside the virtual store',
  async () => {
    const root = temporaryDirectory('kite-pnpm-');
    const links: string[] = [];
    const edge = (at: string, to: string) => {
      privateDirectory(join(at, '..'));
      symlinkSync(to, at, process.platform === 'win32' ? 'junction' : 'dir');
      links.push(at);
    };
    try {
      const modules = join(root, 'node_modules');
      const a = join(modules, '.pnpm', 'demo@1.0.0', 'node_modules', 'demo');
      const b = join(modules, '.pnpm', '@test+lib@1.0.0', 'node_modules', '@test', 'lib');
      for (const dir of [a, b]) {
        privateDirectory(dir);
        createPrivateText(join(dir, 'package.json'), '{}');
      }
      createPrivateText(join(a, 'index.js'), "module.exports=require('@test/lib')");
      createPrivateText(join(b, 'index.js'), "module.exports='resolved'");
      edge(join(modules, 'demo'), a);
      edge(join(a, '..', '@test', 'lib'), b);
      edge(join(b, '..', '..', 'demo'), a);
      const signal = new AbortController().signal;
      const view = await projectInputs(launchIdentity(root), [], signal);
      expect(view.files.size).toBe(4);
      expect(
        await runtime().evaluate("console.log(require('demo'))", null, signal, {}, view.files),
      ).toBe('resolved\n');
      await expect(projectInputs(launchIdentity(root), [b], signal)).rejects.toThrow();
      edge(join(modules, '@test', 'lib'), b);
      const dedup = await projectInputs(launchIdentity(root), [], signal);
      expect(dedup.reusedFiles).toBeGreaterThanOrEqual(2);
      expect(dedup.reusedBytes).toBeGreaterThan(0);
      expect(dedup.files.size).toBe(4);
      writeFileSync(join(b, 'index.js'), "module.exports='new'");
      const fresh = await projectInputs(launchIdentity(root), [], signal);
      expect(Buffer.from(fresh.files.get('node_modules/@test/lib/index.js')!).toString()).toBe(
        "module.exports='new'",
      );
      await expect(projectInputs(launchIdentity(root), [b], signal)).rejects.toThrow();
      edge(join(modules, 'escape'), root);
      await expect(projectInputs(launchIdentity(root), [], signal)).rejects.toThrow(
        'project_link_invalid',
      );
    } finally {
      for (const link of links.reverse()) unlinkSync(link);
      removeTemporaryDirectory(root);
    }
  },
  60000,
);
// Compare both readers on the same owned files after measuring real cold
// startup. Reverse the order on the second pair to limit warm-cache bias.
async function compareCapture(root: string) {
  const sample = async (capture: boolean) => {
    const start = performance.now();
    const reader = createProjectFiles({ root, strictReads: true, protectReads: true }, capture);
    const signal = new AbortController().signal;
    const hashes: string[] = [];
    async function visit(path: string) {
      let afterName: string | undefined;
      do {
        const page = await reader.list({ path, afterName, limit: 200 });
        const names: string[] = [];
        for (const item of page.entries) {
          if (item.kind === 'directory') await visit(path + '/' + item.name);
          else if (item.kind === 'file' && item.name.endsWith('.js')) names.push(item.name);
        }
        for (const file of await reader.readSiblings(path, names, signal, 128 * 1024 * 1024)) {
          hashes.push(file.path + ' ' + file.baseline.hash);
        }
        afterName = page.next ?? undefined;
      } while (afterName);
    }
    try {
      await visit('node_modules/next/dist/client');
    } finally {
      await reader.close();
    }
    return { ms: Math.round(performance.now() - start), hashes };
  };
  const a = await sample(false),
    b = await sample(true),
    c = await sample(true),
    d = await sample(false);
  expect(a.hashes.length).toBeGreaterThan(100);
  for (const run of [b, c, d]) expect(run.hashes).toEqual(a.hashes);
  console.info(
    'Capture paired files, standard ms, snapshot ms',
    a.hashes.length,
    (a.ms + d.ms) / 2,
    (b.ms + c.ms) / 2,
  );
}
const installed = process.env.KITE_TEST_NODE_PROJECT;
for (const [cmd, marker] of [
  ['vite', 'vite-works'],
  ['next dev', 'next-works'],
] as const)
  test.skipIf(!installed)(
    `real ${cmd} requests, module delivery and cancellation`,
    async () => {
      const root = temporaryDirectory('kite-web-project-');
      try {
        const copy = (from: string, to: string) => {
          privateDirectory(to);
          for (const e of readdirSync(from, { withFileTypes: true })) {
            if (e.name.startsWith('.')) continue;
            const path = join(from, e.name),
              target = join(to, e.name);
            if (e.isDirectory()) copy(path, target);
            else if (
              e.isFile() &&
              (/\.(?:[cm]?js|json|css|html)$/u.test(e.name) || /^rollup[.].+[.]node$/u.test(e.name))
            )
              createPrivateText(target, readFileSync(path));
          }
        };
        copy(join(installed!, 'node_modules'), join(root, 'node_modules'));
        createPrivateText(
          join(root, 'index.html'),
          '<!doctype html><script type="module" src="/main.js"></script><div>vite-works</div>',
        );
        createPrivateText(
          join(root, 'main.js'),
          "console.log('vite-module'); if(import.meta.hot)import.meta.hot.accept(()=>{})",
        );
        createPrivateText(
          join(root, 'typed.ts'),
          "const message: string = 'typed-module';console.log(message)",
        );
        privateDirectory(join(root, 'pages'));
        createPrivateText(
          join(root, 'pages', 'about.tsx'),
          "export default function Page(){const text:string='next-typed';return <h1>{text}</h1>}",
        );
        createPrivateText(
          join(root, 'pages', 'index.js'),
          "const React=require('react');module.exports=()=>React.createElement('h1',null,'next-works')",
        );
        const engine = runtime(),
          owners = new WeakMap<JobHandle, JobDefinition>();
        const abort = new AbortController();
        const command = cmd === 'vite' ? 'npm run dev' : 'pnpm dev';
        const manifest = join(root, 'package.json');
        const data = JSON.stringify({ scripts: { dev: cmd } });
        createPrivateText(manifest, data);
        const access = parseShellCommandInput(
          { command, background: true },
          'execute',
          true,
        )?.access;
        expect(access).toEqual({ service: 'dev' });
        console.info('Starting isolated framework', cmd);
        let start = performance.now();
        let captures = 0;
        let current: NodeProject | undefined;
        const launch = engine.openService!;
        engine.openService = async (...args) => {
          const staged = performance.now();
          current = args[2];
          captures++;
          console.info('Framework capture ms', cmd, Math.round(staged - start), args[2]?.size);
          const instance = await launch(...args);
          console.info(
            'Framework transport and boot ms',
            cmd,
            Math.round(performance.now() - staged),
          );
          return instance;
        };
        const handle = await startPreview(
          {} as JobDefinition,
          context(abort.signal),
          planPreview(root, command, [], engine, access),
          owners,
          engine,
        );
        const stream = owners.get(handle)!.observe(handle)[Symbol.asyncIterator]();
        const first = (await stream.next()).value;
        if (first?.type !== 'output') throw Error('no service url');
        const url = first.content.trim();
        console.info('Framework ready ms', cmd, Math.round(performance.now() - start));
        const stats = (phase: string) => {
          const metrics = projectMeasurements(current!)!;
          console.info(
            'Project lifecycle',
            JSON.stringify({ cmd, phase, ms: Math.round(performance.now() - start), ...metrics }),
          );
          return metrics;
        };
        const cold = stats('cold');
        expect(cold.hits).toBe(0);
        expect(cold.copiedFiles).toBeGreaterThan(0);
        if (cmd === 'vite') expect(current!.has('node_modules/next/package.json')).toBeFalse();
        try {
          const [document, head] = await Promise.all([fetch(url), fetch(url, { method: 'HEAD' })]);
          expect(head.status).toBe(200);
          expect(await head.text()).toBe('');
          const page = await document.text();
          expect(page).toContain(marker);
          console.info('Received isolated page', cmd);
          const origin = new URL(url).origin;
          const connect = (key: string, from: string) =>
            new WebSocket(
              url.replace('http:', 'ws:') + '?token=' + key,
              cmd === 'vite' ? 'vite-hmr' : 'kite-pages',
              {
                origin: from,
                handshakeTimeout: 3000,
              },
            );
          const message = (socket: WebSocket) =>
            new Promise<any>((resolve, reject) => {
              const timer = setTimeout(() => reject(Error('framework_update_timeout')), 5000);
              socket.once('error', (err) => {
                clearTimeout(timer);
                reject(err);
              });
              socket.once('message', (data) => {
                clearTimeout(timer);
                resolve(JSON.parse(String(data)));
              });
            });
          const update = performance.now();
          if (cmd === 'next dev') {
            expect(await (await fetch(url + 'about')).text()).toContain('next-typed');
            const key = /[?]token=([a-f0-9]{32})/u.exec(page)?.[1];
            expect(key).toBeDefined();
            const socket = connect(key!, origin);
            try {
              expect(await message(socket)).toEqual({ type: 'connected' });
              const event = message(socket);
              writeFileSync(
                join(root, 'pages', 'about.tsx'),
                'export default function Page(){return <p>fresh-page</p>}',
              );
              expect(await event).toEqual({ type: 'full-reload', path: '*' });
            } finally {
              socket.terminate();
            }
            expect(await (await fetch(url + 'about')).text()).toContain('fresh-page');
          } else {
            const typed = await (await fetch(url + 'typed.ts')).text();
            expect(typed).toContain('typed-module');
            expect(typed).not.toContain(': string');
            expect(page).toContain(new URL(url).pathname + 'main.js');
            expect(await (await fetch(url + 'main.js')).text()).toContain('vite-module');
            const client = await (await fetch(url + '@vite/client')).text();
            expect(client).toContain('vite-hmr');
            const token = /const wsToken = ["']([\w-]+)["']/u.exec(client)?.[1];
            expect(token).toBeDefined();
            await expect(message(connect('invalid', origin))).rejects.toThrow();
            await expect(message(connect(token!, 'http://example.org'))).rejects.toThrow();
            const socket = connect(token!, origin);
            try {
              expect(await message(socket)).toEqual({ type: 'connected' });
              const event = message(socket);
              writeFileSync(
                join(root, 'main.js'),
                "console.log('fresh-module'); if(import.meta.hot)import.meta.hot.accept(()=>{})",
              );
              expect(await event).toMatchObject({
                type: 'update',
                updates: [{ type: 'js-update', path: '/main.js' }],
              });
            } finally {
              socket.terminate();
            }
            expect(await (await fetch(url + 'main.js')).text()).toContain('fresh-module');
          }
          console.info(
            'Framework module and refresh ms',
            cmd,
            Math.round(performance.now() - update),
          );
          expect((await fetch(url, { method: 'POST' })).status).toBe(404);
        } finally {
          abort.abort();
          expect((await stream.next()).value).toMatchObject({ result: { outcome: 'cancelled' } });
        }
        await expect(fetch(url)).rejects.toThrow();
        expect(captures).toBe(1);
        // The previous module change was live. Restart twice with the same
        // source and once after a same-length data edit inside a dependency.
        const entry = join(root, cmd === 'vite' ? 'main.js' : 'pages/about.tsx');
        const pkg = join(root, 'node_modules', 'react', 'package.json');
        for (const phase of ['restart', 'source', 'dependency']) {
          if (phase === 'source')
            writeFileSync(
              entry,
              cmd === 'vite'
                ? "console.log('restart-source')"
                : 'export default function Page(){return <p>restart-source</p>}',
            );
          if (phase === 'dependency') {
            const input = readFileSync(pkg, 'utf8');
            const changed = input.replace('description', 'descriptioN');
            expect(changed).not.toBe(input);
            writeFileSync(pkg, changed);
          }
          const controller = new AbortController();
          start = performance.now();
          try {
            const h = await startPreview(
              {} as JobDefinition,
              context(controller.signal),
              planPreview(root, command, [], engine, access),
              owners,
              engine,
            );
            const events = owners.get(h)!.observe(h)[Symbol.asyncIterator]();
            const ready = (await events.next()).value;
            if (ready?.type !== 'output') throw Error('restart_missing_url');
            const restarted = ready.content.trim();
            const metrics = stats(phase);
            if (![...current!.keys()].some((n) => n.endsWith('.node')) && phase !== 'dependency') {
              expect(metrics.copiedFiles).toBe(0);
              expect(metrics.verifiedStoreFiles).toBe(cold.copiedFiles);
            }
            expect(metrics.hits).toBeGreaterThan(0);
            expect(metrics.readFiles).toBeLessThan(cold.readFiles);
            if (phase === 'dependency') {
              expect(
                Buffer.from(current!.get('node_modules/react/package.json')!).toString(),
              ).toContain('descriptioN');
              expect(metrics.readFiles).toBeGreaterThan(0);
            }
            expect(
              await (await fetch(restarted + (cmd === 'vite' ? 'main.js' : 'about'))).text(),
            ).toContain(
              phase === 'restart'
                ? cmd === 'vite'
                  ? 'fresh-module'
                  : 'fresh-page'
                : 'restart-source',
            );
            controller.abort();
            expect((await events.next()).value).toMatchObject({ result: { outcome: 'cancelled' } });
            await expect(fetch(restarted)).rejects.toThrow();
          } finally {
            controller.abort();
          }
        }
        if (cmd === 'vite') await compareCapture(root);
      } finally {
        removeTemporaryDirectory(root);
      }
    },
    360000,
  );

test('automatic project selection preserves explicit scope, command syntax and mode', () => {
  const parse = (command: string) => parseShellCommandInput({ command }, 'execute', true)!;
  const plain = parse('node main.js');
  expect(automaticProject(plain, true)).toBe('kite run main.js --project');
  expect(automaticProject(plain, false)).toBeUndefined();
  expect(automaticProject({ ...plain, access: { network: 'public' } }, true)).toBeUndefined();
  for (const command of [
    'node main.js; echo x',
    'node ../main.js',
    'node main.js --flag',
    'node /main.js',
  ])
    expect(automaticProject(parse(command), true)).toBeUndefined();
});

test('background has no ambient authority and npm lifecycle hooks cannot be dropped', () => {
  expect(
    parseShellCommandInput({ command: 'echo ok', background: true }, 'execute', true)
      ?.executionScope.network,
  ).toBe('none');
  expect(
    parseShellCommandInput(
      { command: 'npm run dev', background: true, network: 'none' },
      'execute',
      true,
    )?.access,
  ).toBeUndefined();
  const background = (command: string) =>
    parseShellCommandInput({ command, background: true }, 'execute', true)!;
  const task = background('node task.js');
  expect(task.access).toBeUndefined();
  expect(task.executionScope.network).toBe('none');
  expect(automaticProject(task, true)).toBe('kite run task.js --project');
  for (const cmd of ['node server.js', 'node app.cjs --port 8080', 'npm run dev'])
    expect(background(cmd).access).toEqual({ service: 'dev' });
  for (const [cmd, entry] of [
    ['pnpm dev --port 5200', 'pnpm dev'],
    ['npm run dev -- --port 5200', 'npm run dev'],
    ['yarn run dev --port 5200', 'yarn run dev'],
  ] as const) {
    expect(frameworkCommand(cmd)).toEqual({ entry, port: 5200 });
    expect(background(cmd).access).toEqual({ service: 'dev' });
    const manifest = new Map([
      ['package.json', Buffer.from(JSON.stringify({ scripts: { dev: 'vite' } }))],
    ]);
    expect(resolveFramework(entry, manifest)).toBe('vite');
  }
  for (const cmd of [
    'npm run dev --port 5200',
    'pnpm dev --host 0.0.0.0',
    'bun dev; echo x',
    'npm run dev -- --port 5200 --open',
  ])
    expect(frameworkCommand(cmd)).toBeUndefined();
  for (const scripts of [
    { dev: 'vite --host 0.0.0.0' },
    { predev: 'anything', dev: 'vite' },
    { dev: 'next dev', postdev: 'anything' },
  ]) {
    const manifest = new Map([['package.json', Buffer.from(JSON.stringify({ scripts }))]]);
    expect(() => resolveFramework('npm run dev', manifest)).toThrow();
  }
});

test.skipIf(!['win32', 'darwin'].includes(process.platform))(
  'a quoted working input needs the original host binding and can never be a publish target',
  async () => {
    const root = temporaryDirectory('kite-attachment-');
    const folder = '.kite-inputs/' + 'a'.repeat(64);
    const name = folder + '/input-project notes.txt';
    try {
      privateDirectory(join(root, folder));
      createPrivateText(join(root, name), 'selected');
      createPrivateText(join(root, 'main.js'), 'input');
      const command = "kite run main.js '" + name + "'";
      const parsed = parseShellCommandInput({ command }, 'execute', true)!;
      expect(parsed.access).toEqual({ read_paths: [name] });
      expect(
        parseShellCommandInput({ command: "kite run main.js > '" + name + "'" }, 'execute', true),
      ).toBeUndefined();
      const files = createWorkspaceFiles({ root, strictReads: true });
      const rootIdentity = await files.inspectRootIdentity!();
      const fileIdentity = (await files.inspectIdentity(name)).file!;
      await files.close();
      const engine = {
        digest: 'test',
        async evaluate(
          _source: string,
          _request: unknown,
          _signal: AbortSignal,
          inputs: Record<string, string> = {},
        ) {
          return inputs[name]!;
        },
      };
      const plan = planPreview(root, command, [], engine, parsed.access);
      for (const proof of [
        null,
        { rootIdentity, fileIdentity: { ...fileIdentity, inode: 'invalid' } },
        { rootIdentity, fileIdentity },
      ]) {
        const owners = new WeakMap<JobHandle, JobDefinition>();
        const h = await startPreview(
          {} as JobDefinition,
          context(new AbortController().signal, 'none'),
          plan,
          owners,
          engine,
          { resolveInput: async () => proof },
        );
        const events = [];
        for await (const e of owners.get(h)!.observe(h)) events.push(e);
        if (proof?.fileIdentity === fileIdentity)
          expect(events[0]).toMatchObject({ content: 'selected' });
        else expect(events[0]).toMatchObject({ result: { outcome: 'failed' } });
      }
    } finally {
      removeTemporaryDirectory(root);
    }
  },
);

test.skipIf(!['win32', 'darwin'].includes(process.platform))(
  'project fetch is on demand, single-use, exact and works over bounded frames',
  async () => {
    const root = temporaryDirectory('kite-net-');
    const hits: string[] = [];
    const server = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch(req) {
        hits.push(req.method + ' ' + new URL(req.url).pathname);
        return Response.json({ value: 'hello'.repeat(2000) });
      },
    });
    const target = 'http://127.0.0.1:' + server.port + '/data';
    const engine = runtime();
    const run = async (entry: string) => {
      const python = entry.endsWith('.py');
      const engine = runtime(python ? pythonScriptEngine : nativeScriptEngine);
      const command = python
        ? 'kite run ' + entry + ' --fetch ' + target
        : 'node ' + entry + ' ' + target;
      const access = parseShellCommandInput({ command, network: 'local' }, 'execute', true)?.access;
      expect(access).toEqual({ network: 'localhost' });
      const plan = planPreview(root, command, [], engine, access);
      const owners = new WeakMap<JobHandle, JobDefinition>();
      const h = await startPreview(
        {} as JobDefinition,
        context(new AbortController().signal),
        plan,
        owners,
        engine,
      );
      const events = [];
      for await (const e of owners.get(h)!.observe(h)) events.push(e);
      return events;
    };
    try {
      createPrivateText(join(root, 'unused.cjs'), "console.log('offline')");
      createPrivateText(
        join(root, 'main.mjs'),
        `
      const url=process.argv[2];
      const deny=async(...args)=>{try{await fetch(...args)}catch{return}throw Error('unexpected')};
      await deny(url+'x');await deny(url,{method:'POST'});await deny(url,{headers:{Cookie:'private'}});
      const response=await fetch(url);
      console.log(response.status,(await response.json()).value.length);
      await deny(url);
    `,
      );
      expect((await run('unused.cjs'))[0]).toMatchObject({ content: 'offline\n' });
      expect(hits).toEqual([]);
      const events = await run('main.mjs');
      expect(events[0]).toMatchObject({ content: '200 10000\n' });
      expect(events.at(-1)).toMatchObject({ result: { outcome: 'succeeded' } });
      expect(hits).toEqual(['GET /data']);
      createPrivateText(
        join(root, 'fetch.py'),
        "import json,sys\nprint(len(json.loads(fetch(sys.argv[1]))['value']))",
      );
      expect((await run('fetch.py'))[0]).toMatchObject({ content: '10000\n' });
      expect(hits).toEqual(['GET /data', 'GET /data']);
      for (const url of [target + '?q=x', target + ' ' + target, 'http://localhost:80/']) {
        expect(() =>
          planPreview(root, 'node main.mjs ' + url, [], engine, { network: 'localhost' }),
        ).toThrow();
      }
    } finally {
      server.stop(true);
      removeTemporaryDirectory(root);
    }
  },
  60000,
);

const pnpm = process.env.KITE_TEST_PNPM_PROJECT;
test.skipIf(!pnpm)(
  'pnpm installed Vite and Next load through the virtual store without host links',
  async () => {
    const controller = new AbortController();
    const start = performance.now();
    const snapshot = await projectInputs(launchIdentity(resolve(pnpm!)), [], controller.signal);
    console.info(
      'pnpm snapshot ms, reused files, bytes',
      Math.round(performance.now() - start),
      snapshot.reusedFiles,
      snapshot.reusedBytes,
    );
    expect(snapshot.reusedFiles).toBeGreaterThan(0);
    const files = snapshot.files;
    expect([...files.keys()].some((path) => path.includes('.pnpm/'))).toBeFalse();
    expect([...files.keys()].some((path) => path.endsWith('.node'))).toBeTrue();
    files.set(
      'vite.config.mjs',
      Buffer.from(`
      import { defineConfig } from 'vite';
      export default defineConfig({plugins:[{name:'fixture',transformIndexHtml(html){
        return html.replace('pnpm-vite','pnpm-vite-plugin');
      }}]});
    `),
    );
    files.set('index.html', Buffer.from('<html><body>pnpm-vite</body></html>'));
    files.set(
      'pages/index.js',
      Buffer.from("module.exports=()=>require('react').createElement('h1',null,'pnpm-next')"),
    );
    for (const [cmd, marker] of [
      ['vite', 'pnpm-vite-plugin'],
      ['next dev', 'pnpm-next'],
    ] as const) {
      const engine = runtime();
      const service = await engine.openService!(
        `let lastError='';
        console.error=(...args)=>{lastError=args.map(String).join(' ').slice(-1024)};
        ${frameworkHandler(cmd, '/fixture/', 5173)}
        const run=module.exports;
        module.exports=Object.assign((req,res)=>{
          const finish=res.end;
          res.end=function(body,...args){
            return finish.call(this,res.statusCode>=500?lastError||body:body,...args);
          };
          return run(req,res);
        },run);`,
        controller.signal,
        files,
      );
      try {
        const reply = JSON.parse(
          await service.request({ direct: true, method: 'GET', path: '/', query: '' }),
        );
        expect(reply.status).toBe(200);
        expect(reply.text).toContain(marker);
        if (cmd === 'vite') {
          for (const [path, member] of [
            ['react/index.js', 'default'],
            ['react/jsx-runtime.js', 'jsx'],
            ['react-dom/client.js', 'createRoot'],
          ]) {
            const result = JSON.parse(
              await service.request({
                direct: true,
                method: 'GET',
                path: '/node_modules/' + path,
                query: '',
              }),
            );
            expect(result.status, String(result.text).slice(-1024)).toBe(200);
            expect(result.text).toContain(member);
            expect(result.text).toContain('export');
          }
        }
      } finally {
        await service.close();
      }
    }
    controller.abort();
  },
  240000,
);

test.skipIf(!['win32', 'darwin'].includes(process.platform))(
  'sibling dependency reads hold one verified parent and enforce every leaf and aggregate budget',
  async () => {
    const root = temporaryDirectory('kite-package-group-');
    const files = createProjectFiles(
      {
        root,
        strictReads: true,
        protectReads: true,
        protectedPaths: ['lib/blocked.js'],
      },
      true,
    );
    const signal = new AbortController().signal;
    try {
      privateDirectory(join(root, 'lib'));
      for (const name of ['entry.js', 'peer.js', 'blocked.js'])
        createPrivateText(join(root, 'lib', name), 'hello');
      const read = (names: string[], remaining = 10) =>
        files.readSiblings('lib', names, signal, remaining);
      const multiple = Array.from({ length: 68 }, (_, i) => i + '.js');
      for (const name of multiple) createPrivateText(join(root, 'lib', name), 'x');
      expect((await read(multiple, 68)).map((item) => item.path)).toEqual(
        multiple.map((name) => 'lib/' + name),
      );
      await expect(read(multiple, 67)).rejects.toThrow('file_too_large');
      const pair = await read(['entry.js', 'peer.js']);
      expect(pair.map((f) => f.path)).toEqual(['lib/entry.js', 'lib/peer.js']);
      expect(pair[0]).toEqual(await files.readBytes('lib/entry.js', { maxBytes: 10 }));
      await expect(read(['entry.js', 'peer.js'], 9)).rejects.toThrow();
      for (const name of ['../peer.js', 'blocked.js', 'entry.js/', 'a/b'])
        await expect(read(['entry.js', name])).rejects.toThrow();
      linkSync(join(root, 'lib', 'peer.js'), join(root, 'lib', 'alias.js'));
      await expect(read(['entry.js', 'peer.js'])).rejects.toThrow();
      const cancel = new AbortController();
      cancel.abort();
      await expect(files.readSiblings('lib', ['entry.js'], cancel.signal, 10)).rejects.toThrow();
      expect((await read(['entry.js'])).length).toBe(1);
    } finally {
      await files.close();
      removeTemporaryDirectory(root);
    }
  },
);

test.skipIf(!pnpm)(
  'Next app dev compiles JSX and streams the real browser bundle without source writes',
  async () => {
    const controller = new AbortController();
    const { files } = await projectInputs(
      launchIdentity(resolve(pnpm!)),
      [],
      controller.signal,
      true,
      true,
    );
    files.set(
      'app/page.js',
      Buffer.from(
        `import fs from 'node:fs';export default function Page(){let result='writable';try{fs.writeFileSync('created.txt','x')}catch{result='read-only'}return <p>{process.env.KITE_FIXTURE_LABEL}-{result}</p>}`,
      ),
    );
    files.set(
      'app/layout.js',
      Buffer.from(
        'export default function Root({children}){return <html><body>{children}</body></html>}',
      ),
    );
    files.set(
      'app/client/page.tsx',
      Buffer.from(
        "'use client';export default function Counter(){const label:string='before';return <button>{label}</button>}",
      ),
    );
    files.set(
      'next.config.mjs',
      Buffer.from("export default {env:{KITE_FIXTURE_LABEL:'native-config'}}"),
    );
    nextCompilerInputs(files, '/fixture/');
    const service = await runtime().openService!(
      // This isolated fixture has no user data. Keep compiler diagnostics
      // out of production responses and report only a bounded excerpt on failure.
      `let diagnostics='';
      const write=process.stderr.write.bind(process.stderr);
      process.stderr.write=(chunk,...args)=>{
        diagnostics=(diagnostics+String(chunk)).slice(-8192);
        return write(chunk,...args);
      };
      ${frameworkHandler('next-app', '/fixture/', 5173)}
      const original=module.exports;
      module.exports=Object.assign((req,res)=>{
        const end=res.end;
        res.end=function(data,...args){
          const summary=diagnostics.replaceAll(process.cwd(),'<project>').slice(-2400);
          return end.call(this,res.statusCode>=500?summary:data,...args);
        };
        return original(req,res);
      },original);`,
      controller.signal,
      files,
      true,
    );
    try {
      const get = async (path: string) =>
        JSON.parse(await service.request({ method: 'GET', path, query: '', direct: true }));
      const index = await get('/');
      expect(index.status, String(index.text).slice(-2400)).toBe(200);
      expect(index.text).toContain('read-only');
      expect(index.text).toContain('native-config');
      expect(index.text).toContain('/fixture/_next/static/chunks/main-app.js');
      const bundle = await get('/_next/static/chunks/main-app.js');
      expect(bundle.status).toBe(200);
      expect(bundle.text.length).toBeGreaterThan(65536);
      expect((await get('/client')).text).toContain('before');
      const events = await service.update!(
        JSON.stringify([
          [
            'app/client/page.tsx',
            "'use client';export default function Counter(){const label:string='after';return <button>{label}</button>}",
          ],
        ]),
      );
      expect(events).toMatchObject([
        { action: 'built', hash: expect.stringMatching(/^[a-f0-9]+$/u) },
      ]);
      expect((await get('/client')).text).toContain('after');
    } finally {
      controller.abort();
      await service.close();
    }
  },
  240000,
);

test.skipIf(!['win32', 'darwin'].includes(process.platform))(
  'ordinary guest cannot create, overwrite or remove files in its disposable view',
  async () => {
    const files = new Map([['input.js', Buffer.from('original')]]);
    const output = await runtime().evaluate(
      `
 const fs=require('node:fs');let allowed=0;
 for(const op of [()=>fs.writeFileSync('created.js','x'),()=>fs.writeFileSync('input.js','x'),()=>fs.unlinkSync('input.js')]){
  try{op();allowed++}catch{}
 }
 console.log(allowed,fs.readFileSync('input.js','utf8'))`,
      null,
      new AbortController().signal,
      {},
      files,
    );
    expect(output).toBe('0 original\n');
  },
  30000,
);

const browserRoot = process.env.KITE_TEST_BROWSER_ROOT;
test.skipIf(!browserRoot)(
  'browser keeps React state across managed framework updates',
  async () => {
    const root = resolve(browserRoot!);
    expect(root.endsWith('kite-pnpm-project')).toBeTrue();
    for (const path of ['app', 'index.html', 'main.jsx', 'live.js', '.next'])
      expect(readdirSync(root)).not.toContain(path);
    privateDirectory(join(root, 'app'));
    createPrivateText(
      join(root, 'index.html'),
      '<html><body><div id="root"></div><script type="module" src="/main.jsx"></script></body></html>',
    );
    createPrivateText(join(root, 'live.js'), "export const label='origin'");
    createPrivateText(
      join(root, 'main.jsx'),
      `
 import React from 'react';
 import { createRoot } from 'react-dom/client';
 import { label } from './live.js';
 function Button({text}) {
   const [count,setCount]=React.useState(0);
   return <button onClick={()=>setCount(count+1)}>{text} {count}</button>;
 }
 const root=createRoot(document.getElementById('root'));
 root.render(<Button text={label}/>);
 if(import.meta.hot)import.meta.hot.accept('./live.js',m=>root.render(<Button text={m.label}/>));
 `,
    );
    createPrivateText(
      join(root, 'app/layout.js'),
      'export default function Layout({children}){return <html><body>{children}</body></html>}',
    );
    createPrivateText(
      join(root, 'app/page.js'),
      `
 'use client';
 import {useState,useEffect} from 'react';
 export default function Page(){
   const [count,setCount]=useState(0);
   const [ready,setReady]=useState(false);
   useEffect(()=>setReady(true),[]);
   return <button disabled={!ready} onClick={()=>setCount(count+1)}>origin {count}</button>;
 }
 `,
    );
    for (const cmd of ['vite', 'next dev']) {
      const engine = runtime(),
        abort = new AbortController(),
        owners = new WeakMap<JobHandle, JobDefinition>();
      try {
        const handle = await startPreview(
          {} as JobDefinition,
          context(abort.signal),
          planPreview(root, cmd, [], engine, { service: 'dev' }),
          owners,
          engine,
        );
        const stream = owners.get(handle)!.observe(handle)[Symbol.asyncIterator]();
        const first = (await stream.next()).value;
        if (first?.type !== 'output') throw Error('no browser URL');
        const url = first.content.trim();
        const child = Bun.spawn(
          [
            'node',
            resolve('tests/fixtures/unified-agent/framework-browser.mjs'),
            url,
            join(root, cmd === 'vite' ? 'live.js' : 'app/page.js'),
            cmd,
          ],
          { stdout: 'inherit', stderr: 'inherit' },
        );
        expect(await child.exited).toBe(0);
        abort.abort();
        expect((await stream.next()).value).toMatchObject({ result: { outcome: 'cancelled' } });
        await expect(fetch(url)).rejects.toThrow();
        expect(readdirSync(root)).not.toContain('.next');
      } finally {
        abort.abort();
      }
    }
  },
  420000,
);

test('project transport bounds compiler chunks and stops on cancellation', async () => {
  const data = Buffer.alloc(2 * 1024 * 1024 + 1, 42);
  const inputs = new Map([
    ['a.js', Buffer.alloc(0)],
    ['b.js', data],
    ['c.js', Buffer.from('x')],
  ]);
  const chunks: Buffer[] = [];
  const abort = new AbortController();
  await sendProject(
    inputs,
    async (chunk) => {
      chunks.push(chunk);
    },
    abort.signal,
  );
  expect(Math.max(...chunks.map((c) => c.length))).toBeLessThanOrEqual(1024 * 1024);
  const raw = Buffer.concat(chunks);
  let offset = 0;
  for (const [path, bytes] of inputs) {
    expect(raw.readUInt32LE(offset)).toBe(path.length);
    expect(raw.readUInt32LE(offset + 4)).toBe(bytes.length);
    offset += 8;
    expect(raw.toString('utf8', offset, offset + path.length)).toBe(path);
    offset += path.length;
    expect(raw.subarray(offset, offset + bytes.length).equals(bytes)).toBeTrue();
    offset += bytes.length;
  }
  expect(offset).toBe(raw.length);
  let writes = 0;
  await expect(
    sendProject(
      inputs,
      async () => {
        if (++writes === 2) abort.abort();
      },
      abort.signal,
    ),
  ).rejects.toThrow();
  expect(writes).toBe(2);
});

test.skipIf(!['win32', 'darwin'].includes(process.platform))(
  'bounded project image cannot transfer grants or caller mutations across captures',
  async () => {
    const root = temporaryDirectory('kite-dep-reuse-');
    const signal = new AbortController().signal;
    const packages = join(root, 'node_modules');
    try {
      for (const name of ['demo', 'transitive', 'unused']) {
        const dir = join(packages, name);
        privateDirectory(dir);
        createPrivateText(join(dir, 'index.js'), "module.exports='original'");
        createPrivateText(
          join(dir, 'package.json'),
          JSON.stringify(name === 'demo' ? { dependencies: { transitive: '*' } } : {}),
        );
      }
      const entry = join(root, 'main.js');
      createPrivateText(entry, "require('demo')");
      const take = (authority = 'scope', blocked: string[] = []) =>
        projectInputs(launchIdentity(root), blocked, signal, true, false, 'main.js', authority);
      const first = await take();
      const p = 'node_modules/transitive/index.js';
      expect(first.files.has('node_modules/unused/index.js')).toBeFalse();
      first.files.get(p)!.fill(0);
      const second = await take();
      expect(second.metrics?.hits).toBe(4);
      expect(Buffer.from(second.files.get(p)!).toString()).toContain('original');
      const [same, other] = await Promise.all([take(), take('separate-session')]);
      expect(same.metrics?.hits).toBe(4);
      expect(other.metrics?.hits).toBe(0);
      same.files.get(p)!.fill(0);
      expect(Buffer.from(other.files.get(p)!).toString()).toContain('original');
      expect((await take('reduced')).metrics?.hits).toBe(0);
      const protectedView = await take('reduced', [join(root, p)]);
      expect(protectedView.files.has(p)).toBeFalse();
      expect(protectedView.metrics?.hits).toBe(0);
      const fresh = await take();
      expect(fresh.metrics?.hits).toBe(0);
      writeFileSync(entry, 'require(process.argv[2])');
      expect((await take()).files.has('node_modules/unused/index.js')).toBeTrue();
      linkSync(join(root, p), join(root, 'hardlink'));
      await expect(take()).rejects.toThrow();
    } finally {
      removeTemporaryDirectory(root);
    }
  },
);

test.skipIf(!['win32', 'darwin'].includes(process.platform))(
  'generic script checks directory reuse and leaf invalidation across isolated launches',
  async () => {
    const root = temporaryDirectory('kite-resource-');
    const dir = join(root, 'node_modules', 'demo');
    const signal = new AbortController().signal;
    const engine = runtime();
    try {
      privateDirectory(dir);
      const main = join(root, 'main.js');
      const entry = join(dir, 'index.js');
      createPrivateText(main, "console.log(require('demo'))");
      createPrivateText(entry, "module.exports='alpha'");
      for (let i = 0; i < 410; i++)
        createPrivateText(join(dir, i + '.js'), '//' + 'x'.repeat(4094));
      const capture = (blocked: string[] = [], active = signal) =>
        projectInputs(launchIdentity(root), blocked, active, true, false, 'main.js', 'session');
      async function run(phase: string, expected: string) {
        const start = performance.now();
        const snapshot = await capture();
        const selected = scriptProject(snapshot.files, 'main.js', signal);
        const captured = performance.now();
        expect(await engine.evaluate("require('./main.js')", null, signal, {}, selected)).toBe(
          expected + '\n',
        );
        const metrics = projectMeasurements(selected)!;
        if (process.platform === 'win32') {
          const timing = scriptTimingUs(selected);
          expect(timing?.runner).toBeGreaterThan(0);
          console.log('Windows timingUs', JSON.stringify({ phase, ...timing }));
        }
        console.log(
          'Generic lifecycle',
          JSON.stringify({
            phase,
            ms: Math.round(performance.now() - start),
            capture: Math.round(captured - start),
            ...metrics,
          }),
        );
        expect(metrics.copiedFiles).toBe(1);
        expect(metrics.copiedBytes).toBe(22);
        return metrics;
      }
      const first = await run('cold', 'alpha');
      expect(first.scanned).toBe(412);
      const warm = await run('restart', 'alpha');
      expect(warm.scanned).toBe(0);
      expect(warm.indexed).toBe(412);
      expect(warm.readBytes).toBe(0);
      writeFileSync(main, "console.log('v2'+require('demo'))");
      expect((await run('source', 'v2alpha')).readFiles).toBe(0);
      writeFileSync(entry, "module.exports='bravo'");
      expect((await run('dependency', 'v2bravo')).readFiles).toBe(1);
      if (process.platform === 'win32') {
        const selected = scriptProject((await capture()).files, 'main.js', signal);
        // A plain map has no authority binding and always gets a fresh image.
        // Interleave identical script launches within this runner.
        for (const hit of [false, true, true, false]) {
          const variant = hit ? selected : new Map(selected);
          const before = performance.now();
          const body = await engine.evaluate(
            "const start=process.hrtime.bigint();require('./main.js');console.log(String((process.hrtime.bigint()-start)/1000n))",
            null,
            signal,
            {},
            variant,
          );
          const elapsed = Math.round((performance.now() - before) * 1000);
          const [value, micros] = body.trim().split(/\r?\n/u);
          expect(value).toBe('v2bravo');
          expect(Number(micros)).toBeGreaterThan(0);
          const timing = scriptTimingUs(variant)!;
          expect(timing.imageHit).toBe(Number(hit));
          expect(timing.verify).toBeGreaterThan(0);
          expect(timing.verifyCopy).toBeGreaterThan(0);
          expect(timing.copy === 0).toBe(hit);
          console.log(
            'Paired timingUs',
            JSON.stringify({ elapsed, user: Number(micros), ...timing }),
          );
        }
        await releaseIdleProject();
      }
      const extra = join(dir, 'extra.js');
      createPrivateText(extra, '//extra');
      expect((await capture()).files.has('node_modules/demo/extra.js')).toBeTrue();
      unlinkSync(extra);
      expect((await capture()).files.has('node_modules/demo/extra.js')).toBeFalse();
      const restricted = await capture([entry]);
      expect(restricted.metrics?.indexed).toBe(0);
      expect(restricted.files.has('node_modules/demo/index.js')).toBeFalse();
      const controller = new AbortController();
      const pending = capture([], controller.signal);
      controller.abort();
      await expect(pending).rejects.toThrow();
      expect((await capture()).metrics?.hits).toBe(0);
    } finally {
      removeTemporaryDirectory(root);
    }
  },
  60000,
);

test('offline script materialization keeps static edges and falls back before uncertain loads', () => {
  const signal = new AbortController().signal;
  const files: NodeProject = new Map();
  const add = (name: string, code: string) => files.set(name, Buffer.from(code));
  const select = () => scriptProject(files, 'main.mjs', signal);
  for (let i = 0; i < 35; i++) add('node_modules/pkg/' + i + '.js', '// unused');
  add('main.mjs', "import value from 'pkg'; console.log(value)");
  add('node_modules/pkg/package.json', '{"main":"lib/start.js"}');
  add('node_modules/pkg/lib/start.js', "module.exports=require('../data')");
  add('node_modules/pkg/data.json', '42');
  expect([...select().keys()]).toEqual([
    'main.mjs',
    'node_modules/pkg/package.json',
    'node_modules/pkg/lib/start.js',
    'node_modules/pkg/data.json',
  ]);
  for (const code of [
    "require('fs')",
    "import('./1.js')",
    'require(name)',
    "const read=require; read('./1')",
    "require.resolve('./1')",
    "require('./missing')",
    "require('node:module')",
    'globalThis.process',
    "require('./folder/')",
    'foo[',
  ]) {
    add('node_modules/pkg/lib/start.js', code);
    expect(select()).toBe(files);
  }
  add('node_modules/pkg/lib/start.js', 'module.exports=42');
  add('node_modules/pkg/package.json', '{"exports":"./lib/start.js"}');
  expect(select()).toBe(files);
  add('node_modules/pkg/package.json', '{"main":"lib/start.js"}');
  add('node_modules/pkg/node_modules/sub/index.js', 'module.exports=2');
  expect(select()).toBe(files);
  expect(() => scriptProject(files, 'main.mjs', AbortSignal.abort())).toThrow();
});

test.skipIf(!['win32', 'darwin'].includes(process.platform))(
  'real project capture retains indirect require before one isolated execution',
  async () => {
    const root = temporaryDirectory('kite-load-');
    try {
      const dir = join(root, 'node_modules', 'demo');
      privateDirectory(dir);
      createPrivateText(join(dir, 'index.js'), "module.exports='loaded'");
      for (let i = 0; i < 34; i++) createPrivateText(join(dir, i + '.js'), '// sibling');
      const main = join(root, 'main.js');
      createPrivateText(main, '');
      const signal = new AbortController().signal;
      const engine = runtime();
      for (const code of [
        "const load = require; console.log(load('demo'));",
        "console.log(require('demo'))",
        "const pkg='demo';console.log(require(pkg))",
      ]) {
        writeFileSync(main, code);
        const view = await projectInputs(
          launchIdentity(root),
          [],
          signal,
          true,
          false,
          'main.js',
          'same',
        );
        const selected = scriptProject(view.files, 'main.js', signal);
        expect(await engine.evaluate("require('./main.js')", null, signal, {}, selected)).toBe(
          'loaded\n',
        );
        expect(view.files.has('node_modules/demo/index.js')).toBeTrue();
        expect(selected.has('node_modules/demo/index.js')).toBeTrue();
      }
    } finally {
      removeTemporaryDirectory(root);
    }
  },
  60000,
);

test.skipIf(!['darwin', 'win32'].includes(process.platform))(
  'dynamic project restarts check the exclusive tree against current scope and bytes',
  async () => {
    const root = temporaryDirectory('kite-physical-');
    try {
      const engine = runtime();
      const dir = join(root, 'node_modules', 'fixture');
      privateDirectory(dir);
      const main = join(root, 'main.js');
      createPrivateText(main, "const load=require;console.log(load('fixture'))");
      const index = join(dir, 'index.js');
      createPrivateText(index, "module.exports='first'");
      for (let i = 0; i < 160; i++) createPrivateText(join(dir, i + '.js'), '//' + i);
      const signal = new AbortController().signal;
      const capture = async (blocked: string[] = []) =>
        scriptProject(
          (
            await projectInputs(
              launchIdentity(root),
              blocked,
              signal,
              true,
              false,
              'main.js',
              'scope',
            )
          ).files,
          'main.js',
          signal,
        );
      async function launch(phase: string, expected: string, hit: boolean, blocked: string[] = []) {
        const start = performance.now();
        const view = await capture(blocked);
        const output = await engine.evaluate("require('./main.js')", null, signal, {}, view);
        expect(output.trim()).toBe(expected);
        const stats = projectMeasurements(view)!;
        console.log(
          'Dynamic lifecycle',
          JSON.stringify({ phase, ms: Math.round(performance.now() - start), ...stats }),
        );
        const count = 161 - blocked.length;
        if (hit) {
          expect(stats.verifiedStoreFiles).toBe(count);
          expect(stats.copiedBytes).toBe(0);
          expect(stats.copiedFiles).toBe(0);
        } else expect(stats.copiedFiles).toBe(count);
      }
      await launch('cold', 'first', false);
      await launch('restart', 'first', true);
      writeFileSync(main, "const load=require;console.log('v2'+load('fixture'))");
      await launch('source', 'v2first', true);
      writeFileSync(index, "module.exports='other'");
      await launch('dependency', 'v2other', false);
      const check = await capture();
      const probe = await checkoutProject(check, signal);
      expect(probe?.request.hit).toBeTrue();
      writeFileSync(
        join(probe!.root.canonical, 'node_modules', 'fixture', 'index.js'),
        "module.exports='wrong'",
      );
      await probe!.finish(true);
      await expect(
        engine.evaluate("require('./main.js')", null, signal, {}, check),
      ).rejects.toThrow();
      expect(projectMeasurements(check)?.copiedFiles).toBe(0);
      await launch('after-taint', 'v2other', false);
      await launch('scope', 'v2other', false, [join(dir, '4.js')]);
      const view = await capture();
      const held = await checkoutProject(view, signal);
      expect(held?.request.hit).toBeFalse();
      try {
        expect(await checkoutProject(view, signal)).toBeUndefined();
        await launch('overlap', 'v2other', false);
      } finally {
        await held?.finish(false);
      }
      await expect(checkoutProject(view, AbortSignal.abort())).rejects.toThrow();
    } finally {
      await releaseIdleProject();
      removeTemporaryDirectory(root);
    }
  },
  60000,
);
