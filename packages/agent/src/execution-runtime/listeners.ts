import { execFile } from 'node:child_process';
import type { JobContext, JobHandle } from '../extensions';
import { decodeMacosShellProcessEvidence } from '../jobs/shell-process-evidence';
import { ownedProcessKernelState } from '../platform/process/owned-process-observation';
import { windowsListeners } from './windows-listeners';

export type Listener = { pid: number; address: string; port: number };
// On demand only. A URL printed by a child cannot register a service or
// substitute another process. Observation is never an authorization grant.
export async function processListeners(
  handle: JobHandle,
  context: JobContext,
): Promise<Listener[] | undefined> {
  if (process.platform === 'win32' && !context.signal.aborted) {
    try {
      return windowsListeners(handle);
    } catch {
      return undefined;
    }
  }
  const ref = handle.reference;
  if (
    process.platform !== 'darwin' ||
    !ref ||
    typeof ref !== 'object' ||
    Array.isArray(ref) ||
    typeof ref.nonce !== 'string'
  )
    return;
  const { sessionId, executionId, signal } = context;
  const proof = decodeMacosShellProcessEvidence(
    ref.ownedProcesses,
    { sessionId, executionId, nonce: ref.nonce },
    process.pid,
  );
  const root = proof?.root.identity;
  if (
    !root ||
    root.pid !== ref.processGroupId ||
    signal.aborted ||
    ownedProcessKernelState(root) !== 'alive'
  )
    return;
  const found = await new Promise<Listener[] | undefined>((resolve) => {
    execFile(
      '/usr/sbin/lsof',
      ['-nP', '-a', '-g' + root.pid, '-iTCP', '-sTCP:LISTEN', '-Fpn'],
      {
        signal,
        timeout: 2000,
        maxBuffer: 128 * 1024,
        encoding: 'utf8',
        env: { PATH: '/usr/bin:/bin', LC_ALL: 'C' },
      },
      (error, stdout, stderr) => {
        if (error) {
          resolve(error.code === 1 && !stderr && !stdout ? [] : undefined);
          return;
        }
        let pid = 0;
        const entries: Listener[] = [];
        for (const line of stdout.split('\n')) {
          if (line.startsWith('p')) pid = Number(line.slice(1));
          const match = /^n(.+):(\d+)$/.exec(line);
          if (match && Number.isSafeInteger(pid) && pid > 1)
            entries.push({ pid, address: match[1]!, port: Number(match[2]) });
        }
        resolve(entries);
      },
    );
  });
  if (signal.aborted || ownedProcessKernelState(root) !== 'alive') return;
  return found;
}
