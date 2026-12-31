import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { join, win32 } from 'node:path';
import {
  officeCliEnvironment,
  packagedOfficeCliRelease,
  verifyOfficeCliAsset,
} from '@kite-ai/office/officecli';
import { launchIdentity } from './launch-identity';
import { packagedToolDirectory } from './ripgrep';

/** Source-only hosts have no packaged executable. Only an admitted package adds the tool. */
export function bundledOfficeCliBinding(): { path: string; digest: string } | undefined {
  const directory = packagedToolDirectory();
  if (!directory) return;
  const expected = packagedOfficeCliRelease();
  if (!expected) return;
  const manifest = JSON.parse(readFileSync(join(directory, 'manifest.json'), 'utf8'));
  const executable = join(directory, expected.executable);
  const digest = verifyOfficeCliAsset(
    manifest,
    expected,
    lstatSync(executable),
    () => launchIdentity(executable, true).digest,
  );
  return { path: realpathSync.native(executable), digest };
}

export function bundledOfficeCliAsset(): string | undefined {
  return bundledOfficeCliBinding()?.path;
}

/** A typed host-only adapter input, never accepted from a shell tool argument. */
export type BundledOfficeCliInvocation = {
  readonly path: string;
  readonly digest: string;
  readonly argv: readonly string[];
};

export function windowsBundledOfficeLaunch(
  input: BundledOfficeCliInvocation,
  shell: 'powershell' | 'bash',
  temp: string,
  systemDirectory: string,
  bashDirectory?: string,
) {
  const home = {
    HOME: temp,
    USERPROFILE: temp,
    APPDATA: temp,
    LOCALAPPDATA: temp,
    TEMP: temp,
    TMP: temp,
    TMPDIR: temp,
    DOTNET_CLI_HOME: temp,
    DOTNET_EnableDiagnostics: '0',
    HTTP_PROXY: 'http://127.0.0.1:9',
    HTTPS_PROXY: 'http://127.0.0.1:9',
    ALL_PROXY: 'http://127.0.0.1:9',
    NO_PROXY: 'localhost,127.0.0.1,::1',
    ...officeCliEnvironment,
  };
  const env = {
    ...home,
    SystemRoot: win32.dirname(systemDirectory),
    windir: win32.dirname(systemDirectory),
    PATH: [systemDirectory, ...(bashDirectory ? [bashDirectory] : [])].join(';'),
    ...(shell === 'bash'
      ? { MSYS2_ARG_CONV_EXCL: '*', MSYS2_ENV_CONV_EXCL: '*', TMPDIR: temp.replaceAll('\\', '/') }
      : {
          POWERSHELL_TELEMETRY_OPTOUT: '1',
          POWERSHELL_UPDATECHECK: 'Off',
        }),
  };
  const argv = [shell === 'bash' ? input.path.replaceAll('\\', '/') : input.path, ...input.argv];
  // Keep OfficeCLI attached to the native Job's inherited pipes. PowerShell's
  // call operator can classify a restricted executable as a document and return silently.
  const psString = (value: string) => `'${value.replaceAll("'", "''")}'`;
  const nativeArg = (value: string) =>
    `"${value.replace(/(\\*)"/gu, '$1$1\\"').replace(/\\+$/gu, '$&$&')}"`;
  const command =
    shell === 'bash'
      ? `exec ${argv.map((arg) => `'${arg.replaceAll("'", "'\\''")}'`).join(' ')}`
      : [
          "$ErrorActionPreference = 'Stop'",
          '$kiteOfficeStart = New-Object System.Diagnostics.ProcessStartInfo',
          `$kiteOfficeStart.FileName = ${psString(input.path)}`,
          `$kiteOfficeStart.Arguments = ${psString(input.argv.map(nativeArg).join(' '))}`,
          '$kiteOfficeStart.UseShellExecute = $false',
          '$kiteOfficeProcess = [System.Diagnostics.Process]::Start($kiteOfficeStart)',
          '$kiteOfficeProcess.WaitForExit()',
          'exit $kiteOfficeProcess.ExitCode',
        ].join('\n');
  return { command, env };
}
