import type { ChildProcess } from 'node:child_process';

type ExitReceipt = { code: number | null; signal: string | null; reaped: true };
// A closed pipe alone never proves process exit. The native adapter still
// verifies its process tree and OS identity before declaring a confirmed stop.
export function superviseProcess(
  child: ChildProcess,
  closed: (exit: ExitReceipt | null, closeCode: number | null) => void,
  cancellation?: { signal?: AbortSignal; stop: () => void },
) {
  let exit: ExitReceipt | null = null;
  const reap = (code: number | null, signal: string | null) => {
    exit = { code, signal, reaped: true };
  };
  child.once('exit', reap);
  child.once('close', (code) => {
    child.removeListener('exit', reap);
    if (cancellation) cancellation.signal?.removeEventListener('abort', cancellation.stop);
    closed(exit, code);
  });
  if (cancellation) {
    const { signal, stop } = cancellation;
    if (signal?.aborted) stop();
    else signal?.addEventListener('abort', stop, { once: true });
  }
}

// For directly owned stdio children only. A guardian uses its own stop protocol.
export async function stopStdioChild(child: ChildProcess, graceMs: number) {
  const alive = () => child.exitCode === null && child.signalCode === null;
  if (!alive()) return;
  const closed = new Promise<void>((resolve) => child.once('close', resolve));
  child.stdin?.end();
  child.kill('SIGTERM');
  const timer = setTimeout(() => {
    if (alive()) child.kill('SIGKILL');
  }, graceMs);
  try {
    await closed;
  } finally {
    clearTimeout(timer);
  }
}
