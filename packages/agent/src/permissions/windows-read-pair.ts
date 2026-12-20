import { type JobContext, type JobDefinition, type JobHandle, JobStartError } from '../extensions';
import type { ReadLaunch } from './workspace-shell-read';

// One logical Shell Job, two sequential, independently confined invocations.
// Only the host's literal read planner can supply a pair. Never run its source as a fallback.
export function windowsReadPair<T extends ReadLaunch>(
  job: JobDefinition,
  plan: T,
  bindings: Map<string, T>,
): JobDefinition {
  const pair = plan.pair!;
  let active: JobHandle | undefined;
  let pending: Promise<JobHandle> | undefined;
  let cancelled = false;
  let context: JobContext;
  async function startPart(second: boolean) {
    const command = second ? pair.search : pair.status;
    bindings.set(context.executionId, {
      ...plan,
      command,
      usesRipgrep: second,
      git: second ? undefined : plan.git,
      continuation: second,
    });
    try {
      active = await job.start({ command }, context);
      return active;
    } catch (error) {
      if (error instanceof JobStartError && error.handle) active = error.handle;
      throw error;
    } finally {
      bindings.delete(context.executionId);
    }
  }
  return {
    ...job,
    start(_input, ctx) {
      context = ctx;
      return startPart(false);
    },
    async *observe(handle) {
      for await (const event of job.observe(handle)) {
        if (event.type !== 'terminal') {
          yield event;
          continue;
        }
        const { outcome, details } = event.result;
        const ordinary =
          event.supervision === 'ended' &&
          details &&
          typeof details === 'object' &&
          !Array.isArray(details) &&
          details.cleanupConfirmed === true &&
          typeof details.executionCwd === 'string' &&
          typeof details.exitCode === 'number' &&
          (outcome === 'succeeded' || outcome === 'failed');
        if (!ordinary || (pair.operator === '&&' && outcome !== 'succeeded')) {
          yield event;
          return;
        }
        await job.dispose(handle);
        active = undefined;
        if (cancelled || context.signal.aborted) {
          yield {
            type: 'terminal',
            supervision: 'ended',
            result: { outcome: 'cancelled', content: 'cancelled' },
          };
          return;
        }
        let next: JobHandle;
        try {
          pending = startPart(true);
          next = await pending;
        } catch (error) {
          if (error instanceof JobStartError && error.handle) {
            yield* job.observe(error.handle);
            return;
          }
          if (!(error instanceof JobStartError)) throw error;
          yield {
            type: 'terminal',
            supervision: 'ended',
            result: {
              outcome: context.signal.aborted ? 'cancelled' : 'failed',
              content: error.message,
            },
          };
          return;
        } finally {
          pending = undefined;
        }
        yield* job.observe(next);
        return;
      }
    },
    async cancel() {
      cancelled = true;
      if (pending) await pending.catch(() => {});
      return active ? job.cancel(active) : { status: 'stopped' };
    },
    async dispose() {
      if (active) await job.dispose(active);
    },
  };
}
