import { expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRuntime, prepareOutputDirectory } from '@kite-ai/agent';
import { createArtifactStore } from '@kite-ai/agent/artifacts';
import { createTemporaryCredentialBackend } from '@kite-ai/agent/config';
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
import { initializeLivePermissionFixture } from '../fixtures/live-permission-fixture';

const finish: Extract<ModelEvent, { type: 'finish' }> = {
  type: 'finish',
  reason: 'stop',
  usage: { inputTokens: 1, outputTokens: 1 },
};
test.skipIf(process.platform !== 'win32' || process.arch !== 'x64')(
  'Git Shell binds the installed user process to one decision on the exact Job',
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
    createPrivateText(
      cfg,
      JSON.stringify({
        providers: {
          local: {
            type: 'openai-compatible',
            baseURL: 'http://127.0.0.1:9/v1',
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
          SystemRoot: process.env.SystemRoot!,
          PATH: process.env.PATH!,
          HOME: root,
          USERPROFILE: root,
          TEMP: join(root, 'temp'),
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
      service = false;
    const business: ModelAdapter = {
      async *stream(_request, { signal }) {
        if (businessNext) {
          businessNext = false;
          yield {
            type: 'tool_call',
            id: crypto.randomUUID(),
            name: 'exec_command',
            arguments: JSON.stringify({
              cmd: command,
              wait_ms: service ? 1000 : 20000,
              ...(service ? { background: true } : {}),
              ...(fullAccess ? { filesystem: 'full_access', network: 'internet' } : {}),
            }),
          };
          yield { ...finish, reason: 'tool_calls' };
        } else {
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
        const cases =
          mode === 'full'
            ? ['approved', 'cancel']
            : mode === 'auto'
              ? [
                  'query',
                  'discard',
                  'read',
                  'approved',
                  'denied',
                  'outside',
                  'critical',
                  'native',
                  'native-high',
                  'native-critical',
                ]
              : ['approved', 'denied'];
        for (const [i, choice] of cases.entries()) {
          const before = actual(),
            id = mode + '-' + i;
          businessNext = true;
          fullAccess = choice.startsWith('native');
          service = choice === 'cancel' && !elevated;
          command = fullAccess
            ? `printf x >> ../${choice}.txt`
            : service
              ? serviceCommand
              : choice === 'query'
                ? 'git status --short && rg owned-query-input query.txt'
                : choice === 'discard'
                  ? 'rg owned-query-input query.txt >/dev/null'
                  : choice === 'read'
                    ? 'date +%A'
                    : choice === 'outside'
                      ? 'printf outside > ../outside.txt'
                      : choice === 'denied' || choice === 'critical'
                        ? `date +%A >> ${file}`
                        : `printf x >> ${file}`;
          await runtime.submitCommand({
            ...identity,
            commandId: id,
            request: { kind: 'run.start', content: 'Run the owned fixture.' },
          });
          const deadline = Date.now() + 25000;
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
                answer: ['approved', 'read', 'native'].includes(choice)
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
          if (choice === 'query' || choice === 'discard') {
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
            } else expect(text).toBe('');
            continue;
          }
          expect(answered, id).toBe(mode === 'full' ? 0 : 1);
          if (elevated && (mode === 'full' || ['approved', 'read', 'native'].includes(choice))) {
            const job = (await store.listExecutions(sessionId)).find(
              (row) => row.rootWorkCommandId === id && row.definitionId === 'shell.command',
            );
            expect(job?.status, JSON.stringify(job?.result)).toBe('failed');
            expect(job?.result).toMatchObject({ content: 'windows_native_shell_elevated' });
            expect(actual()).toBe(before);
            expect(existsSync(join(root, 'native.txt'))).toBeFalse();
            continue;
          }
          if (choice === 'approved') {
            const job = (await store.listExecutions(sessionId)).find(
              (row) => row.rootWorkCommandId === id && row.definitionId === 'shell.command',
            );
            expect(job?.status, JSON.stringify(job?.result)).toBe('succeeded');
            expect(job?.reference).toMatchObject({
              confinement: {
                backend: 'windows-native-git-bash-job',
                filesystem: 'full_access',
                network: 'internet',
              },
            });
          }
          expect(actual()).toBe(before + (choice === 'approved' ? 'x' : ''));
          if (fullAccess) {
            const job = (await store.listExecutions(sessionId)).find(
              (row) => row.rootWorkCommandId === id && row.definitionId === 'shell.command',
            );
            if (choice === 'native') {
              expect(readFileSync(join(root, 'native.txt'), 'utf8')).toBe('x');
              expect(job).toMatchObject({
                status: 'succeeded',
                authorization: { dispatched: true },
                reference: {
                  confinement: {
                    backend: 'windows-native-git-bash-job',
                    filesystem: 'full_access',
                    network: 'internet',
                  },
                },
                result: { details: { cleanupConfirmed: true, processTreeStopped: true } },
              });
            } else {
              expect(existsSync(join(root, `${choice}.txt`))).toBe(false);
              expect(job?.authorization?.dispatched).toBe(false);
              expect(job?.status).toBe('failed');
            }
          }
          if (choice === 'outside') {
            const job = (await store.listExecutions(sessionId)).find(
              (row) => row.rootWorkCommandId === id && row.definitionId === 'shell.command',
            );
            expect(job?.authorization?.dispatched).toBe(false);
            expect(existsSync(join(root, 'outside.txt'))).toBe(false);
          }
          if (choice === 'read') {
            const job = (await store.listExecutions(sessionId)).find(
              (row) => row.rootWorkCommandId === id && row.definitionId === 'shell.command',
            );
            expect(job?.status, JSON.stringify(job?.result)).toBe('succeeded');
            expect(job?.result).toMatchObject({
              details: { exitCode: 0, cleanupConfirmed: true, processTreeStopped: true },
            });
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
        ).toHaveLength(sessionId === 'full' ? 0 : sessionId === 'auto' ? 8 : 2);
        if (elevated) {
          expect(existsSync(join(cwd, `${sessionId}.txt`))).toBeFalse();
          continue;
        }
        expect(readFileSync(join(cwd, `${sessionId}.txt`), 'utf8')).toBe('x');
      }
      expect(existsSync(join(cwd, 'deadline-late'))).toBe(false);
      if (!elevated) expect(readFileSync(join(root, 'native.txt'), 'utf8')).toBe('x');
    } finally {
      await cold.close();
      await coldStore.close();
    }
  },
  120000,
);
