import { createHash } from 'node:crypto';
import { constants, existsSync } from 'node:fs';
import { access, lstat, readdir, readFile, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import {
  bundledRipgrepAsset,
  createLinuxHostShellJob,
  createMacosHostShellJob,
  createShellJob,
  createWindowsShellJob,
  type ShellOutputCollection,
  type TrustedWorkerLaunch,
} from '@kite-ai/agent/jobs/shell';
import { createShellExtension, gitWorktreeAssetDirectory } from '@kite-ai/agent/shell';
import type {
  AuthorizationRequest,
  Extension,
  JobContext,
  JobDefinition,
  JobHandle,
} from '../extensions';
import { JobStartError } from '../extensions';
import { desktopCapability, desktopProof, desktopTarget } from '../jobs/desktop-application';
import { type DesktopPreview, DesktopPreviewJobs } from '../jobs/desktop-preview';
import {
  launchIdentityAsync,
  mapAssetVerification,
  verifyLaunchIdentitiesAsync,
} from '../jobs/launch-identity';
import {
  captureInstalledWindowsGitBashRuntime,
  captureWindowsGitBashRuntime,
  stageWindowsGitBash,
  windowsGitProgram,
} from '../jobs/windows-git-bash';
import {
  discoverPreferredWindowsPowerShell,
  powerShellLaunchIdentities,
  type WindowsPowerShell,
} from '../jobs/windows-powershell';
import { type WindowsShellBackend, windowsUserLocale } from '../jobs/windows-shell';
import {
  runWindowsStartupWorktreeGuardian,
  windowsStartupWorktreeGuardianPath,
} from '../jobs/windows-startup-worktree';
import type { WorkingEnvironment } from '../model-context';
import { nodeFfiAsset } from '../platform/native-ffi';
import { runtimeEnvironment } from '../platform/runtime';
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
import { createWindowsComputerTool, invokesWindowsDesktop } from '../tools/windows-computer';
import { shellToolCapability as describe } from './capabilities';
import { dispatchScopeLeaves } from './dispatch-scope';
import type { CapabilityDescription, PermissionPolicySnapshot } from './index';
import { macosGitCandidates } from './macos-git';
import { managedWorktreeWrites } from './managed-worktree';
import { powerShellScopeDenial } from './powershell-command-policy';
import { createShellCommandPolicy } from './shell-command-policy';
import {
  acceptedScopeLeaves,
  hostExecutionScope,
  hostFilesystemScope,
} from './shell-dispatch-scope';
import { literalPrefixArgv, prefixProgramIdentity } from './shell-file-evidence';
import { shellExplorationPresentation } from './shell-presentation';
import { createShellRiskPreparer, type ShellRiskSnapshot } from './shell-risk-facts';
import { readOnlySearchCommand } from './shell-search';
import { createReadPlanner, defaultShellScope, type ReadLaunch } from './workspace-shell-read';
export interface ShellConfigurationOptions {
  /** Trusted platform assembly; command input cannot choose an OS boundary. */
  readonly platform: 'darwin' | 'linux' | 'win32';
  readonly configurationId: string;
  readonly env: Readonly<Record<string, string>>;
  readonly supervisorPath: string;
  readonly bunExecutable: string;
  readonly shellExecutable: string;
  readonly graceMs?: number;
  readonly maxQueuedBytes?: number;
  readonly outputCollection?: ShellOutputCollection;
  /** Linux supervisorPath is the packaged native init, plus this verified launcher. */
  readonly linux?: { readonly bubblewrapPath: string };
  readonly windows?: WindowsShellBackend & { readonly stateRoot: string };
  /** Default host boundary; Linux requires it, explicit macOS legacy assembly may omit it. */
  readonly host?: {
    readonly controlBase: string;
    /** Selected by the trusted desktop host. Custom protection roots take precedence. */
    readonly macosGui?: true;
    readonly desktopCli?: string;
    readonly desktopCliDigest?: string;
    readonly desktopDisclosureDigest?: string;
    readonly temporaryRoot?: string;
    /** Exact executable files, never a directory-wide executable or write grant. */
    readonly trustedExecutables?: readonly string[];
    readonly protectedRoots: readonly string[];
    /** Trusted private names may be absent or rotate. These are never read as executable assets. */
    readonly protectedFiles?: readonly string[];
    readonly readonlyAssets: readonly string[];
    readonly runtimeReadOnlyRoots: readonly string[];
  };
}
export const shellToolIds = [
  'computer.execute',
  'shell.execute',
  'shell.launch',
  'shell.read',
  'shell.wait',
  'shell.stop',
  'git.worktree',
] as const;
export { hostExecutionScope, hostFilesystemScope } from './shell-dispatch-scope';

function shellCommandKind(request: AuthorizationRequest): 'tool' | 'job' | undefined {
  if (request.definitionVersion !== '1') return undefined;
  if (request.kind === 'tool' && ['shell.execute', 'shell.launch'].includes(request.definitionId))
    return 'tool';
  if (request.kind === 'job' && request.definitionId === 'shell.command') return 'job';
  return undefined;
}
function commandRequest(request: AuthorizationRequest, scoped: boolean) {
  const kind = shellCommandKind(request);
  if (!kind) return undefined;
  return parseShellCommandInput(
    request.input,
    kind === 'job' ? 'job' : request.definitionId === 'shell.execute' ? 'execute' : 'launch',
    scoped,
  );
}
/** Read-only verification of trusted supervision assets; does not create a Job or process. */
type ShellAsset = Awaited<ReturnType<typeof asset>>;
export async function inspectShellAssets(
  options: ShellConfigurationOptions,
  signal?: AbortSignal,
): Promise<ShellAsset[]> {
  assertShellConfiguration(options);
  const powerShell =
    options.windows?.kind === 'powershell' ? options.windows.powerShell : undefined;
  const powerShellAssets = powerShell ? powerShellLaunchIdentities(powerShell) : [];
  const paths: [string, boolean][] = [
    [options.supervisorPath, options.platform !== 'darwin'],
    [options.bunExecutable, true],
    [options.shellExecutable, true],
  ];
  if (options.linux) paths.push([options.linux.bubblewrapPath, true]);
  if (powerShell) {
    if (options.shellExecutable !== powerShell.executable.canonical)
      throw new AgentError('windows_powershell_asset_invalid');
    for (const dependency of powerShellAssets.slice(1)) paths.push([dependency.canonical, false]);
  } else if (options.windows?.kind === 'native-git-bash') {
    if (options.shellExecutable !== options.windows.fullShellExecutable)
      throw new AgentError('shell_asset_unavailable');
    paths.push([join(dirname(options.shellExecutable), 'msys-2.0.dll'), true]);
    if (options.windows.confinedBashCompatibility)
      paths.push([options.windows.confinedBashCompatibility, true]);
  } else if (options.windows && options.windows.kind !== 'powershell')
    paths.push(
      [options.windows.fullShellExecutable, true],
      [`${dirname(options.shellExecutable)}/../../manifest.json`, true],
    );
  for (const path of options.host?.trustedExecutables ?? []) paths.push([path, true]);
  const assets = await mapAssetVerification(
    paths,
    ([path, executable], signal) => asset(path, executable, signal),
    signal,
  );
  if (powerShellAssets.some((identity, index) => assets[2 + index]?.digest !== identity.digest))
    throw new AgentError('shell_asset_changed');
  return assets;
}
function assertShellConfiguration(options: ShellConfigurationOptions) {
  if (
    process.platform !== options.platform ||
    !['darwin', 'linux', 'win32'].includes(options.platform) ||
    (options.platform === 'linux' && (!options.host || !options.linux)) ||
    (options.platform === 'darwin' && (options.linux || options.windows)) ||
    (options.platform === 'win32' &&
      (!options.host || !options.windows || options.linux || process.arch !== 'x64')) ||
    (options.platform !== 'win32' && options.windows)
  )
    throw new AgentError('shell_platform_unqualified');
  if (
    !/^[A-Za-z0-9_.-]{1,128}$/.test(options.configurationId) ||
    Object.keys(options.env).length > 128 ||
    Buffer.byteLength(JSON.stringify(options.env)) > 64 * 1024 ||
    Object.entries(options.env).some(
      ([key, value]) =>
        !(
          options.platform === 'win32'
            ? /^[A-Za-z_][A-Za-z0-9_]*(?:\(x86\))?$/
            : /^[A-Za-z_][A-Za-z0-9_]*$/
        ).test(key) ||
        typeof value !== 'string' ||
        value.length > 16384,
    )
  )
    throw new AgentError('invalid_shell_configuration');
}
async function asset(path: string, executable: boolean, signal?: AbortSignal) {
  signal?.throwIfAborted();
  if (!isAbsolute(path)) throw new AgentError('shell_asset_unavailable');
  const selected = await realpath(path);
  const stat = await lstat(selected);
  if (!stat.isFile() || stat.size > 256 * 1024 * 1024)
    throw new AgentError('shell_asset_unavailable');
  if (executable) await access(selected, constants.X_OK);
  const fact = await launchIdentityAsync(path, true, signal);
  if (fact.canonical !== selected) throw new AgentError('shell_asset_unavailable');
  return { path: selected, digest: fact.digest! };
}
/** Allowlist is applied before the guardian, shell, or worker interpreter can execute. */
function workerEnvironment(options: ShellConfigurationOptions, git: string, bun: string) {
  const result: Record<string, string> = {};
  const allowed = new Set(
    options.platform === 'win32'
      ? [
          'SYSTEMROOT',
          'WINDIR',
          'COMSPEC',
          'USERPROFILE',
          'LOCALAPPDATA',
          'HOMEDRIVE',
          'HOMEPATH',
          'HOME',
          'TEMP',
          'TMP',
        ]
      : ['HOME', 'TMPDIR', 'TMP', 'TEMP', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TZ'],
  );
  for (const [key, value] of Object.entries(options.env).sort(([a], [b]) => a.localeCompare(b)))
    if (allowed.has(options.platform === 'win32' ? key.toUpperCase() : key)) result[key] = value;
  result.PATH =
    options.platform === 'win32'
      ? [
          dirname(git),
          dirname(bun),
          dirname(options.shellExecutable),
          join(result.SystemRoot ?? result.SYSTEMROOT ?? 'C:\\Windows', 'System32'),
        ].join(';')
      : '/usr/bin:/bin:/usr/sbin:/sbin';
  return Object.freeze(result);
}
async function worktreeAssets(
  options: ShellConfigurationOptions,
  cwd: string,
  bun: ShellAsset,
  windowsGitPath: string | undefined,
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
        ? windowsGitPath
          ? [windowsGitPath]
          : []
        : options.platform === 'darwin'
          ? await macosGitCandidates()
          : ['/usr/bin/git', '/bin/git'];
    let git: ShellAsset | undefined;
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
      digest: createHash('sha256')
        .update(
          JSON.stringify({
            ...profileBase,
            config,
            bun,
            ...(nativeWorker ? { workerPowerShell: powerShellLaunchIdentities(nativeWorker) } : {}),
          }),
        )
        .digest('hex'),
    });
    const captured = [worker, config, git, manifestAsset];
    configuration.identity = createHash('sha256')
      .update(
        JSON.stringify({
          configuration,
          assets: [...captured, bun],
          hooks: hookIdentity,
          profile,
        }),
      )
      .digest('hex');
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

export {
  inspectWorktreeSource,
  linkedGitWrites,
  parseWorktreeRootRequest,
  sameWorktreeRepositoryAnchor,
} from '../tools/git-worktree/execution-root';
export { worktreeCreateGitArguments } from '../tools/git-worktree/git';
export {
  identity as worktreePathIdentity,
  releaseRecordedWorktreeLock,
  removeOwnedEmptyWorktreeDirectory,
  sameIdentity as sameWorktreePathIdentity,
} from '../tools/git-worktree/paths';
export {
  digest as worktreeDigest,
  type GitWorktreeInput,
  parseGitWorktreeInput,
  resolveDefaultWorktreeTarget,
  resolveToolWorktreeTarget,
  validateFrame as validateWorktreeFrame,
  validatePlan as validateWorktreePlan,
  type WorktreeFrame,
  type WorktreePlan,
  worktreeContainerRoot,
} from '../tools/git-worktree/protocol';
export {
  disposeStartupWorktreeGate,
  fenceStartupWorktreeGate,
  initializeStartupWorktreeGate,
  isDesktopStartupWorktreeRoot,
  readStartupWorktreeGitProgress,
  requestStartupWorktreeStop,
  type StartupWorktreeCleanup,
  type StartupWorktreeGate,
  type StartupWorktreeGitResults,
  startupWorktreeGitOutputLimit,
  tryAcquireStartupWorktreeLease,
  verifyStartupWorktreePrivateDirectory,
} from '../tools/git-worktree/startup-gate';
export {
  captureTemporaryWorktreeRoots,
  inspectTemporaryWorktreeTarget,
} from './worktree-path-policy';
/** Private Service adapter for a fixed Git worker, independent of model tool authorization. */
export function desktopStartupWorktreeHostAvailable(options?: ShellConfigurationOptions) {
  return (
    !!options?.host &&
    options.platform === process.platform &&
    (options.platform === 'darwin' ||
      (options.platform === 'linux' && !!options.linux) ||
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
  const [supervisor, bun, shell, bubblewrap] = windows
    ? [undefined, await asset(options.bunExecutable, true, signal)]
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
        const job =
          options.platform === 'darwin'
            ? createMacosHostShellJob({
                ...jobOptions,
                workspaceRoot: writableRoot ?? source,
              })
            : createLinuxHostShellJob({
                ...jobOptions,
                workspaceRoot: writableRoot ?? source,
                linux: { bubblewrapPath: bubblewrap!.path, initExecutable: supervisor!.path },
                bubblewrapPath: bubblewrap!.path,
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

async function prepareNativeGitBash(shell: string, needsWorktree: boolean, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const [runtime, worker] = await Promise.allSettled([
    captureInstalledWindowsGitBashRuntime(shell, signal),
    needsWorktree ? discoverPreferredWindowsPowerShell() : undefined,
  ]);
  signal?.throwIfAborted();
  if (
    worker.status === 'rejected' &&
    worker.reason instanceof Error &&
    worker.reason.message === 'windows_powershell_inspection_close_unknown'
  )
    throw worker.reason;
  if (runtime.status === 'rejected') throw runtime.reason;
  return {
    runtime: runtime.value,
    worker: worker.status === 'fulfilled' ? worker.value : undefined,
  };
}

export async function createShellConfiguration(input: {
  desktopPreview?: DesktopPreview;
  desktopVisual?: import('../tools/computer-vision').DesktopVisual;
  computerExecutor?: Parameters<typeof createComputerTool>[0];
  desktopEnabled?: () => boolean;
  desktopAccess?: () => Promise<boolean>;
  workspaceRoot: string;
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
  const { outputCollection, ...serializableOptions } = input.options;
  const options = structuredClone(serializableOptions);
  const powerShell =
    options.windows?.kind === 'powershell' ? options.windows.powerShell : undefined;
  assertShellConfiguration(options);
  try {
    const cwd = await realpath(input.workspaceRoot);
    if (!(await lstat(cwd)).isDirectory()) throw new AgentError('shell_workspace_unavailable');
    const assets = await inspectShellAssets(options, input.signal);
    const [supervisor, bun, shell, extra] = assets;
    const bubblewrap = options.platform === 'linux' ? extra : undefined;
    if (!supervisor || !bun || !shell) throw new AgentError('shell_asset_unavailable');
    // PowerShell may have a standalone Git installation. Git Bash uses the
    // real binary inside the same staged closure as its interpreter.
    const windows = options.windows;
    const installed =
      windows?.kind === 'native-git-bash'
        ? await prepareNativeGitBash(shell.path, selected.includes('git.worktree'), input.signal)
        : undefined;
    const native = installed?.runtime;
    const nativeWorker = installed?.worker;
    const nativeScope = { filesystem: 'full_access', network: 'internet' } as const;
    const confinedBashCompatibility =
      windows?.kind === 'native-git-bash' ? windows.confinedBashCompatibility : undefined;
    const bashRuntime =
      native ??
      (windows && windows.kind !== 'powershell'
        ? await captureWindowsGitBashRuntime(shell.path, windows.fullShellExecutable, input.signal)
        : undefined);
    const gitPath = windows?.kind === 'powershell' ? windows.gitExecutable : bashRuntime?.git;
    let git: ShellAsset | undefined;
    if (gitPath) {
      try {
        git = await asset(bashRuntime ? gitPath : windowsGitProgram(gitPath), true, input.signal);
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
    const ripgrep = bundledRipgrepAsset();
    const searchAsset = await asset(ripgrep.executable, true, input.signal);
    const worktree = selected.includes('git.worktree')
      ? await worktreeAssets(
          options,
          cwd,
          bun,
          bashRuntime?.fullGit ?? git?.path,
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
        readOnlySearchCommand(await commandPolicy.classify(command), shell.path) !== undefined,
    };
    const riskPreparer = createShellRiskPreparer(riskOptions);
    const readWrites = () => (host ? input.readGitWrites?.(cwd) : undefined);
    const gitWrites = readWrites();
    const queryGit =
      host && !windows
        ? options.platform === 'darwin'
          ? (await macosGitCandidates())[0]
          : '/usr/bin/git'
        : undefined;
    const readPlan = createReadPlanner(
      {
        root: cwd,
        shell: shell.path,
        git: queryGit,
        common: gitWrites?.[0]?.path,
        protectedPaths: riskOptions.protectedPaths,
      },
      git,
    );
    const executionDirectory = async (workdir?: string) => {
      const requested = workdir === undefined ? cwd : resolve(cwd, workdir);
      if (powerShell && workdir !== undefined && requested.startsWith('\\\\'))
        throw new AgentError('shell_workdir_unavailable');
      const path = workdir === undefined ? cwd : await realpath(requested);
      const stat = await lstat(path);
      if (!stat.isDirectory()) throw new AgentError('shell_workdir_unavailable');

      return {
        path,
        dev: String(stat.dev),
        ino: String(stat.ino),
        ...(gitWrites ? { gitWrites } : {}),
      };
    };
    function worktreeCommandDigest(request: AuthorizationRequest) {
      if (!worktree?.profile) return undefined;
      return createHash('sha256')
        .update(
          JSON.stringify({
            namespace: 'builtin.shell.git-worktree-permission',
            version: 1,
            kind: request.kind,
            definitionId: request.definitionId,
            definitionVersion: request.definitionVersion,
            input: request.input,
            configuration: worktree.configuration,
            assets: worktree.assets,
            launchProfile: worktree.profile,
            host: options.host ?? null,
          }),
        )
        .digest('hex');
    }
    function digestShellCommand(
      request: Pick<AuthorizationRequest, 'kind' | 'definitionId' | 'definitionVersion'>,
      value: NonNullable<ReturnType<typeof commandRequest>>,
      directory: Awaited<ReturnType<typeof executionDirectory>>,
      classified: Awaited<ReturnType<typeof commandPolicy.classify>> | undefined,
      verifiedRead: ReadLaunch | undefined,
    ) {
      // A logical ensure key selects a new operation; it does not change this command's
      // authority. All execution semantics and private environment values remain hashed.
      return createHash('sha256')
        .update(
          JSON.stringify({
            namespace: 'builtin.shell.command-permission',
            version: 1,
            kind: request.kind,
            definitionId: request.definitionId,
            definitionVersion: request.definitionVersion,
            configurationId: options.configurationId,
            command: value.command,
            ...(verifiedRead && !windows ? { verifiedRead: verifiedRead.command } : {}),
            workdir: value.workdir ?? null,
            cancellation: value.cancellation,
            timeoutMs: value.timeoutMs,
            ...(request.definitionId === 'shell.execute' && value.background
              ? { background: true }
              : {}),
            executionScope: host ? value.executionScope : null,
            ...(value.gui ? { gui: true } : {}),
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
            ...(classified?.powerShell
              ? { powerShellFacts: classified.powerShell, searchAsset }
              : {}),
            ...(options.windows
              ? {
                  read: verifiedRead ?? null,
                  git: git ?? null,
                }
              : {}),
            ...(options.host ? { host: options.host } : {}),
            graceMs: options.graceMs ?? 200,
            maxQueuedBytes: options.maxQueuedBytes ?? 256 * 1024,
          }),
        )
        .digest('hex');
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
      if (worktreeRequest(request) && worktree?.profile) return worktreeCommandDigest(request);
      const value = commandRequest(request, !!host);
      if (!value) return undefined;
      let directory: Awaited<ReturnType<typeof executionDirectory>>;
      try {
        directory = await executionDirectory(value.workdir);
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
    const riskSnapshots = new Map<
      string,
      { preparer: typeof riskPreparer; snapshots: readonly ShellRiskSnapshot[] }
    >();
    const readOnlyWindowsJobs = new Map<string, ReadLaunch>();
    const managedWrites = new Map<string, Awaited<ReturnType<typeof managedWorktreeWrites>>>();
    const workerScopes = new Map<
      string,
      { filesystem: 'workspace_write' | 'full_access'; network: 'none' }
    >();
    const executionScope = (context: JobContext, confinedNative = false) => {
      const requested = workerScopes.get(context.executionId);
      const accepted = hostExecutionScope(
        context,
        'shell.command',
        !!native && !requested && !confinedNative,
      );
      return requested
        ? {
            filesystem:
              accepted.filesystem === 'workspace_write' ||
              requested.filesystem === 'workspace_write'
                ? ('workspace_write' as const)
                : ('full_access' as const),
            network: 'none' as const,
          }
        : accepted;
    };
    const jobOptions = {
      cwd,
      env: options.env,
      outputCollection,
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
      ...(bubblewrap
        ? { linux: { bubblewrapPath: bubblewrap.path, initExecutable: supervisor.path } }
        : {}),
    };
    type StagedBash = Awaited<ReturnType<typeof stageWindowsGitBash>>;
    let stagedRuntime: Promise<StagedBash> | undefined;
    const desktopCli = options.env.KITE_AGENT_DESKTOP ?? host?.desktopCli;
    const usesDesktop = (command: string) =>
      command.startsWith('computer_execute ') ||
      /\$(?:\{)?(?:env:)?KITE_AGENT_DESKTOP\b|%KITE_AGENT_DESKTOP%/i.test(command) ||
      (!!desktopCli && command.includes(desktopCli));
    const legacyDesktop = (command: string) =>
      !!windows && (usesDesktop(command) || invokesWindowsDesktop(command));
    const desktopDisabled = () => !!input.desktopEnabled && !input.desktopEnabled();
    const makeJob = async (
      directory = cwd,
      jobSignal?: AbortSignal,
      staged?: StagedBash,
      omitDesktop = false,
      worktreeRoots?: readonly { path: string; dev: string; ino: string }[],
      slotProof?: string,
    ) => {
      const env = { ...options.env };
      if (windows || omitDesktop)
        for (const key of Object.keys(env))
          if (key.toUpperCase() === 'KITE_AGENT_DESKTOP') delete env[key];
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
                    shellExecutable: staged.shell,
                    fullShellExecutable: staged.fullShell,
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
          )
        : options.platform === 'linux' && bubblewrap && host
          ? createLinuxHostShellJob({
              ...launchOptions,
              cwd: directory,
              ...host,
              workspaceRoot: cwd,
              worktreeRoots,
              bubblewrapPath: bubblewrap.path,
              filesystemScope: hostFilesystemScope,
              executionScope,
            })
          : host
            ? createMacosHostShellJob({
                ...launchOptions,
                cwd: directory,
                ...host,
                ...(omitDesktop ? { desktopCli: undefined } : {}),
                workspaceRoot: cwd,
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
    const extension = createShellExtension({
      ...(selected.includes('computer.execute') && host?.desktopCli && input.computerExecutor
        ? windows && host.desktopCliDigest && guiAllowed
          ? {
              computer: createWindowsComputerTool(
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
                  ...(macosGui ? { gui: shellGuiSchema } : {}),
                },
                required: ['command'],
                additionalProperties: false,
              },
            }
          : {}),
        async start(value, context) {
          let dispatched = false;
          const reviewedScripts = riskSnapshots.get(context.executionId);
          riskSnapshots.delete(context.executionId);
          try {
            context.signal.throwIfAborted();
            if (context.dispatchAuthorization?.materialReviewed && reviewedScripts)
              await reviewedScripts.preparer.verify(reviewedScripts.snapshots, context.signal);
            const actual = await mapAssetVerification(
              assets,
              (item, signal, index) =>
                asset(item.path, index !== 0 || options.platform !== 'darwin', signal),
              context.signal,
            );
            if (actual.some((item, index) => item.digest !== assets[index]!.digest))
              throw new AgentError('shell_asset_changed');
            if ((await asset(searchAsset.path, true, context.signal)).digest !== searchAsset.digest)
              throw new AgentError('shell_asset_changed');
            context.signal.throwIfAborted();
            const command =
              value && typeof value === 'object' && !Array.isArray(value)
                ? value.command
                : undefined;
            if (typeof command !== 'string') throw new AgentError('invalid_shell_arguments');
            const worker = worktree?.profile && parseWorkerCommand(command, worktree.configuration);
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
            const directory = await executionDirectory(parsed.workdir);
            const classified = await commandPolicy.classify(
              command,
              context.signal,
              directory.path,
            );
            if (classified.powerShell) {
              const denial = powerShellScopeDenial(classified.powerShell, executionScope(context));
              if (denial) throw new AgentError(denial);
            }
            const scope = executionScope(context, !!native && !!confinedBashCompatibility);
            if (parsed.gui !== (scope.gui === true))
              throw new AgentError('macos_gui_shell_approval_required');
            const confinedNative =
              native &&
              confinedBashCompatibility &&
              defaultShellScope(scope) &&
              acceptedScopeLeaves(context, 'shell.command').some(
                (leaf) =>
                  leaf.mode === 'auto' &&
                  !leaf.nativeUserProcess &&
                  defaultShellScope(leaf.executionScope),
              );
            if (native && !confinedNative) hostExecutionScope(context, 'shell.command', true);
            const verifiedRead =
              parsed.gui || !host
                ? undefined
                : readPlan(command, classified, directory.path, parsed.executionScope);
            const read = windows && defaultShellScope(scope) ? verifiedRead : undefined;
            const fullShell = options.windows?.fullShellExecutable;
            const searchShell =
              fullShell && scope.filesystem === 'full_access' ? fullShell : shell.path;
            const search = parsed.gui
              ? undefined
              : ((windows ? undefined : verifiedRead?.command) ??
                readOnlySearchCommand(classified, searchShell));
            // Compare with the final Store-accepted authorization, not a later policy read.
            // This detects observed directory changes; it does not pin an OS directory handle.
            if (host || context.dispatchAuthorization) {
              const currentDirectory = await executionDirectory(parsed.workdir);
              if (
                !isDeepStrictEqual(currentDirectory, directory) ||
                !isDeepStrictEqual(readWrites(), gitWrites)
              )
                throw new AgentError('shell_workdir_changed');
              const digest = digestShellCommand(
                { kind: 'job', definitionId: 'shell.command', definitionVersion: '1' },
                parsed,
                directory,
                classified,
                verifiedRead,
              );
              const leaves = [
                ...dispatchScopeLeaves(
                  context.dispatchAuthorization?.snapshot,
                  'shell_dispatch_scope_unavailable',
                ),
              ];
              if (
                !context.dispatchAuthorization?.revision ||
                !leaves.length ||
                leaves.some(({ namespace, data }) => {
                  const capability = data.capability;
                  return (
                    namespace !== 'builtin.permissions' ||
                    !capability ||
                    typeof capability !== 'object' ||
                    Array.isArray(capability) ||
                    capability.kind !== 'job' ||
                    capability.definitionId !== 'shell.command' ||
                    capability.definitionVersion !== '1' ||
                    capability.commandDigest !== digest
                  );
                })
              )
                throw new AgentError('shell_workdir_changed');
            }

            context.signal.throwIfAborted();
            let staged: StagedBash | undefined;
            let launch = read;
            if (native && confinedNative) {
              if (!confinedBashCompatibility || !windows)
                throw new AgentError('windows_shell_asset_unavailable');
              stagedRuntime ??= stageWindowsGitBash(
                windows.stateRoot,
                confinedBashCompatibility,
                shell.path,
              );
              const preparing = stagedRuntime;
              try {
                staged = await preparing;
              } catch (error) {
                if (stagedRuntime === preparing) stagedRuntime = undefined;
                throw error;
              }
              native.verifyStagedSources(staged.sourceDigests);
              const compatibility = assets.find(({ path }) => path === confinedBashCompatibility);
              if (
                !compatibility ||
                staged.sourceDigests.get(compatibility.path) !== compatibility.digest
              )
                throw new AgentError('shell_asset_changed');
              await native.verify(true, context.signal);
              const pinnedGit = read?.git
                ? await asset(
                    (
                      await captureWindowsGitBashRuntime(
                        staged.shell,
                        staged.fullShell,
                        context.signal,
                      )
                    ).git,
                    true,
                    context.signal,
                  )
                : undefined;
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
            const roots =
              host &&
              !parsed.gui &&
              !launch &&
              executionScope(context, !!staged).filesystem === 'workspace_write'
                ? directory.gitWrites
                : undefined;
            const selectedJob =
              roots || staged || parsed.workdir !== undefined || omitDesktop
                ? await makeJob(directory.path, context.signal, staged, omitDesktop, roots)
                : job;
            context.signal.throwIfAborted();
            dispatched = true;
            if (launch) readOnlyWindowsJobs.set(context.executionId, launch);
            try {
              const handle = await selectedJob.start(
                { command: launch?.command ?? (staged ? command : (search ?? command)) },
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
        ripgrepVersion: ripgrep.version,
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
            : options.platform === 'linux'
              ? options.host?.protectedFiles?.length
                ? 'linux_owned_pid_namespace_bubblewrap_private_directories'
                : 'linux_owned_pid_namespace_bubblewrap'
              : host
                ? 'macos_launchd_coalition_seatbelt'
                : 'posix_group_supervision_only',
        configurationId: options.configurationId,
        cwd,
        assets: {
          supervisor,
          bun,
          shell,
          ...(bubblewrap ? { bubblewrap } : {}),
          parser: [...commandPolicy.assets],
          ripgrep: searchAsset,
          ...(git ? { windowsReadGit: git } : {}),
          ...(native ? { windowsNativeUserProcess: native.identity } : {}),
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
        if (kind === 'job') riskSnapshots.delete(request.executionId);
        const directory = await executionDirectory(value.workdir);
        const desktop =
          kind === 'job' && value.gui && !value.workdir
            ? desktopTarget(value.command, value.guiApplicationName, host?.desktopCli)
            : undefined;
        if (desktop) {
          const material: Record<string, import('../extensions').Json> = {
            command: value.command,
            cwd: directory.path,
            desktopApplication: desktop.digest,
            application: desktop.bundle,
            scope:
              'visual' in desktop
                ? 'Separate session permission to send this app window to the model as a stored screenshot and click or drag within a verified window using image coordinates. Assess exposure and input risks.'
                : 'Session authorization for this single verified macOS application: check permission, launch, list and inspect windows and dialogs, click a unique named control, fill empty non-secure text fields, open an empty workspace .txt in the background and save a matching workspace .txt. May close only a newly opened background document after verifying its URL and exact input in the same job. The host invokes a fixed adapter with pinned binaries and no shell evaluation. No arbitrary commands, keyboard, clipboard or network operations. Evaluate the requested task and this entire reusable scope.',
          };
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
        const prepared = await preparer.prepare(
          value.command,
          value.gui
            ? {
                ...value.executionScope,
                macosGui: {
                  session: 'Aqua',
                  runsAs: 'current_user',
                  kiteSeatbelt: false,
                  systemLaunchedApplicationsMayOutliveJob: true,
                },
              }
            : native && !confinedNative
              ? nativeScope
              : value.executionScope,
          request.signal,
        );
        request.signal.throwIfAborted();
        if (kind === 'job' && prepared.snapshots.length)
          riskSnapshots.set(request.executionId, { preparer, snapshots: prepared.snapshots });
        return {
          material: prepared.material,
          fingerprint: prepared.fingerprint,
          reusable: prepared.reusable,
        };
      },
      async describeRequest(
        request: AuthorizationRequest,
        policy?: Readonly<PermissionPolicySnapshot>,
      ): Promise<Partial<CapabilityDescription> | undefined> {
        if (request.kind === 'tool' && request.definitionId === 'computer.execute')
          return desktopDisabled()
            ? { hardAllowed: false, denialReason: 'computer_control_disabled' }
            : windows
              ? { safeRead: false, effects: ['process', 'external'], autoTimeoutScope: 'stop' }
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
          const commandDigest = worktreeCommandDigest(request);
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
            autoReviewKey: createHash('sha256')
              .update(
                JSON.stringify({
                  request: request.input,
                  configuration: worktree.configuration,
                  assets: worktree.assets,
                  profile: worktree.profile.digest,
                }),
              )
              .digest('hex'),
          };
        }
        if (!shellCommandKind(request)) return undefined;
        const value = commandRequest(request, !!host);
        if (!value) return { hardAllowed: false, denialReason: 'invalid_shell_arguments' };
        if (legacyDesktop(value.command))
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
          directory = await executionDirectory(value.workdir);
        } catch {
          request.signal.throwIfAborted();
          return { hardAllowed: false, denialReason: 'shell_workdir_unavailable' };
        }
        const classified = await commandPolicy.classify(
          value.command,
          request.signal,
          directory.path,
        );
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
            ...(request.kind === 'job' && !value.workdir && !denial
              ? desktopCapability(value.command, value.guiApplicationName, host?.desktopCli)
              : {}),
            ...(request.kind === 'job' ? { requiresApproval: true } : {}),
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
            readOnlySearchCommand(classified, shell.path);
        const nativeAutoConfined =
          native &&
          confinedBashCompatibility &&
          host &&
          request.kind === 'job' &&
          policy?.mode === 'auto' &&
          defaultShellScope(value.executionScope);
        return {
          commandDigest: digestShellCommand(request, value, directory, classified, plan),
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
          ...(verifiedRead ? { safeRead: true, effects: ['read'] as const } : {}),
          ...(ps && !ps.readOnly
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
          autoReviewKey: createHash('sha256')
            .update(
              JSON.stringify({
                command: value.command,
                cwd: directory,
                env: Object.entries(options.env).sort(([a], [b]) => a.localeCompare(b)),
                assets,
                parserAssets: commandPolicy.assets,
                ...(options.windows ? { git: git ?? null } : {}),
                executionScope: host ? value.executionScope : null,
                configurationId: options.configurationId,
              }),
            )
            .digest('hex'),
          // Only the confined dispatching Job can carry a native Bash read proof.
          ...(nativeAutoConfined
            ? { safeRead: !!verifiedRead, autoTimeoutScope: 'stop' as const }
            : native
              ? {
                  windowsNativeUserProcess: true as const,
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
        if (!value || value.gui || value.command.length > 8192) return;
        const directory = await executionDirectory(value.workdir);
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
export { createShellCommandPolicy } from './shell-command-policy';
export { readOnlySearchCommand } from './shell-search';
