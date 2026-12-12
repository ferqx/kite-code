import { AgentError } from './storage/types';

/** Shared computation lives past a caller timing out. Only Runtime shutdown cancels it. */
export class TurnContextWork {
  private readonly controller = new AbortController();
  private readonly tasks = new Map<string, Promise<unknown>>();
  private queue = Promise.resolve();

  run<T>(key: string, compute: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const prior = this.tasks.get(key);
    if (prior) return prior as Promise<T>;
    if (this.tasks.size >= 16)
      return Promise.reject(new AgentError('context_estimate_unavailable'));
    const task = this.queue.then(async () => {
      this.controller.signal.throwIfAborted();
      return compute(this.controller.signal);
    });
    this.tasks.set(key, task);
    this.queue = task.then(
      () => {
        this.tasks.delete(key);
      },
      () => {
        this.tasks.delete(key);
      },
    );
    return task;
  }

  async close() {
    this.controller.abort(new AgentError('runtime_draining'));
    await this.queue;
  }
}

export async function observeTurnContext<T>(
  operation: Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  if (!signal) return operation;
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    void operation.then(
      (value) => {
        signal.removeEventListener('abort', abort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener('abort', abort);
        reject(error);
      },
    );
    if (signal.aborted) abort();
  });
}
