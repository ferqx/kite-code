import { basename, dirname, isAbsolute } from 'node:path';
import { type PairedServiceChild, spawnPairedProcess } from '@kite-ai/service/paired';
import { windowsTerminalRuntimeArguments } from '@kite-ai/service/runtime-assets';

/** Trusted main-only adapter; launchPairedService remains the single protocol/lifecycle owner. */
export function spawnNodePairedChild(
  command: readonly string[],
  options: { env: Readonly<Record<string, string>> },
): PairedServiceChild {
  const fixedWindowsArguments =
    process.platform === 'win32' && command.length === 6 && basename(command[0]!) === 'bun.exe'
      ? windowsTerminalRuntimeArguments(dirname(dirname(command[0]!)))
      : undefined;
  if (
    ![2, 6].includes(command.length) ||
    !isAbsolute(command[0]!) ||
    !isAbsolute(command.at(-1)!) ||
    (command.length !== 2 &&
      (!fixedWindowsArguments ||
        fixedWindowsArguments.some((value, index) => command[index + 1] !== value)))
  )
    throw Error('invalid_paired_command');
  return spawnPairedProcess(command, options);
}
