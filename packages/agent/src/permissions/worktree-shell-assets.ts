import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { lstat, readdir, readFile, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';
import { createMacosHostShellJob, type TrustedWorkerLaunch } from '@kite-ai/agent/jobs/shell';
import { gitWorktreeAssetDirectory } from '@kite-ai/agent/shell';
import type { JobHandle } from '../extensions';
import { JobStartError } from '../extensions';
import {
  launchIdentityAsync,
  mapAssetVerification,
  verifyLaunchIdentitiesAsync,
} from '../jobs/launch-identity';
import { windowsGitProgram } from '../jobs/windows-git-bash';
import { powerShellLaunchIdentities, type WindowsPowerShell } from '../jobs/windows-powershell';
import {
  runWindowsStartupWorktreeGuardian,
  windowsStartupWorktreeGuardianPath,
} from '../jobs/windows-startup-worktree';
import { nodeFfiAsset } from '../platform/native-ffi';
import { runtimeEnvironment } from '../platform/runtime';
import { AgentError } from '../storage/types';
import { parseWorktreeAssetManifest } from '../tools/git-worktree/asset-manifest';
import {
  buildWorkerCommand,
  type GitWorktreeConfiguration,
  validateFrame,
  type WorktreePhase,
  type WorktreeRequest,
  workerArguments,
  worktreeContainerRoot,
  limits as worktreeLimits,
  worktreeRuntimeArguments,
} from '../tools/git-worktree/protocol';
import {
  desktopStartupWorktreeCleanupEnvironment,
  desktopStartupWorktreeGateEnvironment,
  isDesktopStartupWorktreeRoot,
  type StartupWorktreeCleanup,
  type StartupWorktreeGate,
} from '../tools/git-worktree/startup-gate';
import { macosGitCandidates } from './macos-git';
import {
  assertShellConfiguration,
  asset,
  inspectShellAssets,
  type ShellAsset,
  shellWorkerExecutableAsset,
} from './shell-assets';
import type { ShellConfigurationOptions } from './shell-options';
import { workerEnvironment } from './worktree-worker-environment';

export function hashShellObject(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

/** Allowlist is applied before the guardian, shell, or worker interpreter can execute. */
export async function worktreeAssets(
  options: ShellConfigurationOptions,
  cwd: string,
  bun: ShellAsset,
  windowsGit: string | ShellAsset | undefined,
  signal?: AbortSignal,
  launcher?: { kind: 'powershell'; powerShell: WindowsPowerShell } | { kind: 'desktop-startup' },
) {
  const root = gitWorktreeAssetDirectory();
  const nativeWorker = launcher?.kind === 'powershell' ? launcher.powerShell : undefined;
  const startupWindows = options.platform === 'win32' && launcher?.kind === 'desktop-startup';
  const defaultRoot = join(homedir(), '.kite-code', 'worktrees');
  const unavailable = (code: string) => ({
    configuration: {
      configurationId: options.configurationId,
      sourceCwd: cwd,
      defaultRoot,
      bunPath: bun.path,
      workerPath: join(root, 'worker.js'),
      configPath: join(root, 'empty-bunfig.toml'),
      git: { path: '', sha256: '' },
      hooksPath: join(root, 'empty-hooks'),
      unavailable: code,
    } satisfies GitWorktreeConfiguration,
    assets: [] as ShellAsset[],
    profile: undefined as TrustedWorkerLaunch | undefined,
    async verify(_signal?: AbortSignal) {
      throw new AgentError(code);
    },
  });
  try {
    if (
      options.platform !== 'win32' &&
      !['sh', 'bash', 'dash'].includes(basename(await realpath(options.shellExecutable)))
    )
      return unavailable('unsupported_shell_configuration');
    if (options.windows?.kind === 'native-git-bash' && !nativeWorker && !startupWindows)
      return unavailable('worktree_worker_unavailable');
    const manifestPath = join(root, 'manifest.json');
    const manifestAsset = await asset(manifestPath, false, signal);
    const bytes = await readFile(manifestAsset.path);
    if (
      bytes.length > 8192 ||
      createHash('sha256').update(bytes).digest('hex') !== manifestAsset.digest
    )
      throw new AgentError('worktree_asset_changed');
    const manifest = parseWorktreeAssetManifest(JSON.parse(bytes.toString('utf8')));
    if (!manifest) throw new AgentError('worktree_asset_changed');
    if (launcher?.kind === 'desktop-startup' && !manifest.desktopStartupGate)
      return unavailable('worktree_worker_unavailable');
    const worker = await asset(join(root, 'worker.js'), false, signal);
    const config = await asset(join(root, 'empty-bunfig.toml'), false, signal);
    if (
      manifest.files['worker.js'] !== worker.digest ||
      manifest.files['empty-bunfig.toml'] !== config.digest
    )
      throw new AgentError('worktree_asset_changed');
    const hooks = join(root, 'empty-hooks');
    const hookIdentity = await launchIdentityAsync(hooks, false, signal);
    if (
      !(await lstat(hooks)).isDirectory() ||
      (await lstat(hooks)).isSymbolicLink() ||
      (await readdir(hooks)).length !== 0
    )
      throw new AgentError('worktree_asset_changed');
    const candidates =
      options.platform === 'win32'
        ? typeof windowsGit === 'string'
          ? [windowsGit]
          : []
        : await macosGitCandidates();
    let git = typeof windowsGit === 'object' ? windowsGit : undefined;
    for (const candidate of candidates) {
      try {
        git = await asset(candidate, true, signal);
        break;
      } catch {
        signal?.throwIfAborted();
      }
    }
    if (!git) return unavailable('git_not_found');
    const env = runtimeEnvironment(bun.path, workerEnvironment(options, git.path, bun.path));
    const configuration: GitWorktreeConfiguration = {
      configurationId: options.configurationId,
      defaultRoot,
      sourceCwd: cwd,
      bunPath: bun.path,
      workerPath: worker.path,
      configPath: config.path,
      ...(env.ELECTRON_RUN_AS_NODE ? { electronNode: true } : {}),
      git: { path: git.path, sha256: git.digest },
      hooksPath: hookIdentity.canonical,
    };
    const profileBase = {
      version: 1 as const,
      env: Object.freeze(env),
      bunFlags: Object.freeze(worktreeRuntimeArguments(configuration)),
    };
    const profile: TrustedWorkerLaunch = Object.freeze({
      ...profileBase,
      digest: hashShellObject({
        ...profileBase,
        config,
        bun,
        ...(nativeWorker ? { workerPowerShell: powerShellLaunchIdentities(nativeWorker) } : {}),
      }),
    });
    const captured = [worker, config, git, manifestAsset];
    configuration.identity = hashShellObject({
      configuration,
      assets: [...captured, bun],
      hooks: hookIdentity,
      profile,
    });
    Object.freeze(configuration.git);
    Object.freeze(configuration);
    for (const item of captured) Object.freeze(item);
    Object.freeze(captured);
    return {
      configuration,
      assets: captured,
      profile,
      async verify(verificationSignal?: AbortSignal) {
        if (nativeWorker)
          await verifyLaunchIdentitiesAsync(
            powerShellLaunchIdentities(nativeWorker),
            verificationSignal,
          );
        const actual = await mapAssetVerification(
          captured,
          (item, readSignal, index) => asset(item.path, index === 2, readSignal),
          verificationSignal,
        );
        if (actual.some((item, index) => item.digest !== captured[index]!.digest))
          throw new AgentError('worktree_asset_changed');
        const current = await launchIdentityAsync(hooks, false, verificationSignal);
        if (
          JSON.stringify(current) !== JSON.stringify(hookIdentity) ||
          !(await lstat(hooks)).isDirectory() ||
          (await lstat(hooks)).isSymbolicLink() ||
          (await readdir(hooks)).length !== 0
        )
          throw new AgentError('worktree_asset_changed');
      },
    };
  } catch (error) {
    signal?.throwIfAborted();
    return unavailable(error instanceof AgentError ? error.code : 'worktree_asset_changed');
  }
}

/** Private Service adapter for a fixed Git worker, independent of model tool authorization. */
export function desktopStartupWorktreeHostAvailable(options?: ShellConfigurationOptions) {
  return (
    !!options?.host &&
    options.platform === process.platform &&
    (options.platform === 'darwin' ||
      (options.platform === 'win32' &&
        process.arch === 'x64' &&
        !!options.windows &&
        existsSync(windowsStartupWorktreeGuardianPath(gitWorktreeAssetDirectory()))))
  );
}
export async function createDesktopStartupWorktreeWorker(input: {
  options: ShellConfigurationOptions;
  source: string;
  sessionId: string;
  signal: AbortSignal;
  customRoot?: string;
}) {
  const { options, source, sessionId, signal, customRoot } = input;
  if (!desktopStartupWorktreeHostAvailable(options))
    throw new AgentError('worktree_worker_unavailable');
  assertShellConfiguration(options);
  const windows = options.windows;
  const [supervisor, bun, shell] = windows
    ? [undefined, await shellWorkerExecutableAsset(options.bunExecutable, signal)]
    : await inspectShellAssets(options, signal);
  if (!bun || (!windows && (!supervisor || !shell)))
    throw new AgentError('worktree_worker_unavailable');
  const installedGit =
    windows?.kind === 'powershell' ? windows.gitExecutable : windows?.fullShellExecutable;
  const git = installedGit && windowsGitProgram(installedGit);
  const worktree = await worktreeAssets(
    options,
    source,
    bun,
    git && /^git\.exe$/iu.test(basename(git)) ? git : undefined,
    signal,
    { kind: 'desktop-startup' },
  );
  const { configuration: defaultConfiguration, profile } = worktree;
  if (!profile || !defaultConfiguration.defaultRoot)
    throw new AgentError(defaultConfiguration.unavailable ?? 'worktree_worker_unavailable');
  const defaultRoot = customRoot ?? defaultConfiguration.defaultRoot;
  const configuration = { ...defaultConfiguration, defaultRoot };
  const permitsRoot = (root: string) =>
    customRoot
      ? isAbsolute(root) && relative(customRoot, root) === ''
      : isDesktopStartupWorktreeRoot(root, defaultRoot);
  const host = options.host!;
  const windowsLaunch =
    windows &&
    (await (async () => {
      const guardian = windowsStartupWorktreeGuardianPath(dirname(configuration.workerPath));
      const [entry, executable, worker] = await Promise.all([
        launchIdentityAsync(guardian, true, signal),
        launchIdentityAsync(bun.path, true, signal),
        launchIdentityAsync(configuration.workerPath, true, signal),
      ]);
      if (executable.digest !== bun.digest || worker.digest !== worktree.assets[0]?.digest)
        throw new AgentError('worktree_asset_changed');
      return { stateRoot: windows.stateRoot, guardian: entry, executable, worker };
    })());
  return {
    defaultRoot,
    async execute(
      command: Omit<
        WorktreeRequest,
        'schemaVersion' | 'configurationId' | 'sourceCwd' | 'git' | 'hooksPath'
      >,
      context: {
        signal: AbortSignal;
        gate?: StartupWorktreeGate;
        cleanup?: StartupWorktreeCleanup;
        writableRoot?: string;
        repositoryWriteRoot?: string;
      },
    ) {
      const { cleanup, gate, writableRoot, repositoryWriteRoot } = context;
      const mutation = (['create', 'remove'] satisfies WorktreePhase[]).some(
        (phase) => phase === command.phase,
      );
      if (
        mutation !== !!gate ||
        (gate &&
          (gate.token !== command.operationToken || !writableRoot || !repositoryWriteRoot)) ||
        (cleanup && command.phase !== 'prepare_remove' && command.phase !== 'remove')
      )
        throw new AgentError('worktree_protocol_error');
      const operationSignal = AbortSignal.any([
        context.signal,
        AbortSignal.timeout(mutation ? 120_000 : 30_000),
      ]);
      await worktree.verify(operationSignal);
      const request: WorktreeRequest = {
        ...command,
        schemaVersion: 1,
        configurationId: configuration.configurationId,
        sourceCwd: configuration.sourceCwd,
        git: configuration.git,
        hooksPath: configuration.hooksPath,
      };
      const prepareRoot =
        command.phase === 'prepare_create' ? command.resolvedTarget?.defaultRoot : undefined;
      if (command.phase === 'prepare_create' && (!prepareRoot || !permitsRoot(prepareRoot)))
        throw new AgentError('worktree_target_changed');
      if (
        gate &&
        (!command.plan ||
          relative(command.plan.commonDir, repositoryWriteRoot!) !== '' ||
          relative(dirname(command.plan.targetPath), writableRoot!) !== '' ||
          !permitsRoot(worktreeContainerRoot(command.plan.targetPath)))
      )
        throw new AgentError('worktree_target_changed');
      let output: string;
      if (windowsLaunch) {
        if (gate) {
          const plan = command.plan;
          const inside = (root: string, path: string) => {
            const remainder = relative(root, path);
            return (
              !isAbsolute(remainder) && remainder !== '..' && !remainder.startsWith(`..${sep}`)
            );
          };
          if (
            !plan ||
            host.protectedRoots?.some((root) =>
              [source, plan.commonDir, plan.targetPath].some(
                (path) => inside(root, path) || inside(path, root),
              ),
            )
          )
            throw new AgentError('worktree_target_changed');
        }
        const { guardian, stateRoot, executable, worker } = windowsLaunch;
        await verifyLaunchIdentitiesAsync([guardian, executable, worker], operationSignal);
        output = await runWindowsStartupWorktreeGuardian(
          guardian.canonical,
          worktreeRuntimeArguments(configuration),
          {
            executable,
            worker,
            // Bind preparation to the verified root, including the root of a frozen old target.
            argv: workerArguments(
              prepareRoot ? { ...configuration, defaultRoot: prepareRoot } : configuration,
              request,
              mutation,
            ).slice(1),
            stateRoot,
            gate,
            env: {
              ...Object.fromEntries(
                Object.entries(profile.env).map(([key, value]) => [key.toUpperCase(), value]),
              ),
              ...(gate ? { [desktopStartupWorktreeGateEnvironment]: gate.directory } : {}),
              ...(cleanup
                ? { [desktopStartupWorktreeCleanupEnvironment]: JSON.stringify(cleanup) }
                : {}),
            },
          },
          operationSignal,
        );
      } else {
        const workerCommand = buildWorkerCommand(configuration, request, mutation);
        const readonlyAssets = [
          ...new Set([
            ...(host.readonlyAssets ?? []),
            ...worktree.assets.map(({ path }) => path),
            ...(!process.versions.bun && gate ? [nodeFfiAsset()] : []),
          ]),
        ];
        const jobOptions = {
          ...host,
          readonlyAssets,
          cwd: source,
          env: profile.env,
          supervisorPath: supervisor!.path,
          bunExecutable: bun.path,
          shellExecutable: shell!.path,
          maxQueuedBytes: worktreeLimits.frameBytes * 2,
          ...(options.graceMs === undefined ? {} : { graceMs: options.graceMs }),
          filesystemScope: 'workspace_write' as const,
          additionalWritableRoots: repositoryWriteRoot ? [repositoryWriteRoot] : [],
          trustedWorkerLaunch: (actual: string) =>
            actual === workerCommand
              ? {
                  ...profile,
                  env: {
                    ...profile.env,
                    ...(gate ? { [desktopStartupWorktreeGateEnvironment]: gate.directory } : {}),
                    ...(cleanup
                      ? { [desktopStartupWorktreeCleanupEnvironment]: JSON.stringify(cleanup) }
                      : {}),
                  },
                }
              : undefined,
        };
        const job = createMacosHostShellJob({
          ...jobOptions,
          workspaceRoot: writableRoot ?? source,
        });
        let handle: JobHandle;
        try {
          handle = await job.start(
            { command: workerCommand },
            { sessionId, executionId: command.operationToken, signal: operationSignal },
          );
        } catch (error) {
          if (!(error instanceof JobStartError) || !error.handle) throw error;
          await job.dispose(error.handle);
          throw error;
        }
        output = '';
        let complete = false;
        try {
          for await (const event of job.observe(handle)) {
            if (event.type === 'output' && event.stream === 'stdout') {
              output += event.content;
              if (Buffer.byteLength(output) > worktreeLimits.frameBytes + 1) break;
            }
            if (event.type === 'terminal') complete = event.supervision === 'ended';
            if (event.type === 'output_dropped' && event.stream === 'stdout') break;
          }
        } finally {
          await job.dispose(handle);
        }
        if (!complete) throw new AgentError('worktree_supervision_unavailable');
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(output);
      } catch {
        throw new AgentError('worktree_worker_unavailable');
      }
      if (!validateFrame(parsed, request)) throw new AgentError('worktree_protocol_error');
      return parsed;
    },
  };
}
export type DesktopStartupWorktreeWorker = Awaited<
  ReturnType<typeof createDesktopStartupWorktreeWorker>
>;
