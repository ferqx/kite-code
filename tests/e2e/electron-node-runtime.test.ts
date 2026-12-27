import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  constants,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import { encodeFrames, responseFrames } from '../../apps/service/test/fixtures/responses-wire';
import {
  nodeSqliteEngineDirectory,
  nodeSqliteEngineFiles,
} from '../../packages/agent/scripts/build-node-sqlite';
import { buildDevelopmentService } from '../../scripts/development/desktop-reload';
import { prepareDesktopSqliteEngine } from '../../scripts/development/desktop-sqlite';
import { developmentElectronExecutable } from '../../scripts/development/node-runtime';
import { verifyRuntimeDependencies } from '../../scripts/runtime-dependencies';
import { simplePdf } from '../fixtures/pdf';
import {
  privateDirectory,
  removeTemporaryDirectory,
  temporaryDirectory,
} from '../fixtures/test-filesystem';

const repository = resolve(import.meta.dir, '../..');
const entries = join(repository, 'dist/node-development');
const loader = join(entries, 'node-workspaces.js');
const responseChunks = ['Electron Node completed ', 'the streamed reply.'];

function expectSandboxBrand(image: string, name: string) {
  const metadata = execFileSync(
    join(process.env.SystemRoot!, 'System32/WindowsPowerShell/v1.0/powershell.exe'),
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      `$ErrorActionPreference = 'Stop'
       [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
       Add-Type -AssemblyName System.Drawing
       function Get-IconPixels($path) {
         $icon = [System.Drawing.Icon]::ExtractAssociatedIcon($path)
         $stream = [System.IO.MemoryStream]::new()
         $icon.ToBitmap().Save($stream, [System.Drawing.Imaging.ImageFormat]::Png)
         [Convert]::ToBase64String($stream.ToArray())
       }
       if ((Get-IconPixels $env:KITE_IMAGE) -cne (Get-IconPixels $env:KITE_ICON)) {
         throw 'Sandbox icon does not match Kite'
       }
       (Get-Item -LiteralPath $env:KITE_IMAGE).VersionInfo |
         Select-Object FileDescription,ProductName | ConvertTo-Json`,
    ],
    {
      env: {
        ...process.env,
        KITE_IMAGE: image,
        KITE_ICON: join(repository, 'apps/desktop/app-icon.ico'),
      },
      encoding: 'utf8',
      windowsHide: true,
    },
  );
  expect(JSON.parse(metadata)).toEqual({
    FileDescription: name,
    ProductName: name,
  });
}

async function run(
  executable: string,
  args: readonly string[],
  env: Record<string, string>,
  preload = loader,
) {
  const child = Bun.spawn([executable, '--import', pathToFileURL(preload).href, ...args], {
    cwd: repository,
    env: { ...env, ELECTRON_RUN_AS_NODE: '1' },
    stdout: 'pipe',
    stderr: 'pipe',
    stdin: 'ignore',
  });
  const timer = setTimeout(() => child.kill('SIGKILL'), 20000);
  try {
    const [status, stdout, stderr] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);
    if (status !== 0) throw Error(`Electron Node exited with ${status}\n${stderr}`);
    return stdout;
  } finally {
    clearTimeout(timer);
  }
}

test('Electron Node CLI streams through an HTTP forwarding proxy and preserves original SQLite text', async () => {
  const root = temporaryDirectory('kite-electron-node-');
  const home =
    process.platform === 'win32'
      ? join(root, 'windows-long-profile-directory', 'home')
      : join(root, 'home');
  const dataRoot = join(home, '.kite-code'),
    workspace = join(root, 'project');
  privateDirectory(home);
  privateDirectory(dataRoot);
  mkdirSync(workspace, { mode: 0o700 });
  const baseURL = 'http://kite-model.invalid/v1';
  const requests: { method: string | undefined; url: string | undefined }[] = [];
  const proxy = createServer(async (request, response) => {
    requests.push({ method: request.method, url: request.url });
    if (request.method !== 'POST' || request.url !== `${baseURL}/responses`) {
      response.writeHead(400).end();
      return;
    }
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
    const frames = responseFrames(
      { id: `node-proof-${requests.length}`, model: 'proof', text: responseChunks },
      body,
    );
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    for (const frame of frames) {
      response.write(encodeFrames([frame]));
      if (frame.type === 'response.output_text.delta') await Bun.sleep(30);
    }
    response.end();
  });
  proxy.on('connect', (request, socket) => {
    requests.push({ method: request.method, url: request.url });
    socket.end('HTTP/1.1 405 Method Not Allowed\r\nConnection: close\r\n\r\n');
  });
  await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', resolve));
  const env: Record<string, string> = {
    HOME: home,
    PATH: process.env.PATH ?? '',
    LANG: 'C.UTF-8',
    HTTP_PROXY: `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`,
    NO_PROXY: '127.0.0.1',
    ...(process.platform === 'win32'
      ? { USERPROFILE: home, SystemRoot: process.env.SystemRoot ?? 'C:\\Windows' }
      : {}),
  };
  try {
    writeFileSync(
      join(dataRoot, 'kite-code.jsonc'),
      JSON.stringify({
        provider: {
          local: {
            type: 'openai-compatible',
            protocol: 'responses',
            baseURL,
            models: ['proof'],
          },
        },
        model: 'local:proof',
      }),
      { mode: 0o600 },
    );
    const oldStore = await openSqliteStore({ dataRoot, profile: 'development' });
    const { storeId } = await oldStore.getMetadata().finally(() => oldStore.close());
    const executable = developmentElectronExecutable(repository);
    const output = await run(
      executable,
      [
        join(entries, 'unified-cli.js'),
        'run',
        '--workspace',
        workspace,
        '--trust-workspace',
        '--task',
        'Check the Electron runtime',
      ],
      env,
    );
    const answers = output.split('\n').filter((line) => line.startsWith('answer '));
    expect(answers).toHaveLength(1);
    const answer = JSON.parse(answers[0]!.slice('answer '.length));
    expect(answer).toMatchObject({ storeId, complete: true, content: responseChunks.join('') });
    expect(requests.length).toBeGreaterThan(0);
    expect(requests).toEqual(requests.map(() => ({ method: 'POST', url: `${baseURL}/responses` })));
    const reopened = JSON.parse(
      await run(
        executable,
        [
          '--input-type=module',
          '--eval',
          `
import assert from 'node:assert/strict';
import { symlinkSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { Database, constants } from '@kite-ai/agent/sqlite-database';
import { initializeDefaultSqliteEngine } from '@kite-ai/agent/sqlite-engine';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
initializeDefaultSqliteEngine();
const probe = ${JSON.stringify(join(root, 'probe.db'))};
new Database(probe).close(true);
if (process.platform !== 'win32') {
  symlinkSync(probe, probe + '.symlink');
  assert.throws(() => new Database(probe + '.symlink', constants.SQLITE_OPEN_READONLY |
    constants.SQLITE_OPEN_NOFOLLOW));
}
const name = '\\uFEFF工作目录';
const writable = await openSqliteStore({ dataRoot: ${JSON.stringify(dataRoot)}, profile: 'development' });
try {
  const input = { expectedStoreId: ${JSON.stringify(storeId)}, id: 'leading-bom', name,
    rootUri: pathToFileURL(${JSON.stringify(join(root, 'bom-project'))}).href };
  await writable.createWorkspace(input);
  await writable.createWorkspace(input);
  assert.equal((await writable.getWorkspace(input.id))?.name, name);
} finally { await writable.close(); }
const store = await openSqliteStore({ dataRoot: ${JSON.stringify(dataRoot)}, profile: 'development',mode: 'readonly' });
try {
  const metadata = await store.getMetadata();
  const session = await store.getSession(${JSON.stringify(answer.sessionId)});
  assert.equal((await store.getWorkspace('leading-bom'))?.name, name);
  console.log(JSON.stringify({ electron: process.versions.electron, bun: process.versions.bun, metadata, sessionId: session?.id }));
} finally { await store.close(); }
`,
        ],
        env,
      ),
    );
    expect(reopened.bun).toBeUndefined();
    expect(reopened.electron).toBeDefined();
    expect(reopened.metadata).toMatchObject({
      storeId: answer.storeId,
      engine: { version: '3.53.4' },
    });
    expect(reopened.sessionId).toBe(answer.sessionId);
  } finally {
    proxy.closeAllConnections();
    await new Promise<void>((resolve) => proxy.close(() => resolve()));
    removeTemporaryDirectory(root);
  }
}, 50000);

test.skipIf(process.platform !== 'darwin')(
  'the Electron Node Worker retains its original Mach thread when exit cannot be confirmed within five seconds',
  async () => {
    const cache = join(repository, '.cache');
    mkdirSync(cache, { recursive: true });
    const root = mkdtempSync(join(cache, 'electron-worker-deadline-'));
    try {
      const worker = join(root, 'blocking.mjs');
      writeFileSync(
        worker,
        `
import { parentPort } from 'node:worker_threads';
import koffi from 'koffi';
const block = koffi.load(null).func('unsigned int sleep(unsigned int)');
parentPort.postMessage('ready');
block(9);
`,
      );
      const preloadDir = join(root, 'storage/worker');
      mkdirSync(preloadDir, { recursive: true });
      copyFileSync(
        join(repository, 'packages/agent/dist/storage/worker/observer-preload.js'),
        join(preloadDir, 'observer-preload.js'),
      );
      const built = await Bun.build({
        entrypoints: [join(repository, 'packages/agent/src/platform/process/owned-worker.ts')],
        target: 'node',
        packages: 'external',
        outdir: root,
      });
      expect(built.success).toBe(true);
      const result = JSON.parse(
        await run(
          developmentElectronExecutable(repository),
          [
            '--input-type=module',
            '--eval',
            `
import assert from 'node:assert/strict';
import { createOwnedWorker } from ${JSON.stringify(pathToFileURL(join(root, 'owned-worker.js')).href)};
const owned = createOwnedWorker(${JSON.stringify(worker)});
await new Promise((resolve, reject) => {
  owned.worker.onerror = (event) => reject(event.error);
  owned.worker.onmessage = (event) => { assert.equal(event.data, 'ready'); resolve(); };
});
const start = performance.now();
await assert.rejects(owned.terminate(), (error) => {
  console.log(JSON.stringify({ elapsed: performance.now() - start, hasThread: Boolean(error.originalThread) }));
  return error.code === 'worker_exit_unconfirmed';
});
`,
          ],
          { HOME: root, PATH: process.env.PATH ?? '' },
        ),
      );
      expect(result.hasThread).toBe(true);
      expect(result.elapsed).toBeGreaterThanOrEqual(4500);
      expect(result.elapsed).toBeLessThan(7000);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
  25000,
);

test('desktop development builds a missing SQLite engine and reuses it to fill an incomplete generation', async () => {
  const root = temporaryDirectory('kite-desktop-sqlite-');
  const output = join(root, 'agent');
  const cache = join(root, 'cache');
  const engine = join(output, nodeSqliteEngineDirectory);
  const [selection, manifest, library] = nodeSqliteEngineFiles();
  try {
    await prepareDesktopSqliteEngine(output, cache);
    const [cached] = readdirSync(cache);
    expect(readdirSync(cache)).toEqual([expect.stringMatching(/^desktop-node-/)]);
    const original = readFileSync(join(engine, selection), 'utf8');
    const cachedSelection = `${original}\n`;
    writeFileSync(join(cache, cached!, selection), cachedSelection);

    await prepareDesktopSqliteEngine(output, cache);
    expect(readFileSync(join(engine, selection), 'utf8')).toBe(original);
    rmSync(join(engine, library));
    await prepareDesktopSqliteEngine(output, cache);
    expect(readFileSync(join(engine, selection), 'utf8')).toBe(cachedSelection);
    const outputSourceId = await run(
      developmentElectronExecutable(repository),
      [
        '--input-type=module',
        '--eval',
        `
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { initializeSqliteEngine } from '@kite-ai/agent/sqlite-engine';
const root = process.argv[1];
const { manifestSha256 } = JSON.parse(readFileSync(join(root, 'engine-selection.json'), 'utf8'));
console.log(initializeSqliteEngine({ root, manifestSha256 }).sourceId);
`,
        engine,
      ],
      {
        HOME: root,
        PATH: process.env.PATH ?? '',
        ...(process.platform === 'win32'
          ? { USERPROFILE: root, SystemRoot: process.env.SystemRoot ?? 'C:\\Windows' }
          : {}),
      },
    );
    expect(outputSourceId.trim()).toBe(
      JSON.parse(readFileSync(join(engine, manifest), 'utf8')).sqlite.sourceId,
    );
  } finally {
    removeTemporaryDirectory(root);
  }
}, 60000);

test('a desktop development Service generation builds missing plugin exports and replaces stale worktree assets', async () => {
  const cache = join(repository, '.cache');
  mkdirSync(cache, { recursive: true });
  // Keep the fixture under the installed dependencies without modifying the checkout builds.
  const root = mkdtempSync(join(cache, 'kite-electron-worktree-'));
  try {
    const workspaces = ['agent', 'ai', 'client', 'trajectory', 'plugins'].map(
      (name) => `packages/${name}`,
    );
    for (const workspace of workspaces) {
      mkdirSync(join(root, workspace), { recursive: true });
      const files = ['package.json', 'src'];

      if (workspace === 'packages/agent') files.push('assets');
      for (const file of files)
        cpSync(join(repository, workspace, file), join(root, workspace, file), {
          recursive: true,
          mode: constants.COPYFILE_FICLONE,
        });
    }
    mkdirSync(join(root, 'apps/service/src'), { recursive: true });
    writeFileSync(
      join(root, 'apps/service/src/main.ts'),
      `import {googleWorkspaceTargets} from '@kite-ai/plugins/google-workspace';
if (googleWorkspaceTargets.drive.scope !== 'drive.readonly') throw Error('unexpected Workspace export');
export async function startVerifiedContextProjection() { return async () => {}; }
export function runServiceProcess() {}
`,
    );
    writeFileSync(join(root, 'package.json'), JSON.stringify({ type: 'module', workspaces }));
    mkdirSync(join(root, 'scripts/development'), { recursive: true });
    // Resolve external packages from their installed owners while loading the fixture's generated JS.
    writeFileSync(
      join(root, 'scripts/development/node-workspace-resolution.ts'),
      `import { registerDevelopmentWorkspaces as register } from ${JSON.stringify(join(repository, 'scripts/development/node-workspace-resolution.ts'))};
export function registerDevelopmentWorkspaces(_, generations) { register(${JSON.stringify(repository)}, generations); }`,
    );
    const staleAgent = join(root, 'packages/agent/dist');
    const native = 'native/files';
    mkdirSync(join(staleAgent, native), { recursive: true });
    writeFileSync(join(staleAgent, native, 'files.node'), 'stale');
    writeFileSync(join(staleAgent, native, 'manifest.json'), '{}');
    const staleAssets = join(staleAgent, 'tools/git-worktree');
    const staleWorker = '/* valid old standalone build, with no startup gate */\n';
    const staleBunfig = '# old standalone build\n';
    const sha256 = (data: string | Uint8Array) => createHash('sha256').update(data).digest('hex');
    const staleManifest = JSON.stringify({
      schemaVersion: 1,
      files: { 'worker.js': sha256(staleWorker), 'empty-bunfig.toml': sha256(staleBunfig) },
      emptyHooks: 'empty-hooks',
    });
    mkdirSync(join(staleAssets, 'empty-hooks'), { recursive: true });
    writeFileSync(join(staleAssets, 'worker.js'), staleWorker);
    writeFileSync(join(staleAssets, 'empty-bunfig.toml'), staleBunfig);
    writeFileSync(join(staleAssets, 'manifest.json'), staleManifest);
    const guardian = 'platform/process/windows-startup-worktree-guardian.js';
    const runner = 'platform/process/windows-shell';
    if (process.platform === 'win32') {
      mkdirSync(join(staleAgent, runner), { recursive: true });
      writeFileSync(join(staleAgent, guardian), staleWorker);

      writeFileSync(join(staleAgent, runner, 'kite-windows-runner.exe'), 'stale');
      writeFileSync(join(staleAgent, runner, 'obsolete.dll'), 'stale');
    }

    const output = join(root, 'output');
    const generation = await buildDevelopmentService(
      root,
      output,
      developmentElectronExecutable(repository),
    );
    const code = join(output, 'services', generation.id, 'code/@kite-ai');
    expect(existsSync(join(root, 'packages/plugins/dist'))).toBe(false);
    expect(existsSync(join(code, 'plugins/google-workspace.js'))).toBe(true);
    const agent = join(code, 'agent');
    const current = join(agent, native);
    expect(sha256(readFileSync(join(agent, native, 'files.node')))).toBe(
      JSON.parse(readFileSync(join(current, 'manifest.json'), 'utf8')).sha256,
    );
    expect(readFileSync(join(staleAgent, native, 'files.node'), 'utf8')).toBe('stale');
    const assets = join(agent, 'tools/git-worktree');
    const worker = readFileSync(join(assets, 'worker.js'), 'utf8');
    const bunfig = readFileSync(join(assets, 'empty-bunfig.toml'), 'utf8');
    expect(worker).toContain('KITE_DESKTOP_WORKTREE_GATE');
    expect(bunfig).toBe(
      readFileSync(
        join(repository, 'packages/agent/src/tools/git-worktree/empty-bunfig.toml'),
        'utf8',
      ),
    );
    expect(JSON.parse(readFileSync(join(assets, 'manifest.json'), 'utf8'))).toMatchObject({
      schemaVersion: 1,
      files: { 'worker.js': sha256(worker), 'empty-bunfig.toml': sha256(bunfig) },
      emptyHooks: 'empty-hooks',
      desktopStartupGate: true,
    });
    expect(readdirSync(join(assets, 'empty-hooks'))).toEqual([]);
    expect(readFileSync(join(staleAssets, 'manifest.json'), 'utf8')).toBe(staleManifest);
    if (process.platform === 'win32') {
      expect(readFileSync(join(agent, guardian), 'utf8')).toContain('KITE_DESKTOP_WORKTREE_GATE');
      expect(existsSync(join(agent, runner, 'obsolete.dll'))).toBe(false);
      const manifest = JSON.parse(readFileSync(join(agent, runner, 'manifest.json'), 'utf8'));
      const guards = ['Install Kite Sandbox Server', 'Uninstall Kite Sandbox Server'];
      for (const name of [
        'kite-windows-runner.exe',
        ...guards.map((label) => label + '.exe'),
        'ktipc.dll',
      ]) {
        const bytes = readFileSync(join(agent, runner, name));
        expect(bytes.subarray(0, 2).toString()).toBe('MZ');
        expect(sha256(bytes)).toBe(manifest.files[name]);
      }
      for (const label of guards) expectSandboxBrand(join(agent, runner, label + '.exe'), label);
      await run(
        developmentElectronExecutable(repository),
        [
          '--input-type=module',
          '--eval',
          `
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { windowsShellAssets } from '@kite-ai/agent/jobs/shell';
const [dir, state] = process.argv.slice(1);
const shell = () => windowsShellAssets(state, 'powershell');
for (const name of ['Install Kite Sandbox Server.exe', 'Uninstall Kite Sandbox Server.exe']) {
  const guard = join(dir, name);
  const original = readFileSync(guard);
  for (const damaged of [false, true]) {
    if (damaged) writeFileSync(guard, 'damaged');
    else unlinkSync(guard);
    assert.equal((await shell()).runner, join(dir, 'kite-windows-runner.exe'));
  }
  writeFileSync(guard, original);
}
const dll = join(dir, 'ktipc.dll');
const library = readFileSync(dll);
unlinkSync(dll);
writeFileSync(dll, 'damaged');
await assert.rejects(shell(), /windows_shell_asset_changed/);
writeFileSync(dll, library);
`,
          join(agent, runner),
          join(root, 'shell-state'),
        ],
        {
          PATH: process.env.PATH ?? '',
          SystemRoot: process.env.SystemRoot!,
          USERPROFILE: root,
          HOME: root,
          TEMP: root,
          TMP: root,
        },
        join(output, 'services', generation.id, 'workspace-loader.js'),
      );
    }
    const verify = () =>
      verifyRuntimeDependencies({
        executable: developmentElectronExecutable(repository),
        agent,
        loader: join(output, 'services', generation.id, 'workspace-loader.js'),
      });
    writeFileSync(join(current, 'manifest.json'), '{}');
    await expect(verify()).rejects.toThrow('file_native_identity_mismatch');
    rmSync(join(current, 'files.node'));
    await expect(verify()).rejects.toThrow('file_native_unavailable');
    expect(readdirSync(join(output, 'services'))).toEqual([generation.id]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 120000);

test.skipIf(process.platform !== 'win32')(
  'development Windows Runner admits Git Bash scratch requests and confirms cleanup',
  async () => {
    const root = temporaryDirectory('kite-electron-runner-');
    try {
      const executable = developmentElectronExecutable(repository);
      const generation = await buildDevelopmentService(repository, root, executable);
      const output = await run(
        executable,
        [
          '--input-type=module',
          '--eval',
          `
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { mkdirSync, readFileSync } from 'node:fs';
import { prepareOutputDirectory } from '@kite-ai/agent';
import { createWindowsShellJob, ShellScratch, stageWindowsGitBash, windowsShellAssets } from '@kite-ai/agent/jobs/shell';
const root = process.argv[1];
const cwd = join(root, 'project'), controlBase = join(root, 'control'), stateRoot = join(root, 'sandbox');
mkdirSync(cwd);
mkdirSync(controlBase);
const assets = await windowsShellAssets(stateRoot, 'git-bash');
assert.equal(assets.windows.kind, 'native-git-bash');
const runtime = await stageWindowsGitBash(stateRoot, join(dirname(assets.runner), 'ktipc.dll'), assets.shell);
const scratch = new ShellScratch();
const scratchPath = scratch.directory('fixture', cwd, controlBase).root.canonical;
const results = [];
try {
  for (const filesystem of ['workspace_write', 'full_access']) {
    const job = await createWindowsShellJob({
      cwd: scratchPath, workspaceRoot: cwd, controlBase, stateRoot, scratch, supervisorPath: assets.runner,
      shellExecutable: runtime.shell, fullShellExecutable: runtime.fullShell,
      env: { ...process.env, OFFICECLI_SKIP_UPDATE: '1', OFFICECLI_NO_AUTO_RESIDENT: '1' },
      executionScope: () => ({filesystem, network: filesystem === 'full_access' ? 'internet' : 'none'}),
      outputCollection: {prepare: (context, identity) => prepareOutputDirectory({
        async allocateShellOutput() { return async () => false; }
      }, context, identity)},
    });
    const command = 'set -e; pwd; type officecli; test -n "$KITE_SCRATCH_DIR"; test -d "$KITE_OUTPUT_DIR"; officecli help pptx; officecli help pptx add chart; officecli create ' + filesystem + '.pptx';
    const handle = await job.start({command}, {signal: AbortSignal.timeout(15000), executionId: randomUUID(), sessionId:'fixture'});
    let output = '', result;
    for await (const event of job.observe(handle)) {
      if (event.type === 'output') output += event.content;
      if (event.type === 'terminal') result = event.result;
    }
    await job.dispose(handle);
    assert.equal(result.outcome, 'succeeded', JSON.stringify({result,output:output.slice(0,400)}));
    assert.equal(result.details.processTreeStopped, true);
    assert.equal(result.details.cleanupConfirmed, true);
    assert.match(output, /pptx/i);
    assert.match(output, /chart/i);
    assert.equal(readFileSync(join(scratchPath, filesystem + '.pptx')).subarray(0, 4).toString('hex'), '504b0304');
    results.push(filesystem);
  }
} finally { await scratch.dispose(); }
console.log(JSON.stringify(results));
`,
          root,
        ],
        {
          PATH: process.env.PATH ?? '',
          HOME: root,
          USERPROFILE: root,
          SystemRoot: process.env.SystemRoot!,
          TEMP: root,
          TMP: root,
        },
        join(root, 'services', generation.id, 'workspace-loader.js'),
      );
      expect(JSON.parse(output)).toEqual(['workspace_write', 'full_access']);
    } finally {
      removeTemporaryDirectory(root);
    }
  },
  60000,
);

test('a desktop development Service generation prepares a Shell output directory before dispatch', async () => {
  const root = temporaryDirectory('kite-electron-output-');
  try {
    const executable = developmentElectronExecutable(repository);
    const generation = await buildDevelopmentService(repository, root, executable);
    const output = await run(
      executable,
      [
        '--input-type=module',
        '--eval',
        `
import { prepareOutputDirectory } from '@kite-ai/agent';
import { bundledOfficeCliAsset } from '@kite-ai/agent/jobs/shell';
import { execFileSync } from 'node:child_process';
import { lstatSync, realpathSync } from 'node:fs';
const path = realpathSync.native(process.argv[1]);
const stat = lstatSync(path, { bigint: true });
const identity = { path, canonical: path, device: String(stat.dev), inode: String(stat.ino),
  mode: String(stat.mode), digest: null };
let registered;
const allocation = await prepareOutputDirectory({
  async allocateShellOutput(_, __, out) { registered = out.canonical; return async () => false; }
}, { signal: AbortSignal.timeout(5000) }, identity);
const help = execFileSync(bundledOfficeCliAsset(), ['help', 'pptx'], {
  cwd: path, encoding: 'utf8', windowsHide: true, timeout: 10000,
  env: { ...process.env, ...allocation.env, TEMP: path, TMP: path, TMPDIR: path,
    APPDATA: path, LOCALAPPDATA: path, DOTNET_CLI_HOME: path, DOTNET_EnableDiagnostics: '0',
    OFFICECLI_SKIP_UPDATE: '1', OFFICECLI_NO_AUTO_RESIDENT: '1' },
});
console.log(JSON.stringify([registered, allocation.env.KITE_OUTPUT_DIR, help.includes('pptx')]));
`,
        root,
      ],
      {
        PATH: process.env.PATH ?? '',
        HOME: root,
        ...(process.platform === 'win32'
          ? { USERPROFILE: root, SystemRoot: process.env.SystemRoot ?? 'C:\\Windows' }
          : {}),
      },
      join(root, 'services', generation.id, 'workspace-loader.js'),
    );
    expect(JSON.parse(output)).toEqual([join(root, 'out'), join(root, 'out'), true]);
    if (process.platform === 'darwin') {
      // The document launcher deliberately drops the Service workspace loader.
      // Exercise the cross-directory exclusive publish that needs the native addon.
      const tools = join(root, 'services', generation.id, 'code/@kite-ai/agent/tools/documents');
      const helper = join(tools, 'kite-documents.js');
      const scratch = join(root, 'scratch');
      const workspace = join(root, 'project');
      const name = '年终报告.pptx';
      mkdirSync(scratch);
      mkdirSync(workspace);
      writeFileSync(join(scratch, name), 'verified bytes');
      const result = Bun.spawnSync(
        [
          join(tools, 'node-launcher'),
          '--no-install',
          helper,
          'publish',
          '--input',
          name,
          '--out',
          name,
        ],
        {
          cwd: workspace,
          env: {
            HOME: root,
            KITE_DOCUMENTS_NODE: executable,
            KITE_DOCUMENTS_HELPER: helper,
            KITE_WORKSPACE_DIR: workspace,
            KITE_SCRATCH_DIR: scratch,
            KITE_OUTPUT_DIR: join(root, 'out'),
          },
        },
      );
      expect(result.exitCode, result.stderr.toString()).toBe(0);
      expect(JSON.parse(result.stdout.toString()).absolutePath).toBe(join(workspace, name));
      for (const folder of [workspace, join(root, 'out')])
        expect(readFileSync(join(folder, name), 'utf8')).toBe('verified bytes');
    }
  } finally {
    removeTemporaryDirectory(root);
  }
}, 50000);

test('a desktop development Service generation opens PDF text and renders pages in its own Worker', async () => {
  const root = temporaryDirectory('kite-electron-pdf-');
  try {
    const executable = developmentElectronExecutable(repository);
    const generation = await buildDevelopmentService(repository, root, executable);
    const preload = join(root, 'services', generation.id, 'workspace-loader.js');
    const source = join(root, 'sample.pdf');
    writeFileSync(source, simplePdf());
    const output = await run(
      executable,
      [
        '--input-type=module',
        '--eval',
        `
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { readCachedPdf } from '@kite-ai/agent/documents';
const [source, profilePath] = process.argv.slice(1);
const bytes = readFileSync(source);
const scope = { profilePath, storeId: 'pdf-fixture', sourceHash: createHash('sha256').update(bytes).digest('hex') };
const signal = AbortSignal.timeout(15000);
const text = await readCachedPdf(bytes, { mode: 'text' }, scope, signal);
const image = await readCachedPdf(bytes, { mode: 'image', textLayer: true }, scope, signal);
console.log(JSON.stringify({ text: text.pages[0].text, pageCount: text.totalPages,
  signature: Buffer.from(image.pages[0].image).subarray(0, 8).toString('hex'),
  textLayer: Boolean(image.pages[0].textLayer) }));
`,
        source,
        root,
      ],
      {
        HOME: root,
        PATH: process.env.PATH ?? '',
        ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
      },
      preload,
    );
    expect(JSON.parse(output)).toEqual({
      text: 'Hello PDF',
      pageCount: 1,
      signature: '89504e470d0a1a0a',
      textLayer: true,
    });
  } finally {
    removeTemporaryDirectory(root);
  }
}, 50000);

test('a desktop development Service generation delivers view_images output from its codec child', async () => {
  const root = temporaryDirectory('kite-electron-images-');
  try {
    const executable = developmentElectronExecutable(repository);
    const generation = await buildDevelopmentService(repository, root, executable);
    const preload = join(root, 'services', generation.id, 'workspace-loader.js');
    const source = join(root, 'sample.png');
    writeFileSync(
      source,
      Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC',
        'base64',
      ),
    );
    const output = await run(
      executable,
      [
        '--input-type=module',
        '--eval',
        `
import { readFile } from 'node:fs/promises';
import { createViewImagesTool, imageAssets } from '@kite-ai/agent/files';
const [path, loader] = process.argv.slice(1);
const tool = createViewImagesTool(async (path) => ({ path, bytes: await readFile(path) }));
let signature;
const result = await tool.execute({ path }, {
  signal: AbortSignal.timeout(15000),
  artifacts: {
    async publish({ content, mediaType, key }) {
      signature = Buffer.from(content).subarray(0, 8).toString('hex');
      return { id: key, scope: { kind: 'execution', id: 'images' }, mediaType, size: String(content.length) };
    },
  },
});
console.log(JSON.stringify({ ...result, signature, protectsLoader: imageAssets().dependencies.includes(loader) }));
`,
        source,
        preload,
      ],
      {
        HOME: root,
        PATH: process.env.PATH ?? '',
        ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
      },
      preload,
    );
    const result = JSON.parse(output);
    expect(result).toMatchObject({
      outcome: 'succeeded',
      signature: '89504e470d0a1a0a',
      modelImages: [{ id: 'image', mediaType: 'image/png' }],
      protectsLoader: true,
    });
    expect(result.modelImages).toEqual(result.artifactRefs);
    expect(JSON.parse(result.content)).toMatchObject({ path: source, width: 1, height: 1 });
  } finally {
    removeTemporaryDirectory(root);
  }
}, 50000);
