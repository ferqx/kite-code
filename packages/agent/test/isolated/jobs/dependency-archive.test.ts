import { expect, test } from 'bun:test';
import { readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { createPrivateText, privateDirectory } from '../../../../../tests/fixtures/test-filesystem';
import { verifiedVfsRuntime, virtualProject } from '../../../src/jobs/dependency-archive';
import { frameworkHandler } from '../../../src/jobs/framework-service';
import { launchIdentity } from '../../../src/jobs/launch-identity';
import { openVirtualPages, runMac, runWindows } from '../../../src/jobs/native-script';
import { projectInputs } from '../../../src/jobs/node-project';

const binary = process.env.KITE_TEST_NODE_VFS;
function sample() {
  const project = new Map<string, Uint8Array>();
  project.set(
    'main.cjs',
    Buffer.from(`
 const fs=require('node:fs'),path=require('node:path');
 const item= require.resolve('pkg');
 if(require('pkg')!=='common')throw Error('bad require');
 for(const file of [item, path.resolve('kite-dependencies.zip')]){
  let denied=false;
  try{fs.writeFileSync(file,'changed')}catch{denied=true}
  if(!denied)throw Error('unexpected write');
 }
 if(fs.existsSync(path.resolve('node_modules/pkg')))throw Error('physical projection');
 import('pkg/lazy.mjs').then(m=>console.log(m.default)).catch(e=>{console.error(e);process.exitCode=1});
 `),
  );
  project.set('node_modules/pkg/index.js', Buffer.from("module.exports='common'"));
  project.set('node_modules/pkg/lazy.mjs', Buffer.from("export default 'dynamic'"));
  for (let i = 0; i < 512; i++)
    project.set('node_modules/pkg/extra' + i + '.js', Buffer.alloc(8192, 65));
  return project;
}
test('dependency archive checks exact source and scope, rejects aliases and excludes native extensions', async () => {
  const files = sample();
  const signal = new AbortController().signal;
  const build = (scope: string) => virtualProject(files, 'main.cjs', scope, signal);
  const cold = (await build('scope'))!;
  expect(cold.project.size).toBe(2);
  expect(cold.hit).toBeFalse();
  cold.project.get('kite-dependencies.zip')!.fill(0);
  const warm = (await build('scope'))!;
  expect(warm.hit).toBeTrue();
  expect(warm.project.get('kite-dependencies.zip')![0]).toBe(80);
  expect((await build('narrowed'))!.hit).toBeFalse();
  files.set('node_modules/pkg/native.node', Buffer.from('x'));
  expect(await build('scope')).toBeUndefined();
  files.delete('node_modules/pkg/native.node');
  files.set('node_modules/pkg/INDEX.js', Buffer.from('x'));
  await expect(build('scope')).rejects.toThrow('project_view_invalid');
});
test.skipIf(!binary)(
  'pinned Node opens an immutable disk ZIP inside native isolation and loads dynamic ESM from CJS',
  async () => {
    const node = launchIdentity(resolve(binary!), true);
    expect(verifiedVfsRuntime(node.digest!)).toBeTrue();
    const signal = new AbortController().signal;
    const files = sample();
    const runner =
      process.platform === 'win32'
        ? launchIdentity(
            resolve(
              import.meta.dir,
              '../../../dist/platform/process/windows-shell/kite-windows-runner.exe',
            ),
            true,
          )
        : undefined;
    for (const phase of ['cold', 'restart', 'source', 'dependency']) {
      if (phase === 'source')
        files.set(
          'main.cjs',
          Buffer.from("console.log('changed');" + files.get('main.cjs')!.toString()),
        );
      if (phase === 'dependency')
        files.set('node_modules/pkg/lazy.mjs', Buffer.from("export default 'updated'"));
      const start = performance.now();
      const view = (await virtualProject(files, 'main.cjs', 'vfs-proof', signal))!;
      expect(view.hit).toBe(phase === 'restart' || phase === 'source');
      // Instrument only this fixture. Archive validation reads compressed bytes;
      // the 512 unrequested members must never be opened by the provider.
      const instrumented = view.source.replace(
        'if(!provider.readonly)',
        `
    const opened=new Set();
    for(const operation of ['open','openSync']){
      const original=provider[operation].bind(provider);
      provider[operation]=(name,...args)=>{opened.add(String(name));return original(name,...args)};
    }
    process.once('beforeExit',()=>{
     if(![...opened].some(p=>p.endsWith('lazy.mjs'))||[...opened].some(p=>p.includes('extra')))process.exitCode=1;
     console.log('provider opens',opened.size);
    });
    if(!provider.readonly)`,
      );
      const output = runner
        ? await runWindows(node, runner, instrumented, signal, view.project, false, true)
        : await runMac(node, instrumented, signal, view.project, undefined, true);
      const result = output.replace(/provider opens \d+\n$/u, '');
      console.info('VFS usage', output.trim().split('\n').at(-1));
      expect(result).toBe(
        (['source', 'dependency'].includes(phase) ? 'changed\n' : '') +
          (phase === 'dependency' ? 'updated' : 'dynamic') +
          '\n',
      );
      console.info(
        'VFS',
        phase,
        JSON.stringify({
          ms: Math.round(performance.now() - start),
          hit: view.hit,
          files: view.files,
          bytes: view.bytes,
          archives: 1,
          packed: view.packed,
        }),
      );
    }
  },
  120000,
);

const installation = process.env.KITE_TEST_PNPM_PROJECT;
test.skipIf(!installation || !binary)(
  'VFS Pages renderer resolves real framework dependencies and updates TSX without a new guest',
  async () => {
    const node = launchIdentity(resolve(binary!), true);
    const runner =
      process.platform === 'win32'
        ? launchIdentity(
            resolve(
              import.meta.dir,
              '../../../dist/platform/process/windows-shell/kite-windows-runner.exe',
            ),
            true,
          )
        : undefined;
    const signal = new AbortController().signal;
    const root = launchIdentity(resolve(installation!));

    // Use only the fresh tree built by stage-pnpm-project.ts, never a
    // package manager store or a user's installation.
    expect(basename(root.canonical)).toBe('kite-pnpm-project');
    const modules = join(root.canonical, 'node_modules');
    expect(realpathSync.native(modules)).toBe(modules);
    expect(readdirSync(root.canonical)).not.toContain('pages');
    expect(readdirSync(modules)).not.toContain('kite-vfs-data');
    privateDirectory(join(root.canonical, 'pages'));
    privateDirectory(join(modules, 'kite-vfs-data'));
    const entry = 'pages/index.js';
    const live = join(root.canonical, entry);
    const leaf = join(modules, 'kite-vfs-data/index.js');
    const source = (text: string) =>
      "module.exports=()=>require('react').createElement('h1',null,'" +
      text +
      "-'+require('kite-vfs-data'))";
    createPrivateText(live, source('served'));
    createPrivateText(leaf, "module.exports='alpha'");
    createPrivateText(
      join(root.canonical, 'pages/about.tsx'),
      'export default function Page(){return <p>before</p>}',
    );
    for (const phase of ['cold', 'restart', 'source', 'dependency']) {
      if (phase === 'source') writeFileSync(live, source('edited'));
      if (phase === 'dependency') writeFileSync(leaf, "module.exports='bravo'");
      const begin = performance.now();
      const { files, metrics } = await projectInputs(
        root,
        [],
        signal,
        true,
        false,
        'next dev',
        'vfs-pages',
      );
      const captured = performance.now();
      const changed = phase === 'source' || phase === 'dependency';
      if (phase === 'dependency') expect(metrics?.readFiles).toBe(1);
      if (phase === 'restart' || phase === 'source') expect(metrics?.readFiles).toBe(0);
      const view = (await virtualProject(files, entry, 'vfs-pages', signal))!;
      expect(view.hit).toBe(phase === 'restart' || phase === 'source');
      if (phase === 'dependency') expect(view.reused).toBe(view.archives - 1);
      expect(view.archives).toBeLessThan(view.files);
      const sending = performance.now();
      const service = await openVirtualPages(
        node,
        runner,
        frameworkHandler('next dev', '/probe/', 1234),
        signal,
        view,
      );
      try {
        console.info(
          'VFS Pages',
          phase,
          JSON.stringify({
            ms: Math.round(performance.now() - begin),
            capture: Math.round(captured - begin),
            pack: Math.round(sending - captured),
            transferAndBoot: Math.round(performance.now() - sending),
            reused: view.reused,
            ...metrics,
            files: view.files,
            bytes: view.bytes,
            archives: view.archives,
            packed: view.packed,
          }),
        );
        const get = async (path: string) =>
          JSON.parse(await service.request({ method: 'GET', path, query: '', direct: true }));
        expect((await get('/')).text).toContain(
          (changed ? 'edited' : 'served') + (phase === 'dependency' ? '-bravo' : '-alpha'),
        );
        expect((await get('/about')).text).toContain('before');
        await service.update!(
          JSON.stringify([
            ['pages/about.tsx', 'export default function Page(){return <p>after</p>}'],
          ]),
        );
        expect((await get('/about')).text).toContain('after');
        await service.update!(JSON.stringify([[entry, source('incremental')]]));
        expect((await get('/')).text).toContain('incremental-');
      } finally {
        await service.close();
      }
    }
  },
  150000,
);

test('concurrent image leases remain separate and cancellation discards partially packed data', async () => {
  const files = sample();
  files.set('node_modules/pkg/other.js', Buffer.alloc(9 * 1024 * 1024, 89));
  const abort = new AbortController();
  const first = virtualProject(files, 'main.cjs', 'canceled', abort.signal);
  abort.abort();
  await expect(first).rejects.toThrow();
  const take = (scope: string) =>
    virtualProject(files, 'main.cjs', scope, new AbortController().signal);
  const [a, b] = await Promise.all([take('canceled'), take('independent')]);
  expect(a!.reused).toBe(0);
  expect(b!.reused).toBe(0);
  a!.project.get('kite-dependencies.zip')!.fill(0);
  expect(b!.project.get('kite-dependencies.zip')![0]).toBe(80);
});
