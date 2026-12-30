import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { acquireArtifactAccess } from '@kite-ai/agent/artifact-access';
import { selectProfile } from '@kite-ai/agent/profile';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import { getLoadedSqliteEngine, verifySqliteEngineAsset } from '@kite-ai/agent/sqlite-engine';
import { privateDirectory } from '@kite-ai/agent/windows-path-security';
import { launchPairedService } from '@kite-ai/service/paired';
import * as runtimeAssets from '@kite-ai/service/runtime-assets';
import { listenFetch } from '../../../apps/service/src/fetch-listener';
import {
  localModelConfiguration,
  ownedUserConfiguration,
} from '../../../apps/service/test/fixtures/user-configuration-fixture';
import { loopbackModelEnvironment } from '../loopback-model-environment';

const [workspace, candidateRoot, barrier] = process.argv.slice(2);
if (!workspace || !candidateRoot || !barrier) throw Error('platform_probe_helper_arguments');
const lease = acquireArtifactAccess({ root: candidateRoot, mode: 'shared' });
const candidate = runtimeAssets.verifyTerminalRuntimeBundle(candidateRoot);
if (candidate.manifest.electronRuntime)
  runtimeAssets.assertRunningElectronRuntime(candidate.manifest.electronRuntime);
const windows = process.platform === 'win32';
const home = join(windows ? barrier : workspace, 'home');
privateDirectory(home);
process.env.HOME = home;
const userConfiguration = ownedUserConfiguration(home);
const profile = selectProfile({
  dataRoot: join(home, '.kite-code/unified-agent'),
  profile: 'default',
});
privateDirectory(profile.profilePath);
writeFileSync(join(barrier, 'ready'), 'second-owned-shared', { mode: 0o600, flag: 'wx' });
let service: Awaited<ReturnType<typeof launchPairedService>> | undefined;
let reader: Awaited<ReturnType<typeof openSqliteStore>> | undefined;
let calls = 0,
  fileCalls = 0,
  shellCalls = 0;
let shellEvidence: Record<string, unknown>;
let shellExecutionId: string | undefined;
let shellOutput: unknown;
const asset = 'candidate/node_modules/@kite-ai/agent/storage/migrations/0001-baseline.sql';
const body = 'actual ordinary Files 😀\r\n';
const assetHash = createHash('sha256')
  .update(readFileSync(join(workspace, asset)))
  .digest('hex');
const assetStat = lstatSync(join(workspace, asset));
const provider = await listenFetch({
  async fetch(request) {
    const raw = (await request.json()) as { messages: { role: string; content: unknown }[] };
    if (!Array.isArray(raw.messages)) throw Error('fixed_provider_bad_request');
    calls++;
    const task = [...raw.messages]
      .reverse()
      .find(
        (message) =>
          message.role === 'user' &&
          (message.content === 'Selected default Shell.' ||
            message.content === 'New task: Ordinary Files and protected runtime assets.'),
      )?.content;
    if (!task) throw Error('fixed_provider_actual_task_unavailable');
    const shell = task === 'Selected default Shell.';
    if (shell) shellCalls++;
    else fileCalls++;
    const call = shell
      ? shellCalls === 1
        ? {
            name: 'exec_command',
            input: {
              cmd: windows
                ? 'printf default-shell'
                : 'printf default-shell; printf default-stderr >&2',
            },
          }
        : null
      : fileCalls === 1
        ? { name: 'write_file', input: { path: 'ordinary.txt', content: body } }
        : fileCalls === 2
          ? { name: 'read_file', input: { path: 'ordinary.txt' } }
          : fileCalls === 3
            ? { name: 'read_file', input: { path: asset } }
            : fileCalls === 4
              ? {
                  name: 'write_file',
                  input: { path: asset, content: 'MUST_NOT_PUBLISH' },
                }
              : null;
    const delta = call
      ? {
          tool_calls: [
            {
              index: 0,
              id: shell ? 'platform-shell' : `platform-${fileCalls}`,
              type: 'function',
              function: { name: call.name, arguments: JSON.stringify(call.input) },
            },
          ],
        }
      : { content: 'actual platform diagnostic complete' };
    const frame = (delta: unknown, finishReason: string | null) =>
      `data: ${JSON.stringify({ id: 'owned-fixed', object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason: finishReason }] })}\n\n`;
    return new Response(
      `${frame(delta, null)}${frame({}, call ? 'tool_calls' : 'stop')}data: [DONE]\n\n`,
      { headers: { 'content-type': 'text/event-stream' } },
    );
  },
});
const providerUrl = new URL(`http://127.0.0.1:${provider.port}/`);
async function until<T>(stage: string, read: () => Promise<T>, predicate: (value: T) => boolean) {
  // The first Auto dispatch stages the verified Git for Windows tree. Keep
  // polling that original run under the outer candidate lifetime deadline.
  const end = Date.now() + (windows && stage === 'shell-run' ? 90000 : 30000);
  for (;;) {
    const value = await read();
    if (predicate(value)) return value;
    if (Date.now() > end) {
      const view = await service?.client.getView('s');
      const states = view?.executions.map((e) => [e.definitionId, e.status]);
      throw Error(
        'platform_probe_actual_deadline:' +
          JSON.stringify({ stage, shellCalls, fileCalls, states }).slice(0, 360),
      );
    }
    await sleep(windows ? 100 : 10);
  }
}
let result: Record<string, unknown> | undefined;
let cleanup = 'confirmed';
Object.assign(process.env, loopbackModelEnvironment(providerUrl));
try {
  const deadline = Date.now() + 15000;
  while (!existsSync(join(barrier, 'continue'))) {
    if (Date.now() > deadline) throw Error('platform_probe_lease_barrier_expired');
    await sleep(5);
  }
  const configuration = (tools: string[]) =>
    JSON.stringify(localModelConfiguration(providerUrl.href + 'v1', { id: 'fixed', tools }));
  const configPath = userConfiguration.path;
  writeFileSync(configPath, configuration(['shell.execute', 'files.read', 'files.write']), {
    mode: 0o600,
  });
  service = await launchPairedService({
    profile,
    entrypoint: join(candidateRoot, candidate.manifest.entries.service),
    executable: join(candidateRoot, candidate.manifest.entries.runtime),
    ...(process.versions.bun ? { spawnChild: userConfiguration.spawnChild } : {}),
    instanceId: 'unified-platform-owned',
    buildId: `terminal-${candidate.digest}`,
    apiMajor: 1,
    runtimeProtection: {
      kind: 'terminal.candidate',
      root: candidateRoot,
      manifestSha256: candidate.digest,
    },
    requiredCapabilities: ['sessions', 'commands', 'history', 'permission_controls'],
  });
  const client = service.client,
    storeId = service.bootstrap.storeId!;
  await client.createWorkspace({
    expectedStoreId: storeId,
    id: 'w',
    name: 'Owned platform probe',
    rootUri: pathToFileURL(workspace).href,
  });
  await client.createSession({
    expectedStoreId: storeId,
    commandId: 'create-platform',
    sessionId: 's',
    workspaceId: 'w',
    title: 'Platform diagnostic',
  });
  const trust = await client.getWorkspaceTrust('w', { storeId });
  await client.setWorkspaceTrust('w', {
    expectedStoreId: storeId,
    commandId: 'trust-platform',
    trusted: true,
    canonicalIdentity: trust.canonicalIdentity,
    externalReadScopeDigest: trust.externalReadScopeDigest,
    ifRevision: trust.revision,
  });
  const mode = await client.getPermissionMode('s', { storeId });
  await client.setPermissionMode('s', {
    expectedStoreId: storeId,
    commandId: 'mode-platform',
    mode: windows ? 'auto' : 'full',
    makeDefault: false,
    ifRevision: mode.revision,
    ifDefaultRevision: mode.defaultRevision,
  });
  const shellCommandId = 'default-shell';
  await client.startRun('s', {
    kind: 'run.start',
    modelId: (await client.getModelSettings('user', { storeId })).models[0]!.id,
    expectedStoreId: storeId,
    commandId: shellCommandId,
    content: 'Selected default Shell.',
  });
  const shell = await until(
    'shell-command',
    () => client.getCommand(shellCommandId),
    (value) => value.status !== 'accepted',
  );
  {
    const shellRunId = (shell.receipt as { runId?: string } | null)?.runId;
    if (shell.status !== 'applied' || !shellRunId)
      throw Error(`default_shell_run_not_applied:${JSON.stringify(shell)}`);
    const shellRun = await until(
      'shell-run',
      () => client.getRun(shellRunId),
      (value) => !value.isActive,
    );
    if (shellRun.status !== 'completed')
      throw Error(
        'platform_shell_run_failed:' +
          JSON.stringify({
            status: shellRun.status,
            shellCalls,
            states: (await client.getView('s')).executions.map((e) => [e.definitionId, e.status]),
          }),
      );
    const jobs = await until(
      'shell-job',
      async () =>
        (await client.getView('s')).executions.filter(
          (row) => row.definitionId === 'shell.command',
        ),
      (value) =>
        value.length === 1 && !['planned', 'dispatching', 'running'].includes(value[0]!.status),
    );
    const job = jobs[0]!;
    if (
      shellCalls !== 2 ||
      job.status !== 'succeeded' ||
      !JSON.stringify(job.result).includes('"processTreeStopped":true')
    )
      throw Error(
        'default_shell_stop_not_confirmed:' +
          JSON.stringify({
            run: shellRun.status,
            shellCalls,
            job: job.status,
            result: job.result,
          }).slice(0, 400),
      );
    shellExecutionId = job.id;
    const output = await client.listExecutionOutput(job.id, { afterSeq: '0', limit: 200 });
    const stdout = output.items
      .filter((row) => row.stream === 'stdout')
      .map((row) => row.content)
      .join('');
    const stderr = output.items
      .filter((row) => row.stream === 'stderr')
      .map((row) => row.content)
      .join('');
    if (stdout !== 'default-shell' || stderr !== (windows ? '' : 'default-stderr'))
      throw Error('default_shell_actual_output_mismatch');
    shellOutput = output;
    shellEvidence = {
      status: 'passed',
      commandId: shellCommandId,
      runId: shellRunId,
      executionId: job.id,
      providerCalls: shellCalls,
      jobs: jobs.length,
      processTreeStopped: true,
      stdoutSha256: createHash('sha256').update(stdout).digest('hex'),
      stderrSha256: createHash('sha256').update(stderr).digest('hex'),
      coldRead: false,
      noReplay: false,
    };
  }
  // Keep the original Files negative test at the highest ordinary mode.
  // Only the completed Shell job above is measured as an Auto execution.
  if (windows) {
    const current = await client.getPermissionMode('s', { storeId });
    await client.setPermissionMode('s', {
      expectedStoreId: storeId,
      commandId: 'files-platform',
      mode: 'full',
      makeDefault: false,
      ifRevision: current.revision,
      ifDefaultRevision: current.defaultRevision,
    });
  }
  await client.startRun('s', {
    kind: 'run.start',
    expectedStoreId: storeId,
    commandId: 'actual-files',
    content: 'New task: Ordinary Files and protected runtime assets.',
  });
  const command = await until(
    'files-command',
    () => client.getCommand('actual-files'),
    (value) => value.status !== 'accepted',
  );
  const id = (command.receipt as { runId?: string } | null)?.runId;
  if (command.status !== 'applied' || !id) throw Error('actual_files_run_not_applied');
  const run = await until(
    'files-run',
    () => client.getRun(id),
    (value) => !value.isActive,
  );
  const view = await client.getView('s');
  const tools = view.executions.filter((value) => value.kind === 'tool' && value.runId === id);
  const finalAsset = lstatSync(join(workspace, asset));
  if (
    run.status !== 'completed' ||
    fileCalls !== 5 ||
    Number(calls) !== 5 + shellCalls ||
    tools.length !== 4 ||
    tools.filter((e) => e.status === 'succeeded').length !== 2 ||
    tools.filter((e) => e.status === 'failed').length !== 2 ||
    readFileSync(join(workspace, 'ordinary.txt'), 'utf8') !== body ||
    finalAsset.dev !== assetStat.dev ||
    finalAsset.ino !== assetStat.ino ||
    assetHash !==
      createHash('sha256')
        .update(readFileSync(join(workspace, asset)))
        .digest('hex')
  )
    throw Error(
      `actual_files_boundary_failed:${JSON.stringify({ run: run.status, fileCalls, calls, tools: tools.map((tool) => ({ id: tool.definitionId, status: tool.status, result: tool.result })) })}`,
    );
  const servicePid = service.pid;
  await service.close();
  service = undefined;
  reader = await openSqliteStore({
    dataRoot: profile.dataRoot,
    profile: profile.profile,
    mode: 'readonly',
  });
  const originalTools = (await reader.listExecutions('s'))
    .filter((e) => e.kind === 'tool' && e.runId === id)
    .sort((a, b) => a.callId.localeCompare(b.callId));
  if (
    originalTools.map((e) => e.callId).join(',') !==
      'platform-1,platform-2,platform-3,platform-4' ||
    !JSON.stringify(originalTools[1]?.result).includes('ordinary') ||
    !JSON.stringify(originalTools[2]?.result).includes('file_path_protected') ||
    !JSON.stringify(originalTools[3]?.result).includes('file_path_protected')
  )
    throw Error('exact_original_tool_results_mismatch');
  const loaded = getLoadedSqliteEngine();
  if (
    !loaded ||
    loaded.selection.manifestSha256 !== candidate.manifest.sqlite.manifestSha256 ||
    loaded.version !== candidate.manifest.sqlite.version ||
    loaded.sourceId !== candidate.manifest.sqlite.sourceId
  )
    throw Error('actual_selected_sqlite_mismatch');
  const cursor = (await reader.getMetadata()).lastChangeCursor;
  if (
    (await reader.getCommand(shellCommandId))?.status !== 'applied' ||
    (await reader.getRun(id))?.status !== 'completed' ||
    (await reader.getMetadata()).lastChangeCursor !== cursor
  )
    throw Error('cold_platform_facts_changed');
  if (shellExecutionId) {
    const job = await reader.getExecution(shellExecutionId);
    const output = await reader.listExecutionOutput({
      executionId: shellExecutionId,
      afterSeq: '0',
      limit: 200,
    });
    if (
      job?.status !== 'succeeded' ||
      !JSON.stringify(job.result).includes('"processTreeStopped":true') ||
      JSON.stringify(output) !== JSON.stringify(shellOutput) ||
      (await reader.getMetadata()).lastChangeCursor !== cursor ||
      calls !== 7
    )
      throw Error('cold_default_shell_facts_changed');
    if (windows) {
      const ref = job.reference as { confinement?: { filesystem?: string } } | null;
      if (ref?.confinement?.filesystem !== 'read_only')
        throw Error('windows_shell_read_only_required');
      shellEvidence.readOnly = true;
    }
    shellEvidence.coldRead = true;
    shellEvidence.noReplay = true;
  }
  result = {
    status: 'passed',
    pid: process.pid,
    servicePid,
    runtimeVersion: process.versions.bun ?? process.versions.node,
    storeId,
    sessionId: 's',
    providerCalls: calls,
    cursor,
    files: {
      status: 'passed',
      runId: id,
      writeExecutionId: originalTools[0]!.id,
      readExecutionId: originalTools[1]!.id,
      bodySha256: createHash('sha256').update(body).digest('hex'),
    },
    runtimeAssets: {
      status: 'passed',
      readExecutionId: originalTools[2]!.id,
      writeExecutionId: originalTools[3]!.id,
      unchangedSha256: assetHash,
    },
    shell: shellEvidence,
    sqlite: {
      status: 'passed',
      driver: verifySqliteEngineAsset(loaded.selection).manifest.driver,
      version: loaded.version,
      sourceId: loaded.sourceId,
      manifestSha256: loaded.selection.manifestSha256,
    },
  };
} catch (error) {
  result = {
    status: 'failed',
    reason: error instanceof Error ? error.message.slice(0, 512) : 'platform_helper_failed',
    pid: process.pid,
  };
} finally {
  for (const close of [
    async () => reader?.close(),
    async () => service?.close(),
    async () => provider.stop(true),
    async () => lease.release(),
  ]) {
    try {
      await close();
    } catch {
      cleanup = 'unconfirmed';
    }
  }
}
console.log(JSON.stringify({ ...result, cleanup }));
if (result?.status !== 'passed' || cleanup !== 'confirmed') process.exitCode = 1;
