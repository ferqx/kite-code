import type { AgentRuntime } from '@kite-ai/agent';

type Watermark = Pick<
  Awaited<ReturnType<AgentRuntime['getMetadata']>>,
  'storeId' | 'lastChangeCursor' | 'replayFloor'
> & { events?: Awaited<ReturnType<AgentRuntime['getChanges']>>['events'] };

/** One durable watermark read wakes all local streams, including for writes by other processes. */
export function createEventWatermark(
  read: (signal: AbortSignal) => Promise<Watermark>,
  busy: () => boolean,
) {
  const waiters = new Map<(head?: Watermark) => void, (error: unknown) => void>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let reading: AbortController | undefined;
  let urgent = false;
  let previous: Watermark | undefined;
  let interval = 25;

  function schedule() {
    if (reading || timer || !waiters.size) return;
    timer = setTimeout(
      async () => {
        timer = undefined;
        urgent = false;
        const controller = new AbortController();
        reading = controller;
        const batch = [...waiters];
        try {
          const head = await read(controller.signal);
          if (controller.signal.aborted) return;
          interval =
            previous?.storeId === head.storeId &&
            previous.lastChangeCursor === head.lastChangeCursor &&
            !busy()
              ? Math.min(250, interval * 2)
              : 25;
          previous = head;
          for (const [finish] of batch) finish(head);
        } catch (error) {
          for (const [, fail] of batch) fail(error);
        } finally {
          reading = undefined;
          schedule();
        }
      },
      urgent ? 0 : interval,
    );
  }

  function next(signal: AbortSignal): Promise<Watermark | undefined> {
    if (signal.aborted) return Promise.resolve(undefined);
    return new Promise((resolve, reject) => {
      const cleanup = () => {
        waiters.delete(finish);
        signal.removeEventListener('abort', abort);
      };
      const finish = (head?: Watermark) => {
        cleanup();
        resolve(head);
      };
      const abort = () => {
        finish();
        if (!waiters.size) {
          clearTimeout(timer);
          timer = undefined;
          urgent = false;
          previous = undefined;
          interval = 25;
          reading?.abort();
        }
      };
      waiters.set(finish, (error) => {
        cleanup();
        reject(error);
      });
      signal.addEventListener('abort', abort, { once: true });
      schedule();
    });
  }

  function wake() {
    if (!waiters.size || urgent) return;
    urgent = true;
    interval = 25;
    clearTimeout(timer);
    timer = undefined;
    schedule();
  }

  function publish(head: Watermark) {
    if (!waiters.size) return;
    clearTimeout(timer);
    timer = undefined;
    urgent = false;
    reading?.abort();
    for (const finish of waiters.keys()) finish(head);
  }

  return { next, wake, publish };
}
