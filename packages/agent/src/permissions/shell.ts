import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { lstat, readdir, readFile, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import {
  createMacosHostShellJob,
  createShellJob,
  createWindowsShellJob,
  type TrustedWorkerLaunch,
} from '@kite-ai/agent/jobs/shell';
import { createShellExtension, gitWorktreeAssetDirectory } from '@kite-ai/agent/shell';
import type { AuthorizationRequest, Extension, JobDefinition, JobHandle } from '../extensions';
import { JobStartError } from '../extensions';
import {
  desktopProof,
  desktopRiskMaterial,
  desktopTarget,
  graphicalJob,
} from '../jobs/desktop-application';
import { type DesktopPreview, DesktopPreviewJobs } from '../jobs/desktop-preview';
import {
  launchIdentityAsync,
  mapAssetVerification,
  verifyLaunchIdentitiesAsync,
} from '../jobs/launch-identity';
import { bundledOfficeCliBinding } from '../jobs/officecli-runtime';
import { bundledRipgrepPath, verifyRipgrepDigest } from '../jobs/ripgrep';
import { creationParents } from '../jobs/shell-access';
import { previewPlanner, type ScriptEngine, startPreview } from '../jobs/static-preview';
import { captureWindowsGitBashRuntime, windowsGitProgram } from '../jobs/windows-git-bash';
import { windowsGitBashPreparation } from '../jobs/windows-git-bash-preparation';
import {
  isDiscoveredWindowsPowerShell,
  powerShellLaunchIdentities,
  type WindowsPowerShell,
} from '../jobs/windows-powershell';
import { runnerStamp, windowsUserLocale } from '../jobs/windows-shell';
import { windowsShellDiagnostic } from '../jobs/windows-shell-diagnostics';
import {
  runWindowsStartupWorktreeGuardian,
  windowsStartupWorktreeGuardianPath,
} from '../jobs/windows-startup-worktree';
import type { WorkingEnvironment } from '../model-context';
import { nodeFfiAsset } from '../platform/native-ffi';
import { runtimeEnvironment } from '../platform/runtime';
import { compatibleAccessSchema, type ShellAccess } from '../shell-access';
import { parseShellCommandInput, permissionsSchema, shellGuiSchema } from '../shell-input';
import { AgentError } from '../storage/types';
import { createComputerTool } from '../tools/computer';
import type { GitWorktreeHost } from '../tools/git-worktree';
import { parseWorktreeAssetManifest } from '../tools/git-worktree/asset-manifest';
import { parseWorktreeRootRequest } from '../tools/git-worktree/execution-root';
import { removalScope } from '../tools/git-worktree/paths';
import {
  buildPowerShellWorkerCommand,
  buildWorkerCommand,
  digest,
  type GitWorktreeConfiguration,
  parseGitWorktreeRequest,
  parseWorkerCommand,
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
import * as winComputer from '../tools/windows-computer';
import { shellToolCapability as describe } from './capabilities';
import { directPlanner, type FileSelection, startDirectJob } from './direct-process';
import { createDocumentDelivery } from './document-delivery';
import type { CapabilityDescription, PermissionPolicySnapshot } from './index';
import { macosGitCandidates } from './macos-git';
import { managedWorktreeWrites } from './managed-worktree';
import { type OfficeCliReadLaunch, planBundledOfficeRead } from './office-cli-read';
import { powerShellScopeDenial } from './powershell-command-policy';
import {
  assertShellConfiguration,
  asset,
  inspectShellAssets,
  prepareNativeGitBash,
  type ShellAsset,
  shellDispatchAssets,
  shellWorkerExecutableAsset,
  verifyShellDispatchAssets,
} from './shell-assets';
import { createShellCommandPolicy } from './shell-command-policy';
import {
  acceptedScopeLeaves,
  hostExecutionScope,
  hostFilesystemScope,
  verifyShellDigest,
  workerExecutionScopes,
} from './shell-dispatch-scope';
import { literalPrefixArgv, prefixProgramIdentity } from './shell-file-evidence';
import {
  automaticProject,
  commandRequest,
  isolatedProject,
  managedEffects,
  managedShell,
  managedShellEnvironment,
  shellCommandKind,
  shellToolIds,
  unsupportedAccess,
  worktreeCommandDigest,
} from './shell-invocation';
import type { ShellConfigurationOptions } from './shell-options';
import { shellExplorationPresentation } from './shell-presentation';
import {
  shellReviewDirectory,
  shellReviewWithDirectory,
  verifyShellReviewDirectory,
} from './shell-review-worktree';
import { createShellRiskPreparer } from './shell-risk-facts';
import { readOnlySearchCommand } from './shell-search';
import { windowsReadSequence } from './windows-read-pair';
import { createReadPlanner, defaultShellScope, type ReadLaunch } from './workspace-shell-read';
import { workerEnvironment } from './worktree-worker-environment';

export { inspectShellAssets } from './shell-assets';
export { hostExecutionScope, hostFilesystemScope } from './shell-dispatch-scope';
export { shellToolIds } from './shell-invocation';
export type { ShellConfigurationOptions } from './shell-options';

function hashShellObject(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

/** Allowlist is applied before the guardian, shell, or worker interpreter can execute. */
async function worktreeAssets(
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

export * from './worktree-exports';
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
            host.protectedRoots.some((root) =>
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
            ...host.readonlyAssets,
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
export async function createShellConfiguration(input: {
  bundledScript?: Parameters<typeof createShellRiskPreparer>[0]['bundledScript'];
  desktopPreview?: DesktopPreview;
  scriptEngine?: ScriptEngine;
  resolveInput?: import('../jobs/static-preview').WorkingInputResolver;
  desktopVisual?: import('../tools/computer-vision').DesktopVisual;
  computerExecutor?: Parameters<typeof createComputerTool>[0];
  desktopEnabled?: () => boolean;
  desktopAccess?: () => Promise<boolean>;
  workspaceRoot: string;
  /** Host-selected repository anchor for non-authorizing review evidence only. */
  reviewProjectRoot?: string;
  readGitWrites?: (cwd: string) => { path: string; dev: string; ino: string }[] | undefined;
  toolIds: readonly string[];
  options?: ShellConfigurationOptions;
  signal?: AbortSignal;
  /** Programmatic host reader; functions never enter cloned ShellConfigurationOptions. */
  worktreeHost?: GitWorktreeHost;
}) {
  const selected = input.toolIds.filter((id) =>
    shellToolIds.includes(id as (typeof shellToolIds)[number]),
  );
  if (!selected.length)
    return {
      extensions: [] as Extension[],
      workingEnvironment: undefined,
      snapshot: { available: false, tools: [] as { id: string; definitionVersion: string }[] },
      describe,
      describeRequest: async (
        _request: AuthorizationRequest,
        _policy?: Readonly<PermissionPolicySnapshot>,
      ): Promise<Partial<CapabilityDescription> | undefined> => undefined,
      commandPrefix: async (_request: AuthorizationRequest) => undefined,
      commandDigest: (_request: AuthorizationRequest): string | undefined => undefined,
      prepareRiskReview: async (_request: AuthorizationRequest) => null,
      worktreeRequest: (_request: AuthorizationRequest) =>
        undefined as { action: string; phase?: string } | undefined,
    };
  if (!input.options) throw new AgentError('shell_unavailable');
  const { outputCollection, scratch, ...serializableOptions } = input.options;
  const options = structuredClone(serializableOptions);
  const powerShell =
    options.windows?.kind === 'powershell' ? options.windows.powerShell : undefined;
  assertShellConfiguration(options);
  try {
    const cwd = await realpath(input.workspaceRoot);
    if (!(await lstat(cwd)).isDirectory()) throw new AgentError('shell_workspace_unavailable');
    const needsWorktree = selected.includes('git.worktree');
    const windows = options.windows;
    const installed =
      windows?.kind === 'native-git-bash'
        ? await prepareNativeGitBash(
            serializableOptions.windows!,
            options.shellExecutable,
            needsWorktree,
            input.signal,
          )
        : undefined;
    const native = installed?.runtime;
    const discoveredPowerShell =
      serializableOptions.windows?.kind === 'powershell' &&
      isDiscoveredWindowsPowerShell(serializableOptions.windows.powerShell)
        ? powerShellLaunchIdentities(serializableOptions.windows.powerShell)
        : undefined;
    const supervisorStamp = windows ? runnerStamp(options.supervisorPath) : undefined;
    const assets = await inspectShellAssets(
      options,
      input.signal,
      native?.launchIdentities ?? discoveredPowerShell,
    );
    const [supervisor, bun, shell] = assets;
    if (!supervisor || !bun || !shell) throw new AgentError('shell_asset_unavailable');
    const nativeWorker = installed?.worker;
    const nativeScope = { filesystem: 'full_access', network: 'internet' } as const;
    const confinedBashCompatibility =
      windows?.kind === 'native-git-bash' ? windows.confinedBashCompatibility : undefined;
    const waitForBash =
      native && windows && confinedBashCompatibility
        ? windowsGitBashPreparation.start(
            windows.stateRoot,
            confinedBashCompatibility,
            shell.path,
            {
              native,
              compatibilityDigest: assets.find(({ path }) => path === confinedBashCompatibility)!
                .digest,
            },
          )
        : undefined;
    const configuredStagedRuntime =
      windows && windows.kind !== 'native-git-bash' && windows.kind !== 'powershell'
        ? await captureWindowsGitBashRuntime(shell.path, windows.fullShellExecutable, input.signal)
        : undefined;
    const bashRuntime = native ?? configuredStagedRuntime;
    const gitPath = windows?.kind === 'powershell' ? windows.gitExecutable : bashRuntime?.git;
    let git: ShellAsset | undefined;
    if (gitPath) {
      try {
        git = configuredStagedRuntime
          ? { path: configuredStagedRuntime.git, digest: configuredStagedRuntime.gitDigest }
          : await asset(
              native || discoveredPowerShell ? gitPath : windowsGitProgram(gitPath),
              true,
              input.signal,
              native?.launchIdentities,
            );
      } catch {
        input.signal?.throwIfAborted();
      }
    }
    const commandPolicy = await createShellCommandPolicy({
      cwd,
      shellExecutable: shell.path,
      powerShell,
      ...(options.windows ? { windowsRead: { gitAvailable: !!git } } : {}),
      signal: input.signal,
    });
    const searchAsset = await asset(bundledRipgrepPath(), true, input.signal);
    const ripgrepVersion = await verifyRipgrepDigest(searchAsset.digest, input.signal);
    const worktree = needsWorktree
      ? await worktreeAssets(
          options,
          cwd,
          bun,
          native ? git : (bashRuntime?.fullGit ?? git?.path),
          input.signal,
          nativeWorker ? { kind: 'powershell', powerShell: nativeWorker } : undefined,
        )
      : undefined;
    const worktreeRequest = (request: AuthorizationRequest) => {
      if (request.definitionVersion !== '1') return undefined;
      if (request.kind === 'tool' && request.definitionId === 'git.worktree') {
        const root = parseWorktreeRootRequest(request.input);
        if (root) return { action: root.action };
        const value = parseGitWorktreeRequest(request.input, request.executionId);
        return value ? { action: value.action } : undefined;
      }
      if (request.kind !== 'job' || request.definitionId !== 'shell.command' || !worktree?.profile)
        return undefined;
      const value = commandRequest(request, true);
      const worker = value && parseWorkerCommand(value.command, worktree.configuration);
      return worker && !value.gui
        ? {
            action:
              worker.phase === 'list'
                ? 'list'
                : worker.phase.includes('create')
                  ? 'create'
                  : 'remove',
            phase: worker.phase,
          }
        : undefined;
    };
    const host = options.host;
    const guiAllowed = host && !host.protectedRoots.length && !host.protectedFiles?.length;
    const macosGui = options.platform === 'darwin' && host?.macosGui === true && guiAllowed;
    const riskOptions = {
      bundledScript: input.bundledScript,
      workspaceRoot: cwd,
      cwd,
      env: options.env,
      rgPath: searchAsset.path,
      interpreterPaths: [shell.path, bun.path],
      protectedPaths: [...(host?.protectedRoots ?? []), ...(host?.protectedFiles ?? [])],
      binding: {
        cwd,
        env: Object.entries(options.env).sort(([a], [b]) => a.localeCompare(b)),
        assets,
        parserAssets: [...commandPolicy.assets],
        configurationId: options.configurationId,
      },
      sanitizedEnvironment: !!host && !/zsh/i.test(shell.path),
      classify: (command: string, signal: AbortSignal, directory: string) =>
        commandPolicy.classify(command, signal, directory),
      rewritten: async (command: string) =>
        readOnlySearchCommand(
          await commandPolicy.classify(command),
          shell.path,
          searchAsset.path,
        ) !== undefined,
    };
    const riskPreparer = createShellRiskPreparer(riskOptions);
    const readWrites = () => (host ? input.readGitWrites?.(cwd) : undefined);
    const gitWrites = readWrites();
    const queryGit =
      host && !windows && options.platform === 'darwin'
        ? (await macosGitCandidates())[0]
        : undefined;
    const workspaceReadPlan = createReadPlanner(
      {
        root: cwd,
        shell: shell.path,
        git: queryGit,
        runtime: bun.path,
        rgPath: searchAsset.path,
        common: gitWrites?.[0]?.path,
        protectedPaths: riskOptions.protectedPaths,
      },
      git,
    );
    const documents = await createDocumentDelivery(riskOptions, { ...options, outputCollection });
    type BoundReadLaunch = ReadLaunch & Partial<OfficeCliReadLaunch>;
    const readPlan = (
      ...args: Parameters<typeof workspaceReadPlan>
    ): BoundReadLaunch | undefined => {
      const ordinary = workspaceReadPlan(...args);
      const [, classified, directory, scope] = args;
      if (ordinary || classified.hardDenied || !defaultShellScope(scope)) return ordinary;
      return planBundledOfficeRead({
        windows: !!windows,
        root: cwd,
        cwd: directory,
        env: options.env,
        protectedPaths: riskOptions.protectedPaths,
        invocation: classified.officeCli,
        asset: bundledOfficeCliBinding,
      });
    };
    const resolveDirectory = shellReviewDirectory(
      cwd,
      gitWrites,
      !!powerShell,
      host ? input.reviewProjectRoot : undefined,
      riskOptions.protectedPaths,
    );
    const executionDirectory = async (workdir: string | undefined, session: string) => {
      if (workdir !== '$KITE_SCRATCH_DIR') return resolveDirectory(workdir);
      if (!scratch || !host) throw new AgentError('shell_workdir_unavailable');
      const parent = await realpath(
        windows ? host.controlBase : (host.temporaryRoot ?? host.controlBase),
      );
      return resolveDirectory(scratch.directory(session, cwd, parent).root.canonical);
    };
    const directPlan = directPlanner(
      !!windows,
      host?.controlBase,
      cwd,
      !!powerShell,
      riskOptions.protectedPaths,
      !!host,
      Number.parseInt(powerShell?.version ?? '0', 10),
    );
    const { previewFor, endpoints } = previewPlanner(
      cwd,
      supervisor,
      [...riskOptions.protectedPaths, ...(host ? [host.controlBase] : [])],
      input.scriptEngine,
    );
    function digestShellCommand(
      request: Pick<AuthorizationRequest, 'kind' | 'definitionId' | 'definitionVersion'>,
      value: NonNullable<ReturnType<typeof commandRequest>>,
      directory: Awaited<ReturnType<typeof executionDirectory>>,
      classified: Awaited<ReturnType<typeof commandPolicy.classify>> | undefined,
      verifiedRead: BoundReadLaunch | undefined,
      bound?: {
        delivery?: { proof: ReturnType<typeof documents.inspect> };
        direct?: ReturnType<typeof directPlan>;
        parents?: ReturnType<typeof creationParents>;
        preview?: ReturnType<typeof previewFor>['preview'];
      },
    ) {
      const preview =
        bound?.preview ??
        (managedShell(value) ? previewFor(value.command, value.access).preview : undefined);
      const direct = preview
        ? null
        : bound && 'direct' in bound
          ? bound.direct
          : directPlan(value, directory);
      const parents = preview ? [] : (bound?.parents ?? creationParents(value.access));
      const delivery = bound?.delivery ?? { proof: documents.inspect(value, directory.path) };
      // A logical ensure key selects a new operation; it does not change this command's
      // authority. All execution semantics and private environment values remain hashed.
      return hashShellObject({
        namespace: 'builtin.shell.command-permission',
        version: 1,
        kind: request.kind,
        definitionId: request.definitionId,
        definitionVersion: request.definitionVersion,
        configurationId: options.configurationId,
        command: value.command,
        ...(value.access ? { access: value.access, parents } : {}),
        ...documents.fingerprint(delivery.proof),
        ...(direct
          ? 'operands' in direct
            ? direct
            : 'digest' in direct
              ? { console: direct }
              : { text: direct }
          : {}),
        ...(preview ? { preview } : {}),
        ...(verifiedRead && (!windows || verifiedRead.steps)
          ? { verifiedRead: verifiedRead.command }
          : {}),
        ...(verifiedRead?.officeCliDigest
          ? {
              officeCliDigest: verifiedRead.officeCliDigest,
              ...(verifiedRead.officeCli ? { officeCli: verifiedRead.officeCli } : {}),
              officeCliInputIdentity: verifiedRead.officeCliInputIdentity ?? null,
            }
          : {}),
        workdir: value.workdir ?? null,
        cancellation: value.cancellation,
        timeoutMs: value.timeoutMs,
        ...(request.definitionId === 'shell.execute' && value.background
          ? { background: true }
          : {}),
        executionScope: host ? value.executionScope : null,
        ...(value.gui ? { gui: value.guiApplicationName } : {}),
        ...(native
          ? {
              windowsNativeUserProcess: true,
              authority: nativeScope,
              installation: native.identity,
            }
          : {}),
        cwd: directory,
        env: Object.entries(options.env).sort(([left], [right]) => left.localeCompare(right)),
        assets,
        parserAssets: commandPolicy.assets,
        ...(classified?.powerShell ? { powerShellFacts: classified.powerShell, searchAsset } : {}),
        ...(options.windows
          ? {
              read: verifiedRead ?? null,
              git: git ?? null,
            }
          : {}),
        ...(options.host ? { host: options.host } : {}),
        graceMs: options.graceMs ?? 200,
        maxQueuedBytes: options.maxQueuedBytes ?? 256 * 1024,
      });
    }
    async function rootAuthorization(request: AuthorizationRequest) {
      if (
        request.kind !== 'tool' ||
        request.definitionId !== 'git.worktree' ||
        request.definitionVersion !== '1'
      )
        return;
      const root = parseWorktreeRootRequest(request.input);
      if (!root) return;
      const host = input.worktreeHost;
      if (!host?.prepareExecutionRoot || !host.describeExecutionRoot) return null;
      const selection = await host.describeExecutionRoot(root, request, cwd);
      return {
        root,
        host,
        selection,
        commandDigest: digest({ sourceCwd: cwd, request: root, selection }),
      };
    }
    async function commandDigest(request: AuthorizationRequest): Promise<string | undefined> {
      const change = await rootAuthorization(request);
      if (change !== undefined) return change?.commandDigest;
      if (worktreeRequest(request) && worktree?.profile)
        return worktreeCommandDigest(request, worktree, options);
      const value = commandRequest(request, !!host);
      if (!value) return undefined;
      let directory: Awaited<ReturnType<typeof executionDirectory>>;
      try {
        directory = await executionDirectory(value.workdir, request.sessionId);
      } catch {
        request.signal.throwIfAborted();
        return undefined;
      }
      const classified = await commandPolicy.classify(
        value.command,
        request.signal,
        directory.path,
      );
      const plan =
        host && !value.gui
          ? readPlan(value.command, classified, directory.path, value.executionScope)
          : undefined;
      return digestShellCommand(request, value, directory, classified, plan);
    }
    const readOnlyWindowsJobs = new Map<string, BoundReadLaunch>();
    const managedWrites = new Map<string, Awaited<ReturnType<typeof managedWorktreeWrites>>>();
    const { workerScopes, executionScope } = workerExecutionScopes(!!native);
    const jobOptions = {
      cwd,
      env: options.env,
      outputCollection,
      scratch,
      supervisorPath: supervisor.path,
      bunExecutable: bun.path,
      shellExecutable: shell.path,
      trustedWorkerLaunch: (command: string) => {
        if (!worktree?.profile) return;
        const worker = parseWorkerCommand(command, worktree.configuration);
        if (!worker) return;
        return powerShell || native
          ? {
              ...worktree.profile,
              powerShellCommand: buildPowerShellWorkerCommand(worktree.configuration, worker),
            }
          : worktree.profile;
      },
      ...(options.graceMs !== undefined ? { graceMs: options.graceMs } : {}),
      ...(options.maxQueuedBytes !== undefined ? { maxQueuedBytes: options.maxQueuedBytes } : {}),
    };
    type StagedBash = Awaited<ReturnType<NonNullable<typeof waitForBash>>>;
    const desktopCli = options.env.KITE_AGENT_DESKTOP ?? host?.desktopCli;
    const usesDesktop = (command: string) =>
      command.startsWith('computer_execute ') ||
      /\$(?:\{)?(?:env:)?KITE_AGENT_DESKTOP\b|%KITE_AGENT_DESKTOP%/i.test(command) ||
      (!!desktopCli && command.includes(desktopCli));
    const legacyDesktop = (command: string) =>
      !!windows && (usesDesktop(command) || winComputer.invokesWindowsDesktop(command));
    const desktopDisabled = () => !!input.desktopEnabled && !input.desktopEnabled();
    // Eligibility only selects a tighter OS profile. Access to the workspace
    // always requires a separate decision, even for indirect file operations.
    const usesManagedScratch = (value: NonNullable<ReturnType<typeof commandRequest>>) =>
      !!scratch &&
      !!host &&
      options.platform === 'darwin' &&
      value.workdir === '$KITE_SCRATCH_DIR' &&
      defaultShellScope(value.executionScope) &&
      !value.gui &&
      !usesDesktop(value.command) &&
      !value.command.includes('KITE_WORKSPACE_DIR') &&
      !jobOptions.trustedWorkerLaunch(value.command);
    const makeJob = async (
      directory = cwd,
      jobSignal?: AbortSignal,
      staged?: StagedBash,
      omitDesktop = false,
      worktreeRoots?: readonly { path: string; dev: string; ino: string }[],
      slotProof?: string,
      scratchOnly = false,
      publicationTarget?: string,
      workspaceReadOnly = false,
      testView: boolean | FileSelection = false,
      publicNetworkOnly = false,
      access?: ShellAccess,
      accessParents?: ReturnType<typeof creationParents>,
    ) => {
      const env = managedShellEnvironment(
        options,
        cwd,
        !!scratch,
        omitDesktop,
        scratchOnly || workspaceReadOnly || !!testView || publicNetworkOnly,
        publicationTarget,
        bun.digest,
      );
      const launchOptions = {
        ...jobOptions,
        env,
        trustedWorkerLaunch: (command: string) => {
          const worker = jobOptions.trustedWorkerLaunch(command);
          return worker && slotProof
            ? { ...worker, env: { ...worker.env, KITE_WORKTREE_SLOT: slotProof } }
            : worker;
        },
      };
      return options.platform === 'win32' && options.windows && host
        ? await createWindowsShellJob(
            {
              ...launchOptions,
              ...options.windows,
              ...(staged
                ? {
                    kind: 'bash' as const,
                    confinedOnly: true,
                    shellExecutable: staged.shell,
                    fullShellExecutable: staged.fullShell,
                    expectedStagedManifestDigest: staged.manifestDigest,
                  }
                : native
                  ? {
                      expectedNativeRuntimeIdentity: native.identity,
                      nativeWorktreePowerShell: nativeWorker,
                    }
                  : {}),
              cwd: directory,
              workspaceRoot: cwd,
              worktreeRoots,
              controlBase: host.controlBase,
              expectedSupervisorDigest: supervisor.digest,
              expectedSupervisorStamp: supervisorStamp,
              expectedRipgrep: searchAsset,
              expectedGit: git,
              readOnlyLaunch: (context) => readOnlyWindowsJobs.get(context.executionId),
              executionScope: (context) => {
                const scope = executionScope(context, !!staged);
                if (staged && !defaultShellScope(scope))
                  throw new AgentError('shell_dispatch_scope_unavailable');
                return defaultShellScope(scope) && readOnlyWindowsJobs.has(context.executionId)
                  ? { filesystem: 'read_only', network: 'none' }
                  : scope;
              },
            },
            jobSignal && input.signal
              ? AbortSignal.any([input.signal, jobSignal])
              : (jobSignal ?? input.signal),
            staged ? undefined : native,
            staged?.runtime ?? configuredStagedRuntime,
          )
        : host
          ? createMacosHostShellJob({
              ...launchOptions,
              cwd: directory,
              ...host,
              ...(omitDesktop ? { desktopCli: undefined } : {}),
              workspaceRoot: cwd,
              scratchOnly,
              workspaceReadOnly,
              isolatedTest: testView === true,
              operands: typeof testView === 'object' ? testView : undefined,
              publicNetworkOnly,
              access,
              accessParents,
              publicationTarget,
              worktreeRoots,
              managedWrites: (context) => managedWrites.get(context.executionId),
              filesystemScope: hostFilesystemScope,
              executionScope,
            })
          : createShellJob({ ...launchOptions, cwd: directory });
    };
    const job = await makeJob();
    const previews = new DesktopPreviewJobs(input.desktopPreview);
    const handleOwners = new WeakMap<JobHandle, JobDefinition>();
    const services = { endpoints, resolveInput: input.resolveInput };
    const extension = createShellExtension({
      ...(selected.includes('computer.execute') && host?.desktopCli && input.computerExecutor
        ? windows && host.desktopCliDigest && guiAllowed
          ? {
              computer: winComputer.createWindowsComputerTool(
                input.computerExecutor,
                input,
                host.desktopCli,
                host.desktopCliDigest,
                host.desktopDisclosureDigest,
              ),
            }
          : macosGui
            ? { computer: createComputerTool(input.computerExecutor, input, cwd) }
            : {}
        : {}),
      ...(host ? { permissionsSchema } : {}),
      ...(macosGui ? { macosGui: true as const } : {}),
      ...(native ? { windowsNativeGitBash: true as const } : {}),
      ...(outputCollection ? { outputCollection: true } : {}),
      ...(windows ? { windows: true } : {}),
      ...(worktree
        ? {
            preserveJobOutput(input: import('../extensions').Json) {
              const command = parseShellCommandInput(input, 'job', !!host)?.command;
              return !!(
                command &&
                worktree.profile &&
                parseWorkerCommand(command, worktree.configuration)
              );
            },
            gitWorktree: {
              configuration: worktree.configuration,
              worktreeHost: input.worktreeHost,
            },
          }
        : {}),
      async classifyPresentation(command) {
        const classified = await commandPolicy.classify(command);
        if (classified.powerShell?.readOnly) return 'exploration';
        return classified.hardDenied
          ? 'standalone'
          : shellExplorationPresentation(classified.plainCommands);
      },
      job: {
        ...job,
        ...(host || worktree
          ? {
              inputSchema: {
                type: 'object',
                properties: {
                  command: { type: 'string', minLength: 1, maxLength: 262144 },
                  workdir: { type: 'string', minLength: 1, maxLength: 4096 },
                  permissions: permissionsSchema,
                  access: compatibleAccessSchema(),
                  ...(macosGui ? { gui: shellGuiSchema } : {}),
                },
                required: ['command'],
                additionalProperties: false,
              },
            }
          : {}),
        async start(value, context) {
          let dispatched = false;
          try {
            if (context.dispatchAuthorization?.materialReviewed)
              throw new AgentError('authorization_check_unavailable');
            context.signal.throwIfAborted();
            const command =
              value && typeof value === 'object' && !Array.isArray(value)
                ? value.command
                : undefined;
            if (typeof command !== 'string') throw new AgentError('invalid_shell_arguments');
            const worker = worktree?.profile && parseWorkerCommand(command, worktree.configuration);
            const launchAssets = shellDispatchAssets(
              assets,
              windows ? bun.path : undefined,
              powerShell ? commandPolicy.assets.length : 0,
              !!worker,
              windows?.kind,
              confinedBashCompatibility,
            );
            await verifyShellDispatchAssets(
              launchAssets,
              options.platform !== 'darwin',
              context.signal,
            );
            if (
              !windows &&
              (await asset(searchAsset.path, true, context.signal)).digest !== searchAsset.digest
            )
              throw new AgentError('shell_asset_changed');
            context.signal.throwIfAborted();
            if (worker) {
              if (!host && worker.phase !== 'list')
                throw new AgentError('worktree_permission_denied');
              await worktree!.verify(context.signal);
              context.signal.throwIfAborted();
              const requested = commandRequest(
                {
                  kind: 'job',
                  sessionId: context.sessionId,
                  runId: null,
                  executionId: context.executionId,
                  definitionId: 'shell.command',
                  definitionVersion: '1',
                  input: value,
                  signal: context.signal,
                },
                true,
              )?.executionScope;
              if (requested?.network !== 'none')
                throw new JobStartError(undefined, 'worktree_permission_denied');
              workerScopes.set(context.executionId, {
                filesystem: requested.filesystem,
                network: 'none',
              });
              let selectedJob = job;
              try {
                if (executionScope(context).filesystem === 'workspace_write') {
                  const removal =
                    worker.phase === 'remove'
                      ? await removalScope(
                          input.worktreeHost,
                          context.sessionId,
                          cwd,
                          worker.plan!,
                          options.platform,
                        )
                      : undefined;
                  if (removal === 'denied')
                    throw new JobStartError(undefined, 'worktree_permission_denied');
                  const extra =
                    removal === 'managed' || worker.phase === 'create'
                      ? await managedWorktreeWrites(
                          input.worktreeHost,
                          worktree!.configuration,
                          worker,
                          context,
                        )
                      : undefined;
                  if (removal === 'managed' && !extra)
                    throw new JobStartError(undefined, 'worktree_permission_denied');
                  if (extra?.roots) {
                    const { roots, slotProof } = extra;
                    selectedJob = await makeJob(
                      cwd,
                      context.signal,
                      undefined,
                      false,
                      roots,
                      slotProof,
                    );
                  } else if (extra) managedWrites.set(context.executionId, extra);
                }
                dispatched = true;
                const handle = await selectedJob.start({ command }, context);
                handleOwners.set(handle, selectedJob);
                return handle;
              } catch (error) {
                if (error instanceof JobStartError && error.handle)
                  handleOwners.set(error.handle, selectedJob);
                throw error;
              } finally {
                managedWrites.delete(context.executionId);
                workerScopes.delete(context.executionId);
              }
            }
            if (
              !host &&
              value &&
              typeof value === 'object' &&
              !Array.isArray(value) &&
              'permissions' in value
            )
              throw new AgentError('invalid_shell_arguments');
            const parsed = parseShellCommandInput(value, 'job', !!host);
            if (!parsed) throw new AgentError('invalid_shell_arguments');
            if (legacyDesktop(command)) throw new AgentError('computer_tool_required');
            if (parsed.gui && !macosGui) throw new AgentError('macos_gui_shell_unavailable');
            const diagnostic = windowsShellDiagnostic(context);
            diagnostic?.mark('adapterEnter');
            const directory = await executionDirectory(parsed.workdir, context.sessionId);
            const classified = await commandPolicy.classify(
              command,
              context.signal,
              directory.path,
            );
            diagnostic?.mark('classificationDone');
            const project = automaticProject(parsed, !!windows && !!host, context);
            if (project || managedShell(parsed)) {
              if (!host || classified.hardDenied || directory.path !== cwd)
                throw new AgentError('preview_unavailable');
              const { preview, engine } = previewFor(project ?? command, parsed.access, context);
              verifyShellDigest(
                context,
                digestShellCommand(
                  { kind: 'job', definitionId: 'shell.command', definitionVersion: '1' },
                  parsed,
                  directory,
                  classified,
                  undefined,
                  { preview },
                ),
              );
              return await startPreview(job, context, preview, handleOwners, engine, services);
            }
            if (classified.powerShell) {
              const denial = powerShellScopeDenial(classified.powerShell, executionScope(context));
              if (denial) throw new AgentError(denial);
            }
            const verifiedRead =
              parsed.gui || !host
                ? undefined
                : readPlan(command, classified, directory.path, parsed.executionScope);
            const words = verifiedRead
              ? null
              : (classified.plainCommands ?? classified.groupedCommands);
            const direct = directPlan(parsed, directory, context, words);
            const scope = executionScope(
              context,
              !!native && (!!direct || !!confinedBashCompatibility),
            );
            if (parsed.gui !== (scope.gui === true))
              throw new AgentError('macos_gui_shell_approval_required');
            const confinedNative =
              native &&
              (direct || confinedBashCompatibility) &&
              defaultShellScope(scope) &&
              acceptedScopeLeaves(context, 'shell.command').some(
                (leaf) =>
                  leaf.mode === 'auto' &&
                  !leaf.nativeUserProcess &&
                  defaultShellScope(leaf.executionScope),
              );
            if (native && !confinedNative) hostExecutionScope(context, 'shell.command', true);
            const read = windows && defaultShellScope(scope) ? verifiedRead : undefined;
            const fullShell = options.windows?.fullShellExecutable;
            const searchShell =
              fullShell && scope.filesystem === 'full_access' ? fullShell : shell.path;
            // Full mode can widen a default request. Only rewrite a bundled
            // OfficeCLI launch when the accepted scope supplies a private TMPDIR.
            const confinedRead =
              verifiedRead?.officeCliDigest && !defaultShellScope(scope) ? undefined : verifiedRead;
            const search =
              parsed.gui || read || confinedNative
                ? undefined
                : ((windows ? undefined : confinedRead?.command) ??
                  readOnlySearchCommand(classified, searchShell, searchAsset.path));
            const delivery = {
              proof: documents.inspectForDispatch(parsed, directory.path, context.executionId),
            };
            const parents = creationParents(parsed.access);
            // Compare with the final Store-accepted authorization, not a later policy read.
            // This detects observed directory changes; it does not pin an OS directory handle.
            if (host || context.dispatchAuthorization) {
              const currentDirectory = await executionDirectory(parsed.workdir, context.sessionId);
              if (
                !isDeepStrictEqual(currentDirectory, directory) ||
                !isDeepStrictEqual(readWrites(), gitWrites)
              )
                throw new AgentError('shell_workdir_changed');
              if (unsupportedAccess(parsed)) throw new AgentError('shell_access_unavailable');
              const digest = digestShellCommand(
                { kind: 'job', definitionId: 'shell.command', definitionVersion: '1' },
                parsed,
                directory,
                classified,
                verifiedRead,
                { delivery, direct, parents },
              );
              verifyShellDigest(context, digest);
            }

            context.signal.throwIfAborted();
            if (
              direct &&
              !('operands' in direct) &&
              defaultShellScope(scope) &&
              acceptedScopeLeaves(context, 'shell.command').some((leaf) => leaf.mode === 'auto')
            )
              return startDirectJob(job, context, cwd, direct, handleOwners);
            let staged: StagedBash | undefined;
            let launch = read;
            if (native && confinedNative) {
              if (!waitForBash) throw new AgentError('windows_shell_asset_unavailable');
              staged = await waitForBash(context.signal);
              native.verifyStagedSources(staged.sourceDigests);
              const compatibility = assets.find(({ path }) => path === confinedBashCompatibility);
              if (
                !compatibility ||
                staged.sourceDigests.get(compatibility.path) !== compatibility.digest
              )
                throw new AgentError('shell_asset_changed');
              diagnostic?.mark('stageReady');
              const stagedRuntime = staged.runtime;
              const pinnedGit = read?.git && {
                path: stagedRuntime.git,
                digest: stagedRuntime.gitDigest,
              };
              if (pinnedGit && pinnedGit.digest !== read?.git?.digest)
                throw new AgentError('shell_asset_changed');
              if (read) {
                launch = readPlan(
                  command,
                  classified,
                  directory.path,
                  parsed.executionScope,
                  staged.shell,
                  pinnedGit,
                );
                if (!launch) throw new AgentError('shell_asset_changed');
              }
            }
            if (command.startsWith('computer_execute ') && (!parsed.gui || !desktopProof(context)))
              throw new AgentError('computer_target_unavailable');
            const desktopCommand = usesDesktop(command);
            if (desktopCommand && desktopDisabled())
              throw new AgentError('computer_control_disabled');
            if (
              desktopCommand &&
              input.desktopAccess &&
              !(await input.desktopAccess().catch(() => false))
            )
              throw new AgentError('computer_access_required');
            const omitDesktop = (!!desktopCli || desktopCommand) && desktopDisabled();
            if (omitDesktop && desktopCommand) throw new AgentError('computer_control_disabled');
            const auto =
              host &&
              !windows &&
              scratch &&
              acceptedScopeLeaves(context, 'shell.command').some((leaf) => leaf.mode === 'auto');
            const broker =
              parsed.access?.network === 'public' ||
              (parsed.access?.network !== 'localhost' &&
                !!host &&
                !windows &&
                !parsed.gui &&
                scope.network === 'internet' &&
                (scope.filesystem === 'workspace_write' || !!parsed.access) &&
                acceptedScopeLeaves(context, 'shell.command').some((leaf) => leaf.mode === 'auto'));
            const testView =
              direct && 'operands' in direct
                ? direct.operands
                : !!auto &&
                  !verifiedRead &&
                  isolatedProject(parsed) &&
                  !usesDesktop(command) &&
                  !jobOptions.trustedWorkerLaunch(command);
            const scratchOnly = !!auto && usesManagedScratch(parsed);
            const publication = auto ? documents.publication(parsed) : undefined;
            const readOnly =
              !!host &&
              !windows &&
              !testView &&
              !!verifiedRead &&
              defaultShellScope(scope) &&
              !parsed.gui &&
              !scratchOnly &&
              !publication &&
              parsed.workdir !== '$KITE_SCRATCH_DIR';
            const roots =
              !testView &&
              !readOnly &&
              !scratchOnly &&
              !publication &&
              host &&
              !parsed.gui &&
              !launch &&
              executionScope(context, !!staged).filesystem === 'workspace_write'
                ? directory.gitWrites
                : undefined;
            let selectedJob =
              parsed.access ||
              broker ||
              testView ||
              readOnly ||
              publication ||
              roots ||
              staged ||
              parsed.workdir !== undefined ||
              omitDesktop
                ? await makeJob(
                    directory.path,
                    context.signal,
                    staged,
                    omitDesktop || scratchOnly || !!publication || readOnly,
                    roots,
                    undefined,
                    scratchOnly,
                    publication?.target,
                    readOnly,
                    testView,
                    broker,
                    parsed.access,
                    parents,
                  )
                : job;
            if (launch?.steps)
              selectedJob = windowsReadSequence(selectedJob, launch, readOnlyWindowsJobs);
            diagnostic?.mark('jobCreated');
            const fixedDelivery = publication
              ? await documents.publish(publication)
              : await documents.launch(delivery.proof);
            context.signal.throwIfAborted();
            dispatched = true;
            if (launch) readOnlyWindowsJobs.set(context.executionId, launch);
            try {
              const handle = await selectedJob.start(
                {
                  command:
                    fixedDelivery ?? launch?.command ?? (staged ? command : (search ?? command)),
                },
                context,
              );
              handleOwners.set(handle, selectedJob);
              previews.start(handle, context, command, desktopCli, cwd);
              return handle;
            } catch (error) {
              if (error instanceof JobStartError && error.handle)
                handleOwners.set(error.handle, selectedJob);
              throw error;
            } finally {
              readOnlyWindowsJobs.delete(context.executionId);
            }
          } catch (error) {
            if (!dispatched)
              throw new JobStartError(
                undefined,
                error instanceof Error ? error.message : 'shell_preparation_failed',
              );
            if (!options.host || error instanceof AgentError || error instanceof JobStartError)
              throw error;
            // Only a fixed non-secret adapter code crosses the ordinary Job
            // failure contract; private paths and native error text stay private.
            const message = error instanceof Error ? error.message : '';
            throw new AgentError(
              /^[a-z][a-z0-9_]{1,80}$/.test(message) ? message : 'shell_start_failed',
            );
          }
        },
        observe: (handle) => (handleOwners.get(handle) ?? job).observe(handle),
        cancel: (handle) => (handleOwners.get(handle) ?? job).cancel(handle),
        async dispose(handle) {
          previews.stop(handle);
          await (handleOwners.get(handle) ?? job).dispose(handle);
          handleOwners.delete(handle);
        },
      },
    });
    let workingEnvironment: WorkingEnvironment | undefined;
    if (selected.includes('shell.execute') || selected.includes('shell.launch')) {
      const locale = windows ? windowsUserLocale() : undefined;
      workingEnvironment = {
        platform: options.platform,
        ripgrepVersion,
        shell: !windows
          ? { kind: 'posix', executable: options.shellExecutable }
          : windows.kind === 'powershell'
            ? {
                kind: 'powershell',
                version: windows.powerShell.version,
                edition:
                  windows.powerShell.edition ??
                  (windows.powerShell.installation ? 'Core' : 'Desktop'),
                locale,
              }
            : { kind: 'git-bash', version: windows.bashVersion, locale },
      };
    }
    return {
      extensions: [extension],
      workingEnvironment,
      snapshot: {
        available: true,
        platform: options.platform,
        qualification:
          options.platform === 'win32'
            ? powerShell
              ? 'windows_unelevated_powershell_job'
              : native
                ? 'windows_original_git_bash_current_user_job'
                : 'windows_unelevated_git_bash_job'
            : host
              ? 'macos_launchd_coalition_seatbelt'
              : 'posix_group_supervision_only',
        configurationId: options.configurationId,
        cwd,
        assets: {
          supervisor,
          bun,
          shell,
          parser: [...commandPolicy.assets],
          ripgrep: searchAsset,
          ...(git ? { windowsReadGit: git } : {}),
          ...(worktree
            ? {
                gitWorktree: {
                  configuration: worktree.configuration,
                  assets: worktree.assets,
                  profile: worktree.profile
                    ? {
                        version: worktree.profile.version,
                        digest: worktree.profile.digest,
                        bunFlags: worktree.profile.bunFlags,
                        envKeys: Object.keys(worktree.profile.env).sort(),
                      }
                    : null,
                },
              }
            : {}),
        },
        ...(options.host ? { host: options.host, scope: 'final_dispatch_authorization' } : {}),
        envKeys: Object.keys(options.env).sort(),
        tools: (extension.tools ?? [])
          .filter((tool) => selected.includes(tool.id))
          .map(({ id, version }) => ({ id, definitionVersion: version })),
        job: { id: job.id, definitionVersion: job.version },
      },
      describe,
      worktreeRequest,
      async prepareRiskReview(request: AuthorizationRequest) {
        const kind = shellCommandKind(request);
        if (!kind) return null;
        const value = commandRequest(request, !!host);
        if (!value || (value.gui && (!macosGui || kind !== 'job'))) return null;
        if (worktree?.profile && parseWorkerCommand(value.command, worktree.configuration))
          return null;
        const directory = await executionDirectory(value.workdir, request.sessionId);
        const desktop =
          kind === 'job' && value.gui && !value.workdir
            ? desktopTarget(value.command, value.guiApplicationName, host?.desktopCli)
            : undefined;
        if (desktop) {
          const material = desktopRiskMaterial(desktop, value.command, directory.path);
          return { material, fingerprint: digest(material), reusable: false };
        }
        const preparer =
          value.workdir === undefined
            ? riskPreparer
            : createShellRiskPreparer({
                ...riskOptions,
                cwd: directory.path,
                binding: { ...riskOptions.binding, cwd: directory },
              });
        const confinedNative =
          native &&
          confinedBashCompatibility &&
          host &&
          kind === 'job' &&
          defaultShellScope(value.executionScope);
        const reviewScope = value.gui
          ? ({
              ...value.executionScope,
              macosGui: {
                session: 'Aqua',
                runsAs: 'current_user',
                kiteSeatbelt: false,
                systemLaunchedApplicationsMayOutliveJob: true,
              },
            } as const)
          : native && !confinedNative
            ? nativeScope
            : value.executionScope;
        const delivery = documents.review(
          value,
          directory.path,
          reviewScope,
          kind === 'job' ? request.executionId : undefined,
        );
        if (delivery) return delivery;
        const prepared = await preparer.prepare(value.command, reviewScope, request.signal);
        request.signal.throwIfAborted();
        const current = await verifyShellReviewDirectory(
          directory,
          () => executionDirectory(value.workdir, request.sessionId),
          host && !value.gui && reviewScope.filesystem === 'workspace_write' ? cwd : undefined,
          readWrites,
          !value.gui,
        );
        return shellReviewWithDirectory(prepared, current);
      },
      async describeRequest(
        request: AuthorizationRequest,
        policy?: Readonly<PermissionPolicySnapshot>,
      ): Promise<Partial<CapabilityDescription> | undefined> {
        if (request.kind === 'tool' && request.definitionId === 'computer.execute')
          return desktopDisabled()
            ? { hardAllowed: false, denialReason: 'computer_control_disabled' }
            : windows
              ? winComputer.windowsComputerCapability(request.input, host?.desktopCliDigest)
              : { macosGuiShell: true, executionScope: nativeScope };
        const change = await rootAuthorization(request);
        if (change === null)
          return { hardAllowed: false, denialReason: 'worktree_execution_root_unavailable' };
        if (change) {
          const { root, host, selection, commandDigest } = change;
          const { target, checkoutBirthtime } = selection as unknown as {
            checkoutBirthtime?: string;
            target: { root: string; identity: { dev: string; ino: string } };
          };
          const known =
            root.action === 'exit' ||
            (await host.ownsCheckout?.(
              request.sessionId,
              target.root,
              { ...target.identity, birthtimeNs: checkoutBirthtime },
              false,
            ));
          return {
            hardAllowed: true,
            safeRead: false,
            ...(known
              ? { effects: ['record_write'] as const, internalRecordOnly: true as const }
              : { effects: ['record_write', 'external'] as const }),
            commandDigest,
          };
        }
        if (
          request.kind === 'tool' &&
          request.definitionId === 'git.worktree' &&
          request.definitionVersion === '1' &&
          request.input &&
          typeof request.input === 'object' &&
          !Array.isArray(request.input) &&
          request.input.action === 'observe'
        )
          return { hardAllowed: true, safeRead: true, effects: ['read'], autoReview: 'none' };
        const worktreeCall = worktreeRequest(request);
        if (
          request.kind === 'tool' &&
          request.definitionId === 'git.worktree' &&
          request.definitionVersion === '1' &&
          !worktreeCall
        )
          return { hardAllowed: false, denialReason: 'invalid_worktree_arguments' };
        if (worktreeCall) {
          const commandDigest = worktreeCommandDigest(request, worktree, options);
          if (!host && worktreeCall.action !== 'list')
            return {
              commandDigest,
              hardAllowed: false,
              denialReason: 'worktree_permission_denied',
            };
          if (!worktree?.profile)
            return {
              hardAllowed: false,
              denialReason: worktree?.configuration.unavailable ?? 'worktree_asset_changed',
            };
          try {
            await worktree.verify(request.signal);
          } catch {
            request.signal.throwIfAborted();
            return { commandDigest, hardAllowed: false, denialReason: 'worktree_asset_changed' };
          }
          const parsed =
            request.kind === 'tool'
              ? parseGitWorktreeRequest(request.input, request.executionId)
              : null;
          const scope =
            parsed && parsed.action !== 'list'
              ? parsed.permissions
              : (commandRequest(request, true)?.executionScope ?? {
                  filesystem: 'workspace_write' as const,
                  network: 'none' as const,
                });
          if (scope.network !== 'none')
            return {
              commandDigest,
              hardAllowed: false,
              denialReason: 'worktree_permission_denied',
            };
          return {
            commandDigest,
            // Only the verified Tool is Auto-exempt. Its frozen internal Jobs
            // derive the original decision through Store, never command text alone.
            autoReview: request.kind === 'tool' && policy?.mode === 'auto' ? 'none' : undefined,
            safeRead: worktreeCall.action === 'list',
            effects:
              worktreeCall.action === 'list'
                ? ['read']
                : ['process', 'workspace_write', 'record_write'],
            executionScope: scope,
            autoTimeoutScope: scope,
            hardAllowed: true,
            ...(worktreeCall.action === 'list'
              ? {}
              : {
                  worktreeAuthorization: {
                    configurationIdentity: digest(worktree.configuration),
                  },
                }),
            autoReviewKey: hashShellObject({
              request: request.input,
              configuration: worktree.configuration,
              assets: worktree.assets,
              profile: worktree.profile.digest,
            }),
          };
        }
        if (!shellCommandKind(request)) return undefined;
        const value = commandRequest(request, !!host);
        if (!value) return { hardAllowed: false, denialReason: 'invalid_shell_arguments' };
        if (
          legacyDesktop(value.command) ||
          (request.kind === 'tool' && value.command.startsWith('computer_execute '))
        )
          return { hardAllowed: false, denialReason: 'computer_tool_required' };
        if (
          value.command.startsWith('computer_execute ') &&
          (!value.gui ||
            value.workdir ||
            !desktopTarget(value.command, value.guiApplicationName, host?.desktopCli))
        )
          return { hardAllowed: false, denialReason: 'computer_target_unavailable' };
        if (usesDesktop(value.command) && desktopDisabled())
          return { hardAllowed: false, denialReason: 'computer_control_disabled' };
        if (value.gui && !macosGui)
          return { hardAllowed: false, denialReason: 'macos_gui_shell_unavailable' };
        // A Job's confirmation cannot represent a legacy parent's detached lifetime.
        // Keep existing explicit Full semantics, but never upgrade a narrow detached request.
        if (
          native &&
          request.kind === 'tool' &&
          value.cancellation === 'detached' &&
          policy?.mode !== 'full'
        )
          return {
            hardAllowed: false,
            denialReason: 'windows_native_detached_authorization_unavailable',
          };
        let directory: Awaited<ReturnType<typeof executionDirectory>>;
        try {
          directory = await executionDirectory(value.workdir, request.sessionId);
        } catch {
          request.signal.throwIfAborted();
          return { hardAllowed: false, denialReason: 'shell_workdir_unavailable' };
        }
        const classified = await commandPolicy.classify(
          value.command,
          request.signal,
          directory.path,
        );
        if (
          policy?.mode !== 'full' &&
          documents.inspect(value, directory.path) === 'invalid-source'
        )
          return { hardAllowed: false, denialReason: 'document_delivery_source_invalid' };
        const project = automaticProject(value, !!windows && !!host && policy?.mode === 'auto');
        if (project || managedShell(value)) {
          if (!host || classified.hardDenied || directory.path !== cwd)
            return { hardAllowed: false, denialReason: 'preview_unavailable' };
          try {
            const { preview } = previewFor(project ?? value.command, value.access, request);
            return {
              hardAllowed: true,
              safeRead: false,
              ...managedEffects(
                project ? { ...value, command: project } : value,
                request.kind === 'job',
                policy?.mode === 'full',
                policy?.mode === 'auto' && !!preview.serviceExecution,
              ),
              executionScope: value.executionScope,
              commandDigest: digestShellCommand(request, value, directory, classified, undefined, {
                preview,
              }),
            };
          } catch {
            return { hardAllowed: false, denialReason: 'preview_root_unavailable' };
          }
        }
        if (unsupportedAccess(value))
          return { hardAllowed: false, denialReason: 'shell_access_unavailable' };
        const ps = classified.powerShell;
        const scope =
          policy?.mode === 'full'
            ? { filesystem: 'full_access', network: 'internet' }
            : value.executionScope;
        const denial = ps ? powerShellScopeDenial(ps, scope) : classified.hardDenied;
        if (value.gui)
          return {
            commandDigest: digestShellCommand(request, value, directory, classified, undefined),
            hardAllowed: denial === null,
            ...(denial ? { denialReason: 'shell_command_hard_denied' } : {}),
            macosGuiShell: true,
            ...(request.kind === 'job'
              ? graphicalJob(value, denial ? undefined : host?.desktopCli)
              : {}),
            safeRead: false,
            effects: ['process', 'external', 'network'],
            executionScope: value.executionScope,
          };
        const plan = host
          ? readPlan(value.command, classified, directory.path, value.executionScope)
          : undefined;
        const verifiedRead = host
          ? plan
          : defaultShellScope(value.executionScope) &&
            readOnlySearchCommand(classified, shell.path, searchAsset.path);
        const direct = directPlan(
          value,
          directory,
          policy?.mode === 'auto',
          plan ? null : (classified.plainCommands ?? classified.groupedCommands),
        );
        const nativeAutoConfined =
          native &&
          (direct || confinedBashCompatibility) &&
          host &&
          request.kind === 'job' &&
          policy?.mode === 'auto' &&
          defaultShellScope(value.executionScope);
        return {
          commandDigest: digestShellCommand(request, value, directory, classified, plan, {
            direct,
          }),
          ...(host &&
          windows &&
          !native &&
          policy?.mode === 'accept_edits' &&
          request.kind === 'tool' &&
          value.cancellation !== 'detached'
            ? {
                schedulesWindowsShellJob:
                  windows.kind === 'powershell' ? ('powershell' as const) : ('git-bash' as const),
              }
            : {}),
          ...(policy?.mode === 'auto' &&
          request.kind === 'job' &&
          (direct ||
            (host &&
              !windows &&
              scratch &&
              (usesManagedScratch(value) ||
                documents.publication(value) ||
                (isolatedProject(value) &&
                  !usesDesktop(value.command) &&
                  !jobOptions.trustedWorkerLaunch(value.command)))))
            ? { autoReview: 'none' as const }
            : {}),
          ...(verifiedRead ? { safeRead: true, effects: ['read'] as const } : {}),
          ...(ps && !ps.readOnly && !plan?.officeCli
            ? {
                effects: [
                  'process' as const,
                  ...(ps.uncertain ? ['unknown' as const] : []),
                  ...(ps.network ? ['network' as const] : []),
                  ...(ps.outsideWrite ? ['external' as const] : []),
                ],
                ...(ps.uncertain && policy?.mode !== 'auto' && policy?.mode !== 'full'
                  ? { requiresApproval: true as const }
                  : {}),
              }
            : {}),
          ...(host
            ? {
                executionScope: value.executionScope,
                autoTimeoutScope: value.executionScope,
              }
            : {}),
          autoReviewKey: hashShellObject({
            command: value.command,
            cwd: directory,
            env: Object.entries(options.env).sort(([a], [b]) => a.localeCompare(b)),
            assets,
            parserAssets: commandPolicy.assets,
            ...(options.windows ? { git: git ?? null } : {}),
            executionScope: host ? value.executionScope : null,
            configurationId: options.configurationId,
          }),
          // Only the confined dispatching Job can carry a native Bash read proof.
          ...(nativeAutoConfined
            ? { safeRead: !!verifiedRead, autoTimeoutScope: 'stop' as const }
            : native
              ? {
                  windowsNativeUserProcess: true as const,
                  ...(verifiedRead &&
                  request.kind === 'tool' &&
                  policy?.mode === 'auto' &&
                  confinedBashCompatibility &&
                  value.cancellation !== 'detached'
                    ? { readOnlyShellHandoff: true as const }
                    : {}),
                  safeRead: false,
                  effects: ['process', 'external', 'network'] as const,
                  executionScope: nativeScope,
                  autoTimeoutScope: 'stop' as const,
                }
              : {}),
          hardAllowed: denial === null,
          ...(denial ? { denialReason: ps ? denial : 'shell_command_hard_denied' } : {}),
        };
      },
      commandDigest,
      async commandPrefix(request: AuthorizationRequest) {
        const value = commandRequest(request, !!host);
        if (!value || value.gui || managedShell(value) || value.command.length > 8192) return;
        const directory = await executionDirectory(value.workdir, request.sessionId);
        const classified = await commandPolicy.classify(
          value.command,
          request.signal,
          directory.path,
        );
        if (classified.hardDenied) return;
        const argv = literalPrefixArgv(
          value.command,
          classified.powerShell?.literalArgv ??
            (classified.plainCommands?.length === 1 ? classified.plainCommands[0] : undefined),
        );
        if (!argv) return;
        return {
          prefix: argv.slice(0, 2),
          environmentDigest: digest({
            execution: digestShellCommand(
              request,
              { ...value, command: '' },
              directory,
              undefined,
              undefined,
            ),
            program: await prefixProgramIdentity(
              argv[0]!,
              directory.path,
              options.env,
              request.signal,
            ),
          }),
        };
      },
    };
  } catch (error) {
    input.signal?.throwIfAborted();
    if (error instanceof AgentError) throw error;
    throw new AgentError('shell_asset_unavailable');
  }
}
export { warmNativeGitBash } from './shell-assets';
export { createShellCommandPolicy } from './shell-command-policy';
export { readOnlySearchCommand } from './shell-search';
