import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { confinedProfile } from '../execution-runtime/seatbelt';
import {
  startWindowsOwnedChild,
  WindowsOwnedChildStartError,
} from '../platform/process/windows-owned-child';
import { findExecutable } from '../platform/runtime';
import { verifiedVfsRuntime, virtualProject } from './dependency-archive';
import {
  type LaunchIdentity,
  launchIdentity,
  removeRuntimeTempAsync,
  verifyLaunchIdentities,
} from './launch-identity';
import { materialize, type NodeProject, sendProject, verifiedStore } from './node-project';
import { checkoutProject, checkoutRuntime, macProjectLease } from './project-lease';
import { networkGuest, type ScriptNetwork, scriptBroker } from './script-network';
import type { ScriptEngine } from './static-preview';

async function collect(input: AsyncIterable<Uint8Array>, limit: number) {
  const parts: Buffer[] = [];
  let length = 0;
  for await (const bytes of input) {
    length += bytes.length;
    if (length <= limit) parts.push(Buffer.from(bytes));
  }
  if (length > limit) throw Error('script_output_limit');
  return new TextDecoder('utf8', { fatal: true }).decode(Buffer.concat(parts));
}

function frameFor(value: unknown) {
  const bytes = Buffer.from(JSON.stringify(value));
  const frame = Buffer.alloc(4 + bytes.length);
  frame.writeUInt32LE(bytes.length);
  bytes.copy(frame, 4);
  return frame;
}
async function sendFrame(owner: Awaited<ReturnType<typeof ownedRunner>>, frame: Buffer) {
  for (let offset = 0; offset < frame.length; offset += 524288)
    await owner.writeStdin(frame.subarray(offset, offset + 524288));
}

async function ownedRunner(runner: LaunchIdentity, python = false, projectTransfer = false) {
  const temp = realpathSync.native(tmpdir());
  const { SystemRoot, SystemDrive } = process.env;
  if (!SystemRoot || !SystemDrive) throw Error('script_environment_unavailable');
  let owner: ReturnType<typeof startWindowsOwnedChild>;
  try {
    owner = startWindowsOwnedChild({
      executable: runner.canonical,
      argv: [python ? '--appcontainer-python' : '--appcontainer-node'],
      cwd: temp,
      env: { SystemRoot, SystemDrive, TEMP: temp, TMP: temp },
      stdin: 'pipe',
      projectTransfer: projectTransfer ? true : undefined,
    });
  } catch (error) {
    if (error instanceof WindowsOwnedChildStartError) await error.cleanup;
    throw error;
  }
  return owner;
}

const timings = new WeakMap<NodeProject, Record<string, number>>();
export function scriptTimingUs(project: NodeProject) {
  return timings.get(project);
}
export async function runWindows(
  node: LaunchIdentity,
  runner: LaunchIdentity,
  source: string,
  signal: AbortSignal,
  project?: NodeProject,
  python = false,
  vfs = false,
) {
  const lease = project && !python && !vfs ? await checkoutProject(project, signal) : undefined;
  let runtime: Awaited<ReturnType<typeof checkoutRuntime>>;
  let success = false;
  try {
    if (project && !python && !vfs) runtime = await checkoutRuntime(project, node.digest, signal);
    signal.throwIfAborted();
    const payload = lease?.files ?? project;
    const start = performance.now();
    const owner = await ownedRunner(runner, python, !!project);
    const owned = performance.now();
    const frame = frameFor({
      node: node.canonical,
      digest: node.digest,
      source,
      modules: payload?.size,
      store: lease?.request,
      image: runtime && { id: runtime.id, hit: runtime.hit },
      ...(vfs ? { vfs: true } : {}),
    });
    const child = owner;
    const stop = () => {
      void child.endStdin().catch(() => {});
    };
    const deadline = setTimeout(
      () => void child.stop({ graceMs: 0 }).catch(() => {}),
      project ? 120000 : 25000,
    );
    signal.addEventListener('abort', stop, { once: true });
    const reads = Promise.allSettled([collect(child.stdout, 900000), collect(child.stderr, 4096)]);
    async function closeChild() {
      try {
        const evidence = await child.stop({ graceMs: 0 });
        await reads;
        await child.close();
        const final = child.readEvidence();
        if (!evidence.job.treeStopped || !final.closed || final.closeUnknown) throw Error();
      } catch {
        throw Error('script_cleanup_unknown');
      }
    }
    try {
      signal.throwIfAborted();
      try {
        await sendFrame(child, frame);
        if (payload) await sendProject(payload, (b) => sendFrame(child, b), signal);
      } catch {
        // A rejected module closes the input pipe before the host finishes.
        // Let the original owner finish cleanup and collect its diagnostic.
        stop();
      }
      const sent = performance.now();
      const exit = await child.exited;
      const [out, err] = await reads;
      if (exit !== 0 || out.status !== 'fulfilled' || err.status !== 'fulfilled') {
        const diagnostic = err.status === 'fulfilled' ? err.value : '';
        const code = /^kite-windows-runner: ([a-z_]+)/u.exec(diagnostic)?.[1] ?? 'no_receipt';
        throw Error('script_cleanup_unknown', { cause: Error('runner exit ' + exit + ' ' + code) });
      }
      let receipt: {
        timingUs?: Record<string, number>;
        stopped: unknown;
        exit: unknown;
        stdout: unknown;
        stderr: unknown;
      };
      try {
        receipt = JSON.parse(out.value);
      } catch {
        throw Error('script_cleanup_unknown');
      }
      if (receipt?.stopped !== true) throw Error('script_cleanup_unknown');
      if (receipt.exit !== 0 || typeof receipt.stdout !== 'string')
        throw Error('script_evaluation_failed', {
          cause: Error(
            'Interpreter exit ' + receipt.exit + ' ' + String(receipt.stderr).slice(0, 512),
          ),
        });
      if (project && receipt.timingUs)
        timings.set(project, {
          ...receipt.timingUs,
          hostStart: Math.round((owned - start) * 1000),
          hostSend: Math.round((sent - owned) * 1000),
          hostExit: Math.round((performance.now() - start) * 1000),
        });
      if (project && lease?.request.hit)
        verifiedStore(project, lease.request.count, lease.request.bytes);
      success = true;
      return receipt.stdout as string;
    } finally {
      signal.removeEventListener('abort', stop);
      clearTimeout(deadline);
      const closing = performance.now();
      const completed = success;
      success = false;
      await closeChild();
      success = completed;
      const timing = project && timings.get(project);
      if (timing) timing.hostClose = Math.round((performance.now() - closing) * 1000);
    }
  } finally {
    try {
      await lease?.finish(success && !signal.aborted);
    } finally {
      await runtime?.finish(success && !signal.aborted);
    }
  }
}

function macNode(
  node: LaunchIdentity,
  dir: LaunchIdentity,
  args: string[],
  project?: NodeProject,
  framework?: string,
  nextDev = false,
) {
  // Homebrew distributes Node and its dynamic libraries as separate kegs.
  // Permit mapping only shared libraries, not arbitrary files in the prefix.
  const linked = /^\/(?:opt\/homebrew|usr\/local)\/Cellar\/node(?:@\d+)?\//u.test(node.canonical)
    ? String.raw`
(allow file-read-metadata (subpath "/opt/homebrew/Cellar") (subpath "/opt/homebrew/opt") (subpath "/usr/local/Cellar") (subpath "/usr/local/opt"))
(allow file-read* file-map-executable (regex #"^/(opt/homebrew|usr/local)/(Cellar|opt)/[^/]+/([^/]+/)?lib/[^/]+[.]dylib$"))`
    : '';
  const profile =
    confinedProfile(
      dir.canonical,
      dir.canonical,
      framework ? [framework, dir.canonical] : [dir.canonical],
      [node.canonical],
      [],
    ) +
    (framework ? '\n(allow file-map-executable (subpath ' + JSON.stringify(framework) + '))' : '') +
    linked +
    [...(project?.keys() ?? [])]
      .filter((p) => p.endsWith('.node'))
      .map(
        (p) =>
          '\n(allow file-map-executable (literal ' + JSON.stringify(join(dir.canonical, p)) + '))',
      )
      .join('') +
    '\n(deny network*)' +
    (nextDev
      ? '\n(allow file-write* file-write-create file-write-unlink (subpath ' +
        JSON.stringify(join(dir.canonical, '.next')) +
        '))'
      : '');
  return spawn(
    '/usr/bin/sandbox-exec',
    framework
      ? ['-p', profile, node.canonical, '-I', '-S', '-B', '-X', 'utf8', ...args]
      : [
          '-p',
          profile,
          node.canonical,
          nextDev ? '--max-old-space-size=512' : '--max-old-space-size=192',
          '--input-type=commonjs',
          ...args,
        ],
    {
      cwd: dir.canonical,
      env: {
        HOME: dir.canonical,
        TMPDIR: dir.canonical,
        PATH: '/usr/bin:/bin',
        OPENSSL_CONF: '/dev/null',
      },
      stdio: 'pipe',
    },
  );
}
export async function runMac(
  node: LaunchIdentity,
  source: string,
  signal: AbortSignal,
  project?: NodeProject,
  framework?: string,
  vfs = false,
) {
  const dir = launchIdentity(mkdtempSync(join(realpathSync.native(tmpdir()), 'kite-node-')));
  let lease: Awaited<ReturnType<typeof macProjectLease>>;
  let success = false;
  try {
    if (project) {
      if (!framework && !vfs) lease = await macProjectLease(dir, project, signal);
      await materialize(dir.canonical, lease?.files ?? project, signal);
      if (lease?.request.hit) verifiedStore(project, lease.request.count, lease.request.bytes);
    }
    signal.throwIfAborted();
    const child = macNode(node, dir, vfs ? ['--experimental-vfs', '-'] : ['-'], project, framework);
    const kill = () => {
      child.kill('SIGKILL');
    };
    const timer = setTimeout(kill, 15000);
    signal.addEventListener('abort', kill, { once: true });
    try {
      const end = new Promise<number | null>((resolve, reject) => {
        child.once('error', reject);
        child.once('close', resolve);
      });
      const streams = Promise.allSettled([
        collect(child.stdout, 65536),
        collect(child.stderr, 65536),
      ]);
      child.stdin.on('error', () => {});
      child.stdin.end(source);
      const code = await end;
      const [out, err] = await streams;
      if (code !== 0 || out.status !== 'fulfilled' || err.status !== 'fulfilled')
        throw Error('script_evaluation_failed', {
          cause: Error(
            'Interpreter exit ' +
              code +
              ' ' +
              (err.status === 'fulfilled' ? err.value.slice(0, 512) : 'stderr unavailable'),
          ),
        });
      success = true;
      return out.value;
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', kill);
    }
  } finally {
    try {
      await lease?.finish(success && !signal.aborted);
    } finally {
      await removeRuntimeTempAsync(dir);
    }
  }
}

export type ScriptSupervisor = { path: string; digest: string; windowsSearchPath?: string };

export function nativeScriptEngine(supervisor: ScriptSupervisor): ScriptEngine {
  const path =
    process.platform === 'win32'
      ? findExecutable('node.exe', supervisor.windowsSearchPath)
      : findExecutable('node');
  if (!path || !['win32', 'darwin'].includes(process.platform))
    throw Error('script_engine_unavailable');
  const node = launchIdentity(path, true);
  const runner = process.platform === 'win32' ? launchIdentity(supervisor.path, true) : undefined;
  if (runner && runner.digest !== supervisor.digest) throw Error('script_runner_changed');
  return {
    native: true,
    async openService(source, signal, project, nextDev, pages) {
      verifyLaunchIdentities(runner ? [runner, node] : [node]);
      if (pages && !nextDev && project && node.digest && verifiedVfsRuntime(node.digest)) {
        const view = await virtualProject(project, pages.entry, pages.authority, signal);
        if (view) return openVirtualPages(node, runner, source, signal, view);
      }
      return openService(node, runner, source, signal, project, undefined, nextDev);
    },
    digest: JSON.stringify([node, runner]),
    async evaluate(source, request, signal, inputs = {}, project, network, selection) {
      signal.throwIfAborted();
      verifyLaunchIdentities(runner ? [runner, node] : [node]);
      if (network) {
        if (request || !project) throw Error('script_scope_denied');
        const guest = await openService(node, runner, '', signal, project, network);
        try {
          const result = JSON.parse(await guest.request({ method: 'GET', path: '/', query: '' }));
          if (typeof result !== 'string' || result.includes('\0'))
            throw Error('script_output_invalid');
          return result;
        } finally {
          await guest.close();
        }
      }
      if (request) {
        const instance = await openService(node, runner, source, signal);
        try {
          return await instance.request(request);
        } finally {
          await instance.close();
        }
      }
      const view =
        selection && project && node.digest && verifiedVfsRuntime(node.digest)
          ? await virtualProject(project, selection.entry, selection.authority, signal)
          : undefined;
      const code =
        'const files=Object.freeze(JSON.parse(' +
        JSON.stringify(JSON.stringify(inputs)) +
        '));\n' +
        (view?.source ?? source);

      const output = await (runner
        ? runWindows(node, runner, code, signal, view?.project ?? project, false, !!view)
        : runMac(node, code, signal, view?.project ?? project, undefined, !!view));
      signal.throwIfAborted();
      if (output.includes('\0') || Buffer.byteLength(output) > 65536)
        throw Error('script_output_limit');

      return output;
    },
  };
}

// Use Node's actual HTTP parser and ServerResponse implementation over a pair
// of in-memory streams. The host owns the only listening socket and the URL.
// Neither raw response headers nor request credentials cross that boundary.
function serviceSource(source: string, framework: boolean) {
  return `
const http = require('node:http');
const {Duplex} = require('node:stream');

const connect = (other) => new Duplex({
  read(){},
  write(chunk,encoding,done){other().push(chunk);done()},
  final(done){other().push(null);done()}
});

let server;
http.Server.prototype.listen=function(...args){
 if(server)throw Error('multiple_servers');
 server=this;
 const cb=args.at(-1);
 if(typeof cb==='function')this.once('listening',cb);
 process.nextTick(()=>this.emit('listening'));
 return this;
};
const writeFrame=process.stdout.write.bind(process.stdout);
if(${framework})process.stdout.write=process.stderr.write.bind(process.stderr);
console.log=console.error;
(async function(module,exports,require){
${source}
})(module,module.exports,require).then(()=>{
server??=module.exports instanceof http.Server?module.exports:http.createServer(module.exports);
const send=value=>writeFrame(JSON.stringify(value)+'\\n');
send({ready:true,token:module.exports?.kiteToken});
let parts='';
lines.on('line',async line=>{
const request=JSON.parse(line);
if(typeof request.part==='string'){
 parts+=request.part;
 if(parts.length>131072)throw Error('source_limit');
 const result=request.final?await module.exports.kiteUpdate(JSON.parse(Buffer.from(parts,'base64').toString('utf8'))):null;
 if(request.final)parts='';
 send({id:request.id,body:JSON.stringify(result)});
 return;
}
const front=connect(()=>back),back=connect(()=>front);
server.emit('connection',back);
http.request({
 method:request.method,path:request.path+request.query,
 host:'127.0.0.1',createConnection:()=>front,headers:{connection:'close'}
},res=>{
 let size=0;const chunks=[];
 res.on('data',data=>{if((size+=data.length)>${framework ? 12 * 1024 * 1024 : 65536})throw Error('too_large');chunks.push(data)});
 res.on('end',()=>{
 if(request.direct){
   const text=Buffer.concat(chunks).toString('utf8');
   const body=JSON.stringify({text,status:res.statusCode,type:res.headers['content-type']||'text/plain'});
   if(${framework} && body.length>32000){
     for(let i=0;i<body.length;i+=32000)send({id:request.id,fragment:body.slice(i,i+32000),last:i+32000>=body.length});
   }else send({id:request.id,body});
   return;
 }
 if(res.statusCode!==200)throw Error('unexpected_status');
 const body=request.method==='HEAD'?'null':Buffer.concat(chunks).toString('utf8');
 JSON.parse(body);
 send({id:request.id,body});
 });
}).end();
});
}).catch(error=>{
 const code=String(error?.code||'unknown');
 writeFrame(JSON.stringify({ready:false,code})+'\\n');
 process.stderr.write('framework_init_'+(/^[A-Z_]+$/.test(code)?code:'unknown')+'\\n');
 process.exitCode=1;process.stdin.destroy();
});
`;
}

type Request = { direct?: boolean; method: string; path: string; query: string };
export interface NativeService {
  token?: string;
  update?(changes: string): Promise<unknown>;
  request(data: Request): Promise<string>;
  close(): Promise<void>;
}

async function transport(
  node: LaunchIdentity,
  runner: LaunchIdentity | undefined,
  signal: AbortSignal,
  project?: NodeProject,
  nextDev = false,
  python?: { framework?: string },
  vfs = false,
) {
  if (runner) {
    const lease =
      project && !nextDev && !python && !vfs ? await checkoutProject(project, signal) : undefined;
    const payload = lease?.files ?? project;
    let owner: Awaited<ReturnType<typeof ownedRunner>>;
    try {
      signal.throwIfAborted();
      owner = await ownedRunner(runner, !!python, !!project);
    } catch (error) {
      await lease?.finish(false);
      throw error;
    }
    let loaded = false;
    const diagnostics = collect(owner.stderr, 4096).catch(() => '');
    return {
      stdout: owner.stdout,
      stderr: undefined,
      load: async (source: string) => {
        await sendFrame(
          owner,
          frameFor({
            node: node.canonical,
            digest: node.digest,
            source,
            service: true,
            ...(vfs ? { vfs: true } : {}),
            ...(python ? { broker: true } : {}),
            ...(nextDev ? { nextDev: true } : {}),
            modules: payload?.size,
            store: lease?.request,
          }),
        );
        if (payload) await sendProject(payload, (b) => sendFrame(owner, b), signal);
        if (project && lease?.request.hit)
          verifiedStore(project, lease.request.count, lease.request.bytes);
        loaded = true;
      },
      send: (value: unknown) => owner.writeStdin(frameFor(value)),
      async close() {
        let clean = false;
        const timer = setTimeout(() => void owner.stop({ graceMs: 0 }).catch(() => {}), 7000);
        try {
          await owner.endStdin().catch(() => {});
          const exit = await owner.exited;
          const stopped = await owner.stop({ graceMs: 0 });
          const diagnostic = await diagnostics;
          await owner.close();
          const final = owner.readEvidence();
          if (
            exit === 1 &&
            diagnostic.startsWith('kite-windows-runner: service_exit_failed') &&
            stopped.job.treeStopped &&
            final.closed &&
            !final.closeUnknown
          ) {
            const reason = /service_exit_failed:(framework_init_[a-zA-Z_]+)/u.exec(diagnostic)?.[1];
            throw Error('script_' + (reason?.toLowerCase() ?? 'service_exit_failed'));
          }
          if (exit !== 0 || !stopped.job.treeStopped || !final.closed || final.closeUnknown) {
            const reason = /^kite-windows-runner: ([a-z_]+)/u.exec(diagnostic)?.[1] ?? 'no_receipt';
            throw Error('script_cleanup_unknown', {
              cause: Error('runner exit ' + exit + ' ' + reason),
            });
          }
          clean = true;
        } finally {
          clearTimeout(timer);
          await lease?.finish(clean && loaded);
        }
      },
    };
  }
  const dir = launchIdentity(mkdtempSync(join(realpathSync.native(tmpdir()), 'kite-http-')));
  let lease: Awaited<ReturnType<typeof macProjectLease>>;
  if (project)
    try {
      if (!python && !nextDev && !vfs) lease = await macProjectLease(dir, project, signal);
      await materialize(dir.canonical, lease?.files ?? project, signal);
      if (lease?.request.hit) verifiedStore(project, lease.request.count, lease.request.bytes);
      signal.throwIfAborted();
      if (nextDev) mkdirSync(join(dir.canonical, '.next'), { mode: 0o700 });
    } catch (error) {
      try {
        await lease?.finish(false);
      } finally {
        await removeRuntimeTempAsync(dir);
      }
      throw error;
    }
  const child = macNode(
    node,
    dir,
    python
      ? ['-c', 'import json,sys;exec(json.loads(sys.stdin.readline()))']
      : [
          ...(vfs ? ['--experimental-vfs'] : []),
          '-e',
          "const lines=require('node:readline').createInterface({input:process.stdin});lines.once('line',s=>eval(Buffer.from(s,'base64').toString()))",
        ],
    project,
    python?.framework,
    nextDev,
  );
  let closed = false;
  const end = new Promise<void>((resolve) => {
    child.once('close', () => {
      closed = true;
      resolve();
    });
    child.once('error', () => resolve());
  });
  child.stdin.on('error', () => {});
  const write = (line: string) =>
    new Promise<void>((resolve, reject) =>
      child.stdin.write(line + '\n', (error) => (error ? reject(error) : resolve())),
    );
  return {
    stdout: child.stdout,
    stderr: child.stderr,
    load: (source: string) =>
      write(python ? JSON.stringify(source) : Buffer.from(source).toString('base64')),
    send: (value: unknown) => write(JSON.stringify(value)),
    async close() {
      child.kill('SIGKILL');
      await end;
      try {
        await lease?.finish(closed);
      } finally {
        await removeRuntimeTempAsync(dir);
      }
    },
  };
}

export async function runPythonFetch(
  exe: LaunchIdentity,
  runner: LaunchIdentity | undefined,
  source: string,
  signal: AbortSignal,
  modules: NodeProject | undefined,
  network: ScriptNetwork,
  framework?: string,
) {
  if (!network.entry.endsWith('.py') || (!runner && !framework)) throw Error('script_scope_denied');
  const guest = await openService(exe, runner, source, signal, modules, network, false, {
    framework,
  });
  try {
    const output = JSON.parse(await guest.request({ method: 'GET', path: '/', query: '' }));
    if (typeof output !== 'string' || output.includes('\0')) throw Error('script_output_invalid');
    return output;
  } finally {
    await guest.close();
  }
}

export async function openVirtualPages(
  node: LaunchIdentity,
  runner: LaunchIdentity | undefined,
  source: string,
  signal: AbortSignal,
  view: NonNullable<Awaited<ReturnType<typeof virtualProject>>>,
) {
  if (!node.digest || !verifiedVfsRuntime(node.digest)) throw Error('script_engine_unavailable');
  const wrapped =
    view.bootstrap +
    "\nrequire=require('node:module').createRequire(require('node:path').join(kiteRoot,'entry.cjs'));\n" +
    source;
  return openService(
    node,
    runner,
    wrapped,
    signal,
    view.project,
    undefined,
    false,
    undefined,
    true,
  );
}

async function openService(
  node: LaunchIdentity,
  runner: LaunchIdentity | undefined,
  source: string,
  signal: AbortSignal,
  project?: NodeProject,
  network?: ScriptNetwork,
  nextDev = false,
  python?: { framework?: string },
  vfs = false,
): Promise<NativeService> {
  signal.throwIfAborted();
  const io = await transport(node, runner, signal, project, nextDev, python, vfs);
  const framework = !!project && !network;
  const controller = new AbortController();
  const broker = network
    ? scriptBroker(network, AbortSignal.any([signal, controller.signal]))
    : undefined;
  let stopped: Promise<void> | undefined;
  let seq = 0;
  let token: string | undefined;
  let pending:
    | { id: number; resolve: (body: string) => void; reject: (e: Error) => void }
    | undefined;
  const invalid = () => Error('script_handler_failed');
  const close = () => {
    if (!stopped) {
      controller.abort();
      signal.removeEventListener('abort', cancel);
      pending?.reject(invalid());
      pending = undefined;
      stopped = io.close();
    }
    return stopped;
  };
  const cancel = () => {
    void close().catch(() => {});
  };
  signal.addEventListener('abort', cancel, { once: true });
  let phase = 'sending';
  let markers = 0;
  const read = async () => {
    const parts: string[] = [];
    let buffered = 0;
    let buffer = Buffer.alloc(0);
    for await (const chunk of io.stdout) {
      buffer = Buffer.concat([buffer, chunk]);
      if (buffer.length > 400000) throw invalid();
      while (buffer.length) {
        const end = buffer.indexOf(10);
        if (end < 0) break;
        if (!pending) throw invalid();
        const response = JSON.parse(buffer.subarray(0, end).toString('utf8'));
        buffer = buffer.subarray(end + 1);
        if (
          project &&
          pending.id === 0 &&
          ['boot', 'vite', 'config', 'middleware', 'next'].includes(response.phase)
        ) {
          if (++markers > 5) throw invalid();
          phase = response.phase;
          continue;
        }
        if (
          framework &&
          pending.id > 0 &&
          response.id === pending.id &&
          typeof response.fragment === 'string'
        ) {
          if (
            !response.fragment.length ||
            response.fragment.length > 32000 ||
            typeof response.last !== 'boolean'
          )
            throw invalid();
          buffered += Buffer.byteLength(response.fragment);
          if (buffered > 16 * 1024 * 1024 || parts.length >= 525) throw invalid();
          parts.push(response.fragment);
          if (!response.last) continue;
          response.body = parts.join('');
          parts.length = 0;
          buffered = 0;
        }
        if (buffer.length || parts.length) throw invalid();
        if (broker && pending.id === 1 && Object.hasOwn(response, 'fetch')) {
          const next = await broker(response.fetch);
          if (stopped) throw invalid();
          await io.send(next);
          continue;
        }
        if (pending.id === 0) {
          if (response.ready !== true) {
            const code =
              typeof response.code === 'string' && /^[A-Z_]{1,40}$/u.test(response.code)
                ? response.code.toLowerCase()
                : 'failed';
            pending.reject(Error('script_init_' + code));
            pending = undefined;
            return;
          }
          if (
            project &&
            typeof response.token === 'string' &&
            /^[A-Za-z0-9_-]{12,64}$/u.test(response.token)
          )
            token = response.token;
          pending.resolve('');
        } else {
          if (
            response.id !== pending.id ||
            typeof response.body !== 'string' ||
            Buffer.byteLength(response.body) > (framework ? 16 * 1024 * 1024 : 65536)
          )
            throw invalid();
          JSON.parse(response.body);
          pending.resolve(response.body);
        }
        pending = undefined;
      }
    }
  };
  void read().then(cancel, cancel);
  if (io.stderr) void collect(io.stderr, 4096).catch(cancel);
  const exchange = async (id: number, write: () => Promise<void>) => {
    if (pending || stopped) throw invalid();
    signal.throwIfAborted();
    const timer = setTimeout(
      () => {
        pending?.reject(
          Error(id === 0 ? 'script_init_timeout_' + phase : 'script_request_timeout'),
        );
        cancel();
      },
      project && id === 0 ? 180000 : nextDev ? 60000 : 15000,
    );
    try {
      return await new Promise<string>((resolve, reject) => {
        pending = { id, resolve, reject };
        void write().catch(cancel);
      });
    } finally {
      clearTimeout(timer);
    }
  };
  try {
    await exchange(0, async () => {
      await io.load(
        python ? source : network ? networkGuest(network) : serviceSource(source, framework),
      );
      if (phase === 'sending') phase = 'transferred';
    });
    return {
      close,
      token,
      async update(changes) {
        const bytes = Buffer.from(changes).toString('base64');
        if (!project || bytes.length > 131072) throw invalid();
        let response = '';
        for (let i = 0; i < bytes.length; i += 2800) {
          const message = {
            id: ++seq,
            part: bytes.slice(i, i + 2800),
            final: i + 2800 >= bytes.length,
          };
          response = await exchange(seq, () => io.send(message));
          if (!message.final && response !== 'null') throw invalid();
        }
        return JSON.parse(response);
      },
      request(data) {
        const message = { id: ++seq, ...data };
        if (Buffer.byteLength(JSON.stringify(message)) > 3072) throw invalid();
        return exchange(seq, () => io.send(message));
      },
    };
  } catch (error) {
    await close();
    throw error;
  }
}
