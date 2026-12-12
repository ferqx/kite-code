import { spawn } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { join } from 'node:path';

const cleared = [
  'NODE_PATH',
  'NODE_OPTIONS',
  'NODE_COMPILE_CACHE',
  'NODE_V8_COVERAGE',
  'NODE_REDIRECT_WARNINGS',
  'BUN_OPTIONS',
  'BUN_BE_BUN',
  'ELECTRON_RUN_AS_NODE',
  'KITE_BOOTSTRAP_CWD',
];

export function windowsVerifierEnvironment(): boolean {
  const electron = !!process.versions.electron && !process.versions.bun;
  for (const key of cleared) {
    if (electron && (key === 'ELECTRON_RUN_AS_NODE' || key === 'KITE_BOOTSTRAP_CWD')) continue;
    if (process.env[key] !== undefined) throw Error('windows_frontdoor_environment');
  }
  if (electron) {
    const cwd = process.env.KITE_BOOTSTRAP_CWD;
    if (process.env.ELECTRON_RUN_AS_NODE !== '1' || !cwd)
      throw Error('windows_frontdoor_environment');
    process.chdir(cwd);
    delete process.env.KITE_BOOTSTRAP_CWD;
  }
  return electron;
}

export function verifyWindowsNodeBootstrap(prefix: string, candidateId: string, verifier: string) {
  if (
    !process.argv[1] ||
    realpathSync.native(process.argv[1]) !== join(prefix, 'bin', verifier) ||
    realpathSync.native(process.execPath) !==
      join(prefix, 'releases', candidateId, 'electron', 'electron.exe')
  )
    throw Error('windows_frontdoor_bootstrap_invalid');
}

export function spawnWindowsVerifierChild(command: readonly string[], env: NodeJS.ProcessEnv) {
  const child = spawn(command[0]!, command.slice(1), { cwd: process.cwd(), env, stdio: 'inherit' });
  const exited = new Promise<number>((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code) => resolve(code ?? 1));
  });
  void exited.catch(() => {});
  if (!child.pid) throw Error('windows_frontdoor_spawn_failed');
  return {
    pid: child.pid,
    exited,
    get exitCode() {
      return child.exitCode;
    },
  };
}

export function windowsVerifierChildEnvironment(electron = false): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const key of cleared) delete env[key];
  if (electron) env.ELECTRON_RUN_AS_NODE = '1';
  return env;
}
