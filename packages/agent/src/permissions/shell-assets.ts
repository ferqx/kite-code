import { constants } from 'node:fs';
import { access, lstat, realpath } from 'node:fs/promises';
import { dirname, isAbsolute, join } from 'node:path';
import { launchIdentityAsync, mapAssetVerification } from '../jobs/launch-identity';
import { powerShellLaunchIdentities } from '../jobs/windows-powershell';
import { AgentError } from '../storage/types';
import type { ShellConfigurationOptions } from './shell';

export type ShellAsset = Awaited<ReturnType<typeof asset>>;
/** Read-only verification of trusted supervision assets; does not create a Job or process. */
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
export async function asset(path: string, executable: boolean, signal?: AbortSignal) {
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
