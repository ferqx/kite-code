import { mock } from 'bun:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import * as io from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { ModelAdapter } from '@kite-ai/ai';

/** Explicit isolated Windows load measurement; never a production diagnostic entry. */
if (process.platform !== 'win32') throw Error('windows_shell_load_requires_windows');
const mode = process.argv[2] ?? 'default';
if (!['default', '32'].includes(mode)) throw Error('windows_shell_load_mode_invalid');
const commandsPerSession = mode === 'default' ? 5 : 1;
const concurrentPerSession = Math.min(commandsPerSession, 4);
const sessions = Array.from(
  { length: mode === 'default' ? 2 : 32 },
  (_, i) => `load-${String(i).padStart(2, '0')}`,
);
const submitted = sessions.length * commandsPerSession;
const concurrent = sessions.length * concurrentPerSession;
const original = { ...io };
let tracking = false,
  peakFiles = 0,
  peakScratch = 0,
  opened = 0;
const files = new Map<Awaited<ReturnType<typeof io.open>>, Buffer | undefined>();
mock.module('node:fs/promises', () => ({
  ...original,
  async open(...args: Parameters<typeof original.open>) {
    const handle = await original.open(...args);
    const path = String(args[0]).replaceAll('\\', '/');
    const asset =
      path.includes('/git-bash-runtime/runtime/') ||
      path.includes('/platform/process/windows-shell/') ||
      path.endsWith('.wasm') ||
      path.endsWith('/rg.exe') ||
      path === process.execPath.replaceAll('\\', '/');
    if (!tracking || !asset) return handle;
    opened++;
    files.set(handle, undefined);
    peakFiles = Math.max(peakFiles, files.size);
    assert.ok(files.size <= 8, 'all Sessions share eight verification FDs');
    return new Proxy(handle, {
      get(target, key) {
        if (key === 'read')
          return async (buffer: Buffer, ...values: [number, number, number | null]) => {
            assert.ok(buffer.length <= 1048576);
            const prior = files.get(target);
            if (prior) assert.equal(buffer, prior, 'each original FD reuses its private buffer');
            files.set(target, buffer);
            peakScratch = Math.max(
              peakScratch,
              [...files.values()].reduce((sum, value) => sum + (value?.length ?? 0), 0),
            );
            return await target.read(buffer, ...values);
          };
        if (key === 'close')
          return async () => {
            await target.close();
            files.delete(target);
          };
        const value = Reflect.get(target, key, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
  },
}));
const { createRuntime } = await import('@kite-ai/agent');
const { createArtifactStore } = await import('@kite-ai/agent/artifacts');
const { createTemporaryCredentialBackend } = await import('@kite-ai/agent/config');
const { selectProfile } = await import('@kite-ai/agent/profile');
const { createWorkspaceSerialLocks } = await import('@kite-ai/agent/resources');
const { openSqliteStore } = await import('@kite-ai/agent/sqlite');
const { retainWindowsOwnedProcessObservation } = await import(
  '../../../../packages/agent/src/platform/process/windows-owned-child'
);
const { windowsShellFixture } = await import(
  '../../../../packages/agent/test/fixtures/windows-shell-runtime'
);
const { privateDirectory, temporaryDirectory, removeTemporaryDirectory } = await import(
  '../../../../tests/fixtures/test-filesystem'
);
const { createDefaultProcessConfiguration } = await import('../../src/configuration');
const { initializeLivePermissionFixture } = await import('./live-permission-fixture');
const root = temporaryDirectory('kite-windows-shell-load-');
const workspace = join(root, 'workspace'),
  control = join(root, 'control'),
  stateRoot = join(root, 'state');
for (const path of [workspace, control, stateRoot]) mkdirSync(path);
const profile = selectProfile({ dataRoot: join(root, 'data'), profile: 'load' });
privateDirectory(profile.profilePath);
const config = join(profile.profilePath, 'config.jsonc');
writeFileSync(
  config,
  JSON.stringify({
    modelId: 'fixed',
    models: [
      { id: 'fixed', provider: 'compatible', model: 'unused', baseURL: 'http://127.0.0.1:9/v1' },
    ],
  }),
);
const assets = await windowsShellFixture();
const host = createDefaultProcessConfiguration({
  profile,
  userConfigurationPath: config,
  ordinaryHostTools: true,
  localCodex: false,
  credentialBackend: createTemporaryCredentialBackend(),
  shell: {
    platform: 'win32',
    configurationId: 'windows-shell-load',
    env: { SystemRoot: process.env.SystemRoot!, Path: '' },
    supervisorPath: assets.runner,
    bunExecutable: process.execPath,
    shellExecutable: assets.shell,
    windows: { fullShellExecutable: assets.fullShell, stateRoot },
    host: {
      controlBase: control,
      protectedRoots: [profile.dataRoot, control],
      readonlyAssets: [],
      runtimeReadOnlyRoots: [],
    },
  },
});
const store = await openSqliteStore(profile),
  expectedStoreId = (await store.getMetadata()).storeId;
const locks = createWorkspaceSerialLocks(profile);
host.bindWorkspaceSerialLocks?.(locks);
const runtime = createRuntime({
  ...host,
  store,
  permissions: host.permissions!,
  workspaceSerialLocks: locks,
  artifacts: createArtifactStore({ profile, store }),
  async resolveRunConfiguration(input) {
    const configuration = await host.resolveRunConfiguration!(input);
    const id = input.session.id;
    let step = 0;
    const model: ModelAdapter = {
      async *stream() {
        if (step++ === 0) {
          for (let i = 1; i <= commandsPerSession; i++) {
            const label = `${id}-${i}`;
            const cmd = `set -e; test -z "$KITE_LOAD_STATE"; export KITE_LOAD_STATE=${label}; printf 'READY:${label}:%s\\n' "$TMPDIR"; printf ready > ready-${label}; until test -f release-all; do sleep 0.2; done; printf 'DONE:${label}\\n'; printf done > done-${label}`;
            yield {
              type: 'tool_call',
              id: crypto.randomUUID(),
              name: 'exec_command',
              arguments: JSON.stringify({ cmd }),
            };
          }
          yield {
            type: 'finish',
            reason: 'tool_calls',
            usage: { inputTokens: 1, outputTokens: 1 },
          };
        } else yield { type: 'finish', reason: 'stop', usage: { inputTokens: 1, outputTokens: 1 } };
      },
    };
    return { ...configuration, model };
  },
});
host.permissionManagement?.(runtime);
const identity = (sessionId: string) => ({ expectedStoreId, subjectId: 'owner', sessionId });
const rows = async () =>
  (
    await store.listBackgroundExecutions({
      expectedStoreId,
      subjectId: 'owner',
      workspaceId: 'w',
      limit: 200,
    })
  ).items
    .filter((item) => item.execution.definitionId === 'shell.command')
    .map(({ execution }) => ({
      id: execution.id,
      session_id: execution.sessionId,
      state: execution.status,
    }));
const until = async <T>(read: () => T | undefined | Promise<T | undefined>, label: string) => {
  const deadline = Date.now() + 90000;
  for (;;) {
    const value = await read();
    if (value !== undefined) return value;
    if (Date.now() > deadline) throw Error(`windows_shell_load_deadline:${label}`);
    await Bun.sleep(25);
  }
};
const events: { phase: string; ms: number; data?: unknown }[] = [];
let started = performance.now(),
  previous = started,
  peakRunning = 0,
  peakAdmitted = 0,
  peakRss = 0;
const heartbeats: number[] = [];
const stalls: { ms: number; at: number; phase: string }[] = [];
let timer: ReturnType<typeof setInterval> | undefined;
let snapshotTimer: ReturnType<typeof setInterval> | undefined;
let polling: Promise<void> | undefined;
const mark = (phase: string, data?: unknown) => {
  events.push({ phase, ms: performance.now() - started, data });
  console.log(JSON.stringify(events.at(-1)));
};
type JobRow = Awaited<ReturnType<typeof rows>>[number];
const retained = new Map<string, ReturnType<typeof retainWindowsOwnedProcessObservation>>();
const cancelled = new Set<string>();
const labels = new Map<string, string>();
async function observeRunning(row: JobRow) {
  const reference = (await store.getExecution(row.id))!.reference as { supervisorPid: number };
  const observation = retainWindowsOwnedProcessObservation(reference.supervisorPid);
  retained.set(row.id, observation);
  assert.equal(observation.inspect(), 'alive');
}
async function cancelExact(victims: JobRow[]) {
  const at = performance.now();
  await Promise.all(
    victims.map(async (row) => {
      await runtime.cancelExecution({
        ...identity(row.session_id),
        commandId: `cancel-${row.id}`,
        executionId: row.id,
      });
      cancelled.add(row.id);
    }),
  );
  await until(async () => {
    const all = await rows();
    return victims.every(
      (row) => all.find((current) => current.id === row.id)?.state === 'cancelled',
    )
      ? true
      : undefined;
  }, 'exact_cancellations_settled');
  for (const [id, owner] of retained)
    assert.equal(owner.inspect(), cancelled.has(id) ? 'dead' : 'alive');
  return performance.now() - at;
}
let confirmed = false;
try {
  await runtime.createWorkspace({
    expectedStoreId,
    id: 'w',
    name: 'isolated-load',
    rootUri: pathToFileURL(workspace).href,
  });
  for (const id of sessions) {
    await runtime.createSession({
      ...identity(id),
      workspaceId: 'w',
      commandId: `create-${id}`,
      title: id,
    });
    await initializeLivePermissionFixture({
      runtime,
      profile,
      ...identity(id),
      workspaceId: 'w',
      mode: 'accept_edits',
      trusted: true,
    });
  }
  tracking = true;
  started = performance.now();
  previous = started;
  timer = setInterval(() => {
    const now = performance.now();
    heartbeats.push(now - previous);
    if (now - previous > 100)
      stalls.push({ ms: now - previous, at: now - started, phase: events.at(-1)!.phase });
    previous = now;
    peakRss = Math.max(peakRss, process.memoryUsage().rss);
  }, 10);
  snapshotTimer = setInterval(() => {
    polling ??= rows()
      .then((snapshot) => {
        peakRunning = Math.max(
          peakRunning,
          snapshot.filter((row) => row.state === 'running').length,
        );
        peakAdmitted = Math.max(
          peakAdmitted,
          snapshot.filter((row) => ['dispatching', 'running'].includes(row.state)).length,
        );
      })
      .finally(() => {
        polling = undefined;
      });
  }, 50);
  mark('submit_sessions', { sessions: sessions.length, commandsPerSession });
  await Promise.all(
    sessions.map((id) =>
      runtime.submitCommand({
        ...identity(id),
        commandId: `start-${id}`,
        request: { kind: 'run.start', content: 'Run the isolated Windows Shell load fixture.' },
      }),
    ),
  );
  const initial = await until(async () => {
    const all = await rows();
    if (all.some((row) => ['failed', 'outcome_unknown'].includes(row.state)))
      throw Error(`windows_shell_load_failed:${JSON.stringify(all)}`);
    const saturated = sessions.every((id) => {
      const own = all.filter((row) => row.session_id === id);
      return (
        own.filter(({ state }) => state === 'running').length === concurrentPerSession &&
        own.filter(({ state }) => state === 'planned').length ===
          commandsPerSession - concurrentPerSession
      );
    });
    return all.length === submitted &&
      saturated &&
      readdirSync(workspace).filter((name) => name.startsWith('ready-')).length === concurrent
      ? all
      : undefined;
  }, 'expected_per_session_saturation');
  const running = initial.filter((row) => row.state === 'running');
  const queued = initial.filter((row) => row.state === 'planned');
  for (const row of initial) {
    const job = await store.getExecution(row.id);
    const command = (job?.input as { command?: string } | null | undefined)?.command;
    assert.ok(command);
    const label = /export KITE_LOAD_STATE=(load-\d{2}-\d+);/.exec(command)?.[1];
    assert.ok(label && label.startsWith(`${row.session_id}-`));
    labels.set(row.id, label);
  }
  assert.equal(new Set(labels.values()).size, submitted);
  for (const row of running) await observeRunning(row);
  mark('held_running', { running: running.length, queued: queued.length });
  if (mode === 'default') {
    const [cancelledQueued, replacement] = queued;
    assert.ok(cancelledQueued && replacement);
    assert.notEqual(cancelledQueued.session_id, replacement.session_id);
    const queuedMs = await cancelExact([cancelledQueued]);
    assert.equal((await store.getExecution(cancelledQueued.id))?.reference, null);
    assert.equal(existsSync(join(workspace, `ready-${labels.get(cancelledQueued.id)}`)), false);
    assert.equal((await store.getExecution(replacement.id))?.status, 'planned');
    const cancelledRunning = running.find((row) => row.session_id === replacement.session_id);
    assert.ok(cancelledRunning);
    const runningMs = await cancelExact([cancelledRunning]);
    await until(
      async () =>
        (await store.getExecution(replacement.id))?.status === 'running' &&
        existsSync(join(workspace, `ready-${labels.get(replacement.id)}`))
          ? true
          : undefined,
      'replacement_in_original_session',
    );
    await observeRunning(replacement);
    mark('cancelled_queued_and_running', { queuedMs, runningMs });
  } else {
    const victims = running.slice(-8);
    const ms = await cancelExact(victims);
    mark('cancelled_subset', { count: victims.length, ms });
  }
  writeFileSync(join(workspace, 'release-all'), 'release');
  const terminal = await until(async () => {
    const all = await rows();
    if (all.some((row) => ['failed', 'outcome_unknown'].includes(row.state)))
      throw Error(`windows_shell_load_failed:${JSON.stringify(all)}`);
    return all.length === submitted &&
      all.every((row) => ['succeeded', 'cancelled'].includes(row.state))
      ? all
      : undefined;
  }, 'all_terminal');
  const temps = new Set<string>();
  for (const row of terminal) {
    const label = labels.get(row.id);
    assert.ok(label);
    assert.equal(row.state, cancelled.has(row.id) ? 'cancelled' : 'succeeded');
    const output = (
      await store.listExecutionOutput({ executionId: row.id, afterSeq: '0', limit: 200 })
    ).items;
    assert.ok(output.every((chunk) => chunk.droppedBytes === '0'));
    const text = output
      .filter((chunk) => chunk.stream === 'stdout')
      .map((chunk) => chunk.content)
      .join('');
    const actual = (await store.getExecution(row.id))!;
    if (actual.reference) {
      const temp = new RegExp(`^READY:${label}:(.+)$`, 'm').exec(text)?.[1];
      assert.ok(temp);
      assert.equal(temps.has(temp), false);
      temps.add(temp);
      const result = actual.result as {
        details: {
          cleanupConfirmed: boolean;
          ownedProcesses: { closed: boolean; closeUnknown: boolean };
        };
      };
      assert.equal(result.details.cleanupConfirmed, true);
      assert.equal(result.details.ownedProcesses.closed, true);
      assert.equal(result.details.ownedProcesses.closeUnknown, false);
    }
    if (cancelled.has(row.id)) assert.equal(existsSync(join(workspace, `done-${label}`)), false);
    else {
      assert.equal(readFileSync(join(workspace, `done-${label}`), 'utf8'), 'done');
      assert.equal(text.split('DONE:').length, 2);
      assert.ok(text.includes(`DONE:${label}`));
    }
  }
  assert.equal(temps.size, retained.size);
  await until(async () => {
    const views = await Promise.all(sessions.map((id) => store.getView(id)));
    return views.every((view) => view.runs.every((run) => !run.isActive)) ? true : undefined;
  }, 'all_runs_settled');
  await until(async () => {
    const settled = await Promise.all(
      terminal.map(async (row) => {
        const record = await store.getExtensionRecord({
          sessionId: row.session_id,
          extensionId: 'builtin.files',
          key: `allocation/${row.id}`,
        });
        const collectionId = (record?.value as { collectionId?: string } | undefined)?.collectionId;
        if (!retained.has(row.id)) return !collectionId;
        if (!collectionId) return false;
        const allocation = await store.getOutputCollection({
          ...identity(row.session_id),
          collectionId,
        });
        return (
          allocation?.source.producerExecutionId === row.id &&
          (cancelled.has(row.id)
            ? allocation.state === 'failed' && allocation.errorCode === 'producer_failed'
            : allocation.state === 'ready') &&
          !existsSync(allocation.allocation.identity.canonical)
        );
      }),
    );
    return settled.every(Boolean) ? true : undefined;
  }, 'exact_output_allocations_released');
  if (snapshotTimer) clearInterval(snapshotTimer);
  await polling;
  await runtime.close();
  assert.equal(files.size, 0);
  for (const owner of retained.values()) assert.equal(owner.inspect(), 'dead');
  assert.ok(peakAdmitted <= concurrent);
  assert.equal(peakRunning, concurrent);
  assert.ok(peakFiles > 0 && peakFiles <= 8);
  if (mode === '32') assert.equal(peakFiles, 8);
  assert.ok(peakScratch <= 8 * 1048576);
  assert.deepEqual(readdirSync(control), []);
  mark('all_closed', {
    succeeded: terminal.filter((row) => row.state === 'succeeded').length,
    cancelled: cancelled.size,
  });
  const percentile = (p: number) =>
    [...heartbeats].sort((a, b) => a - b)[
      Math.min(heartbeats.length - 1, Math.floor(heartbeats.length * p))
    ] ?? 0;
  const result = {
    environment: { platform: process.platform, arch: process.arch, bun: Bun.version },
    observer:
      'asynchronous Core background directory; no synchronous SQLite on the measured thread',
    sessions: sessions.length,
    commandsPerSession,
    submitted,
    peakRunning,
    peakAdmitted,
    peakFiles,
    peakScratch,
    opened,
    peakServiceRssBytes: peakRss,
    heartbeat: { maxMs: Math.max(...heartbeats), p95Ms: percentile(0.95), p99Ms: percentile(0.99) },
    stalls,
    events,
  };
  const artifact = resolve(
    import.meta.dir,
    '../../../../.cache',
    `windows-shell-load-${mode}-${crypto.randomUUID()}`,
  );
  privateDirectory(artifact);
  writeFileSync(join(artifact, 'RESULT.json'), `${JSON.stringify(result, null, 2)}\n`);
  console.log(JSON.stringify({ artifact, ...result }, null, 2));
  confirmed = true;
} finally {
  writeFileSync(join(workspace, 'release-all'), 'release');
  await runtime.close();
  if (timer) clearInterval(timer);
  if (snapshotTimer) clearInterval(snapshotTimer);
  await polling;
  await store.close();
  await locks.close();
  for (const owner of retained.values()) owner.close();
  if (confirmed) removeTemporaryDirectory(root);
  else console.error(`Unconfirmed load fixture retained at ${root}`);
}
