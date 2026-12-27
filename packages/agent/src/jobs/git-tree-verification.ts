type Check = (offset: number, end: number, signal: AbortSignal) => Promise<void>;
interface Reader {
  check: Check;
  signal?: AbortSignal;
  remaining: number;
  resolve: () => void;
  reject: (error: unknown) => void;
}
export function createGitTreeVerifier() {
  const groups = new Map<string, Set<Reader>>();
  const width = 100;
  const joinWindowMs = 250;

  // A reader joins at the next unopened batch and wraps around to cover the
  // entire tree. Neither finished nor in-flight bytes count for late arrivals.
  return function verifyGitTree(
    identity: string,
    count: number,
    check: Check,
    signal?: AbortSignal,
  ): Promise<void> {
    signal?.throwIfAborted();
    if (!count) return Promise.resolve();
    const key = JSON.stringify([identity, count]);
    let readers = groups.get(key);
    if (!readers) {
      readers = new Set();
      groups.set(key, readers);
      const group = readers;
      queueMicrotask(() => void drain(key, count, group));
    }
    const result = Promise.withResolvers<void>();
    readers.add({
      check,
      signal,
      remaining: Math.ceil(count / width),
      resolve: result.resolve,
      reject: result.reject,
    });
    return result.promise;
  };

  async function drain(key: string, count: number, readers: Set<Reader>) {
    let offset = 0;
    while (readers.size) {
      const batch = [...readers];
      const controller = new AbortController();
      const abort = () => {
        if (batch.every((reader) => reader.signal?.aborted)) controller.abort();
      };
      const signals = new Set(batch.map((reader) => reader.signal));
      for (const signal of signals) signal?.addEventListener('abort', abort, { once: true });
      abort();
      // A late reader cannot use the open batch. If that batch stalls, give
      // late arrivals a fresh full pass without touching the original I/O.
      const detach = setTimeout(() => {
        if (groups.get(key) !== readers) return;
        groups.delete(key);
        const waiting = new Set(readers);
        for (const reader of batch) waiting.delete(reader);
        if (!waiting.size) return;
        for (const reader of waiting) readers.delete(reader);
        groups.set(key, waiting);
        void drain(key, count, waiting);
      }, joinWindowMs);
      let failure: { error: unknown } | undefined;
      try {
        controller.signal.throwIfAborted();
        await batch[0]!.check(offset, offset + width, controller.signal);
      } catch (error) {
        failure = { error };
      } finally {
        clearTimeout(detach);
        for (const signal of signals) signal?.removeEventListener('abort', abort);
      }
      for (const reader of batch) {
        if (reader.signal?.aborted) reader.reject(reader.signal.reason);
        else if (failure) reader.reject(failure.error);
        else if (--reader.remaining === 0) reader.resolve();
        else continue;
        readers.delete(reader);
      }
      offset = offset + width >= count ? 0 : offset + width;
    }
    if (groups.get(key) === readers) groups.delete(key);
  }
}
