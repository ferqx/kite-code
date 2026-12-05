import { expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { acquireArtifactAccess } from '@kite-ai/agent/artifact-access';
import { selectProfile } from '@kite-ai/agent/profile';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import { verifyNativeRuntimeBundle } from '@kite-ai/service/native-runtime-assets';
import { temporaryDirectory } from '../../../../tests/fixtures/test-filesystem';
import { ordinaryHostConfigurationDefaults } from '../../../service/src/configuration-defaults';
import { conversationSkillToolId } from '../../../service/src/conversation-skill-registration';
import { mcpSourceRegistrationToolId } from '../../../service/src/mcp-source-configuration';
import { userConfigurationPath } from '../../../service/test/fixtures/user-configuration-fixture';
import { buildNativeCandidate } from '../../scripts/build-native';
import { NativeOwnedProcesses } from '../native-owned-processes.fixture';
import { withStoppedNativeStore } from '../native-stopped-store.fixture';

const cases = ['approved', 'rejected', 'manual', 'unavailable', 'stopped'] as const;
const clarified = 'clarified';
const originalTask = (id: string) => `NATIVE AUTO ${id.toUpperCase()} original task`;

test.skipIf(process.platform !== 'darwin')(
  'original current-Session controls drive Auto decisions, technical failure and precise stop, with source-free cold history and no replay',
  async () => {
    const root = realpathSync(temporaryDirectory('kite-native-auto-approval-'));
    const reuseCandidate = process.env.KITE_TEST_AUTO_CHECK_CANDIDATE;
    const evidence = resolve('dist/acceptance', `automatic-check-${randomUUID()}`);
    const home = join(root, 'home'),
      moved = reuseCandidate ? realpathSync(reuseCandidate) : join(root, 'relocated'),
      workspace = join(home, 'workspace');
    mkdirSync(workspace, { recursive: true });
    const profile = selectProfile({
      dataRoot: join(home, '.kite-code/unified-agent'),
      profile: 'default',
    });
    const leases: ReturnType<typeof acquireArtifactAccess>[] = [];
    const bodies: {
      tools?: { function: { name: string } }[];
      messages: { role: string; content?: unknown }[];
    }[] = [];
    const reviews: {
      purpose: string;
      target: {
        sessionId: string;
        executionId: string;
        runId: string;
        definitionId: string;
        definitionVersion: string;
        input: { path: string };
      };
      policy: { appliesToExecutionId: string };
      authorizationContext: {
        availability: string;
        actor: { sessionId: string; runId: string };
        taskInputs: { content: string; source: string; sessionId: string; runId: string }[];
        questionAnswers?: {
          interactionId: string;
          executionId: string;
          source: string;
          workRelation: string;
          questions: { question: string; selectedOptions?: { label: string }[] }[];
        }[];
      };
    }[] = [];
    const held = new Map<string, () => void>();
    const providerFailures: string[] = [];
    let provider: ReturnType<typeof Bun.serve> | undefined,
      driver: Bun.Subprocess<'ignore', 'pipe', 'pipe'> | undefined;
    let owned: NativeOwnedProcesses | undefined;
    let completed = false;
    const failures: unknown[] = [];
    try {
      if (!reuseCandidate) {
        const releaseModule = resolve(
          import.meta.dir,
          '../../../../scripts/release/terminal-bundle.ts',
        );
        const { buildTerminalBundle, installedElectronDist } = await import(releaseModule);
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
        expect(verifyNativeRuntimeBundle(moved).digest).toBe(built.digest);
      }
      const bundle = verifyNativeRuntimeBundle(moved);
      expect(bundle.terminal.manifest.electronRuntime).toBeDefined();
      leases.push(
        acquireArtifactAccess({ root: moved, mode: 'shared' }),
        acquireArtifactAccess({ root: bundle.terminal.root, mode: 'shared' }),
      );
      const seed = await openSqliteStore({ dataRoot: profile.dataRoot, profile: profile.profile });
      let storeId: string;
      try {
        storeId = (await seed.getMetadata()).storeId;
        await seed.createWorkspace({
          expectedStoreId: storeId,
          id: 'w',
          name: 'Auto controls',
          rootUri: pathToFileURL(workspace).href,
        });
        for (const id of [...cases, clarified])
          await seed.createSession({
            expectedStoreId: storeId,
            subjectId: 'local-user',
            commandId: `create-${id}`,
            sessionId: id,
            workspaceId: 'w',
            title: `Auto ${id}`,
          });
      } finally {
        await seed.close();
      }
      provider = Bun.serve({
        hostname: '127.0.0.1',
        port: 0,
        idleTimeout: 0,
        error(error) {
          providerFailures.push(error.message);
          return new Response('unexpected fixture model request', { status: 500 });
        },
        async fetch(request) {
          const url = new URL(request.url);
          if (url.pathname === '/count') return new Response(String(bodies.length));
          if (url.pathname === '/held') {
            const id = url.searchParams.get('case')!;
            return Response.json(
              held.has(id)
                ? reviews.filter((review) => review.target.sessionId === id).at(-1)?.target
                : null,
            );
          }
          if (url.pathname === '/release') {
            const id = url.searchParams.get('case')!;
            const release = held.get(id);
            if (!release) return new Response('original review not held', { status: 409 });
            held.delete(id);
            release();
            return new Response('released');
          }
          const body = (await request.json()) as (typeof bodies)[number];
          bodies.push(body);
          const frame = (delta: unknown, finish_reason: string | null) =>
            `data: ${JSON.stringify({ id: `auto-${bodies.length}`, object: 'chat.completion.chunk', model: 'fixed', choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
          const review = body.messages.flatMap((message) => {
            if (message.role !== 'user' || typeof message.content !== 'string') return [];
            try {
              const value = JSON.parse(message.content);
              return value?.purpose === 'authorization_check' ? [value] : [];
            } catch {
              return [];
            }
          });
          let delta: unknown,
            finish = 'stop';
          if (review.length) {
            expect(review).toHaveLength(1);
            expect(body.tools ?? []).toEqual([]);
            const original = review[0] as (typeof reviews)[number];
            const id = original.target.sessionId;
            expect([...cases, clarified]).toContain(id);
            expect(original.target.definitionId).toBe('files.write');
            expect(original.target.definitionVersion).toBe('3');
            expect(original.target.input.path).toBe(`auto-${id}.txt`);
            expect(original.policy.appliesToExecutionId).toBe(original.target.executionId);
            expect(original.authorizationContext.availability).toBe('available');
            expect(original.authorizationContext.actor).toMatchObject({
              sessionId: id,
              runId: original.target.runId,
            });
            expect(original.authorizationContext.taskInputs).toContainEqual(
              expect.objectContaining({
                content: originalTask(id),
                source: 'user',
                sessionId: id,
                runId: original.target.runId,
              }),
            );
            const clarificationReview =
              id === clarified && reviews.some((review) => review.target.sessionId === clarified);
            if (id === clarified)
              expect(original.authorizationContext.questionAnswers ?? []).toEqual(
                clarificationReview
                  ? [
                      expect.objectContaining({
                        source: 'user',
                        workRelation: 'current',
                        questions: [
                          expect.objectContaining({
                            question: 'May I save a separate copy?',
                            selectedOptions: [
                              expect.objectContaining({ label: 'Save a separate copy' }),
                            ],
                          }),
                        ],
                      }),
                    ]
                  : [],
              );
            reviews.push(original);
            await new Promise<void>((release) => held.set(id, release));
            delta = {
              content:
                id === 'unavailable'
                  ? 'invalid authorization answer'
                  : JSON.stringify({
                      decision:
                        id === 'rejected' || (id === clarified && !clarificationReview)
                          ? 'reject'
                          : id === 'manual'
                            ? 'ask_user'
                            : 'approve_once',
                      reason: `Original ${id} check 雪🙂`,
                    }),
            };
          } else {
            const id = [...cases, clarified].find((id) =>
              body.messages.some(
                (message) => message.role === 'user' && message.content === originalTask(id),
              ),
            );
            expect(id).toBeDefined();
            expect(body.tools?.map((tool) => tool.function.name).sort()).toEqual([
              'ask_user',
              'write_file',
            ]);
            const toolResults = body.messages.filter((message) => message.role === 'tool');
            if (id === clarified && toolResults.length === 1) {
              finish = 'tool_calls';
              delta = {
                tool_calls: [
                  {
                    index: 0,
                    id: 'clarify-write',
                    type: 'function',
                    function: {
                      name: 'ask_user',
                      arguments: JSON.stringify({
                        questions: [
                          {
                            question: 'May I save a separate copy?',
                            options: [
                              {
                                label: 'Save a separate copy',
                                description: 'Preserve the existing file.',
                              },
                              { label: 'Overwrite the existing file', description: 'Replace it.' },
                              { label: 'Do not write', description: 'Leave both paths alone.' },
                            ],
                          },
                        ],
                      }),
                    },
                  },
                ],
              };
            } else if (!toolResults.length || (id === clarified && toolResults.length === 2)) {
              finish = 'tool_calls';
              delta = {
                tool_calls: [
                  {
                    index: 0,
                    id: `write-${id}-${toolResults.length}`,
                    type: 'function',
                    function: {
                      name: 'write_file',
                      arguments: JSON.stringify({
                        path: `auto-${id}.txt`,
                        content: `Actual ${id} effect\r\n雪🙂`,
                      }),
                    },
                  },
                ],
              };
            } else delta = { content: `Original ${id} final` };
          }
          return new Response(`${frame(delta, null)}${frame({}, finish)}data: [DONE]\n\n`, {
            headers: { 'content-type': 'text/event-stream' },
          });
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
          // Tool configuration merges by ID; explicitly disable the ordinary tools outside this case.
          tools: [
            ...ordinaryHostConfigurationDefaults(true, true, true, true).tools.map(({ id }) => ({
              id,
              enabled: id === 'ask_user' || id === 'files.write',
            })),
            { id: conversationSkillToolId, enabled: false },
            { id: mcpSourceRegistrationToolId, enabled: false },
          ],
        }),
      );
      const fixture = join(root, 'driver.ts');
      writeFileSync(
        fixture,
        readFileSync(
          resolve(import.meta.dir, '../native-auto-approval-electron.fixture.ts'),
          'utf8',
        )
          .replace(
            "'./native-model-selection.fixture'",
            JSON.stringify(resolve(import.meta.dir, '../native-model-selection.fixture.ts')),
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
      const result = await Bun.build({
        entrypoints: [fixture],
        target: 'node',
        format: 'esm',
        packages: 'external',
        outdir: root,
        naming: 'driver.js',
      });
      expect(result.success).toBe(true);
      driver = Bun.spawn(
        [
          realpathSync(Bun.which('node')!),
          join(root, 'driver.js'),
          moved,
          home,
          provider.url.href.replace(/\/$/, ''),
          storeId!,
          root,
        ],
        {
          cwd: home,
          env: { HOME: home, PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' },
          stdout: 'pipe',
          stderr: 'pipe',
          stdin: 'ignore',
        },
      );
      owned = new NativeOwnedProcesses({
        pid: driver.pid,
        nodeExecutable: realpathSync(Bun.which('node')!),
        driverPath: join(root, 'driver.js'),
        root,
      });
      const out = new Response(
          driver.stdout.pipeThrough(
            new TransformStream({
              transform(chunk, controller) {
                owned!.capture();
                controller.enqueue(chunk);
              },
            }),
          ),
        ).text(),
        err = new Response(driver.stderr).text();
      const timer = setTimeout(() => driver!.kill('SIGKILL'), 45000);
      try {
        const code = await driver.exited,
          stdout = await out,
          stderr = await err;
        writeFileSync(join(home, 'driver.stdout.log'), stdout);
        writeFileSync(join(home, 'driver.stderr.log'), stderr);
        if (code) console.error({ stdout, stderr });
        else console.log(stdout);
        expect(code).toBe(0);
      } finally {
        clearTimeout(timer);
      }
      expect(reviews.map((review) => review.target.sessionId)).toEqual([
        ...cases,
        clarified,
        clarified,
      ]);
      expect(bodies).toHaveLength(20);
      expect(providerFailures).toEqual([]);
      const report = JSON.parse(readFileSync(join(home, 'auto-report.json'), 'utf8')) as {
        records: { id: string; executionId: string; runId: string; authorization: unknown }[];
        stopCommandId: string;
        clarification: {
          rejectedId: string;
          questionId: string;
          interactionId: string;
          approvedId: string;
        };
        answerPosts: number;
        coldReads: number;
      };
      expect(report.answerPosts).toBe(2);
      expect(report.coldReads).toBe(6);
      expect(reviews.at(-2)?.target.executionId).toBe(report.clarification.rejectedId);
      expect(reviews.at(-1)?.target.executionId).toBe(report.clarification.approvedId);
      expect(reviews.at(-1)?.authorizationContext.questionAnswers?.[0]).toMatchObject({
        executionId: report.clarification.questionId,
        interactionId: report.clarification.interactionId,
      });
      await withStoppedNativeStore(profile, async (copy) => {
        const cold = await openSqliteStore({
          dataRoot: copy.dataRoot,
          profile: copy.profile,
          mode: 'readonly',
        });
        try {
          expect((await cold.getMetadata()).storeId).toBe(storeId!);
          for (const record of report.records) {
            const execution = await cold.getExecution(record.executionId),
              run = await cold.getRun(record.runId);
            expect(execution?.sessionId).toBe(record.id);
            expect(execution?.runId).toBe(record.runId);
            expect(run?.isActive).toBe(false);
            expect(run?.status).toBe(record.id === 'stopped' ? 'cancelled' : 'completed');
            expect(execution?.status).toBe(
              record.id === 'stopped'
                ? 'cancelled'
                : record.id === 'rejected' || record.id === 'unavailable'
                  ? 'failed'
                  : 'succeeded',
            );
            expect(execution?.authorization?.dispatched).toBe(
              record.id === 'approved' || record.id === 'manual',
            );
            if (record.id === 'stopped')
              expect(execution?.authorization?.check?.status).toBe('cancelled');
            else
              expect(execution?.authorization?.check?.decision).toBe(
                record.id === 'approved'
                  ? 'approve_once'
                  : record.id === 'rejected'
                    ? 'reject'
                    : record.id === 'manual'
                      ? 'ask_user'
                      : 'unavailable',
              );
            expect(
              reviews.find((review) => review.target.sessionId === record.id)?.target.executionId,
            ).toBe(record.executionId);
          }
          expect((await cold.getCommand(report.stopCommandId))?.kind).toBe('command.cancel');
          const rejected = await cold.getExecution(report.clarification.rejectedId);
          const approved = await cold.getExecution(report.clarification.approvedId);
          expect(rejected).toMatchObject({
            status: 'failed',
            authorization: { dispatched: false },
          });
          expect(approved).toMatchObject({
            status: 'succeeded',
            authorization: { dispatched: true },
          });
          expect(approved?.runId).toBe(rejected?.runId);
          expect(
            (await cold.listInteractions({ expectedStoreId: storeId!, sessionId: clarified }))
              .interactions,
          ).toContainEqual(
            expect.objectContaining({
              id: report.clarification.interactionId,
              executionId: report.clarification.questionId,
              runId: approved?.runId,
              state: 'answered',
              acceptedDecisionRevision: '2',
              answer: { kind: 'question', answers: { q1: 'q1-o1' } },
            }),
          );
        } finally {
          await cold.close();
        }
      });
      expect(verifyNativeRuntimeBundle(moved).digest).toBe(bundle.digest);
      completed = true;
    } catch (cause) {
      failures.push(cause);
    } finally {
      for (const release of held.values()) release();
      owned?.capture();
      if (driver && driver.exitCode === null) {
        driver.kill('SIGTERM');
        await driver.exited;
      }
      await owned?.settle(completed);
      provider?.stop(true);
      for (const lease of leases.reverse()) lease.release();
      mkdirSync(evidence, { recursive: true, mode: 0o700 });
      if (!completed) {
        const fixtureFacts = {
          requests: bodies.length,
          reviews: reviews.map(({ target }) => target),
          failures: providerFailures,
        };
        writeFileSync(join(evidence, 'provider-failure.json'), JSON.stringify(fixtureFacts));
        console.error(fixtureFacts);
      }
      if (existsSync(home))
        for (const name of readdirSync(home)) {
          if (
            name.endsWith('.png') ||
            ['auto-report.json', 'driver.stdout.log', 'driver.stderr.log'].includes(name)
          )
            copyFileSync(join(home, name), join(evidence, name));
        }
      console.log('automatic_check_evidence_retained', evidence);
      if (!owned || owned.confirmed) rmSync(root, { recursive: true, force: true });
      else {
        writeFileSync(
          join(evidence, 'owned-cleanup.json'),
          JSON.stringify(
            { ...owned.metadata, errors: owned.errors.map((error) => error.message) },
            null,
            2,
          ),
        );
        console.error('automatic_check_cleanup_unconfirmed', root, owned.metadata);
        failures.push(new AggregateError(owned.errors, 'automatic_check_cleanup_unconfirmed'));
      }
    }
    if (failures.length === 1) throw failures[0];
    if (failures.length > 1)
      throw new AggregateError(failures, 'automatic_check_and_cleanup_failed');
  },
  120000,
);
