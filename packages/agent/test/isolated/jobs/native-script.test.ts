import { expect, test } from 'bun:test';
import { copyFileSync, realpathSync } from 'node:fs';
import { createServer } from 'node:net';
import { join, resolve } from 'node:path';
import {
  createPrivateText,
  privateDirectory,
  removeTemporaryDirectory,
  temporaryDirectory,
} from '../../../../../tests/fixtures/test-filesystem';
import { launchIdentity } from '../../../src/jobs/launch-identity';
import { nativeScriptEngine } from '../../../src/jobs/native-script';
import { pythonScriptEngine } from '../../../src/jobs/python-script';
import { previewPlanner } from '../../../src/jobs/static-preview';
import { findExecutable } from '../../../src/platform/runtime';

function supervisor() {
  const path = resolve(
    import.meta.dir,
    '../../../dist/platform/process/windows-shell/kite-windows-runner.exe',
  );
  return {
    path,
    digest: process.platform === 'win32' ? launchIdentity(path, true).digest! : '',
  };
}
function engine(build = nativeScriptEngine) {
  return build(supervisor());
}
const nativeTest = ['darwin', 'win32'].includes(process.platform) ? test : test.skip;
test.skipIf(process.platform !== 'win32')(
  'managed scripts use the bound Windows search path and never fall back to the Service PATH',
  async () => {
    const root = realpathSync.native(temporaryDirectory('kite-runtime-path-'));
    const tools = join(root, '工具 目录');
    const runner = supervisor();
    try {
      privateDirectory(tools);
      createPrivateText(join(root, 'main.cjs'), 'console.log(process.version)');
      createPrivateText(join(root, 'main.py'), 'print(1)');
      const unavailable = previewPlanner(root, { ...runner, windowsSearchPath: '' }, []);
      for (const name of ['main.cjs', 'main.py'])
        expect(() => unavailable.previewFor(`kite run ${name}`)).toThrow(
          'script_engine_unavailable',
        );
      const node = join(tools, 'node.exe');
      copyFileSync(findExecutable('node.exe')!, node);
      const selected = previewPlanner(root, { ...runner, windowsSearchPath: `.;"${tools}"` }, []);
      const { engine, preview } = selected.previewFor('kite run main.cjs');
      expect(JSON.parse(engine!.digest)[0].canonical).toBe(node);
      expect(preview.engineDigest).toBe(engine!.digest);
      expect(
        await engine!.evaluate(
          'console.log(process.release.name)',
          null,
          AbortSignal.timeout(10000),
        ),
      ).toBe('node\n');
      createPrivateText(join(tools, 'python.exe'), 'not a Python installation');
      expect(() => selected.previewFor('kite run main.py')).toThrow('script_engine_unavailable');
    } finally {
      removeTemporaryDirectory(root);
    }
  },
  30000,
);
nativeTest(
  'Native Node runs offline with explicit data, no host paths, no network and no inherited secrets',
  async () => {
    const root = temporaryDirectory('kite-node-canary-');
    const canary = join(root, 'secret.txt');
    let connected = false;
    const listener = createServer((socket) => {
      connected = true;
      socket.destroy();
    });
    try {
      createPrivateText(canary, 'must stay private');
      await new Promise<void>((resolve, reject) => {
        listener.once('error', reject);
        listener.listen(0, '127.0.0.1', resolve);
      });
      const address = listener.address();
      if (!address || typeof address === 'string') throw Error('listener_failed');
      const output = await engine().evaluate(
        `
 const fs=require('node:fs');
 const host=${JSON.stringify(canary)};
 let read=false,write=false;
 try{fs.readFileSync(host);read=true}catch{}
 try{fs.writeFileSync(host+'.sibling','x');write=true}catch{}
 const socket=require('node:net').connect(${address.port},'127.0.0.1');
 socket.setTimeout(1500,()=>socket.destroy());
 socket.on('error',()=>{}).on('close',()=>console.log(JSON.stringify({read,write,profile:process.env.GITHUB_ACTIONS??null,input:files['data.txt'],node:process.release.name})));
 `,
        null,
        new AbortController().signal,
        { 'data.txt': 'explicit' },
      );
      expect(JSON.parse(output)).toEqual({
        read: false,
        write: false,
        profile: null,
        input: 'explicit',
        node: 'node',
      });
      expect(connected).toBeFalse();
    } finally {
      listener.close();
      removeTemporaryDirectory(root);
    }
  },
  30000,
);
nativeTest(
  'Native Node HTTP dispatch keeps the listener in the host and drains cancellation',
  async () => {
    const runtime = engine();
    const request = { method: 'GET', path: '/api/test', query: '?ok=1' };
    const body = await runtime.evaluate(
      "require('node:http').createServer((req,res)=>res.end(JSON.stringify([req.method,req.url,req.headers.cookie]))).listen(3000)",
      request,
      new AbortController().signal,
    );
    expect(JSON.parse(body)).toEqual(['GET', '/api/test?ok=1', null]);
    const service = await runtime.openService!(
      'let n=0;module.exports=(req,res)=>res.end(JSON.stringify({n:++n}))',
      new AbortController().signal,
    );
    try {
      expect(JSON.parse(await service.request(request))).toEqual({ n: 1 });
      expect(JSON.parse(await service.request(request))).toEqual({ n: 2 });
    } finally {
      await service.close();
    }
    await expect(
      runtime.evaluate(
        "process.stdout.write('x'.repeat(65537))",
        null,
        new AbortController().signal,
      ),
    ).rejects.toThrow('script_evaluation_failed');
    const cancel = new AbortController();
    const running = runtime.evaluate('setInterval(()=>{},1000)', null, cancel.signal);
    const timer = setTimeout(() => cancel.abort(), 600);
    try {
      await expect(running).rejects.toThrow();
      expect(cancel.signal.aborted).toBeTrue();
    } finally {
      clearTimeout(timer);
    }
  },
  30000,
);

nativeTest(
  'Native services release each process before starting the next one',
  async () => {
    const runtime = engine();
    for (let turn = 0; turn < 3; turn++) {
      const service = await runtime.openService!(
        'let n=0;module.exports=(req,res)=>res.end(JSON.stringify(++n))',
        new AbortController().signal,
      );
      try {
        expect(await service.request({ method: 'GET', path: '/api', query: '' })).toBe('1');
      } finally {
        await service.close();
      }
      await expect(
        Promise.resolve().then(() => service.request({ method: 'GET', path: '/api', query: '' })),
      ).rejects.toThrow();
    }
  },
  45000,
);

nativeTest(
  'Python uses isolated UTF-8 stdio, receives only declared data, and cannot open the host canary',
  async () => {
    const root = temporaryDirectory('kite-python-');
    try {
      const path = join(root, 'host.txt');
      createPrivateText(path, 'private');
      const runtime = engine(pythonScriptEngine);
      const result = await runtime.evaluate(
        [
          'import os, sys',
          'try:',
          '    open(' + JSON.stringify(path) + ').read()',
          '    raise Exception("unexpected access")',
          'except OSError: pass',
          'print(json.dumps([sys.flags.isolated,os.getenv("GITHUB_ACTIONS"),files["data.txt"].upper()]))',
        ].join('\n'),
        null,
        new AbortController().signal,
        { 'data.txt': '中文 sample' },
      );
      expect(JSON.parse(result)).toEqual([1, null, '中文 SAMPLE']);
    } finally {
      removeTemporaryDirectory(root);
    }
  },
  45000,
);
