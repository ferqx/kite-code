import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import {
  existsSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { acquireArtifactAccess } from '@kite-ai/agent/artifact-access';
import { selectProfile } from '@kite-ai/agent/profile';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import { verifyNativeRuntimeBundle } from '@kite-ai/service/native-runtime-assets';
import { privateDirectory, temporaryDirectory } from '../../../../tests/fixtures/test-filesystem';
import { userConfigurationPath } from '../../../service/test/fixtures/user-configuration-fixture';
import { buildNativeCandidate } from '../../scripts/build-native';
import {
  type NativeShellProcessIdentity,
  openNativeShellObservation,
} from '../native-shell-observation.fixture';
import { withStoppedNativeStore } from '../native-stopped-store.fixture';

test.skipIf(process.platform !== 'darwin')(
  'installed default Native creates host Shell Jobs, stops the exact full tree and cold reads original output after Main and Service faults',
  async () => {
    const root = realpathSync(temporaryDirectory('kite-native-shell-lifecycle-')),
      home = join(root, 'home'),
      moved = join(root, 'relocated'),
      prefix = join(root, 'installed'),
      workspace = join(home, 'workspace'),
      executable = join(workspace, 'tree'),
      effects = join(workspace, 'effects');
    const { installNativeBundle, uninstallNativeBundle } = await import(
      resolve(import.meta.dir, '../../../../scripts/release/native-install.ts')
    );
    privateDirectory(workspace);
    const profile = selectProfile({
      dataRoot: join(home, '.kite-code/unified-agent'),
      profile: 'default',
    });
    const observation = openNativeShellObservation(),
      trees = new Map<string, NativeShellProcessIdentity[]>(),
      processes = new Map<number, NativeShellProcessIdentity>(),
      calls: { marker: string; content: string; tools: number }[] = [],
      guiReviews: unknown[] = [],
      controlEvidence: unknown[] = [];
    const guiReviewGate = Promise.withResolvers<void>();
    let driver: Bun.Subprocess<'ignore', 'pipe', 'pipe'> | undefined,
      stdout: Promise<string> | undefined,
      stderr: Promise<string> | undefined,
      candidateRoot = '',
      guiCommand = '',
      storeId = '',
      failure: unknown,
      qualification: unknown,
      completed = false;
    const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
    const labels = ['exact', 'main', 'service'];
    const readTree = async (label: string) => {
      if (!labels.includes(label)) throw Error('unexpected_tree_label');
      const path = join(workspace, `${label}.pids`);
      await until(
        () =>
          existsSync(path) &&
          existsSync(effects) &&
          readFileSync(effects, 'utf8').includes(`${label}\n`),
      );
      const pids = readFileSync(path, 'utf8').trim().split(/\s+/).map(Number);
      expect(pids).toHaveLength(3);
      const identities = pids.map((pid) => observation.observe(pid));
      expect(identities.every((identity) => !!identity)).toBe(true);
      const actual = identities as NativeShellProcessIdentity[];
      expect(new Set(actual.map((identity) => identity.coalition)).size).toBe(1);
      expect(actual[0]!.coalition).not.toBe('0');
      expect(actual.every((identity) => identity.executable === executable)).toBe(true);
      expect(actual[2]!.parent).toBe(1);
      expect(actual[1]!.processGroup).toBe(actual[1]!.pid);
      expect(actual[2]!.processGroup).toBe(actual[1]!.processGroup);
      expect(actual[0]!.processGroup).not.toBe(actual[1]!.processGroup);
      expect(observation.coalitionCount(actual[0]!.coalition)).toBeGreaterThanOrEqual(4);
      const original = trees.get(label);
      if (original) expect(actual).toEqual(original);
      else trees.set(label, actual);
      const evidence = { stage: 'live_original_tree', label, identities: actual };
      controlEvidence.push(evidence);
      return evidence;
    };
    const provider = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      // Control observations have a 25 s bound; the fixture's HTTP server must
      // not close them at Bun's independent 10 s default idle timeout.
      idleTimeout: 30,
      async fetch(request): Promise<Response> {
        const url = new URL(request.url);
        if (url.pathname.startsWith('/control/')) {
          try {
            const operation = url.pathname.slice('/control/'.length),
              label = url.searchParams.get('label') ?? '';
            if (operation === 'count') return Response.json({ calls: calls.length });
            if (operation === 'leases') {
              const held = { outer: false, inner: false };
              for (const [name, path] of [
                ['outer', candidateRoot],
                ['inner', join(candidateRoot, 'terminal')],
              ] as const) {
                try {
                  acquireArtifactAccess({ root: path, mode: 'exclusive' }).release();
                } catch (cause) {
                  expect(String(cause)).toContain('Lock is busy');
                  held[name] = true;
                }
              }
              controlEvidence.push({ stage: 'installed_candidate_leases', ...held });
              return Response.json(held);
            }
            if (operation === 'uninstall-busy') {
              const active = readFileSync(join(prefix, 'active'), 'utf8');
              expect(() => uninstallNativeBundle(prefix)).toThrow('Lock is busy');
              expect(readFileSync(join(prefix, 'active'), 'utf8')).toBe(active);
              expect(existsSync(candidateRoot)).toBe(true);
              const evidence = { stage: 'installed_uninstall_busy', active };
              controlEvidence.push(evidence);
              return Response.json(evidence);
            }
            if (operation === 'tree') return Response.json(await readTree(label));
            if (operation === 'flush') {
              const stream = url.searchParams.get('stream'),
                bytes = Number(url.searchParams.get('bytes'));
              expect(labels.includes(label) && ['stdout', 'stderr'].includes(stream!)).toBe(true);
              expect(Number.isSafeInteger(bytes) && bytes > 0 && bytes <= 198000).toBe(true);
              await until(async () => {
                const store = await openSqliteStore({
                  dataRoot: profile.dataRoot,
                  profile: profile.profile,
                  mode: 'readonly',
                });
                try {
                  const execution = (await store.listExecutions('native-shell')).find(
                    (entry) =>
                      entry.definitionId === 'shell.command' &&
                      (entry.input as { command?: string }).command?.endsWith(
                        `${quote(label)} ${quote(provider.url.port)}`,
                      ),
                  );
                  if (!execution) return false;
                  let afterSeq = '0',
                    upperSeq: string | undefined,
                    savedBytes = 0;
                  for (;;) {
                    const output = await store.listExecutionOutput({
                      executionId: execution.id,
                      afterSeq,
                      limit: 200,
                      ...(upperSeq ? { upperSeq } : {}),
                    });
                    upperSeq ??= output.highWaterSeq;
                    savedBytes += output.items
                      .filter((item) => item.stream === stream)
                      .reduce((total, item) => total + Buffer.byteLength(item.content), 0);
                    afterSeq = String(
                      output.items.reduce(
                        (maximum, item) =>
                          BigInt(item.throughSeq) > maximum ? BigInt(item.throughSeq) : maximum,
                        BigInt(afterSeq),
                      ),
                    );
                    if (savedBytes >= bytes) return true;
                    if (afterSeq === upperSeq) return false;
                    if (!output.items.length) throw Error('native_shell_flush_output_incomplete');
                  }
                } finally {
                  await store.close();
                }
              });
              return Response.json({ saved: true, label, stream, bytes });
            }
            if (operation === 'process') {
              const pid = Number(url.searchParams.get('pid'));
              const identity = observation.observe(pid);
              expect(identity).toBeDefined();
              expect(identity!.executable.startsWith(`${candidateRoot}/`)).toBe(true);
              processes.set(pid, identity!);
              return Response.json(identity);
            }
            if (operation === 'signal') {
              const identity = processes.get(Number(url.searchParams.get('pid')));
              expect(identity).toBeDefined();
              observation.signal(identity!, 9);
              return Response.json({ signalled: identity });
            }
            if (operation === 'absent') {
              const identities = trees.get(label);
              expect(identities).toBeDefined();
              await until(() => identities!.every((identity) => !observation.present(identity)));
              const coalition = identities![0]!.coalition;
              await until(() => {
                const count = observation.coalitionCount(coalition);
                return count === 'absent' || count === 0;
              });
              const evidence = {
                stage: 'original_tree_absent',
                label,
                identities,
                coalition,
                taskCount: observation.coalitionCount(coalition),
                observations: observation.diagnostics(),
              };
              controlEvidence.push(evidence);
              return Response.json(evidence);
            }
            if (operation === 'process-absent') {
              const identity = processes.get(Number(url.searchParams.get('pid')));
              expect(identity).toBeDefined();
              await until(() => !observation.present(identity!));
              return Response.json({ absent: identity });
            }
            if (operation === 'snapshot') {
              const sessionId =
                url.searchParams.get('session') === 'gui-shell' ? 'gui-shell' : 'native-shell';
              return Response.json(
                await (url.searchParams.get('cold') === '1'
                  ? withStoppedNativeStore(profile, (selected) => snapshot(selected, sessionId))
                  : snapshot(profile, sessionId)),
              );
            }
            if (operation === 'release-gui-review') {
              expect(guiReviews).toHaveLength(1);
              guiReviewGate.resolve();
              return Response.json({ released: true });
            }
            return new Response('unknown_control', { status: 404 });
          } catch (cause) {
            return Response.json({ error: String(cause) }, { status: 500 });
          }
        }
        const body = (await request.json()) as {
          messages: { role: string; content: unknown }[];
          tools?: { function: { name: string } }[];
        };
        const frame = (value: unknown, finish: string | null) =>
          `data: ${JSON.stringify({ id: 'fixed', object: 'chat.completion.chunk', model: 'fixed', choices: [{ index: 0, delta: value, finish_reason: finish }] })}\n\n`;
        const respond = (value: unknown, finish: 'stop' | 'tool_calls') =>
          new Response(`${frame(value, null)}${frame({}, finish)}data: [DONE]\n\n`, {
            headers: { 'content-type': 'text/event-stream' },
          });
        let review: { purpose?: string } | undefined;
        try {
          review = JSON.parse(
            String(body.messages.filter(({ role }) => role === 'user').at(-1)?.content),
          );
        } catch {}
        if (review?.purpose === 'shell_risk') {
          guiReviews.push(review);
          expect(body.tools ?? []).toEqual([]);
          expect(review).toMatchObject({
            operation: {
              kind: 'job',
              definitionId: 'shell.command',
              input: { command: guiCommand, gui: true },
            },
            material: {
              command: guiCommand,
              scope: {
                filesystem: 'full_access',
                network: 'internet',
                macosGui: {
                  session: 'Aqua',
                  runsAs: 'current_user',
                  kiteSeatbelt: false,
                  systemLaunchedApplicationsMayOutliveJob: true,
                },
              },
            },
          });
          await guiReviewGate.promise;
          return respond(
            {
              content: JSON.stringify({
                risk: 'ordinary',
                authorization: 'high',
                scopeMatch: 'matched',
                reason: 'Local Electron fixture.',
              }),
            },
            'stop',
          );
        }
        const prompts = ['HOST FIRST', 'New task: HOST SERVICE', 'HOST GUI', 'HOST GUI MANUAL'];
        const latest = [...body.messages]
            .reverse()
            .find(
              (message) => message.role === 'user' && prompts.includes(String(message.content)),
            ),
          content =
            typeof latest?.content === 'string' ? latest.content : JSON.stringify(latest?.content),
          start = body.messages.lastIndexOf(latest!),
          receipts = body.messages.slice(start + 1).filter((message) => message.role === 'tool');
        if (!prompts.includes(content))
          return new Response('unexpected_model_input', { status: 500 });
        // Preserve the complete human instruction while keeping protocol call IDs stable.
        const gui = content.startsWith('HOST GUI');
        const marker = gui
          ? content.replaceAll(' ', '_')
          : content === 'HOST FIRST'
            ? 'HOST_FIRST'
            : 'HOST_SERVICE';
        const requested = gui ? ['gui'] : marker === 'HOST_FIRST' ? ['exact', 'main'] : ['service'];
        calls.push({ marker, content, tools: receipts.length });
        if (receipts.length) {
          expect(receipts).toHaveLength(requested.length);
          const sessions = receipts.map(({ content }) => {
            const receipt = JSON.parse(String(content));
            if (gui) {
              expect(receipt).toMatchObject({ terminal: true, status: 'succeeded', exit_code: 0 });
              expect(receipt.output).toContain('GUI_READY sandboxed=true');
            } else expect(receipt.terminal).toBe(false);
            expect(Number.isSafeInteger(receipt.session_id)).toBe(true);
            return receipt.session_id;
          });
          expect(new Set(sessions).size).toBe(requested.length);
        } else {
          expect(body.tools?.some(({ function: tool }) => tool.name === 'exec_command')).toBe(true);
        }
        const delta = receipts.length
          ? { content: `${marker}_DONE` }
          : {
              tool_calls: requested.map((label, index) => ({
                index,
                id: `${marker}-${label}`,
                type: 'function',
                function: {
                  name: 'exec_command',
                  arguments: JSON.stringify(
                    gui
                      ? {
                          cmd: guiCommand,
                          gui: 'Electron',
                          description: '运行会话渲染性能测试',
                          filesystem: 'full_access',
                          network: 'internet',
                          wait_ms: 30000,
                        }
                      : {
                          cmd: `${quote(executable)} ${quote(join(workspace, `${label}.pids`))} ${quote(effects)} ${quote(label)} ${quote(provider.url.port)}`,
                          wait_ms: 0,
                          network: 'internet',
                        },
                  ),
                },
              })),
            };
        return respond(delta, receipts.length ? 'stop' : 'tool_calls');
      },
    });
    try {
      const compiler = Bun.spawn(
        [
          '/usr/bin/clang',
          '-Wall',
          '-Wextra',
          '-Werror',
          resolve(import.meta.dir, '../native-shell-tree.fixture.c'),
          '-o',
          executable,
        ],
        { stdout: 'pipe', stderr: 'pipe' },
      );
      const compilerError = await new Response(compiler.stderr).text();
      await new Response(compiler.stdout).text();
      expect(await compiler.exited, compilerError).toBe(0);
      const { buildTerminalBundle, installedElectronDist } = await import(
        resolve(import.meta.dir, '../../../../scripts/release/terminal-bundle.ts')
      );
      const electronDist = installedElectronDist(resolve(import.meta.dir, '../../../..'));
      const terminal = await buildTerminalBundle({
        desktopOnly: true,
        destination: join(root, 'terminal-build'),
        electronDist,
      });
      const built = await buildNativeCandidate({
        testDiagnostics: true,
        terminalRoot: terminal.root,
        electronDist,
        outdir: join(root, 'source'),
      });
      renameSync(join(root, 'source'), moved);
      rmSync(terminal.root, { recursive: true, force: true });
      expect(existsSync(join(root, 'source'))).toBe(false);
      expect(existsSync(terminal.root)).toBe(false);
      expect(verifyNativeRuntimeBundle(moved).digest).toBe(built.digest);
      const installed = installNativeBundle({ bundleRoot: moved, prefix });
      candidateRoot = installed.releaseRoot;
      const candidate = verifyNativeRuntimeBundle(candidateRoot);
      const main = join(workspace, 'gui-probe.cjs');
      const preload = join(workspace, 'gui-preload.cjs');
      writeFileSync(
        preload,
        'require("electron").contextBridge.exposeInMainWorld("probeSandboxed", process.sandboxed);',
      );
      writeFileSync(
        main,
        `
        const { app, BrowserWindow } = require('electron');
        app.whenReady().then(async () => {
          const window = new BrowserWindow({ webPreferences: { sandbox: true, preload: ${JSON.stringify(preload)} } });
          await window.loadURL('data:text/html,<title>Kite GUI test</title>');
          const sandboxed = await window.webContents.executeJavaScript('window.probeSandboxed');
          if (sandboxed !== true || app.commandLine.hasSwitch('no-sandbox')) throw Error('renderer_sandbox_missing');
          console.log('GUI_READY sandboxed=' + sandboxed);
          app.quit();
        }).catch(error => { console.error(error); app.exit(1); });
      `,
      );
      guiCommand = `exec ${quote(join(candidate.root, candidate.manifest.entries.electron))} ${quote(main)} --user-data-dir=${quote(join(workspace, 'gui-profile'))}`;
      expect(candidate.digest).toBe(built.digest);
      expect(installed.candidateId).toBe(candidate.digest);
      expect(readFileSync(join(prefix, 'active'), 'utf8')).toBe(`${candidate.digest}\n\n`);
      rmSync(moved, { recursive: true, force: true });
      expect(existsSync(moved)).toBe(false);
      const store = await openSqliteStore({ dataRoot: profile.dataRoot, profile: profile.profile });
      try {
        storeId = (await store.getMetadata()).storeId;
        await store.createWorkspace({
          expectedStoreId: storeId,
          id: 'w',
          name: 'Host Shell',
          rootUri: pathToFileURL(workspace).href,
        });
        await store.createSession({
          expectedStoreId: storeId,
          subjectId: 'local-user',
          commandId: 'create-shell',
          sessionId: 'native-shell',
          workspaceId: 'w',
          title: 'Default Host Shell',
        });
        await store.createSession({
          expectedStoreId: storeId,
          subjectId: 'local-user',
          commandId: 'create-gui-shell',
          sessionId: 'gui-shell',
          workspaceId: 'w',
          title: 'GUI Host Shell',
        });
      } finally {
        await store.close();
      }
      writeFileSync(
        userConfigurationPath(home),
        JSON.stringify({
          modelId: 'fixed',
          models: [
            {
              id: 'fixed',
              provider: 'compatible',
              model: 'fixed',
              baseURL: `${provider.url.href}v1`,
            },
          ],
          tools: [{ id: 'shell.execute', definitionVersion: '1' }],
        }),
        { mode: 0o600 },
      );
      writeFileSync(
        join(root, 'candidate-evidence.json'),
        JSON.stringify({
          nativeDigest: candidate.digest,
          terminalDigest: candidate.terminal.digest,
          sourceFree: true,
          productionDefaultService: true,
          productionDefaultShell: true,
          productionDefaultNetwork: true,
          installedLauncher: join(prefix, 'bin/kite-desktop'),
          installedCandidateRoot: candidateRoot,
          storeId,
          producer:
            'workspace program via the Native Full selection and exec_command with zero wait',
        }),
      );
      const fixture = join(root, 'driver.ts');
      writeFileSync(
        fixture,
        readFileSync(
          resolve(import.meta.dir, '../native-shell-lifecycle-electron.fixture.ts'),
          'utf8',
        )
          .replace(
            "'../../../tests/fixtures/loopback-model-environment'",
            JSON.stringify(
              resolve(import.meta.dir, '../../../../tests/fixtures/loopback-model-environment.ts'),
            ),
          )
          .replace(
            "'./native-root-page.fixture'",
            JSON.stringify(resolve(import.meta.dir, '../native-root-page.fixture.ts')),
          )
          .replace(
            "'./native-model-selection.fixture'",
            JSON.stringify(resolve(import.meta.dir, '../native-model-selection.fixture.ts')),
          )
          .replace(
            "'../../../tests/fixtures/unified-agent/native-service-process'",
            JSON.stringify(
              resolve(
                import.meta.dir,
                '../../../../tests/fixtures/unified-agent/native-service-process.ts',
              ),
            ),
          )
          .replace(
            "import { _electron } from 'playwright';",
            `import {createRequire} from 'node:module';const {_electron}=createRequire(${JSON.stringify(resolve(import.meta.dir, '../../package.json'))})('playwright');`,
          ),
      );
      expect(
        (
          await Bun.build({
            entrypoints: [fixture],
            target: 'node',
            format: 'esm',
            packages: 'external',
            outdir: root,
            naming: 'driver.js',
          })
        ).success,
      ).toBe(true);
      driver = Bun.spawn(
        [
          realpathSync(Bun.which('node')!),
          join(root, 'driver.js'),
          candidateRoot,
          home,
          storeId,
          provider.url.href.replace(/\/$/, ''),
          join(prefix, 'bin/kite-desktop'),
          join(candidate.root, candidate.manifest.entries.electron),
          join(candidate.terminal.root, candidate.terminal.manifest.entries.service),
        ],
        {
          cwd: home,
          env: { HOME: home, PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' },
          stdin: 'ignore',
          stdout: 'pipe',
          stderr: 'pipe',
        },
      );
      stdout = new Response(driver.stdout).text();
      stderr = new Response(driver.stderr).text();
      const timer = setTimeout(() => driver!.kill('SIGKILL'), 170000);
      try {
        const code = await driver.exited;
        writeFileSync(join(root, 'driver.stdout.log'), await stdout);
        writeFileSync(join(root, 'driver.stderr.log'), await stderr);
        console.log(await stdout);
        if (code) console.error({ root, stderr: (await stderr).slice(0, 4000) });
        expect(code).toBe(0);
      } finally {
        clearTimeout(timer);
      }
      const report = JSON.parse(readFileSync(join(home, 'shell-lifecycle-report.json'), 'utf8'));
      expect(report.storeId).toBe(storeId);
      expect(report.jobs).toHaveLength(3);
      expect(report.servicePids).toHaveLength(3);
      expect(
        report.coldPhysical.every(
          (row: { method: string; path: string }) =>
            row.method === 'GET' ||
            (row.method === 'POST' && row.path === '/v1/sessions/native-shell/reconcile'),
        ),
      ).toBe(true);
      expect(readFileSync(effects, 'utf8').trim().split('\n').sort()).toEqual(labels.sort());
      expect(calls).toHaveLength(8);
      expect(guiReviews).toHaveLength(1);
      expect(calls.map(({ marker, content }) => ({ marker, content }))).toEqual([
        { marker: 'HOST_GUI', content: 'HOST GUI' },
        { marker: 'HOST_GUI', content: 'HOST GUI' },
        { marker: 'HOST_GUI_MANUAL', content: 'HOST GUI MANUAL' },
        { marker: 'HOST_GUI_MANUAL', content: 'HOST GUI MANUAL' },
        { marker: 'HOST_FIRST', content: 'HOST FIRST' },
        { marker: 'HOST_FIRST', content: 'HOST FIRST' },
        { marker: 'HOST_SERVICE', content: 'New task: HOST SERVICE' },
        { marker: 'HOST_SERVICE', content: 'New task: HOST SERVICE' },
      ]);
      expect(trees.size).toBe(3);
      expect(
        controlEvidence.filter(
          (row) => (row as { stage: string }).stage === 'original_tree_absent',
        ),
      ).toHaveLength(3);
      const cold = await withStoppedNativeStore(profile, snapshot);
      expect(cold).toEqual(report.finalSnapshot);
      expect(cold.storeId).toBe(storeId);
      const coldGui = await withStoppedNativeStore(profile, (selected) =>
        snapshot(selected, 'gui-shell'),
      );
      const graphicalJobs = coldGui.executions.filter(
        (row) => row.definitionId === 'shell.command',
      );
      const guiJob = graphicalJobs.find(
        (row) => row.authorization?.check?.decision === 'approve_once',
      );
      const manualGuiJob = graphicalJobs.find(
        (row) => row.authorization?.human?.optionId === 'once',
      );
      expect(coldGui.jobs).toHaveLength(2);
      expect(guiJob).toMatchObject({
        status: 'succeeded',
        authorization: { dispatched: true, check: { decision: 'approve_once' } },
      });
      expect(guiJob?.authorization?.human).toBeUndefined();
      expect(manualGuiJob).toMatchObject({
        status: 'succeeded',
        authorization: { dispatched: true, human: { decision: 'approve', optionId: 'once' } },
        result: {
          details: {
            processTreeStopped: true,
            ownedProcesses: { coalition: { registrationRemoved: true } },
          },
        },
      });
      expect([...processes.values()].every((identity) => !observation.present(identity))).toBe(
        true,
      );
      for (const path of [candidateRoot, candidate.terminal.root])
        acquireArtifactAccess({ root: path, mode: 'exclusive' }).release();
      const preservedPaths = [
        profile.databasePath,
        join(profile.profilePath, 'desktop-private/data.sqlite'),
        userConfigurationPath(home),
      ];
      const preserved = () =>
        preservedPaths.map((path) => ({
          path,
          inode: statSync(path).ino,
          sha256: createHash('sha256').update(readFileSync(path)).digest('hex'),
        }));
      const beforeUninstall = preserved();
      uninstallNativeBundle(prefix);
      expect(existsSync(prefix)).toBe(false);
      expect(preserved()).toEqual(beforeUninstall);
      qualification = {
        status: 'passed',
        report,
        controlEvidence,
        calls,
        installation: { ...installed, uninstalled: true, preserved: beforeUninstall },
      };
      completed = true;
    } catch (cause) {
      failure = cause;
    } finally {
      if (driver && driver.exitCode === null) {
        driver.kill('SIGKILL');
        await driver.exited;
      }
      if (stdout) writeFileSync(join(root, 'driver.stdout.log'), await stdout);
      if (stderr) writeFileSync(join(root, 'driver.stderr.log'), await stderr);
      // These paths belong exclusively to this installed candidate/workspace. Each
      // signal is kernel-matched to the observed original PID version.
      const cleanupFailures: unknown[] = [];
      let remaining: ReturnType<typeof observation.owned> | undefined;
      try {
        const owned = observation.owned([executable], candidateRoot ? [candidateRoot] : []);
        for (const identity of owned.identities) observation.signal(identity, 9);
        remaining = owned;
        await until(() => {
          remaining = observation.owned([executable], candidateRoot ? [candidateRoot] : []);
          return remaining.identities.length === 0 && remaining.unconfirmed.length === 0;
        });
        expect([...processes.values()].every((identity) => !observation.present(identity))).toBe(
          true,
        );
        writeFileSync(
          join(root, 'owned-cleanup.json'),
          JSON.stringify({
            remaining: remaining.identities,
            unconfirmed: remaining.unconfirmed,
            forced: owned.identities,
            confirmed: true,
            observations: observation.diagnostics(),
          }),
        );
        if (completed) expect(owned.identities).toHaveLength(0);
      } catch (cause) {
        cleanupFailures.push(cause);
        writeFileSync(
          join(root, 'owned-cleanup.json'),
          JSON.stringify({
            confirmed: false,
            cause: String(cause),
            remaining: remaining?.identities,
            unconfirmed: remaining?.unconfirmed,
            observations: observation.diagnostics(),
          }),
        );
      }
      provider.stop(true);
      for (const path of [candidateRoot, join(candidateRoot, 'terminal')].filter(
        (path) => candidateRoot && existsSync(path),
      )) {
        try {
          acquireArtifactAccess({ root: path, mode: 'exclusive' }).release();
        } catch (cause) {
          cleanupFailures.push(cause);
        }
      }
      observation.close();
      if (cleanupFailures.length)
        failure = new AggregateError(
          [failure, ...cleanupFailures].filter(Boolean),
          `Native Shell cleanup unconfirmed:${root}`,
        );
      if (completed && !failure) {
        writeFileSync(join(root, 'qualification.json'), JSON.stringify(qualification));
        console.log(
          JSON.stringify({
            stage: 'native_default_shell_qualified',
            root,
            storeId,
            providerCalls: calls.length,
          }),
        );
      } else
        writeFileSync(
          join(root, 'qualification.json'),
          JSON.stringify({ status: 'failed', cause: String(failure), controlEvidence, calls }),
        );
    }
    if (failure) throw failure;
  },
  240000,
);

async function until(read: () => boolean | Promise<boolean>) {
  const deadline = Date.now() + 25000;
  while (!(await read())) {
    if (Date.now() >= deadline) throw Error('native_shell_observation_timeout');
    await Bun.sleep(25);
  }
}

async function snapshot(profile: ReturnType<typeof selectProfile>, sessionId = 'native-shell') {
  const store = await openSqliteStore({
    dataRoot: profile.dataRoot,
    profile: profile.profile,
    mode: 'readonly',
  });
  try {
    const metadata = await store.getMetadata(),
      view = await store.getView(sessionId),
      executions = await store.listExecutions(sessionId);
    const jobs = await Promise.all(
      executions
        .filter((execution) => execution.definitionId === 'shell.command')
        .map(async (execution) => {
          let afterSeq = '0',
            highWaterSeq: string | undefined;
          const items: Awaited<ReturnType<typeof store.listExecutionOutput>>['items'] = [];
          for (;;) {
            const page = await store.listExecutionOutput({
              executionId: execution.id,
              afterSeq,
              limit: 200,
              ...(highWaterSeq ? { upperSeq: highWaterSeq } : {}),
            });
            highWaterSeq ??= page.highWaterSeq;
            items.push(...page.items);
            afterSeq = String(
              page.items.reduce(
                (maximum, item) =>
                  BigInt(item.throughSeq) > maximum ? BigInt(item.throughSeq) : maximum,
                BigInt(afterSeq),
              ),
            );
            if (afterSeq === highWaterSeq)
              return { executionId: execution.id, highWaterSeq, items };
            if (!page.items.length) throw Error('native_shell_output_incomplete');
          }
        }),
    );
    return {
      storeId: metadata.storeId,
      cursor: metadata.lastChangeCursor,
      runs: view.runs,
      executions,
      jobs,
    };
  } finally {
    await store.close();
  }
}
