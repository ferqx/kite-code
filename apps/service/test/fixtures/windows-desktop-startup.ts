// Isolated source checkout: resolve the installed runner manifest relative to
// the build output. All asset checks and interpreter selection still run.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { homedir, hostname } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { AgentRuntime } from '@kite-ai/agent';
import type { ModelAdapter } from '@kite-ai/ai';

const home = process.env.USERPROFILE!;
assert.equal(homedir(), home);
assert(!Bun.which('git'));
const installed = pathToFileURL(
  resolve(import.meta.dir, '../../../../packages/agent/dist/jobs/windows-shell.js'),
).href;
Bun.plugin({
  name: 'installed-shell-assets',
  setup(build) {
    build.onLoad({ filter: /[\\/]jobs[\\/]windows-shell\.ts$/ }, ({ path }) => ({
      loader: 'ts',
      contents: readFileSync(path, 'utf8').replaceAll('import.meta.url', JSON.stringify(installed)),
    }));
  },
});
const { assembleProcessService } = await import('../../src/process-service');
const { selectProfile } = await import('@kite-ai/agent/profile');
const { createTemporaryCredentialBackend } = await import('@kite-ai/agent/config');
const { initializeLivePermissionFixture } = await import('./live-permission-fixture');
const { createPrivateText, privateDirectory, prepareWindowsSidecars } = await import(
  '../../../../tests/fixtures/test-filesystem'
);
const profile = selectProfile({ dataRoot: join(home, 'data'), profile: 'owned' });
privateDirectory(profile.profilePath);
prepareWindowsSidecars(profile);
privateDirectory(join(home, '.kite-code'));
createPrivateText(
  join(home, '.kite-code', 'kite-code.jsonc'),
  JSON.stringify({
    providers: {
      local: {
        type: 'openai-compatible',
        baseURL: 'http://127.0.0.1:1/v1',
        models: { unused: {} },
      },
    },
    agent: { model: 'local:unused', tools: { mode: 'selected', include: ['shell.execute'] } },
  }),
);
let runtime: AgentRuntime | undefined;
let started = false;
let result = '';
const model: ModelAdapter = {
  async *stream(request) {
    const next = !started;
    started = true;
    if (next)
      yield {
        type: 'tool_call',
        id: 'probe',
        name: 'exec_command',
        arguments: JSON.stringify({
          cmd: 'echo "git-bash-$BASH_VERSION" && git --version && test -n "$ACME_SDK_ROOT" && test -z "$DISCOVERY_NOISE_0" && kiteprobe.exe',
        }),
      };
    else {
      result = String([...request.messages].reverse().find((m) => m.role === 'tool')?.content);
      yield { type: 'text_delta', text: 'Done' };
    }
    yield {
      type: 'finish',
      reason: next ? 'tool_calls' : 'stop',
      usage: { inputTokens: 1, outputTokens: 1 },
    };
  },
};
const service = await assembleProcessService(
  {
    profile: {
      dataRoot: profile.dataRoot,
      profile: profile.profile,
      profileAccessKey: profile.profileAccessKey,
    },
    instanceId: 'desktop-path',
    buildId: 'development-path',
    token: 'a'.repeat(64),
    windowsDesktop: true,
  },
  {
    credentialBackend: createTemporaryCredentialBackend(),
    decorateConfiguration(config) {
      return {
        ...config,
        permissionManagement(value) {
          runtime = value;
          return config.permissionManagement!(value);
        },
        async resolveRunConfiguration(input) {
          return { ...(await config.resolveRunConfiguration!(input)), model };
        },
      };
    },
  },
);
try {
  assert(runtime);
  const expectedStoreId = (await runtime.getMetadata()).storeId;
  const identity = { expectedStoreId, sessionId: 'desktop', subjectId: 'local-user' };
  await runtime.createWorkspace({
    expectedStoreId,
    id: 'w',
    name: 'workspace',
    rootUri: pathToFileURL(join(home, 'workspace')).href,
  });
  await runtime.createSession({
    ...identity,
    commandId: 'create',
    workspaceId: 'w',
    title: 'Desktop',
  });
  await initializeLivePermissionFixture({
    runtime,
    profile,
    ...identity,
    workspaceId: 'w',
    mode: 'full',
    trusted: true,
  });
  await runtime.submitCommand({
    ...identity,
    commandId: 'run',
    request: { kind: 'run.start', content: 'Verify installed tools.' },
  });
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    const run = (await runtime.getView('desktop')).runs.find((r) => r.originCommandId === 'run');
    if (run && !run.isActive) break;
    await Bun.sleep(60);
  }
  const view = await runtime.getView('desktop');
  const jobs = [];
  for (const row of view.executions) {
    const execution = await runtime.getExecution(row.id);
    if (execution?.definitionId !== 'shell.command') continue;
    jobs.push({ status: execution.status, result: execution.result });
  }
  // Preserve the first failure even if shutdown independently rejects cleanup.
  console.error(
    'desktop probe',
    JSON.stringify({ result, jobs }, (key, value) =>
      ['env', 'environment', 'command', 'request'].includes(key) ? undefined : value,
    ),
  );
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0]?.status, 'succeeded');
  assert(!view.runs.some((run) => run.isActive));
  assert.match(result, /git-bash-\d/);
  assert.match(result, /git version /);
  assert(result.toLowerCase().includes(hostname().toLowerCase()), result);
  assert(!existsSync(join(home, 'sourced.txt')));
} finally {
  await service.close();
}
