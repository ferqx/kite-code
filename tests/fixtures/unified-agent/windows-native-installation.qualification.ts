import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, win32 } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ownedUserConfiguration } from '../../../apps/service/test/fixtures/user-configuration-fixture';
import type { ProfileBackup } from '../../../packages/agent/src/maintenance';
import { readModelOutput } from '../../../packages/agent/src/model-output';
import {
  startWindowsOwnedChild,
  type WindowsOwnedChild,
  WindowsOwnedChildStartError,
  type WindowsOwnedJobMember,
} from '../../../packages/agent/src/platform/process/windows-owned-child';
import { COMPATIBLE_PREDECESSOR_COMMIT } from './compatible-predecessor-input';
import { createWindowsNativeServiceObserver } from './windows-native-service-process';
import { createWindowsNativeUIA, type WindowsNativeUIAElement } from './windows-native-uia';

const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const samePath = (left: string, right: string) =>
  win32.normalize(left).toLowerCase() === win32.normalize(right).toLowerCase();

/** Explicit native caller. Default manifest-only B proves selection, not cross-code compatibility.
 * A verified predecessor selects the real-code four-window/three-task branch (420s basic).
 * Default 120s basic and 180s maintenance stay fixed; explicit cross-code stages
 * also respect the caller's absolute whole deadline through cleanup.
 */
export async function qualifyWindowsNativeInstallation(
  candidateInput: string,
  predecessorInput?: string,
  wholeDeadline?: number,
  scenario: 'installation' | 'agent-loop-stop-cold' = 'installation',
) {
  if (process.platform !== 'win32' || process.arch !== 'x64')
    throw Error('windows_native_qualification_platform_required');
  assert(isAbsolute(candidateInput), 'candidate_absolute_required');
  const crossCode = predecessorInput !== undefined;
  const stopCold = scenario === 'agent-loop-stop-cold';
  assert(!stopCold || !crossCode, 'stop_cold_requires_one_exact_current_candidate');
  if (crossCode) assert(isAbsolute(predecessorInput!), 'predecessor_absolute_required');
  if (crossCode && wholeDeadline !== undefined)
    assert(Number.isSafeInteger(wholeDeadline) && wholeDeadline > 0, 'whole_deadline_required');
  const startedAt = Date.now(),
    basicDeadline = Math.min(
      startedAt + (crossCode ? 420000 : stopCold ? 180000 : 120000),
      crossCode ? (wholeDeadline ?? Infinity) : Infinity,
    );
  let deadline = basicDeadline;
  const candidate = realpathSync(candidateInput);
  const { verifyNativeRuntimeBundle } = await import(
    '../../../apps/service/src/native-runtime-assets'
  );
  const { terminalEmptyAssetDirectories, verifyEmbeddedRuntimeBundle } = await import(
    '../../../apps/service/src/runtime-assets'
  );
  const { readWindowsNativeInstallation } = await import(
    '../../../apps/cli/host/windows-native-installation'
  );
  const { installNativeBundle, rollbackNativeBundle, uninstallNativeBundle } = await import(
    '../../../scripts/release/native-install'
  );
  const { packNativeBundle, unpackNativeBundle } = await import(
    '../../../scripts/release/native-archive'
  );
  const { acquireArtifactAccess } = await import('../../../packages/agent/src/artifact-access');
  const { selectProfile } = await import('../../../packages/agent/src/profile');
  const { defaultWindowsPathSecurity, privateDirectory } = await import(
    '../../../packages/agent/src/platform/windows-path-security'
  );
  const security = defaultWindowsPathSecurity()!;
  // Use the same protected, original-handle copy as the installer. Ordinary
  // CopyFile can defer Windows scanning until the following full verification.
  // Every destination is new; pack/install still independently verify all bytes.
  const copyCandidate = (
    bundle: ReturnType<typeof verifyNativeRuntimeBundle>,
    destination: string,
  ) => {
    assert(!existsSync(destination), 'fixture_candidate_must_be_new');
    privateDirectory(destination);
    privateDirectory(join(destination, 'terminal'));
    security.copyPrivateArtifactFiles(bundle.root, destination, [
      'native-manifest.json',
      'terminal/terminal-manifest.json',
      ...bundle.manifest.files.map((file) => file.path),
      ...bundle.terminal.manifest.files.map((file) => `terminal/${file.path}`),
    ]);
    // File copying creates parent directories, not declared empty runtime assets.
    for (const directory of terminalEmptyAssetDirectories(bundle.terminal.manifest))
      privateDirectory(join(destination, 'terminal', directory));
    for (const directory of bundle.manifest.directories)
      privateDirectory(join(destination, directory));
  };
  const currentCandidate = verifyNativeRuntimeBundle(candidate);
  const predecessor = crossCode ? realpathSync(predecessorInput!) : candidate;
  if (stopCold)
    assert(currentCandidate.terminal.manifest.electronRuntime, 'stop_cold_requires_electron_node');
  const originalCandidate = crossCode ? verifyNativeRuntimeBundle(predecessor) : currentCandidate;
  const splitRuntime =
    Boolean(originalCandidate.terminal.manifest.electronRuntime) !==
    Boolean(currentCandidate.terminal.manifest.electronRuntime);
  assert(Date.now() < basicDeadline, 'windows_native_qualification_input_deadline');
  const agentEntry = 'node_modules/@kite-ai/agent/index.js';
  if (crossCode) {
    assert.equal(originalCandidate.terminal.manifest.source.commit, COMPATIBLE_PREDECESSOR_COMMIT);
    assert.equal(originalCandidate.terminal.manifest.source.dirty, false);
    assert.equal(currentCandidate.terminal.manifest.source.dirty, false);
    assert(
      /^[a-f0-9]{40}$/.test(currentCandidate.terminal.manifest.source.commit),
      'current_locked_commit_required',
    );
    assert.notEqual(
      currentCandidate.terminal.manifest.source.commit,
      originalCandidate.terminal.manifest.source.commit,
    );
    assert.equal(originalCandidate.terminal.manifest.productVersion, '0.1.0');
    assert.equal(currentCandidate.terminal.manifest.productVersion, '0.1.0');
    assert.deepEqual(originalCandidate.manifest.target, { platform: 'win32', arch: 'x64' });
    assert.deepEqual(currentCandidate.manifest.target, originalCandidate.manifest.target);
    assert.notEqual(currentCandidate.digest, originalCandidate.digest);
    const aAgent = originalCandidate.terminal.manifest.files.find(
      (file) => file.path === agentEntry,
    );
    const bAgent = currentCandidate.terminal.manifest.files.find(
      (file) => file.path === agentEntry,
    );
    assert(aAgent && bAgent, 'actual_agent_entry_required');
    assert.notEqual(aAgent.sha256, bAgent.sha256, 'actual_agent_execution_bytes_must_differ');
    assert.equal(sha(readFileSync(join(predecessor, 'terminal', agentEntry))), aAgent.sha256);
    assert.equal(sha(readFileSync(join(candidate, 'terminal', agentEntry))), bAgent.sha256);
  }
  const root = join(realpathSync(tmpdir()), `kite-windows-native-${randomUUID()}`);
  assert(!existsSync(root), 'qualification_root_must_be_new');
  privateDirectory(root);
  const home = join(root, 'home'),
    workspace = join(root, 'workspace'),
    prefix = join(root, 'installed');
  const currentPrefix = splitRuntime ? join(root, 'installed-current') : prefix;
  privateDirectory(home);
  privateDirectory(workspace);
  const dataRoot = join(home, '.kite-code', 'unified-agent');
  const profile = selectProfile({ dataRoot, profile: 'default' });
  privateDirectory(profile.profilePath);
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env))
    if (value !== undefined) env[key.toUpperCase()] = value;
  for (const key of [
    'NODE_PATH',
    'NODE_OPTIONS',
    'BUN_OPTIONS',
    'BUN_BE_BUN',
    'ELECTRON_RUN_AS_NODE',
  ])
    delete env[key];
  const roaming = join(home, 'AppData', 'Roaming'),
    local = join(home, 'AppData', 'Local');
  privateDirectory(roaming);
  privateDirectory(local);
  Object.assign(env, {
    HOME: home,
    USERPROFILE: home,
    APPDATA: roaming,
    LOCALAPPDATA: local,
    LANG: 'C.UTF-8',
  });
  const poison = join(workspace, 'poison.mjs'),
    poisonMarker = join(root, 'preload-ran');
  security.writePrivateFile(
    poison,
    Buffer.from(
      `import {writeFileSync} from 'node:fs';writeFileSync(${JSON.stringify(poisonMarker)},'preload');throw Error('WINDOWS_NATIVE_FRONTDOOR_PRELOAD_EXECUTED');`,
    ),
  );
  security.writePrivateFile(
    join(workspace, 'bunfig.toml'),
    Buffer.from(`preload = [${JSON.stringify(poison)}]\n`),
  );
  const poisoned = {
    ...env,
    NODE_PATH: workspace,
    NODE_OPTIONS: `--require ${JSON.stringify(poison)}`,
    BUN_OPTIONS: `--preload ${JSON.stringify(poison)}`,
    BUN_BE_BUN: '1',
    ELECTRON_RUN_AS_NODE: '1',
  };
  const owners = new Set<WindowsOwnedChild>();
  const closeFailures = new Map<WindowsOwnedChild, unknown>();
  const closeStarted = new Set<WindowsOwnedChild>();
  const records: Record<string, unknown>[] = [];
  let uia: Awaited<ReturnType<typeof createWindowsNativeUIA>> | undefined;
  const remaining = () => {
    const ms = deadline - Date.now();
    assert(ms > 0, 'windows_native_qualification_deadline');
    return ms;
  };
  const record = (phase: string, facts: Record<string, unknown> = {}) => {
    const row = { phase, elapsedMs: Date.now() - startedAt, ...facts };
    records.push(row);
    console.log(
      JSON.stringify({
        qualification: stopCold
          ? 'windows-native-agent-loop-stop-cold'
          : 'windows-native-installation',
        ...row,
      }),
    );
  };
  const bounded = async <T>(operation: Promise<T>, ms: number, phase: string): Promise<T> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        operation,
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(Error(`windows_native_timeout:${phase}`)),
            Math.max(1, ms),
          );
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  };
  const stage = async <T>(phase: string, run: () => T | Promise<T>): Promise<T> => {
    remaining();
    record(`${phase}_begin`);
    try {
      const result = await run();
      remaining();
      return result;
    } finally {
      record(`${phase}_end`);
    }
  };
  const start = async (
    executable: string,
    argv: string[],
    operationDeadline = deadline,
    launch: { env: Record<string, string>; cwd: string; observeNaturalJobDrainUntil?: number } = {
      env: poisoned,
      cwd: workspace,
    },
  ) => {
    try {
      const child = startWindowsOwnedChild({
        executable,
        argv,
        cwd: launch.cwd,
        env: launch.env,
        stdin: 'ignore',
        ...(launch.observeNaturalJobDrainUntil === undefined
          ? {}
          : { observeNaturalJobDrainUntil: launch.observeNaturalJobDrainUntil }),
      });
      owners.add(child);
      return child;
    } catch (error) {
      if (error instanceof WindowsOwnedChildStartError) {
        try {
          await bounded(
            error.cleanup,
            Math.min(operationDeadline - Date.now(), remaining()),
            'start_cleanup',
          );
        } catch (cleanup) {
          throw new AggregateError([error, cleanup], 'windows_native_start_cleanup_unknown');
        }
      }
      throw error;
    }
  };
  const collect = async (stream: AsyncIterable<Uint8Array>) => {
    const chunks: Buffer[] = [];
    let bytes = 0;
    for await (const chunk of stream) {
      bytes += chunk.length;
      assert(bytes <= 4 * 1024 * 1024, 'windows_native_process_output_limit');
      chunks.push(Buffer.from(chunk));
    }
    return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks));
  };
  const consume = (child: WindowsOwnedChild) => {
    const completion = Promise.all([child.exited, collect(child.stdout), collect(child.stderr)]);
    void completion.catch(() => {});
    return completion;
  };
  const confirmedClose = async (
    child: WindowsOwnedChild,
    operationDeadline = deadline,
    requireNaturalExit = true,
  ) => {
    try {
      if (closeFailures.has(child)) throw closeFailures.get(child);
      if (closeStarted.has(child)) throw Error('windows_native_owner_close_pending');
      if (child.readEvidence().closeUnknown) throw Error('windows_native_owner_close_unknown');
      const ms = Math.min(operationDeadline - Date.now(), remaining());
      if (ms <= 0) throw Error('windows_native_timeout:confirmed_close');
      closeStarted.add(child);
      await bounded(child.close(), ms, 'confirmed_close');
    } catch (error) {
      if (!closeFailures.has(child)) closeFailures.set(child, error);
      throw error;
    }
    const proof = child.readEvidence();
    assert(
      proof.closed && !proof.closeUnknown && proof.root.waitConfirmed && proof.job.treeStopped,
    );
    assert.equal(proof.job.activeProcesses, 0);
    if (requireNaturalExit) {
      assert.equal(
        proof.job.terminationRequested,
        false,
        'natural_exit_must_not_be_fixture_job_termination',
      );
      assert.equal(proof.root.exitCode, 0);
    }
    owners.delete(child);
    assert(!existsSync(poisonMarker), 'frontdoor_preload_must_not_execute');
    return proof;
  };
  const execute = async (phase: string, argv: string[]) => {
    const commandDeadline = Math.min(Date.now() + 30000, deadline);
    const operation = async () => {
      const child = await start(argv[0]!, argv.slice(1), commandDeadline);
      const [code, stdout, stderr] = await consume(child);
      const proof = await confirmedClose(child, commandDeadline);
      return { code, stdout, stderr, proof };
    };
    const { code, stdout, stderr, proof } = await bounded(
      operation(),
      Math.min(commandDeadline - Date.now(), remaining()),
      phase,
    );
    record(phase, { code, stdoutEOF: true, stderrEOF: true, proof });
    assert.equal(code, 0, `${phase}: ${stderr}`);
    assert.equal(stderr, '');
    return JSON.parse(stdout) as Record<string, unknown>;
  };
  let providerCalls = 0;
  let providerAttempts = 0;
  let providerError: unknown;
  let heldAborted = false;
  const heldPrompt = 'Windows installed Agent Loop: stop this original task';
  const partial = 'Windows installed Agent Loop original stream is active';
  const followPrompt = 'Windows installed Agent Loop: finish a fresh task after restart';
  const followBody = 'Windows installed Agent Loop completed the new task after restart';
  const input = 'real installed Native task',
    body = 'Native installed complete',
    sessionId = 'windows-native-installed-session',
    sessionTitle = 'Windows Native installed history';
  const relativeFile = 'installed-agent-loop.txt';
  const fileContent = 'Installed Kite file evidence · 保留🙂';
  const installedTools = [
    {
      id: 'installed-write',
      name: 'write_file',
      input: { path: relativeFile, content: fileContent },
    },
    { id: 'installed-read', name: 'read_file', input: { path: relativeFile } },
  ];
  const noReplayCalls = installedTools.length + 1;
  const stopColdProviderCalls = 1 + noReplayCalls;
  const tasks = crossCode
    ? [
        { input, body },
        {
          input: 'current B explicitly continues original A Session',
          body: 'Current B complete original body · 保留🙂\n\nB final exact tail',
        },
        {
          input: 'predecessor A explicitly continues B complete history',
          body: 'Rollback A complete original body · 保留🙂\n\nRollback A final exact tail',
        },
      ]
    : [{ input, body }];
  const completedTasks = [tasks[0]!];
  const provider = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      providerAttempts++;
      assert.equal(new URL(request.url).pathname, '/v1/chat/completions');
      const value = (await request.json()) as {
        messages: { role: string; content: string; tool_call_id?: string }[];
        tools?: { function?: { name?: string } }[];
      };
      if (stopCold) {
        try {
          const prompt = value.messages
            .filter((message) => message.role === 'user')
            .at(-1)?.content;
          const index = providerCalls++;
          assert(index < stopColdProviderCalls, 'stop_cold_must_not_replay_or_retry');
          assert.equal(prompt, index === 0 ? heldPrompt : followPrompt);
          const frame = (delta: unknown, finish_reason: string | null) =>
            `data: ${JSON.stringify({ id: `windows-stop-cold-${index}`, object: 'chat.completion.chunk', model: 'fixed', choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
          const headers = { 'content-type': 'text/event-stream' };
          if (index > 0) {
            const toolIndex = index - 1;
            for (const tool of installedTools)
              assert(value.tools?.some((registered) => registered.function?.name === tool.name));
            const results = value.messages.filter((message) => message.role === 'tool');
            assert.deepEqual(
              results.map((message) => message.tool_call_id),
              installedTools.slice(0, toolIndex).map((tool) => tool.id),
            );
            if (toolIndex === installedTools.length)
              assert(results.at(-1)?.content.includes(fileContent));
            const tool = installedTools[toolIndex];
            const delta = tool
              ? {
                  tool_calls: [
                    {
                      index: 0,
                      id: tool.id,
                      type: 'function',
                      function: { name: tool.name, arguments: JSON.stringify(tool.input) },
                    },
                  ],
                }
              : { content: followBody };
            return new Response(
              `${frame(delta, null)}${frame({}, tool ? 'tool_calls' : 'stop')}data: [DONE]\n\n`,
              { headers },
            );
          }
          request.signal.addEventListener(
            'abort',
            () => {
              heldAborted = true;
            },
            { once: true },
          );
          return new Response(
            new ReadableStream<Uint8Array>({
              start(controller) {
                controller.enqueue(Buffer.from(frame({ content: partial }, null)));
              },
              cancel() {
                heldAborted = true;
              },
            }),
            { headers },
          );
        } catch (error) {
          providerError ??= error;
          return new Response('stop_cold_provider_failed', { status: 500 });
        }
      }
      if (crossCode) {
        const task = tasks[providerCalls];
        assert(task, 'cold_reads_must_not_replay_model');
        assert.equal(
          [...value.messages]
            .reverse()
            .find(
              (message) =>
                message.role === 'user' && tasks.some((item) => item.input === message.content),
            )?.content,
          task.input,
        );
        for (const prior of tasks.slice(0, providerCalls))
          assert(
            value.messages.some(
              (message) => message.role === 'assistant' && message.content.includes(prior.body),
            ),
            'next_real_request_must_include_complete_prior_body',
          );
        providerCalls++;
      } else {
        assert.equal(
          [...value.messages]
            .reverse()
            .find(
              (message) =>
                message.role === 'user' && tasks.some((item) => item.input === message.content),
            )?.content,
          input,
        );
        assert(providerCalls < noReplayCalls, 'cold_reads_must_not_replay_model');
        for (const tool of installedTools) {
          assert(value.tools?.some((configured) => configured.function?.name === tool.name));
        }
        const toolResults = value.messages.filter((message) => message.role === 'tool');
        assert.deepEqual(
          toolResults.map((message) => message.tool_call_id),
          installedTools.slice(0, providerCalls).map((tool) => tool.id),
        );
        if (providerCalls === installedTools.length) {
          assert(
            toolResults.at(-1)?.content.includes(fileContent),
            'installed_read_must_return_exact_written_content',
          );
        }
        providerCalls++;
      }
      const frame = (delta: unknown, finish_reason: string | null) =>
        `data: ${JSON.stringify({ id: 'windows-native-installed', object: 'chat.completion.chunk', model: 'fixed', choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
      const tool = crossCode ? undefined : installedTools[providerCalls - 1];
      const delta = tool
        ? {
            tool_calls: [
              {
                index: 0,
                id: tool.id,
                type: 'function',
                function: { name: tool.name, arguments: JSON.stringify(tool.input) },
              },
            ],
          }
        : { content: crossCode ? tasks[providerCalls - 1]!.body : body };
      return new Response(
        `${frame(delta, null)}${frame({}, tool ? 'tool_calls' : 'stop')}data: [DONE]\n\n`,
        {
          headers: { 'content-type': 'text/event-stream' },
        },
      );
    },
  });
  let result: Record<string, unknown> | undefined, firstError: unknown;
  try {
    // The dedicated Stop test needs only installed A, not archive relocation or B.
    const sourceA = stopCold ? candidate : join(root, 'relocated-a');
    const prepareRelocatedSource = async () => {
      const clone = join(root, 'clone-a');
      await stage('fixture_clone', () => copyCandidate(originalCandidate, clone));
      const packed = await stage('archive_pack', () =>
        packNativeBundle({ bundleRoot: clone, archivePath: join(root, 'native.tar.gz') }),
      );
      const unpacked = await stage('archive_unpack', () =>
        unpackNativeBundle({ ...packed, destination: sourceA }),
      );
      assert.equal(unpacked.digest, originalCandidate.digest);
      rmSync(clone, { recursive: true });
      return { packed, unpacked };
    };
    const relocated = stopCold ? undefined : await prepareRelocatedSource();
    assert(existsSync(candidate), 'input_candidate_preserved');
    const sourceB = crossCode ? candidate : join(root, 'samebaseline-b');
    let witnessB = currentCandidate;
    if (crossCode) witnessB = verifyNativeRuntimeBundle(sourceB);
    else if (relocated) {
      await stage('fixture_witness', () => copyCandidate(relocated.unpacked, sourceB));
      // Only private, unpublished witness manifests change. Runtime/app files stay byte-identical.
      const terminalManifestPath = join(sourceB, 'terminal', 'terminal-manifest.json');
      const terminalManifest = JSON.parse(readFileSync(terminalManifestPath, 'utf8'));
      terminalManifest.productVersion =
        terminalManifest.productVersion === '0.1.1' ? '0.1.2' : '0.1.1';
      rmSync(terminalManifestPath);
      security.writePrivateArtifactFile(
        terminalManifestPath,
        Buffer.from(`${JSON.stringify(terminalManifest, null, 2)}\n`),
      );
      const terminalB = verifyEmbeddedRuntimeBundle(join(sourceB, 'terminal'));
      const nativeManifestPath = join(sourceB, 'native-manifest.json');
      const nativeManifest = JSON.parse(readFileSync(nativeManifestPath, 'utf8'));
      nativeManifest.terminalManifestSha256 = terminalB.digest;
      rmSync(nativeManifestPath);
      security.writePrivateArtifactFile(
        nativeManifestPath,
        Buffer.from(`${JSON.stringify(nativeManifest, null, 2)}\n`),
      );
      witnessB = verifyNativeRuntimeBundle(sourceB);
      assert.notEqual(witnessB.digest, originalCandidate.digest);
      assert.deepEqual(witnessB.manifest.files, originalCandidate.manifest.files);
      assert.deepEqual(witnessB.terminal.manifest.files, originalCandidate.terminal.manifest.files);
    }
    const installedA = await stage('install_a', () =>
      installNativeBundle({ bundleRoot: sourceA, prefix }),
    );
    assert.equal(installedA.candidateId, originalCandidate.digest);
    const a = installedA.releaseRoot;
    type Store = Awaited<
      ReturnType<typeof import('../../../packages/agent/src/sqlite').openSqliteStore>
    >;
    type Snapshot = {
      metadata: Awaited<ReturnType<Store['getMetadata']>>;
      view: Awaited<ReturnType<Store['getView']>>;
      messages: Awaited<ReturnType<Store['listMessages']>>;
      executions: Awaited<ReturnType<Store['listExecutions']>>;
      commands: Awaited<ReturnType<Store['getCommand']>>[];
      savedOutputs: Awaited<ReturnType<Store['getModelOutputSnapshot']>>[];
      stopCommands?: NonNullable<Awaited<ReturnType<Store['getCommand']>>>[];
    };
    const terminalManifest = originalCandidate.terminal.manifest;
    const electronNode = terminalManifest.electronRuntime;
    // Native Electron releases share one manifest-bound outer Electron binary;
    // only the legacy independently runnable Terminal keeps its own executable.
    const runtime = electronNode
      ? join(a, originalCandidate.manifest.entries.electron)
      : join(a, 'terminal', terminalManifest.entries.runtime);
    assert(existsSync(runtime), 'installed_sqlite_reader_runtime_required');
    const sqliteEntry = [
      'node_modules/@kite-ai/agent/sqlite.js',
      'code/@kite-ai/agent/sqlite.js',
    ].filter((entry) => terminalManifest.files.some((file) => file.path === entry));
    assert.equal(sqliteEntry.length, 1, 'installed_sqlite_entry_must_be_unique_and_manifest_bound');
    const reader = join(home, 'installed-sqlite-reader.mjs');
    security.writePrivateFile(
      reader,
      Buffer.from(`
import assert from 'node:assert/strict';
import {openSqliteStore} from ${JSON.stringify(pathToFileURL(join(a, 'terminal', sqliteEntry[0]!)).href)};
const electron = ${JSON.stringify(electronNode ?? null)};
if (electron) {
  assert.equal(process.versions.bun, undefined);
  assert.equal(process.versions.electron, electron.version);
  assert.equal(process.versions.node, electron.nodeVersion);
} else assert(process.versions.bun, 'installed_legacy_runtime_must_be_bun');
const [mode, count, milliseconds] = process.argv.slice(2);
assert(['seed', 'snapshot', 'wait', 'wait-stop', 'wait-follow'].includes(mode));
const sessionId = ${JSON.stringify(sessionId)};
const store = await openSqliteStore({
  dataRoot: ${JSON.stringify(dataRoot)},
  profile: 'default',
  ...(mode === 'seed' ? {} : {mode: 'readonly'}),
});
let output;
try {
  const metadata = await store.getMetadata();
  if (mode === 'seed') {
    await store.createWorkspace({
      expectedStoreId: metadata.storeId,
      id: 'windows-native-workspace',
      name: 'Windows Native installed workspace',
      rootUri: ${JSON.stringify(pathToFileURL(workspace).href)},
    });
    await store.createSession({
      expectedStoreId: metadata.storeId,
      subjectId: 'local-user',
      commandId: 'windows-native-create',
      sessionId,
      workspaceId: 'windows-native-workspace',
      title: ${JSON.stringify(sessionTitle)},
    });
    output = metadata.storeId;
  } else if (mode === 'wait' || mode === 'wait-stop' || mode === 'wait-follow') {
    const stop = Date.now() + Number(milliseconds);
    do {
      const {runs} = await store.getView(sessionId);
      const wanted = mode === 'wait-stop' ? 'cancelled' : 'completed';
      const settled = mode === 'wait-stop'
        ? runs.length === 1 && runs[0].status === wanted && !runs[0].isActive
        : mode === 'wait-follow'
          ? runs.length === 2 && runs.filter((run) => run.status === 'cancelled' && !run.isActive).length === 1
            && runs.filter((run) => run.status === 'completed' && !run.isActive).length === 1
          : runs.length === Number(count) && runs.every((run) => run.status === wanted);
      if (settled) {
        output = true;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 25));
    } while (Date.now() < stop);
    assert.equal(output, true, 'windows_native_current_complete_runs_required');
  } else {
    const view = await store.getView(sessionId);
    const messages = await store.listMessages(sessionId);
    const executions = await store.listExecutions(sessionId);
    const commands = await Promise.all(view.runs.map((run) => store.getCommand(run.originCommandId)));
    const savedOutputs = await Promise.all(executions
      .filter((execution) => execution.kind === 'model')
      .map((execution) => store.getModelOutputSnapshot({
        expectedStoreId: metadata.storeId,
        sessionId,
        subjectId: 'local-user',
        executionId: execution.id,
      })));
    assert.deepEqual(await store.getMetadata(), metadata, 'readonly_snapshot_must_not_mutate');
    output = {metadata, view, messages, executions, commands, savedOutputs};
    if (${JSON.stringify(stopCold)}) {
      // No installed enumeration API for settled commands. Query only ids in
      // the isolated Session using a physically readonly second connection.
      const { DatabaseSync } = await import('node:sqlite');
      const db = new DatabaseSync(${JSON.stringify(profile.databasePath)}, { readOnly: true });
      try {
        const rows = db.prepare("SELECT id FROM command WHERE session_id=? AND kind='command.cancel' ORDER BY seq").all(sessionId);
        output.stopCommands = await Promise.all(rows.map(({id}) => store.getCommand(id)));
      } finally {
        db.close();
      }
      assert.deepEqual(await store.getMetadata(), metadata, 'readonly_stop_snapshot_must_not_mutate');
    }
  }
} finally {
  await store.close();
}
console.log(JSON.stringify(output));
`),
    );
    const runInstalledReader = async <T>(
      mode: 'seed' | 'wait' | 'wait-stop' | 'wait-follow' | 'snapshot',
      count?: number,
      windowDeadline = Infinity,
    ) => {
      const commandDeadline = Math.min(
        Date.now() + (mode.startsWith('wait') ? 10000 : 30000),
        deadline,
        windowDeadline,
      );
      const operation = async () => {
        const child = await start(
          runtime,
          [
            ...(electronNode ? ['--no-global-search-paths'] : []),
            // Electron's separate read-only sqlite connection only discovers
            // committed Stop ids; preserve diagnostic stderr for all other warnings.
            ...(stopCold && mode === 'snapshot' ? ['--disable-warning=ExperimentalWarning'] : []),
            reader,
            mode,
            ...(count === undefined
              ? []
              : [String(count), String(Math.max(1, commandDeadline - Date.now() - 1000))]),
          ],
          commandDeadline,
          { cwd: home, env: electronNode ? { ...env, ELECTRON_RUN_AS_NODE: '1' } : env },
        );
        const [code, stdout, stderr] = await consume(child);
        assert.equal(code, 0, `installed_sqlite_${mode}: ${stderr}`);
        assert.equal(stderr, '');
        const proof = await confirmedClose(child, commandDeadline);
        record('installed_sqlite', {
          mode,
          runtime: electronNode ? 'electron-node' : 'bun',
          proof,
        });
        return JSON.parse(stdout) as T;
      };
      return await bounded(operation(), commandDeadline - Date.now(), `installed_sqlite_${mode}`);
    };
    const originalStoreId = await runInstalledReader<string>('seed');
    assert.equal(typeof originalStoreId, 'string');
    assert(originalStoreId, 'installed_seed_store_identity_required');
    const configPath = join(profile.profilePath, 'config.jsonc');
    security.writePrivateFile(
      configPath,
      Buffer.from(
        JSON.stringify({
          modelId: 'fixed',
          tools: crossCode
            ? []
            : [
                { id: 'files.read', definitionVersion: '5' },
                { id: 'files.write', definitionVersion: '3' },
              ],
          models: [
            {
              id: 'fixed',
              provider: 'compatible',
              model: 'fixed',
              ...(crossCode ? { modelCapabilities: { contextWindowTokens: 1_000_000 } } : {}),
              baseURL: `${provider.url.href}v1`,
            },
          ],
        }),
      ),
    );
    const configBytes = readFileSync(configPath);
    const userConfiguration = ownedUserConfiguration(home);
    security.writePrivateFile(userConfiguration.path, configBytes);
    const readHistory = async () => {
      const { metadata, view, messages, executions, commands, savedOutputs } =
        await runInstalledReader<Snapshot>('snapshot');
      const outputs = await Promise.all(
        savedOutputs.map(async (saved, index) => {
          const expectedTool = crossCode ? undefined : installedTools[index];
          const expectedBody = crossCode ? completedTasks[index]!.body : expectedTool ? '' : body;
          let full: Awaited<ReturnType<typeof readModelOutput>>;
          if (saved.output === null) {
            assert.equal(saved.complete, true);
            full = {
              content: saved.content,
              reasoning: saved.reasoning,
              toolCalls: saved.toolCalls,
              complete: saved.complete,
            };
            assert.equal(full.content, expectedBody);
            assert.equal(Buffer.byteLength(full.content), Buffer.byteLength(expectedBody));
            assert.equal(sha(Buffer.from(full.content)), sha(Buffer.from(expectedBody)));
            assert.equal(full.reasoning, '');
          } else {
            assert(saved.complete && saved.output, 'original_complete_output_required');
            full = await readModelOutput(
              saved.output,
              {
                storeId: saved.originStoreId,
                sessionId,
                subjectId: 'local-user',
                executionId: saved.identity.executionId,
              },
              async (reference) =>
                readFileSync(
                  join(profile.profilePath, 'blobs', reference.hash.slice(0, 2), reference.hash),
                ),
            );
            assert.equal(full.content, expectedBody);
            assert.equal(saved.output.contentBytes, String(Buffer.byteLength(expectedBody)));
            assert.equal(saved.output.head.storeId, originalStoreId);
          }
          assert.equal(full.reasoning, '');
          assert.deepEqual(
            full.toolCalls.map((call) => call.id),
            expectedTool ? [expectedTool.id] : [],
          );
          return { saved, full };
        }),
      );
      assert.equal(view.session.id, sessionId);
      if (crossCode) {
        assert.equal(view.runs.length, completedTasks.length);
        assert.equal(executions.length, completedTasks.length);
        assert.equal(commands.length, completedTasks.length);
        assert.equal(outputs.length, completedTasks.length);
        for (let index = 0; index < completedTasks.length; index++) {
          const run = view.runs[index]!,
            execution = executions[index]!,
            command = commands[index]!;
          assert.equal(run.status, 'completed');
          assert.equal(execution.status, 'succeeded');
          assert.equal(execution.originStoreId, originalStoreId);
          assert.equal(execution.runId, run.id);
          assert.equal(command.id, run.originCommandId);
          assert.equal(command.status, 'applied');
          assert.equal(command.originStoreId, originalStoreId);
          assert.equal(outputs[index]!.saved.originStoreId, originalStoreId);
          assert.equal(outputs[index]!.saved.identity.executionId, execution.id);
          assert.equal(outputs[index]!.saved.identity.runId, run.id);
          assert.equal(outputs[index]!.full.complete, true);
        }
        assert.deepEqual(
          messages.filter((message) => message.role === 'user').map((message) => message.content),
          completedTasks.map((task) => task.input),
        );
        assert.equal(providerCalls, completedTasks.length);
      } else {
        assert.equal(view.runs.length, 1);
        assert.equal(view.runs[0]!.status, 'completed');
        const models = executions.filter((execution) => execution.kind === 'model');
        const tools = executions.filter((execution) => execution.kind === 'tool');
        assert.equal(models.length, noReplayCalls);
        assert.equal(executions.length, noReplayCalls + installedTools.length);
        assert.deepEqual(
          tools.map((execution) => execution.callId),
          installedTools.map((tool) => tool.id),
        );
        assert.deepEqual(
          tools.map((execution) => execution.definitionId),
          ['files.write', 'files.read'],
        );
        for (const execution of executions) {
          assert.equal(execution.status, 'succeeded');
          assert.equal(execution.originStoreId, originalStoreId);
          assert.equal(execution.runId, view.runs[0]!.id);
        }
        assert(JSON.stringify(tools[1]!.result).includes(fileContent));
        assert.equal(readFileSync(join(workspace, relativeFile), 'utf8'), fileContent);
        assert.deepEqual(
          messages
            .filter((message) => message.role === 'tool')
            .map((message) => message.toolCallId),
          installedTools.map((tool) => tool.id),
        );
        assert.equal(
          messages.filter((message) => message.role === 'assistant' && message.content === body)
            .length,
          1,
        );
        assert.equal(commands[0]!.id, view.runs[0]!.originCommandId);
        assert.equal(commands[0]!.status, 'applied');
        assert.equal(commands[0]!.originStoreId, originalStoreId);
        assert.equal(messages.filter((message) => message.role === 'user').at(-1)?.content, input);
        for (const [index, output] of outputs.entries()) {
          assert.equal(output.saved.originStoreId, originalStoreId);
          assert.equal(output.saved.identity.executionId, models[index]!.id);
          assert.equal(output.saved.identity.runId, view.runs[0]!.id);
          assert.equal(output.full.complete, true);
        }
        assert.equal(providerCalls, noReplayCalls);
      }
      return { metadata, runs: view.runs, messages, executions, commands, outputs };
    };
    type History = Awaited<ReturnType<typeof readHistory>>;
    const sameHistory = (actual: History, expected: History, storeId: string) => {
      assert.equal(actual.metadata.storeId, storeId);
      for (const output of actual.outputs) assert.equal(output.saved.storeId, storeId);
      for (const name of ['runs', 'messages', 'executions', 'commands'] as const)
        assert.deepEqual(actual[name], expected[name]);
      assert.deepEqual(
        actual.outputs.map(({ saved, full }) => ({
          saved: { ...saved, storeId: originalStoreId, snapshotCursor: 'independent-read-cursor' },
          full,
        })),
        expected.outputs.map(({ saved, full }) => ({
          saved: { ...saved, storeId: originalStoreId, snapshotCursor: 'independent-read-cursor' },
          full,
        })),
      );
      assert.equal(providerAttempts, providerCalls, 'cold_reads_must_not_replay_model');
      if (crossCode) assert.equal(providerCalls, completedTasks.length);
      else assert.equal(providerCalls, noReplayCalls);
    };
    const leases = (releaseRoot: string, busy: boolean) => {
      for (const path of [releaseRoot, join(releaseRoot, 'terminal')]) {
        let acquired: ReturnType<typeof acquireArtifactAccess> | undefined;
        try {
          if (busy)
            assert.throws(() => {
              acquired = acquireArtifactAccess({ root: path, mode: 'exclusive' });
            }, /busy|in.use/i);
          else acquired = acquireArtifactAccess({ root: path, mode: 'exclusive' });
        } finally {
          acquired?.release();
        }
      }
    };
    const busyUninstall = (selected = prefix) => {
      assert.throws(() => uninstallNativeBundle(selected), /busy|in.use/i);
      assert(existsSync(selected));
    };
    const findMembers = async (
      child: WindowsOwnedChild,
      releaseRoot: string,
      selected: string,
      driverDeadline: number,
    ) => {
      const candidate = releaseRoot === a ? originalCandidate : witnessB;
      const bootstrap = readWindowsNativeInstallation(selected).bootstrap;
      const serviceEntrypoint = join(
        releaseRoot,
        'terminal',
        candidate.terminal.manifest.entries.service,
      );
      const electron = candidate.terminal.manifest.electronRuntime;
      const desktop = join(releaseRoot, candidate.manifest.entries.electron);
      const service = electron
        ? desktop
        : join(releaseRoot, 'terminal', candidate.terminal.manifest.entries.runtime);
      const verifier = electron
        ? join(selected, 'releases', bootstrap.candidateId, candidate.manifest.entries.electron)
        : join(selected, 'bin', 'native-verifier.exe');
      const observed = new Map<
        string,
        {
          pid: number;
          parentPid: number;
          creationTime: string;
          executable: string;
          firstSeenMs: number;
          matches: string[];
        }
      >();
      // A cold verifier alone can take 10 seconds. The new Stop-only case
      // uses its existing per-window driver budget; A/B/A keeps its original cap.
      const target = stopCold
        ? Math.min(driverDeadline, deadline)
        : Date.now() + Math.min(10000, remaining());
      const serviceObserver = electron ? createWindowsNativeServiceObserver() : undefined;
      try {
        while (Date.now() < target) {
          const members = child.retainMembers();
          for (const member of members) {
            if (observed.size >= 32) break;
            const identity = `${member.pid}:${member.creationTime}`;
            if (observed.has(identity)) continue;
            observed.set(identity, {
              pid: member.pid,
              parentPid: member.parentPid,
              creationTime: member.creationTime,
              executable: basename(member.executablePath),
              firstSeenMs: Date.now() - startedAt,
              matches: [
                ['verifier', verifier],
                ['main', desktop],
                ['service', service],
              ]
                .filter(([, path]) => samePath(member.executablePath, path!))
                .map(([role]) => role!),
            });
          }
          const verifiers = members.filter(
            (member) => member.parentPid === child.pid && samePath(member.executablePath, verifier),
          );
          const mains = members.filter(
            (member) =>
              samePath(member.executablePath, desktop) &&
              verifiers.some(
                (verifier) =>
                  member.parentPid === verifier.pid &&
                  BigInt(member.creationTime) >= BigInt(verifier.creationTime),
              ),
          );
          const services = members.filter(
            (member) =>
              samePath(member.executablePath, service) &&
              mains.some(
                (main) =>
                  member.parentPid === main.pid &&
                  BigInt(member.creationTime) >= BigInt(main.creationTime),
              ) &&
              (!serviceObserver || serviceObserver.matches(member, serviceEntrypoint)),
          );
          if (mains.length === 1 && services.length === 1) {
            for (const member of members)
              if (member !== mains[0] && member !== services[0]) member.close();
            assert.equal(mains[0]!.inspect(), 'alive');
            assert.equal(services[0]!.inspect(), 'alive');
            return { main: mains[0]!, service: services[0]! };
          }
          for (const member of members) member.close();
          await new Promise((resolve) => setTimeout(resolve, 25));
        }
      } finally {
        serviceObserver?.close();
      }
      record('window_members_unavailable', {
        rootPid: child.pid,
        expected: {
          verifier: basename(verifier),
          main: basename(desktop),
          service: basename(service),
        },
        observed: [...observed.values()],
      });
      throw Error('windows_native_original_main_service_required');
    };
    const evidenceForUIA = (member: WindowsOwnedJobMember) => {
      assert.equal(member.inspect(), 'alive', 'original_main_must_still_be_alive');
      return {
        pid: member.pid,
        creationTime: member.creationTime,
        executablePath: member.executablePath,
      };
    };
    const ui = async (
      main: WindowsOwnedJobMember,
      action: Parameters<NonNullable<typeof uia>['perform']>[0],
    ) => {
      assert(uia);
      assert.equal(main.inspect(), 'alive');
      return await uia.perform(action, Math.min(10000, remaining()));
    };
    let snapshotCount = 0,
      pendingSnapshots = 0,
      snapshotMs = 0;
    const snapshot = async (main: WindowsOwnedJobMember) => {
      const started = Date.now();
      const value = await ui(main, { ...evidenceForUIA(main), action: 'snapshot' });
      assert(Array.isArray(value.elements));
      snapshotCount++;
      snapshotMs += Date.now() - started;
      if (!value.elements.length) pendingSnapshots++;
      if (value.observation) record('snapshot_changed', { observation: value.observation });
      return value.elements;
    };
    const waitText = async (
      main: WindowsOwnedJobMember,
      text: string,
      bodyText = false,
      observationDeadline?: number,
    ) => {
      const target =
        observationDeadline === undefined
          ? Date.now() + Math.min(10000, remaining())
          : Math.min(observationDeadline, deadline);
      while (Date.now() < target) {
        const elements = await snapshot(main);
        const found = elements.find((element) =>
          bodyText
            ? element.text?.includes(text) || element.value?.includes(text)
            : element.name === text ||
              element.text?.includes(text) ||
              element.value?.includes(text),
        );
        if (found) return found;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      throw Error(`windows_native_visible_text_required:${text}`);
    };
    const waitCompletedRuns = async (main: WindowsOwnedJobMember, count: number) => {
      assert.equal(main.inspect(), 'alive', 'original_main_must_still_be_alive');
      assert.equal(await runInstalledReader<boolean>('wait', count), true);
      assert.equal(main.inspect(), 'alive', 'original_main_must_still_be_alive');
    };
    const windows: {
      child: WindowsOwnedChild;
      main: WindowsOwnedJobMember;
      service: WindowsOwnedJobMember;
      completion: ReturnType<typeof consume>;
      candidateId: string;
      driverDeadline: number;
    }[] = [];
    let currentDriverDeadline = 0;
    const openWindow = async (releaseRoot: string, candidateId: string) => {
      const selected = dirname(dirname(releaseRoot));
      if ((crossCode || stopCold) && !uia) {
        currentDriverDeadline = Math.min(deadline, Date.now() + 45000);
        uia = await createWindowsNativeUIA({ home, env, deadline: currentDriverDeadline });
      }
      const executable = join(selected, 'bin', 'kite-desktop.exe');
      const child =
        stopCold && !('cli' in originalCandidate.terminal.manifest.entries)
          ? await start(executable, [], currentDriverDeadline, {
              env: poisoned,
              cwd: workspace,
              observeNaturalJobDrainUntil: currentDriverDeadline,
            })
          : await start(executable, []);
      const completion = consume(child);
      let members: Awaited<ReturnType<typeof findMembers>>;
      try {
        members = await findMembers(child, releaseRoot, selected, currentDriverDeadline);
      } catch (error) {
        // A startup rejection can leave Electron's error window alive. Preserve
        // the actual failure output after the original Job's confirmed cleanup.
        try {
          const proof = await confirmedClose(child, deadline, false);
          const [code, _stdout, stderr] = await bounded(
            completion,
            remaining(),
            'startup_cleanup_output',
          );
          record('window_startup_failed', { code, stderr: stderr.slice(0, 8192), proof });
        } catch (cleanup) {
          throw new AggregateError([error, cleanup], 'windows_native_startup_cleanup_failed');
        }
        throw error;
      }
      const window = {
        child,
        ...members,
        completion,
        candidateId,
        driverDeadline: currentDriverDeadline,
      };
      windows.push(window);
      await waitText(
        window.main,
        sessionTitle,
        false,
        stopCold && !('cli' in originalCandidate.terminal.manifest.entries)
          ? window.driverDeadline
          : undefined,
      );
      await ui(window.main, {
        ...evidenceForUIA(window.main),
        action: 'clickByName',
        name: sessionTitle,
      });
      await waitText(window.main, '当前会话私有草稿');
      leases(releaseRoot, true);
      busyUninstall(selected);
      record('window_opened', {
        candidateId,
        snapshotCount,
        pendingSnapshots,
        snapshotMs,
        root: child.readEvidence().root,
        main: evidenceForUIA(window.main),
        service: evidenceForUIA(window.service),
      });
      return window;
    };
    const closeWindow = async (window: (typeof windows)[number], releaseRoot: string) => {
      const response = await ui(window.main, { ...evidenceForUIA(window.main), action: 'quit' });
      assert.equal(response.quitRequested, true);
      const exitDeadline = Math.min(Date.now() + 10000, deadline);
      const exiting = async () => {
        const result = await window.completion;
        // close() releases every borrowed member handle. Observe the original
        // Main/Service while those handles still carry kernel authority.
        assert.equal(window.main.inspect(), 'dead');
        assert.equal(window.service.inspect(), 'dead');
        window.main.close();
        window.service.close();
        const proof = await confirmedClose(window.child, exitDeadline);
        return { result, proof };
      };
      const {
        result: [code, _stdout, stderr],
        proof,
      } = await bounded(
        exiting(),
        Math.min(exitDeadline - Date.now(), remaining()),
        'native_normal_exit',
      );
      assert.equal(code, 0, stderr);
      leases(releaseRoot, false);
      if (crossCode || stopCold) {
        await uia!.close();
        uia = undefined;
        assert(Date.now() <= window.driverDeadline, 'cross_code_original_window_45s');
      }
      record('window_natural_exit', {
        candidateId: window.candidateId,
        proof,
        mainExited: true,
        serviceExited: true,
        doubleExclusive: true,
      });
    };
    const driverDeadline = Math.min(basicDeadline, Date.now() + 45000);
    record('driver_started', { deadlineMs: driverDeadline - startedAt, budgetMs: 45000 });
    currentDriverDeadline = driverDeadline;
    uia = await createWindowsNativeUIA({ home, env, deadline: driverDeadline });
    const first = await openWindow(a, installedA.candidateId);
    if (stopCold) {
      const waitActionable = async (
        window: typeof first,
        name: string,
        role: 'ControlType.Edit' | 'ControlType.Button',
      ) => {
        const target = Math.min(window.driverDeadline, deadline, Date.now() + 10000);
        while (Date.now() < target) {
          const matches = (await snapshot(window.main)).filter(
            (element) =>
              element.name === name &&
              element.controlType === role &&
              element.enabled &&
              !element.offscreen &&
              (role === 'ControlType.Button' ||
                element.value !== undefined ||
                element.text !== undefined),
          );
          assert(matches.length <= 1, 'windows_native_actionable_control_not_unique');
          if (matches.length === 1) return;
          await new Promise((resolve) => setTimeout(resolve, 25));
        }
        throw Error(`windows_native_actionable_control_required:${name}`);
      };
      const ensureFixedModel = async (window: typeof first) => {
        const popup = '模型与思考程度';
        const model = '模型：fixed，思考程度：中';
        const opener = '模型：选择模型';
        const choose = '选择模型，当前 未选择';
        const fixedOption = '选择模型 fixed';
        const matches = (rows: WindowsNativeUIAElement[], name: string, role: string) =>
          rows.filter(
            (row) => row.name === name && row.controlType === role && row.enabled && !row.offscreen,
          );
        const activate = async (name: typeof opener | typeof choose) =>
          await ui(window.main, {
            ...evidenceForUIA(window.main),
            action: 'openFixedModelPicker',
            name,
            match: 'exact',
          });
        const wait = async (check: (rows: WindowsNativeUIAElement[]) => boolean, label: string) => {
          const target = Math.min(window.driverDeadline, deadline, Date.now() + 10000);
          while (Date.now() < target) {
            const rows = await snapshot(window.main);
            if (check(rows)) return rows;
            await new Promise((resolve) => setTimeout(resolve, 25));
          }
          throw Error('windows_model_probe_' + label);
        };
        const rows = await wait(
          (rows) =>
            matches(rows, model, 'ControlType.Button').length === 1 ||
            matches(rows, opener, 'ControlType.Button').length === 1,
          'initial',
        );
        if (matches(rows, model, 'ControlType.Button').length === 1) {
          assert.equal(matches(rows, popup, 'ControlType.Window').length, 0);
          record('fixed_model_ready', { source: 'already_selected' });
          return;
        }
        assert.equal(matches(rows, opener, 'ControlType.Button').length, 1);
        assert.equal((await activate(opener)).modelPickerActivated, true);
        await wait(
          (rows) =>
            matches(rows, popup, 'ControlType.Window').length === 1 &&
            matches(rows, choose, 'ControlType.Button').length === 1,
          'popup',
        );
        assert.equal((await activate(choose)).modelPickerActivated, true);
        await wait(
          (rows) =>
            matches(rows, popup, 'ControlType.Window').length === 1 &&
            matches(rows, fixedOption, 'ControlType.ListItem').length === 1,
          'option',
        );
        const proof = await ui(window.main, {
          ...evidenceForUIA(window.main),
          action: 'selectFixedModel',
        });
        assert.equal(proof.optionInvoked, true);
        await wait(
          (rows) =>
            matches(rows, model, 'ControlType.Button').length === 1 &&
            matches(rows, popup, 'ControlType.Window').length === 1,
          'selected',
        );
        const dismissed = await ui(window.main, {
          ...evidenceForUIA(window.main),
          action: 'closeFixedModelPicker',
        });
        assert.equal(dismissed.modelPickerDismissed, true);
        await wait(
          (rows) =>
            rows.length > 0 &&
            matches(rows, model, 'ControlType.Button').length === 1 &&
            matches(rows, popup, 'ControlType.Window').length === 0,
          'closed_selected',
        );
        record('fixed_model_ready', { source: 'ordinary_picker' });
      };
      const submit = async (window: typeof first, text: string) => {
        await ensureFixedModel(window);
        await waitActionable(window, '当前会话私有草稿', 'ControlType.Edit');
        const draft = await ui(window.main, {
          ...evidenceForUIA(window.main),
          action: 'fillByName',
          name: '当前会话私有草稿',
          inputMethod: 'keyboard',
          text,
        });
        assert.equal(draft.filled, text);
        await waitActionable(window, '发送明确的新轮次', 'ControlType.Button');
        await ui(window.main, {
          ...evidenceForUIA(window.main),
          action: 'clickByName',
          name: '发送明确的新轮次',
        });
      };
      const checkCalls = (count: number) => {
        if (providerError) throw providerError;
        assert.equal(providerCalls, count, 'unexpected_model_dispatch');
        assert.equal(providerAttempts, count, 'unexpected_model_attempt');
      };
      await submit(first, heldPrompt);
      const visiblePartial = await waitText(first.main, partial, true);
      const active = await runInstalledReader<Snapshot>(
        'snapshot',
        undefined,
        first.driverDeadline,
      );
      assert.equal(active.metadata.storeId, originalStoreId);
      assert.equal(active.view.session.id, sessionId);
      assert.equal(active.view.runs.length, 1);
      const originalRun = active.view.runs[0]!;
      assert.equal(originalRun.isActive, true);
      const originalCommand = active.commands[0]!;
      assert.equal(originalCommand.id, originalRun.originCommandId);
      assert.equal(originalCommand.status, 'applied');
      assert.deepEqual(active.stopCommands, []);
      assert.equal(active.executions.length, 1);
      assert.equal(active.executions[0]!.kind, 'model');
      assert.equal(active.executions[0]!.runId, originalRun.id);
      checkCalls(1);
      await waitActionable(first, '停止任务', 'ControlType.Button');
      await ui(first.main, {
        ...evidenceForUIA(first.main),
        action: 'clickByName',
        name: '停止任务',
      });
      assert.equal(await runInstalledReader<boolean>('wait-stop', 1, first.driverDeadline), true);
      const stopDeadline = Math.min(first.driverDeadline, Date.now() + 3000);
      while (!heldAborted && Date.now() < stopDeadline)
        await new Promise((resolve) => setTimeout(resolve, 25));
      assert(heldAborted, 'held_model_transport_must_abort_before_quit');
      const stopped = await runInstalledReader<Snapshot>(
        'snapshot',
        undefined,
        first.driverDeadline,
      );
      assert.equal(stopped.view.runs.length, 1);
      assert.equal(stopped.view.runs[0]!.id, originalRun.id);
      assert.equal(stopped.view.runs[0]!.status, 'cancelled');
      assert.equal(stopped.view.runs[0]!.isActive, false);
      assert.equal(stopped.commands[0]!.id, originalCommand.id);
      assert.equal(stopped.executions.length, 1);
      assert.equal(stopped.executions[0]!.id, active.executions[0]!.id);
      assert.equal(stopped.executions[0]!.status, 'cancelled');
      assert.equal(stopped.stopCommands?.length, 1);
      const stop = stopped.stopCommands![0]!;
      assert.equal(stop.status, 'applied');
      assert.equal(stop.originStoreId, originalStoreId);
      assert.deepEqual(stop.request, {
        kind: 'command.cancel',
        targetCommandId: originalCommand.id,
      });
      const receipt = stop.receipt as {
        kind: string;
        targetCommandId: string;
        outcome: string;
        affectedCount: number;
      };
      assert.deepEqual(receipt, {
        kind: 'command.cancel',
        targetCommandId: originalCommand.id,
        outcome: 'cancel_requested',
        affectedCount: receipt.affectedCount,
      });
      assert(Number.isSafeInteger(receipt.affectedCount) && receipt.affectedCount > 0);
      checkCalls(1);
      await closeWindow(first, a);

      const cold = await openWindow(a, installedA.candidateId);
      assert.notEqual(cold.main.creationTime, first.main.creationTime);
      assert.notEqual(cold.service.creationTime, first.service.creationTime);
      await waitText(cold.main, heldPrompt, true);
      const reopened = await runInstalledReader<Snapshot>(
        'snapshot',
        undefined,
        cold.driverDeadline,
      );
      assert.equal(reopened.metadata.storeId, originalStoreId);
      assert.equal(reopened.view.session.id, sessionId);
      assert.deepEqual(reopened.view.runs, stopped.view.runs);
      assert.deepEqual(reopened.messages, stopped.messages);
      assert.deepEqual(reopened.executions, stopped.executions);
      assert.deepEqual(reopened.commands, stopped.commands);
      assert.deepEqual(reopened.stopCommands, stopped.stopCommands);
      checkCalls(1);

      // Select only workspace-contained writes through the real restored session's
      // permission control. Automatic review is tested elsewhere and this local
      // deterministic task never chooses unrestricted mode.
      const automaticPermission = '权限：自动审核';
      const workspacePermission = '权限：工作区内修改';
      const workspaceChoice = '工作区内修改 允许工作区写入；外部写入和联网须批准';
      await waitActionable(cold, automaticPermission, 'ControlType.Button');
      const menuOpened = await ui(cold.main, {
        ...evidenceForUIA(cold.main),
        action: 'openWorkspacePermissionMenu',
        name: automaticPermission,
        match: 'exact',
      });
      assert.equal(menuOpened.workspacePermissionMenuActivated, true);
      const confirmPermission = async (expected: 'open' | 'selected') => {
        const target = Math.min(cold.driverDeadline, deadline, Date.now() + 10000);
        do {
          const rows = (await snapshot(cold.main)).filter(
            ({ enabled, offscreen }) => enabled && !offscreen,
          );
          const count = (name: string, controlType: string) =>
            rows.filter((row) => row.name === name && row.controlType === controlType).length;
          const menus = count(automaticPermission, 'ControlType.Menu');
          const choices = count(workspaceChoice, 'ControlType.RadioButton');
          const selected = count(workspacePermission, 'ControlType.Button');
          assert(
            menus <= 1 && choices <= 1 && selected <= 1,
            'windows_workspace_permission_not_unique',
          );
          if (
            (expected === 'open' && menus === 1 && choices === 1) ||
            (expected === 'selected' && selected === 1 && menus === 0 && choices === 0)
          )
            return;
          await new Promise((resolve) => setTimeout(resolve, 25));
        } while (Date.now() < target);
        throw Error(`windows_workspace_permission_not_observed:${expected}`);
      };
      await confirmPermission('open');
      const permission = await ui(cold.main, {
        ...evidenceForUIA(cold.main),
        action: 'selectWorkspacePermission',
      });
      assert.equal(permission.workspacePermissionSelected, true);
      await confirmPermission('selected');
      record('workspace_permission_selected', {
        label: workspacePermission,
        menuDismissed: true,
      });
      await submit(cold, followPrompt);
      await waitText(cold.main, followBody, true);
      assert.equal(await runInstalledReader<boolean>('wait-follow', 2, cold.driverDeadline), true);
      const complete = await runInstalledReader<Snapshot>(
        'snapshot',
        undefined,
        cold.driverDeadline,
      );
      assert.equal(complete.view.runs.length, 2);
      assert.deepEqual(
        complete.view.runs.find((run) => run.id === originalRun.id),
        stopped.view.runs[0],
      );
      assert.deepEqual(complete.stopCommands, stopped.stopCommands);
      assert.deepEqual(
        complete.executions.find((row) => row.id === active.executions[0]!.id),
        stopped.executions[0],
      );
      const successor = complete.view.runs.find((run) => run.id !== originalRun.id)!;
      assert.equal(successor.status, 'completed');
      assert.equal(successor.isActive, false);
      assert.notEqual(successor.originCommandId, originalCommand.id);
      const successorExecutions = complete.executions.filter((row) => row.runId === successor.id);
      const successorModels = successorExecutions.filter((row) => row.kind === 'model');
      const successorTools = successorExecutions.filter((row) => row.kind === 'tool');
      assert.equal(complete.executions.length, 1 + noReplayCalls + installedTools.length);
      assert.equal(successorModels.length, noReplayCalls);
      assert.equal(successorTools.length, installedTools.length);
      assert.deepEqual(
        successorTools.map((row) => row.callId),
        installedTools.map((tool) => tool.id),
      );
      assert.deepEqual(
        successorTools.map((row) => row.definitionId),
        ['files.write', 'files.read'],
      );
      assert(successorExecutions.every((row) => row.status === 'succeeded'));
      assert(successorExecutions.every((row) => row.originStoreId === originalStoreId));
      assert(JSON.stringify(successorTools[1]!.result).includes(fileContent));
      assert.equal(readFileSync(join(workspace, relativeFile), 'utf8'), fileContent);
      assert.deepEqual(
        complete.messages.filter((row) => row.role === 'tool').map((row) => row.toolCallId),
        installedTools.map((tool) => tool.id),
      );
      const successorExecution = successorModels.at(-1)!;
      assert.equal(
        complete.messages.filter((row) => row.role === 'assistant' && row.content === followBody)
          .length,
        1,
      );
      checkCalls(stopColdProviderCalls);
      await closeWindow(cold, a);
      checkCalls(stopColdProviderCalls);
      uninstallNativeBundle(prefix);
      assert(!existsSync(prefix), 'isolated_private_installation_removed');
      assert.equal(verifyNativeRuntimeBundle(candidate).digest, currentCandidate.digest);
      result = {
        qualification: 'windows-native-agent-loop-stop-cold',
        candidateId: installedA.candidateId,
        originalStoreId,
        sessionId,
        originalRunId: originalRun.id,
        originalExecutionId: stopped.executions[0]!.id,
        originalCommandId: originalCommand.id,
        stopCommandId: stop.id,
        stopReceipt: receipt,
        stoppedRunStatus: 'cancelled',
        providerAttempts,
        providerCalls,
        heldAborted,
        visiblePartial,
        successorRunId: successor.id,
        successorExecutionId: successorExecution.id,
        successorCommandId: successor.originCommandId,
        successorTools: successorTools.map(({ id, callId, definitionId }) => ({
          id,
          callId,
          definitionId,
        })),
        records,
      };
      assert.equal(owners.size, 0, 'stop_cold_owns_no_remaining_processes');
      assert.equal(uia, undefined);
      remaining();
      provider.stop(true);
      return result;
    }
    const draft = await ui(first.main, {
      ...evidenceForUIA(first.main),
      action: 'fillByName',
      name: '当前会话私有草稿',
      text: input,
    });
    assert.equal(draft.filled, input);
    await ui(first.main, {
      ...evidenceForUIA(first.main),
      action: 'clickByName',
      name: '发送明确的新轮次',
    });
    const visibleA: WindowsNativeUIAElement = await waitText(first.main, body, true);
    await waitCompletedRuns(first.main, 1);
    let originalHistory = await readHistory();
    const appendTask = async (window: Awaited<ReturnType<typeof openWindow>>, index: number) => {
      const prior = originalHistory,
        task = tasks[index]!;
      const draft = await ui(window.main, {
        ...evidenceForUIA(window.main),
        action: 'fillByName',
        name: '当前会话私有草稿',
        text: task.input,
      });
      assert.equal(draft.filled, task.input);
      await ui(window.main, {
        ...evidenceForUIA(window.main),
        action: 'clickByName',
        name: '发送明确的新轮次',
      });
      await waitText(window.main, task.body, true);
      await waitCompletedRuns(window.main, completedTasks.length + 1);
      completedTasks.push(task);
      const current = await readHistory();
      for (const name of ['runs', 'messages', 'executions', 'commands'] as const)
        for (const row of prior[name]) {
          assert(row, 'original_history_row_required');
          assert.deepEqual(
            current[name].find((item) => item?.id === row.id),
            row,
            'new_work_must_preserve_original_ids_and_complete_facts',
          );
        }
      assert(BigInt(current.metadata.lastChangeCursor) > BigInt(prior.metadata.lastChangeCursor));
      originalHistory = current;
    };
    if (splitRuntime) {
      const before = readFileSync(join(prefix, 'active'));
      assert.throws(
        () => installNativeBundle({ bundleRoot: sourceB, prefix }),
        /install_runtime_change_requires_reinstall/,
      );
      assert.deepEqual(readFileSync(join(prefix, 'active')), before);
    }
    const installedB = await stage('select_b_while_a_alive', () =>
      installNativeBundle({ bundleRoot: sourceB, prefix: currentPrefix }),
    );
    const b = installedB.releaseRoot;
    assert.equal(installedB.candidateId, witnessB.digest);
    assert.equal(first.main.inspect(), 'alive');
    assert.equal(first.service.inspect(), 'alive');
    leases(a, true);
    busyUninstall();
    assert.equal(
      readFileSync(join(currentPrefix, 'active'), 'utf8').split('\n')[0],
      witnessB.digest,
    );
    await waitText(first.main, body, true);
    sameHistory(await readHistory(), originalHistory, originalStoreId);
    await closeWindow(first, a);
    const second = await openWindow(b, installedB.candidateId);
    await waitText(second.main, body, true);
    sameHistory(await readHistory(), originalHistory, originalStoreId);
    if (crossCode) await appendTask(second, 1);
    await closeWindow(second, b);
    if (splitRuntime)
      assert.equal(
        readFileSync(join(prefix, 'active'), 'utf8').split('\n')[0],
        installedA.candidateId,
      );
    else {
      const rollback = await stage('rollback_a', () => rollbackNativeBundle(prefix));
      assert.equal(rollback.candidateId, installedA.candidateId);
    }
    const third = await openWindow(a, installedA.candidateId);
    await waitText(third.main, crossCode ? tasks[1]!.body : body, true);
    sameHistory(await readHistory(), originalHistory, originalStoreId);
    if (crossCode) await appendTask(third, 2);
    await closeWindow(third, a);
    if (crossCode) {
      const selected = await stage('select_current_b_final_cold', () =>
        installNativeBundle({ bundleRoot: sourceB, prefix: currentPrefix }),
      );
      assert.equal(selected.candidateId, witnessB.digest);
      const fourth = await openWindow(b, selected.candidateId);
      for (const task of tasks) await waitText(fourth.main, task.body, true);
      const finalCold = await readHistory();
      sameHistory(finalCold, originalHistory, originalStoreId);
      assert.equal(
        finalCold.metadata.lastChangeCursor,
        originalHistory.metadata.lastChangeCursor,
        'cold_read_must_preserve_exact_cursor',
      );
      await closeWindow(fourth, b);
    } else assert(Date.now() <= driverDeadline, 'original_basic_driver_45s');
    if (uia) {
      const ms = remaining();
      await bounded(uia.close(), ms, 'uia_cleanup');
    }
    uia = undefined;
    remaining();
    const basicElapsedMs = Date.now() - startedAt;
    record('basic_complete', {
      basicElapsedMs,
      originalBudgetMs: crossCode ? 420000 : 120000,
      providerCalls,
    });

    // Maintenance has its original independent whole budget; no reset within either leg.
    const maintenanceStarted = Date.now();
    deadline = Math.min(
      maintenanceStarted + 180000,
      crossCode ? (wholeDeadline ?? Infinity) : Infinity,
    );
    leases(a, false);
    leases(b, false);
    const cli = join(currentPrefix, 'bin', 'kite.exe');
    const scope = ['--data-root', dataRoot, '--profile', 'default'];
    const maintenance = async (action: string, args: string[]) => {
      const value = await execute(`maintenance_${action}`, [cli, 'maintenance', action, ...args]);
      assert.equal(value.kind, 'offline_maintenance');
      assert.equal(value.action, action);
      if (crossCode) assert.equal(providerCalls, 3);
      else assert.equal(providerCalls, noReplayCalls);
      return value;
    };
    assert.deepEqual(readFileSync(userConfiguration.path), configBytes);
    const beforeBackup = {
      core: sha(readFileSync(profile.databasePath)),
      native: sha(readFileSync(join(profile.profilePath, 'desktop-private', 'data.sqlite'))),
      config: sha(readFileSync(configPath)),
    };
    const backupResult = await maintenance('backup', [
      ...scope,
      '--destination',
      join(root, 'backups'),
    ]);
    assert.equal(backupResult.status, 'verified');
    const backup = backupResult.backup as ProfileBackup;
    assert.equal(backup.manifest.source.storeId, originalStoreId);
    assert.equal(backup.manifest.assets.configuration.proof?.sha256, beforeBackup.config);
    assert.equal(backup.manifest.version, 21);
    assert.equal(backup.manifest.assets.desktopUi.format?.userVersion, 13);
    assert.equal(backup.manifest.assets.desktopUi.proof?.sha256, beforeBackup.native);
    assert.equal(sha(readFileSync(profile.databasePath)), beforeBackup.core);
    assert.equal(
      sha(readFileSync(join(profile.profilePath, 'desktop-private', 'data.sqlite'))),
      beforeBackup.native,
    );
    const inspect = await maintenance('inspect', [backup.directory]);
    assert.equal(inspect.status, 'verified');
    assert.deepEqual(inspect.backup, backup);
    const restored = await maintenance('restore', [
      backup.directory,
      ...scope,
      '--expected-store',
      originalStoreId,
      '--confirm-data-loss',
    ]);
    assert.equal(restored.status, 'restored');
    assert.equal(typeof restored.storeId, 'string');
    assert.notEqual(restored.storeId, originalStoreId);
    assert.equal(restored.previousDirectoryPreserved, true);
    assert.equal((await maintenance('status', scope)).restore, null);
    assert.equal(sha(readFileSync(configPath)), beforeBackup.config);
    assert.deepEqual(readFileSync(userConfiguration.path), configBytes);
    sameHistory(await readHistory(), originalHistory, restored.storeId as string);
    const restoreDriverDeadline = Math.min(deadline, Date.now() + 45000);
    currentDriverDeadline = restoreDriverDeadline;
    uia = await createWindowsNativeUIA({ home, env, deadline: restoreDriverDeadline });
    const restoreRoot = crossCode ? b : a;
    const restoredWindow = await openWindow(
      restoreRoot,
      crossCode ? installedB.candidateId : installedA.candidateId,
    );
    await waitText(restoredWindow.main, crossCode ? tasks[2]!.body : body, true);
    sameHistory(await readHistory(), originalHistory, restored.storeId as string);
    await closeWindow(restoredWindow, restoreRoot);
    assert(Date.now() <= restoreDriverDeadline, 'original_restore_driver_45s');
    if (uia) {
      const ms = remaining();
      await bounded(uia.close(), ms, 'uia_cleanup');
    }
    uia = undefined;
    leases(a, false);
    leases(b, false);
    const preserved = {
      core: sha(readFileSync(profile.databasePath)),
      native: sha(readFileSync(join(profile.profilePath, 'desktop-private', 'data.sqlite'))),
      config: sha(readFileSync(configPath)),
    };
    await stage('uninstall', () => {
      uninstallNativeBundle(currentPrefix);
      if (splitRuntime) uninstallNativeBundle(prefix);
    });
    assert(!existsSync(prefix) && !existsSync(currentPrefix));
    assert.equal(sha(readFileSync(profile.databasePath)), preserved.core);
    assert.equal(
      sha(readFileSync(join(profile.profilePath, 'desktop-private', 'data.sqlite'))),
      preserved.native,
    );
    assert.equal(sha(readFileSync(configPath)), preserved.config);
    assert.deepEqual(readFileSync(userConfiguration.path), configBytes);
    // The exact Core bytes retain the independently checked new Store and original
    // full history. The installed worker itself has now been genuinely removed.
    assert(relocated, 'full_installation_requires_verified_archive_relocation');
    assert.equal(sha(readFileSync(relocated.packed.archivePath)), relocated.packed.sha256);
    if (crossCode)
      assert.equal(verifyNativeRuntimeBundle(candidate).digest, currentCandidate.digest);
    else assert.equal(verifyNativeRuntimeBundle(candidate).digest, originalCandidate.digest);
    if (crossCode) assert.equal(providerCalls, 3);
    else assert.equal(providerCalls, noReplayCalls);
    if (crossCode)
      assert.equal(verifyNativeRuntimeBundle(predecessor).digest, originalCandidate.digest);
    result = {
      qualification: 'windows-native-installed-complete-chain',
      root,
      candidateA: installedA.candidateId,
      candidateB: installedB.candidateId,
      selectionOnly: !crossCode,
      crossCodeQualified: crossCode,
      separateRuntimeInstallations: splitRuntime,
      ...(crossCode
        ? {
            predecessorSource: originalCandidate.terminal.manifest.source,
            currentSource: currentCandidate.terminal.manifest.source,
            agentA: originalCandidate.terminal.manifest.files.find(
              (file) => file.path === agentEntry,
            ),
            agentB: currentCandidate.terminal.manifest.files.find(
              (file) => file.path === agentEntry,
            ),
            originalIds: originalHistory.commands.map((command, index) => ({
              commandId: command!.id,
              runId: originalHistory.runs[index]!.id,
              executionId: originalHistory.executions[index]!.id,
            })),
            originalCursor: originalHistory.metadata.lastChangeCursor,
            fullOutputs: tasks.map((task) => ({
              sha256: sha(Buffer.from(task.body)),
              bytes: Buffer.byteLength(task.body),
            })),
          }
        : {}),
      originalStoreId,
      restoredStoreId: restored.storeId,
      originalCommandId: originalHistory.commands[0]!.id,
      originalRunId: originalHistory.runs[0]!.id,
      originalExecutionId: originalHistory.executions[0]!.id,
      completeOutputSHA256: sha(Buffer.from(body)),
      completeOutputBytes: Buffer.byteLength(body),
      visibleA,
      providerCalls,
      singleUninstall: true,
      preserved,
      basicElapsedMs,
      maintenanceElapsedMs: Date.now() - maintenanceStarted,
      basicBudgetMs: crossCode ? 420000 : 120000,
      maintenanceBudgetMs: 180000,
      records,
    };
  } catch (error) {
    firstError = error;
  }
  const cleanupErrors: unknown[] = [];
  try {
    if (uia) {
      const ms = remaining();
      await bounded(uia.close(), ms, 'uia_cleanup');
    }
  } catch (error) {
    cleanupErrors.push(error);
  }
  for (const owner of owners) {
    try {
      if (closeFailures.has(owner)) throw closeFailures.get(owner);
      if (closeStarted.has(owner)) throw Error('windows_native_owner_close_pending');
      if (owner.readEvidence().closeUnknown) throw Error('windows_native_owner_close_unknown');
      const ms = remaining();
      closeStarted.add(owner);
      await bounded(owner.close(), ms, 'owner_cleanup');
      owners.delete(owner);
    } catch (error) {
      closeFailures.set(owner, error);
      cleanupErrors.push(error);
    }
  }
  provider.stop(true);
  if (firstError !== undefined || cleanupErrors.length) {
    console.error(
      JSON.stringify({
        qualification: stopCold
          ? 'windows-native-agent-loop-stop-cold-failed'
          : 'windows-native-installation-failed',
        root,
        candidateId: currentCandidate.digest,
        elapsedMs: Date.now() - startedAt,
        records,
      }),
    );
    throw new AggregateError(
      [...(firstError === undefined ? [] : [firstError]), ...cleanupErrors],
      'windows_native_qualification_failed',
    );
  }
  assert(result, 'windows_native_evidence_required');
  remaining();
  return result;
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  if (args[1] === undefined) assert.equal(args.length, 1, 'exact_candidate_argument_required');
  else assert.equal(args.length, 2, 'exact_candidate_argument_required');
  if (args.length === 2)
    assert(
      args[1] === '--agent-loop-stop-cold' || args[1]!.startsWith('--predecessor='),
      'exact_predecessor_or_stop_cold_argument_required',
    );
  assert(args[0]!.startsWith('--candidate='), 'exact_candidate_argument_required');
  console.log(
    JSON.stringify(
      await qualifyWindowsNativeInstallation(
        args[0]!.slice('--candidate='.length),
        args[1]?.startsWith('--predecessor=') ? args[1].slice('--predecessor='.length) : undefined,
        undefined,
        args[1] === '--agent-loop-stop-cold' ? 'agent-loop-stop-cold' : 'installation',
      ),
    ),
  );
}
