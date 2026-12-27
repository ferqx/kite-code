import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { buildShellSupervisor } from './build-shell-supervisor';
import { buildWindowsStartupWorktreeGuardian } from './build-windows-startup-worktree-guardian';
import { prepareShellTools } from './prepare-shell-tools';
import { minimumWindowsVersion } from './windows-baseline';

const outdir = process.argv[2] ?? 'dist';
const desktop = process.argv.includes('--desktop');
const destination = resolve(outdir, 'platform/process');
mkdirSync(destination, { recursive: true });
await buildShellSupervisor(outdir, desktop);
if (process.platform === 'win32') await buildWindowsStartupWorktreeGuardian(outdir, desktop);
await prepareShellTools(resolve(destination, 'tools'));

if (process.platform === 'win32') {
  if (process.arch !== 'x64') throw Error('windows_shell_arch_unsupported');
  const root = resolve(import.meta.dir, '../../../..');
  const compiled = Bun.spawnSync(
    [process.execPath, 'run', resolve(root, 'scripts/release/build-windows-runner.ts')],
    { cwd: root, stdout: 'inherit', stderr: 'inherit' },
  );
  if (compiled.exitCode !== 0) throw Error('windows_shell_runner_build_failed');
  const output = resolve(destination, 'windows-shell');
  mkdirSync(output, { recursive: true });
  const files: Record<string, string> = {};
  const runner = resolve(
    root,
    'native/windows-sandbox-runner/target/release/kite-windows-runner.exe',
  );
  for (const [name, source] of [
    ['kite-windows-runner.exe', runner],
    ['Install Kite Sandbox Server.exe', runner],
    ['Uninstall Kite Sandbox Server.exe', runner],
    ['ktipc.dll', resolve(root, 'native/windows-msys-compat/target/release/ktipc.dll')],
  ] as const) {
    const target = resolve(output, name);
    copyFileSync(source, target);
    if (source === runner) {
      const { brandWindowsExecutable } = await import(
        '../../../../scripts/release/windows-executable-icon'
      );
      brandWindowsExecutable(target, name === 'kite-windows-runner.exe' ? 'runner' : 'guard');
    }
    files[name] = createHash('sha256').update(readFileSync(target)).digest('hex');
  }
  writeFileSync(
    resolve(output, 'manifest.json'),
    `${JSON.stringify({ protocol: 7, runtime: 'windows-restricted-token', minimumWindowsVersion, files }, null, 2)}\n`,
  );
}
