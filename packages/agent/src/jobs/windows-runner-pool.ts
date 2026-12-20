import { lstatSync } from 'node:fs';
import { availableParallelism, freemem } from 'node:os';
import { dirname } from 'node:path';
import {
  startWindowsOwnedChild,
  type WindowsOwnedChild,
  WindowsOwnedChildStartError,
} from '../platform/process/windows-owned-child';
export function runnerStamp(executable: string) {
  const stat = lstatSync(executable, { bigint: true });
  return [stat.dev, stat.ino, stat.ctimeNs, stat.size, stat.mtimeNs].join(':');
}
type VerifiedRunner = { executable: string; stamp: string; digest: string };

type Input = Parameters<typeof startWindowsOwnedChild>[0];
type Idle = { child: WindowsOwnedChild; env: Input['env'] };
const pools = new Map<string, ReturnType<typeof createRunnerPool>>();

function environment(stateRoot: string): Input['env'] {
  return Object.fromEntries(
    Object.entries({ ...process.env, KITE_WINDOWS_RESTRICTED_TOKEN_STATE_DIR: stateRoot }).filter(
      (e): e is [string, string] => typeof e[1] === 'string',
    ),
  );
}

// Capacity is for spare processes only. Busy jobs never own or wait for a permit.
export function spareBudget(cores: number, free: number, burst: number) {
  const base = Math.ceil(Math.cbrt(cores));
  const memory = Math.floor(free / (512 * 1024 * 1024));
  return Math.min(memory, Math.ceil(Math.sqrt(cores)), Math.max(base, burst));
}

export function createRunnerPool(
  { executable, stamp, digest }: VerifiedRunner,
  stateRoot: string,
  spawn = startWindowsOwnedChild,
) {
  const idle: Idle[] = [];
  const closing = new Set<Promise<void>>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let due = Infinity;
  let stopped = false,
    failure: unknown;
  let burst = 0,
    last = 0;
  function cleanup(work: Promise<void>) {
    closing.add(work);
    void work
      .catch((error) => {
        failure = error;
      })
      .finally(() => closing.delete(work));
  }
  function schedule(ms: number) {
    if (stopped || failure) return;
    const deadline = performance.now() + ms;
    // A steady stream of requests must not postpone an earlier refill.
    if (timer && deadline >= due) return;
    if (timer) clearTimeout(timer);
    due = deadline;
    timer = setTimeout(() => {
      timer = undefined;
      try {
        fill();
      } catch (error) {
        if (error instanceof WindowsOwnedChildStartError) cleanup(error.cleanup);
        // Retry on demand only, never in a tight respawn loop.
      }
    }, ms);
    timer.unref();
  }
  function fill() {
    if (stopped || failure) return;
    const target = spareBudget(
      availableParallelism(),
      freemem(),
      performance.now() - last < 30000 ? burst : 0,
    );
    while (idle.length > target) cleanup(idle.pop()!.child.close());
    if (idle.length >= target) {
      schedule(30000);
      return;
    }
    if (runnerStamp(executable) !== stamp) return;
    const env = environment(stateRoot);
    // The runner receives no request, workspace, token or user command until claimed.
    const child = spawn({
      executable,
      cwd: dirname(executable),
      argv: [],
      env,
      stdin: 'pipe',
      standby: true,
    });
    idle.push({ child, env });
    schedule(idle.length < target ? 80 : 30000);
  }
  schedule(0);
  return {
    take(path: string, expected: string | undefined, env: Input['env']) {
      if (stopped || failure || path !== executable || !expected) return;
      const now = performance.now();
      burst = now - last < 1000 ? burst + 1 : 1;
      last = now;
      schedule(150);
      if (expected !== digest) return;
      while (idle.length) {
        const entry = idle.shift()!;
        try {
          if (
            Object.keys(env).length === Object.keys(entry.env).length &&
            Object.keys(env).every((k) => entry.env[k] === env[k]) &&
            entry.child.claimStandby?.()
          )
            return entry.child;
        } catch {
          /* Discard a dead or unobservable process before sending any request. */
        }
        cleanup(entry.child.close());
      }
      return undefined;
    },
    async close() {
      stopped = true;
      if (timer) clearTimeout(timer);
      for (const { child } of idle.splice(0)) cleanup(child.close());
      await Promise.allSettled(closing);
      if (failure) throw failure;
    },
  };
}

export function startWindowsRunnerPool(runner: VerifiedRunner, stateRoot: string) {
  if (process.platform !== 'win32' || pools.has(stateRoot)) return async () => {};
  const pool = createRunnerPool(runner, stateRoot);
  pools.set(stateRoot, pool);
  return async () => {
    if (pools.get(stateRoot) === pool) pools.delete(stateRoot);
    await pool.close();
  };
}

export function acquireWindowsRunner(
  executable: string,
  stateRoot: string,
  cwd: string,
  expected?: string,
) {
  const env = environment(stateRoot);
  return (
    pools.get(stateRoot)?.take(executable, expected, env) ??
    startWindowsOwnedChild({ executable, argv: [], cwd, env, stdin: 'pipe' })
  );
}
