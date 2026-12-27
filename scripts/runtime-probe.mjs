/** Runs only in the selected Electron Node, with an isolated home and no provider credentials. */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Worker } from 'node:worker_threads';

const { agent, probe, loader, smoke, service, browserInService } = JSON.parse(process.argv[2]);
const load = (name) => import(pathToFileURL(join(agent, name + '.js')).href);
const path = (name) => join(agent, name);
const digest = (file) => {
  const stat = lstatSync(file);
  assert(stat.isFile() && stat.nlink === 1, 'runtime_asset_invalid: ' + file);
  return createHash('sha256').update(readFileSync(file)).digest('hex');
};
const preload = loader ? ['--import', pathToFileURL(loader).href] : [];
function invoke(file, input) {
  return spawnSync(process.execPath, [...preload, file], {
    input: input ?? Buffer.alloc(0),
    timeout: 10000,
    windowsHide: true,
    env: process.env,
  });
}
async function request(file, message) {
  const worker = new Worker(file, { execArgv: preload });
  try {
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error('worker_timeout: ' + file)), 15000);
      timer.unref();
      worker.once('error', reject);
      worker.once('exit', () => reject(Error('worker_exited: ' + file)));
      worker.once('message', (data) => {
        clearTimeout(timer);
        resolve(data);
      });
      worker.postMessage(message);
    });
  } finally {
    await worker.terminate();
  }
}

async function verifyWorkers() {
  const { pdfAssets, imageAssets } = await load('files');
  const { webExtractorAssets } = await load('tools/web-fetch/index');
  const { mcpSchemaWorkerAssets } = await load('mcp/index');
  const pdf = pdfAssets(),
    image = imageAssets(),
    web = webExtractorAssets(),
    schema = mcpSchemaWorkerAssets();
  for (const asset of [pdf, image, web, schema]) {
    const file = asset.worker ?? asset.child;
    assert.equal(
      digest(file),
      readFileSync(asset.checksum, 'utf8').trimEnd(),
      'worker_checksum_mismatch: ' + file,
    );
  }
  for (const file of [
    'storage/worker/main.js',
    'storage/worker/agent-loop.js',
    'storage/worker/observer-preload.js',
    'mcp/registry-local-launcher.js',
    'mcp/stdio-guardian.js',
    'mcp/windows-stdio-guardian.js',
  ])
    digest(path(file));
  const git = path('tools/git-worktree');
  const manifest = JSON.parse(readFileSync(join(git, 'manifest.json'), 'utf8'));
  assert.equal(manifest.desktopStartupGate, true);
  for (const name of ['worker.js', 'empty-bunfig.toml'])
    assert.equal(digest(join(git, name)), manifest.files[name]);
  assert.deepEqual(readdirSync(join(git, 'empty-hooks')), []);
  const browser = browserInService
    ? join(dirname(service), 'tools/browser/executor/worker.js')
    : path('tools/browser/executor/worker.js');
  digest(browser);
  if (browserInService)
    digest(
      join(
        dirname(service),
        process.platform === 'win32' ? 'windows-stdio-guardian.js' : 'stdio-guardian.js',
      ),
    );
  if (loader) {
    createRequire(pdf.worker).resolve('pdfjs-dist/legacy/build/pdf.mjs');
    createRequire(pdf.worker).resolve('@napi-rs/canvas');
    createRequire(web.worker).resolve('jsdom');
    createRequire(image.child).resolve('sharp');
  }
  if (!smoke.includes('workers')) return;
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC',
    'base64',
  );
  const decoded = invoke(image.child, png);
  assert.equal(decoded.status, 0, 'image_child_failed: ' + decoded.stderr);
  const offset = 4 + decoded.stdout.readUInt32BE();
  assert(
    decoded.stdout.subarray(offset, offset + 8).equals(png.subarray(0, 8)),
    'image_child_invalid',
  );
  const guardian = join(
    browserInService ? dirname(service) : path('mcp'),
    process.platform === 'win32' ? 'windows-stdio-guardian.js' : 'stdio-guardian.js',
  );
  const syntax = spawnSync(process.execPath, ['--check', guardian], {
    timeout: 10000,
    windowsHide: true,
  });
  assert.equal(syntax.status, 0, 'guardian_invalid: ' + syntax.stderr);
  const browserReady = invoke(browser);
  assert.equal(browserReady.status, 0, 'browser_executor_failed: ' + browserReady.stderr);
  assert.equal(JSON.parse(browserReady.stdout.toString().split('\n')[0]).type, 'ready');
  const invalid = invoke(join(git, 'worker.js'));
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr.toString(), /worktree_worker_protocol_failure/);
  // A one-page PDF with a standard Helvetica text object. No font or network fetches.
  const bytes = Buffer.from(
    'JVBERi0xLjQKMSAwIG9iago8PCAvVHlwZSAvQ2F0YWxvZyAvUGFnZXMgMiAwIFIgPj4KZW5kb2JqCjIgMCBvYmoKPDwgL1R5cGUgL1BhZ2VzIC9LaWRzIFszIDAgUl0gL0NvdW50IDEgPj4KZW5kb2JqCjMgMCBvYmoKPDwgL1R5cGUgL1BhZ2UgL1BhcmVudCAyIDAgUiAvTWVkaWFCb3ggWzAgMCA2MTIgNzkyXSAvUmVzb3VyY2VzIDw8IC9Gb250IDw8IC9GMSA0IDAgUiA+PiA+PiAvQ29udGVudHMgNSAwIFIgPj4KZW5kb2JqCjQgMCBvYmoKPDwgL1R5cGUgL0ZvbnQgL1N1YnR5cGUgL1R5cGUxIC9CYXNlRm9udCAvSGVsdmV0aWNhID4+CmVuZG9iago1IDAgb2JqCjw8IC9MZW5ndGggNDAgPj4Kc3RyZWFtCkJUIC9GMSAxNiBUZiA0MCA3MDAgVGQgKEhlbGxvIFBERikgVGogRVQKZW5kc3RyZWFtCmVuZG9iagp4cmVmCjAgNgowMDAwMDAwMDAwIDY1NTM1IGYgCjAwMDAwMDAwMDkgMDAwMDAgbiAKMDAwMDAwMDA1OCAwMDAwMCBuIAowMDAwMDAwMTE1IDAwMDAwIG4gCjAwMDAwMDAyNDEgMDAwMDAgbiAKMDAwMDAwMDMxMSAwMDAwMCBuIAp0cmFpbGVyCjw8IC9TaXplIDYgL1Jvb3QgMSAwIFIgPj4Kc3RhcnR4cmVmCjQwMQolJUVPRg==',
    'base64',
  );
  const [page, validation, article] = await Promise.all([
    request(pdf.worker, { bytes, start: 1, count: 1, mode: 'text' }),
    request(schema.worker, { kind: 'compile', id: 1, schemas: [{ input: { type: 'string' } }] }),
    request(web.worker, {
      html: '<html><head><title>Test</title></head><body><article><p>Runtime verification.</p></article></body></html>',
      url: 'https://example.invalid/',
    }),
  ]);
  assert.equal(page.pages?.[0]?.text, 'Hello PDF', 'pdf_worker_failed: ' + page.error);
  assert.equal(validation.valid, true, 'mcp_schema_failed');
  assert.match(article.content, /Runtime verification/);
}

async function exerciseShell(shell, options, powershell) {
  const scratch = new shell.ShellScratch();
  const sessionId = randomUUID();
  const cwd = join(probe, sessionId);
  mkdirSync(cwd);
  const controlBase = join(probe, 'control-' + sessionId);
  mkdirSync(controlBase, { mode: 0o700 });
  const env = {
    ...process.env,
    PATH: [dirname(shell.bundledOfficeCliAsset()), process.env.PATH].join(
      process.platform === 'win32' ? ';' : ':',
    ),
  };
  const { prepareOutputDirectory } = await load('index');
  let outputDir;
  const common = {
    ...options,
    cwd,
    controlBase,
    env,
    scratch,
    outputCollection: {
      prepare: (context, identity) =>
        prepareOutputDirectory(
          {
            async allocateShellOutput(_, __, out) {
              outputDir = out.canonical;
              return async () => false;
            },
          },
          context,
          identity,
        ),
    },
  };
  const job =
    process.platform === 'win32'
      ? await shell.createWindowsShellJob({
          ...common,
          executionScope: () => ({ filesystem: 'workspace_write', network: 'none' }),
        })
      : shell.createMacosHostShellJob({
          ...common,
          temporaryRoot: controlBase,
          protectedRoots: [],
          runtimeReadOnlyRoots: [dirname(process.execPath), dirname(shell.bundledOfficeCliAsset())],
          filesystemScope: 'workspace_write',
        });
  const commands = powershell
    ? [
        "Set-Content (Join-Path $env:KITE_SCRATCH_DIR 'check') 'verified'",
        "if ((Get-Content (Join-Path $env:KITE_SCRATCH_DIR 'check')) -ne 'verified') {exit 1}; officecli create (Join-Path $env:KITE_OUTPUT_DIR 'probe.pptx'); if ($LASTEXITCODE -ne 0) {exit 1}; Write-Output 'verified'",
      ]
    : [
        'set -e; printf verified > "$KITE_SCRATCH_DIR/check"',
        'set -e; cat "$KITE_SCRATCH_DIR/check"; officecli create "$KITE_OUTPUT_DIR/probe.pptx"; test -s "$KITE_OUTPUT_DIR/probe.pptx"',
      ];
  try {
    for (const command of commands) {
      const context = { sessionId, executionId: randomUUID(), signal: AbortSignal.timeout(20000) };
      const handle = await job.start({ command }, context).catch((error) => {
        if (error.handle) console.error('runtime_probe_cleanup_unknown');
        throw error;
      });
      let result,
        output = '';
      for await (const event of job.observe(handle)) {
        if (event.type === 'terminal') result = event.result;
        if (event.type === 'output') output += event.content;
      }
      await job.dispose(handle).catch((error) => {
        console.error('runtime_probe_cleanup_unknown');
        throw error;
      });
      assert.equal(
        result?.outcome,
        'succeeded',
        'shell_probe_failed: ' + result?.content + ' ' + output.slice(0, 180),
      );
      assert.equal(result.details.processTreeStopped, true);
      if (process.platform === 'win32') assert.equal(result.details.cleanupConfirmed, true);
      if (command === commands[1]) {
        assert.match(output, /verified/);
        assert.equal(
          readFileSync(join(outputDir, 'probe.pptx')).subarray(0, 4).toString('hex'),
          '504b0304',
        );
      }
    }
  } finally {
    await scratch.dispose();
  }
}

async function verifyShell() {
  const shell = await load('jobs/shell');
  assert(shell.bundledOfficeCliAsset());
  shell.ripgrepAsset();
  shell.shellSupervisorAsset();
  const docs = await load('tools/documents/index');
  await docs.verifyDocumentHelper();
  await docs.verifyDocumentNodeLauncher();
  if (process.platform === 'win32') {
    const dir = path('platform/process/windows-shell');
    const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
    for (const file of ['kite-windows-runner.exe', 'Install Kite Sandbox Server.exe', 'Uninstall Kite Sandbox Server.exe', 'ktipc.dll'])
      assert.equal(digest(join(dir, file)), manifest.files[file]);
  }
  if (!smoke.includes('shell')) return;
  if (process.platform === 'darwin') return exerciseShell(shell, {}, false);
  const stateRoot = join(probe, 'windows');
  const ps = await shell.windowsShellAssets(stateRoot, 'powershell');
  await exerciseShell(
    shell,
    { ...ps.windows, supervisorPath: ps.runner, shellExecutable: ps.shell },
    true,
  );
  const bash = await shell.windowsShellAssets(stateRoot, 'auto');
  if (bash.windows.kind === 'native-git-bash') {
    // Exercise the packaged restricted backend independently of the installed
    // user Shell. The runner manifest checked above owns the compatibility DLL.
    const runtime = await shell.stageWindowsGitBash(
      stateRoot,
      join(dirname(bash.runner), 'ktipc.dll'),
      bash.shell,
    );
    await exerciseShell(
      shell,
      {
        stateRoot,
        supervisorPath: bash.runner,
        shellExecutable: runtime.shell,
        fullShellExecutable: runtime.fullShell,
      },
      false,
    );
  }
}

async function verifyStorage() {
  const { initializeDefaultSqliteEngine } = await load('sqlite-engine');
  initializeDefaultSqliteEngine();
  const { Database } = await load('storage/sqlite/driver');
  const db = new Database(join(probe, 'test.db'));
  try {
    db.exec('CREATE TABLE probe (id INTEGER); INSERT INTO probe VALUES (1)');
    assert.equal(db.query('SELECT id FROM probe').get().id, 1);
  } finally {
    db.close();
  }
  const { createWorkspaceFiles } = await load('files');
  const files = createWorkspaceFiles({ root: probe, protectReads: true });
  try {
    await files.write({ path: 'test.txt', base: null, content: 'verified' });
    assert.equal((await files.read('test.txt')).content, 'verified');
  } finally {
    await files.close();
  }
}
if (service) {
  await import(pathToFileURL(service));
  if (process.platform === 'win32') {
    const { startVerifiedContextProjection } = await import(
      pathToFileURL(join(dirname(service), 'service.js'))
    );
    const close = await startVerifiedContextProjection();
    await close();
  }
}
for (const [stage, check] of Object.entries({
  storage: verifyStorage,
  workers: verifyWorkers,
  shell: verifyShell,
})) {
  try {
    await check();
  } catch (error) {
    console.error(`kite_probe_stage=${stage}`);
    throw error;
  }
}
console.log('kite_runtime_verified');
