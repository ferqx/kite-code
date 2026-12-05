import type { AgentRuntime } from '@kite-ai/agent';

type Watermark = Awaited<ReturnType<AgentRuntime['getMetadata']>>;

/** One durable watermark read wakes all local streams, including for writes by other processes. */
export function createEventWatermark(read: () => Promise<Watermark>, busy: () => boolean) {
  const waiters = new Map<(head?: Watermark) => void, (error: unknown) => void>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let reading = false;
  let urgent = false;
  let previous: Watermark | undefined;
  let interval = 25;

  function schedule() {
    if (reading || timer || !waiters.size) return;
    timer = setTimeout(
      async () => {
        timer = undefined;
        urgent = false;
        reading = true;
        const batch = [...waiters];
        try {
          const head = await read();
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
          reading = false;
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

  return { next, wake };
}
