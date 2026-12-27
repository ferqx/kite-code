// Isolated source checkout: resolve the installed runner manifest relative to
// the build output. All asset checks and interpreter selection still run.
import { spyOn } from 'bun:test';
import assert from 'node:assert/strict';
import { copyFileSync, existsSync, readFileSync } from 'node:fs';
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
const { desktopShellSettingsPath } = await import('../../src/desktop-shell');
const { routeId } = await import('../../src/user-configuration');
const account = await import('../../src/windows-account-paths');
const { windowsSystemDirectory } = await import('@kite-ai/agent/jobs/shell');
const { selectProfile } = await import('@kite-ai/agent/profile');
const { createTemporaryCredentialBackend } = await import('@kite-ai/agent/config');
const { initializeLivePermissionFixture } = await import('./live-permission-fixture');
const { createPrivateText, privateDirectory, prepareWindowsSidecars } = await import(
  '../../../../tests/fixtures/test-filesystem'
);
const profile = selectProfile({ dataRoot: join(home, 'data'), profile: 'owned' });
const registered = account.windowsAccountPaths();
const installs = ['old SDK', 'new SDK'].map((entry, index) => {
  const directory = join(home, entry);
  privateDirectory(directory);
  copyFileSync(
    join(windowsSystemDirectory(), 'hostname.exe'),
    join(directory, 'registration' + index + '.exe'),
  );
  return directory;
});
let selected = 0;
const readAccount = spyOn(account, 'windowsAccountPaths').mockImplementation(() => ({
  ...registered,
  PATH: registered.PATH + ';' + installs[selected],
}));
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
let checked = '';
let projectProbe = '';
const model: ModelAdapter = {
  async *stream(request) {
    let next = !started;
    started = true;
    if (next)
      yield {
        type: 'tool_call',
        id: 'probe',
        name: 'exec_command',
        arguments: JSON.stringify({
          cmd:
            'echo "git-bash-$BASH_VERSION" && git --version && test -n "$ACME_SDK_ROOT" && ' +
            'test "$DISCOVERY_NOISE_0:$DISCOVERY_NOISE_259" = unused:unused && ' +
            `test "\${#LARGE_VALUE}" = 22000 && test -n "$MULTIBYTE" && ` +
            'test "$(printenv custom.application-name)" = supplied && kiteprobe.exe && ' +
            projectProbe,
        }),
      };
    else {
      const feedback = String(
        [...request.messages].reverse().find((m) => m.role === 'tool')?.content,
      );
      if (result) checked = feedback;
      else result = feedback;
      if (selected === 1 && !checked) {
        const candidate = join(home, 'workspace', 'node_modules', '.bin', 'kiteprojectprobe.exe');
        const guidance = JSON.parse(result).guidance;
        if (guidance?.includes('Candidate from current workspace: ' + JSON.stringify(candidate))) {
          const path = "'" + candidate.replaceAll('\\', '/').replaceAll("'", "'\\''") + "'";
          next = true;
          yield {
            type: 'tool_call',
            id: 'check-workspace-candidate',
            name: 'exec_command',
            arguments: JSON.stringify({ cmd: 'test -f ' + path + ' && ' + path }),
          };
        }
      }
      if (!next) yield { type: 'text_delta', text: 'Done' };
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
  for (const [index, folder] of ['launch project', 'workspace'].entries()) {
    if (index === 1) {
      selected = 1;
      const url = new URL(desktopShellSettingsPath, service.bootstrap.endpoint);
      url.searchParams.set('storeId', expectedStoreId);
      const response = await fetch(url, {
        headers: { authorization: 'Bearer ' + service.bootstrap.token },
      });
      assert.equal(response.status, 200);
      assert.equal((await response.json()).gitBashAvailable, true);
    }
    const identity = { expectedStoreId, sessionId: 'desktop-' + index, subjectId: 'local-user' };
    const workspaceId = 'workspace-' + index;
    const commandId = 'run-' + index;
    started = false;
    result = '';
    checked = '';
    projectProbe =
      index === 0
        ? 'test -n "$VIRTUAL_ENV" && kiteprojectprobe.exe'
        : 'test -z "$VIRTUAL_ENV" && test -z "$FIRST_SDK" && test -n "$SECOND_SDK" && ' +
          'test "$(type -P kite-scoped.exe)" -ef ./sdk/commands/kite-scoped.exe && kite-scoped.exe && ' +
          '! type -a kiteprojectprobe.exe';
    projectProbe +=
      ' && registration' + index + '.exe && ! command -v registration' + (1 - index) + '.exe';
    await runtime.createWorkspace({
      expectedStoreId,
      id: workspaceId,
      name: folder,
      rootUri: pathToFileURL(join(home, folder)).href,
    });
    await runtime.createSession({
      ...identity,
      commandId: 'create-' + index,
      workspaceId,
      title: 'Desktop',
    });
    await initializeLivePermissionFixture({
      runtime,
      profile,
      ...identity,
      workspaceId,
      mode: 'full',
      trusted: true,
    });
    await runtime.submitCommand({
      ...identity,
      commandId,
      request: {
        kind: 'run.start',
        modelId: routeId('local', 'unused'),
        content: 'Verify installed tools.',
      },
    });
    const deadline = Date.now() + 30000;
    while (Date.now() < deadline) {
      const run = (await runtime.getView(identity.sessionId)).runs.find(
        (r) => r.originCommandId === commandId,
      );
      if (run && !run.isActive) break;
      await Bun.sleep(60);
    }
    const view = await runtime.getView(identity.sessionId);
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
    assert.equal(jobs.length, index === 0 ? 1 : 2);
    for (const job of jobs) assert.equal(job.status, 'succeeded');
    assert(!view.runs.some((run) => run.isActive));
    assert.match(result, /git-bash-\d/);
    assert.match(result, /git version /);
    assert(result.toLowerCase().includes(hostname().toLowerCase()), result);
    if (index === 1) {
      const candidate = join(home, folder, 'node_modules', '.bin', 'kiteprojectprobe.exe');
      const feedback = JSON.parse(result).guidance;
      assert(feedback.includes('Candidate from current workspace'), feedback);
      assert(feedback.includes(JSON.stringify(candidate)), feedback);
      assert.equal(JSON.parse(checked).output.trim().toLowerCase(), hostname().toLowerCase());
    }
    assert(!existsSync(join(home, 'sourced.txt')));
  }
} finally {
  readAccount.mockRestore();
  await service.close();
}
