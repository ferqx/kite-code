import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { acquireArtifactAccess } from '@kite-ai/agent/artifact-access';
import { selectProfile } from '@kite-ai/agent/profile';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import { verifyNativeRuntimeBundle } from '@kite-ai/service/native-runtime-assets';
import { sessionTitleInstructions } from '../../../../packages/agent/src/business/session-title/title';
import { fixtureReviewRequest } from '../../../../tests/fixtures/authorization-review-request';
import { privateDirectory, temporaryDirectory } from '../../../../tests/fixtures/test-filesystem';
import { userConfigurationPath } from '../../../service/test/fixtures/user-configuration-fixture';
import { buildNativeCandidate } from '../../scripts/build-native';
import { withStoppedNativeStore } from '../native-stopped-store.fixture';

test.skipIf(process.platform !== 'darwin')(
  'real embedded Native candidate relocates without checkout/assets fallback, asks independently, protects both roots through Main kill and owned child terminal',
  async () => {
    const began = performance.now();
    const observe = (phase: string, code?: number | null) =>
      console.log(
        JSON.stringify({
          stage: 'native_bundle_parent',
          phase,
          elapsedMs: Math.round(performance.now() - began),
          ...(code === undefined ? {} : { code }),
        }),
      );
    observe('begin');
    const root = realpathSync(temporaryDirectory('kite-native-bundle-')),
      home = join(root, 'home');
    privateDirectory(home);
    writeFileSync(
      join(root, 'clipboard-guard.jxa'),
      readFileSync(resolve(import.meta.dir, '../native-clipboard-guard.fixture.jxa')),
    );
    const profile = selectProfile({
        dataRoot: join(home, '.kite-code/unified-agent'),
        profile: 'default',
      }),
      workspace = join(home, 'workspace');
    mkdirSync(workspace);
    mkdirSync(join(workspace, 'missing-tool-target.txt'));
    const externalImage = join(home, '下载 样本.jpg');
    writeFileSync(
      externalImage,
      Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAwAAAAICAIAAABChommAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAEUlEQVQYlWMwaDhCEDGMKgIAdFiLgYhdPEUAAAAASUVORK5CYII=',
        'base64',
      ),
    );
    let provider: ReturnType<typeof Bun.serve> | undefined,
      driver: Bun.Subprocess<'ignore', 'pipe', 'pipe'> | undefined;
    let requests = 0;
    let titleCalls = 0;
    let authorizationReviewCalls = 0;
    let fileReview: { executionId: string; sessionId: string; runId: string } | undefined;
    let physicalRequests = 0;
    try {
      const store = await openSqliteStore({ dataRoot: profile.dataRoot, profile: profile.profile }),
        storeId = (await store.getMetadata()).storeId;
      await store.createWorkspace({
        expectedStoreId: storeId,
        id: 'w',
        name: 'Native bundled',
        rootUri: pathToFileURL(workspace).href,
      });
      await store.createSession({
        expectedStoreId: storeId,
        subjectId: 'local-user',
        commandId: 'create-s',
        sessionId: 's',
        workspaceId: 'w',
        title: 'Native bundled',
      });
      await store.close();
      const releaseModule = resolve(
        import.meta.dir,
        '../../../../scripts/release/terminal-bundle.ts',
      );
      const { buildTerminalBundle, installedElectronDist } = await import(releaseModule);
      const electronDist = installedElectronDist(resolve(import.meta.dir, '../../../..'));
      observe('terminal_build_begin');
      const terminal = await buildTerminalBundle({
        destination: join(root, 'terminal-build'),
        electronDist,
      });
      observe('terminal_build_end');
      const source = join(root, 'source-candidate');
      console.log('native_bundle_stage: build');
      observe('native_build_begin');
      const built = await buildNativeCandidate({
        testDiagnostics: true,
        terminalRoot: terminal.root,
        electronDist,
        outdir: source,
      });
      observe('native_build_end');
      const moved = join(root, 'relocated');
      renameSync(source, moved);
      rmSync(terminal.root, { recursive: true, force: true });
      observe('relocated_verify_begin');
      const candidate = verifyNativeRuntimeBundle(moved);
      expect(candidate.digest).toBe(built.digest);
      expect(candidate.terminal.manifest.electronRuntime).toBeDefined();
      observe('relocated_verify_end');
      expect(readFileSync(join(moved, '.use-terminal.lock')).length).toBe(0);
      provider = Bun.serve({
        hostname: '127.0.0.1',
        port: 0,
        async fetch(request) {
          const path = new URL(request.url).pathname;
          if (path === '/count') return new Response(String(requests));
          if (path === '/locks') {
            const state: { outer: boolean; inner: boolean } = { outer: false, inner: false };
            for (const [name, path] of [
              ['outer', moved],
              ['inner', join(moved, 'terminal')],
            ] as const) {
              try {
                const lease = acquireArtifactAccess({ root: path, mode: 'exclusive' });
                lease.release();
              } catch {
                state[name] = true;
              }
            }
            return Response.json(state);
          }
          const body = (await request.json()) as {
            tools?: unknown[];
            messages: { role: string; content?: unknown }[];
          };
          physicalRequests++;
          if (
            body.messages.some(
              (message) =>
                message.role === 'system' && message.content === sessionTitleInstructions,
            )
          ) {
            titleCalls++;
            expect(titleCalls).toBe(1);
            expect(body.tools ?? []).toEqual([]);
            const users = body.messages.filter((message) => message.role === 'user');
            console.log('native_title_request', JSON.stringify(users));
            expect(users).toEqual([{ role: 'user', content: 'write one real bundled file' }]);
            const frame = (delta: unknown, finishReason: string | null) =>
              `data: ${JSON.stringify({ id: 'native-title', object: 'chat.completion.chunk', model: 'fixed', choices: [{ index: 0, delta, finish_reason: finishReason }] })}\n\n`;
            return new Response(
              `${frame({ content: 'File write' }, null)}${frame({}, 'stop')}data: [DONE]\n\n`,
              { headers: { 'content-type': 'text/event-stream' } },
            );
          }

          const reviews = body.messages.flatMap((message) => {
            if (message.role !== 'user' || typeof message.content !== 'string') return [];
            try {
              const value = fixtureReviewRequest(message.content);
              return ['shell_risk', 'authorization_check'].includes(value?.purpose) ? [value] : [];
            } catch {
              return [];
            }
          });
          if (reviews.length) {
            expect(reviews).toHaveLength(1);
            expect(body.tools ?? []).toEqual([]);
            const [review] = reviews;
            let answer: { risk: string; reason: string } | { decision: string; reason: string };
            if (review.purpose === 'shell_risk') {
              expect(review.operation).toMatchObject({
                definitionId: 'shell.execute',
                definitionVersion: '1',
                input: {
                  command: "printf '%s' 'bundle approval probe'",
                  filesystem: 'workspace_write',
                  network: 'none',
                },
              });
              answer = {
                risk: 'high',
                reason: 'This Shell probe requires independent human approval.',
              };
            } else {
              expect(fileReview).toBeUndefined();
              const { executionId, sessionId, runId } = review.target;
              expect(review.target).toMatchObject({
                definitionId: 'files.write',
                definitionVersion: '3',
                input: { path: 'bundled.txt', content: 'actual bundled bytes\r\n' },
              });
              expect(review.policy.appliesToExecutionId).toBe(executionId);
              expect(review.requireApproval).toBe(false);
              if (review.markdown) {
                expect(review.actor).toMatchObject({
                  participant: 'root',
                  sessionId,
                  runId,
                  rootSessionId: sessionId,
                });
                expect(review.markdown).toContain('> write one real bundled file');
              } else {
                expect(review.authorizationContext).toMatchObject({
                  availability: 'available',
                  actor: { participant: 'root', sessionId, runId, rootSessionId: sessionId },
                  taskInputs: [
                    expect.objectContaining({
                      source: 'user',
                      sessionId,
                      runId,
                      content: 'write one real bundled file',
                    }),
                  ],
                });
              }
              fileReview = { executionId, sessionId, runId };
              answer = {
                decision: 'approve_once',
                reason: 'The original input authorizes this exact workspace file write.',
              };
            }
            authorizationReviewCalls++;
            const frame = (delta: unknown, finishReason: string | null) =>
              `data: ${JSON.stringify({ id: `native-review-${authorizationReviewCalls}`, object: 'chat.completion.chunk', model: 'fixed', choices: [{ index: 0, delta, finish_reason: finishReason }] })}\n\n`;
            return new Response(
              frame({ content: JSON.stringify(answer) }, null) +
                frame({}, 'stop') +
                'data: [DONE]\n\n',
              { headers: { 'content-type': 'text/event-stream' } },
            );
          }
          requests++;
          const probe = requests === 1;
          const call = requests === 2;
          const read = requests === 3;
          const sample = [
            [100, 40],
            [200, 160],
            [100, 0],
            [100, 0],
          ][requests - 1]!;
          const frame = (delta: unknown, finishReason: string | null) =>
            `data: ${JSON.stringify({ id: `native-${requests}`, object: 'chat.completion.chunk', model: 'fixed', choices: [{ index: 0, delta, finish_reason: finishReason }], ...(finishReason ? { usage: { prompt_tokens: sample[0], completion_tokens: 4, total_tokens: sample[0]! + 4, prompt_tokens_details: { cached_tokens: sample[1] } } } : {}) })}\n\n`;
          return new Response(
            frame(
              probe
                ? {
                    tool_calls: [
                      {
                        index: 0,
                        id: 'bundled-permission-probe',
                        type: 'function',
                        function: {
                          name: 'exec_command',
                          arguments: JSON.stringify({
                            cmd: "printf '%s' 'bundle approval probe'",
                            filesystem: 'workspace_write',
                            network: 'none',
                          }),
                        },
                      },
                    ],
                  }
                : call
                  ? {
                      tool_calls: [
                        {
                          index: 0,
                          id: 'bundled-write',
                          type: 'function',
                          function: {
                            name: 'write_file',
                            arguments: JSON.stringify({
                              path: 'bundled.txt',
                              content: 'actual bundled bytes\r\n',
                            }),
                          },
                        },
                      ],
                    }
                  : read
                    ? {
                        tool_calls: [
                          {
                            index: 0,
                            id: 'bundled-failed-read',
                            type: 'function',
                            function: {
                              name: 'read_file',
                              arguments: JSON.stringify({
                                path: 'missing-tool-target.txt',
                              }),
                            },
                          },
                        ],
                      }
                    : {
                        content:
                          'bundled complete\n\n[查看文件](bundled.txt) [查看缺失文件](missing.txt) ' +
                          '[查看项目外图片](<' +
                          externalImage +
                          '>)',
                      },
              null,
            ) +
              frame({}, probe || call || read ? 'tool_calls' : 'stop') +
              'data: [DONE]\n\n',
            { headers: { 'content-type': 'text/event-stream' } },
          );
        },
      });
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
          tools: [
            { id: 'files.write', definitionVersion: '3' },
            { id: 'files.read', definitionVersion: '5' },
            { id: 'shell.execute', definitionVersion: '1' },
          ],
        }),
      );
      privateDirectory(join(home, 'old-user-data'));
      writeFileSync(join(home, 'old-user-data/old-database'), 'must remain independent');
      writeFileSync(
        join(root, 'prompt-editor-text.fixture.ts'),
        readFileSync(resolve(import.meta.dir, '../prompt-editor-text.fixture.ts')),
      );
      const fixture = join(root, 'driver.ts');
      writeFileSync(
        fixture,
        readFileSync(resolve(import.meta.dir, '../native-bundle-electron.fixture.ts'), 'utf8')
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
            "'../../../tests/fixtures/unified-agent/native-service-process'",
            JSON.stringify(
              resolve(
                import.meta.dir,
                '../../../../tests/fixtures/unified-agent/native-service-process.ts',
              ),
            ),
          )
          .replace(
            "'./native-model-selection.fixture'",
            JSON.stringify(resolve(import.meta.dir, '../native-model-selection.fixture.ts')),
          )
          .replace(
            "'./native-settings-page.fixture'",
            JSON.stringify(resolve(import.meta.dir, '../native-settings-page.fixture.ts')),
          )
          .replace(
            "import { _electron } from 'playwright';",
            `import {createRequire} from 'node:module';const {_electron}=createRequire(${JSON.stringify(resolve(import.meta.dir, '../../package.json'))})('playwright');`,
          ),
      );
      observe('primary_driver_build_begin');
      const result = await Bun.build({
        entrypoints: [fixture],
        target: 'node',
        format: 'esm',
        packages: 'external',
        outdir: root,
        naming: 'driver.js',
      });
      observe('primary_driver_build_end');
      expect(result.success).toBe(true);
      console.log('native_bundle_stage: relocated launch');
      observe('primary_spawn_begin');
      driver = Bun.spawn(
        [
          realpathSync(Bun.which('node')!),
          join(root, 'driver.js'),
          moved,
          home,
          provider.url.href.replace(/\/$/, ''),
          storeId,
          join(candidate.root, candidate.manifest.entries.electron),
          join(candidate.terminal.root, candidate.terminal.manifest.entries.service),
        ],
        {
          cwd: home,
          env: { HOME: home, PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' },
          stdout: 'pipe',
          stderr: 'pipe',
          stdin: 'ignore',
        },
      );
      observe('primary_spawn_end');
      void driver.exited
        .then((code) => observe('primary_exited', code))
        .catch(() => observe('primary_exit_error'));
      const out = new Response(driver.stdout).text().then((value) => {
          observe('primary_stdout_eof');
          return value;
        }),
        err = new Response(driver.stderr).text().then((value) => {
          for (const line of value.split('\n'))
            if (line.startsWith('native_permission_attempt ')) console.error(line);
          observe('primary_stderr_eof');
          return value;
        }),
        timer = setTimeout(() => {
          observe('primary_timer_fired');
          driver!.kill('SIGKILL');
        }, 45000);
      try {
        const code = await driver.exited,
          stdout = await out,
          stderr = await err;
        if (code) console.error({ stdout, stderr });
        else console.log(stdout);
        expect(code).toBe(0);
      } finally {
        clearTimeout(timer);
      }
      expect(titleCalls).toBe(1);
      await withStoppedNativeStore(profile, async (coldProfile) => {
        const cold = await openSqliteStore({
          dataRoot: coldProfile.dataRoot,
          profile: coldProfile.profile,
          mode: 'readonly',
        });
        try {
          const titleSession = (await cold.listSessions()).find(
            (row) => row.parentSessionId === null && row.id !== 's',
          )!;
          expect(titleSession.title).toBe('File write');
          const titleExecutions = await cold.listExecutions(titleSession.id);
          const write = titleExecutions.find((row) => row.callId === 'bundled-write');
          const check = write?.authorization?.check;
          if (!write?.runId || !check) throw Error('original_file_write_review_unavailable');
          expect(write).toMatchObject({
            kind: 'tool',
            definitionId: 'files.write',
            sessionId: titleSession.id,
            status: 'succeeded',
            authorization: {
              dispatched: true,
              check: { status: 'succeeded', decision: 'approve_once', requireApproval: false },
            },
          });
          expect(fileReview).toEqual({
            executionId: write.id,
            sessionId: write.sessionId,
            runId: write.runId,
          });
          expect(await cold.getExecution(check.executionId)).toMatchObject({
            kind: 'model',
            parentExecutionId: write.id,
            sessionId: titleSession.id,
            status: 'succeeded',
          });
          const originalWrite = JSON.parse((write.result as { content: string }).content) as {
            path: string;
            baseline: { size: number; hash: string };
          };
          expect(originalWrite.path).toBe('bundled.txt');
          const originalFile = {
            storeId,
            sessionId: titleSession.id,
            executionId: write.id,
            size: originalWrite.baseline.size,
            hash: originalWrite.baseline.hash,
          };
          expect(
            readFileSync(join(home, 'original-file-deliveries.jsonl'), 'utf8')
              .trim()
              .split('\n')
              .map((line) => JSON.parse(line)),
          ).toEqual([originalFile, originalFile]);
          const titleIds = ['builtin.session-title/fallback', 'builtin.session-title/generate'];
          const titleJobs = titleExecutions.filter((row) => titleIds.includes(row.definitionId));
          expect(titleJobs.map((row) => row.definitionId).sort()).toEqual(titleIds);
          for (const row of titleJobs)
            expect(row).toMatchObject({
              kind: 'job',
              runId: null,
              childSessionId: null,
              status: 'succeeded',
            });
          const generation = titleJobs.find(
            (row) => row.definitionId === 'builtin.session-title/generate',
          )!;
          const titleModels = titleExecutions.filter(
            (row) => row.kind === 'model' && row.parentExecutionId === generation.id,
          );
          expect(titleModels).toHaveLength(1);
          expect(titleModels[0]).toMatchObject({
            kind: 'model',
            definitionId: 'fixed',
            definitionVersion: '1',
            sessionId: titleSession.id,
            runId: null,
            childSessionId: null,
            parentExecutionId: generation.id,
            status: 'succeeded',
          });
          expect((await cold.getView(titleSession.id)).runs).toHaveLength(1);
          expect(
            (await cold.listSessions()).filter((row) => row.parentSessionId === titleSession.id),
          ).toEqual([]);
          expect(
            titleExecutions.filter((row) => row.definitionId === 'agent/session-title'),
          ).toEqual([]);
        } finally {
          await cold.close();
        }
      });
      expect(requests).toBe(4);
      expect(authorizationReviewCalls).toBe(2);
      expect(physicalRequests).toBe(requests + authorizationReviewCalls + titleCalls);
      const quitFixture = join(root, 'quit-driver.ts');
      writeFileSync(
        quitFixture,
        readFileSync(resolve(import.meta.dir, '../native-quit-electron.fixture.ts'), 'utf8')
          .replace(
            "'../../../tests/fixtures/loopback-model-environment'",
            JSON.stringify(
              resolve(import.meta.dir, '../../../../tests/fixtures/loopback-model-environment.ts'),
            ),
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
            "'./native-root-page.fixture'",
            JSON.stringify(resolve(import.meta.dir, '../native-root-page.fixture.ts')),
          )
          .replace(
            "import { _electron } from 'playwright';",
            `import {createRequire} from 'node:module';const {_electron}=createRequire(${JSON.stringify(resolve(import.meta.dir, '../../package.json'))})('playwright');`,
          ),
      );
      observe('quit_driver_build_begin');
      const quitBuild = await Bun.build({
        entrypoints: [quitFixture],
        target: 'node',
        format: 'esm',
        packages: 'external',
        outdir: root,
        naming: 'quit-driver.js',
      });
      observe('quit_driver_build_end');
      expect(quitBuild.success).toBe(true);
      observe('quit_spawn_begin');
      driver = Bun.spawn(
        [
          realpathSync(Bun.which('node')!),
          join(root, 'quit-driver.js'),
          moved,
          home,
          provider.url.href.replace(/\/$/, ''),
          join(candidate.root, candidate.manifest.entries.electron),
          join(candidate.terminal.root, candidate.terminal.manifest.entries.service),
        ],
        {
          cwd: home,
          env: { HOME: home, PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' },
          stdout: 'pipe',
          stderr: 'pipe',
          stdin: 'ignore',
        },
      );
      observe('quit_spawn_end');
      void driver.exited
        .then((code) => observe('quit_exited', code))
        .catch(() => observe('quit_exit_error'));
      const quitOut = new Response(driver.stdout).text().then((value) => {
          observe('quit_stdout_eof');
          return value;
        }),
        quitErr = new Response(driver.stderr).text().then((value) => {
          observe('quit_stderr_eof');
          return value;
        }),
        quitTimer = setTimeout(() => {
          observe('quit_timer_fired');
          driver!.kill('SIGKILL');
        }, 45000);
      try {
        const code = await driver.exited,
          stdout = await quitOut,
          stderr = await quitErr;
        if (code) console.error({ stdout, stderr });
        else console.log(stdout);
        expect(code).toBe(0);
      } finally {
        clearTimeout(quitTimer);
      }
      expect(requests).toBe(4);
      expect(authorizationReviewCalls).toBe(2);
      expect(physicalRequests).toBe(requests + authorizationReviewCalls + titleCalls);
      expect(readFileSync(join(home, 'old-user-data/old-database'), 'utf8')).toBe(
        'must remain independent',
      );
      const diagnosticHome = join(root, 'diagnostic-home'),
        diagnosticProfile = selectProfile({
          dataRoot: join(diagnosticHome, '.kite-code/unified-agent'),
          profile: 'default',
        });
      privateDirectory(diagnosticProfile.profilePath);
      writeFileSync(
        diagnosticProfile.databasePath,
        'private-corrupt-database credential session-content',
        { mode: 0o600 },
      );
      writeFileSync(
        join(diagnosticHome, 'existing.json'),
        'existing file must not be overwritten',
        { mode: 0o600 },
      );
      const diagnosticFixture = join(root, 'diagnostic-driver.ts');
      writeFileSync(
        diagnosticFixture,
        readFileSync(
          resolve(import.meta.dir, '../native-startup-diagnostic-electron.fixture.ts'),
          'utf8',
        ).replace(
          "import { _electron } from 'playwright';",
          `import {createRequire} from 'node:module';const {_electron}=createRequire(${JSON.stringify(resolve(import.meta.dir, '../../package.json'))})('playwright');`,
        ),
      );
      observe('diagnostic_driver_build_begin');
      const diagnosticBuild = await Bun.build({
        entrypoints: [diagnosticFixture],
        target: 'node',
        format: 'esm',
        packages: 'external',
        outdir: root,
        naming: 'diagnostic-driver.js',
      });
      observe('diagnostic_driver_build_end');
      expect(diagnosticBuild.success).toBe(true);
      observe('diagnostic_spawn_begin');
      driver = Bun.spawn(
        [
          realpathSync(Bun.which('node')!),
          join(root, 'diagnostic-driver.js'),
          moved,
          diagnosticHome,
          provider.url.href.replace(/\/$/, ''),
          diagnosticProfile.databasePath,
        ],
        {
          cwd: diagnosticHome,
          env: { HOME: diagnosticHome, PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' },
          stdout: 'pipe',
          stderr: 'pipe',
          stdin: 'ignore',
        },
      );
      observe('diagnostic_spawn_end');
      void driver.exited
        .then((code) => observe('diagnostic_exited', code))
        .catch(() => observe('diagnostic_exit_error'));
      // Read the original stdout once. Forward only bounded, fixed diagnostic phases
      // while leaving every original byte for the existing complete-output check.
      const decoder = new TextDecoder();
      const phases = new Set([
        'begin',
        'launch_begin',
        'launch_end',
        'window',
        'save_begin',
        'save_end',
        'retry_begin',
        'retry_clicked',
        'ready',
        'normal_close_begin',
        'normal_close_end',
        'finally_begin',
        'finally_end',
      ]);
      let pending = '',
        discarded = false,
        traceUnavailable = false;
      const forward = (text: string) => {
        const parts = text.split('\n');
        for (let index = 0; index < parts.length; index++) {
          const part = parts[index]!;
          if (pending.length + part.length > 4096) {
            pending = '';
            discarded = true;
          } else if (!discarded) pending += part;
          if (index === parts.length - 1) break;
          if (!discarded && pending.startsWith('{"stage":"native_diagnostic_driver",')) {
            try {
              const value = JSON.parse(pending);
              if (
                Object.keys(value).length === 3 &&
                value.stage === 'native_diagnostic_driver' &&
                phases.has(value.phase) &&
                Number.isSafeInteger(value.elapsedMs) &&
                value.elapsedMs >= 0
              )
                console.log(JSON.stringify(value));
            } catch {}
          }
          pending = '';
          discarded = false;
        }
      };
      const diagnosticOutput = driver.stdout.pipeThrough(
        new TransformStream<Uint8Array, Uint8Array>({
          transform(chunk, controller) {
            controller.enqueue(chunk);
            try {
              forward(decoder.decode(chunk, { stream: true }));
            } catch {
              try {
                if (!traceUnavailable) observe('diagnostic_trace_unavailable');
              } catch {}
              traceUnavailable = true;
            }
          },
        }),
      );
      const diagnosticOut = new Response(diagnosticOutput).text().then((value) => {
          observe('diagnostic_stdout_eof');
          return value;
        }),
        diagnosticErr = new Response(driver.stderr).text().then((value) => {
          observe('diagnostic_stderr_eof');
          return value;
        }),
        diagnosticTimer = setTimeout(() => {
          observe('diagnostic_timer_fired');
          driver!.kill('SIGKILL');
        }, 20000);
      try {
        const code = await driver.exited,
          stdout = await diagnosticOut,
          stderr = await diagnosticErr;
        if (code) console.error({ stdout, stderr });
        else console.log(stdout);
        expect(code).toBe(0);
      } finally {
        clearTimeout(diagnosticTimer);
      }
      expect(requests).toBe(4);
      expect(authorizationReviewCalls).toBe(2);
      expect(physicalRequests).toBe(requests + authorizationReviewCalls + titleCalls);
      expect(verifyNativeRuntimeBundle(moved).digest).toBe(built.digest);
    } finally {
      observe('finally_begin');
      if (driver && driver.exitCode === null) {
        driver.kill('SIGKILL');
        await driver.exited;
        observe('finally_driver_exited');
      }
      provider?.stop(true);
      observe('finally_provider_stopped');
      // A driver SIGKILL cannot run its finally. Only processes whose actual command
      // names contain this fixture's exact disposable candidate are eligible here.
      const rows = String(execFileSync('/bin/ps', ['-axo', 'pid=,command=']))
        .trim()
        .split('\n');
      for (const line of rows) {
        const row = line.trim().match(/^(\d+)\s+(.+)$/);
        if (row?.[2]?.includes(`${join(root, 'relocated')}/`)) {
          try {
            process.kill(Number(row[1]), 'SIGKILL');
          } catch {}
        }
      }
      observe('finally_remove_begin');
      rmSync(root, { recursive: true, force: true });
      observe('finally_end');
    }
  },
  120000,
);
