import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execute = promisify(execFile);

// Query the same packaged helper as desktop jobs, never the renderer or a PATH lookup.
export async function macComputerAccess(program?: string): Promise<boolean> {
  if (!program) return false;
  try {
    const { stdout } = await execute(program, ['status'], {
      timeout: 3000,
      killSignal: 'SIGKILL',
      maxBuffer: 65536,
      env: { PATH: '/usr/bin:/bin', HOME: process.env.HOME, LANG: 'en_US.UTF-8' },
    });
    const result = JSON.parse(stdout);
    return (
      result?.ok === true &&
      result.command === 'status' &&
      result.data?.permissions?.accessibility?.state === 'granted'
    );
  } catch {
    return false;
  }
}

export async function effectiveDisabledSkills(
  configured: ReadonlySet<string>,
  check?: () => Promise<boolean>,
) {
  if (!check || configured.has('computer-use')) return configured;
  try {
    if (await check()) return configured;
  } catch {
    // An unavailable permission check cannot authorize computer use.
  }
  return new Set(configured).add('computer-use');
}

// Only a user-initiated action may call this. Never start the guide for other permissions.
export async function showMacComputerGuide(
  program: string,
  run = async (args: string[]) => {
    const { stdout } = await execute(program, args, {
      timeout: 5000,
      killSignal: 'SIGKILL',
      maxBuffer: 65536,
      env: { PATH: '/usr/bin:/bin', HOME: process.env.HOME, LANG: 'en_US.UTF-8' },
    });
    return JSON.parse(stdout);
  },
): Promise<boolean> {
  const status = await run(['status']);
  if (
    status?.ok !== true ||
    status.command !== 'status' ||
    status.data?.permissions?.accessibility?.state !== 'denied'
  )
    return false;
  const result = await run(['permissions', '--guide']);
  return (
    result?.ok === true &&
    result.command === 'permissions' &&
    (result.data?.guide === 'started' || result.data?.guide === 'already_running')
  );
}
