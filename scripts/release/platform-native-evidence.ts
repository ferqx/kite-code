import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';

// Only the process contracts exercised on this target are in scope. The
// separate guard-disconnect test needs a disposable Windows service.
export const nativeCases = [
  'native_runtime_access',
  'independent_grants_do_not_cross',
  'isolated_loopback_communication',
  'cancelled_preparation_and_failed_launch_do_not_poison_new_grants',
  'bounded_bidirectional_streams',
] as const;

export function measureNativeContracts() {
  const cwd = resolve(import.meta.dir, '../..');
  const head = spawnSync('git', ['rev-parse', 'HEAD'], { cwd, encoding: 'utf8' });
  const status = spawnSync('git', ['status', '--porcelain'], { cwd, encoding: 'utf8' });
  const commit = head.status === 0 ? head.stdout.trim() : null;
  const dirty = status.status !== 0 || !!status.stdout.trim();
  const result = spawnSync(
    'cargo',
    [
      'test',
      '--locked',
      '--features',
      'native-test',
      '--test',
      'process',
      '--',
      '--format',
      'pretty',
      '--color',
      'never',
      ...nativeCases,
    ],
    {
      cwd: resolve(import.meta.dir, '../../native/process-sandbox'),
      encoding: 'utf8',
      timeout: 180_000,
    },
  );
  const passed = Array.from(
    (result.stdout ?? '').matchAll(/^test (\w+) \.\.\. ok\r?$/gm),
    (m) => m[1],
  ).sort();
  if (result.status !== 0) {
    console.error(
      result.error?.message ?? result.stderr?.slice(-1500),
      result.stdout?.slice(-1500),
    );
  }
  return { commit, dirty, exitCode: result.status, passed };
}
