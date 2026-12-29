import { expect, spyOn, test } from 'bun:test';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRuntime, prepareOutputDirectory } from '@kite-ai/agent';
import { createArtifactStore } from '@kite-ai/agent/artifacts';
import { createTemporaryCredentialBackend } from '@kite-ai/agent/config';
import type { Json, ToolResult } from '@kite-ai/agent/extensions';
import { selectProfile } from '@kite-ai/agent/profile';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import { Git } from '../../../../packages/agent/src/tools/git-worktree/git';
import { windowsShellFixture } from '../../../../packages/agent/test/fixtures/windows-shell-runtime';
import { fixtureReviewRequest } from '../../../../tests/fixtures/authorization-review-request';
import { privateDirectory } from '../../../../tests/fixtures/test-filesystem';
import {
  closeWorktreeFixture,
  verifyWorktreeExecutionEvidence,
  worktreeToolContents,
} from '../../../../tests/fixtures/worktree-execution-evidence';
import { persistentWorktreeDirectory } from '../../../../tests/fixtures/worktree-filesystem';
import { createChildConfiguration } from '../../src/child-configuration';
import { createDefaultProcessConfiguration } from '../../src/configuration';
import { defaultTaskRoles } from '../../src/task-configuration';
import { routeId } from '../../src/user-configuration';
import { assignmentReply, historyReview } from '../fixtures/history-review';
import { legacyWorktreeModel } from '../fixtures/legacy-worktree-model';
import { initializeLivePermissionFixture } from '../fixtures/live-permission-fixture';
import { localModelConfiguration } from '../fixtures/user-configuration-fixture';
import { nativeWithDefaultHome } from './worktree-home.fixture';

const native = ['darwin', 'win32'].includes(process.platform) ? test : test.skip;
const receipt = (value: Json | null | undefined) => value as unknown as ToolResult | undefined;
type Call = { name: string; arguments: object };
async function until<T>(
  read: () => Promise<T | null>,
  label: string,
  timeoutMs = 20000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (value !== null) return value;
    if (Date.now() >= deadline) throw Error(`worktree_permission_fixture_timeout:${label}`);
    await Bun.sleep(10);
  }
}
async function fixture(
  requirePlan = false,
  defaultRootCase = false,
  moveBase = false,
  history?: ReturnType<typeof historyReview>,
) {
  const root = defaultRootCase
    ? process.env.KITE_WORKTREE_HOME_ROOT
    : persistentWorktreeDirectory('kite-worktree-policy-');
  if (!root) throw Error('default_worktree_isolated_home_required');
  const home = join(root, 'home');
  const defaultRoot = join(home, '.kite-code', 'worktrees');
  if (defaultRootCase) {
    if (homedir() !== home || process.env.HOME !== home || process.env.USERPROFILE !== home)
      throw Error('default_worktree_isolated_home_mismatch');
    const stat = lstatSync(home);
    if (
      !stat.isDirectory() ||
      stat.isSymbolicLink() ||
      stat.uid !== process.getuid!() ||
      realpathSync(home) !== home
    )
      throw Error('default_worktree_isolated_home_not_owned_directory');
  }
  const source = join(root, 'source'),
    target = join(root, 'target');
  mkdirSync(source);
  const windows = process.platform === 'win32' ? await windowsShellFixture() : undefined;
  const gitExecutable = windows ? windows.fullGit : '/usr/bin/git';
  const environment = windows
    ? Object.fromEntries(
        Object.entries(process.env).filter(
          (entry): entry is [string, string] =>
            typeof entry[1] === 'string' &&
            [
              'SYSTEMROOT',
              'WINDIR',
              'USERPROFILE',
              'HOMEDRIVE',
              'HOMEPATH',
              'TEMP',
              'TMP',
              'PATH',
            ].includes(entry[0].toUpperCase()),
        ),
      )
    : { PATH: '/usr/bin:/bin' };
  const git = (...args: string[]) => {
    const result = Bun.spawnSync([gitExecutable, ...args], {
      cwd: source,
      env: {
        ...environment,
        HOME: source,
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_CONFIG_GLOBAL: windows ? 'NUL' : '/dev/null',
        GIT_TERMINAL_PROMPT: '0',
      },
      stdout: 'pipe',
      stderr: 'pipe',
    });
    if (result.exitCode) throw Error(`fixture_git:${result.stderr.toString()}`);
    return result.stdout.toString().trim();
  };
  git('init', '-qb', 'main');
  git('config', 'user.name', 'Worktree Permission Fixture');
  git('config', 'user.email', 'worktree@example.invalid');
  writeFileSync(join(source, 'tracked.txt'), 'committed\n');
  git('add', '.');
  git('commit', '-qm', 'base');
  const profile = selectProfile({
    dataRoot: defaultRootCase ? join(home, '.kite-code', 'unified-agent') : join(root, 'data'),
    profile: 'fixture',
  });
  privateDirectory(profile.profilePath);
  const control = defaultRootCase ? profile.coordinationPath : join(root, 'control');
  privateDirectory(control);
  const checks: Record<string, unknown>[] = [];
  const assignments: string[] = [];
  const consumedToolContents = new Set<string>();
  let store!: Awaited<ReturnType<typeof openSqliteStore>>;
  let runtime!: ReturnType<typeof createRuntime>;
  const reviewObservations: { rootExists: boolean; jobs: number }[] = [];
  let defaultTarget: string | undefined;
  const steps = new Map<string, number>();
  const seen: string[] = [];
  const calls = (scenario: string): Call[] => {
    const writeScope = { filesystem: 'full_access' };
    if (scenario === 'external-use')
      return [{ name: 'git_worktree', arguments: { action: 'use', path: target } }];
    if (scenario === 'repeat-create')
      return [
        {
          name: 'git_worktree',
          arguments: { action: 'create', new_branch: 'repeat', path: join(root, 'guess') },
        },
      ];
    if (scenario.startsWith('default-create'))
      return [
        {
          name: 'git_worktree',
          arguments: {
            action: 'create',

            new_branch: scenario,
            ...(scenario === 'default-create-workspace'
              ? { filesystem: 'workspace_write' }
              : writeScope),
          },
        },
      ];
    if (scenario.startsWith('default-remove')) {
      if (!defaultTarget) throw Error('default_worktree_receipt_missing');
      return [
        {
          name: 'git_worktree',
          arguments: {
            action: 'remove',

            path: defaultTarget,
            ...(scenario.endsWith('-workspace') ? { filesystem: 'workspace_write' } : writeScope),
          },
        },
      ];
    }
    if (scenario === 'parent-worker-auto' || scenario === 'parent-worker-manual')
      return [
        {
          name: 'spawn_agent',
          arguments: { task_name: scenario, message: `WORKTREE_WRITABLE:${scenario.slice(14)}` },
        },
      ];
    if (scenario === 'auto-list') return [{ name: 'git_worktree', arguments: { action: 'list' } }];
    if (scenario === 'auto-create')
      return [
        {
          name: 'git_worktree',
          arguments: {
            action: 'create',

            path: target,
            ...writeScope,
          },
        },
      ];
    if (scenario === 'auto-remove' || scenario === 'workspace-remove')
      return [
        {
          name: 'git_worktree',
          arguments: {
            action: 'remove',

            path: target,
            ...(scenario === 'workspace-remove' ? { filesystem: 'workspace_write' } : writeScope),
          },
        },
      ];
    if (scenario === 'dirty-remove' || scenario === 'registered-remove')
      return [
        {
          name: 'git_worktree',
          arguments: { action: 'remove', path: target, ...writeScope },
        },
      ];
    if (scenario === 'overlap-create' || scenario === 'workspace-create')
      return [
        {
          name: 'git_worktree',
          arguments: {
            action: 'create',

            path:
              scenario === 'overlap-create'
                ? join(source, 'nested-worktree')
                : join(root, 'outside-write-scope'),
            ...(scenario === 'workspace-create' ? { filesystem: 'workspace_write' } : writeScope),
          },
        },
      ];
    if (scenario.startsWith('parent-'))
      return [
        {
          name: 'spawn_agent',
          arguments: {
            task_name: scenario,
            agent_type: scenario.slice(7),
            message: `WORKTREE_CHILD:${scenario.slice(7)}`,
          },
        },
      ];
    if (scenario.startsWith('child-'))
      return [
        { name: 'git_worktree', arguments: { action: 'list' } },
        {
          name: 'git_worktree',
          arguments: {
            action: 'create',

            path: join(root, `${scenario}-target`),
            ...writeScope,
          },
        },
        {
          name: 'git_worktree',
          arguments: {
            action: 'remove',

            path: target,
            ...writeScope,
          },
        },
      ];
    if (scenario === 'planning')
      return [
        { name: 'git_worktree', arguments: { action: 'list' } },
        {
          name: 'git_worktree',
          arguments: {
            action: 'create',

            path: target,
            ...writeScope,
          },
        },
      ];
    throw Error(`unknown_worktree_permission_case:${scenario}`);
  };
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      const body = (await request.json()) as { messages: { role: string; content: string }[] };
      const users = body.messages
        .filter((message) => message.role === 'user')
        .map((message) => message.content);
      let authorization: Record<string, unknown> | undefined;
      for (const value of users) {
        try {
          const decoded = fixtureReviewRequest(value);
          if (decoded?.purpose === 'authorization_check' || decoded?.purpose === 'tool_action')
            authorization = decoded;
        } catch {}
      }
      for (const content of worktreeToolContents(body.messages)) consumedToolContents.add(content);
      let script: Call[] = [];
      let content = 'Observed the original worktree result.';
      const packet = users.at(-1);
      if (packet?.startsWith('Recorded events\n')) {
        const op = JSON.parse(packet.split('\n').at(-1)!);
        expect(op.domain).toBe('delegation');
        assignments.push(op.operation);
        content = assignmentReply();
      } else if (authorization) {
        if (defaultRootCase)
          reviewObservations.push({
            rootExists: existsSync(defaultRoot),
            jobs: (await store.listExecutions('default-create')).filter((row) => row.kind === 'job')
              .length,
          });
        checks.push(authorization);
        content =
          authorization.purpose === 'tool_action'
            ? JSON.stringify({
                risk: 'medium',
                authorization: 'high',
                prohibited: false,
                scopeMatch: 'matched',
                reason: 'Create the requested worktree',
                recommendation: 'Check the target.',
              })
            : JSON.stringify({
                decision: 'approve_once',
                reason: 'Exact fixture worktree action is authorized.',
              });
      } else {
        const child = users.join('\n').match(/WORKTREE_CHILD:(explore)/)?.[1];
        const writable = users.join('\n').match(/WORKTREE_WRITABLE:(auto|manual)/)?.[1];
        const parent = users.join('\n').match(/WORKTREE_CASE:([a-z-]+)/)?.[1];
        const scenario = writable ? `writable-${writable}` : child ? `child-${child}` : parent;
        if (!scenario) throw Error(`worktree_permission_case_missing:${JSON.stringify(users)}`);
        seen.push(scenario);
        const step = steps.get(scenario) ?? 0;
        steps.set(scenario, step + 1);
        if (writable && step < 2) {
          if (defaultRootCase && step === 1) {
            const parentSession = `parent-worker-${writable}`;
            const carrier = (await store.listExecutions(parentSession)).find(
              (row) => row.definitionId === 'agent/general',
            );
            const created = carrier?.childSessionId
              ? (await store.listExecutions(carrier.childSessionId)).find(
                  (row) => row.definitionId === 'git.worktree',
                )
              : undefined;
            const details = receipt(created?.result)?.details as Record<string, Json> | undefined;
            if (
              receipt(created?.result)?.outcome !== 'succeeded' ||
              typeof details?.path !== 'string'
            )
              throw Error(
                'default_child_worktree_receipt_missing:' +
                  JSON.stringify(created?.result ?? null).slice(0, 600),
              );
            defaultTarget = details.path;
          }
          script = [
            {
              name: 'git_worktree',
              arguments: {
                action: step === 0 ? 'create' : 'remove',
                ...(defaultRootCase
                  ? step === 1
                    ? { path: defaultTarget }
                    : {}
                  : { path: target }),
                filesystem: 'full_access',
                ...(step === 0 ? { new_branch: `${scenario}-branch` } : {}),
              },
            },
          ];
        } else if (scenario === 'repeat-create' && step === 1) {
          script = [
            {
              name: 'git_worktree',
              arguments: {
                action: 'create',
                new_branch: 'repeat',
                path: join(root, 'second-guess'),
              },
            },
          ];
        } else if (!writable && step === 0) script = calls(scenario);
      }
      const delta = script.length
        ? {
            tool_calls: script.map((call, index) => ({
              index,
              id: `call-${seen.at(-1)}-${index}`,
              type: 'function',
              function: { name: call.name, arguments: JSON.stringify(call.arguments) },
            })),
          }
        : { content };
      const chunk = (value: object, reason: string | null) =>
        `data: ${JSON.stringify({ id: 'fixed', object: 'chat.completion.chunk', created: 1, model: 'fixed', choices: [{ index: 0, delta: value, finish_reason: reason }] })}\n\n`;
      return new Response(
        `${chunk(delta, null)}${chunk({}, script.length ? 'tool_calls' : 'stop')}data: [DONE]\n\n`,
        { headers: { 'content-type': 'text/event-stream' } },
      );
    },
  });
  try {
    const config = defaultRootCase
      ? join(home, '.kite-code', 'kite-code.jsonc')
      : join(profile.profilePath, 'config.jsonc');
    writeFileSync(
      config,
      JSON.stringify(
        localModelConfiguration(`http://127.0.0.1:${server.port}/v1`, {
          id: 'fixed',
          tools: ['git.worktree', 'task.spawn'],
        }),
      ),
    );
    const built = await Bun.build({
      entrypoints: [
        join(
          import.meta.dir,
          '../../../../packages/agent/src/platform/process/shell-supervisor.ts',
        ),
      ],
      outdir: join(root, 'assets'),
      target: 'bun',
      naming: 'shell-supervisor.js',
    });
    expect(built.success).toBe(true);
    const host = createDefaultProcessConfiguration({
      profile,
      userConfigurationPath: config,
      localCodex: false,
      browser: false,
      credentialBackend: createTemporaryCredentialBackend(),
      ...(requirePlan ? { planning: { requirePlan: true } } : {}),
      shell: {
        platform: windows ? 'win32' : 'darwin',
        configurationId: 'worktree-permission-fixture',
        env: { ...environment, HOME: defaultRootCase ? home : source },
        supervisorPath: windows?.runner ?? built.outputs[0]!.path,
        bunExecutable: process.execPath,
        shellExecutable: windows?.shell ?? '/bin/sh',
        ...(windows
          ? {
              windows: {
                fullShellExecutable: windows.fullShell,
                stateRoot: windows.stateRoot,
              },
            }
          : {}),
        host: {
          controlBase: control,
          protectedRoots: [],
          readonlyAssets: [],
          runtimeReadOnlyRoots: [],
        },
      },
    });
    store = await openSqliteStore(profile);
    runtime = createRuntime({
      ...host,
      resolveRunConfiguration: legacyWorktreeModel(async (input) => {
        const binding = await host.resolveRunConfiguration!(input);
        return history?.select(binding) ?? binding;
      }),
      resolveChildRunConfiguration: legacyWorktreeModel(host.resolveChildRunConfiguration!),
      permissions: host.permissions!,
      store: moveBase
        ? new Proxy(store, {
            get(target, key) {
              if (key !== 'markDispatching') return Reflect.get(target, key);
              return async (input: Parameters<typeof store.markDispatching>[0]) => {
                const result = await target.markDispatching(input);
                if (
                  result.definitionId === 'git.worktree' &&
                  input.authorization.actionReviewBinding
                )
                  git('commit', '--allow-empty', '-qm', 'fixture base changed');
                return result;
              };
            },
          })
        : store,
      artifacts: createArtifactStore({ profile, store }),
      outputCollections: {
        prepare: (context, identity) => prepareOutputDirectory(runtime, context, identity),
      },
      processConcurrency: 1,
      modelConcurrency: 1,
    });
    host.permissionManagement!(runtime);
    const expectedStoreId = (await store.getMetadata()).storeId;
    await runtime.createWorkspace({
      expectedStoreId,
      id: 'source',
      rootUri: pathToFileURL(source).href,
      name: 'source',
    });
    async function run(scenario: string, mode: 'accept_edits' | 'auto' | 'full') {
      if (scenario.startsWith('default-remove')) {
        const created = (await store.listExecutions(scenario.replace('remove', 'create'))).find(
          (row) => row.definitionId === 'git.worktree',
        );
        const details = receipt(created?.result)?.details as Record<string, Json> | undefined;
        if (receipt(created?.result)?.outcome !== 'succeeded' || typeof details?.path !== 'string')
          throw Error('default_worktree_receipt_missing');
        defaultTarget = details.path;
      }
      const base = { expectedStoreId, subjectId: 'owner', sessionId: scenario };
      await runtime.createSession({
        ...base,
        workspaceId: 'source',
        commandId: `create-${scenario}`,
        title: scenario,
      });
      await initializeLivePermissionFixture({
        runtime,
        profile,
        ...base,
        workspaceId: 'source',
        mode,
        trusted: true,
      });
      await runtime.submitCommand({
        ...base,
        commandId: scenario,
        request: {
          kind: 'run.start',
          modelId: routeId('fixed', 'fixed'),
          content: `WORKTREE_CASE:${scenario}`,
        },
      });
      const approvals: string[] = [];
      if (mode === 'accept_edits') {
        await until(async () => {
          const pending = await runtime.listInteractions({
            expectedStoreId,
            sessionId: scenario,
            state: 'pending',
          });
          for (const card of pending.interactions) {
            if (approvals.includes(card.id)) continue;
            expect(card.kind).toBe('approval');
            expect(card.definitionId).toBe('git.worktree');
            expect(card.definitionVersion).toBe('1');
            const execution = await store.getExecution(card.executionId);
            expect(execution).toMatchObject({
              kind: 'tool',
              status: 'planned',
              authorization: { dispatched: false },
            });
            expect(
              (await store.listExecutions(scenario)).filter((row) => row.kind === 'job'),
            ).toHaveLength(0);
            if (!defaultRootCase && scenario === 'auto-create')
              expect(card.request).toMatchObject({
                options: expect.arrayContaining([
                  expect.objectContaining({ kind: 'scope', ruleId: 'builtin.worktree.action' }),
                ]),
              });
            if (defaultRootCase) {
              expect(existsSync(defaultRoot)).toBe(scenario.startsWith('default-remove'));
              if (scenario.startsWith('default-remove'))
                expect(existsSync(defaultTarget!)).toBe(true);
            } else
              expect(existsSync(target)).toBe(
                scenario === 'auto-remove' || scenario === 'external-use',
              );
            await runtime.answerInteraction({
              expectedStoreId,
              commandId: `answer-${scenario}-${card.id}`,
              presentationSessionId: card.presentationSessionId,
              interactionId: card.id,
              expectedRevision: card.revision,
              subjectId: 'owner',
              answer: { kind: 'approval', decision: 'approve', optionId: 'once' },
            });
            approvals.push(card.id);
          }
          const command = await store.getCommand(scenario);
          const runId = (command?.receipt as { runId?: string } | undefined)?.runId;
          const current = runId ? await store.getRun(runId) : null;
          return current && !current.isActive ? true : null;
        }, 'one business approval');
      }
      if (requirePlan) {
        const tools = await until(async () => {
          const rows = (await store.listExecutions(scenario)).filter(
            (row) => row.definitionId === 'git.worktree',
          );
          return rows.length === 2 &&
            rows.every((row) => row.status === 'succeeded' || row.status === 'failed')
            ? rows
            : null;
        }, 'planning tools');
        // The fixture deliberately does not supply a Plan. End its still-pending
        // completion requirement after observing both exact permission outcomes.
        await runtime.cancelRun({
          ...base,
          commandId: 'cancel-planning-fixture',
          runId: tools[0]!.runId!,
        });
      }
      const command = await runtime.waitForCommand(scenario, { timeoutMs: 20000 });
      await verifyWorktreeExecutionEvidence(
        store,
        scenario,
        requirePlan ? undefined : consumedToolContents,
      );
      return { command, executions: await store.listExecutions(scenario), approvals };
    }
    async function runWritableChild(mode: 'accept_edits' | 'auto') {
      const scenario = `parent-worker-${mode === 'auto' ? 'auto' : 'manual'}`;
      const base = { expectedStoreId, subjectId: 'owner', sessionId: scenario };
      await runtime.createSession({
        ...base,
        workspaceId: 'source',
        commandId: `create-${scenario}`,
        title: scenario,
      });
      await initializeLivePermissionFixture({
        runtime,
        profile,
        ...base,
        workspaceId: 'source',
        mode,
        trusted: true,
      });
      await runtime.submitCommand({
        ...base,
        commandId: scenario,
        request: {
          kind: 'run.start',
          modelId: routeId('fixed', 'fixed'),
          content: `WORKTREE_CASE:${scenario}`,
        },
      });
      const approvals: string[] = [];
      const result = await until(
        async () => {
          const parentExecutions = await store.listExecutions(scenario);
          const carrier = parentExecutions.find(
            (row) => row.definitionId === 'agent/general' && row.childSessionId,
          );
          const pending = await runtime.listInteractions({
            expectedStoreId,
            sessionId: scenario,
            origin: 'all',
            state: 'pending',
          });
          for (const card of pending.interactions) {
            expect(mode).toBe('accept_edits');
            expect(card.kind).toBe('approval');
            expect(card.definitionId).toBe('git.worktree');
            expect(card.sessionId).toBe(carrier!.childSessionId!);
            expect(card.presentationSessionId).toBe(scenario);
            const execution = (await store.getExecution(card.executionId))!;
            expect(execution).toMatchObject({
              kind: 'tool',
              status: 'planned',
              authorization: { dispatched: false },
            });
            const removing = (execution.input as { action: string }).action === 'remove';
            if (!defaultRootCase && scenario === 'auto-create')
              expect(card.request).toMatchObject({
                options: expect.arrayContaining([
                  expect.objectContaining({ kind: 'scope', ruleId: 'builtin.worktree.action' }),
                ]),
              });
            if (defaultRootCase) {
              expect(existsSync(defaultRoot)).toBe(removing);
              if (removing) expect(existsSync(defaultTarget!)).toBe(true);
            } else expect(existsSync(target)).toBe(removing);
            await runtime.answerInteraction({
              expectedStoreId,
              commandId: `answer-${card.id}`,
              presentationSessionId: scenario,
              interactionId: card.id,
              expectedRevision: card.revision,
              subjectId: 'owner',
              answer: { kind: 'approval', decision: 'approve', optionId: 'once' },
            });
            approvals.push(card.id);
          }
          if (
            !carrier?.childSessionId ||
            !['succeeded', 'failed', 'cancelled'].includes(carrier.status)
          )
            return null;
          return {
            carrier,
            parentExecutions,
            executions: await store.listExecutions(carrier.childSessionId),
          };
        },
        'writable general business authorization',
        process.platform === 'win32' ? 60000 : 20000,
      );
      await verifyWorktreeExecutionEvidence(
        store,
        result.carrier.childSessionId!,
        consumedToolContents,
      );
      return { ...result, approvals };
    }
    return {
      root,
      source,
      target,
      home,
      defaultRoot,
      config,
      reviewObservations,
      checks,
      assignments,
      seen,
      run,
      runWritableChild,
      store,
      runtime,
      git,
      verifySession(sessionId: string) {
        return verifyWorktreeExecutionEvidence(store, sessionId, consumedToolContents);
      },
      async close(primaryError?: unknown) {
        await closeWorktreeFixture({ runtime, store, server }, primaryError);
      },
    };
  } catch (error) {
    await closeWorktreeFixture({ runtime, store, server }, error);
    throw error;
  }
}

test('default HOME mismatch refuses fixture setup before any repository or provider exists', async () => {
  const root = persistentWorktreeDirectory('kite-worktree-home-preflight-');
  const previous = process.env.KITE_WORKTREE_HOME_ROOT;
  process.env.KITE_WORKTREE_HOME_ROOT = root;
  try {
    await expect(fixture(false, true)).rejects.toThrow('default_worktree_isolated_home_mismatch');
    expect(existsSync(join(root, 'source'))).toBe(false);
    expect(existsSync(join(root, 'home'))).toBe(false);
    expect(existsSync(join(root, 'data'))).toBe(false);
  } finally {
    if (previous === undefined) delete process.env.KITE_WORKTREE_HOME_ROOT;
    else process.env.KITE_WORKTREE_HOME_ROOT = previous;
  }
});

test('initialization and Runtime close failures stop the fixture server and retain the original error', async () => {
  for (const runtimeCloseFails of [false, true]) {
    const server = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch: () => new Response('fixture'),
    });
    const url = server.url;
    const primary = Error('injected fixture initialization failure');
    const closeError = Error('injected Runtime close failure');
    let closes = 0;
    const close = async () => {
      closes++;
      if (runtimeCloseFails) throw closeError;
    };
    const failure = await closeWorktreeFixture(
      runtimeCloseFails ? { runtime: { close }, server } : { store: { close }, server },
      primary,
    ).catch((error: unknown) => error);
    expect(closes).toBe(1);
    if (runtimeCloseFails) {
      expect(failure).toBeInstanceOf(AggregateError);
      expect((failure as AggregateError).cause).toBe(primary);
      expect((failure as AggregateError).errors).toEqual([primary, closeError]);
    } else expect(failure).toBe(primary);
    await expect(fetch(url, { signal: AbortSignal.timeout(1000) })).rejects.toThrow();
  }
});

native(
  'actual fixture closes once and retains both test body and Runtime close errors',
  async () => {
    const f = await fixture();
    const primary = Error('injected test body failure');
    const secondary = Error('injected post-Runtime-close failure');
    const originalClose = f.runtime.close.bind(f.runtime);
    // Complete real Runtime teardown before injecting a failure; no live handle is abandoned.
    const closing = spyOn(f.runtime, 'close').mockImplementation(async () => {
      await originalClose();
      throw secondary;
    });
    const attempt = async () => {
      let bodyError: unknown;
      try {
        throw primary;
      } catch (error) {
        bodyError = error;
      } finally {
        await f.close(bodyError);
      }
    };
    try {
      const failure = await attempt().catch((error: unknown) => error);
      expect(closing).toHaveBeenCalledTimes(1);
      expect(failure).toBeInstanceOf(AggregateError);
      expect((failure as AggregateError).cause).toBe(primary);
      expect((failure as AggregateError).errors).toEqual([primary, secondary]);
      const url = (
        JSON.parse(readFileSync(f.config, 'utf8')) as { providers: { fixed: { baseURL: string } } }
      ).providers.fixed.baseURL;
      const response = await fetch(url, { signal: AbortSignal.timeout(1000) }).catch(
        (error: unknown) => error,
      );
      expect(response).toBeInstanceOf(Error);
    } finally {
      closing.mockRestore();
    }
  },
);

native(
  'Auto reviews an explicit worktree creation once and its fixed Shell Jobs never repeat it',
  async () => {
    const f = await fixture();
    let bodyError: unknown;
    try {
      const list = await f.run('auto-list', 'auto');
      expect(list.command.status).toBe('applied');
      expect(
        list.executions.find((row) => row.definitionId === 'git.worktree')?.result,
      ).toMatchObject({ outcome: 'succeeded' });
      const listJobs = list.executions.filter((row) => row.definitionId === 'shell.command');
      expect(listJobs).toHaveLength(1);
      expect(listJobs[0]!.input).toMatchObject({
        permissions: { filesystem: 'workspace_write', network: 'none' },
      });
      expect(listJobs[0]!.authorization?.check).toBeUndefined();
      expect(listJobs[0]!.authorization?.human).toBeUndefined();
      expect(list.approvals).toHaveLength(0);
      expect(f.checks).toHaveLength(0);
      const created = await f.run('auto-create', 'auto');
      expect(created.command.status).toBe('applied');
      expect(
        created.executions.find((row) => row.definitionId === 'git.worktree')?.result,
      ).toMatchObject({ outcome: 'succeeded', details: { mutation: 'completed' } });
      expect(existsSync(f.target)).toBe(true);
      const removed = await f.run('auto-remove', 'auto');
      expect(removed.command.status).toBe('applied');
      expect(
        removed.executions.find((row) => row.definitionId === 'git.worktree')?.result,
      ).toMatchObject({ outcome: 'succeeded', details: { mutation: 'completed' } });
      expect(existsSync(f.target)).toBe(false);
      expect(f.checks).toHaveLength(1);
      expect(
        [...created.executions, ...removed.executions].filter(
          (row) => row.definitionId === 'shell.command',
        ),
      ).toHaveLength(4);
      for (const operation of [created, removed]) {
        const tool = operation.executions.find((row) => row.definitionId === 'git.worktree')!;
        expect(tool.authorization).toMatchObject({
          dispatched: true,
        });
        if (operation === created) expect(tool.authorization?.check?.decision).toBe('approve_once');
        else expect(tool.authorization?.check).toBeUndefined();
        expect(tool.authorization?.human).toBeUndefined();
        for (const job of operation.executions.filter(
          (row) => row.definitionId === 'shell.command',
        )) {
          expect(job.authorization).toMatchObject({
            dispatched: true,
            policy: {
              reason: 'parent_review',
              sourceExecutionId: tool.id,
              effectiveScope: { filesystem: 'full_access', network: 'none' },
            },
          });
          expect(job.input).toMatchObject({
            permissions: { filesystem: 'full_access', network: 'none' },
          });
          expect(job.authorization?.check).toBeUndefined();
          expect(job.authorization?.human).toBeUndefined();
        }
        expect(operation.approvals).toHaveLength(0);
      }
    } catch (error) {
      bodyError = error;
    } finally {
      await f.close(bodyError);
    }
  },
  90000,
);

native(
  'Auto never creates a checkout from a base that moved after the reviewed parent dispatched',
  async () => {
    const f = await fixture(false, false, true);
    let bodyError: unknown;
    try {
      const before = f.git('rev-parse', 'HEAD');
      const created = await f.run('auto-create', 'auto');
      expect(f.git('rev-parse', 'HEAD')).not.toBe(before);
      expect(f.checks).toHaveLength(1);
      expect(f.checks[0]).toMatchObject({ domain: 'worktree', observations: { baseOid: before } });
      expect(created.executions.find((row) => row.definitionId === 'git.worktree')?.status).toBe(
        'failed',
      );
      expect(
        created.executions.filter(
          (row) => row.definitionId === 'shell.command' && row.authorization?.dispatched,
        ),
      ).toHaveLength(1);
      expect(existsSync(f.target)).toBeFalse();
    } catch (error) {
      bodyError = error;
    } finally {
      await f.close(bodyError);
    }
  },
  30000,
);

native(
  'general Auto reviews explicit worktree creation once without manual cards',
  async () => {
    const f = await fixture();
    let bodyError: unknown;
    try {
      const result = await f.runWritableChild('auto');
      expect(f.assignments).toEqual(['task.spawn']);
      expect(result.carrier.status).toBe('succeeded');
      expect(result.approvals).toHaveLength(0);
      expect(f.checks).toHaveLength(1);
      expect(result.parentExecutions.some((row) => row.definitionId === 'git.worktree')).toBe(
        false,
      );
      const tools = result.executions.filter((row) => row.definitionId === 'git.worktree');
      const jobs = result.executions.filter((row) => row.definitionId === 'shell.command');
      expect(tools).toHaveLength(2);
      expect(jobs, JSON.stringify(tools.map((row) => row.result))).toHaveLength(4);
      for (const tool of tools) {
        expect(tool.result).toMatchObject({
          outcome: 'succeeded',
          details: { mutation: 'completed', cwdChanged: false },
        });
        expect(tool.sessionId).toBe(result.carrier.childSessionId!);
        expect(tool.authorization?.check?.decision).toBe(
          tool === tools[0] ? 'approve_once' : undefined,
        );
        expect(tool.authorization?.human).toBeUndefined();
        for (const job of jobs.filter((row) => row.parentExecutionId === tool.id)) {
          expect(job.authorization?.policy).toMatchObject({
            reason: 'parent_review',
            sourceExecutionId: tool.id,
            effectiveScope: { filesystem: 'full_access', network: 'none' },
          });
          expect(job.authorization?.check).toBeUndefined();
          expect(job.authorization?.human).toBeUndefined();
        }
      }
      expect(existsSync(f.target)).toBe(false);
    } catch (error) {
      bodyError = error;
    } finally {
      await f.close(bodyError);
    }
  },
  90000,
);

native(
  'A registered linked workspace resolves its original Session from a persisted model create intent',
  async () => {
    const f = await fixture();
    let bodyError: unknown;
    try {
      const created = await f.run('auto-create', 'auto');
      const tool = created.executions.find((row) => row.definitionId === 'git.worktree')!;
      expect(tool.input).toMatchObject({ action: 'create', path: f.target });
      expect(tool.input).not.toHaveProperty('key');
      expect(tool.input).not.toHaveProperty('permissions');
      expect(tool.result).toMatchObject({ outcome: 'succeeded' });
      const expectedStoreId = (await f.store.getMetadata()).storeId;
      const workspaceId = 'registered-target';
      await f.runtime.createWorkspace({
        expectedStoreId,
        id: workspaceId,
        rootUri: pathToFileURL(f.target).href,
        name: 'registered target',
      });
      for (const subjectId of ['owner', 'other']) {
        await f.runtime.createSession({
          expectedStoreId,
          workspaceId,
          subjectId,
          sessionId: `linked-${subjectId}`,
          commandId: `create-linked-${subjectId}`,
          title: `linked ${subjectId}`,
        });
      }
      const owner = await f.runtime.listSessionDirectory({
        expectedStoreId,
        workspaceId,
        subjectId: 'owner',
      });
      expect(owner.items).toMatchObject([
        {
          session: { id: 'linked-owner' },
          worktreeSource: { sessionId: 'auto-create', workspaceId: 'source' },
        },
      ]);
      const other = await f.runtime.listSessionDirectory({
        expectedStoreId,
        workspaceId,
        subjectId: 'other',
      });
      expect(other.items.map((entry) => entry.session.id)).toEqual(['linked-other']);
      expect(other.items[0]).not.toHaveProperty('worktreeSource');
    } catch (error) {
      bodyError = error;
      throw error;
    } finally {
      await f.close(bodyError);
    }
  },
  90000,
);

native(
  'Auto approval retains dirty, registered workspace, overlap and requested write-scope protections',
  async () => {
    const f = await fixture();
    let bodyError: unknown;
    try {
      const head = f.git('rev-parse', 'HEAD');
      for (const scenario of ['overlap-create', 'workspace-create']) {
        const result = await f.run(scenario, 'auto');
        const tool = result.executions.find((row) => row.definitionId === 'git.worktree')!;
        expect(tool.result).toMatchObject({
          outcome: 'failed',
          details: { mutation: 'not_started', cwdChanged: false },
        });
        if (scenario === 'overlap-create')
          expect(receipt(tool.result)?.details).toMatchObject({ code: 'unsafe_target_path' });
        else {
          expect(receipt(tool.result)?.details).toMatchObject({
            code: 'worktree_permission_denied',
          });
          expect(
            result.executions.filter((row) => row.definitionId === 'shell.command'),
          ).toHaveLength(0);
        }
        expect(result.approvals).toHaveLength(0);
      }
      expect(existsSync(join(f.source, 'nested-worktree'))).toBe(false);
      expect(existsSync(join(f.root, 'outside-write-scope'))).toBe(false);
      const repeated = await f.run('repeat-create', 'auto');
      expect(
        repeated.executions
          .filter((row) => row.definitionId === 'git.worktree')
          .map((row) => receipt(row.result)?.details),
      ).toMatchObject([
        { code: 'worktree_permission_denied', mutation: 'not_started' },
        { code: 'worktree_create_blocked', mutation: 'not_started' },
      ]);
      expect(repeated.executions.some((row) => row.kind === 'job')).toBe(false);
      const created = await f.run('auto-create', 'auto');
      expect(
        created.executions.find((row) => row.definitionId === 'git.worktree')?.result,
      ).toMatchObject({ outcome: 'succeeded' });
      const tracked = join(f.target, 'tracked.txt');
      const checkedOut = readFileSync(tracked);
      const registeredBefore = f.git('worktree', 'list', '--porcelain');
      const outside = await f.run('workspace-remove', 'auto');
      expect(
        outside.executions.find((row) => row.definitionId === 'git.worktree')?.result,
      ).toMatchObject({
        outcome: 'failed',
        details: { code: 'worktree_permission_denied', mutation: 'not_started' },
      });
      expect(outside.executions.filter((row) => row.definitionId === 'shell.command')).toHaveLength(
        1,
      );
      expect(f.git('worktree', 'list', '--porcelain')).toBe(registeredBefore);
      expect(readFileSync(tracked)).toEqual(checkedOut);
      writeFileSync(tracked, 'local dirty contents\n');
      const dirty = await f.run('dirty-remove', 'auto');
      expect(
        dirty.executions.find((row) => row.definitionId === 'git.worktree')?.result,
      ).toMatchObject({
        outcome: 'failed',
        details: { code: 'worktree_dirty', mutation: 'not_started' },
      });
      expect(readFileSync(tracked, 'utf8')).toBe('local dirty contents\n');
      writeFileSync(tracked, checkedOut);
      await f.runtime.createWorkspace({
        expectedStoreId: (await f.store.getMetadata()).storeId,
        id: 'registered-target',
        rootUri: pathToFileURL(f.target).href,
        name: 'registered target',
      });
      const registered = await f.run('registered-remove', 'auto');
      expect(
        registered.executions.find((row) => row.definitionId === 'git.worktree')?.result,
      ).toMatchObject({
        outcome: 'failed',
        details: { code: 'worktree_registered_workspace', mutation: 'not_started' },
      });
      expect(existsSync(f.target)).toBe(true);
      expect(f.git('rev-parse', 'HEAD')).toBe(head);
      expect(f.checks.map((c) => c.operation)).toEqual([
        'create',
        'create',
        'create',
        'create',
        'create',
      ]);
      for (const result of [created, dirty, registered]) expect(result.approvals).toHaveLength(0);
    } catch (error) {
      bodyError = error;
    } finally {
      await f.close(bodyError);
    }
  },
  90000,
);

native(
  'manual worktree business approval covers only its original prepare and mutation Jobs',
  async () => {
    const f = await fixture();
    let bodyError: unknown;
    try {
      const created = await f.run('auto-create', 'accept_edits');
      expect(created.command.status).toBe('applied');
      expect(existsSync(f.target)).toBe(true);
      const removed = await f.run('auto-remove', 'accept_edits');
      expect(removed.command.status).toBe('applied');
      expect(existsSync(f.target)).toBe(false);
      expect(f.checks).toHaveLength(0);
      for (const operation of [created, removed]) {
        expect(operation.approvals).toHaveLength(1);
        const tool = operation.executions.find((row) => row.definitionId === 'git.worktree')!;
        expect(tool.result).toMatchObject({
          outcome: 'succeeded',
          details: { mutation: 'completed', cwdChanged: false },
        });
        expect(tool.authorization).toMatchObject({
          dispatched: true,
          human: { state: 'answered', decision: 'approve' },
        });
        const jobs = operation.executions.filter((row) => row.definitionId === 'shell.command');
        expect(jobs).toHaveLength(2);
        for (const job of jobs)
          expect(job.authorization).toMatchObject({
            dispatched: true,
            policy: {
              reason: 'parent_review',
              sourceExecutionId: tool.id,
              effectiveScope: { filesystem: 'full_access', network: 'none' },
            },
          });
      }
    } catch (error) {
      bodyError = error;
    } finally {
      await f.close(bodyError);
    }
  },
  90000,
);

for (const mode of ['accept_edits', 'auto'] as const)
  nativeWithDefaultHome(
    import.meta.path,
    `default persistent target uses the original ${mode} business decision without Shell root masks`,
    async () => {
      const f = await fixture(false, true);
      let bodyError: unknown;
      try {
        const sourceHead = f.git('rev-parse', 'HEAD');
        const sourceContent = readFileSync(join(f.source, 'tracked.txt'), 'utf8');
        const configBefore = readFileSync(f.config, 'utf8');
        expect(existsSync(f.defaultRoot)).toBe(false);
        const created = await f.run('default-create', mode);
        const tool = created.executions.find((row) => row.definitionId === 'git.worktree')!;
        expect(tool.result).toMatchObject({
          outcome: 'succeeded',
          details: {
            action: 'create',
            mutation: 'completed',
            cwdChanged: false,
            head: sourceHead,
            branch: 'refs/heads/default-create',
            detached: false,
          },
        });
        expect(tool.input).not.toHaveProperty('path');
        const path = (receipt(tool.result)!.details as Record<string, Json>).path as string;
        expect(dirname(path)).toBe(f.defaultRoot);
        expect(existsSync(path)).toBe(true);
        expect(readFileSync(join(path, 'tracked.txt'), 'utf8')).toBe(sourceContent);
        const run = await f.store.getRun(tool.runId!);
        const sealed = run!.configuration as {
          snapshot: {
            shell: {
              assets: {
                gitWorktree: { configuration: { defaultRoot: string; sourceCwd: string } };
              };
            };
          };
        };
        expect(sealed.snapshot.shell.assets.gitWorktree.configuration).toMatchObject({
          defaultRoot: f.defaultRoot,
          sourceCwd: f.source,
        });
        if (mode === 'auto') expect(f.reviewObservations).toHaveLength(0);
        const removed = await f.run('default-remove', mode);
        const remove = removed.executions.find((row) => row.definitionId === 'git.worktree')!;
        expect(remove.input).toMatchObject({ action: 'remove', path });
        expect(remove.result).toMatchObject({
          outcome: 'succeeded',
          details: {
            action: 'remove',
            path,
            mutation: 'completed',
            cwdChanged: false,
          },
        });
        expect(existsSync(path)).toBe(false);
        expect(f.git('rev-parse', 'refs/heads/default-create')).toBe(sourceHead);
        expect(f.git('symbolic-ref', 'HEAD')).toBe('refs/heads/main');
        expect(f.git('rev-parse', 'HEAD')).toBe(sourceHead);
        expect(readFileSync(join(f.source, 'tracked.txt'), 'utf8')).toBe(sourceContent);
        expect(readFileSync(f.config, 'utf8')).toBe(configBefore);
        expect(f.checks).toHaveLength(0);
        for (const operation of [created, removed]) {
          expect(operation.command.status).toBe('applied');
          expect(operation.approvals).toHaveLength(mode === 'accept_edits' ? 1 : 0);
          const owner = operation.executions.find((row) => row.definitionId === 'git.worktree')!;
          const jobs = operation.executions.filter((row) => row.definitionId === 'shell.command');
          expect(jobs).toHaveLength(2);
          for (const job of jobs) {
            expect(job.parentExecutionId).toBe(owner.id);
            expect(job.status).toBe('succeeded');
            expect(job.authorization).toMatchObject({
              dispatched: true,
              policy: {
                reason: 'parent_review',
                sourceExecutionId: owner.id,
                effectiveScope: { filesystem: 'full_access', network: 'none' },
              },
            });
            expect(job.authorization?.check).toBeUndefined();
            expect(job.authorization?.human).toBeUndefined();
          }
          expect((await f.store.getSession(owner.sessionId))?.workspaceId).toBe('source');
        }
      } catch (error) {
        bodyError = error;
      } finally {
        await f.close(bodyError);
      }
    },
    90000,
  );

nativeWithDefaultHome(
  import.meta.path,
  'an existing same-repository checkout needs its first approval and a matching name grants no ownership',
  async () => {
    const f = await fixture(false, true);
    let bodyError: unknown;
    try {
      f.git('worktree', 'add', '--detach', f.target, 'HEAD');
      const result = await f.run('external-use', 'accept_edits');
      expect(result.approvals).toHaveLength(1);
      expect(result.executions.find((x) => x.definitionId === 'git.worktree')?.status).toBe(
        'succeeded',
      );
      const path = join(f.defaultRoot, 'worktree-' + 'a'.repeat(64));
      f.git('worktree', 'add', '--detach', path, 'HEAD');
      const stat = lstatSync(path, { bigint: true });
      expect(
        await f.runtime.hasWorktreeCreation({
          sessionId: 'external-use',
          path,
          identity: { dev: String(stat.dev), ino: String(stat.ino) },
          managedOnly: true,
        }),
      ).toBe(false);
    } catch (e) {
      bodyError = e;
    } finally {
      await f.close(bodyError);
    }
  },
  60000,
);

for (const mode of ['full', 'auto', 'accept_edits'] as const)
  nativeWithDefaultHome(
    import.meta.path,
    `workspace_write default create uses the managed target without granting full access in ${mode}`,
    async () => {
      const f = await fixture(false, true);
      let bodyError: unknown;
      try {
        const sourceHead = f.git('rev-parse', 'HEAD');
        const result = await f.run('default-create-workspace', mode);
        expect(result.approvals).toHaveLength(mode === 'accept_edits' ? 1 : 0);
        const tool = result.executions.find((row) => row.definitionId === 'git.worktree')!;
        expect(tool.result).toMatchObject({
          outcome: 'succeeded',
          details: { mutation: 'completed', cwdChanged: false },
        });
        const path = (receipt(tool.result)!.details as Record<string, Json>).path as string;
        expect(dirname(path)).toBe(f.defaultRoot);
        expect(f.git('rev-parse', 'refs/heads/default-create-workspace')).toBe(sourceHead);
        expect(readFileSync(join(path, 'tracked.txt'), 'utf8')).toBe(
          readFileSync(join(f.source, 'tracked.txt'), 'utf8'),
        );
        expect(f.git('rev-parse', 'HEAD')).toBe(sourceHead);
        const jobs = result.executions.filter((row) => row.definitionId === 'shell.command');
        expect(jobs).toHaveLength(2);
        for (const job of jobs) {
          expect(job.input).toMatchObject({
            permissions: {
              filesystem: 'workspace_write',
              network: 'none',
            },
          });
          expect(job.authorization?.dispatched).toBe(true);
        }
        const stat = lstatSync(path, { bigint: true });
        const proof = {
          sessionId: 'default-create-workspace',
          path,
          identity: { dev: String(stat.dev), ino: String(stat.ino) },
          managedOnly: true,
        };
        expect(await f.runtime.hasWorktreeCreation(proof)).toBe(true);
        expect(
          await f.runtime.hasWorktreeCreation({
            ...proof,
            identity: { ...proof.identity, ino: '0' },
          }),
        ).toBe(false);
        const removed = await f.run('default-remove-workspace', mode);
        expect(removed.approvals).toHaveLength(mode === 'accept_edits' ? 1 : 0);
        const toolResult = removed.executions.find((row) => row.definitionId === 'git.worktree');
        expect(toolResult?.result).toMatchObject({
          outcome: 'succeeded',
          details: { action: 'remove', path, mutation: 'completed' },
        });
        expect(existsSync(path)).toBe(false);
        const removalJobs = removed.executions.filter(
          (row) => row.definitionId === 'shell.command',
        );
        expect(removalJobs).toHaveLength(2);
        for (const job of removalJobs)
          expect(job.input).toMatchObject({
            permissions: { filesystem: 'workspace_write', network: 'none' },
          });
        expect(f.git('rev-parse', 'refs/heads/default-create-workspace')).toBe(sourceHead);
        expect(f.checks).toHaveLength(0);
      } catch (error) {
        bodyError = error;
      } finally {
        await f.close(bodyError);
      }
    },
    90000,
  );

for (const mode of ['accept_edits', 'auto'] as const)
  nativeWithDefaultHome(
    import.meta.path,
    `actual default general preserves ${mode} business authorization through parent-child permission composition`,
    async () => {
      const f = await fixture(false, true);
      let bodyError: unknown;
      try {
        const result = await f.runWritableChild(mode);
        expect(f.assignments).toEqual(mode === 'auto' ? ['task.spawn'] : []);
        expect(result.carrier.status).toBe('succeeded');
        expect(
          result.parentExecutions.filter((row) => row.definitionId === 'task.spawn'),
        ).toHaveLength(1);
        expect(
          result.parentExecutions.filter((row) => row.definitionId === 'git.worktree'),
        ).toHaveLength(0);
        const tools = result.executions.filter((row) => row.definitionId === 'git.worktree');
        const jobs = result.executions.filter((row) => row.definitionId === 'shell.command');
        expect(tools).toHaveLength(2);
        const createdPath = (receipt(tools[0]!.result)!.details as Record<string, Json>)
          .path as string;
        expect(tools[0]!.input).not.toHaveProperty('path');
        expect(dirname(createdPath)).toBe(f.defaultRoot);
        expect(tools[1]!.input).toMatchObject({ path: createdPath });
        expect(existsSync(createdPath)).toBe(false);
        expect(jobs, JSON.stringify(tools.map((row) => row.result))).toHaveLength(4);
        expect(result.approvals).toHaveLength(mode === 'auto' ? 0 : 2);
        expect(f.checks).toHaveLength(0);
        for (const tool of tools) {
          expect(tool.result).toMatchObject({
            outcome: 'succeeded',
            details: { mutation: 'completed', cwdChanged: false },
          });
          expect(tool.sessionId).toBe(result.carrier.childSessionId!);
          if (mode === 'auto') expect(tool.authorization?.check).toBeUndefined();
          else
            expect(tool.authorization?.human).toMatchObject({
              accepted: true,
              decision: 'approve',
              optionId: 'once',
            });
          const internal = jobs.filter((job) => job.parentExecutionId === tool.id);
          expect(internal).toHaveLength(2);
          for (const job of internal) {
            expect(job.status).toBe('succeeded');
            expect(job.authorization).toMatchObject({
              dispatched: true,
              policy: {
                reason: 'parent_review',
                sourceExecutionId: tool.id,
                effectiveScope: { filesystem: 'full_access', network: 'none' },
              },
            });
            expect(job.authorization?.human).toBeUndefined();
            expect(job.authorization?.check).toBeUndefined();
            expect(job.authorization?.policy?.checkExecutionId).toBe(
              mode === 'auto' ? tool.authorization?.check?.executionId : undefined,
            );
          }
        }
        expect(existsSync(f.target)).toBe(false);
        expect(
          f.git('rev-parse', `refs/heads/writable-${mode === 'auto' ? 'auto' : 'manual'}-branch`),
        ).toBe(f.git('rev-parse', 'HEAD'));
      } catch (error) {
        bodyError = error;
      } finally {
        await f.close(bodyError);
      }
    },
    90000,
  );

native(
  'real explore child retains list and rejects create/remove even under inherited Full',
  async () => {
    const f = await fixture();
    let bodyError: unknown;
    try {
      for (const role of ['explore']) {
        const parent = await f.run(`parent-${role}`, 'full');
        expect(parent.command.status).toBe('applied');
        const carrier = await until(
          async () =>
            (await f.store.listExecutions(`parent-${role}`)).find(
              (row) =>
                row.definitionId === `agent/${role}` &&
                row.childSessionId &&
                ['succeeded', 'failed'].includes(row.status),
            ) ?? null,
          role,
        );
        const executions = await f.store.listExecutions(carrier.childSessionId!);
        await f.verifySession(carrier.childSessionId!);
        const results = executions
          .filter((row) => row.definitionId === 'git.worktree')
          .map((row) => row.result);
        expect(results, JSON.stringify({ role, results, seen: f.seen })).toHaveLength(3);
        expect(results[0]).toMatchObject({ outcome: 'succeeded', details: { action: 'list' } });
        for (const result of results.slice(1)) expect(result).toMatchObject({ outcome: 'failed' });
        expect(executions.filter((row) => row.definitionId === 'shell.command')).toHaveLength(1);
        expect(existsSync(join(f.root, `child-${role}-target`))).toBe(false);
        expect(existsSync(f.target)).toBe(false);
      }
      expect(f.checks).toHaveLength(0);
    } catch (error) {
      bodyError = error;
    } finally {
      await f.close(bodyError);
    }
  },
  90000,
);

test('read-only Service child selection binds exact builtin.shell/git.worktree/1 and excludes impostors', async () => {
  const configured = createChildConfiguration({
    roles: defaultTaskRoles,
    async resolve(_input, selection) {
      return {
        model: {
          stream() {
            throw Error('provider_must_not_run');
          },
        },
        modelId: selection.modelId,
        toolIds: selection.role.toolIds,
        snapshot: null,
      };
    },
  });
  for (const role of ['explore']) {
    for (const binding of [
      { extensionId: 'builtin.shell', id: 'git.worktree', version: '1' },
      { extensionId: 'custom.shell', id: 'git.worktree', version: '1' },
      { extensionId: 'builtin.shell', id: 'git.worktree', version: '2' },
    ]) {
      const request = {
        configurationId: role,
        signal: new AbortController().signal,
        parentTools: [binding],
        parentRun: { configuration: { modelId: 'fixed', tools: [binding] } },
      } as unknown as Parameters<NonNullable<typeof configured.resolveChildRunConfiguration>>[0];
      const selected = await configured.resolveChildRunConfiguration!(request);
      expect(selected.toolIds).toEqual(
        binding.extensionId === 'builtin.shell' && binding.version === '1' ? ['git.worktree'] : [],
      );
    }
  }
});

native(
  'required planning permits exact list but does not dispatch a worktree mutation before plan approval',
  async () => {
    const f = await fixture(true);
    let bodyError: unknown;
    try {
      const result = await f.run('planning', 'full');
      const tools = result.executions.filter((row) => row.definitionId === 'git.worktree');
      expect(tools).toHaveLength(2);
      expect(tools[0]!.result).toMatchObject({ outcome: 'succeeded' });
      expect(tools[1]!.result).toMatchObject({ outcome: 'failed' });
      expect(JSON.stringify(tools[1]!.result)).toContain('plan_approval_required');
      expect(result.executions.filter((row) => row.definitionId === 'shell.command')).toHaveLength(
        1,
      );
      expect(existsSync(f.target)).toBe(false);
      const required = await f.store.getExtensionRecord({
        sessionId: 'planning',
        extensionId: 'builtin.planning',
        key: `run/${tools[0]!.runId}/plan.required`,
      });
      expect(required?.value as Json).toBeDefined();
    } catch (error) {
      bodyError = error;
    } finally {
      await f.close(bodyError);
    }
  },
  60000,
);

native(
  'required Planning metadata does not collect Worktree scope facts for an Auto mutation',
  async () => {
    const f = await fixture(true);
    const repository = spyOn(Git.prototype, 'repository');
    let bodyError: unknown;
    try {
      const result = await f.run('planning', 'auto');
      const mutation = result.executions.find(
        (row) =>
          row.definitionId === 'git.worktree' &&
          (row.input as { action?: string }).action === 'create',
      )!;
      expect(mutation.result).toMatchObject({ outcome: 'failed' });
      expect(JSON.stringify(mutation.result)).toContain('plan_approval_required');
      expect(repository).toHaveBeenCalledTimes(0);
      expect(result.approvals).toHaveLength(0);
      expect(f.checks).toHaveLength(0);
      expect(existsSync(f.target)).toBe(false);
    } catch (error) {
      bodyError = error;
    } finally {
      repository.mockRestore();
      await f.close(bodyError);
    }
  },
  60000,
);

for (const allowed of [true, false]) {
  native(
    'Candidate worktree review covers only the frozen checkout ' + allowed,
    async () => {
      const history = historyReview(allowed);
      const f = await fixture(false, false, false, history);
      let failure: unknown;
      try {
        const baseOid = f.git('rev-parse', 'HEAD');
        const result = await f.run('auto-create', 'auto');
        expect(history.inputs).toMatchObject([{ domain: 'worktree', observations: { baseOid } }]);
        const tool = result.executions.find((e) => e.definitionId === 'git.worktree');
        expect(tool?.authorization?.dispatched).toBe(allowed);
        expect(existsSync(f.target)).toBe(allowed);
        if (allowed) await f.run('auto-remove', 'auto');
        expect(history.inputs).toHaveLength(1);
        expect(existsSync(f.target)).toBeFalse();
      } catch (error) {
        failure = error;
      } finally {
        await f.close(failure);
      }
    },
    30000,
  );
}
