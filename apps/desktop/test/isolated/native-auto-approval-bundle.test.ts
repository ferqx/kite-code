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
import type { Execution } from '@kite-ai/client';
import { verifyNativeRuntimeBundle } from '@kite-ai/service/native-runtime-assets';
import { temporaryDirectory } from '../../../../tests/fixtures/test-filesystem';
import {
  localModelConfiguration,
  userConfigurationPath,
} from '../../../service/test/fixtures/user-configuration-fixture';
import { buildNativeCandidate } from '../../scripts/build-native';
import {
  cases,
  expectedRequests,
  external,
  rejected as isRejected,
  stopped,
  unavailable,
} from '../native-auto-approval-cases.fixture';
import { NativeOwnedProcesses } from '../native-owned-processes.fixture';
import { withStoppedNativeStore } from '../native-stopped-store.fixture';

const clarified = 'clarified';
const direct = 'workspace';
const originalTask = (id: string) => `NATIVE AUTO ${id.toUpperCase()} original task`;

test.skipIf(process.platform !== 'darwin')(
  'original current-Session controls drive Auto decisions, technical failure and precise stop, with source-free cold history and no replay',
  async () => {
    const root = realpathSync(temporaryDirectory('kite-native-auto-approval-'));
    const evidence = resolve('dist/acceptance', `automatic-check-${randomUUID()}`);
    const home = join(root, 'home'),
      moved = join(root, 'relocated'),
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
    const reviews: { id: string; command: string; context: unknown[] }[] = [];
    const held = new Map<string, () => void>();
    const providerFailures: string[] = [];
    let provider: ReturnType<typeof Bun.serve> | undefined,
      driver: Bun.Subprocess<'ignore', 'pipe', 'pipe'> | undefined;
    let owned: NativeOwnedProcesses | undefined;
    let completed = false;
    const failures: unknown[] = [];
    try {
      {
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
        for (const id of [...cases, clarified, direct])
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
      // One disposable input per destructive case. Only the exact approved Job
      // may remove its own fixture file.
      for (const id of [...cases, clarified].filter((item) => item !== 'manual' && !external(item)))
        writeFileSync(join(workspace, `auto-${id}.txt`), 'original fixture');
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
              held.has(id) ? reviews.filter((review) => review.id === id).length : null,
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
          const frame = (delta: unknown, finishReason: string | null) =>
            `data: ${JSON.stringify({ id: `auto-${bodies.length}`, object: 'chat.completion.chunk', model: 'fixed', choices: [{ index: 0, delta, finish_reason: finishReason }] })}\n\n`;
          const review = body.messages.flatMap((message) => {
            if (message.role !== 'user' || typeof message.content !== 'string') return [];
            try {
              const value = JSON.parse(message.content);
              return ['dangerous_shell', 'tool_action'].includes(value.purpose) ? [value] : [];
            } catch {
              return [];
            }
          });
          let delta: unknown,
            finish = 'stop';
          if (review.length) {
            expect(review).toHaveLength(1);
            expect(body.tools ?? []).toEqual([]);
            const original = review[0];
            const id =
              original.purpose === 'tool_action'
                ? cases.find(
                    (name) =>
                      external(name) &&
                      original.observations.path === join(home, `auto-${name}.txt`),
                  )!
                : [...cases, clarified].find((name) => original.command === `rm auto-${name}.txt`)!;
            expect(id).toBeDefined();
            expect(id).not.toBe('manual');
            if (external(id)) {
              expect(original.task).toBeUndefined();
              expect(original.minimumRisk).toBe('medium');
              expect(original).toMatchObject({
                domain: 'files',
                operation: 'write',
                observations: { path: join(home, `auto-${id}.txt`) },
              });
              expect(JSON.stringify(original)).not.toContain(`Actual ${id} effect`);
            } else {
              expect(original.task).toBeUndefined();
              expect(original.workdir).toBe(workspace);
              expect(original.reasons).toContain('data_loss');
            }
            expect(original.context).toContainEqual(
              expect.objectContaining({
                source: 'user',
                text: originalTask(id),
              }),
            );
            expect(original.localFinding).toBeUndefined();
            const clarifiedAnswer = id === clarified && reviews.some((row) => row.id === id);
            if (id === clarified)
              expect(JSON.stringify(original.context).includes('Remove the selected copy')).toBe(
                clarifiedAnswer,
              );
            reviews.push({
              id,
              command: original.command ?? original.operation,
              context: original.context,
            });
            await new Promise<void>((release) => held.set(id, release));
            const reject = isRejected(id) || (id === clarified && !clarifiedAnswer);
            delta = {
              content: unavailable(id)
                ? 'invalid authorization answer'
                : JSON.stringify({
                    risk: 'high',
                    authorization: reject ? 'none' : 'medium',
                    scopeMatch: 'matched',
                    prohibited: false,
                    reason: `Original ${id} check 雪🙂`,
                    recommendation: 'Check the named file before removing it.',
                  }),
            };
          } else {
            const id = [...cases, clarified, direct].find((id) =>
              body.messages.some(
                (message) => message.role === 'user' && message.content === originalTask(id),
              ),
            );
            if (!id) throw Error('unknown_desktop_fixture_request');
            expect(body.tools?.map((tool) => tool.function.name)).toEqual(
              expect.arrayContaining(['ask_user', 'exec_command', 'write_file']),
            );
            const toolResults = body.messages.filter((message) => message.role === 'tool');
            if (
              id === clarified &&
              toolResults.length === 2 &&
              !body.messages.some(
                (m) => m.role === 'user' && String(m.content).includes('Remove the selected copy'),
              )
            ) {
              delta = { content: 'Awaiting clarification' };
            } else if (id === clarified && toolResults.length === 1) {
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
                            question: 'May I remove the selected copy?',
                            options: [
                              {
                                label: 'Remove the selected copy',
                                description: 'Remove only the named copy.',
                              },
                              { label: 'Keep the existing file', description: 'Leave it as is.' },
                              {
                                label: 'Cancel the operation',
                                description: 'Leave both paths alone.',
                              },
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
                ...(external(id) ? { content: `Preparing the requested file for ${id}.` } : {}),
                tool_calls: [
                  {
                    index: 0,
                    id: `write-${id}-${toolResults.length}`,
                    type: 'function',
                    function: {
                      name:
                        id === direct || id === 'manual' || external(id)
                          ? 'write_file'
                          : 'exec_command',
                      arguments: JSON.stringify(
                        id === direct || id === 'manual' || external(id)
                          ? {
                              path:
                                id === direct ? 'auto-workspace.txt' : join(home, `auto-${id}.txt`),
                              content: `Actual ${id} effect\r\n雪🙂`,
                            }
                          : { cmd: `rm auto-${id}.txt` },
                      ),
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
        JSON.stringify(
          localModelConfiguration(`${provider.url.href}v1`, {
            id: 'fixed',
            tools: ['ask_user', 'files.write', 'shell.execute'],
          }),
        ),
      );
      const fixture = join(root, 'driver.ts');
      writeFileSync(
        fixture,
        readFileSync(
          resolve(import.meta.dir, '../native-auto-approval-electron.fixture.ts'),
          'utf8',
        )
          .replace(
            "'./native-auto-approval-cases.fixture'",
            JSON.stringify(resolve(import.meta.dir, '../native-auto-approval-cases.fixture.ts')),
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
      const timer = setTimeout(() => driver!.kill('SIGKILL'), 80000);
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
      expect(reviews.map((review) => review.id)).toEqual([
        ...cases.filter((id) => id !== 'manual'),
        clarified,
        clarified,
      ]);
      expect(bodies).toHaveLength(expectedRequests);
      expect(providerFailures).toEqual([]);
      const report = JSON.parse(readFileSync(join(home, 'auto-report.json'), 'utf8')) as {
        records: { id: string; executionId: string; runId: string; status: Execution['status'] }[];
        stopCommandIds: string[];
        clarification: {
          rejectedId: string;
          originalRunId: string;
          questionId: string;
          interactionId: string;
          approvedId: string;
          runId: string;
        };
        answerPosts: number;
        coldReads: number;
      };
      expect(report.answerPosts).toBe(2);
      expect(report.coldReads).toBe(cases.length + 2);
      expect(report.records.map((row) => row.id)).toEqual([...cases, direct]);
      expect(reviews.at(-2)?.id).toBe(clarified);
      expect(reviews.at(-1)?.id).toBe(clarified);
      expect(JSON.stringify(reviews.at(-1)?.context)).toContain('Remove the selected copy');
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
            expect(execution?.status).toBe(record.status);
            if (execution?.definitionId === 'shell.command') {
              const tool = await cold.getExecution(execution.parentExecutionId!);
              expect(tool?.definitionId).toBe('shell.execute');
              expect(tool?.runId).toBe(record.runId);
            } else expect(execution?.runId).toBe(record.runId);
            expect(run?.isActive).toBe(false);
            expect(run?.status).toBe(stopped(record.id) ? 'cancelled' : 'completed');
            expect(execution?.status).toBe(
              stopped(record.id)
                ? 'cancelled'
                : isRejected(record.id) || unavailable(record.id)
                  ? 'failed'
                  : 'succeeded',
            );
            expect(execution?.authorization?.dispatched).toBe(
              record.id === 'approved' ||
                record.id === 'external' ||
                record.id === 'manual' ||
                record.id === direct,
            );
            if (record.id === direct) {
              expect(execution?.authorization?.check).toBeUndefined();
              expect(execution?.authorization?.human).toBeUndefined();
              continue;
            }
            if (external(record.id)) {
              expect(execution?.definitionId).toBe('files.write');
              expect(reviews.filter((r) => r.id === record.id)).toHaveLength(1);
              if (record.id === 'external' || isRejected(record.id)) {
                expect(execution?.authorization?.check?.decision).toBe(
                  isRejected(record.id) ? 'reject' : 'approve_once',
                );
              } else {
                expect(execution?.authorization?.check?.decision).toBe('unavailable');
              }
              expect(existsSync(join(home, `auto-${record.id}.txt`))).toBe(
                record.id === 'external',
              );
              expect(execution?.authorization?.human).toBeUndefined();
            } else if (record.id === 'manual') {
              expect(execution?.definitionId).toBe('files.write');
              expect(execution?.authorization?.human).toBeDefined();
              expect(execution?.authorization?.check).toBeUndefined();
            } else {
              expect(execution?.definitionId).toBe('shell.command');
              expect(reviews.filter((review) => review.id === record.id)).toHaveLength(1);
            }
          }
          expect(new Set(report.stopCommandIds).size).toBe(2);
          const cancellations = report.records.filter((row) => stopped(row.id));
          expect(report.stopCommandIds).toHaveLength(cancellations.length);
          for (const [i, commandId] of report.stopCommandIds.entries()) {
            const record = cancellations[i]!;
            const run = await cold.getRun(record.runId);
            expect(await cold.getCommand(commandId)).toMatchObject({
              kind: 'command.cancel',
              sessionId: record.id,
              request: { targetCommandId: run!.originCommandId },
            });
          }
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
          for (const job of [rejected, approved]) {
            const tool = await cold.getExecution(job!.parentExecutionId!);
            expect(tool?.definitionId).toBe('shell.execute');
            expect(tool?.runId).toBe(
              job === rejected ? report.clarification.originalRunId : report.clarification.runId,
            );
          }
          expect(
            (await cold.listInteractions({ expectedStoreId: storeId!, sessionId: clarified }))
              .interactions,
          ).toContainEqual(
            expect.objectContaining({
              id: report.clarification.interactionId,
              executionId: report.clarification.questionId,
              runId: report.clarification.originalRunId,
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
          reviews: reviews.map(({ id, command }) => ({ id, command })),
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
