import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { type AgentRuntime, createRuntime, prepareOutputDirectory } from '@kite-ai/agent';
import { createArtifactStore } from '@kite-ai/agent/artifacts';
import { createTemporaryCredentialBackend } from '@kite-ai/agent/config';
import { selectProfile } from '@kite-ai/agent/profile';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import type { ChangeEvent } from '@kite-ai/agent/storage';
import { createClient } from '@kite-ai/client';
import { discoverInstalledWindowsGitBash } from '../../../../packages/agent/src/jobs/windows-git-bash';
import { privateDirectory } from '../../../../tests/fixtures/test-filesystem';
import {
  closeWorktreeFixture,
  verifyWorktreeExecutionEvidence,
  worktreeToolContents,
} from '../../../../tests/fixtures/worktree-execution-evidence';
import { persistentWorktreeDirectory } from '../../../../tests/fixtures/worktree-filesystem';
import { startService } from '../../src';
import { createDefaultProcessConfiguration } from '../../src/configuration';
import { routeId } from '../../src/user-configuration';
import { createWorktreeHost } from '../../src/worktree-host';
import { legacyWorktreeModel } from '../fixtures/legacy-worktree-model';
import { initializeLivePermissionFixture } from '../fixtures/live-permission-fixture';
import { localModelConfiguration } from '../fixtures/user-configuration-fixture';

const onWindows = process.platform === 'win32' && process.arch === 'x64';
const native = process.platform === 'darwin' || onWindows ? test : test.skip;
const nativeGit = onWindows ? Bun.which('git')! : '/usr/bin/git';
function git(cwd: string, ...args: string[]) {
  const result = Bun.spawnSync([nativeGit, ...args], {
    cwd,
    env: {
      PATH: onWindows ? process.env.PATH! : '/usr/bin:/bin',
      ...(onWindows ? { SystemRoot: process.env.SystemRoot!, USERPROFILE: cwd } : {}),
      HOME: cwd,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: onWindows ? 'NUL' : '/dev/null',
    },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  if (result.exitCode) throw new Error(`fixture_git:${result.stderr.toString()}`);
  return result.stdout.toString().trim();
}
native(
  'only git.worktree reaches real Shell Jobs for list/create/remove with original cwd and replay protection',
  async () => {
    const root = persistentWorktreeDirectory('kite-service-worktree-');
    const source = join(root, 'source'),
      target = join(root, onWindows ? "中文 target with quote'" : "中文 target\nwith quote'");
    mkdirSync(source);
    git(source, 'init', '-b', 'main');
    git(source, 'config', 'user.name', 'Worktree Fixture');
    git(source, 'config', 'user.email', 'worktree@example.invalid');
    writeFileSync(join(source, 'tracked.txt'), 'committed\n');
    if (onWindows) {
      writeFileSync(join(source, '.gitattributes'), 'tracked.txt text eol=lf\n');
      git(source, 'add', '.gitattributes');
    }
    git(source, 'add', 'tracked.txt');
    git(source, 'commit', '-m', 'initial');
    const head = git(source, 'rev-parse', 'HEAD');
    writeFileSync(join(source, 'tracked.txt'), 'local unstaged source\n');
    const profile = selectProfile({ dataRoot: join(root, 'data'), profile: 'worktree' });
    privateDirectory(profile.profilePath);
    privateDirectory(join(root, 'control'));
    const requestTools: string[][] = [];
    const consumedToolContents = new Set<string>();
    const requests: Record<string, unknown> = {
      list: { action: 'list' },
      scopeDenied: {
        action: 'create',
        path: target,
        new_branch: 'must-not-exist',
      },
      create: {
        action: 'create',
        path: target,
        new_branch: 'fixture-branch',
        filesystem: 'full_access',
      },
      remove: {
        action: 'remove',
        path: target,
        filesystem: 'full_access',
      },
      replay: {
        action: 'remove',
        path: target,
        filesystem: 'full_access',
      },
    };
    const server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      async fetch(request) {
        const body = (await request.json()) as {
          messages: { role: string; content: string }[];
          tools?: { function: { name: string } }[];
        };
        requestTools.push((body.tools ?? []).map((tool) => tool.function.name));
        for (const content of worktreeToolContents(body.messages))
          consumedToolContents.add(content);
        const last = body.messages.reduce(
          (found, message, index) =>
            message.role === 'user' && message.content.startsWith('新任务：') ? index : found,
          -1,
        );
        const action = body.messages[last]?.content.slice('新任务：'.length) ?? '';
        const discover = !requestTools.at(-1)!.includes('git_worktree');
        const done = body.messages
          .slice(last + 1)
          .some(
            (message) => message.role === 'tool' && !message.content.includes('"selected_tools"'),
          );
        const call = !done && requests[action];
        const delta = call
          ? {
              tool_calls: [
                {
                  index: 0,
                  id: discover ? `discover-${action}` : `call-${action}`,
                  type: 'function',
                  function: discover
                    ? { name: 'search_tools', arguments: JSON.stringify({ name: 'git_worktree' }) }
                    : { name: 'git_worktree', arguments: JSON.stringify(call) },
                },
              ],
            }
          : { content: 'Observed the original operation result.' };
        const chunk = (value: object, reason: string | null) =>
          `data: ${JSON.stringify({ id: 'local', object: 'chat.completion.chunk', created: 1, model: 'fixed', choices: [{ index: 0, delta: value, finish_reason: reason }] })}\n\n`;
        return new Response(
          chunk(delta, null) + chunk({}, call ? 'tool_calls' : 'stop') + 'data: [DONE]\n\n',
          { headers: { 'content-type': 'text/event-stream' } },
        );
      },
    });
    let store: Awaited<ReturnType<typeof openSqliteStore>> | undefined;
    let runtime: AgentRuntime | undefined;
    let directoryService: Awaited<ReturnType<typeof startService>> | undefined;
    let directoryClient: ReturnType<typeof createClient> | undefined;
    let bodyError: unknown;
    try {
      writeFileSync(
        join(profile.profilePath, 'config.jsonc'),
        JSON.stringify(
          localModelConfiguration(`http://127.0.0.1:${server.port}/v1`, {
            id: 'fixed',
            tools: ['git.worktree'],
          }),
        ),
      );
      const supervisor = await Bun.build({
        entrypoints: [
          join(
            import.meta.dir,
            '../../../../packages/agent/src/platform/process/shell-supervisor.ts',
          ),
        ],
        outdir: join(root, 'assets'),
        naming: 'shell-supervisor.js',
        target: 'bun',
      });
      expect(supervisor.success).toBe(true);
      const host = createDefaultProcessConfiguration({
        profile,
        userConfigurationPath: join(profile.profilePath, 'config.jsonc'),
        localCodex: false,
        credentialBackend: createTemporaryCredentialBackend(),
        shell: {
          platform: onWindows ? 'win32' : 'darwin',
          configurationId: 'worktree-service-fixture',
          env: onWindows
            ? {
                PATH: process.env.PATH!,
                SystemRoot: process.env.SystemRoot!,
                HOME: root,
                USERPROFILE: root,
                GIT_CONFIG_NOSYSTEM: '1',
                GIT_CONFIG_GLOBAL: 'NUL',
              }
            : { PATH: '/usr/bin:/bin', HOME: source },
          supervisorPath: onWindows
            ? resolve(
                import.meta.dir,
                '../../../../native/windows-sandbox-runner/target/release/kite-windows-runner.exe',
              )
            : supervisor.outputs[0]!.path,
          bunExecutable: process.execPath,
          shellExecutable: onWindows ? discoverInstalledWindowsGitBash().shell : '/bin/sh',
          ...(onWindows
            ? {
                windows: {
                  kind: 'native-git-bash' as const,
                  fullShellExecutable: discoverInstalledWindowsGitBash().shell,
                  stateRoot: join(root, 'control'),
                },
              }
            : {}),
          host: {
            controlBase: join(root, 'control'),
            // Match the default host: do not protect the parent of its own staging.
            protectedRoots: [join(root, 'control')],
            readonlyAssets: [join(root, 'assets')],
            runtimeReadOnlyRoots: [dirname(process.execPath)],
          },
        },
      });
      store = await openSqliteStore({ dataRoot: profile.dataRoot, profile: profile.profile });
      runtime = createRuntime({
        ...host,
        resolveRunConfiguration: legacyWorktreeModel(host.resolveRunConfiguration!),
        permissions: host.permissions!,
        store,
        artifacts: createArtifactStore({ profile, store }),
        outputCollections: {
          prepare: (context, identity) => prepareOutputDirectory(runtime!, context, identity),
        },
        processConcurrency: 1,
        modelConcurrency: 1,
      });
      host.permissionManagement!(runtime);
      const expectedStoreId = (await store.getMetadata()).storeId;
      const base = { expectedStoreId, subjectId: 'owner', sessionId: 's' };
      await runtime.createWorkspace({
        expectedStoreId,
        id: 'source',
        rootUri: pathToFileURL(source).href,
        name: 'source',
      });
      await runtime.createSession({
        ...base,
        workspaceId: 'source',
        commandId: 'session',
        title: 'Worktree',
      });
      await initializeLivePermissionFixture({
        runtime,
        profile,
        ...base,
        workspaceId: 'source',
        mode: 'full',
        trusted: true,
      });
      const results = [];
      const publicProfile = {
        dataRoot: profile.dataRoot,
        name: profile.profile,
        accessKey: 'worktree-directory',
      };
      directoryService = await startService({
        runtime,
        profile: publicProfile,
        buildId: 'worktree-directory',
        subjectId: 'owner',
      });
      directoryClient = createClient({
        endpoint: directoryService.endpoint,
        token: directoryService.bootstrap.token,
        bootstrap: directoryService.bootstrap,
        expected: { profile: publicProfile, apiMajor: 1, requiredCapabilities: ['sessions'] },
      });
      await directoryClient.connect();
      for (const action of ['list', 'scopeDenied', 'create', 'remove']) {
        let after = (await store.getMetadata()).lastChangeCursor;
        const timeline: ChangeEvent[] = [];
        await runtime.submitCommand({
          ...base,
          commandId: action,
          request: {
            kind: 'run.start',
            modelId: routeId('fixed', 'fixed'),
            content: `新任务：${action}`,
          },
        });
        let settled = false;
        const waiting = runtime.waitForCommand(action, { timeoutMs: 20000 }).finally(() => {
          settled = true;
        });
        for (;;) {
          const page = await runtime.getChanges({ after, limit: 200, sessionIds: ['s'] });
          timeline.push(...page.events);
          if (page.events.length) after = page.events.at(-1)!.cursor;
          if (settled && page.events.length === 0) break;
          await Bun.sleep(5);
        }
        const receipt = await waiting;
        expect(receipt, JSON.stringify(receipt)).toMatchObject({ status: 'applied' });
        const executions = await store.listExecutions('s');
        const tool = executions
          .filter((execution) => execution.definitionId === 'git.worktree')
          .at(-1)!;
        results.push(tool.result);
        await verifyWorktreeExecutionEvidence(store, 's', consumedToolContents);
        if (action === 'list') {
          // Corrupt reads of this original completed operation; never start replacement Jobs.
          const originalStore = store;
          const originalReads = {
            listExecutions: originalStore.listExecutions,
            listExtensionRecords: originalStore.listExtensionRecords,
            getCommand: originalStore.getCommand,
            getExecution: originalStore.getExecution,
            listExecutionOutput: originalStore.listExecutionOutput,
          };
          const wrongRef = {
            ...originalReads,
            async getExecution(id: string) {
              const row = await originalStore.getExecution(id);
              return row ? { ...row, originCommandId: 'foreign-command' } : row;
            },
          };
          const wrongRefError = await verifyWorktreeExecutionEvidence(wrongRef, 's').catch(
            (error: unknown) => error,
          );
          expect(wrongRefError).toMatchObject({
            message: expect.stringContaining('worktree_original_command_id'),
          });
          const missingOutput = {
            ...originalReads,
            async listExecutionOutput(
              input: Parameters<typeof originalStore.listExecutionOutput>[0],
            ) {
              const page = await originalStore.listExecutionOutput(input);
              return { ...page, items: [] };
            },
          };
          const missingOutputError = await verifyWorktreeExecutionEvidence(
            missingOutput,
            's',
          ).catch((error: unknown) => error);
          expect(missingOutputError).toMatchObject({ code: 'worktree_output_incomplete' });
          const missingContentError = await verifyWorktreeExecutionEvidence(
            store,
            's',
            new Set(),
          ).catch((error: unknown) => error);
          expect(missingContentError).toMatchObject({
            message: expect.stringContaining('worktree_full_result_not_consumed'),
          });
        }
        const jobs = executions.filter(
          (execution) =>
            execution.definitionId === 'shell.command' && execution.parentExecutionId === tool.id,
        );
        const eventIndex = (id: string, type: string) =>
          timeline.findIndex((event) => event.objectId === id && event.type === type);
        for (const job of jobs) {
          expect(eventIndex(job.id, 'execution.planned')).toBeGreaterThanOrEqual(0);
          expect(eventIndex(job.id, 'execution.running')).toBeGreaterThan(
            eventIndex(job.id, 'execution.dispatching'),
          );
          expect(eventIndex(job.id, 'execution.finished')).toBeGreaterThan(
            eventIndex(job.id, 'execution.running'),
          );
          expect(eventIndex(tool.id, 'execution.finished')).toBeGreaterThan(
            eventIndex(job.id, 'execution.finished'),
          );
        }
        if (jobs.length === 2)
          expect(eventIndex(jobs[1]!.id, 'execution.planned')).toBeGreaterThan(
            eventIndex(jobs[0]!.id, 'execution.finished'),
          );
        expect(
          timeline.filter(
            (event) => event.objectId === tool.id && event.type === 'execution.finished',
          ),
        ).toHaveLength(1);
        const continuation = executions
          .filter((execution) => execution.kind === 'model' && execution.originCommandId === action)
          .at(-1)!;
        expect(eventIndex(continuation.id, 'execution.planned')).toBeGreaterThan(
          eventIndex(tool.id, 'execution.finished'),
        );
        if (action === 'scopeDenied') {
          expect(jobs).toHaveLength(0);
          expect(tool.result).toMatchObject({
            outcome: 'failed',
            details: { mutation: 'not_started', cwdChanged: false },
          });
          expect(existsSync(target)).toBe(false);
          const branch = Bun.spawnSync(
            [nativeGit, 'show-ref', '--verify', '--quiet', 'refs/heads/must-not-exist'],
            { cwd: source },
          );
          expect(branch.exitCode).toBe(1);
          expect(
            (await directoryClient.listAllSessionDirectory())[0]?.activity?.hasCreatedWorktree,
          ).toBeUndefined();
          continue;
        }
        expect(tool.result, JSON.stringify({ action, result: tool.result })).toMatchObject({
          outcome: 'succeeded',
          details: { cwdChanged: false },
        });
        expect((await runtime.getWorkspace('source'))?.rootUri).toBe(pathToFileURL(source).href);
        expect(git(source, 'rev-parse', 'HEAD')).toBe(head);
        expect(readFileSync(join(source, 'tracked.txt'), 'utf8')).toBe('local unstaged source\n');
        if (action === 'create') {
          expect(git(target, 'rev-parse', 'HEAD')).toBe(head);
          expect(git(target, 'symbolic-ref', 'HEAD')).toBe('refs/heads/fixture-branch');
          expect(readFileSync(join(target, 'tracked.txt'), 'utf8')).toBe('committed\n');
        }
        expect(
          (await directoryClient.listAllSessionDirectory()).find((item) => item.session.id === 's')
            ?.activity?.hasCreatedWorktree,
        ).toBe(action === 'create' || action === 'remove' ? true : undefined);
      }
      expect(results).toHaveLength(4);
      requests.observeList = {
        action: 'observe',
        operation_ref: (results[0] as { details: { operation_ref: string } }).details.operation_ref,
      };
      await runtime.submitCommand({
        ...base,
        commandId: 'observe-list',
        request: {
          kind: 'run.start',
          modelId: routeId('fixed', 'fixed'),
          content: '新任务：observeList',
        },
      });
      expect((await runtime.waitForCommand('observe-list', { timeoutMs: 20000 })).status).toBe(
        'applied',
      );
      const observedList = (await store.listExecutions('s')).find(
        (row) => row.definitionId === 'git.worktree' && row.originCommandId === 'observe-list',
      );
      expect(observedList?.result).toMatchObject({
        outcome: 'succeeded',
        details: {
          action: 'observe',
          phase: 'completed',
          original_result: { outcome: 'succeeded', details: { action: 'list' } },
          jobs: [{ phase: 'query', execution: { status: 'succeeded' } }],
        },
      });
      expect(existsSync(target)).toBe(false);
      expect(git(source, 'rev-parse', 'fixture-branch')).toBe(head);
      // Same-path replacement is a new entity. Observation must never dispatch another removal.
      requests.replay = {
        action: 'observe',
        operation_ref: (results.at(-1) as { details: { operation_ref: string } }).details
          .operation_ref,
      };
      expect((requests.replay as { operation_ref: string }).operation_ref.length).toBe(26);
      git(source, 'worktree', 'add', '--detach', target, head);
      await runtime.submitCommand({
        ...base,
        commandId: 'replay',
        request: {
          kind: 'run.start',
          modelId: routeId('fixed', 'fixed'),
          content: '新任务：replay',
        },
      });
      expect((await runtime.waitForCommand('replay', { timeoutMs: 20000 })).status).toBe('applied');
      const executions = await store.listExecutions('s');
      expect(
        executions.filter((row) => row.definitionId === 'git.worktree').at(-1)?.result,
      ).toMatchObject({ outcome: 'succeeded', details: { action: 'observe', phase: 'completed' } });
      expect(git(target, 'rev-parse', 'HEAD')).toBe(head);
      await verifyWorktreeExecutionEvidence(store, 's', consumedToolContents);
      expect(executions.filter((row) => row.definitionId === 'shell.command')).toHaveLength(5);
      expect(
        requestTools.every(
          (names) => names.includes('git_worktree') && !names.includes('exec_command'),
        ),
      ).toBe(true);
      // This known fixture has no links, generated files or unretained commits.
      git(source, 'worktree', 'remove', target);
    } catch (error) {
      bodyError = error;
    } finally {
      directoryClient?.disposeNetwork();
      try {
        await directoryService?.close();
      } catch (error) {
        bodyError = bodyError
          ? new AggregateError([bodyError, error], 'worktree_directory_close_failed')
          : error;
      }
      await closeWorktreeFixture({ runtime, store, server }, bodyError);
    }
    // Retain the owned repository on disk so failure evidence is never recursively deleted.
  },
  90000,
);

test('registered workspace occupancy includes missing descendants and aliases during unrelated writes', async () => {
  const root = persistentWorktreeDirectory('kite-worktree-directory-');
  const store = await openSqliteStore({ dataRoot: join(root, 'data'), profile: 'test' });
  const runtime = createRuntime({
    store,
    permissions: {
      async authorize() {
        throw new Error('unexpected');
      },
    },
  });
  try {
    const { storeId: expectedStoreId } = await runtime.getMetadata();
    const host = createWorktreeHost(() => runtime);
    const register = (id: string, path: string) =>
      store.createWorkspace({ expectedStoreId, id, name: id, rootUri: pathToFileURL(path).href });
    const target = join(root, 'checkout');
    mkdirSync(target);
    const alias = join(root, 'alias');
    if (process.platform !== 'win32') symlinkSync(target, alias);
    const missing = join(process.platform === 'win32' ? target : alias, 'missing');
    await register('nested', missing);
    await Promise.all(
      Array.from({ length: 20 }, async (_, i) => {
        await register('other-' + i, join(root, 'other-' + i));
        expect((await host.readRegisteredWorkspaceRoots(target)).roots).toEqual([
          join(target, 'missing'),
        ]);
        expect((await host.readRegisteredWorkspaceRoots(join(root, 'free'))).roots).toEqual([]);
      }),
    );
  } finally {
    await runtime.close();
  }
});
