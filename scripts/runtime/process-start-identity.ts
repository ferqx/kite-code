import { spawnSync } from 'node:child_process';

/** Read a comparable OS process-start identity for safe PID reuse detection. */
export function readOsProcessStartIdentity(pid: number): string | undefined {
  if (!Number.isInteger(pid) || pid <= 0) return undefined;
  if (process.platform === 'darwin') {
    const result = spawnSync('ps', ['-o', 'lstart=', '-p', String(pid)], {
      encoding: 'utf8',
      timeout: 1_000,
      killSignal: 'SIGKILL',
    });
    const started = result.status === 0 ? result.stdout.trim() : '';
    return started ? `darwin:ps:${started}` : undefined;
  }
  return undefined;
}
