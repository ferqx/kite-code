import { expect, test } from 'bun:test';
import {
  existsSync,
  linkSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRuntime } from '@kite-ai/agent';
import { createArtifactStore } from '@kite-ai/agent/artifacts';
import type { ToolContext } from '@kite-ai/agent/extensions';
import { createWorkingInputFiles } from '@kite-ai/agent/files';
import { createDesktopStartupWorktreeWorker } from '@kite-ai/agent/permissions/shell';
import { selectProfile } from '@kite-ai/agent/profile';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import { createFixedModel } from '@kite-ai/ai';
import {
  startWindowsOwnedChild,
  WindowsOwnedChildStartError,
} from '../../../../packages/agent/src/platform/process/windows-owned-child';
import { acquireLock } from '../../../../packages/agent/src/tools/git-worktree/paths';
import {
  fenceStartupWorktreeGate,
  openWindowsStartupWorktreeGuardian,
  type StartupWorktreeGate,
} from '../../../../packages/agent/src/tools/git-worktree/startup-gate';
import { windowsShellFixture } from '../../../../packages/agent/test/fixtures/windows-shell-runtime';
import { privateDirectory } from '../../../../tests/fixtures/test-filesystem';
import {
  persistentWorktreeDirectory,
  worktreeFixtureGitEnvironment,
  worktreeFixtureHome,
} from '../../../../tests/fixtures/worktree-filesystem';
import type {
  StartupWorktreeAttemptView,
  StartupWorktreeRequest,
} from '../../src/desktop-startup-worktree';
import { createDesktopStartupWorktreeCoordinator } from '../../src/desktop-startup-worktree-coordinator';
import { createStorageReader } from '../../src/desktop-storage-usage';
import { createDesktopWorktreeSettings } from '../../src/desktop-worktree-settings';
import { createDefaultFileCheckpointConfiguration } from '../../src/file-checkpoint-configuration';
import { messageResponses } from '../../src/message-response';
import { createPermissionManagement } from '../../src/permission-management';

const name =
  'native startup pins a Git checkout, retries during cancellation and cleanup, and recovers after restart';
const windows = process.platform === 'win32' && process.arch === 'x64';
const fixtureTimeout = windows ? 40_000 : 20_000;
type StartupSubmit = Extract<StartupWorktreeRequest, { operation: 'submit' }>;

async function holdWindowsRemoval(
  gate: StartupWorktreeGate,
  directory: string,
  env: Record<string, string>,
) {
  const guardian = openWindowsStartupWorktreeGuardian(gate, dirname(dirname(gate.directory)));
  try {
    guardian.start();
    const child = startWindowsOwnedChild({
      executable: realpathSync.native(process.execPath),
      argv: ['--no-env-file', '-e', 'setInterval(() => {}, 1000)'],
      cwd: directory,
      env,
      stdin: 'ignore',
      atomicJobAssignment: true,
    });
    return {
      gate,
      child,
      async finish() {
        const stopped = await child.stop({ graceMs: 100 });
        expect(stopped.root.waitConfirmed).toBe(true);
        expect(stopped.job).toMatchObject({ activeProcesses: 0, treeStopped: true });
        await child.close();
        expect(child.readEvidence()).toMatchObject({ closed: true, closeUnknown: false });
        guardian.finish();
        guardian.release();
      },
    };
  } catch (error) {
    if (error instanceof WindowsOwnedChildStartError) await error.cleanup;
    guardian.release();
    throw error;
  }
}

(process.platform === 'darwin' || windows ? test : test.skip)(
  name,
  async () => {
    const parent = process.env.KITE_STARTUP_WORKTREE_TEST_ROOT;
    if (!parent) {
      const root = persistentWorktreeDirectory('desktop-startup-worktree-');
      const { env } = worktreeFixtureHome(root);
      const child = Bun.spawn(
        [process.execPath, 'test', import.meta.path, '--test-name-pattern', `^${name}$`],
        {
          env: { ...env, KITE_STARTUP_WORKTREE_TEST_ROOT: root },
          stdout: 'pipe',
          stderr: 'pipe',
        },
      );
      const [status, stdout, stderr] = await Promise.all([
        child.exited,
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
      ]);
      expect(status, `${stdout}\n${stderr}`).toBe(0);
      expect(stderr).toMatch(/\b1 pass\b/);
      return;
    }

    const home = join(parent, 'home');
    expect(realpathSync.native(homedir())).toBe(home);
    const source = join(parent, 'source');
    const dataRoot = join(home, '.kite-code');
    const control = join(parent, 'control');
    const windowsShellRoot = join(parent, 'windows-startup-worktree-shell');
    const worktreeRoot = join(home, '.kite-code', 'worktrees');
    const oldWindowsRoot = join(worktreeRoot, 'new-conversation');
    const gatesFor = (target: string) => join(dirname(target), '.kite-startup');
    const baseFor = (target: string) =>
      process.platform === 'darwin' ? dirname(target) : dirname(dirname(target));
    const customRoot = join(parent, 'Custom Worktrees');
    for (const path of [source, dataRoot, control]) privateDirectory(path);
    const assets = windows ? await windowsShellFixture() : undefined;
    const gitEnvironment = worktreeFixtureGitEnvironment(home);
    const git = (...args: string[]) => {
      const result = Bun.spawnSync([assets?.fullGit ?? '/usr/bin/git', ...args], {
        cwd: source,
        env: {
          ...gitEnvironment,
          GIT_CONFIG_NOSYSTEM: '1',
          GIT_CONFIG_GLOBAL: windows ? 'NUL' : '/dev/null',
          GIT_TERMINAL_PROMPT: '0',
        },
        stdout: 'pipe',
        stderr: 'pipe',
      });
      if (result.exitCode !== 0) throw Error(result.stderr.toString());
      return result.stdout.toString().trim();
    };
    git('init', '-qb', 'main');
    git('config', 'user.name', 'Startup Worktree Fixture');
    git('config', 'user.email', 'worktree@example.invalid');
    git('config', 'core.autocrlf', 'false');
    writeFileSync(join(source, 'tracked.txt'), 'base\n');
    git('add', 'tracked.txt');
    git('commit', '-qm', 'base');
    const sourceHead = git('rev-parse', 'HEAD');
    git('switch', '-qc', 'alternate');
    writeFileSync(join(source, 'tracked.txt'), 'alternate\n');
    git('commit', '-qam', 'alternate');
    const alternate = git('rev-parse', 'HEAD');
    git('switch', '-q', 'main');
    writeFileSync(join(source, 'tracked.txt'), 'source-local\n');

    const profile = selectProfile({ dataRoot, profile: 'fixture' });
    const store = await openSqliteStore({ dataRoot, profile: 'fixture' });
    const settings = createDesktopWorktreeSettings(store, [profile.profilePath, control]);
    const artifacts = createArtifactStore({ profile, store });
    const inputFiles = createWorkingInputFiles({
      protectedPaths: [profile.coordinationPath],
    });
    let onInputVerified:
      | ((input: Parameters<typeof inputFiles.inspect>[0]) => Promise<void>)
      | undefined;
    let heldBindingCheck:
      | {
          rootUri: string;
          entered: boolean;
          release: ReturnType<typeof Promise.withResolvers<void>>;
        }
      | undefined;
    const checkInputs = store.getStartupWorktreeWorkingInputs.bind(store);
    store.getStartupWorktreeWorkingInputs = async (input) => {
      const result = await checkInputs(input);
      const hold = heldBindingCheck;
      if (hold && result.some((item) => item.record?.resourceRootUri === hold.rootUri)) {
        hold.entered = true;
        await hold.release.promise;
      }
      return result;
    };
    const model = createFixedModel(
      [
        'first reply',
        'independent reply',
        'retried reply',
        'legacy retry reply',
        'reply after failure',
        'reply after cancellation',
        'reply in the original project',
      ].map((text) => [
        { type: 'text_delta', text },
        { type: 'finish', reason: 'stop', usage: { inputTokens: 1, outputTokens: 1 } },
      ]),
    );
    const modelRoots = new Map<string, string>();
    const modelExecutions = new Map<string, string>();
    const runtime = createRuntime({
      store,
      model,
      artifacts,
      workingInputFiles: {
        async inspect(input) {
          const result = await inputFiles.inspect(input);
          await onInputVerified?.(input);
          return result;
        },
      },
      permissions: {
        async authorize(request) {
          const root = await store.getSessionExecutionRoot({ sessionId: request.sessionId });
          if (request.kind === 'model') {
            modelRoots.set(request.sessionId, root.effectiveRootUri);
            modelExecutions.set(request.sessionId, request.executionId);
          }
          return {
            allowed: request.kind === 'model',
            revision: '1',
            controlReads: [
              {
                kind: 'session.execution_root',
                scope: `session:${request.sessionId}`,
                revision: root.epoch,
              },
            ],
          };
        },
      },
    });
    const expectedStoreId = (await runtime.getMetadata()).storeId;
    const subjectId = 'actor';
    const workspaceId = 'w';
    const scope = { expectedStoreId, workspaceId, subjectId };
    await runtime.createWorkspace({
      expectedStoreId,
      id: workspaceId,
      rootUri: pathToFileURL(source).href,
      name: 'source',
    });
    const permissions = createPermissionManagement({ runtime, profile });
    const files = createDefaultFileCheckpointConfiguration({
      profile,
      runtime: () => runtime,
      isolatedRoots: [],
      runtimeAssets: () => [],
    });
    const readFile = files.tools.find((tool) => tool.id === 'files.read')!;
    const describeRead = async (sessionId: string, path: string) => {
      const executionId = modelExecutions.get(sessionId)!;
      const execution = (await runtime.getExecution(executionId))!;
      return files.describeRequest({
        kind: 'tool',
        sessionId,
        runId: execution.runId,
        executionId,
        definitionId: readFile.id,
        definitionVersion: readFile.version,
        input: { path },
        signal: new AbortController().signal,
      });
    };
    async function readCheckout(sessionId: string, path: string) {
      const executionId = modelExecutions.get(sessionId)!;
      const execution = (await runtime.getExecution(executionId))!;
      const context = {
        sessionId,
        runId: execution.runId,
        executionId,
        signal: new AbortController().signal,
        readExecutionGroupSafety: () =>
          store.readExecutionGroupSafety({ expectedStoreId, subjectId, sessionId }),
      } as unknown as ToolContext;
      return readFile.execute({ path }, context);
    }
    async function setSourceTrust(commandId: string, trusted: boolean) {
      const trust = await permissions.readTrust(scope);
      await permissions.setTrust({
        ...scope,
        commandId,
        trusted,
        ifRevision: trust.revision,
        canonicalIdentity: trust.canonicalIdentity,
        externalReadScopeDigest: trust.externalReadScopeDigest,
      });
    }
    await setSourceTrust('trust-source', true);
    let onMutation: undefined | ((target: string, sessionId: string) => Promise<void>);
    let serviceRemovalBarrier:
      | { entered: boolean; release: ReturnType<typeof Promise.withResolvers<void>> }
      | undefined;
    let heldWorkingVerification:
      | {
          sessionId: string;
          entered: boolean;
          release: ReturnType<typeof Promise.withResolvers<void>>;
        }
      | undefined;
    let heldRepositoryLock: ReturnType<typeof acquireLock> | undefined;
    let independentObservedWriter = false;
    let freezeSecondTargetUnderOldRoot = false;
    let holdNextRemoval = false;
    let heldRemoval: Awaited<ReturnType<typeof holdWindowsRemoval>> | undefined;
    let fixtureFailure: unknown;
    let moveAfterPin = true;
    let legacyTarget: string | undefined;
    let stoppingAfterLegacyCreate: Promise<void> | undefined;
    let legacyCleanupUnavailable = true;
    const workerFailures: string[] = [];
    let storageChecks = 0;
    const coordinatorOptions: Parameters<typeof createDesktopStartupWorktreeCoordinator>[0] = {
      runtime,
      subjectId,
      controlDirectory: control,
      permissions,
      readCustomRoot: settings.readCustomRoot,
      async worker(input) {
        const supervisorPath =
          assets?.runner ??
          fileURLToPath(
            new URL(
              '../../../../packages/agent/dist/platform/process/shell-supervisor.js',
              import.meta.url,
            ),
          );
        const worker = await createDesktopStartupWorktreeWorker({
          ...input,
          options: {
            platform: windows ? 'win32' : 'darwin',
            configurationId: 'startup-fixture',
            supervisorPath,
            env: gitEnvironment,
            bunExecutable: process.execPath,
            shellExecutable: assets?.shell ?? '/bin/sh',
            ...(assets
              ? {
                  windows: {
                    kind: 'bash' as const,
                    fullShellExecutable: assets.fullShell,
                    stateRoot: windowsShellRoot,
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
        // Only preflight supplies the old default. Create and recovery use the current worker.
        const oldRoot = input.sessionId === 'second' && freezeSecondTargetUnderOldRoot;
        if (oldRoot) freezeSecondTargetUnderOldRoot = false;
        return {
          ...worker,
          defaultRoot: oldRoot ? oldWindowsRoot : worker.defaultRoot,
          async execute(command, context) {
            if (command.phase === 'prepare_remove' && context.cleanup?.desktopRemoval)
              storageChecks++;
            const verification = heldWorkingVerification;
            if (
              verification?.sessionId === input.sessionId &&
              !verification.entered &&
              command.phase === 'list'
            ) {
              verification.entered = true;
              await verification.release.promise;
            }
            if (input.sessionId === 'legacy') {
              if (!legacyTarget && command.phase === 'create' && command.plan?.baseOid) {
                const { targetPath, baseOid } = command.plan;
                git('worktree', 'add', '--quiet', '--detach', targetPath, baseOid);
                legacyTarget = targetPath;
                stoppingAfterLegacyCreate = coordinator.close();
                throw Error('legacy_worker_did_not_write_the_gate');
              }
              if (
                legacyTarget &&
                legacyCleanupUnavailable &&
                command.phase === 'list' &&
                (await attempt('legacy-input'))?.state === 'cleaning'
              )
                throw Error('fixture_keep_legacy_cleanup_pending_before_restart');
            }
            if (
              serviceRemovalBarrier &&
              input.sessionId === 'second' &&
              command.phase === 'prepare_remove'
            ) {
              serviceRemovalBarrier.entered = true;
              await serviceRemovalBarrier.release.promise;
            }
            if (holdNextRemoval && command.phase === 'remove' && context.gate) {
              holdNextRemoval = false;
              try {
                heldRemoval = await holdWindowsRemoval(context.gate, control, gitEnvironment);
              } catch (error) {
                fixtureFailure = error;
                throw error;
              }
              throw Error('lost_remove_transport_while_guardian_is_alive');
            }
            const response = await worker.execute(command, context).catch((error) => {
              const cause = error instanceof Error ? error.cause : undefined;
              const guardian =
                cause instanceof Error &&
                /^worktree_guardian phase=[a-zA-Z]+ transport=[a-z]+ exit=(?:none|-?\d+)$/.test(
                  cause.message,
                )
                  ? ` (${cause.message})`
                  : '';
              workerFailures.push(`${command.phase}: ${String(error)}${guardian}`);
              throw error;
            });
            if (
              input.sessionId === 'independent' &&
              command.phase === 'create' &&
              response.details.code === 'worktree_busy'
            )
              independentObservedWriter = true;
            if (
              moveAfterPin &&
              command.phase === 'prepare_create' &&
              command.input?.action === 'create' &&
              command.input.baseRef === 'refs/heads/alternate'
            ) {
              moveAfterPin = false;
              git('update-ref', 'refs/heads/alternate', sourceHead);
            }
            if (
              command.phase === 'create' &&
              onMutation &&
              command.plan &&
              response.businessOutcome === 'succeeded'
            ) {
              try {
                await onMutation(command.plan.targetPath, input.sessionId);
              } catch (error) {
                fixtureFailure = error;
                throw error;
              }
              throw Error('lost_transport_after_git');
            }
            return response;
          },
        };
      },
    };
    let coordinator = createDesktopStartupWorktreeCoordinator(coordinatorOptions);
    const reserve = (
      commandId: string,
      sessionId: string,
      startBranch?: string,
      content = 'hello',
    ) =>
      coordinator.port({
        operation: 'reserve',
        expectedStoreId,
        workspaceId,
        sessionId,
        commandId,
        creationCommandId: `create-${sessionId}`,
        title: 'worktree',
        content,
        startBranch,
      });
    const submit = (
      commandId: string,
      request: StartupSubmit['request'] = { kind: 'run.start', content: 'hello' },
    ) =>
      coordinator.port({
        operation: 'submit',
        expectedStoreId,
        commandId,
        request,
      });
    const start = async (commandId: string, sessionId: string, startBranch?: string) => {
      await reserve(commandId, sessionId, startBranch);
      return submit(commandId);
    };
    const readResult = async (commandId: string, phase: StartupWorktreeAttemptView['phase']) => {
      const deadline = Date.now() + fixtureTimeout;
      let last: StartupWorktreeAttemptView | undefined;
      while (Date.now() < deadline) {
        if (fixtureFailure) throw fixtureFailure;
        [last] = (
          await coordinator.port({ operation: 'lookup', expectedStoreId, commandId })
        ).attempts;
        if (last?.phase === phase) return last;
        if (last?.phase === 'failed') break;
        await Bun.sleep(50);
      }
      throw Error(JSON.stringify({ last, workerFailures }));
    };
    const attempt = (commandId: string) =>
      runtime.getStartupWorktree({ expectedStoreId, subjectId, commandId });
    const registeredRoots = () =>
      git('worktree', 'list', '--porcelain', '-z')
        .split('\0')
        .filter((entry) => entry.startsWith('worktree '))
        .map((entry) => realpathSync.native(entry.slice('worktree '.length)));
    const assertCleaned = (target: string, retainedGates: readonly string[] = []) => {
      expect(existsSync(target)).toBe(false);
      expect(registeredRoots()).not.toContain(target);
      expect(existsSync(join(source, '.git', 'kite-worktree-operation.lock'))).toBe(false);
      expect(readdirSync(gatesFor(target))).toEqual(
        process.platform === 'darwin' ? [...retainedGates] : [],
      );
      if (windows) expect(readdirSync(windowsShellRoot)).toEqual([]);
    };
    const modelCalls = async (count: number) => {
      for (let i = 0; i < 100 && model.requests.length < count; i++) await Bun.sleep(50);
      expect(model.requests).toHaveLength(count);
    };
    const visibleSessionIds = async () =>
      (await runtime.listSessionDirectory({ expectedStoreId, subjectId })).items.map(
        ({ session }) => session.id,
      );
    try {
      const reserved = (await reserve('first-input', 'first', 'alternate')).attempts[0];
      expect(reserved).toMatchObject({
        sessionId: 'first',
        phase: 'reserved',
      });
      expect(reserved?.gitCommands).toBeUndefined();
      const related = (sessionId: string, workspaceId = scope.workspaceId) =>
        coordinator.port({
          operation: 'changes',
          expectedStoreId,
          sessionId,
          workspaceId,
        });
      expect((await related('first')).changes).toBeUndefined();
      expect(await visibleSessionIds()).toContain('first');
      const savedMessages = await runtime.listMessages('first');
      expect(savedMessages).toEqual([
        expect.objectContaining({ content: 'hello', role: 'user', runId: null }),
      ]);
      expect(await messageResponses(runtime, savedMessages, expectedStoreId, subjectId)).toEqual(
        savedMessages,
      );
      expect(await runtime.getCommand('first-input')).toBeNull();
      expect(model.requests).toHaveLength(0);
      onMutation = async (_target, sessionId) => {
        if (sessionId !== 'first') return;
        const [live] = (
          await coordinator.port({
            operation: 'lookup',
            expectedStoreId,
            commandId: 'first-input',
          })
        ).attempts;
        expect(live?.phase).toBe('creating');
        expect(live?.gitProgressRevision).toBeGreaterThan(0);
        expect(live?.gitCommands?.results).toMatchObject({
          add: { exitCode: 0, stderr: expect.stringContaining('Preparing worktree') },
        });
      };
      const original = await submit('first-input');
      expect(original.attempts[0], JSON.stringify({ original, workerFailures })).toMatchObject({
        phase: 'creating',
        gitCommands: { verified: false },
      });
      const created = await readResult('first-input', 'accepted');
      onMutation = undefined;
      expect(created.branch).toBe('alternate');
      const active = (await attempt('first-input'))!;
      const acceptedTarget = fileURLToPath(active.targetUri!);
      expect(baseFor(acceptedTarget)).toBe(worktreeRoot);
      expect(existsSync(oldWindowsRoot)).toBe(false);
      expect(created.gitCommands).toMatchObject({
        add: ['worktree', 'add', '--no-checkout', '--detach', '--', acceptedTarget, alternate],
        checkout: ['reset', '--hard', '--no-recurse-submodules', alternate],
        verified: true,
        results: {
          add: { exitCode: 0, stderr: expect.stringContaining('Preparing worktree') },
          checkout: { exitCode: 0, stdout: expect.stringContaining('HEAD is now at') },
        },
      });
      expect(readFileSync(join(acceptedTarget, 'tracked.txt'), 'utf8')).toBe('alternate\n');
      expect(git('-C', acceptedTarget, 'rev-parse', 'HEAD')).toBe(alternate);
      expect(await runtime.getSessionExecutionRoot({ sessionId: 'first' })).toMatchObject({
        effectiveRootUri: active.targetUri,
        epoch: '1',
      });
      const pair = (await related('first')).changes;
      expect(pair).toMatchObject({
        current: 'worktree',
        source: { rootUri: pathToFileURL(source).href, state: 'ready' },
        worktree: { rootUri: active.targetUri, state: 'ready' },
      });
      expect((await related('first', 'other-workspace')).changes).toBeUndefined();
      expect(await runtime.getCommand('first-input')).toBeTruthy();
      const first = await runtime.waitForCommand('first-input', { timeoutMs: 10_000 });
      expect(first.status, JSON.stringify(first)).toBe('applied');
      await modelCalls(1);
      expect(modelRoots.get('first')).toBe(active.targetUri!);
      expect((await readCheckout('first', 'tracked.txt')).content).toContain('alternate');
      const firstRoot = await runtime.getSessionExecutionRoot({ sessionId: 'first' });
      const owns = (sessionId: string, identity = firstRoot.identity!) =>
        runtime.hasWorktreeCreation({
          sessionId,
          path: fileURLToPath(firstRoot.effectiveRootUri),
          identity,
          managedOnly: true,
        });
      expect(await owns('first')).toBe(true);
      expect(await owns('first', { ...firstRoot.identity!, ino: '0' })).toBe(false);
      expect(
        (await runtime.getSessionExecutionRoot({ sessionId: 'first', epoch: '0' }))
          .effectiveRootUri,
      ).not.toBe(firstRoot.effectiveRootUri);
      const firstExecution = (await runtime.getExecution(modelExecutions.get('first')!))!;
      expect((await runtime.listMessages('first')).filter(({ role }) => role === 'user')).toEqual([
        expect.objectContaining({ id: savedMessages[0]!.id, runId: firstExecution.runId }),
      ]);
      for (let i = 0; i < 100 && (await runtime.getRun(firstExecution.runId!))?.isActive; i++)
        await Bun.sleep(30);
      expect((await runtime.getRun(firstExecution.runId!))?.status).toBe('completed');
      const measure = createStorageReader(profile.profilePath, runtime, subjectId);
      const parked = join(dirname(acceptedTarget), 'parked-worktree');
      renameSync(acceptedTarget, parked);
      try {
        expect((await related('first')).changes).toMatchObject({
          source: { state: 'ready' },
          worktree: { state: 'missing', rootUri: active.targetUri },
        });
        mkdirSync(acceptedTarget);
        try {
          expect((await measure(expectedStoreId)).incompleteWorktrees).toBe(true);
          expect((await related('first')).changes?.worktree.state).toBe('changed');
        } finally {
          rmdirSync(acceptedTarget);
        }
      } finally {
        renameSync(parked, acceptedTarget);
      }
      expect((await related('first')).changes).toEqual(pair);
      git('branch', '-D', 'alternate');
      try {
        expect((await related('first')).changes).toEqual(pair);
        expect(git('-C', acceptedTarget, 'rev-parse', 'HEAD')).toBe(alternate);
      } finally {
        git('branch', 'alternate', alternate);
      }
      const firstSession = (await runtime.getSession('first'))!;
      await store.forkSession({
        expectedStoreId,
        subjectId,
        commandId: 'fork-from-startup',
        sourceSessionId: firstSession.id,
        expectedContextSelectionId: firstSession.contextSelectionId,
        newSessionId: 'forked',
        title: 'Fork from startup worktree',
        boundary: null,
      });
      const inherited = await runtime.getSessionExecutionRoot({ sessionId: 'forked' });
      expect((await related('forked')).changes).toBeUndefined();
      expect(inherited).toEqual({ ...firstRoot, sessionId: 'forked', epoch: '0' });
      expect(await owns(inherited.sessionId)).toBe(true);
      await runtime.createWorkspace({
        expectedStoreId,
        id: 'foreign-workspace',
        rootUri: firstRoot.effectiveRootUri,
        name: 'Direct workspace alias',
      });
      await runtime.createSession({
        expectedStoreId,
        subjectId,
        workspaceId: 'foreign-workspace',
        commandId: 'create-foreign-session',
        sessionId: 'foreign-session',
        title: 'Direct workspace alias',
      });
      const foreign = await runtime.getSessionExecutionRoot({ sessionId: 'foreign-session' });
      expect((await related('foreign-session', 'foreign-workspace')).changes).toBeUndefined();
      expect(foreign.effectiveRootUri).toBe(firstRoot.effectiveRootUri);
      expect(await owns(foreign.sessionId)).toBe(false);
      const protectedFile = join(dataRoot, 'private-fixture.txt');
      writeFileSync(protectedFile, 'ordinary linked fixture\n');
      expect(await describeRead('first', protectedFile)).toMatchObject({ hardAllowed: true });
      expect((await readCheckout('first', '.git')).outcome).toBe('failed');
      if (!windows) {
        const alias = join(acceptedTarget, 'linked-private-fixture.txt');
        linkSync(protectedFile, alias);
        try {
          expect((await readCheckout('first', 'linked-private-fixture.txt')).content).toContain(
            'ordinary linked fixture',
          );
        } finally {
          unlinkSync(alias);
        }
      }

      let failedCheckout: string | undefined;
      onMutation = async (target) => {
        if (!existsSync(target) || !registeredRoots().includes(target))
          throw Error('fixture_expected_materialized_worktree');
        failedCheckout = target;
        await setSourceTrust('revoke-source-before-handoff', false);
      };
      const failedContent = 'Original message from the failed checkout';
      const failedAttachment = 'The attachment belongs to the failed message.\n';
      const failedScope = { expectedStoreId, subjectId, sessionId: 'second' };
      await reserve('failed-input', 'second', undefined, failedContent);
      const [failedUser] = await runtime.listMessages('second');
      const failedFile = await runtime.uploadInputFile({
        ...failedScope,
        id: 'failed-attachment',
        name: 'failed-attachment.txt',
        mediaType: 'text/plain',
        content: [Buffer.from(failedAttachment)],
      });
      await submit('failed-input', {
        kind: 'run.start',
        content: failedContent,
        files: [failedFile],
      });
      expect(await readResult('failed-input', 'failed')).toMatchObject({
        code: 'workspace_untrusted',
        gitCommands: { results: { add: { exitCode: 0 }, checkout: { exitCode: 0 } } },
      });
      expect(failedCheckout).toBeDefined();
      assertCleaned(failedCheckout!);
      expect(await runtime.getCommand('failed-input')).toBeNull();
      const failedMessages = [{ ...failedUser!, files: [failedFile] }];
      expect(await runtime.listMessages('second')).toEqual(failedMessages);
      expect(await messageResponses(runtime, failedMessages, expectedStoreId, subjectId)).toEqual(
        failedMessages,
      );
      await runtime.releaseInputFileImport({ ...failedScope, id: 'failed-attachment' });
      const savedAttachment = await runtime.readArtifact({
        ...failedScope,
        refId: failedFile.reference!.id,
        scope: failedFile.reference!.scope,
      });
      expect(new TextDecoder().decode(savedAttachment.content)).toBe(failedAttachment);
      expect((await store.getModelContext(failedScope)).messages).toEqual([]);
      expect(await visibleSessionIds()).toContain('second');
      await modelCalls(1);
      await setSourceTrust('restore-source-for-explicit-retry', true);

      const retryContent = 'Retry request after the cancelled worktree';
      holdNextRemoval = windows;
      onMutation = async (_target, sessionId) => {
        if (sessionId === 'second')
          await coordinator.port({
            operation: 'cancel',
            expectedStoreId,
            commandId: 'second-input',
          });
      };
      const barrier = { entered: false, release: Promise.withResolvers<void>() };
      serviceRemovalBarrier = barrier;
      freezeSecondTargetUnderOldRoot = windows;
      const legacyAttempt = await start('second-input', 'second');
      expect(
        legacyAttempt.attempts[0],
        JSON.stringify({ legacyAttempt, workerFailures }),
      ).toMatchObject({
        phase: 'creating',
      });
      await readResult('second-input', 'cleaning');
      const removalDeadline = Date.now() + fixtureTimeout;
      while (!barrier.entered && Date.now() < removalDeadline) await Bun.sleep(50);
      expect(
        barrier.entered,
        JSON.stringify({
          attempt: await attempt('second-input'),
          workerFailures,
        }),
      ).toBe(true);
      if (!windows) {
        expect(
          (await reserve('retry-input', 'second', undefined, retryContent)).attempts[0],
        ).toMatchObject({ phase: 'reserved', sessionId: 'second' });
      }
      heldRepositoryLock = acquireLock(join(source, '.git'), 'a'.repeat(64));
      expect((await start('independent-input', 'independent')).attempts[0]).toMatchObject({
        sessionId: 'independent',
        phase: 'creating',
      });
      const writerDeadline = Date.now() + fixtureTimeout;
      while (!independentObservedWriter && Date.now() < writerDeadline) await Bun.sleep(50);
      expect(independentObservedWriter).toBe(true);
      expect((await attempt('independent-input'))?.state).toBe('creating');
      heldRepositoryLock.release();
      heldRepositoryLock = undefined;
      await readResult('independent-input', 'accepted');
      expect((await attempt('second-input'))?.state).toBe('cleaning');
      expect(await runtime.getCommand('second-input')).toBeNull();
      expect(
        await runtime.waitForCommand('independent-input', { timeoutMs: 10_000 }),
      ).toMatchObject({
        status: 'applied',
      });
      await modelCalls(2);
      const independentTarget = fileURLToPath((await attempt('independent-input'))!.targetUri!);
      barrier.release.resolve();
      serviceRemovalBarrier = undefined;
      if (windows) {
        const deadline = Date.now() + fixtureTimeout;
        while (!heldRemoval && Date.now() < deadline) {
          if (fixtureFailure) throw fixtureFailure;
          await Bun.sleep(50);
        }
        expect(heldRemoval).toBeDefined();
        const held = heldRemoval!;
        await coordinator.close();
        coordinator = createDesktopStartupWorktreeCoordinator(coordinatorOptions);
        coordinator.start();
        const pending = await readResult('second-input', 'cleaning');
        const target = fileURLToPath((await attempt(pending.commandId))!.targetUri!);
        await Bun.sleep(1200);
        expect((await readResult('second-input', 'cleaning')).revision).toBe(pending.revision);
        expect(baseFor(target)).toBe(oldWindowsRoot);
        expect(dirname(held.gate.directory)).toBe(gatesFor(target));
        const members = held.child.retainMembers();
        try {
          const original = members.find(
            ({ pid, creationTime }) =>
              pid === held.child.pid && creationTime === held.child.rootCreationTime,
          );
          expect(original?.inspect()).toBe('alive');
        } finally {
          for (const member of members) member.close();
        }
        expect(fenceStartupWorktreeGate(held.gate)).toEqual({ state: 'busy' });
        expect(existsSync(target)).toBe(true);
        expect(registeredRoots()).toContain(target);
        expect(
          (await reserve('retry-input', 'second', undefined, retryContent)).attempts[0],
        ).toMatchObject({ phase: 'reserved', sessionId: 'second' });
        await held.finish();
        heldRemoval = undefined;
      }
      expect((await readResult('second-input', 'cancelled')).branch).toBe('main');
      const cancelled = (await attempt('second-input'))!;
      const cancelledTarget = fileURLToPath(cancelled.targetUri!);
      expect(await runtime.getCommand('second-input')).toBeNull();
      expect(cancelledTarget).not.toBe(failedCheckout!);
      assertCleaned(cancelledTarget);
      if (windows) expect(readdirSync(gatesFor(cancelledTarget))).toEqual([]);
      expect(await runtime.listMessages('second')).toEqual([
        ...failedMessages,
        expect.objectContaining({
          content: retryContent,
          originCommandId: 'retry-input',
          runId: null,
        }),
      ]);
      expect(await visibleSessionIds()).toContain('second');
      await modelCalls(2);
      expect(modelRoots.has('second')).toBe(false);

      let stopping: Promise<void> | undefined;
      await expect(settings.save(expectedStoreId, 'relative')).rejects.toThrow(
        'desktop_worktree_directory_invalid',
      );
      await expect(settings.save(expectedStoreId, dataRoot)).rejects.toThrow(
        'desktop_worktree_directory_invalid',
      );
      const underHome = join(dataRoot, 'custom-trees');
      expect(await settings.save(expectedStoreId, underHome)).toMatchObject({
        customDirectory: underHome,
      });
      expect(await settings.save(expectedStoreId, customRoot)).toMatchObject({
        customDirectory: customRoot,
        defaultDirectory: worktreeRoot,
      });
      expect(existsSync(customRoot)).toBe(false);
      onMutation = async () => {
        stopping = coordinator.close();
      };
      await reserve('retry-input', 'second', undefined, retryContent);
      await submit('retry-input', { kind: 'run.start', content: retryContent });
      const deadline = Date.now() + fixtureTimeout;
      while (!stopping && Date.now() < deadline) await Bun.sleep(50);
      expect(stopping).toBeDefined();
      await stopping;
      const interrupted = (await attempt('retry-input'))!;
      expect(interrupted.state).toBe('creating');
      expect(await runtime.getCommand('retry-input')).toBeNull();
      const interruptedMessages = await runtime.listMessages('second');
      expect(interruptedMessages).toEqual([
        ...failedMessages,
        expect.objectContaining({ content: retryContent, role: 'user', runId: null }),
      ]);
      expect(interrupted.targetUri).not.toBe(cancelled.targetUri);
      const interruptedTarget = fileURLToPath(interrupted.targetUri!);
      expect(baseFor(interruptedTarget)).toBe(customRoot);
      expect(existsSync(interruptedTarget)).toBe(true);
      await settings.save(expectedStoreId, null);

      onMutation = undefined;
      coordinator = createDesktopStartupWorktreeCoordinator(coordinatorOptions);
      coordinator.start();
      await readResult('retry-input', 'accepted');
      const retry = await runtime.waitForCommand('retry-input', { timeoutMs: 10_000 });
      expect(retry.status, JSON.stringify(retry)).toBe('applied');
      await modelCalls(3);
      expect((await runtime.listMessages('second')).filter(({ role }) => role === 'user')).toEqual([
        ...failedMessages,
        expect.objectContaining({ id: interruptedMessages[1]!.id, runId: expect.any(String) }),
      ]);
      expect(model.requests[2]!.messages.filter(({ role }) => role === 'user')).toEqual([
        expect.objectContaining({ content: retryContent }),
      ]);
      expect(modelRoots.get('second')).toBe(interrupted.targetUri!);
      expect(await settings.readCustomRoot(expectedStoreId)).toBeUndefined();
      expect(readdirSync(gatesFor(interruptedTarget))).toEqual([]);
      expect((await readCheckout('second', 'tracked.txt')).content).toContain('base');
      expect(await describeRead('second', join(acceptedTarget, 'tracked.txt'))).toMatchObject({
        hardAllowed: true,
      });
      expect(await runtime.getSessionExecutionRoot({ sessionId: 'second' })).toMatchObject({
        effectiveRootUri: interrupted.targetUri,
        epoch: '1',
      });
      expect(readdirSync(gatesFor(acceptedTarget))).toEqual([]);
      if (windows) expect(readdirSync(windowsShellRoot)).toEqual([]);
      expect(registeredRoots().sort()).toEqual(
        [source, acceptedTarget, independentTarget, fileURLToPath(interrupted.targetUri!)].sort(),
      );
      expect(git('rev-parse', 'HEAD')).toBe(sourceHead);
      expect(readFileSync(join(source, 'tracked.txt'), 'utf8')).toBe('source-local\n');

      const inventory = async () =>
        (await coordinator.port({ operation: 'storageList', expectedStoreId, afterSeq: '0' }))
          .storage!.rows;
      const tree = { expectedStoreId, commandId: 'independent-input' };
      const inspect = async () =>
        (await coordinator.port({ operation: 'storageInspect', ...tree })).storage!.rows[0]!;
      const owner = (await runtime.getSession('independent'))!;
      expect((await inventory()).find((r) => r.path === independentTarget)).toMatchObject({
        workspaceId: owner.workspaceId,
        project: (await runtime.getWorkspace(owner.workspaceId))!.name,
        title: owner.title,
      });
      expect(await inspect()).toMatchObject({
        status: 'ready',
        title: owner.title.trim() || owner.id,
      });
      expect(storageChecks).toBe(0);
      const initialUsage = await measure(expectedStoreId);
      expect(initialUsage.incompleteWorktrees).toBeUndefined();
      expect(initialUsage.sizes.worktrees).toBeGreaterThanOrEqual(5);

      // An interrupted reservation before launch must be retired without dispatching Git.
      await coordinator.close();
      const pendingRemoval = await runtime.advanceStartupWorktree({
        ...tree,
        subjectId,
        expectedRevision: (await attempt(tree.commandId))!.revision,
        change: {
          kind: 'reserveRemoval',
          token: 'a'.repeat(64),
          ownerId: 'prior-service',
          sessionSnapshot: { revision: owner.controlRevision, nextSeq: owner.nextSeq },
        },
      });
      expect(
        await runtime
          .renameSession({
            expectedStoreId,
            subjectId,
            commandId: 'rename-during-removal',
            sessionId: owner.id,
            title: 'Changed',
            ifRevision: owner.controlRevision,
          })
          .then(
            () => '',
            (e) => e.code,
          ),
      ).toBe('execution_root_remove_pending');
      coordinator = createDesktopStartupWorktreeCoordinator(coordinatorOptions);
      expect((await inventory()).find((r) => r.commandId === tree.commandId)?.status).toBe(
        'removing',
      );
      expect((await inspect()).status).toBe('removing');
      coordinator.start();
      const recoveryDeadline = Date.now() + fixtureTimeout;
      while (
        (await attempt(tree.commandId))!.revision === pendingRemoval.revision &&
        Date.now() < recoveryDeadline
      )
        await Bun.sleep(30);
      expect(existsSync(independentTarget)).toBe(true);
      const checked = await inspect();
      expect(checked, JSON.stringify(workerFailures)).toMatchObject({
        status: 'ready',
        path: independentTarget,
      });
      const remove = {
        operation: 'storageRemove' as const,
        deleteLinkedSession: true as const,
        ...tree,
        fingerprint: checked.fingerprint!,
      };
      expect(
        await coordinator.port({ ...remove, deleteLinkedSession: undefined }).then(
          () => '',
          (e) => e.code,
        ),
      ).toBe('worktree_target_changed');
      expect((await runtime.getSession('independent'))!.deletedAt).toBeNull();
      await runtime.renameSession({
        expectedStoreId,
        subjectId,
        commandId: 'rename-after-recovery',
        sessionId: owner.id,
        title: 'Changed',
        ifRevision: owner.controlRevision,
      });
      expect(
        await coordinator.port(remove).then(
          () => '',
          (e) => e.code,
        ),
      ).toBe('worktree_target_changed');
      remove.fingerprint = (await inspect()).fingerprint!;
      const localFile = join(independentTarget, 'keep.txt');
      writeFileSync(localFile, 'keep');
      expect((await measure(expectedStoreId)).sizes.worktrees).toBe(
        initialUsage.sizes.worktrees + 4,
      );
      expect(
        await coordinator.port(remove).then(
          () => '',
          (e) => e.code,
        ),
      ).toBe('worktree_target_changed');
      expect(readFileSync(localFile, 'utf8')).toBe('keep');
      expect((await runtime.getSession('independent'))!.deletedAt).toBeNull();
      const filePreview = (await inspect()).fingerprint!;
      const notAfter = Date.now();
      await Bun.sleep(15);
      writeFileSync(join(independentTarget, 'tracked.txt'), 'edited');
      expect(
        await coordinator.port({ ...remove, fingerprint: filePreview, notAfter }).then(
          () => '',
          (e) => e.code,
        ),
      ).toBe('target_identity_changed');
      expect(existsSync(independentTarget)).toBe(true);
      expect((await runtime.getSession('independent'))!.deletedAt).toBeNull();
      expect(storageChecks).toBe(1);
      expect(
        await coordinator.port({ ...remove, fingerprint: '0'.repeat(64) }).then(
          () => '',
          (e) => e.code,
        ),
      ).toBe('worktree_target_changed');
      expect(existsSync(independentTarget)).toBe(true);
      expect(
        (await coordinator.port({ ...remove, fingerprint: (await inspect()).fingerprint! })).storage
          ?.removed,
      ).toBe(tree.commandId);
      expect(existsSync(independentTarget)).toBe(false);
      expect(await inspect()).toBeUndefined();
      expect((await runtime.getSession('independent'))!.deletedAt).not.toBeNull();
      expect(await runtime.getCommand('independent-input')).toMatchObject({ status: 'applied' });
      expect((await measure(expectedStoreId)).sizes.worktrees).toBeLessThan(
        initialUsage.sizes.worktrees,
      );
      expect((await inventory()).map((r) => r.path)).not.toContain(independentTarget);
      expect(git('rev-parse', 'main')).toBe(sourceHead);
      expect(
        await coordinator.port(remove).then(
          () => '',
          (e) => e.code,
        ),
      ).toBe('startup_worktree_missing');

      await start('legacy-input', 'legacy');
      const legacyDeadline = Date.now() + fixtureTimeout;
      while (!stoppingAfterLegacyCreate && Date.now() < legacyDeadline) await Bun.sleep(50);
      expect(stoppingAfterLegacyCreate).toBeDefined();
      await stoppingAfterLegacyCreate;
      expect((await attempt('legacy-input'))?.state).toBe('creating');
      const legacyMessages = await runtime.listMessages('legacy');
      coordinator = createDesktopStartupWorktreeCoordinator(coordinatorOptions);
      coordinator.start();
      const legacyPending = await readResult('legacy-input', 'cleaning');
      expect(legacyPending.code).toBe('worktree_creation_failed');
      expect(legacyTarget).toBeDefined();
      const gates = gatesFor(legacyTarget!);
      const [legacyGate] = readdirSync(gates);
      expect(legacyGate).toBeDefined();
      expect(JSON.parse(readFileSync(join(gates, legacyGate!, 'receipt.json'), 'utf8'))).toEqual({
        token: legacyGate,
        fenced: true,
      });
      expect(git('-C', legacyTarget!, 'rev-parse', 'HEAD')).toBe(sourceHead);
      expect(git('-C', legacyTarget!, 'status', '--porcelain')).toBe('');

      await coordinator.close();
      legacyCleanupUnavailable = false;
      coordinator = createDesktopStartupWorktreeCoordinator(coordinatorOptions);
      coordinator.start();
      expect(await readResult('legacy-input', 'failed')).toMatchObject({
        code: legacyPending.code,
      });
      const settledLegacy = (await attempt('legacy-input'))!;
      expect(settledLegacy).toMatchObject({
        ownerId: null,
        identity: null,
        evidence: { cleanup: { outcome: 'retained', reason: 'worktree_allocation_unverified' } },
      });
      expect(
        await store.listStartupWorktrees({ ...scope, sessionId: 'legacy', pendingOnly: true }),
      ).toEqual([]);
      expect(await runtime.getCommand('legacy-input')).toBeNull();
      expect(await runtime.listMessages('legacy')).toEqual(legacyMessages);
      expect(registeredRoots()).toContain(legacyTarget!);
      expect(readFileSync(join(legacyTarget!, 'tracked.txt'), 'utf8')).toBe('base\n');

      await start('legacy-retry', 'legacy');
      await readResult('legacy-retry', 'accepted');
      await modelCalls(4);
      const newLegacyTarget = fileURLToPath((await attempt('legacy-retry'))!.targetUri!);
      expect(newLegacyTarget).not.toBe(legacyTarget);
      expect(modelRoots.get('legacy')).toBe(pathToFileURL(newLegacyTarget).href);
      expect(await attempt('legacy-input')).toEqual(settledLegacy);
      expect(registeredRoots()).toContain(legacyTarget!);

      await reserve('local-failure', 'failed-preparation');
      const localFailure = {
        operation: 'failPreparation' as const,
        expectedStoreId,
        commandId: 'local-failure',
        reason: 'input_file_not_found',
      };
      expect((await coordinator.port(localFailure)).attempts[0]).toMatchObject({
        code: localFailure.reason,
      });
      const failedPreparation = await readResult('local-failure', 'failed');
      expect(failedPreparation.code).toBe(localFailure.reason);
      expect(
        (await coordinator.port({ ...localFailure, reason: 'late_local_failure' })).attempts[0],
      ).toEqual(failedPreparation);
      expect(await runtime.listMessages('failed-preparation')).toEqual([
        expect.objectContaining({
          content: 'hello',
          runId: null,
          originCommandId: 'local-failure',
        }),
      ]);
      expect(await runtime.getCommand('local-failure')).toBeNull();

      const missingBranch = 'fixture-does-not-have-this-branch';
      await reserve('preflight-file', 'preflight-file', missingBranch, '');
      const preflightScope = { expectedStoreId, subjectId, sessionId: 'preflight-file' };
      const preflightFile = await runtime.uploadInputFile({
        ...preflightScope,
        id: 'only-attachment',
        name: 'only-attachment.txt',
        mediaType: 'text/plain',
        content: [Buffer.from('Sent before the Git preflight failed.')],
      });
      await submit('preflight-file', { kind: 'run.start', content: '', files: [preflightFile] });
      expect(await readResult('preflight-file', 'failed')).toMatchObject({
        code: 'invalid_base_ref',
      });
      expect(await runtime.listMessages('preflight-file')).toEqual([
        expect.objectContaining({ content: '', runId: null, files: [preflightFile] }),
      ]);
      expect(await attempt('preflight-file')).toMatchObject({ targetUri: null, request: null });
      expect((await store.getModelContext(preflightScope)).messages).toEqual([]);
      await modelCalls(4);

      for (const [index, outcome] of (['failed', 'cancelled'] as const).entries()) {
        const sessionId = `immediate-retry-${outcome}`;
        const liveScope = { expectedStoreId, subjectId, sessionId };
        const oldCommand = `${outcome}-with-working-copy`;
        const newCommand = `fresh-after-${outcome}-with-working-copy`;
        const oldPrompt = `Original prompt in ${outcome} attempt`;
        const newPrompt = `New prompt after ${outcome} attempt`;
        await reserve(oldCommand, sessionId, undefined, oldPrompt);
        const oldFile = await runtime.uploadInputFile({
          ...liveScope,
          id: `${outcome}-old-worktree-attachment`,
          name: 'old.txt',
          mediaType: 'text/plain',
          content: [Buffer.from('old working copy\n')],
        });
        const artifactPaths = new Map<string, string>();
        const cleanup = { rootUri: '', entered: false, release: Promise.withResolvers<void>() };
        const verification = { sessionId, entered: false, release: Promise.withResolvers<void>() };
        onInputVerified = async ({ reference, rootUri, relativePath }) => {
          artifactPaths.set(reference.id, join(fileURLToPath(rootUri), relativePath));
          if (reference.id === oldFile.reference!.id) {
            cleanup.rootUri = rootUri;
            heldBindingCheck = cleanup;
            if (outcome === 'cancelled') heldWorkingVerification = verification;
            else await setSourceTrust('fail-after-materializing-old-copy', false);
          }
        };
        expect(
          (await submit(oldCommand, { kind: 'run.start', content: oldPrompt, files: [oldFile] }))
            .attempts[0]?.phase,
        ).toBe('creating');
        const oldTarget = (await attempt(oldCommand))!.targetUri!;
        const deadline = Date.now() + fixtureTimeout;
        if (outcome === 'cancelled') {
          while (!verification.entered && Date.now() < deadline) await Bun.sleep(50);
          expect(verification.entered).toBe(true);
          const cancellation = await coordinator.port({
            operation: 'cancel',
            expectedStoreId,
            commandId: oldCommand,
          });
          expect(cancellation.attempts[0]).toMatchObject({ phase: 'cancelling', sessionId });
        } else {
          expect(await readResult(oldCommand, 'cleaning')).toMatchObject({
            code: 'workspace_untrusted',
          });
          while (!cleanup.entered && Date.now() < deadline) await Bun.sleep(50);
          expect(cleanup.entered).toBe(true);
          await setSourceTrust('restore-source-for-immediate-retry', true);
        }
        const oldBlob = artifactPaths.get(oldFile.reference!.id)!;
        expect(readFileSync(oldBlob, 'utf8')).toBe('old working copy\n');
        expect(await runtime.getCommand(oldCommand)).toBeNull();

        expect(
          (await reserve(newCommand, sessionId, undefined, newPrompt)).attempts[0],
        ).toMatchObject({ phase: 'reserved', sessionId });
        const reservedMessages = [
          expect.objectContaining({ content: newPrompt, originCommandId: newCommand, runId: null }),
        ];
        if (outcome === 'failed') {
          reservedMessages.unshift(
            expect.objectContaining({
              content: oldPrompt,
              originCommandId: oldCommand,
              runId: null,
            }),
          );
        }
        expect(await runtime.listMessages(sessionId)).toEqual(reservedMessages);
        const newFile = await runtime.uploadInputFile({
          ...liveScope,
          id: `${outcome}-new-worktree-attachment`,
          name: 'new.txt',
          mediaType: 'text/plain',
          content: [Buffer.from('new working copy\n')],
        });
        await submit(newCommand, { kind: 'run.start', content: newPrompt, files: [newFile] });
        await readResult(newCommand, 'accepted');
        expect(await runtime.waitForCommand(newCommand, { timeoutMs: 10_000 })).toMatchObject({
          status: 'applied',
        });
        const newTarget = (await attempt(newCommand))!.targetUri!;
        expect(newTarget).not.toBe(oldTarget);
        expect(await runtime.getSessionExecutionRoot({ sessionId })).toMatchObject({
          effectiveRootUri: newTarget,
          epoch: '1',
        });
        const newBlob = artifactPaths.get(newFile.reference!.id)!;
        expect((await attempt(oldCommand))?.state).toBe('cleaning');
        expect(readFileSync(oldBlob, 'utf8')).toBe('old working copy\n');
        expect(readFileSync(newBlob, 'utf8')).toBe('new working copy\n');
        expect(registeredRoots()).toContain(fileURLToPath(oldTarget));
        expect(registeredRoots()).toContain(fileURLToPath(newTarget));
        await modelCalls(5 + index);
        const livePrompt = JSON.stringify(
          model.requests[4 + index]!.messages.filter(({ role }) => role === 'user'),
        );
        expect(livePrompt).toContain(newPrompt);
        expect(livePrompt).not.toContain(oldPrompt);
        expect(modelRoots.get(sessionId)).toBe(newTarget);

        if (outcome === 'cancelled') {
          expect((await readResult(oldCommand, 'cancelling')).phase).toBe('cancelling');
          expect(cleanup.entered).toBe(false);
          verification.release.resolve();
          const cleanupDeadline = Date.now() + fixtureTimeout;
          while (!cleanup.entered && Date.now() < cleanupDeadline) await Bun.sleep(50);
          expect(cleanup.entered).toBe(true);
        }
        cleanup.release.resolve();
        const oldResult = await readResult(oldCommand, outcome);
        if (outcome === 'failed') expect(oldResult.code).toBe('workspace_untrusted');
        assertCleaned(fileURLToPath(oldTarget), [legacyGate!]);
        expect(readFileSync(oldBlob, 'utf8')).toBe('old working copy\n');
        expect(livePrompt).not.toContain(oldBlob);
        expect(readFileSync(newBlob, 'utf8')).toBe('new working copy\n');
        expect(registeredRoots()).toContain(fileURLToPath(newTarget));
        expect(await runtime.getSessionExecutionRoot({ sessionId })).toMatchObject({
          effectiveRootUri: newTarget,
          epoch: '1',
        });
        heldWorkingVerification = undefined;
        heldBindingCheck = undefined;
      }

      const sessionId = 'switch-to-project';
      const switchScope = { expectedStoreId, subjectId, sessionId };
      const commandId = 'original-worktree-input';
      const continuationCommandId = 'continue-project-input';
      const content = 'Keep this authored message in the original project';
      await reserve(commandId, sessionId, undefined, content);
      const [authored] = await runtime.listMessages(sessionId);
      const upload = (id: string) =>
        runtime.uploadInputFile({
          ...switchScope,
          id,
          name: 'note.txt',
          mediaType: 'text/plain',
          content: [Buffer.from('same file content\n')],
        });
      const worktreeFile = await upload('original-worktree-file');
      const verification = { sessionId, entered: false, release: Promise.withResolvers<void>() };
      const artifactByRef = new Map<string, string>();
      onInputVerified = async ({ reference, rootUri, relativePath }) => {
        artifactByRef.set(reference.id, join(fileURLToPath(rootUri), relativePath));
        if (reference.id === worktreeFile.reference!.id) heldWorkingVerification = verification;
      };
      await submit(commandId, { kind: 'run.start', content, files: [worktreeFile] });
      const switchDeadline = Date.now() + fixtureTimeout;
      while (!verification.entered && Date.now() < switchDeadline) await Bun.sleep(50);
      expect(verification.entered).toBe(true);
      const originalTarget = fileURLToPath((await attempt(commandId))!.targetUri!);
      expect(registeredRoots()).toContain(originalTarget);
      const [switching] = (
        await coordinator.port({
          operation: 'cancel',
          expectedStoreId,
          commandId,
          continuationCommandId,
        })
      ).attempts;
      expect(switching).toMatchObject({ phase: 'cancelling', continuationCommandId });
      expect((await runtime.listMessages(sessionId))[0]?.id).toBe(authored?.id);
      const projectFile = await upload('original-project-file');
      const deliver = () =>
        coordinator.port({
          operation: 'continueInWorkspace',
          expectedStoreId,
          commandId,
          continuationCommandId,
          request: { kind: 'run.start', content, files: [projectFile] },
        });
      await deliver();
      await modelCalls(7);
      expect(modelRoots.get(sessionId)).toBe(pathToFileURL(source).href);
      expect(await runtime.getCommand(commandId)).toBeNull();
      expect(await runtime.getCommand(continuationCommandId)).toMatchObject({ status: 'applied' });
      expect((await runtime.listMessages(sessionId)).filter(({ role }) => role === 'user')).toEqual(
        [
          expect.objectContaining({
            id: authored!.id,
            content,
            originCommandId: continuationCommandId,
            files: [projectFile],
          }),
        ],
      );
      expect((await attempt(commandId))?.state).toBe('cleaning');
      verification.release.resolve();
      const result = await readResult(commandId, 'cancelled');
      expect((await deliver()).attempts[0]).toEqual(result);
      assertCleaned(originalTarget, [legacyGate!]);
      expect(artifactByRef.get(worktreeFile.reference!.id)).toBe(
        artifactByRef.get(projectFile.reference!.id),
      );
      expect(readFileSync(artifactByRef.get(projectFile.reference!.id)!, 'utf8')).toBe(
        'same file content\n',
      );
      await modelCalls(7);

      const discoveryRoot = (await settings.readCustomRoot(expectedStoreId)) ?? worktreeRoot;
      const external = join(discoveryRoot, 'unregistered');
      git('worktree', 'add', '--detach', external, 'HEAD');
      mkdirSync(join(discoveryRoot, 'ordinary-folder'));
      const listed = await inventory();
      expect(listed.filter((row) => row.status === 'unmanaged').map((row) => row.path)).toEqual([
        external,
      ]);
      expect(new Set(listed.map((row) => row.path)).size).toBe(listed.length);
      const found = listed.find((row) => row.path === external)!;
      expect(found.fingerprint).toBeUndefined();
      expect(
        await coordinator
          .port({
            operation: 'storageRemove',
            expectedStoreId,
            commandId: found.commandId,
            fingerprint: 'a'.repeat(64),
          })
          .then(
            () => '',
            (e) => e.code,
          ),
      ).toBe('worktree_target_changed');
      expect(existsSync(external)).toBe(true);
      writeFileSync(join(external, 'local.txt'), 'change');
      const externalScope = { expectedStoreId, commandId: found.commandId };
      const previousChecks = storageChecks;
      const proof = (await coordinator.port({ ...externalScope, operation: 'storageInspect' }))
        .storage!.rows[0]!;
      expect(proof.status).toBe('ready');
      expect(storageChecks).toBe(previousChecks);
      expect(
        (
          await coordinator.port({
            ...externalScope,
            operation: 'storageRemove',
            fingerprint: proof.fingerprint!,
          })
        ).storage?.removed,
      ).toBe(found.commandId);
      expect(existsSync(external)).toBe(false);
      expect(readFileSync(join(source, 'tracked.txt'), 'utf8')).toBe('source-local\n');
    } finally {
      serviceRemovalBarrier?.release.resolve();
      heldWorkingVerification?.release.resolve();
      heldBindingCheck?.release.resolve();
      try {
        heldRepositoryLock?.release();
        await heldRemoval?.finish();
      } finally {
        await coordinator.close();
        await runtime.close();
      }
    }
  },
  // The Windows run serially creates and cleans up several real checkouts across restarts.
  windows ? 300_000 : 85_000,
);
