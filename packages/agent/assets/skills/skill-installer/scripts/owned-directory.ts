import { execFileSync } from 'node:child_process';
import { type BigIntStats, lstatSync, renameSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// The packaged CLI runs as main.mjs beside the verified native launcher.
// No helper is resolved from the project, PATH, or a caller-supplied executable.
export function moveOwnedDirectory(source: string, target: string, expected: BigIntStats) {
  if (process.platform === 'win32' && import.meta.url.endsWith('/main.mjs')) {
    const launcher = join(dirname(fileURLToPath(import.meta.url)), 'kite-skill-cli.exe');
    try {
      execFileSync(
        launcher,
        ['--move-owned-directory', source, target, String(expected.dev), String(expected.ino)],
        {
          windowsHide: true,
          stdio: 'ignore',
          timeout: 15000,
        },
      );
    } catch {
      throw Error('directory_move_unconfirmed');
    }
  } else {
    const current = lstatSync(source, { bigint: true });
    if (
      !current.isDirectory() ||
      current.dev !== expected.dev ||
      current.ino !== expected.ino ||
      lstatSync(target, { throwIfNoEntry: false })
    )
      throw Error('directory_changed');
    // Fallback targets are always inside a fresh private directory.
    renameSync(source, target);
  }
}
