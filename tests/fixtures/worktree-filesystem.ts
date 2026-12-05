import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs';
import { join, parse } from 'node:path';
import { fileURLToPath } from 'node:url';
import { privateDirectory } from './test-filesystem';

/** Worktree fixtures must survive OS temporary cleanup; protected or failed trees stay intact. */
export function persistentWorktreeDirectory(prefix: string): string {
  const root = fileURLToPath(new URL('../../dist/acceptance/worktree-fixtures/', import.meta.url));
  mkdirSync(root, { recursive: true, mode: 0o700 });
  return realpathSync.native(mkdtempSync(join(root, prefix)));
}

/** Supply an owned home before the child resolves its default worktree path. */
export function worktreeFixtureHome(root: string) {
  const home = join(root, 'home');
  privateDirectory(home);
  if (process.platform !== 'win32') return { home, env: { ...process.env, HOME: home } };

  // Windows treats environment names case-insensitively.
  const env = Object.fromEntries(
    Object.entries(process.env).map(([key, value]) => [key.toUpperCase(), value]),
  );
  const roaming = join(home, 'AppData', 'Roaming');
  const local = join(home, 'AppData', 'Local');
  const temporary = join(local, 'Temp');
  privateDirectory(roaming);
  privateDirectory(temporary);
  const drive = parse(home).root.slice(0, 2);
  Object.assign(env, {
    HOME: home,
    USERPROFILE: home,
    HOMEDRIVE: drive,
    HOMEPATH: home.slice(drive.length),
    APPDATA: roaming,
    LOCALAPPDATA: local,
    TEMP: temporary,
    TMP: temporary,
  });
  return { home, env };
}

export function worktreeFixtureGitEnvironment(home: string) {
  const env =
    process.platform === 'win32'
      ? Object.fromEntries(
          Object.entries(process.env).filter(
            (entry): entry is [string, string] =>
              typeof entry[1] === 'string' &&
              [
                'SYSTEMROOT',
                'WINDIR',
                'COMSPEC',
                'USERPROFILE',
                'HOMEDRIVE',
                'HOMEPATH',
                'LOCALAPPDATA',
                'TEMP',
                'TMP',
                'PATH',
              ].includes(entry[0].toUpperCase()),
          ),
        )
      : { PATH: '/usr/bin:/bin' };
  return { ...env, HOME: home };
}
