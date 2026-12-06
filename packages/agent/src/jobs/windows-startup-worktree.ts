import { spawn } from 'node:child_process';
import { dirname, isAbsolute, join } from 'node:path';
import { AgentError } from '../storage/types';
import { limits } from '../tools/git-worktree/protocol';
import type { StartupWorktreeGate } from '../tools/git-worktree/startup-gate';
import type { LaunchIdentity } from './launch-identity';

export const windowsStartupWorktreeGuardianFile = 'windows-startup-worktree-guardian.js';
export const windowsStartupWorktreeLaunchBytes = 192 * 1024;

// An internal diagnostic channel, independent of the Worker stdout protocol.
export const windowsStartupWorktreeGuardianExit = {
  invocation: 110,
  unelevatedToken: 111,
  identity: 112,
  scratch: 113,
  gate: 114,
  jobAdmission: 115,
  workerResult: 116,
  cleanup: 117,
  output: 118,
  elevatedToken: 119,
} as const;

export interface WindowsStartupWorktreeLaunch {
  executable: LaunchIdentity;
  worker: LaunchIdentity;
  argv: readonly string[];
  stateRoot: string;
  env: Record<string, string>;
  gate?: StartupWorktreeGate;
}

/** The control pipe stays open through the original Job's lifetime. Its EOF is cancellation. */
export async function runWindowsStartupWorktreeGuardian(
  guardian: string,
  runtimeArgs: readonly string[],
  launch: WindowsStartupWorktreeLaunch,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  if (!isAbsolute(guardian)) throw new AgentError('worktree_worker_unavailable');
  const body = `${JSON.stringify(launch)}\n`;
  if (Buffer.byteLength(body) > windowsStartupWorktreeLaunchBytes)
    throw new AgentError('inspection_limit');
  const child = spawn(launch.executable.canonical, [...runtimeArgs, guardian], {
    cwd: dirname(guardian),
    env: launch.env,
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });
  const stdout: Buffer[] = [];
  let stdoutBytes = 0;
  let failure: 'stdin' | 'stdout' | 'stderr' | 'overflow' | 'spawn' | undefined;
  let stdinClosed = false;
  const cancel = () => {
    if (stdinClosed) return;
    stdinClosed = true;
    child.stdin.end();
  };
  child.stdin.on('error', () => {
    failure ??= 'stdin';
    cancel();
  });
  child.stdout.on('data', (chunk: Buffer) => {
    stdoutBytes += chunk.length;
    if (stdoutBytes <= limits.frameBytes + 1) stdout.push(chunk);
    else {
      failure ??= 'overflow';
      cancel();
    }
  });
  child.stdout.on('error', () => {
    failure ??= 'stdout';
    cancel();
  });
  child.stderr.resume();
  child.stderr.on('error', () => {
    failure ??= 'stderr';
    cancel();
  });
  const terminal = new Promise<number | null>((resolve) => {
    child.once('error', () => {
      failure ??= 'spawn';
    });
    child.once('close', resolve);
  });
  signal.addEventListener('abort', cancel, { once: true });
  try {
    if (signal.aborted) cancel();
    else child.stdin.write(body);
    const exit = await terminal;
    signal.throwIfAborted();
    if (exit !== 0 || failure) {
      const phase = Object.entries(windowsStartupWorktreeGuardianExit).find(
        ([, code]) => code === exit,
      )?.[0];
      throw new AgentError('worktree_supervision_unavailable', undefined, false, {
        cause: new Error(
          `worktree_guardian phase=${phase ?? 'unknown'} transport=${failure ?? 'none'} exit=${exit ?? 'none'}`,
        ),
      });
    }
    return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(stdout));
  } finally {
    signal.removeEventListener('abort', cancel);
    cancel();
  }
}

export function windowsStartupWorktreeGuardianPath(workerDirectory: string) {
  return join(
    dirname(dirname(workerDirectory)),
    'platform',
    'process',
    windowsStartupWorktreeGuardianFile,
  );
}
