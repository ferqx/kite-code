import { expect, test } from 'bun:test';
import { createHash, randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { selectProfile } from '@kite-ai/agent/profile';
import { createClient, type Interaction } from '@kite-ai/client';
import { sessionTitleInstructions } from '../../../../packages/agent/src/business/session-title/title';
import { askUserReply } from '../../../../tests/fixtures/ask-user-reply';
import { privateDirectory } from '../../../../tests/fixtures/test-filesystem';
import { routeId } from '../../../service/src/user-configuration';
import type { CLIServiceArtifact } from '../../host';
import { verifyTerminalBundle } from '../../host/terminal-artifact';

const repo = resolve(import.meta.dir, '../../../..');
const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const detail = '  原文 / @ café e\u0301 🧭\n第二行保持空格  ';
const custom = 'q3-o1';
async function until<T>(label: string, read: () => Promise<T | undefined>): Promise<T> {
  const deadline = performance.now() + 10000;
  for (;;) {
    const value = await read();
    if (value !== undefined) return value;
    if (performance.now() > deadline) throw Error(`owned_question_deadline:${label}`);
    await Bun.sleep(15);
  }
}
type Wire = { method: string; path: string; body?: Record<string, unknown> };

test('actual 80x24 ask_user answers and skips independent original cards during one active Run', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-tui-question-')));
  const evidence = join(tmpdir(), `kite-tui-question-evidence-${randomUUID()}`);
  privateDirectory(evidence);
  const workspace = join(root, 'workspace');
  privateDirectory(workspace);
  const profile = selectProfile({ dataRoot: join(root, 'data'), profile: 'development' });
  const rows = (name: string): Record<string, unknown>[] =>
    existsSync(join(root, name))
      ? readFileSync(join(root, name), 'utf8')
          .split('\n')
          .filter(Boolean)
          .map((line) => JSON.parse(line))
      : [];
  const wire = () => rows('ui-http.jsonl') as Wire[];
  const answers = () =>
    wire().filter((row) => row.method === 'POST' && row.path.endsWith('/answer'));
  let driver: Bun.Subprocess<'ignore', 'pipe', 'pipe'> | undefined;
  let build: Bun.Subprocess<'ignore', 'pipe', 'pipe'> | undefined;
  let observer: ReturnType<typeof createClient> | undefined;
  let control: ReturnType<typeof Bun.serve> | undefined;
  let provider: ReturnType<typeof Bun.serve> | undefined;
  const modelRequests: {
    messages: { role: string; content: string }[];
    tools?: {
      function: { name: string; description: string; parameters: Record<string, unknown> };
    }[];
  }[] = [];
  const titleRequests: typeof modelRequests = [];
  const controlWork = new Set<Promise<Response>>();
  const facts: unknown[] = [];
  let original: Interaction | undefined,
    groupedCards: Interaction[] = [],
    storeId = '',
    sessionId = '';
  let success = false,
    failure: unknown;
  const cleanupErrors: unknown[] = [];
  const observerReads: { method: string; path: string }[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = Object.assign(
    async (...args: Parameters<typeof fetch>) => {
      const request = args[0];
      observerReads.push({
        method: args[1]?.method ?? 'GET',
        path: new URL(request instanceof Request ? request.url : String(request)).pathname,
      });
      return originalFetch(...args);
    },
    { preconnect: originalFetch.preconnect },
  );
  try {
    const sourceSha256 = Object.fromEntries(
      [
        'packages/agent/package.json',
        'packages/agent/src/tools/ask-user/index.ts',
        'apps/service/src/configuration.ts',
        'apps/service/src/configuration-defaults.ts',
        'apps/service/src/configuration-management.ts',
        'apps/service/src/assembly.ts',
        'packages/agent/src/permissions/index.ts',
        'packages/agent/src/storage/sqlite/interaction-operations.ts',
        'packages/ui/src/tui/index.tsx',
        'packages/ui/src/tui/question.ts',
        'packages/ui/src/tui/question-panel.tsx',
        'packages/ui/src/tui/presentation.tsx',
        'apps/cli/test/isolated/tui-question-pty.test.ts',
        'apps/cli/test/fixtures/tui-question-pty.ts',
        'apps/cli/test/fixtures/tui-question-driver.ts',
      ].map((path) => [path, sha(readFileSync(join(repo, path)))]),
    );
    build = Bun.spawn(
      [
        process.execPath,
        join(repo, 'scripts/release/terminal.ts'),
        'build',
        '--directory',
        join(root, 'candidate'),
      ],
      { stdout: 'pipe', stderr: 'pipe' },
    );
    const [buildOut, buildErr, buildCode] = await Promise.all([
      new Response(build.stdout).text(),
      new Response(build.stderr).text(),
      build.exited,
    ]);
    writeFileSync(join(evidence, 'build.log'), buildOut + buildErr, { mode: 0o600 });
    expect(buildCode).toBe(0);
    const candidate = verifyTerminalBundle(join(root, 'candidate'));
    symlinkSync(
      join(candidate.root, 'node_modules'),
      join(root, 'node_modules'),
      process.platform === 'win32' ? 'junction' : 'dir',
    );
    const compiled = await Bun.build({
      entrypoints: [join(repo, 'apps/cli/test/fixtures/tui-question-pty.ts')],
      outdir: root,
      naming: 'host.js',
      target: 'bun',
      packages: 'external',
    });
    expect(compiled.success).toBe(true);
    const artifact: CLIServiceArtifact = {
      executable: candidate.artifact.executable,
      executableSha256: candidate.artifact.executableSha256,
      entrypoint: join(root, 'host.js'),
      entrypointSha256: sha(readFileSync(join(root, 'host.js'))),
      buildId: 'owned-question-pty',
      apiMajor: 1,
    };
    facts.push({
      candidateDigest: candidate.digest,
      candidateId: candidate.candidateId,
      artifact,
      sourceSha256,
    });
    writeFileSync(
      join(root, 'settings.json'),
      JSON.stringify({ root, workspace, dataRoot: profile.dataRoot, artifact }),
      { mode: 0o600 },
    );
    privateDirectory(join(root, '.kite-code'));
    privateDirectory(profile.profilePath);
    writeFileSync(join(root, '.kite-code/kite-code.jsonc'), '{"ui":{"language":"en-US"}}', {
      mode: 0o600,
    });
    let releasePostedModel!: () => void;
    const postedModel = new Promise<void>((resolve) => {
      releasePostedModel = resolve;
    });
    provider = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      async fetch(request) {
        const body = (await request.json()) as (typeof modelRequests)[number];
        const chunk = (delta: unknown, reason: string | null) =>
          `data: ${JSON.stringify({ id: 'owned-question', object: 'chat.completion.chunk', created: 1, model: 'local', choices: [{ index: 0, delta, finish_reason: reason }] })}\n\n`;
        if (
          body.messages.some(
            (message) => message.role === 'system' && message.content === sessionTitleInstructions,
          )
        ) {
          titleRequests.push(body);
          expect(titleRequests).toHaveLength(1);
          expect(body.tools ?? []).toEqual([]);
          const users = body.messages.filter((message) => message.role === 'user');
          expect(users).toHaveLength(1);
          expect(users[0]!.content).toBe('Ask the production default question');
          return new Response(
            `${chunk({ content: 'Questions' }, null)}${chunk({}, 'stop')}data: [DONE]\n\n`,
            { headers: { 'content-type': 'text/event-stream' } },
          );
        }
        modelRequests.push(body);
        const posted = body.messages.some((message) => message.role === 'tool');
        const answered = body.messages.some(
          (message) => message.role === 'user' && askUserReply(message.content),
        );
        // Keep each continuation active until the next answer steers it or all
        // three dispositions have been saved. Skipping creates no new input.
        if (posted) await postedModel;
        return new Response(
          chunk(
            posted
              ? { content: answered ? 'OWNED_QUESTION_COMPLETE' : 'Waiting for the answers' }
              : {
                  tool_calls: [
                    {
                      index: 0,
                      id: 'owned-question-call',
                      type: 'function',
                      function: {
                        name: 'ask_user',
                        arguments: JSON.stringify({
                          questions: [
                            {
                              question: 'Choose original route',
                              options: [
                                {
                                  label: 'First original route',
                                  description: 'First route description',
                                  recommended: true,
                                },
                                {
                                  label: 'Second original route',
                                  description: 'Second route description',
                                },
                                { label: 'Third route', description: 'Third route description' },
                              ],
                            },
                            {
                              question: 'Write original detail',
                              options: [
                                {
                                  label: 'Brief detail',
                                  description: 'Give a brief original detail',
                                },
                                {
                                  label: 'Full detail',
                                  description: 'Give the complete original text',
                                },
                                { label: 'Summary', description: 'Give a summary' },
                              ],
                            },
                            {
                              question: 'Choose final delivery',
                              options: [
                                {
                                  label: 'Original delivery option',
                                  description:
                                    'Choose this option or enter your original custom text',
                                },
                                {
                                  label: 'Alternative delivery',
                                  description: 'Use an alternative route',
                                },
                                { label: 'Deferred delivery', description: 'Deliver later' },
                              ],
                            },
                          ],
                        }),
                      },
                    },
                  ],
                },
            null,
          ) +
            chunk({}, posted ? 'stop' : 'tool_calls') +
            'data: [DONE]\n\n',
          { headers: { 'content-type': 'text/event-stream' } },
        );
      },
    });
    writeFileSync(
      join(profile.profilePath, 'config.jsonc'),
      JSON.stringify({
        agent: {},
        providers: {
          fixture: {
            type: 'openai-compatible',
            baseURL: `${provider.url.href}v1`,
            models: { local: {} },
          },
        },
      }),
      { mode: 0o600 },
    );
    async function connected() {
      if (observer) return observer;
      const privateObserver = await until('observer', async () =>
        existsSync(join(root, 'observer-private.json'))
          ? (JSON.parse(readFileSync(join(root, 'observer-private.json'), 'utf8')) as {
              endpoint: string;
              token: string;
            })
          : undefined,
      );
      observer = createClient({
        ...privateObserver,
        expected: {
          profile: {
            dataRoot: profile.dataRoot,
            name: profile.profile,
            accessKey: profile.profileAccessKey,
          },
          apiMajor: 1,
          requiredCapabilities: ['interactions', 'commands', 'history'],
        },
      });
      await observer.connect();
      storeId = observer.serverInfo!.storeId!;
      return observer;
    }
    async function pending() {
      const client = await connected();
      const post = await until('run-post', async () =>
        wire().find((row) => row.body?.kind === 'run.start'),
      );
      expect(post.body?.modelId).toBe(routeId('fixture', 'local'));
      sessionId = decodeURIComponent(post.path.split('/')[3]!);
      return until('three original questions', async () => {
        const cards = (
          await client.listInteractions(sessionId, { storeId, state: 'pending' })
        ).interactions.filter((card) => card.kind === 'question');
        return cards.length === 3 ? cards : undefined;
      });
    }
    async function controlRequest(request: Request): Promise<Response> {
      try {
        const stage = new URL(request.url).pathname.slice(1);
        if (
          [
            'initial',
            'blank',
            'route',
            'text',
            'text-ctrl-a',
            'custom-navigation',
            'detail',
          ].includes(stage)
        ) {
          if (!groupedCards.length) {
            const cards = await pending();
            await until('pending tool result reached provider', async () =>
              modelRequests.length === 2 ? true : undefined,
            );
            const posted = modelRequests[1]!.messages.find((item) => item.role === 'tool')!;
            const result = JSON.parse(posted.content) as {
              status: string;
              questions: { questionId: string; interactionId: string }[];
            };
            expect(result.status).toBe('pending');
            expect(result.questions.map((item) => item.questionId)).toEqual(['q1', 'q2', 'q3']);
            expect(new Set(result.questions.map((item) => item.interactionId)).size).toBe(3);
            groupedCards = result.questions.map(({ interactionId }) => {
              const card = cards.find(({ id }) => id === interactionId);
              expect(card).toBeDefined();
              return card!;
            });
            original = groupedCards[0]!;
          }
          if (stage === 'initial') {
            const client = await connected();
            const view = await client.getView(sessionId);
            const workspaceId = view.session.workspaceId;
            const trust = await client.getWorkspaceTrust(workspaceId, { storeId });
            expect(trust).toMatchObject({
              storeId,
              workspaceId,
              trusted: true,
              status: 'trusted',
              revision: '1',
            });
            const trustPosts = wire().filter(
              (row) =>
                row.method === 'POST' &&
                row.path === `/v1/workspaces/${encodeURIComponent(workspaceId)}/trust`,
            );
            expect(trustPosts).toHaveLength(1);
            const saved = trustPosts[0]!.body!;
            expect(saved).toMatchObject({
              expectedStoreId: storeId,
              trusted: true,
              ifRevision: '0',
              canonicalIdentity: trust.canonicalIdentity,
              externalReadScopeDigest: trust.externalReadScopeDigest,
            });
            expect(typeof saved.commandId).toBe('string');
            const mutation = await client.getPermissionMutation(String(saved.commandId), {
              storeId,
            });
            expect(mutation).toMatchObject({
              commandId: saved.commandId,
              kind: 'workspace.trust',
              state: 'applied',
              receipt: {
                trusted: true,
                canonicalIdentity: trust.canonicalIdentity,
                externalReadScopeDigest: trust.externalReadScopeDigest,
                revision: trust.revision,
              },
            });
          }
          const offered = modelRequests[0]!.tools!.find(
            (tool) => tool.function.name === 'ask_user',
          )!.function;
          expect(offered.description).toContain('Submit 1–3 focused questions');
          expect(offered.parameters.required).toEqual(['questions']);
          const answered = ['initial', 'blank'].includes(stage) ? 0 : stage === 'detail' ? 2 : 1;
          const client = await connected();
          await until('exact settlement count', async () => {
            const rows = await Promise.all(
              groupedCards.map((card) => client.getInteraction(sessionId, card.id, { storeId })),
            );
            return rows.filter((row) => row.state === 'answered').length === answered
              ? rows
              : undefined;
          });
          expect(answers()).toHaveLength(answered);
          expect(
            wire().filter((row) => row.method === 'GET' && row.path.includes('/artifacts/')),
          ).toHaveLength(0);
          for (const [index, card] of groupedCards.entries()) {
            const actual = await client.getInteraction(sessionId, card.id, { storeId });
            expect(actual).toMatchObject({
              state: index < answered ? 'answered' : 'pending',
              executionId: original!.executionId,
              runId: original!.runId,
              definitionId: 'ask_user',
              definitionVersion: '1',
              originStoreId: storeId,
            });
            if (index >= answered) expect(actual.revision).toBe(card.revision);
          }
          expect((await client.getRun(original!.runId!)).status).toBe('running');
          await until('answer reached the active model', async () =>
            modelRequests.length >= 2 + answered ? true : undefined,
          );
          expect(modelRequests).toHaveLength(2 + answered);
          for (const [index, request] of modelRequests.slice(1).entries()) {
            const ids = request.messages.flatMap((item) => {
              const reply = askUserReply(item.content);
              return reply ? [reply.interactionId] : [];
            });
            expect(ids).toEqual(groupedCards.slice(0, index).map(({ id }) => id));
          }
          expect((await client.getExecution(original!.executionId!)).status).toBe('succeeded');
          facts.push({ stage, cardIds: groupedCards.map(({ id }) => id), answerPosts: answered });
          return Response.json({ checked: true, cardIds: groupedCards.map(({ id }) => id) });
        }
        if (stage === 'finish') {
          expect(original).toBeDefined();
          const client = await connected();
          const saved = await until('all original question dispositions saved', async () => {
            const rows = await Promise.all(
              groupedCards.map((card) => client.getInteraction(sessionId, card.id, { storeId })),
            );
            return rows.every((row) => row.state === 'answered') ? rows : undefined;
          });
          expect(modelRequests).toHaveLength(4);
          expect(
            (
              await client.listInteractions(sessionId, { storeId, state: 'pending' })
            ).interactions.filter((row) => groupedCards.some(({ id }) => id === row.id)),
          ).toEqual([]);
          releasePostedModel();
          const run = await until('completed', async () => {
            const row = await client.getRun(original!.runId!);
            return row.status === 'completed' ? row : undefined;
          });
          expect(run.isActive).toBe(false);
          const answerPosts = answers();
          expect(answerPosts).toHaveLength(3);
          const expected = [{ q1: 'q1-o2' }, { q2: { text: detail } }, null];
          for (const [index, card] of groupedCards.entries()) {
            const post = answerPosts[index]!;
            expect(post.path).toBe(`/v1/sessions/${sessionId}/interactions/${card.id}/answer`);
            expect(post.body!.expectedStoreId).toBe(storeId);
            expect(post.body!.expectedRevision).toBe(card.revision);
            expect(post.body!.answer).toEqual({ kind: 'question', answers: expected[index] });
            expect(saved[index]).toMatchObject({
              id: card.id,
              runId: card.runId,
              executionId: card.executionId,
              request: card.request,
              sessionId: card.sessionId,
              originStoreId: card.originStoreId,
            });
          }
          const skipPost = answerPosts[2]!.body!;
          const skipped = saved[2]!;
          expect(skipped.answer).toEqual({ kind: 'question', answers: null });
          expect(skipped.acceptedDecisionRevision).toBe(skipped.revision);
          const skip = await client.getCommand(String(skipPost.commandId));
          expect(skip.receipt).toMatchObject({
            interactionId: skipped.id,
            outcome: 'answer_saved',
          });
          expect(skip.receipt).not.toHaveProperty('deliveryCommandId');
          expect(titleRequests).toHaveLength(1);
          const titleView = await until('session title generation settled', async () => {
            const view = await (await connected()).getView(sessionId);
            return view.executions.some(
              (row) =>
                row.definitionId === 'builtin.session-title/generate' &&
                !['planned', 'dispatching', 'running'].includes(row.status),
            )
              ? view
              : undefined;
          });
          expect(titleView.session.title).toBe('Questions');
          const titleIds = ['builtin.session-title/fallback', 'builtin.session-title/generate'];
          const titleJobs = titleView.executions.filter((row) =>
            titleIds.includes(row.definitionId),
          );
          expect(titleJobs.map((row) => row.definitionId).sort()).toEqual(titleIds);
          expect(
            titleView.executions.filter(
              (row) =>
                row.kind !== 'model' &&
                row.definitionId !== 'ask_user' &&
                !titleIds.includes(row.definitionId),
            ),
          ).toEqual([]);
          for (const row of titleJobs)
            expect(row).toMatchObject({ kind: 'job', runId: null, status: 'succeeded' });
          const generation = titleJobs.find(
            (row) => row.definitionId === 'builtin.session-title/generate',
          )!;
          const titleModels = titleView.executions.filter(
            (row) => row.kind === 'model' && row.runId === null,
          );
          expect(titleModels).toHaveLength(1);
          expect(titleModels[0]).toMatchObject({
            sessionId,
            runId: null,
            childSessionId: null,
            parentExecutionId: generation.id,
            status: 'succeeded',
          });
          expect(titleModels[0]).toMatchObject({
            definitionId: routeId('fixture', 'local'),
            definitionVersion: '1',
          });
          expect(titleView.runs).toHaveLength(1);
          expect(titleJobs.every((job) => job.childSessionId === null)).toBe(true);
          expect(modelRequests).toHaveLength(4);
          expect(
            titleView.executions
              .filter((row) => row.kind === 'model' && row.runId === original!.runId)
              .map(({ status }) => status),
          ).toEqual(['succeeded', 'cancelled', 'cancelled', 'succeeded']);
          const continuation = modelRequests[3]!.messages;
          const result = continuation.find((message) => message.role === 'tool');
          expect(JSON.parse(result!.content)).toEqual({
            status: 'pending',
            questions: groupedCards.map(({ id }, index) => ({
              questionId: `q${index + 1}`,
              interactionId: id,
            })),
          });
          const delivered = continuation.filter((message) => askUserReply(message.content));
          expect(delivered).toHaveLength(2);
          expect(
            delivered.some((item) => askUserReply(item.content)?.interactionId === skipped.id),
          ).toBe(false);
          for (const [index, card] of groupedCards.slice(0, 2).entries()) {
            const message = delivered.find(
              (item) => askUserReply(item.content)?.interactionId === card.id,
            )!;
            expect(message.role).toBe('user');
            expect(askUserReply(message.content)).toMatchObject({
              status: 'answered',
              questions: [
                {
                  questionId: `q${index + 1}`,
                  question: ['Choose original route', 'Write original detail'][index],
                  answer: index === 0 ? 'Second original route' : { text: detail },
                },
              ],
            });
          }
          const visibleHistory = await client.listMessages(sessionId);
          const stored = visibleHistory.filter((message) => askUserReply(message.content));
          expect(stored).toHaveLength(2);
          expect(stored.map(({ content }) => content).sort()).toEqual(
            delivered.map(({ content }) => content).sort(),
          );
          for (const row of stored)
            expect(row).toMatchObject({
              role: 'user',
              runId: original!.runId,
              inputKind: 'interaction.answer',
            });
          expect(wire().filter((row) => row.body?.kind === 'run.start')).toHaveLength(1);
          expect(
            wire().filter((row) => row.method === 'GET' && row.path.includes('/artifacts/')),
          ).toHaveLength(0);
          expect(observerReads.every((row) => row.method === 'GET')).toBe(true);
          const execution = await (await connected()).getExecution(original!.executionId!);
          expect(execution.status).toBe('succeeded');
          expect(execution.definitionId).toBe('ask_user');
          facts.push({ stage, original, saved, run, answerPosts, execution });
          return Response.json({ checked: true });
        }
        throw Error('owned_question_unknown_control');
      } catch (error) {
        return Response.json(
          { error: error instanceof Error ? error.message : 'unknown' },
          { status: 500 },
        );
      }
    }
    control = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch(request) {
        const work = controlRequest(request);
        controlWork.add(work);
        void work.finally(() => controlWork.delete(work));
        return work;
      },
    });
    driver = Bun.spawn(
      [
        process.execPath,
        '--no-install',
        join(repo, 'apps/cli/test/fixtures/tui-question-driver.ts'),
        control.url.href,
        artifact.executable,
        artifact.entrypoint,
        root,
        evidence,
        detail,
        custom,
      ],
      { stdout: 'pipe', stderr: 'pipe', ...(process.platform === 'win32' ? { ipc() {} } : {}) },
    );
    const [out, err, code] = await Promise.all([
      new Response(driver.stdout).text(),
      new Response(driver.stderr).text(),
      driver.exited,
    ]);
    writeFileSync(join(evidence, 'pty.log'), out + err, { mode: 0o600 });
    expect(code).toBe(0);
    const receipt = JSON.parse(readFileSync(join(evidence, 'pty-exit.json'), 'utf8'));
    const { ctrlQAt, hostExit, ptyEOFAt } = receipt;
    const hostExitAt = hostExit?.at;
    expect(receipt).toMatchObject({
      normalComplete: true,
      normalCtrlQ: true,
      exitCode: 0,
      hostExit: { code: 0, at: expect.any(Number) },
      ptyExit: { code: 0, signal: null, at: expect.any(Number) },
      ptyEOFAt: expect.any(Number),
      fallbackAt: null,
    });
    const [service] = rows('owned-service.jsonl');
    expect(rows('owned-service.jsonl')).toHaveLength(1);
    expect(rows('service-exit.jsonl')).toEqual([
      { pid: service!.pid, exitCode: 0, returnedAfterCleanup: true },
    ]);
    const lifecycle = rows('terminal-lifecycle.jsonl');
    const [serviceReturnedAt, hostReturnedAt] = lifecycle.map(({ at }) => Number(at));
    expect(lifecycle).toEqual([
      { phase: 'service-cleanup-returned', pid: service!.pid, at: expect.any(Number) },
      { phase: 'host-returned', pid: receipt.pid, exitCode: 0, at: expect.any(Number) },
    ]);
    expect(serviceReturnedAt).toBeGreaterThanOrEqual(ctrlQAt);
    expect(hostReturnedAt).toBeLessThanOrEqual(hostExitAt);
    expect(hostReturnedAt).toBeLessThanOrEqual(ptyEOFAt);
    expect(answers()).toHaveLength(3);
    success = true;
  } catch (error) {
    failure = error;
  } finally {
    observer?.disposeNetwork();
    await control?.stop(true);
    await provider?.stop(true);
    await Promise.allSettled([...controlWork]);
    globalThis.fetch = originalFetch;
    if (driver && driver.exitCode === null)
      cleanupErrors.push(Error('owned_driver_exit_unconfirmed'));
    if (build && build.exitCode === null) cleanupErrors.push(Error('owned_build_exit_unconfirmed'));
    if (controlWork.size) cleanupErrors.push(Error('owned_control_exit_unconfirmed'));
    const services = rows('owned-service.jsonl'),
      exits = rows('service-exit.jsonl');
    for (const service of services)
      if (
        exits.filter(
          (row) => row.pid === service.pid && row.exitCode === 0 && row.returnedAfterCleanup,
        ).length !== 1
      )
        cleanupErrors.push(Error('owned_service_exit_unconfirmed'));
    for (const name of [
      'ui-http.jsonl',
      'credentials.jsonl',
      'permissions.jsonl',
      'owned-service.jsonl',
      'service-exit.jsonl',
      'terminal-lifecycle.jsonl',
    ]) {
      if (existsSync(join(root, name)))
        writeFileSync(join(evidence, name), readFileSync(join(root, name)), { mode: 0o600 });
    }
    if (success && !cleanupErrors.length) rmSync(root, { recursive: true, force: true });
    const packet = {
      success,
      cleanupConfirmed: success && !cleanupErrors.length && !existsSync(root),
      retainedRoot: existsSync(root) ? root : null,
      failure: failure instanceof Error ? failure.message : failure ? 'unknown' : null,
      cleanupErrors: cleanupErrors.map((error) =>
        error instanceof Error ? error.message : 'unknown',
      ),
      facts,
      modelRequests,
      titleRequests,
      observerReads,
      scope:
        'Default production ask_user via compatible loopback Provider and temporary credential backend; canonical three questions with explicit closed text Custom; source-free development candidate; shared three-platform 80x24 driver, actual macOS only; no native vault, paid Provider or installed/platform qualification',
    };
    writeFileSync(join(evidence, 'result.json'), JSON.stringify(packet, null, 2), { mode: 0o600 });
    console.error(
      JSON.stringify({
        evidence,
        success,
        cleanupConfirmed: packet.cleanupConfirmed,
        retainedRoot: packet.retainedRoot,
      }),
    );
  }
  if (cleanupErrors.length)
    throw new AggregateError(cleanupErrors, 'owned_question_cleanup_unconfirmed');
  if (failure) throw failure;
}, 180000);
