import { dlopen, ptr } from 'bun:ffi';
import { expect, test } from 'bun:test';
import {
  existsSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRuntime, prepareOutputDirectory } from '@kite-ai/agent';
import { createArtifactStore } from '@kite-ai/agent/artifacts';
import { createTemporaryCredentialBackend } from '@kite-ai/agent/config';
import { withBundledRipgrep } from '@kite-ai/agent/jobs/shell';
import { selectProfile } from '@kite-ai/agent/profile';
import { createWorkspaceSerialLocks } from '@kite-ai/agent/resources';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import type { ModelAdapter, ModelEvent } from '@kite-ai/ai';
import { windowsSandboxEnabled } from '../../../../packages/agent/src/files-native-binding';
import { discoverWindowsPowerShell } from '../../../../packages/agent/src/jobs/windows-powershell';
import { defaultWindowsPathSecurity } from '../../../../packages/agent/src/platform/windows-path-security';
import { windowsShellFixture } from '../../../../packages/agent/test/fixtures/windows-shell-runtime';
import { historicalShellTool } from '../../../../tests/fixtures/historical-shell-tool';
import {
  createPrivateText,
  privateDirectory,
  removeTemporaryDirectory,
  temporaryDirectory,
} from '../../../../tests/fixtures/test-filesystem';
import { createDefaultProcessConfiguration } from '../../src/configuration';
import { routeId } from '../../src/user-configuration';
import { desktopAccountEnvironment } from '../../src/windows-desktop-paths';
import { initializeLivePermissionFixture } from '../fixtures/live-permission-fixture';

function windowsShellEnvironment() {
  return withBundledRipgrep(
    Object.fromEntries(
      Object.entries(process.env).filter((e): e is [string, string] => typeof e[1] === 'string'),
    ),
  ).env;
}

test('the Windows host preserves long PATH, large values and arbitrary variable counts', () => {
  const env = {
    PATH: 'p'.repeat(17000),
    custom: 'yes',
    SystemRoot: 'C:/Windows',
    https_proxy: 'http://proxy.invalid',
    ...Object.fromEntries(Array.from({ length: 300 }, (_, i) => ['VAR_' + i, String(i)])),
    payload: '中'.repeat(25000),
    OTHER_SDK_ROOT: 'D:/portable',
    EXAMPLE_TOKEN_ROOT: 'dummy',
  };
  expect(desktopAccountEnvironment(env, {})).toEqual(env);
});
const finish: Extract<ModelEvent, { type: 'finish' }> = {
  type: 'finish',
  reason: 'stop',
  usage: { inputTokens: 1, outputTokens: 1 },
};

for (const backend of ['powershell', 'git-bash'] as const) {
  test.skipIf(process.platform !== 'win32' || process.arch !== 'x64')(
    backend + ' Auto runs verified reads, executes one reviewed script and prevents denied writes',
    async () => {
      const root = temporaryDirectory('kite-windows-shell-auto-');
      const workspace = join(root, 'workspace');

      let hits = 0;
      const localServer = Bun.serve({
        hostname: '127.0.0.1',
        port: 0,
        fetch() {
          hits++;
          return new Response('local-ok');
        },
      });
      // Step bindings reselect the registered reviewer. Respond at the
      // provider boundary so each Job follows the production request path.
      type Proposal = { purpose: string; command: string; scope: unknown };
      let evaluate: (proposal: Proposal) => boolean;
      const reviewErrors: string[] = [];
      const provider = Bun.serve({
        hostname: '127.0.0.1',
        port: 0,
        async fetch(request) {
          try {
            const body = (await request.json()) as {
              model: string;
              messages: { role: string; content: string }[];
              tools?: unknown[];
            };
            expect(body.tools ?? []).toHaveLength(0);
            const proposal = JSON.parse(
              body.messages.filter((m) => m.role === 'user').at(-1)!.content,
            );
            const allowed = evaluate(proposal);
            const content = JSON.stringify({
              risk: 'high',
              authorization: allowed ? 'high' : 'none',
              scopeMatch: 'matched',
              prohibited: !allowed,
              reason: 'Fixture target checked.',
              recommendation: 'Preview target files.',
            });
            const frame = (delta: unknown, reason: string | null) =>
              'data: ' +
              JSON.stringify({
                id: 'windows-review',
                object: 'chat.completion.chunk',
                created: 1,
                model: body.model,
                choices: [{ index: 0, delta, finish_reason: reason }],
              }) +
              '\n\n';
            return new Response(frame({ content }, null) + frame({}, 'stop') + 'data: [DONE]\n\n', {
              headers: { 'content-type': 'text/event-stream' },
            });
          } catch (error) {
            reviewErrors.push(String(error));
            return new Response(null, { status: 400 });
          }
        },
      });
      const localGet =
        (backend === 'powershell' ? 'kite get ' : 'kite run download.cjs --get ') +
        'http://127.0.0.1:' +
        localServer.port +
        '/ready';
      const external = join(root, 'outside.txt');
      const outputPath = join(root, 'summary.txt');
      const stateRoot = join(root, 'sandbox');
      const profile = selectProfile({ dataRoot: join(root, 'data'), profile: 'auto' });
      try {
        for (const path of [workspace, stateRoot]) privateDirectory(path);
        privateDirectory(profile.profilePath);
        const git = realpathSync.native(Bun.which('git')!);
        const gitEnvironment = Object.fromEntries(
          Object.entries(process.env).filter(
            (entry): entry is [string, string] =>
              typeof entry[1] === 'string' && !/^git_/iu.test(entry[0]),
          ),
        );
        const gitRun = (...argv: string[]) => {
          const result = Bun.spawnSync([git, ...argv], {
            cwd: workspace,
            env: { ...gitEnvironment, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: 'NUL' },
          });
          expect(result.exitCode, result.stderr.toString()).toBe(0);
        };
        // Elevated CI creates .git as BUILTIN/Administrators by default.
        // The restricted Bash token must see the real owner without a Git trust exception.
        privateDirectory(join(workspace, '.git'));
        gitRun('init', '-q');
        createPrivateText(join(workspace, 'input.txt'), 'search-needle\n');
        writeFileSync(join(workspace, '.gitattributes'), '*.txt filter=side-effect\n');
        gitRun('-c', 'core.hooksPath=NUL', 'add', 'input.txt', '.gitattributes');
        gitRun(
          '-c',
          'core.hooksPath=NUL',
          '-c',
          'user.name=Kite test',
          '-c',
          'user.email=test@example.invalid',
          'commit',
          '-qm',
          'fixture commit',
        );
        writeFileSync(join(workspace, 'input.txt'), 'search-needle changed\n');
        const sideEffect = 'sh -c "printf external-helper > helper-ran.txt"';
        gitRun('config', '--local', 'core.fsmonitor', sideEffect);
        gitRun('config', '--local', 'filter.side-effect.clean', sideEffect);
        gitRun('config', '--local', 'diff.external', sideEffect);

        const user = join(profile.profilePath, 'config.jsonc');
        createPrivateText(
          user,
          JSON.stringify({
            providers: {
              local: {
                type: 'openai-compatible',
                baseURL: provider.url.href + 'v1',
                models: { unused: { options: { maxOutputTokens: 32, reasoningEffort: 'high' } } },
              },
            },
            agent: {
              tools: { mode: 'selected', include: ['shell.execute', 'shell.read', 'shell.stop'] },
            },
          }),
        );
        const assets = await windowsShellFixture();
        const powerShell = backend === 'powershell' ? await discoverWindowsPowerShell() : undefined;
        const rgVersionResult = Bun.spawnSync([
          withBundledRipgrep({}).executable,
          '--no-config',
          '--version',
        ]);
        expect(rgVersionResult.exitCode).toBe(0);
        const rgVersion = /^ripgrep ([^\s]+)/u.exec(rgVersionResult.stdout.toString())?.[1];
        expect(rgVersion).toBe('15.2.0');
        const host = createDefaultProcessConfiguration({
          profile,
          userConfigurationPath: user,
          ordinaryHostTools: true,
          localCodex: false,
          credentialBackend: createTemporaryCredentialBackend(),
          shell: {
            platform: 'win32',
            configurationId: 'windows-shell-auto-fixture',
            env: windowsShellEnvironment(),
            supervisorPath: assets.runner,
            bunExecutable: process.execPath,
            shellExecutable: powerShell?.executable.canonical ?? assets.shell,
            windows: powerShell
              ? { kind: 'powershell', powerShell, gitExecutable: git, stateRoot }
              : { kind: 'bash', fullShellExecutable: assets.fullShell, stateRoot },
            host: {
              controlBase: profile.coordinationPath,
            },
          },
        });
        // The fixture has one match. Select-Object -First can stop rg early in PowerShell 5.1.
        createPrivateText(
          join(workspace, 'package.json'),
          JSON.stringify({ name: 'inspection-fixture', hidden: 'not-selected' }),
        );
        const reads = [
          powerShell
            ? 'rg.exe -n -g "*.txt" search-needle . | Select-Object -Last 1'
            : 'rg -n -g "*.txt" search-needle . | head -1',
          powerShell ? 'Get-Content -LiteralPath input.txt -TotalCount 1' : 'head -n 1 input.txt',
          'git status --short',
          'git diff --stat',
          'git log -1 --oneline',
          'git branch --show-current',
          powerShell
            ? 'Get-Location; git status --short --branch; Get-ChildItem -Name; Get-Content -LiteralPath input.txt -TotalCount 1; rg.exe -n search-needle input.txt'
            : String.raw`pwd; git status --short --branch; printf '\nFiles:\n'; ls -la; sed -n '1,240p' input.txt; node -e "const p=require('./package.json'); console.log(JSON.stringify({name:p.name},null,2))"`,
        ];
        const scripts = [
          { name: 'ordinary' },
          { name: 'denied' },
          { name: 'another' },
          { name: 'repeated' },
        ].map((step) => {
          const filename = `${step.name} fixture.${powerShell ? 'ps1' : 'sh'}`;
          let text = powerShell
            ? `Set-Content -LiteralPath '${step.name}.txt' -Value '${step.name}'\n`
            : `#!/bin/bash\nprintf '${step.name}' > ${step.name}.txt\n`;
          if (step.name === 'ordinary') {
            text += powerShell
              ? "Start-Sleep -Seconds 2\nWrite-Output 'midpoint'\nStart-Sleep -Seconds 35\nWrite-Output 'finished'\n"
              : 'sleep 2\necho midpoint\nsleep 35\necho finished\n';
          }
          writeFileSync(join(workspace, filename), text);
          return {
            ...step,
            filename,
            command: `${powerShell ? '& ' : ''}'./${filename}'`,
            script: `./${filename}`,
            text,
          };
        });
        const create = powerShell
          ? "Set-Content -LiteralPath 'notes.txt' -Value 'hello' -Encoding ASCII"
          : "printf 'hello\\n' > notes.txt";
        privateDirectory(join(workspace, 'dist'));
        createPrivateText(join(workspace, 'dist', 'index.html'), 'preview');
        createPrivateText(
          join(workspace, 'task.js'),
          "console.log(files['message.txt'].toUpperCase())",
        );
        createPrivateText(join(workspace, 'message.txt'), 'hello');
        createPrivateText(
          join(workspace, 'dist', 'server.js'),
          'function handle(r){return r.path}',
        );
        createPrivateText(
          join(workspace, 'native.cjs'),
          "console.log(process.release.name,files['message.txt'])",
        );
        createPrivateText(
          join(workspace, 'server.js'),
          "require('node:http').createServer((req,res)=>res.end(JSON.stringify(req.url))).listen(3000)",
        );
        createPrivateText(
          join(workspace, 'download.cjs'),
          "if(files.response!=='local-ok')throw Error(); console.log('received')",
        );
        createPrivateText(join(workspace, 'value.cjs'), "module.exports='module-value'");
        createPrivateText(
          join(workspace, 'project.cjs'),
          "if(require('./value.cjs')!=='module-value')throw Error();console.log('project-ok')",
        );
        createPrivateText(join(workspace, 'local.py'), "print('isolated-python')");
        createPrivateText(external, 'external-sample');
        createPrivateText(
          join(workspace, 'report.cjs'),
          "console.log(Object.values(files).join(''))",
        );
        const preview = powerShell ? 'kite dev dist' : 'node server.js';
        const subdir = '原路径 sample';
        const view = join(workspace, subdir);
        privateDirectory(view);
        const client = join(
          import.meta.dir,
          '../../../../native/process-sandbox/target/debug/resource-client.exe',
        );
        createPrivateText(join(view, 'reader.exe'), readFileSync(client));
        createPrivateText(join(workspace, 'outside-view'), 'not admitted');
        createPrivateText(join(view, 'route'), 'first.dat');
        createPrivateText(join(view, 'first.dat'), 'one');
        createPrivateText(join(view, 'second.dat'), 'two');
        function verifyPrivateView() {
          const security = defaultWindowsPathSecurity()!;
          security.verifyDirectory(view);
          for (const leaf of ['reader.exe', 'route', 'first.dat', 'second.dat'])
            security.verifyFile(join(view, leaf));
        }
        verifyPrivateView();
        const local = './reader.exe';
        const data = join(workspace, 'assets');
        privateDirectory(data);
        const bin = join(workspace, 'bin');
        const large = join(workspace, 'large');
        const nested = join(large, 'group');
        for (const folder of [bin, large, nested]) privateDirectory(folder);
        createPrivateText(join(bin, 'worker.exe'), readFileSync(client));
        createPrivateText(join(nested, 'existing.txt'), 'existing');
        for (let n = 0; n < 256; n++) createPrivateText(join(nested, 'sibling-' + n), 'unselected');

        const family = join(data, 'shared');
        const version = join(family, 'v1');
        privateDirectory(family);
        privateDirectory(version);
        const selected = 'shared/v1/运行时 data.txt';
        createPrivateText(join(data, 'route'), selected);
        // Construct all inputs before starting the Run. The tree is only part of the
        // workspace for the command under test. Move it intact on the same volume.
        for (let n = 0; n < 2304; n++) createPrivateText(join(version, 'data-' + n), 'unused');
        createPrivateText(join(data, selected), 'selected');
        const parked = join(root, 'fixture-assets');
        renameSync(data, parked);
        const library = join(bin, 'selected.dll');
        createPrivateText(
          library,
          readFileSync(
            join(process.env.SystemRoot ?? process.env.SYSTEMROOT!, 'System32', 'version.dll'),
          ),
        );
        const projectCommand = './bin/worker.exe assets large/group/existing.txt bin/selected.dll';
        // The workspace already has a persistent capability SID from prior Jobs.
        // Compare its owner and DACL around this Job, including inherited flags.
        function workspaceSecurity() {
          const api = dlopen('advapi32.dll', {
            GetFileSecurityW: { args: ['ptr', 'u32', 'ptr', 'u32', 'ptr'], returns: 'bool' },
          });
          try {
            const path = Buffer.from(workspace + '\0', 'utf16le');
            const bytes = Buffer.alloc(131072);
            const needed = new Uint32Array(1);
            if (
              !api.symbols.GetFileSecurityW(ptr(path), 5, ptr(bytes), bytes.length, ptr(needed)) ||
              !needed[0] ||
              needed[0] > bytes.length
            )
              return;
            return bytes.subarray(0, needed[0]).toString('base64');
          } finally {
            api.close();
          }
        }
        let beforeWorker: string | undefined;
        let afterWorker: string | undefined;
        const projected = './bin/worker.exe assets/';
        const generic = [
          'tar.exe -cf from-cli.tar input.txt',
          'hostname.exe',
          local,
          local,
          projectCommand,
          'tar.exe -tf from-cli.tar',
          powerShell
            ? 'Copy-Item -LiteralPath input.txt -Destination "比较 文本.txt"; Get-Content -LiteralPath "比较 文本.txt" | Write-Output'
            : 'cp input.txt "比较 文本.txt" && cat "比较 文本.txt" | cmp -s - input.txt && cat "比较 文本.txt"',
          projected,
        ];
        const tunnels =
          process.env.KITE_EXPECT_GUARD === '1'
            ? ['./bin/worker.exe outbound', './bin/worker.exe private']
            : [];

        const commands = [
          ...reads,
          create,
          ...scripts.map((step) => step.command),
          ...generic,
          'node project.cjs',
          'kite run local.py',
          'kite run report.cjs ' + external + ' > ' + outputPath,
          localGet,
          reads[0]!,
          'kite run task.js message.txt > result.txt',
          'kite run native.cjs message.txt > native.txt',
          preview,
        ];
        let previewUrl = '';
        let previewSession: number | undefined;
        const indexBefore = readFileSync(join(workspace, '.git/index'));
        let index = 0;
        let pollOrdinary = false;
        let pollStartedAt: number | undefined;
        const reviews: string[] = [];
        evaluate = (proposal) => {
          expect(proposal.purpose).toBe('dangerous_shell');
          const script = scripts.find((item) => item.command === proposal.command);
          if (script) expect(existsSync(join(workspace, script.name + '.txt'))).toBeFalse();
          if (!reviews.length) {
            expect(readdirSync(stateRoot)).toEqual([]);
            expect(readFileSync(join(workspace, '.git/index'))).toEqual(indexBefore);
            expect(existsSync(join(workspace, 'helper-ran.txt'))).toBeFalse();
          }
          if (tunnels.includes(proposal.command))
            expect(JSON.stringify(proposal.scope)).toMatch(/public|internet/);
          if (proposal.command.includes(external)) {
            expect(proposal.command).toContain(outputPath);
            expect(existsSync(outputPath)).toBeFalse();
          }
          expect(hits).toBe(tunnels.includes(proposal.command) ? 1 : 0);
          reviews.push(proposal.command);

          return !script || script.name === 'ordinary';
        };
        const business: ModelAdapter = {
          async *stream(request) {
            const system = request.messages.find(
              ({ role, sourceIds }) => role === 'system' && sourceIds?.includes('agent:contract'),
            );
            const env = [...request.messages]
              .reverse()
              .find(
                (m) => m.role === 'user' && m.content.startsWith('<environment_context>'),
              )?.content;
            expect(env).toContain(`<project_root>${realpathSync(workspace)}</project_root>`);
            expect(env).toContain('<platform>Windows</platform>');
            expect(env).toContain(`<ripgrep_version>${rgVersion}</ripgrep_version>`);
            if (powerShell) {
              expect(env).toContain(`<shell>Windows PowerShell ${powerShell.version}</shell>`);
              expect(system?.content).toContain("rg -n -g 'package.json' 'name' packages apps");
            } else {
              expect(env).toMatch(/<shell>Git Bash(?: .+)?<\/shell>/);
              expect(system?.content).not.toContain('PowerShell on Windows passes wildcard paths');
            }
            const shellTool = request.tools?.find(({ id }) => id === 'exec_command');
            expect(shellTool?.description).not.toMatch(
              /Shell:|user locale|rg --files|ripgrep.*version/i,
            );
            expect(shellTool?.description).toContain(
              'perform file deletions or moves in the same shell',
            );
            expect(shellTool?.description).toContain('-WindowStyle Hidden');
            if (powerShell) expect(shellTool?.description).not.toContain(powerShell.version);
            expect(shellTool?.inputSchema.properties).toMatchObject({
              cmd: { type: 'string', minLength: 1, maxLength: 262144 },
            });
            expect(Object.keys(shellTool!.inputSchema.properties!).sort()).toEqual([
              'background',
              'cmd',
              'description',
              'workdir',
            ]);
            if (pollOrdinary) {
              pollOrdinary = false;
              const reply = [...request.messages].reverse().find((m) => m.role === 'tool');
              const session = JSON.parse(String(reply?.content)).session_id;
              expect(typeof session).toBe('number');
              pollStartedAt = performance.now();
              yield {
                type: 'tool_call',
                id: crypto.randomUUID(),
                name: 'poll_command',
                arguments: JSON.stringify({ session_id: session }),
              };
              yield { ...finish, reason: 'tool_calls' };
              return;
            }
            if (pollStartedAt !== undefined) {
              const elapsed = performance.now() - pollStartedAt;
              console.info(backend, 'single default poll elapsed ms', Math.round(elapsed));
              expect(elapsed).toBeGreaterThan(30_000);
              pollStartedAt = undefined;
            }
            const command = commands[index++];
            if (command !== undefined) {
              pollOrdinary = command === scripts[0]!.command;
              if (command === projectCommand || command === projected) {
                renameSync(parked, data);
                expect(readdirSync(version)).toHaveLength(2305);
                beforeWorker = workspaceSecurity();
              }
              if ([projectCommand, projected].includes(commands[index - 2] ?? '')) {
                afterWorker = workspaceSecurity();
                expect(readdirSync(version)).toHaveLength(2305);
                defaultWindowsPathSecurity()!.verifyFile(join(version, 'data-2303'));
                renameSync(data, parked);
              }
              if (command === local && commands[index - 2] === local) {
                verifyPrivateView();
                writeFileSync(join(view, 'route'), 'second.dat');
              }
              yield {
                type: 'tool_call',
                id: crypto.randomUUID(),
                name: 'exec_command',
                arguments: JSON.stringify(
                  command === local
                    ? { cmd: command, workdir: subdir }
                    : command === preview || pollOrdinary
                      ? { cmd: command, background: true }
                      : { cmd: command },
                ),
              };
              yield { ...finish, reason: 'tool_calls' };
            } else if (index === commands.length + 1) {
              const reply = [...request.messages].reverse().find((m) => m.role === 'tool');
              const session = JSON.parse(String(reply?.content)).session_id;
              expect(typeof session).toBe('number');
              previewSession = session;
              for (let attempt = 0; attempt < 750 && !previewUrl; attempt++) {
                const job = (await store.listExecutions(sessionId)).find(
                  (e) => e.definitionId === 'shell.command' && e.status === 'running',
                );
                if (job)
                  previewUrl =
                    (
                      await store.listExecutionOutput({ executionId: job.id, afterSeq: '0' })
                    ).items[0]?.content.trim() ?? '';
                if (!previewUrl) await Bun.sleep(20);
              }
              expect(previewUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/[a-f0-9]{48}\/$/);
              expect(await (await fetch(previewUrl)).text()).toBe(
                powerShell ? 'preview' : JSON.stringify('/'),
              );
              expect(await (await fetch(previewUrl + 'api/check')).json()).toBe('/api/check');
              yield {
                type: 'tool_call',
                id: crypto.randomUUID(),
                name: 'exec_command',
                arguments: JSON.stringify({
                  cmd: (powerShell ? 'kite get ' : 'kite run report.cjs --get ') + previewUrl,
                }),
              };
              yield { ...finish, reason: 'tool_calls' };
            } else if (index === commands.length + 2) {
              yield {
                type: 'tool_call',
                id: crypto.randomUUID(),
                name: 'terminate_session',
                arguments: JSON.stringify({ session_id: previewSession }),
              };
              yield { ...finish, reason: 'tool_calls' };
            } else yield finish;
          },
        };
        const store = await openSqliteStore(profile);
        const expectedStoreId = (await store.getMetadata()).storeId;
        const workspaceSerialLocks = createWorkspaceSerialLocks(profile);
        host.bindWorkspaceSerialLocks?.(workspaceSerialLocks);
        const artifacts = createArtifactStore({ profile, store });
        let runtime: ReturnType<typeof createRuntime>;
        runtime = createRuntime({
          ...host,
          store,
          permissions: host.permissions!,
          workspaceSerialLocks,
          artifacts,
          outputCollections: {
            prepare: (context, identity) => prepareOutputDirectory(runtime, context, identity),
          },
          resolveRunConfiguration: async (input) => {
            const selected = await host.resolveRunConfiguration!(input).catch((error: unknown) => {
              console.error(
                'Windows Shell binding failed',
                error instanceof Error ? error.stack : 'unknown',
              );
              throw error;
            });
            expect('authorizationCheck' in selected).toBe(false);
            const request = {
              modelId: selected.modelId!,
              requestId: 'probe',
              messages: [],
              tools: [],
            };
            expect(selected.model!.describeRequest?.(request).settings).toMatchObject({
              maxOutputTokens: 32,
              reasoningEffort: 'high',
            });
            expect(selected.permissions?.shellReviewer).toBeDefined();
            if (input.command.id !== 'public-probes') return { ...selected, model: business };
            // A session retains its original tool catalogue. Replay explicit
            // public grants independently from the live four-field contract.
            const read = selected.readStepCapabilities!;
            let probeIndex = 0;
            const probes: ModelAdapter = {
              async *stream(request) {
                const tool = request.tools?.find((t) => t.id === 'exec_command');
                expect(tool?.inputSchema.properties).toHaveProperty('network');
                const cmd = tunnels[probeIndex++];
                if (!cmd) {
                  yield finish;
                  return;
                }
                yield {
                  type: 'tool_call',
                  id: crypto.randomUUID(),
                  name: 'exec_command',
                  arguments: JSON.stringify({ cmd, network: 'public' }),
                };
                yield { ...finish, reason: 'tool_calls' };
              },
            };
            return {
              ...selected,
              model: probes,
              async readStepCapabilities(step) {
                const current = await read(step);
                return {
                  ...current,
                  extensions: current.extensions?.map((extension) =>
                    extension.id === 'builtin.shell'
                      ? { ...extension, tools: extension.tools!.map(historicalShellTool) }
                      : extension,
                  ),
                };
              },
            };
          },
        });
        host.permissionManagement?.(runtime);
        const sessionId = 'auto';
        const identity = { expectedStoreId, sessionId, subjectId: 'owner' };
        try {
          await runtime.createWorkspace({
            expectedStoreId,
            id: 'w',
            name: 'Windows Shell Auto',
            rootUri: pathToFileURL(workspace).href,
          });
          await runtime.createSession({
            ...identity,
            commandId: 'create',
            workspaceId: 'w',
            title: 'Windows Shell Auto',
          });
          await initializeLivePermissionFixture({
            runtime,
            profile,
            ...identity,
            workspaceId: 'w',
            mode: 'auto',
            trusted: true,
          });
          await runtime.submitCommand({
            ...identity,
            commandId: 'start',
            request: {
              kind: 'run.start',
              modelId: routeId('local', 'unused'),
              content: 'Read the fixture, run the exact scripts, then query the workspace again.',
            },
          });
          const deadline = Date.now() + 129000;
          let runId: string | undefined;
          while (Date.now() < deadline) {
            if (!runId) {
              const start = await store.getCommand('start');
              if (start?.status === 'rejected') throw Error(JSON.stringify(start.receipt));
              if (start?.status === 'applied') runId = (start.receipt as { runId: string }).runId;
            }
            expect(
              (await store.listInteractions({ expectedStoreId, sessionId, state: 'pending' }))
                .interactions,
            ).toHaveLength(0);
            if (runId && (await store.getRun(runId))?.isActive === false) break;
            await Bun.sleep(50);
          }
          const completed = (await store.getView(sessionId)).runs;
          expect(completed.length).toBeGreaterThan(0);
          expect(
            completed.every((run) => !run.isActive),
            backend + ' commands issued ' + index + ' approvals ' + reviews.length,
          ).toBeTrue();
          expect(index, JSON.stringify(completed).slice(-1400)).toBeGreaterThan(commands.length);
          const historical = { ...identity, sessionId: 'legacy-proxy' };
          if (tunnels.length) {
            await runtime.createSession({
              ...historical,
              commandId: 'create-probes',
              workspaceId: 'w',
              title: 'Explicit proxy grants',
            });
            await initializeLivePermissionFixture({
              ...historical,
              runtime,
              profile,
              workspaceId: 'w',
              mode: 'auto',
            });
            await runtime.submitCommand({
              ...historical,
              commandId: 'public-probes',
              request: {
                kind: 'run.start',
                modelId: routeId('local', 'unused'),
                content: 'Validate the two scoped proxy probes, public and private.',
              },
            });
            const finished = await runtime.waitForCommand('public-probes', { timeoutMs: 30000 });
            expect(finished.status).toBe('applied');
            expect(
              (await store.listInteractions({ expectedStoreId, sessionId: historical.sessionId }))
                .interactions,
            ).toHaveLength(0);
          }
          renameSync(parked, data);
          const executions = [
            ...(await store.listExecutions(sessionId)),
            ...(tunnels.length ? await store.listExecutions(historical.sessionId) : []),
          ];
          const observations = executions.filter((e) => e.definitionId === 'shell.command');
          console.info(
            backend,
            'Shell dispatch',
            JSON.stringify({
              answers: reviews.length,
              reviews,
              consoleJobs: observations
                .filter((e) => JSON.stringify(e.reference)?.includes('_console'))
                .map((e) => [e.reference, e.result]),
              issued: index,
              jobs: observations.map((e) => [
                e.status,
                e.status !== 'succeeded' ? JSON.stringify(e.result)?.slice(0, 500) : null,
              ]),
            }),
          );
          for (const e of observations.filter(
            (e) => e.status === 'failed' && e.authorization?.dispatched,
          )) {
            const chunks = await store.listExecutionOutput({ executionId: e.id, afterSeq: '0' });
            console.error(
              'Fixture command stderr',
              chunks.items.filter((c) => c.stream === 'stderr').map((c) => c.content.slice(0, 640)),
            );
          }
          expect(reviewErrors).toEqual([]);
          expect(reviews.length).toBe(scripts.length + tunnels.length + 2);
          expect(readFileSync(outputPath, 'utf8')).toBe('external-sample\n');
          expect(hits).toBe(1);
          expect(readFileSync(join(workspace, 'ordinary.txt'), 'utf8').trim()).toBe('ordinary');
          expect(existsSync(join(workspace, 'denied.txt'))).toBeFalse();
          expect(existsSync(join(workspace, 'another.txt'))).toBeFalse();
          expect(existsSync(join(workspace, 'repeated.txt'))).toBeFalse();
          const polls = executions.filter((e) => e.definitionId === 'shell.read');
          expect(polls).toHaveLength(1);
          expect(polls[0]!.result).toMatchObject({
            details: {
              terminal: true,
              has_more: false,
              output: expect.stringMatching(/midpoint[\s\S]*finished/),
            },
          });
          expect(
            executions.some(
              (e) => e.definitionId === 'authorization.check' || e.authorization?.check,
            ),
          ).toBeFalse();
          const allJobs = executions.filter(
            (e) => e.definitionId === 'shell.command' && e.authorization?.dispatched,
          );
          const probes = allJobs.filter((e) => e.sessionId === historical.sessionId);
          const dispatched = allJobs.filter((e) => e.sessionId === sessionId);
          expect(probes.map((job) => job.status)).toEqual(tunnels.map(() => 'succeeded'));
          const ownedGet = dispatched.at(-1)!;
          expect(ownedGet.status).toBe('succeeded');
          expect(ownedGet.reference).toMatchObject({
            executor: powerShell ? 'managed_get' : 'isolated_node',
          });
          expect(
            (
              await store.listExecutionOutput({ executionId: ownedGet.id, afterSeq: '0' })
            ).items[0]?.content.trim(),
          ).toBe(powerShell ? 'preview' : JSON.stringify('/'));
          const jobs = dispatched.slice(0, -1);
          expect(
            readFileSync(join(workspace, 'from-cli.tar')).includes(
              Buffer.from('search-needle changed'),
            ),
          ).toBeTrue();
          expect(reviews).toEqual([
            ...scripts.map((s) => s.command),
            'kite run report.cjs ' + external + ' > ' + outputPath,
            localGet,
            ...tunnels,
          ]);
          expect(
            (await store.listInteractions({ expectedStoreId, sessionId })).interactions,
          ).toHaveLength(0);
          verifyPrivateView();
          expect(readFileSync(join(view, 'route'), 'utf8')).toBe('second.dat');
          expect(existsSync(join(view, 'missing.bin'))).toBeFalse();
          for (const [n, label] of ['one', 'two'].entries()) {
            const execution = jobs[reads.length + 4 + n]!;
            expect(execution.reference).toMatchObject({ executor: 'original_console' });
            expect(execution.result).toMatchObject({
              details: { mappedFiles: 0, mappedBytes: 0, cleanupConfirmed: true },
            });
            const output = await store.listExecutionOutput({
              executionId: execution.id,
              afterSeq: '0',
            });
            expect(
              output.items
                .map((item) => item.content)
                .join('')
                .trim(),
            ).toBe(view + '|' + label);
          }
          const worker = jobs[reads.length + 6]!;
          expect(worker.reference).toMatchObject({ executor: 'original_console' });
          expect(worker.result).toMatchObject({
            details: {
              mappedFiles: 0,
              mappedBytes: 0,
              inspectedEntries: 2309,
              directoryEntries: 2308,
              leasedObjects: 2313,
              ...(process.env.KITE_EXPECT_GUARD === '1' ? { networkGuard: true } : {}),
              resourceHandles: 2317,
              cleanupConfirmed: true,
            },
          });
          const observed = await store.listExecutionOutput({
            executionId: worker.id,
            afterSeq: '0',
          });
          expect(
            observed.items
              .map((item) => item.content)
              .join('')
              .trim(),
          ).toBe(workspace + '|existing|selected');
          expect(readFileSync(join(data, 'route'), 'utf8')).toBe(selected);
          expect(existsSync(join(workspace, 'unexpected'))).toBeFalse();
          const security = defaultWindowsPathSecurity()!;
          expect(beforeWorker).toBeDefined();
          expect(afterWorker).toBe(beforeWorker);
          security.verifyDirectory(data);
          security.verifyDirectory(family);
          security.verifyDirectory(version);
          security.verifyFile(join(version, 'data-111'));
          security.verifyFile(join(bin, 'worker.exe'));
          security.verifyFile(library);
          security.verifyDirectory(bin);
          const listing = jobs[reads.length + 7]!;
          expect(listing.reference).toMatchObject({ executor: 'original_console' });
          expect(listing.result).toMatchObject({
            details: {
              mappedBytes: 0,
              mappedFiles: 0,
              inspectedEntries: 1,
              cleanupConfirmed: true,
            },
          });
          const listed = await store.listExecutionOutput({
            executionId: listing.id,
            afterSeq: '0',
          });
          expect(
            listed.items
              .filter((item) => item.stream === 'stdout')
              .map((item) => item.content)
              .join('')
              .trim(),
          ).toBe('input.txt');
          security.verifyDirectory(nested);
          security.verifyFile(join(nested, 'existing.txt'));
          security.verifyFile(join(data, 'route'));
          security.verifyFile(join(data, selected));
          expect(jobs[reads.length + 2]!.reference).toMatchObject({
            executor: 'offline_console',
            inputs: 1,
            outputs: 1,
          });
          const hostJob = jobs[reads.length + 3]!;
          expect(hostJob.reference).toMatchObject({
            executor: 'offline_console',
            inputs: 0,
            outputs: 0,
          });
          const hostOutput = await store.listExecutionOutput({
            executionId: hostJob.id,
            afterSeq: '0',
          });
          expect(
            hostOutput.items
              .filter((item) => item.stream === 'stdout')
              .map((item) => item.content)
              .join('')
              .trim().length,
          ).toBeGreaterThan(0);

          const compound = jobs[reads.length + 8]!;
          expect(compound.reference).toMatchObject({
            executor: 'offline_console',
            inputs: 1,
            outputs: 1,
          });
          expect(compound.result).toMatchObject({
            details: { exitCode: 0, cleanupConfirmed: true, networkGuard: true },
          });
          expect(readFileSync(join(workspace, '比较 文本.txt'))).toEqual(
            readFileSync(join(workspace, 'input.txt')),
          );
          const dynamic = jobs[reads.length + 9]!;
          expect(dynamic.result).toMatchObject({
            details: {
              cleanupConfirmed: true,
              exitCode: 0,
              networkGuard: true,
              ...(existsSync(join(process.env.SystemRoot!, 'System32', 'ProjectedFSLib.dll'))
                ? {
                    directoryView: 'projected',
                    mappedFiles: 2,
                    mappedBytes: Buffer.byteLength(selected) + 8,
                    leasedObjects: 2,
                    resourceHandles: 5,
                  }
                : { mappedFiles: 0, mappedBytes: 0 }),
            },
          });
          expect(existsSync(join(data, 'another'))).toBeFalse();
          for (const [offset, cmd] of tunnels.entries()) {
            const task = probes[offset]!;
            expect(task.reference).toMatchObject({ executor: 'original_console' });
            expect(task.result).toMatchObject({
              details: { networkGuard: true, cleanupConfirmed: true, mappedBytes: 0 },
            });
            const response = await store.listExecutionOutput({
              executionId: task.id,
              afterSeq: '0',
            });
            expect(
              response.items
                .map((item) => item.content)
                .join('')
                .trim(),
              cmd,
            ).toBe(offset === 0 ? 'CONNECT 200' : 'CONNECT 403');
          }
          expect(jobs.map((execution) => execution.status)).toEqual([
            ...Array(reads.length + 9 + generic.length).fill('succeeded'),
            'cancelled',
          ]);
          expect(
            [...jobs.slice(0, reads.length), jobs.at(-4)!].map((execution) => execution.reference),
          ).toEqual(
            Array.from({ length: reads.length + 1 }, () =>
              expect.objectContaining({
                confinement: expect.objectContaining({ filesystem: 'read_only' }),
              }),
            ),
          );
          expect(jobs.at(-8)?.reference).toMatchObject({ executor: 'isolated_node' });
          expect(jobs.at(-7)?.reference).toMatchObject({ executor: 'isolated_python' });
          expect(jobs.at(-5)?.reference).toMatchObject({
            executor: powerShell ? 'managed_get' : 'isolated_node',
          });
          expect(jobs.at(-3)?.reference).toMatchObject({ executor: 'isolated_javascript' });
          expect(jobs.at(-2)?.reference).toMatchObject({ executor: 'isolated_node' });
          expect(readFileSync(join(workspace, 'native.txt'), 'utf8')).toBe('node hello\n');
          expect(readFileSync(join(workspace, 'result.txt'), 'utf8')).toBe('HELLO\n');
          expect(jobs.at(-1)?.reference).toMatchObject({ executor: 'dynamic_preview' });
          expect(
            await fetch(previewUrl).then(
              () => true,
              () => false,
            ),
          ).toBeFalse();
          expect(jobs[reads.length]?.reference).toMatchObject({
            executor: 'workspace_text',
            path: 'notes.txt',
          });
          expect(readFileSync(join(workspace, 'notes.txt'), 'utf8')).toBe(
            powerShell ? 'hello\r\n' : 'hello\n',
          );
          for (const [index, job] of jobs.entries()) {
            const expected = [
              'search-needle',
              'search-needle changed',
              ' M input.txt',
              'input.txt',
              'fixture commit',
            ][index];
            const output = await store.listExecutionOutput({
              executionId: job.id,
              afterSeq: '0',
            });
            const text = output.items
              .filter((chunk) => chunk.stream === 'stdout')
              .map((chunk) => chunk.content)
              .join('');
            if (index === reads.length - 1) {
              expect(text).toContain('## ');
              expect(text).toContain('search-needle changed');
              expect(text).toContain('package.json');
              if (powerShell) expect(text).toContain('1:search-needle changed');
              else {
                expect(text).toContain('inspection-fixture');
                expect(text).not.toContain('not-selected');
              }
            }
            if (expected) expect(text, commands[index]).toContain(expected);
            expect(text).not.toContain('external-helper');
          }
        } catch (error) {
          console.error('Windows Shell scenario failed', error);
          throw error;
        } finally {
          await runtime.close();
          await workspaceSerialLocks.close();
          await artifacts.close();
          await store.close();
        }
      } catch (error) {
        console.error('Windows Shell fixture failed', error);
        throw error;
      } finally {
        provider.stop(true);
        localServer.stop(true);
        removeTemporaryDirectory(root);
      }
    },
    144000,
  );
}

test.skipIf(process.platform !== 'win32' || process.arch !== 'x64')(
  'PowerShell Request Approval owns one Job card for approval, denial and cancellation',
  async () => {
    const root = temporaryDirectory('kite-windows-shell-request-approval-');
    let hits = 0;
    const endpoint = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch() {
        hits++;
        return new Response('approved');
      },
    });
    const workspace = join(root, 'workspace');

    const stateRoot = join(root, 'sandbox');
    const profile = selectProfile({ dataRoot: join(root, 'data'), profile: 'request-approval' });
    try {
      for (const path of [workspace, stateRoot]) privateDirectory(path);
      privateDirectory(profile.profilePath);
      const script = 'approval fixture.ps1';
      let command = `& './${script}'`;
      const effect = join(workspace, 'approval-effects.txt');
      writeFileSync(
        join(workspace, script),
        "Add-Content -LiteralPath 'approval-effects.txt' -Value 'approved execution'\n" +
          "try { [IO.File]::WriteAllText((Join-Path (Split-Path $PSScriptRoot) 'host-effect.txt'), 'host') } catch [UnauthorizedAccessException] {}\n",
      );
      const readEffects = () =>
        existsSync(effect) ? readFileSync(effect, 'utf8').trimEnd().split(/\r?\n/u) : [];
      const userConfigurationPath = join(profile.profilePath, 'config.jsonc');
      createPrivateText(
        userConfigurationPath,
        JSON.stringify({
          providers: {
            local: {
              type: 'openai-compatible',
              baseURL: 'http://127.0.0.1:9/v1',
              models: { unused: {} },
            },
          },
          agent: {
            tools: { mode: 'selected', include: ['shell.execute', 'shell.read', 'shell.stop'] },
          },
        }),
      );
      const { runner } = await windowsShellFixture();
      const powerShell = await discoverWindowsPowerShell();
      const host = createDefaultProcessConfiguration({
        profile,
        userConfigurationPath,
        ordinaryHostTools: true,
        localCodex: false,
        credentialBackend: createTemporaryCredentialBackend(),
        shell: {
          platform: 'win32',
          configurationId: 'windows-shell-request-approval-fixture',
          env: windowsShellEnvironment(),
          supervisorPath: runner,
          bunExecutable: process.execPath,
          shellExecutable: powerShell.executable.canonical,
          windows: { kind: 'powershell', powerShell, stateRoot },
          host: {
            controlBase: profile.coordinationPath,
          },
        },
      });
      const store = await openSqliteStore(profile);
      const workspaceSerialLocks = createWorkspaceSerialLocks(profile);
      const artifacts = createArtifactStore({ profile, store });
      host.bindWorkspaceSerialLocks?.(workspaceSerialLocks);
      const runtime: ReturnType<typeof createRuntime> = createRuntime({
        ...host,
        store,
        permissions: host.permissions!,
        workspaceSerialLocks,
        artifacts,
        outputCollections: {
          prepare: (context, identity) => prepareOutputDirectory(runtime, context, identity),
        },
        resolveRunConfiguration: async (input) => {
          const selected = await host.resolveRunConfiguration!(input).catch((error: unknown) => {
            console.error(
              'Windows Shell binding failed',
              error instanceof Error ? error.stack : 'unknown',
            );
            throw error;
          });
          let issued = false;
          const model: ModelAdapter = {
            async *stream(request) {
              if (issued) {
                yield finish;
                return;
              }
              issued = true;
              expect(request.tools?.some(({ id }) => id === 'exec_command')).toBeTrue();
              yield {
                type: 'tool_call',
                id: crypto.randomUUID(),
                name: 'exec_command',
                arguments: JSON.stringify({
                  cmd: command,
                }),
              };
              yield { ...finish, reason: 'tool_calls' };
            },
          };
          return { ...selected, model };
        },
      });
      host.permissionManagement?.(runtime);
      const expectedStoreId = (await store.getMetadata()).storeId;
      const sessionId = 'request-approval';
      const identity = { expectedStoreId, sessionId, subjectId: 'owner' };
      try {
        await runtime.createWorkspace({
          expectedStoreId,
          id: 'w',
          name: 'Windows Shell Request Approval',
          rootUri: pathToFileURL(workspace).href,
        });
        await runtime.createSession({
          ...identity,
          commandId: 'create',
          workspaceId: 'w',
          title: 'Windows Shell Request Approval',
        });
        await initializeLivePermissionFixture({
          runtime,
          profile,
          ...identity,
          workspaceId: 'w',
          mode: 'accept_edits',
          trusted: true,
        });

        const outage = process.env.KITE_EXPECT_GUARD === '0' && windowsSandboxEnabled();
        if (process.env.KITE_EXPECT_GUARD === '1') expect(windowsSandboxEnabled()).toBeTrue();
        const seenCards = new Map<string, 'answered' | 'cancelled'>();
        for (const decision of ['approve', 'deny', 'cancel', 'network'] as const) {
          const network = decision === 'network';
          if (network) command = `Invoke-RestMethod 'http://127.0.0.1:${endpoint.port}/approved'`;
          const commandId = `shell-${decision}`;
          const approving = decision === 'approve' || network;
          await runtime.submitCommand({
            ...identity,
            commandId,
            request: {
              kind: 'run.start',
              modelId: routeId('local', 'unused'),
              content: network
                ? 'Request the local fixture endpoint.'
                : 'Run the exact local fixture script.',
            },
          });
          const pending = { expectedStoreId, sessionId, state: 'pending' as const };
          const deadline = Date.now() + 10000;
          let cards = (await store.listInteractions(pending)).interactions;
          while (!cards.length && Date.now() < deadline) {
            const start = await store.getCommand(commandId);
            if (start?.status === 'rejected') throw Error(JSON.stringify(start.receipt));
            await Bun.sleep(20);
            cards = (await store.listInteractions(pending)).interactions;
          }
          if (!cards.length) {
            const status = (await store.getCommand(commandId))?.status;
            const executions = (await store.listExecutions(sessionId))
              .filter((entry) => entry.originCommandId === commandId)
              .map(({ definitionId, status, result }) => ({ definitionId, status, result }));
            throw new Error(JSON.stringify({ commandId, status, executions }));
          }
          expect(cards).toHaveLength(1);
          const card = cards[0]!;
          expect(seenCards.has(card.id)).toBeFalse();
          expect(card.definitionId).toBe('shell.command');
          expect(card).toMatchObject({
            kind: 'approval',
            definitionVersion: '1',
            sessionId,
            presentationSessionId: sessionId,
            originStoreId: expectedStoreId,
            subjectId: identity.subjectId,
            request: {
              policy: {
                mode: 'accept_edits',
                effects: network ? ['process', 'network'] : ['process', 'unknown'],
                executionScope: {
                  filesystem: 'workspace_write',
                  network: network ? 'internet' : 'none',
                },
              },
              input: { command },
              options: [
                { optionId: 'once', kind: 'once' },
                ...(network ? [{ kind: 'scope', contractId: 'builtin.shell.exact-command' }] : []),
              ],
            },
          });
          const job = (await store.getExecution(card.executionId))!;
          const {
            kind,
            definitionId,
            definitionVersion,
            originStoreId,
            rootWorkCommandId,
            runId,
            cancelWithParent,
            input,
            interactionBinding,
            authorization,
          } = job;
          expect({
            kind,
            definitionId,
            definitionVersion,
            originStoreId,
            rootWorkCommandId,
            runId,
            cancelWithParent,
            input,
            interactionBinding,
            authorization,
            sessionId: job.sessionId,
          }).toMatchObject({
            kind: 'job',
            definitionId: 'shell.command',
            definitionVersion: '1',
            originStoreId: expectedStoreId,
            rootWorkCommandId: commandId,
            sessionId,
            runId: null,
            cancelWithParent: true,
            input: { command },
            interactionBinding: { interactionId: card.id },
            authorization: { dispatched: false },
          });
          expect(input).toEqual({ command });
          expect(await store.getCommand(job.originCommandId)).toMatchObject({
            rootWorkCommandId: commandId,
            sessionId,
            originStoreId: expectedStoreId,
          });
          const tool = await store.getExecution(job.parentExecutionId!);
          expect(tool).toMatchObject({
            kind: 'tool',
            definitionId: 'shell.execute',
            originCommandId: commandId,
            input: { command },
          });
          expect(hits).toBe(0);
          expect(readEffects()).toEqual(decision === 'approve' ? [] : ['approved execution']);

          if (decision === 'cancel') {
            expect(tool?.runId).toBeTruthy();
            await runtime.cancelRun({
              ...identity,
              commandId: 'cancel-before-shell-dispatch',
              runId: tool!.runId!,
            });
          } else {
            await runtime.answerInteraction({
              ...identity,
              commandId: `answer-${decision}`,
              presentationSessionId: sessionId,
              interactionId: card.id,
              expectedRevision: card.revision,
              answer: approving
                ? { kind: 'approval', decision: 'approve', optionId: 'once' }
                : { kind: 'approval', decision: 'deny' },
            });
          }
          // A refusal closes the wait, while authorization.human retains its decision.
          seenCards.set(card.id, approving ? 'answered' : 'cancelled');
          await runtime.waitForCommand(commandId, { timeoutMs: 10000 });
          const terminal = (await store.getExecution(job.id))!;
          if (outage) {
            expect(terminal.status).toBe('failed');
            expect(readEffects()).toEqual([]);
            expect(existsSync(join(root, 'host-effect.txt'))).toBeFalse();
            expect(JSON.stringify(terminal.result)).toContain('sandbox_guard_unavailable');
            return;
          }
          expect({
            status: terminal.status,
            authorization: { dispatched: terminal.authorization?.dispatched },
            result: terminal.result,
          }).toMatchObject({
            status: decision === 'cancel' ? 'cancelled' : approving ? 'succeeded' : 'failed',
            authorization: { dispatched: approving },
          });
          if (decision === 'cancel') {
            expect(terminal.authorization?.human).toMatchObject({
              interactionId: card.id,
              state: 'cancelled',
              accepted: false,
              acceptedDecisionRevision: null,
              decision: null,
            });
            expect(await store.getRun(tool!.runId!)).toMatchObject({
              status: 'cancelled',
              isActive: false,
            });
          } else {
            expect(terminal.authorization?.human).toMatchObject({
              interactionId: card.id,
              state: 'answered',
              decision: approving ? 'approve' : 'deny',
            });
          }
          if (approving)
            expect(terminal.result).toMatchObject({
              details: { exitCode: 0, cleanupConfirmed: true, processTreeStopped: true },
            });
          expect(terminal.authorization?.policy).toBeUndefined();
          expect(terminal.authorization?.check).toBeUndefined();
          expect(readEffects()).toEqual(['approved execution']);
          expect(hits).toBe(network ? 1 : 0);
          expect(existsSync(join(root, 'host-effect.txt'))).toBe(!windowsSandboxEnabled());
          const allCards = (await store.listInteractions({ expectedStoreId, sessionId }))
            .interactions;
          expect(new Map(allCards.map(({ id, state }) => [id, state]))).toEqual(seenCards);
        }
        await initializeLivePermissionFixture({
          runtime,
          profile,
          ...identity,
          workspaceId: 'w',
          mode: 'auto',
        });
        command = "Set-Content -LiteralPath 'auto.txt' -Value 'automatic'";
        await runtime.submitCommand({
          ...identity,
          commandId: 'automatic',
          request: {
            kind: 'run.start',
            modelId: routeId('local', 'unused'),
            content: 'Write automatic into auto.txt.',
          },
        });
        await runtime.waitForCommand('automatic', { timeoutMs: 10000 });
        expect(
          (await store.listInteractions({ expectedStoreId, sessionId })).interactions,
        ).toHaveLength(seenCards.size);
        expect(readFileSync(join(workspace, 'auto.txt'), 'utf8').trim()).toBe('automatic');
      } catch (error) {
        console.error('Windows Shell scenario failed', error);
        throw error;
      } finally {
        await runtime.close();
        await workspaceSerialLocks.close();
        await artifacts.close();
        await store.close();
      }
    } catch (error) {
      console.error('Windows Shell fixture failed', error);
      throw error;
    } finally {
      endpoint.stop(true);
      removeTemporaryDirectory(root);
    }
  },
  45000,
);
