// Opt-in macOS benchmark. Run each source count in a fresh process with
// bun apps/service/test/fixtures/mcp-idle.ts <0|1|12|30> [sessions=50] [minutes=1]
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRuntime } from '@kite-ai/agent';
import { createCredentialVault, createTemporaryCredentialBackend } from '@kite-ai/agent/config';
import { selectProfile } from '@kite-ai/agent/profile';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import { createFixedModel } from '@kite-ai/ai';
import { privateDirectory } from '../../../../tests/fixtures/test-filesystem';
import { McpConnectionManager } from '../../src/mcp-connection-manager';
import { createUserMcpManagement } from '../../src/user-mcp-management';

const count = Number(process.argv[2]);
const sessions = Number(process.argv[3] ?? 50);
const minutes = Number(process.argv[4] ?? 1);
assert([1, 10, 50].includes(sessions));
assert([1, 60, 480].includes(minutes));
assert.equal(process.platform, 'darwin');
assert([0, 1, 12, 30].includes(count));
const root = realpathSync(mkdtempSync('/private/tmp/kite-mcp-idle-'));
const profile = selectProfile({ dataRoot: join(root, 'data'), profile: 'bench' });
privateDirectory(profile.profilePath);
const settings = join(root, 'config.jsonc');
const wire = join(root, 'wire');
const server = join(root, 'fixture.mjs');
writeFileSync(settings, '{}');
writeFileSync(join(profile.profilePath, 'mcp.json'), '{"mcpServers":{}}');
writeFileSync(wire, '');
writeFileSync(
  server,
  `import {appendFileSync} from 'node:fs';
import {createInterface} from 'node:readline';
for await (const line of createInterface({input: process.stdin})) {
  const {id,method}=JSON.parse(line);
  if (id === undefined) continue;
  appendFileSync(process.argv[2],method+'\\n');
  const body=method==='server/discover'
    ? {supportedVersions:['2026-07-28'],capabilities:{tools:{}}}
    : {tools:[{name:'read_marker',inputSchema:{type:'object'}}]};
  console.log(JSON.stringify({jsonrpc:'2.0',id,result:{resultType:'complete',ttlMs:0,cacheScope:'private',...body}}));
}`,
);
const built = await Bun.build({
  entrypoints: [join(import.meta.dir, '../../../../packages/agent/src/mcp/stdio-guardian.ts')],
  outdir: root,
  target: 'bun',
});
assert(built.success);
const store = await openSqliteStore({ dataRoot: profile.dataRoot, profile: profile.profile });
const runtime = createRuntime({
  store,
  model: createFixedModel(
    Array.from({ length: 50 }, () => [
      { type: 'text_delta' as const, text: 'done' },
      {
        type: 'finish' as const,
        reason: 'stop' as const,
        usage: { inputTokens: 1, outputTokens: 1 },
      },
    ]),
  ),
  modelId: 'fixed',
  permissions: { authorize: async () => ({ allowed: true, revision: 'settings-only' }) },
});
const identity = { expectedStoreId: (await store.getMetadata()).storeId, subjectId: 'owner' };
const make = (manager: McpConnectionManager) =>
  createUserMcpManagement({
    profile,
    manager,
    subjectId: identity.subjectId,
    runtime: () => runtime,
    credentialVault: createCredentialVault({ backend: createTemporaryCredentialBackend() }),
    userConfigurationPath: settings,
    stdio: {
      controlBase: root,
      guardianPath: built.outputs[0]!.path,
      bunExecutable: process.execPath,
    },
  });
const list = store.listAcceptedCommands.bind(store);
let polls = 0;
store.listAcceptedCommands = (...args) => {
  if (args[1] === 1 && !args[2] && !args[3]) polls++;
  return list(...args);
};
async function turn(i: number) {
  const sessionId = `idle-${i}`;
  await runtime.createSession({
    ...identity,
    sessionId,
    workspaceId: 'w',
    commandId: `create-${i}`,
    title: sessionId,
  });
  const commandId = `run-${i}`;
  await runtime.submitCommand({
    ...identity,
    sessionId,
    commandId,
    request: { kind: 'run.start', content: 'ordinary' },
  });
  await runtime.waitForCommand(commandId, { timeoutMs: 15000 });
  const view = await runtime.getView(sessionId);
  assert.equal(view.runs[0]?.status, 'completed', JSON.stringify(view.runs));
  assert(!view.executions.some((row) => row.kind === 'job'));
}
const observedPids = new Set<number>();
function resources(pool: McpConnectionManager) {
  const pids = new Set<number>();
  for (const connection of pool.users.values()) {
    const evidence = connection.owned.readProcessEvidence?.();
    assert(evidence?.version === 2);
    for (const record of [evidence.broker, evidence.guardian, evidence.server]) {
      assert(record);
      pids.add(record.pid);
      observedPids.add(record.pid);
    }
  }
  const rssKiB = pids.size
    ? execFileSync('/bin/ps', ['-p', [...pids].join(','), '-o', 'rss='], { encoding: 'utf8' })
        .trim()
        .split(/\s+/)
        .reduce((sum, v) => sum + Number(v), 0)
    : 0;
  return {
    hostMiB: Math.round(process.memoryUsage.rss() / 1048576),
    ownedProcesses: pids.size,
    ownedMiB: Math.round(rssKiB / 1024),
  };
}
let manager = make(new McpConnectionManager());
try {
  for (let i = 0; i < count; i++) {
    const id = { ...identity, commandId: `add-${i}` };
    let row = await manager.mutate({
      ...id,
      expectedReadSet: (await manager.read(identity)).readSet!,
      operation: {
        kind: 'add',
        name: `bench-${i}`,
        entry: {
          type: 'stdio',
          command: process.execPath,
          args: [server, wire, String(i)],
          cwd: root,
        },
      },
    });
    while (row.state === 'pending') {
      await Bun.sleep(10);
      row = await manager.lookup(id);
    }
    assert.equal(row.state, 'applied', JSON.stringify(row));
  }
  await manager.start!(identity.expectedStoreId);
  await manager.close();
  writeFileSync(wire, '');
  await runtime.createWorkspace({
    expectedStoreId: identity.expectedStoreId,
    id: 'w',
    name: 'bench',
    rootUri: pathToFileURL(root).href,
  });
  const pool = new McpConnectionManager();
  manager = make(pool);
  const start = performance.now();
  const warm = manager.start!(identity.expectedStoreId).then(() => performance.now() - start);
  const first = turn(0).then(() => performance.now() - start);
  const [startupMs, firstTurnMs] = await Promise.all([warm, first]);
  const ready = (await manager.read(identity)).sources.map((s) => s.connection.state);
  assert.deepEqual(ready, Array(count).fill('ready'));
  const startup = resources(pool);
  for (let i = 1; i < sessions; i++) await turn(i);
  const end = Date.now() + 15000;
  while (runtime.getLifecycleState().busy) {
    assert(Date.now() < end);
    await Bun.sleep(25);
  }
  const before = readFileSync(wire, 'utf8');
  assert.equal(before.match(/server\/discover/g)?.length ?? 0, count);
  assert.equal(before.match(/tools\/list/g)?.length ?? 0, count);
  polls = 0;
  for (let minute = 1; minute <= minutes; minute++) {
    const cpu = process.cpuUsage(),
      at = performance.now();
    await Bun.sleep(60000);
    const elapsed = performance.now() - at,
      used = process.cpuUsage(cpu);
    const idle = resources(pool);
    console.log(
      JSON.stringify({
        count,
        sessions,
        minute,
        startupMs,
        firstTurnMs,
        startup,
        idle,
        elapsed,
        polls,
        cpuPercent: (used.user + used.system) / 10 / elapsed,
      }),
    );
    assert.equal(polls, 0);
    assert.equal(readFileSync(wire, 'utf8'), before);
  }
} finally {
  await manager.close();
  await runtime.close();
  rmSync(root, { recursive: true, force: true });
  // Confirm process exit separately from releasing the manager's slot.
  for (const pid of observedPids) assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
  console.log(JSON.stringify({ confirmedExits: observedPids.size }));
}
