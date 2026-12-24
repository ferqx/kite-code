import { expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRuntime, prepareOutputDirectory } from '@kite-ai/agent';
import { createArtifactStore } from '@kite-ai/agent/artifacts';
import { createTemporaryCredentialBackend } from '@kite-ai/agent/config';
import { withBundledRipgrep } from '@kite-ai/agent/jobs/shell';
import { selectProfile } from '@kite-ai/agent/profile';
import { createWorkspaceSerialLocks } from '@kite-ai/agent/resources';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import type { ModelAdapter, ModelEvent } from '@kite-ai/ai';
import { readApprovalOptions } from '@kite-ai/client';
import { discoverInstalledWindowsGitBash } from '../../../../packages/agent/src/jobs/windows-git-bash';
import { requireUnelevatedWindowsUser } from '../../../../packages/agent/src/jobs/windows-shell';
import {
  createPrivateText,
  prepareWindowsSidecars,
  privateDirectory,
  temporaryDirectory,
} from '../../../../tests/fixtures/test-filesystem';
import { createDefaultProcessConfiguration } from '../../src/configuration';
import { minimalWindowsEnvironment } from '../../src/windows-shell-environment';
import { initializeLivePermissionFixture } from '../fixtures/live-permission-fixture';

const finish: Extract<ModelEvent, { type: 'finish' }> = {
  type: 'finish',
  reason: 'stop',
  usage: { inputTokens: 1, outputTokens: 1 },
};
test.skipIf(process.platform !== 'win32' || process.arch !== 'x64')(
  'original Git Bash runs ordinary Auto jobs directly and reviews only actual hazards',
  async () => {
    const root = temporaryDirectory('kite-bash-consent-');
    const cwd = join(root, 'workspace'),
      stateRoot = join(root, 'state');
    for (const path of [cwd, stateRoot, join(root, 'temp')]) privateDirectory(path);
    createPrivateText(
      join(cwd, 'owned-service.ts'),
      `import { renameSync } from 'node:fs';
const server = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  fetch: () => new Response('owned Shell service'),
});
await Bun.write('deadline-receipt', server.url.href);
renameSync('deadline-receipt', 'deadline-started');
await Bun.sleep(20_000);
await Bun.write('deadline-late', 'unexpected');
server.stop(true);
`,
    );
    const serviceCommand = `'${process.execPath.replaceAll('\\', '/').replaceAll("'", "'\\''")}' owned-service.ts`;
    const profile = selectProfile({ dataRoot: join(root, 'data'), profile: 'owned' });
    privateDirectory(profile.profilePath);
    const cfg = join(profile.profilePath, 'config.jsonc');
    // Use the actual Service reviewer and its OpenAI-compatible transport.
    // Only the final answer is controlled by this isolated provider.
    const reviews: Record<string, unknown>[] = [];
    let reply = 'reject',
      ordinary = 0,
      manual = 0;
    const provider = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      async fetch(request) {
        const body = (await request.json()) as {
          model: string;
          messages: { role: string; content: string }[];
          tools?: unknown[];
        };
        const payload = JSON.parse(body.messages.filter((m) => m.role === 'user').at(-1)!.content);
        reviews.push({ ...payload, toolCount: body.tools?.length ?? 0 });
        const frame = (delta: unknown, finishReason: string | null) =>
          `data: ${JSON.stringify({ id: 'windows-review', object: 'chat.completion.chunk', created: 1, model: body.model, choices: [{ index: 0, delta, finish_reason: finishReason }] })}\n\n`;
        return new Response(
          frame(
            {
              content: JSON.stringify(
                reply === 'malformed'
                  ? { decision: reply }
                  : {
                      risk: 'high',
                      authorization: reply === 'approve_once' ? 'high' : 'none',
                      scopeMatch: reply === 'ask_user' ? 'uncertain' : 'matched',
                      prohibited: reply === 'reject',
                      reason: 'Owned test decision',
                      recommendation: 'Inspect targets first.',
                    },
              ),
            },
            null,
          ) +
            frame({}, 'stop') +
            'data: [DONE]\n\n',
          { headers: { 'content-type': 'text/event-stream' } },
        );
      },
    });
    for (const name of ['allow', 'deny', 'unclear', 'invalid', 'cmd', 'powershell'])
      createPrivateText(join(cwd, `${name}.txt`), 'keep');

    createPrivateText(
      cfg,
      JSON.stringify({
        providers: {
          local: {
            type: 'openai-compatible',
            baseURL: provider.url.href + 'v1',
            models: { unused: {} },
          },
        },
        agent: {
          model: 'local:unused',
          tools: { mode: 'selected', include: ['shell.execute', 'shell.read', 'shell.stop'] },
        },
      }),
    );
    const { shell } = discoverInstalledWindowsGitBash();
    privateDirectory(join(cwd, '.git'));
    const init = Bun.spawnSync([Bun.which('git')!, 'init', '--quiet'], { cwd });
    expect(init.exitCode, init.stderr.toString()).toBe(0);
    createPrivateText(join(cwd, 'query.txt'), 'owned-query-input\n');
    let elevated = false;
    try {
      requireUnelevatedWindowsUser();
    } catch (error) {
      expect(error).toMatchObject({ message: 'windows_native_shell_elevated' });
      if (process.env.KITE_TEST_STANDARD_USER === '1') throw error;
      elevated = true;
    }
    const environment = minimalWindowsEnvironment(
      Object.fromEntries(
        Object.entries(process.env).filter(
          (entry): entry is [string, string] =>
            typeof entry[1] === 'string' &&
            !['HOME', 'USERPROFILE', 'TEMP', 'TMP'].includes(entry[0].toUpperCase()),
        ),
      ),
    );
    const host = createDefaultProcessConfiguration({
      profile,
      userConfigurationPath: cfg,
      ordinaryHostTools: true,
      localCodex: false,
      credentialBackend: createTemporaryCredentialBackend(),
      shell: {
        platform: 'win32',
        configurationId: 'windows-original-consent',
        env: {
          ...withBundledRipgrep(environment).env,
          HOME: root,
          USERPROFILE: root,
          TEMP: join(root, 'temp'),
          TMP: join(root, 'temp'),
          GIT_CONFIG_NOSYSTEM: '1',
          GIT_CONFIG_GLOBAL: 'NUL',
        },
        supervisorPath: resolve(
          import.meta.dir,
          '../../../../packages/agent/dist/platform/process/windows-shell/kite-windows-runner.exe',
        ),
        bunExecutable: process.execPath,
        shellExecutable: shell,
        windows: {
          kind: 'native-git-bash',
          stateRoot,
          fullShellExecutable: shell,
        },
        host: {
          controlBase: profile.coordinationPath,
          protectedRoots: [],
          readonlyAssets: [],
          runtimeReadOnlyRoots: [],
        },
      },
    });
    prepareWindowsSidecars(profile);
    const store = await openSqliteStore(profile);
    const expectedStoreId = (await store.getMetadata()).storeId;
    const locks = createWorkspaceSerialLocks(profile);
    host.bindWorkspaceSerialLocks?.(locks);
    let businessNext = false,
      command = '',
      fullAccess = false,
      preview = false,
      service = false;
    let previewSession: number | undefined;
    const previewOutput: string[] = [];
    const business: ModelAdapter = {
      async *stream(request, { signal }) {
        if (businessNext) {
          businessNext = false;
          yield {
            type: 'tool_call',
            id: crypto.randomUUID(),
            name: 'exec_command',
            arguments: JSON.stringify({
              cmd: command,
              wait_ms: preview ? 0 : service ? 1000 : 20000,
              ...(service ? { background: true } : {}),
              ...(fullAccess ? { filesystem: 'full_access', network: 'internet' } : {}),
            }),
          };
          yield { ...finish, reason: 'tool_calls' };
        } else {
          if (preview) {
            // A command may outlive the first wait. Observe the original session
            // until it exits. Never issue the command a second time.
            const reply = [...request.messages].reverse().find((m) => m.role === 'tool');
            const result = JSON.parse(String(reply?.content));
            previewSession ??= result.session_id;
            expect(typeof previewSession).toBe('number');
            expect(result.session_id).toBe(previewSession);
            previewOutput.push(result.output);
            if (!result.terminal || result.has_more) {
              yield {
                type: 'tool_call',
                id: crypto.randomUUID(),
                name: 'poll_command',
                arguments: JSON.stringify({ session_id: previewSession, wait_ms: 10000 }),
              };
              yield { ...finish, reason: 'tool_calls' };
              return;
            }
          }
          if (service && !signal.aborted)
            await new Promise<void>((resolve) => {
              signal.addEventListener('abort', () => resolve(), { once: true });
            });
          yield { type: 'text_delta', text: 'Done' };
          yield finish;
        }
      },
    };
    const runtime = createRuntime({
      ...host,
      store,
      permissions: host.permissions!,
      workspaceSerialLocks: locks,
      artifacts: createArtifactStore({ profile, store }),
      outputCollections: {
        prepare: (context, identity) => prepareOutputDirectory(runtime, context, identity),
      },
      resolveRunConfiguration: async (input) => {
        const selected = await host.resolveRunConfiguration!(input);
        return {
          ...selected,
          model: business,
        };
      },
    });
    host.permissionManagement?.(runtime);
    try {
      await runtime.createWorkspace({
        expectedStoreId,
        id: 'w',
        name: 'Owned',
        rootUri: pathToFileURL(cwd).href,
      });
      for (const mode of ['accept_edits', 'auto', 'full'] as const) {
        const sessionId = mode,
          identity = { expectedStoreId, sessionId, subjectId: 'owner' };
        await runtime.createSession({
          ...identity,
          commandId: 'create-' + mode,
          workspaceId: 'w',
          title: mode,
        });
        await initializeLivePermissionFixture({
          runtime,
          profile,
          ...identity,
          workspaceId: 'w',
          mode,
          trusted: true,
        });
        const file = mode + '.txt',
          path = join(cwd, file),
          cards = new Set<string>();
        const actual = () => (existsSync(path) ? readFileSync(path, 'utf8') : '');
        const standard = {
          approved: `printf x >> ${file}`,
          denied: `date +%A >> ${file}`,
          cancel: elevated ? 'date +%A' : serviceCommand,
          query: 'git status --short && rg owned-query-input query.txt',
          dry: 'git -C . clean -nd -- query.txt',
          clean: 'git -C . clean -fd -- query.txt',
          discard: 'rg owned-query-input query.txt >/dev/null',
          read: 'date +%A',
          native:
            'test -s /etc/profile && /usr/bin/printf OWNED | /usr/bin/tr A-Z a-z >> native.txt',
          preview:
            "powershell.exe -NoProfile -NonInteractive -Command 'Remove-Item -LiteralPath powershell.txt -WhatIf'",
          cmd: 'cmd.exe //c del cmd.txt',
          powershell:
            "powershell.exe -NoProfile -NonInteractive -Command 'Remove-Item -LiteralPath powershell.txt'",
          allow: 'rm allow.txt',
          deny: 'date +%A && rm deny.txt',
          unclear: 'rm unclear.txt',
          invalid: 'rm invalid.txt',
          outside: 'printf outside > ../outside.txt',
          externalAppend: 'printf outside >> ../outside.txt',
        };
        type Choice = keyof typeof standard;
        const hazards: Choice[] = [
          'clean',
          'cmd',
          'powershell',
          'allow',
          'deny',
          'unclear',
          'invalid',
          'outside',
          'externalAppend',
        ];
        const cases: Choice[] =
          mode === 'full'
            ? ['approved', 'cancel']
            : mode === 'auto'
              ? ['query', 'discard', 'dry', 'read', 'approved', 'native', 'preview', ...hazards]
              : ['approved', 'denied'];
        for (const [i, choice] of cases.entries()) {
          const before = actual(),
            id = mode + '-' + i;
          const review = hazards.includes(choice);
          const previousReviews = reviews.length;
          reply =
            choice === 'allow' || choice === 'clean'
              ? 'approve_once'
              : choice === 'unclear'
                ? 'ask_user'
                : choice === 'invalid'
                  ? 'malformed'
                  : 'reject';
          businessNext = true;
          fullAccess = choice === 'native';
          preview = choice === 'preview' && !elevated;
          service = choice === 'cancel' && !elevated;
          command = standard[choice];
          await runtime.submitCommand({
            ...identity,
            commandId: id,
            request: { kind: 'run.start', content: 'Run the owned fixture.' },
          });
          const started = Date.now();
          const deadline = started + (preview ? 60000 : 25000);
          let cancelled = false,
            answered = 0,
            settled = false;
          while (Date.now() < deadline) {
            const pending = (
              await store.listInteractions({ expectedStoreId, sessionId, state: 'pending' })
            ).interactions;
            for (const item of pending) {
              if (cards.has(item.id)) continue;
              cards.add(item.id);
              answered++;
              expect(mode === 'accept_edits', id).toBeTrue();
              expect(item.definitionId).toBe('shell.command');

              const [choiceView, sessionOption] = readApprovalOptions(item.request);
              expect(sessionOption).toBeUndefined();

              expect(choiceView?.kind).toBe('once');

              expect(structuredClone(item.request)).toMatchObject({
                input: { command },
                policy: {
                  windowsNativeUserProcess: true,
                  executionScope: { filesystem: 'full_access', network: 'internet' },
                },
                options: [
                  {
                    kind: 'once',
                    presentation: {
                      label: expect.stringContaining('当前 Windows 用户文件和网络（不限工作区）'),
                      details: expect.arrayContaining([expect.stringContaining('不限于工作区')]),
                    },
                  },
                ],
              });
              expect(actual()).toBe(before);
              await runtime.answerInteraction({
                ...identity,
                commandId: crypto.randomUUID(),
                presentationSessionId: sessionId,
                interactionId: item.id,
                expectedRevision: item.revision,
                answer:
                  mode === 'accept_edits' && choice === 'approved'
                    ? { kind: 'approval', decision: 'approve', optionId: 'once' }
                    : { kind: 'approval', decision: 'deny' },
              });
            }
            const run = (await store.getView(sessionId)).runs.find(
              (row) => row.originCommandId === id,
            );
            if (
              service &&
              run?.isActive &&
              !cancelled &&
              existsSync(join(cwd, 'deadline-started'))
            ) {
              const starter = (await store.listExecutions(sessionId)).find(
                (row) => row.rootWorkCommandId === id && row.definitionId === 'shell.execute',
              );
              if (!starter?.result) {
                await Bun.sleep(30);
                continue;
              }
              expect(starter.result).toMatchObject({
                details: { session_id: expect.any(Number), terminal: false },
              });
              const endpoint = new URL(readFileSync(join(cwd, 'deadline-started'), 'utf8'));
              expect(endpoint.hostname).toBe('127.0.0.1');
              const response = await fetch(endpoint, { signal: AbortSignal.timeout(1000) });
              expect(await response.text()).toBe('owned Shell service');
              cancelled = true;
              await runtime.cancelRun({
                ...identity,
                commandId: 'cancel-original-shell',
                runId: run.id,
              });
            }
            if (run && !run.isActive) {
              settled = true;
              break;
            }
            await Bun.sleep(30);
          }
          if (!settled) {
            const items = (await store.listExecutions(sessionId)).filter(
              (e) => e.rootWorkCommandId === id,
            );
            console.error('Unsettled Bash Job', id, {
              command,
              previewOutput,
              answered,
              cancelled,
              items: items.map((e) => [e.definitionId, e.status, e.result]),
            });
          }
          expect(settled, id).toBe(true);
          expect(
            (await store.listExecutions(sessionId)).some(
              (e) => e.definitionId === 'authorization.check',
            ),
          ).toBeFalse();
          expect(reviews.length, id).toBe(previousReviews + Number(review));
          if (mode === 'auto') {
            manual += answered;
            if (!review) ordinary++;
          }
          if (review) {
            expect(reviews.at(-1)).toMatchObject({
              purpose: 'dangerous_shell',
              command,
              toolCount: 0,
              windowsNativeUserProcess: true,
              scope: { filesystem: 'full_access', network: 'internet' },
              reasons: ['data_loss'],
            });
          }
          if (choice === 'query' || choice === 'discard' || choice === 'dry') {
            expect(answered, id).toBe(0);
            const job = (await store.listExecutions(sessionId)).find(
              (row) => row.rootWorkCommandId === id && row.definitionId === 'shell.command',
            );
            expect(job?.status, JSON.stringify(job?.result)).toBe('succeeded');
            expect(job?.reference).toMatchObject({
              confinement: { filesystem: 'read_only', network: 'none' },
            });
            const output = await store.listExecutionOutput({
              executionId: job!.id,
              afterSeq: '0',
              limit: 50,
            });
            const text = output.items
              .filter((item) => item.stream === 'stdout')
              .map((item) => item.content)
              .join('');
            if (choice === 'query') {
              expect(text).toContain('?? query.txt');
              expect(text).toContain('owned-query-input');
            } else if (choice === 'dry') {
              expect(text).toContain('query.txt');
              expect(readFileSync(join(cwd, 'query.txt'), 'utf8')).toContain('owned-query-input');
            } else expect(text).toBe('');
            continue;
          }
          expect(answered, id).toBe(Number(mode === 'accept_edits'));
          const job = (await store.listExecutions(sessionId)).find(
            (row) => row.rootWorkCommandId === id && row.definitionId === 'shell.command',
          );
          const refused =
            choice === 'denied' || (review && choice !== 'allow' && choice !== 'clean');
          if (refused) {
            expect(job?.authorization?.dispatched, id).toBe(false);
            expect(job?.status, id).toBe('failed');
            expect(actual()).toBe(before);
            expect(existsSync(join(root, 'outside.txt'))).toBeFalse();
            if (['deny', 'unclear', 'invalid', 'cmd', 'powershell'].includes(choice))
              expect(readFileSync(join(cwd, choice + '.txt'), 'utf8')).toBe('keep');
            continue;
          }
          if (elevated) {
            expect(job?.status, JSON.stringify(job?.result)).toBe('failed');
            expect(job?.result).toMatchObject({ content: 'windows_native_shell_elevated' });
            expect(actual()).toBe(before);
            expect(existsSync(join(cwd, 'native.txt'))).toBeFalse();
            expect(existsSync(join(cwd, 'allow.txt'))).toBeTrue();
            continue;
          }
          if (choice !== 'cancel') {
            expect(
              job?.status,
              JSON.stringify({ choice, result: job?.result, previewOutput }),
            ).toBe('succeeded');
            expect(job).toMatchObject({
              authorization: { dispatched: true },
              reference: {
                confinement: {
                  backend: 'windows-native-git-bash-job',
                  filesystem: 'full_access',
                  network: 'internet',
                },
              },
              result: {
                details: { cleanupConfirmed: true, processTreeStopped: true, exitCode: 0 },
              },
            });
          }
          expect(actual()).toBe(before + (choice === 'approved' ? 'x' : ''));
          if (preview) {
            expect(previewOutput.join('')).toContain('powershell.txt');
            expect(readFileSync(join(cwd, 'powershell.txt'), 'utf8')).toBe('keep');
            const rows = (await store.listExecutions(sessionId)).filter(
              (e) => e.rootWorkCommandId === id,
            );
            expect(rows.filter((e) => e.definitionId === 'shell.command')).toHaveLength(1);
            console.info('Installed Bash preview', {
              polls: rows.filter((e) => e.definitionId === 'shell.read').length,
              elapsedMs: Date.now() - started,
            });
          }
          if (choice === 'native')
            expect(readFileSync(join(cwd, 'native.txt'), 'utf8')).toBe('owned');
          if (choice === 'clean') expect(existsSync(join(cwd, 'query.txt'))).toBeFalse();
          if (choice === 'allow') expect(existsSync(join(cwd, 'allow.txt'))).toBeFalse();
          if (choice === 'read') {
            const output = await store.listExecutionOutput({
              executionId: job!.id,
              afterSeq: '0',
              limit: 20,
            });
            expect(
              output.items
                .filter(({ stream }) => stream === 'stdout')
                .map(({ content }) => content)
                .join('')
                .trim(),
            ).not.toBe('');
          }
          if (choice === 'cancel') {
            expect(cancelled).toBe(true);
            const endpoint = new URL(readFileSync(join(cwd, 'deadline-started'), 'utf8'));
            expect(endpoint.hostname).toBe('127.0.0.1');
            expect(existsSync(join(cwd, 'deadline-late'))).toBe(false);
            const rows = await store.listExecutions(sessionId);
            const parent = rows.find(
              (row) => row.rootWorkCommandId === id && row.definitionId === 'shell.execute',
            );
            const job = rows.find(
              (row) => row.parentExecutionId === parent?.id && row.definitionId === 'shell.command',
            );
            expect(job?.result).toMatchObject({
              outcome: 'cancelled',
              details: { cleanupConfirmed: true, processTreeStopped: true },
            });
            await expect(fetch(endpoint, { signal: AbortSignal.timeout(1000) })).rejects.toThrow();
          }
        }
      }
      expect(existsSync(join(stateRoot, 'runtime'))).toBe(false);
    } finally {
      provider.stop(true);
      await runtime.close();
      await store.close();
      await locks.close();
    }
    // A cold host can observe the settled approvals and results. Observation is not
    // new launch authority and must not rerun either the approved or the refused command.
    prepareWindowsSidecars(profile);
    const coldStore = await openSqliteStore(profile);
    const cold = createRuntime({ store: coldStore, permissions: host.permissions! });
    try {
      for (const sessionId of ['accept_edits', 'auto', 'full']) {
        expect((await cold.getView(sessionId)).runs.every((run) => !run.isActive)).toBe(true);
        expect(
          (await cold.listInteractions({ expectedStoreId, sessionId, state: 'pending' }))
            .interactions,
        ).toEqual([]);
        expect(
          (await cold.listInteractions({ expectedStoreId, sessionId })).interactions,
        ).toHaveLength(sessionId === 'accept_edits' ? 2 : 0);
        if (elevated) {
          expect(existsSync(join(cwd, `${sessionId}.txt`))).toBeFalse();
          continue;
        }
        expect(readFileSync(join(cwd, `${sessionId}.txt`), 'utf8')).toBe('x');
      }
      expect(existsSync(join(cwd, 'deadline-late'))).toBe(false);
      if (!elevated) expect(readFileSync(join(cwd, 'native.txt'), 'utf8')).toBe('owned');
      expect(existsSync(join(cwd, 'allow.txt'))).toBe(elevated);
      for (const name of ['cmd', 'powershell'])
        expect(readFileSync(join(cwd, name + '.txt'), 'utf8')).toBe('keep');
      expect(existsSync(join(cwd, 'query.txt'))).toBe(elevated);
      expect(reviews).toHaveLength(9);
      expect({ ordinary, manual }).toEqual({ ordinary: 7, manual: 0 });
      console.info('Installed Bash Auto', { elevated, reviews: reviews.length, ordinary, manual });
    } finally {
      await cold.close();
      await coldStore.close();
    }
  },
  120000,
);
