import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, readlinkSync, realpathSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { findExecutable, windowsSearchDirectories } from '../platform/runtime';
import { launchIdentity, verifyLaunchIdentities } from './launch-identity';
import { runMac, runPythonFetch, runWindows, type ScriptSupervisor } from './native-script';
import type { NodeProject } from './node-project';
import type { ScriptEngine } from './static-preview';
import { windowsInstallationEntries, windowsInstallationRoots } from './windows-installation';
import { windowsSystemDirectory } from './windows-powershell';

function storePythonVersion(directory: string, programs?: string) {
  if (!programs || dirname(directory).toLowerCase() !== join(programs, 'WindowsApps').toLowerCase())
    return;
  return /^PythonSoftwareFoundation\.Python\.(3\.\d{1,2})_\1\.\d+\.\d+_x64__qbz5n2kfra8p0$/iu.exec(
    basename(directory),
  )?.[1];
}

function windowsPython(programs?: string, searchPath?: string) {
  for (const dir of windowsSearchDirectories(searchPath)) {
    if (/\\Microsoft\\WindowsApps$/iu.test(dir)) {
      // Never launch the alias (which may open the Store). Only bind the
      // official package's matching, ordinary python.exe for the private copy.
      let target: string;
      try {
        target = readlinkSync(join(dir, 'python.exe'));
      } catch {
        continue;
      }
      const root = dirname(target);
      const version = storePythonVersion(root, programs);
      if (!version || !['python.exe', `python${version}.exe`].includes(basename(target))) continue;
      const selected = launchIdentity(target, true);
      const exe = launchIdentity(join(root, 'python.exe'), true);
      if (
        selected.canonical !== target ||
        exe.canonical !== exe.path ||
        selected.digest !== exe.digest
      )
        throw Error('script_runtime_changed');
      return exe;
    }
    const path = findExecutable('python.exe', dir);
    if (path) return launchIdentity(path, true);
  }
  throw Error('script_engine_unavailable');
}

function pythonAssets(searchPath?: string) {
  const locations = [
    '/Applications/Xcode.app/Contents/Developer',
    '/Library/Developer/CommandLineTools',
  ];
  if (process.platform === 'darwin') {
    const python = locations.map((dir) => dir + '/usr/bin/python3').find((p) => existsSync(p));
    if (!python) throw Error('script_engine_unavailable');
    const exe = launchIdentity(python, true);
    const framework = dirname(dirname(exe.canonical));
    if (
      !locations.some(
        (p) =>
          existsSync(p) &&
          framework.startsWith(
            realpathSync.native(p) + '/Library/Frameworks/Python3.framework/Versions/',
          ),
      )
    )
      throw Error('script_engine_unavailable');
    return { exe, framework };
  }
  if (process.platform !== 'win32') throw Error('script_engine_unavailable');
  const system = windowsSystemDirectory();
  const roots = windowsInstallationRoots(system);
  const exe = windowsPython(roots.programs, searchPath);
  const base = dirname(exe.canonical);
  const trusted = [
    roots.programs,
    roots.local && join(roots.local, 'Programs'),
    process.env.RUNNER_TOOL_CACHE,
    system.slice(0, 2),
  ];
  if (
    !storePythonVersion(base, roots.programs) &&
    !trusted.some(
      (dir) =>
        dir &&
        base.toLowerCase().startsWith(dir.toLowerCase() + '\\') &&
        /^python(?:3\d{1,2}|\\3\.\d+\.\d+\\x64|\\python3\d{1,2})$/iu.test(
          base.slice(dir.length + 1),
        ),
    )
  )
    throw Error('script_engine_unavailable');
  const modules: NodeProject = new Map();
  const hash = createHash('sha256');
  let bytes = 0;
  const load = (dir: string, pattern: RegExp) => {
    const folder = join(base, dir);
    if (realpathSync.native(folder) !== folder) throw Error('script_runtime_changed');
    for (const name of windowsInstallationEntries(folder)
      .map((entry) => entry.name)
      .sort()) {
      // This module is outside our selected subset and its filename is
      // intentionally reserved by the project transfer protocol.
      if (!pattern.test(name) || name.toLowerCase() === 'secrets.py') continue;
      const file = join(folder, name);
      const stat = lstatSync(file);
      bytes += stat.size;
      if (
        !stat.isFile() ||
        stat.nlink !== 1 ||
        stat.size > 12 * 1024 * 1024 ||
        bytes > 48 * 1024 * 1024
      )
        throw Error('script_runtime_changed');
      const image = launchIdentity(file, true);
      if (image.canonical !== file) throw Error('script_runtime_changed');
      const data = readFileSync(file);
      if (createHash('sha256').update(data).digest('hex') !== image.digest)
        throw Error('script_runtime_changed');
      const key = (dir ? dir + '/' : '') + name;
      modules.set(key, data);
      hash.update(key).update('\0').update(image.digest!);
    }
  };
  load('', /^(?:python3\d{1,2}|vcruntime140(?:_1)?)\.dll$/iu);
  for (const dir of [
    '',
    'encodings',
    'collections',
    'json',
    're',
    'importlib',
    'urllib',
    'html',
    'logging',
    'email',
    'xml',
    'xml/etree',
    'concurrent',
    'concurrent/futures',
  ]) {
    const path = dir ? 'Lib/' + dir : 'Lib';
    if (existsSync(join(base, path))) load(path, /^[a-z0-9_]+\.py$/iu);
  }
  if (!modules.has('Lib/encodings/__init__.py')) throw Error('script_runtime_changed');
  modules.set('python._pth', Buffer.from('Lib\n'));
  return { exe, modules, hash: hash.digest('hex') };
}
export function pythonScriptEngine(supervisor: ScriptSupervisor): ScriptEngine {
  const assets = pythonAssets(supervisor.windowsSearchPath);
  const runner = process.platform === 'win32' ? launchIdentity(supervisor.path, true) : undefined;
  if (runner && runner.digest !== supervisor.digest) throw Error('script_runner_changed');
  return {
    native: true,
    digest: JSON.stringify([assets.exe, runner, assets.hash, assets.framework]),
    async evaluate(source, request, signal, inputs = {}, project, network) {
      if (request || project) throw Error('script_scope_denied');
      signal.throwIfAborted();
      verifyLaunchIdentities(runner ? [runner, assets.exe] : [assets.exe]);
      if (network)
        return runPythonFetch(
          assets.exe,
          runner,
          pythonGuest(source, network.urls, network.entry),
          signal,
          assets.modules,
          network,
          assets.framework,
        );
      const code =
        'import json\nfiles=json.loads(' +
        JSON.stringify(JSON.stringify(inputs)) +
        ')\nexec(compile(' +
        JSON.stringify(source) +
        ',"<script>","exec"))\n';
      const output = runner
        ? await runWindows(assets.exe, runner, code, signal, assets.modules, true)
        : await runMac(assets.exe, code, signal, undefined, assets.framework);
      signal.throwIfAborted();
      if (output.includes('\0') || Buffer.byteLength(output) > 65536)
        throw Error('script_output_limit');
      return output;
    },
  };
}

// No socket or urllib networking module is needed. The guest only selects
// an index. Host-side admission and single-use accounting remain mandatory.
function pythonGuest(source: string, urls: string[], entry: string) {
  return `
import json,sys
urls=${JSON.stringify(urls)}
sys.argv=[${JSON.stringify(entry)}]+urls
reader=sys.stdin
writer=sys.stdout
def send(frame):
    print(json.dumps(frame,ensure_ascii=False,separators=(',',':')),file=writer,flush=True)
class Output:
    def __init__(self):
        self.size=0
        self.parts=[]
    def write(self,value):
        self.size+=len(value.encode('utf8'))
        if self.size>65536: raise ValueError('script_output_limit')
        self.parts.append(value)
        return len(value)
    def flush(self): pass
def fetch(url):
    if url not in urls: raise ValueError('network_target_denied')
    i=urls.index(url)
    urls[i]=None
    chunks=[]
    while True:
        send({'fetch':i})
        reply=json.loads(reader.readline())
        chunks.append(reply['part'])
        if reply['final']: break
        i='continue'
    return json.loads(bytes.fromhex(''.join(chunks)).decode('utf8'))['text']
send({'ready':True})
request=json.loads(reader.readline())
sys.stdout=out=Output()
sys.stdin=None
exec(compile(${JSON.stringify(source)},sys.argv[0],'exec'),{'__name__':'__main__','fetch':fetch})
send({'id':request['id'],'body':json.dumps(''.join(out.parts),ensure_ascii=False)})
reader.readline()
`;
}
