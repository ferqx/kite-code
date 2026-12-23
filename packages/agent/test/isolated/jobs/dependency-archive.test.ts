import { expect, test } from 'bun:test';
import { resolve } from 'node:path';
import { vfsRuntimeHashes, virtualProject } from '../../../src/jobs/dependency-archive';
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
test('dependency archive checks exact source and scope, rejects aliases and excludes native extensions', () => {
  const files = sample();
  const signal = new AbortController().signal;
  const build = (scope: string) => virtualProject(files, 'main.cjs', scope, signal);
  const cold = build('scope')!;
  expect(cold.project.size).toBe(2);
  expect(cold.hit).toBeFalse();
  cold.project.get('kite-dependencies.zip')!.fill(0);
  const warm = build('scope')!;
  expect(warm.hit).toBeTrue();
  expect(warm.project.get('kite-dependencies.zip')![0]).toBe(80);
  expect(build('narrowed')!.hit).toBeFalse();
  files.set('node_modules/pkg/native.node', Buffer.from('x'));
  expect(build('scope')).toBeUndefined();
  files.delete('node_modules/pkg/native.node');
  files.set('node_modules/pkg/INDEX.js', Buffer.from('x'));
  expect(() => build('scope')).toThrow('project_view_invalid');
});
test.skipIf(!binary)(
  'pinned Node opens an immutable disk ZIP inside native isolation and loads dynamic ESM from CJS',
  async () => {
    const node = launchIdentity(resolve(binary!), true);
    expect(vfsRuntimeHashes.has(node.digest!)).toBeTrue();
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
      const view = virtualProject(files, 'main.cjs', 'vfs-proof', signal)!;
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
    const { files } = await projectInputs(root, [], signal, true, false, 'next dev', 'vfs-pages');
    const entry = 'pages/index.js';
    files.set(
      entry,
      Buffer.from("module.exports=()=>require('react').createElement('h1',null,'served')"),
    );
    files.set(
      'pages/about.tsx',
      Buffer.from('export default function Page(){return <p>before</p>}'),
    );
    for (const phase of ['cold', 'restart']) {
      const start = performance.now();
      const view = virtualProject(files, entry, 'vfs-pages', signal)!;
      expect(view.hit).toBe(phase === 'restart');
      expect(view.archives).toBeLessThan(view.files);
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
            ms: Math.round(performance.now() - start),
            files: view.files,
            bytes: view.bytes,
            archives: view.archives,
            packed: view.packed,
          }),
        );
        const get = async (path: string) =>
          JSON.parse(await service.request({ method: 'GET', path, query: '', direct: true }));
        expect((await get('/')).text).toContain('served');
        expect((await get('/about')).text).toContain('before');
        await service.update!(
          JSON.stringify([
            ['pages/about.tsx', 'export default function Page(){return <p>after</p>}'],
          ]),
        );
        expect((await get('/about')).text).toContain('after');
      } finally {
        await service.close();
      }
    }
  },
  150000,
);
