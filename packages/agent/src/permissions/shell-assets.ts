import { constants } from 'node:fs';
import { access, lstat, realpath } from 'node:fs/promises';
import { dirname, isAbsolute, join } from 'node:path';
import {
  type LaunchIdentity,
  launchIdentityAsync,
  mapAssetVerification,
} from '../jobs/launch-identity';
import { captureInstalledWindowsGitBashRuntime } from '../jobs/windows-git-bash';
import {
  discoverPreferredWindowsPowerShell,
  powerShellLaunchIdentities,
} from '../jobs/windows-powershell';
import { AgentError } from '../storage/types';
import type { ShellConfigurationOptions } from './shell';

export type ShellAsset = Awaited<ReturnType<typeof asset>>;

// Git Bash uses PowerShell only for the trusted worktree worker. Share discovery
// across Run bindings; the worker still verifies the selected files at launch.
export function createWorktreePowerShellReader(discover = discoverPreferredWindowsPowerShell) {
  let binding: ReturnType<typeof discover> | undefined;
  return () =>
    (binding ??= discover().catch((error) => {
      binding = undefined;
      throw error;
    }));
}
const worktreePowerShell = createWorktreePowerShellReader();

type WindowsOptions = NonNullable<ShellConfigurationOptions['windows']>;
const warmed = new WeakMap<
  WindowsOptions,
  {
    shell: string;
    runtime: () => ReturnType<typeof captureInstalledWindowsGitBashRuntime>;
    worker: () => Promise<ShellConfigurationOptions | undefined>;
  }
>();

export function warmNativeGitBash(
  windows: WindowsOptions,
  shell: string,
  worker: () => Promise<ShellConfigurationOptions | undefined>,
) {
  let pending: ReturnType<typeof captureInstalledWindowsGitBashRuntime> | undefined;
  const runtime = () =>
    (pending ??= realpath(shell)
      .then((path) => captureInstalledWindowsGitBashRuntime(path))
      .catch((error) => {
        pending = undefined;
        throw error;
      }));
  warmed.set(windows, { shell, runtime, worker });
  void runtime().catch(() => {}); // The next binding can retry failed startup discovery.
}

export async function prepareNativeGitBash(
  windows: WindowsOptions,
  shell: string,
  needsWorktree: boolean,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  const candidate = warmed.get(windows);
  const prepared = candidate?.shell === shell ? candidate : undefined;
  const [runtime, worker] = await Promise.allSettled([
    prepared?.runtime() ??
      realpath(shell).then((path) => captureInstalledWindowsGitBashRuntime(path, signal)),
    needsWorktree
      ? prepared
        ? prepared
            .worker()
            .then((options) =>
              options?.windows?.kind === 'powershell' ? options.windows.powerShell : undefined,
            )
        : worktreePowerShell()
      : undefined,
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

export async function verifyShellDispatchAssets(
  assets: readonly ShellAsset[],
  requireExecutable: boolean,
  signal: AbortSignal,
) {
  const actual = await mapAssetVerification(
    assets,
    (item, readSignal, index) => asset(item.path, index !== 0 || requireExecutable, readSignal),
    signal,
  );
  if (actual.some((item, index) => item.digest !== assets[index]!.digest))
    throw new AgentError('shell_asset_changed');
}

// Windows dispatch reuses the runtime selected by the binding. Extra host tools remain separate.
export function shellDispatchAssets(
  assets: readonly ShellAsset[],
  workerExecutable: string | undefined,
  powerShellAssetCount: number,
  worktreeWorker: boolean,
  windows?: NonNullable<ShellConfigurationOptions['windows']>['kind'],
  compatibility?: string,
) {
  return assets.filter((item, index) => {
    if (
      windows &&
      !worktreeWorker &&
      (index === 0 ||
        (windows === 'native-git-bash' &&
          (index === 2 || index === 3 || (index === 4 && item.path === compatibility))))
    )
      return false;
    if (
      index === 1 &&
      workerExecutable &&
      !worktreeWorker &&
      item.path.toLowerCase() === workerExecutable.toLowerCase()
    )
      return false;
    return index < 2 || index >= 2 + powerShellAssetCount;
  });
}

/** Read-only verification of trusted supervision assets; does not create a Job or process. */
export async function inspectShellAssets(
  options: ShellConfigurationOptions,
  signal?: AbortSignal,
  capturedLaunchIdentities?: readonly LaunchIdentity[],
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
    ([path, executable], signal, index) => {
      if (index === 1 && options.platform === 'win32')
        return shellWorkerExecutableAsset(path, signal);
      if (
        capturedLaunchIdentities &&
        powerShell &&
        index >= 2 &&
        index < 2 + powerShellAssets.length
      )
        return asset(path, executable, signal, capturedLaunchIdentities);
      if (
        capturedLaunchIdentities &&
        options.windows?.kind === 'native-git-bash' &&
        (index === 2 || index === 3)
      )
        return asset(path, executable, signal, capturedLaunchIdentities);
      return asset(path, executable, signal);
    },
    signal,
  );
  if (powerShellAssets.some((identity, index) => assets[2 + index]?.digest !== identity.digest))
    throw new AgentError('shell_asset_changed');
  return assets;
}
export function assertShellConfiguration(options: ShellConfigurationOptions) {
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
    options.windows?.kind === 'native-git-bash' &&
    options.shellExecutable !== options.windows.fullShellExecutable
  )
    throw new AgentError('shell_asset_unavailable');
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
let currentHostExecutable: Promise<ShellAsset> | undefined;

export async function shellWorkerExecutableAsset(path: string, signal?: AbortSignal) {
  signal?.throwIfAborted();
  if (process.platform !== 'win32' || path.toLowerCase() !== process.execPath.toLowerCase())
    return asset(path, true, signal);
  // This process owns a single initial binding. Launches of the worker still
  // require fresh verification through their existing dispatch checks.
  currentHostExecutable ??= asset(process.execPath, true).catch((error) => {
    currentHostExecutable = undefined;
    throw error;
  });
  const binding = await currentHostExecutable;
  signal?.throwIfAborted();
  return binding;
}

export async function asset(
  path: string,
  executable: boolean,
  signal?: AbortSignal,
  identities?: readonly LaunchIdentity[],
) {
  signal?.throwIfAborted();
  if (!isAbsolute(path)) throw new AgentError('shell_asset_unavailable');
  const selected = await realpath(path);
  const stat = await lstat(selected, { bigint: true });
  if (!stat.isFile() || stat.size > 256n * 1024n * 1024n)
    throw new AgentError('shell_asset_unavailable');
  if (executable) await access(selected, constants.X_OK);
  if (identities) {
    signal?.throwIfAborted();
    const fact = identities.find(({ canonical }) => canonical === selected);
    if (
      !fact?.digest ||
      fact.device !== String(stat.dev) ||
      fact.inode !== String(stat.ino) ||
      fact.mode !== String(stat.mode)
    )
      throw new AgentError('shell_asset_changed');
    return { path: selected, digest: fact.digest };
  }
  const fact = await launchIdentityAsync(path, true, signal);
  if (fact.canonical !== selected) throw new AgentError('shell_asset_unavailable');
  return { path: selected, digest: fact.digest! };
}
