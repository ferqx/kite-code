import type { JobDefinition, JobEvent, JobHandle } from '../extensions';

// A finite operation owns exactly one completion. Observation and cancellation
// join the same operation, including any in-flight publication or cleanup.
export function shellCompletion(
  job: JobDefinition,
  owners: WeakMap<JobHandle, JobDefinition>,
  handle: JobHandle,
  completion: JobEvent[] | Promise<JobEvent[]>,
  stop?: AbortController,
) {
  owners.set(handle, {
    ...job,
    async *observe() {
      yield* await completion;
    },
    async cancel() {
      stop?.abort();
      const events = await completion;
      return {
        status: events.some((event) => event.type === 'terminal' && event.supervision === 'unknown')
          ? 'unknown'
          : stop
            ? 'stopped'
            : 'already_finished',
      };
    },
    async dispose() {
      stop?.abort();
      await completion;
    },
  });
  return handle;
}
