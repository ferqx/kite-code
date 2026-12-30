import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { acquireArtifactAccess } from '@kite-ai/agent/artifact-access';
import { selectProfile } from '@kite-ai/agent/profile';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import { verifyNativeRuntimeBundle } from '@kite-ai/service/native-runtime-assets';
import { askUserReply } from '../../../../tests/fixtures/ask-user-reply';
import { privateDirectory, temporaryDirectory } from '../../../../tests/fixtures/test-filesystem';
import {
  localModelConfiguration,
  userConfigurationPath,
} from '../../../service/test/fixtures/user-configuration-fixture';
import { buildNativeCandidate } from '../../scripts/build-native';
import { withStoppedNativeStore } from '../native-stopped-store.fixture';

test.skipIf(process.platform !== 'darwin')(
  'relocated actual Native candidate completes the default questionnaire and cancels another questionnaire while each original Run continues',
  async () => {
    const root = realpathSync(temporaryDirectory('kite-native-questionnaire-bundle-'));
    const home = join(root, 'home'),
      moved = join(root, 'relocated');
    privateDirectory(home);
    const workspace = join(home, 'workspace');
    mkdirSync(workspace);
    const profile = selectProfile({
      dataRoot: join(home, '.kite-code/unified-agent'),
      profile: 'default',
    });
    const bodies: {
      tools?: { function: { name: string } }[];
      messages: { role: string; content?: unknown }[];
    }[] = [];
    const questionsReady = new Map<number, () => void>();
    let provider: ReturnType<typeof Bun.serve> | undefined;
    let driver: Bun.Subprocess<'ignore', 'pipe', 'pipe'> | undefined;
    const fixtureLeases: ReturnType<typeof acquireArtifactAccess>[] = [];
    let complete = false;
    try {
      const releaseModule = resolve(
        import.meta.dir,
        '../../../../scripts/release/terminal-bundle.ts',
      );
      const { buildTerminalBundle, installedElectronDist } = await import(releaseModule);
      const electronDist = installedElectronDist(resolve(import.meta.dir, '../../../..'));
      const terminal = await buildTerminalBundle({
        destination: join(root, 'terminal-build'),
        electronDist,
      });
      const source = join(root, 'source-candidate');
      const built = await buildNativeCandidate({
        testDiagnostics: true,
        terminalRoot: terminal.root,
        electronDist,
        outdir: source,
      });
      renameSync(source, moved);
      rmSync(terminal.root, { recursive: true, force: true });
      expect(verifyNativeRuntimeBundle(moved).digest).toBe(built.digest);
      const original = verifyNativeRuntimeBundle(moved);
      expect(original.terminal.manifest.electronRuntime).toBeDefined();
      expect(original.manifest.sqlite.driver).toBe('node:sqlite');
      fixtureLeases.push(acquireArtifactAccess({ root: moved, mode: 'shared' }));
      fixtureLeases.push(acquireArtifactAccess({ root: original.terminal.root, mode: 'shared' }));
      const seed = await openSqliteStore({ dataRoot: profile.dataRoot, profile: profile.profile });
      let storeId: string;
      try {
        storeId = (await seed.getMetadata()).storeId;
        await seed.createWorkspace({
          expectedStoreId: storeId,
          id: 'w',
          name: 'Questionnaire',
          rootUri: pathToFileURL(workspace).href,
        });
        for (const id of ['a', 'b'])
          await seed.createSession({
            expectedStoreId: storeId,
            subjectId: 'local-user',
            commandId: `create-${id}`,
            sessionId: id,
            workspaceId: 'w',
            title: `Question ${id.toUpperCase()}`,
          });
      } finally {
        await seed.close();
      }
      provider = Bun.serve({
        hostname: '127.0.0.1',
        port: 0,
        async fetch(request) {
          const url = new URL(request.url);
          if (url.pathname === '/count') return new Response(String(bodies.length));
          if (url.pathname === '/continue') {
            const id = Number(url.searchParams.get('request'));
            const release = questionsReady.get(id);
            if (!release) return new Response('original model request not held', { status: 409 });
            questionsReady.delete(id);
            release();
            return new Response('released original model request');
          }
          const body = (await request.json()) as (typeof bodies)[number];
          bodies.push(body);
          const call = bodies.length === 1 || bodies.length === 6;
          if (call)
            await new Promise<void>((release) => questionsReady.set(bodies.length, release));
          const frame = (delta: unknown, finishReason: string | null) =>
            `data: ${JSON.stringify({ id: `questions-${bodies.length}`, object: 'chat.completion.chunk', model: 'fixed', choices: [{ index: 0, delta, finish_reason: finishReason }] })}\n\n`;
          return new Response(
            frame(
              call
                ? {
                    tool_calls: [
                      {
                        index: 0,
                        id: `ask-${bodies.length}`,
                        type: 'function',
                        function: {
                          name: 'ask_user',
                          arguments: JSON.stringify({
                            questions: [
                              {
                                question: 'First original question?',
                                options: [
                                  {
                                    label: 'Alpha',
                                    description: 'Full original description\nUnicode 尾部',
                                    recommended: true,
                                  },
                                  { label: 'Other', description: 'Other first option' },
                                  { label: 'Third', description: 'Third first option' },
                                ],
                              },
                              {
                                question: 'Second original question?',
                                options: [
                                  {
                                    label: 'q1-o1',
                                    description:
                                      'This label is literal text, not another question ID',
                                    recommended: true,
                                  },
                                  { label: 'Other', description: 'Other second option' },
                                  { label: 'Third', description: 'Third second option' },
                                ],
                              },
                              {
                                question: 'Third original question?',
                                options: [
                                  { label: 'One', description: 'First third option' },
                                  { label: 'Two', description: 'Second third option' },
                                  { label: 'Three', description: 'Third third option' },
                                ],
                              },
                            ],
                          }),
                        },
                      },
                    ],
                  }
                : { content: 'Original task continued after questionnaire' },
              null,
            ) +
              frame({}, call ? 'tool_calls' : 'stop') +
              'data: [DONE]\n\n',
            { headers: { 'content-type': 'text/event-stream' } },
          );
        },
      });
      writeFileSync(
        userConfigurationPath(home),
        JSON.stringify(
          localModelConfiguration(`${provider.url.href}v1`, {
            id: 'fixed',
            tools: ['ask_user'],
          }),
        ),
      );
      writeFileSync(
        join(root, 'prompt-editor-text.fixture.ts'),
        readFileSync(resolve(import.meta.dir, '../prompt-editor-text.fixture.ts')),
      );
      const fixture = join(root, 'driver.ts');
      writeFileSync(
        fixture,
        readFileSync(
          resolve(import.meta.dir, '../native-questionnaire-electron.fixture.ts'),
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
      const result = await Bun.build({
        entrypoints: [fixture],
        target: 'node',
        format: 'esm',
        packages: 'external',
        outdir: root,
        naming: 'driver.js',
      });
      expect(result.success).toBe(true);
      const observer = join(root, 'observer.cjs');
      const observationBuild = await Bun.build({
        entrypoints: [resolve(import.meta.dir, '../native-startup-observation.fixture.ts')],
        target: 'node',
        format: 'cjs',
        packages: 'external',
        outdir: root,
        naming: 'observer.cjs',
      });
      if (!observationBuild.success) throw Error('startup_observation_build_failed');
      driver = Bun.spawn(
        [
          realpathSync(Bun.which('node')!),
          join(root, 'driver.js'),
          moved,
          home,
          provider.url.href.replace(/\/$/, ''),
          storeId,
          observer,
          join(original.root, original.manifest.entries.electron),
          join(original.terminal.root, original.terminal.manifest.entries.service),
        ],
        {
          cwd: home,
          env: { HOME: home, PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' },
          stdout: 'pipe',
          stderr: 'pipe',
          stdin: 'ignore',
        },
      );
      const out = new Response(driver.stdout).text(),
        err = new Response(driver.stderr).text();
      const timer = setTimeout(() => driver!.kill('SIGKILL'), 45000);
      try {
        const code = await driver.exited,
          stdout = await out,
          stderr = await err;
        for (const line of stderr.split('\n'))
          if (line.startsWith('native_permission_attempt ')) console.error(line);
        if (code)
          console.error({
            stdout,
            stderr,
            providerRequests: bodies.length,
            providerRoles: bodies.map((body) => body.messages.map((message) => message.role)),
          });
        else console.log(stdout);
        expect(code).toBe(0);
      } finally {
        clearTimeout(timer);
      }
      expect(bodies).toHaveLength(7);
      for (const body of bodies)
        expect(body.tools?.some((tool) => tool.function.name === 'ask_user')).toBe(true);
      const text = '  q3-o1🙂é\n保持 空格  ';
      const report = JSON.parse(readFileSync(join(home, 'questionnaire-report.json'), 'utf8')) as {
        cards: { id: string; runId: string; executionId: string; commandId: string }[];
        posts: number;
        childPid: number;
      };
      expect(report.posts).toBe(6);
      expect(report.cards).toHaveLength(6);
      expect(new Set(report.cards.map((c) => c.id)).size).toBe(6);
      expect(new Set(report.cards.map((c) => c.commandId)).size).toBe(6);
      const pending = [1, 6].map((index) =>
        JSON.parse(
          [...bodies[index]!.messages].reverse().find((m) => m.role === 'tool')!.content as string,
        ),
      );
      for (const [i, receipt] of pending.entries()) {
        expect(receipt).toEqual({
          status: 'pending',
          questions: ['q1', 'q2', 'q3'].map((questionId, q) => ({
            questionId,
            interactionId: report.cards[3 * i + q]!.id,
          })),
        });
      }
      expect(() => process.kill(report.childPid, 0)).toThrow();
      // Cold reads happen only after the actual owned Service child is dead.
      const verified = verifyNativeRuntimeBundle(moved);
      const leases: ReturnType<typeof acquireArtifactAccess>[] = [];
      try {
        leases.push(acquireArtifactAccess({ root: moved, mode: 'shared' }));
        leases.push(acquireArtifactAccess({ root: verified.terminal.root, mode: 'shared' }));
        expect(verified.manifest.sqlite).toEqual(original.manifest.sqlite);
        await withStoppedNativeStore(profile, async (coldProfile) => {
          const cold = await openSqliteStore({
            dataRoot: coldProfile.dataRoot,
            profile: coldProfile.profile,
            mode: 'readonly',
          });
          try {
            const cursor = (await cold.getMetadata()).lastChangeCursor;
            expect((await cold.getMetadata()).storeId).toBe(storeId);
            const interactions = (
              await cold.listInteractions({ expectedStoreId: storeId, sessionId: 'a' })
            ).interactions;
            expect(interactions).toHaveLength(6);
            const replies = (await cold.listMessages('a')).filter(
              (m) => m.inputKind === 'interaction.answer',
            );
            expect(replies).toHaveLength(3);
            const labels = ['Alpha', 'q1-o1', { text }];
            const answers = ['q1-o1', 'q2-o1', { text }];
            for (const [index, original] of report.cards.entries()) {
              const card = interactions.find((value) => value.id === original.id)!;
              expect(card).toMatchObject({
                runId: original.runId,
                executionId: original.executionId,
                state: 'answered',
                acceptedDecisionRevision: '2',
              });
              expect(card.answer).toEqual({
                kind: 'question',
                answers: index < 3 ? { ['q' + (index + 1)]: answers[index]! } : null,
              });
              expect((await cold.getCommand(original.commandId))?.receipt).toMatchObject({
                outcome: 'answer_saved',
                interactionId: original.id,
                cancelled: false,
              });
              expect((await cold.getRun(original.runId))?.status).toBe('completed');
              expect((await cold.getExecution(original.executionId))?.result).toMatchObject({
                outcome: 'succeeded',
                details: pending[index < 3 ? 0 : 1],
              });
              const delivered = replies.filter(
                (m) => askUserReply(m.content)?.interactionId === card.id,
              );
              expect(delivered).toHaveLength(index < 3 ? 1 : 0);
              if (index < 3) {
                const reply = delivered[0]!;
                expect(askUserReply(reply.content)).toMatchObject({
                  status: 'answered',
                  interactionId: card.id,
                  questions: [
                    {
                      questionId: 'q' + (index + 1),
                      question: ['First', 'Second', 'Third'][index] + ' original question?',
                      answer: labels[index],
                    },
                  ],
                });
                expect(
                  bodies[[3, 2, 4][index]!]!.messages.filter(
                    (m) => m.role === 'user' && m.content === reply.content,
                  ),
                ).toHaveLength(1);
                expect(reply.runId).not.toBe(original.runId);
                expect((await cold.getRun(reply.runId!))?.status).toBe('completed');
              }
              expect(
                (await cold.listExecutions('a')).filter(
                  (value) => value.kind === 'model' && value.runId === original.runId,
                ),
              ).toHaveLength(2);
            }
            expect(
              (await cold.listInteractions({ expectedStoreId: storeId, sessionId: 'b' }))
                .interactions,
            ).toHaveLength(0);
            expect(bodies).toHaveLength(7);
            expect((await cold.getMetadata()).lastChangeCursor).toBe(cursor);
          } finally {
            await cold.close();
          }
        });
      } finally {
        for (const lease of leases.reverse()) lease.release();
      }
      expect(verifyNativeRuntimeBundle(moved).digest).toBe(built.digest);
      complete = true;
    } finally {
      if (driver && driver.exitCode === null) {
        driver.kill('SIGKILL');
        await driver.exited;
      }
      for (const release of questionsReady.values()) release();
      provider?.stop(true);
      // Only actual command paths inside this exact disposable candidate are eligible.
      for (const line of String(execFileSync('/bin/ps', ['-axo', 'pid=,command=']))
        .trim()
        .split('\n')) {
        const row = line.trim().match(/^(\d+)\s+(.+)$/);
        if (row?.[2]?.includes(`${moved}/`))
          try {
            process.kill(Number(row[1]), 'SIGKILL');
          } catch {}
      }
      for (const lease of fixtureLeases.reverse()) lease.release();
      if (complete) rmSync(root, { recursive: true, force: true });
      else console.error(JSON.stringify({ stage: 'questionnaire_failed_fixture_retained', root }));
    }
  },
  120000,
);
