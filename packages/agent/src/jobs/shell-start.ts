import { channel } from 'node:diagnostics_channel';
import { JobStartError } from '../extensions';
import { AgentError } from '../storage/types';

const failures = channel('kite.shell.start.failure');

export function startCode(stage: string, cause: unknown) {
  // Only system codes cross the job boundary. The original exception stays local.
  failures.publish({ stage, cause });
  const code = (cause as NodeJS.ErrnoException | null)?.code;
  return `shell_${stage}_${typeof code === 'string' && /^E[A-Z0-9_]{1,40}$/.test(code) ? code.toLowerCase() : 'failed'}`;
}

export function startPhase<T>(stage: string, run: () => T): T {
  try {
    return run();
  } catch (cause) {
    if (cause instanceof JobStartError || cause instanceof AgentError) throw cause;
    const fallback = startCode(stage, cause);
    const code =
      cause instanceof Error && /^[a-z][a-z0-9_]{1,80}$/.test(cause.message)
        ? cause.message
        : fallback;
    throw new AgentError(code, code, false, { cause });
  }
}

// Only synchronous spawn failures qualify. Never replay a child after a handle exists.
export function spawnSupervisor<T>(launch: () => T, signal: AbortSignal): T {
  try {
    return launch();
  } catch (cause) {
    const { code, syscall } = (cause ?? {}) as NodeJS.ErrnoException;
    if (syscall?.split(' ')[0] !== 'spawn' || (code !== 'EAGAIN' && code !== 'EINTR')) throw cause;
    startCode('spawn', cause);
    signal.throwIfAborted();
    return launch();
  }
}
