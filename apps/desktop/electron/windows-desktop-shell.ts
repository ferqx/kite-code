import { isAbsolute, join } from 'node:path';
import type { NativeProcessOwner } from './native-processes';

export const windowsDesktopUrlLimit = 2081;

export function windowsSystemDirectory(): string {
  const root = process.env.SystemRoot ?? '';
  if (!isAbsolute(root)) throw Error('windows_desktop_open_failed');
  return join(root, 'System32');
}

/** Hand a verified target to the existing Explorer desktop. Main owns only the helper. */
export async function openFromWindowsDesktop(
  processes: NativeProcessOwner,
  file: string,
  argumentsLine = '',
  directory = '',
): Promise<void> {
  // Check local paths before invoking Explorer. The COM call only confirms handoff.
  const command = [
    "$ErrorActionPreference = 'Stop'",
    '$target = $env:KITE_DESKTOP_OPEN_FILE',
    '$directory = [string]$env:KITE_DESKTOP_OPEN_DIRECTORY',
    "if ([IO.Path]::IsPathRooted($target) -and -not (Test-Path -LiteralPath $target)) { throw 'Windows desktop target unavailable' }",
    "if ($directory -and -not (Test-Path -LiteralPath $directory -PathType Container)) { throw 'Windows desktop working directory unavailable' }",
    '$shell = New-Object -ComObject Shell.Application',
    // SWC_DESKTOP selects the existing Explorer desktop by its unsigned window type.
    '$desktop = $shell.Windows().Item([uint32]8)',
    "if ($null -eq $desktop) { throw 'Windows desktop shell unavailable' }",
    "$desktop.Document.Application.ShellExecute($target, [string]$env:KITE_DESKTOP_OPEN_ARGS, $directory, 'open', 1)",
  ].join('; ');
  const running = processes.start(
    join(windowsSystemDirectory(), 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    ['-NoProfile', '-NonInteractive', '-Sta', '-Command', command],
    {
      stdio: 'ignore',
      windowsHide: true,
      env: {
        ...process.env,
        KITE_DESKTOP_OPEN_FILE: file,
        KITE_DESKTOP_OPEN_ARGS: argumentsLine,
        KITE_DESKTOP_OPEN_DIRECTORY: directory,
      },
    },
    {
      timeoutMs: 10_000,
      timeoutError: 'windows_desktop_open_timeout',
      launchError: 'windows_desktop_open_failed',
    },
  );
  if ((await running.result) !== 0) throw Error('windows_desktop_open_failed');
}
