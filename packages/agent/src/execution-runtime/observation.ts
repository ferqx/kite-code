import type { OperationRef, Operations } from '../extensions';
import { AgentError } from '../storage/types';

// A transport timeout is only a chance to recheck the original Job. No new
// process, output cursor, model request or timer survives an observation.
export const observationSliceMs = 30_000;

export async function observeShell(
  wait: Operations['waitAny'],
  ref: OperationRef,
  signal: AbortSignal,
  budgetMs = Infinity,
  deadlineAt = Infinity,
  listening?: () => Promise<boolean>,
) {
  let interval = listening ? 1000 : observationSliceMs;
  for (;;) {
    signal.throwIfAborted();
    const start = Date.now();
    const timeoutMs = Math.max(0, Math.min(budgetMs, interval, deadlineAt - start));
    const { reason, executions } = await wait([ref], { timeoutMs, signal });
    signal.throwIfAborted();
    const execution = executions[0];
    if (!execution) throw new AgentError('shell_unverifiable');
    // The initial Job approval can suspend a launch budget. The Run deadline
    // still applies, including when the host cuts the current slice short.
    budgetMs -= timeoutMs;
    const now = Date.now();
    if (reason !== 'timeout' || budgetMs <= 0 || now >= deadlineAt || now - start < timeoutMs)
      return execution;
    if (listening) {
      if (await listening()) return execution;
      interval = Math.min(interval * 2, observationSliceMs);
    }
  }
}
