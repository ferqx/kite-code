import { execFileSync } from 'node:child_process';
import {
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join } from 'node:path';

const marker = '.kite-job-owner';

export function markTestHome(home: string) {
  const { dev, ino } = lstatSync(home);
  writeFileSync(join(home, marker), JSON.stringify({ dev, ino, pid: process.pid }), {
    flag: 'wx',
    mode: 0o600,
  });
}

// Only known, reproducible build outputs. Keep the surrounding failure evidence,
// including profiles, journals, screenshots, workspaces and installation metadata.
function outputs(root: string): string[] {
  const name = basename(root);
  if (!/^kite-[a-z0-9-]+-[A-Za-z0-9]{6}$/u.test(name) || existsSync(join(root, '.git'))) return [];
  const paths: string[] = [];
  if (/^kite-(tui-|sdk-file-recovery-|native-restored-|formal-terminal-)/u.test(name)) {
    for (const sub of [
      'candidate',
      'build/candidate',
      'artifacts/candidate',
      'terminal-build',
      'dist/unified-terminal',
    ]) {
      const path = join(root, sub);
      // A cold build may time out after staging the workspace but before writing the manifest.
      if (
        existsSync(join(path, 'terminal-manifest.json')) ||
        (existsSync(join(path, 'node_modules/@kite-ai/agent')) &&
          existsSync(join(path, 'node_modules/@kite-ai/trajectory')))
      )
        paths.push(path);
    }
  }
  if (/^kite-(native-|cli-registration-live-|profile-mcp-restore-)/u.test(name)) {
    for (const sub of ['installed', 'native', 'standalone']) {
      const path = join(root, sub);
      if (
        ['native', 'terminal'].some((kind) => existsSync(join(path, `.kite-${kind}-install.json`)))
      ) {
        paths.push(join(path, 'releases'));
      }
    }
  }
  if (
    /^kite-(native-|sidebar-browser-)/u.test(name) &&
    existsSync(join(root, 'electron-runtime/Electron.app'))
  ) {
    paths.push(join(root, 'electron-runtime'));
  }
  if (/^kite-(session-anomalies|native-browser-background|native-electron)-/u.test(name)) {
    const services = join(root, 'services');
    if (existsSync(services) && realpathSync.native(services) === services) {
      for (const id of readdirSync(services)) {
        const path = join(services, id);
        if (
          /^[0-9a-f]{32}$/u.test(id) &&
          existsSync(join(path, 'main.js')) &&
          existsSync(join(path, 'service.js'))
        )
          paths.push(path);
      }
    }
  }
  if (/^kite-(tui-|client-recovery-)/u.test(name)) {
    for (const sub of ['artifact', 'service-artifact']) {
      const path = join(root, sub);
      if (existsSync(join(path, 'daemon-host-child.js')) && existsSync(join(path, 'node_modules')))
        paths.push(path);
    }
  }
  return paths;
}

function idle(home: string) {
  const options = { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 } as const;
  const commands = execFileSync('/bin/ps', ['-axo', 'pid=,command='], options);
  if (
    commands
      .split('\n')
      .some((line) => Number.parseInt(line, 10) !== process.pid && line.includes(home))
  )
    return false;
  const files = execFileSync(
    '/usr/sbin/lsof',
    ['-nP', '-u', String(process.getuid!()), '-Fn'],
    options,
  );
  return !files.includes(home);
}

export function trimFailedTestHome(home: string) {
  if (
    process.platform !== 'darwin' ||
    dirname(home) !== realpathSync.native('/tmp') ||
    !/^kite-job-[A-Za-z0-9]{6}$/u.test(basename(home)) ||
    realpathSync.native(home) !== home
  ) {
    throw Error('invalid test home');
  }
  const stat = lstatSync(home);
  const owner = JSON.parse(readFileSync(join(home, marker), 'utf8'));
  if (
    stat.uid !== process.getuid!() ||
    (stat.mode & 0o077) !== 0 ||
    !Number.isSafeInteger(owner.pid) ||
    owner.pid < 1 ||
    stat.dev !== owner.dev ||
    stat.ino !== owner.ino
  )
    throw Error('test home changed');
  if (owner.pid !== process.pid) {
    try {
      process.kill(owner.pid, 0);
      throw Error('test runner still active');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
    }
  }
  const tmp = join(home, 'tmp');
  if (realpathSync.native(tmp) !== tmp) throw Error('temporary directory changed');
  const targets = readdirSync(tmp, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .flatMap((entry) => outputs(join(tmp, entry.name)));
  const cache = join(home, 'Library/Caches/bun/@t@');
  if (existsSync(cache)) targets.push(cache);
  if (!targets.length) return;
  if (!idle(home)) throw Error('test processes still active');
  for (const path of targets) {
    if (existsSync(path) && realpathSync.native(path) === path && !existsSync(join(path, '.git'))) {
      rmSync(path, { recursive: true });
    }
  }
}

export function retainTestEvidence(home: string) {
  console.error('[test] retained evidence:', home);
  try {
    trimFailedTestHome(home);
  } catch (error) {
    console.error('[test] retained scratch:', error instanceof Error ? error.message : error);
  }
}

if (import.meta.main) trimFailedTestHome(process.argv[2] ?? '');
