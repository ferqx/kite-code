import { ClientError } from '@kite-ai/client';

type WorkerReply = { id: number };
type WorkerInputOptions = { bytes?: number; transfer?: Transferable[] };
type Job<Result extends WorkerReply> = {
  id: number;
  bytes: number;
  signal: AbortSignal;
  lifetime: AbortSignal;
  send(worker: Worker): void;
  finish(result: Result | undefined, error?: unknown): void;
  abort(): void;
};

const maxQueuedJobs = 8;
export const nativeReadWorkerQueuedBytes = 16 * 1024 * 1024;

/** Synchronous Worker tasks cannot poll for cancellation, so abort retires the active isolate. */
export class NativeReadWorker<Input extends object, Result extends WorkerReply> {
  private worker?: Worker;
  private closed = false;
  private sequence = 0;
  private current?: Job<Result>;
  private readonly waiting: Job<Result>[] = [];
  private queuedBytes = 0;
  private readonly create: () => Worker;
  private readonly byteBudget: number;

  constructor(create: () => Worker, byteBudget = nativeReadWorkerQueuedBytes) {
    this.create = create;
    this.byteBudget = byteBudget;
  }

  warm() {
    if (this.closed) return false;
    if (this.worker) return true;
    try {
      const worker = this.create();
      worker.onmessage = ({ data }: MessageEvent<Result>) => {
        if (this.worker === worker && data?.id === this.current?.id) this.finish(data);
      };
      const failed = () => {
        if (this.worker !== worker) return;
        this.retire();
        this.finish(undefined, new ClientError('native_read_worker_unavailable'));
      };
      worker.onerror = failed;
      worker.onmessageerror = failed;
      this.worker = worker;
      return true;
    } catch {
      return false;
    }
  }

  dispose() {
    this.closed = true;
    const reason = new ClientError('native_read_worker_unavailable');
    const waiting = this.waiting.splice(0);
    this.queuedBytes = 0;
    this.retire();
    this.finish(undefined, reason);
    for (const job of waiting) job.finish(undefined, reason);
  }

  async run(input: Input, signal: AbortSignal, timeoutMs: number, options?: WorkerInputOptions) {
    signal.throwIfAborted();
    if (this.closed) throw new ClientError('native_read_worker_unavailable');
    const bytes = options?.bytes ?? 0;
    if (
      this.current &&
      (this.waiting.length >= maxQueuedJobs || this.queuedBytes + bytes > this.byteBudget)
    )
      throw new ClientError('native_read_worker_busy');
    const lifetime = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]);
    return new Promise<Result>((resolve, reject) => {
      const job: Job<Result> = {
        id: ++this.sequence,
        bytes,
        signal,
        lifetime,
        send(worker) {
          worker.postMessage({ ...input, id: job.id }, options?.transfer ?? []);
        },
        finish(result, error) {
          lifetime.removeEventListener('abort', job.abort);
          if (result) resolve(result);
          else reject(error);
        },
        abort: () => {
          if (this.current === job) {
            this.retire();
            this.finish(undefined, lifetime.reason);
            return;
          }
          const index = this.waiting.indexOf(job);
          if (index < 0) return;
          this.waiting.splice(index, 1);
          this.queuedBytes -= bytes;
          job.finish(undefined, lifetime.reason);
        },
      };
      // Post exactly one job. Distinct bodies and pages stay in order until sent or cancelled.
      this.waiting.push(job);
      this.queuedBytes += bytes;
      lifetime.addEventListener('abort', job.abort, { once: true });
      this.pump();
    });
  }

  private retire() {
    const worker = this.worker;
    this.worker = undefined;
    if (!worker) return;
    worker.onmessage = worker.onerror = worker.onmessageerror = null;
    worker.terminate();
  }

  private finish(result: Result | undefined, error?: unknown) {
    const current = this.current;
    this.current = undefined;
    current?.finish(result, error);
    this.pump();
  }

  private pump() {
    while (!this.current) {
      const job = this.waiting.shift();
      if (!job) return;
      this.queuedBytes -= job.bytes;
      // A shared navigation abort can reach the active listener before its queued siblings.
      if (job.signal.aborted || job.lifetime.aborted) {
        job.finish(undefined, job.signal.aborted ? job.signal.reason : job.lifetime.reason);
        continue;
      }
      this.current = job;
      try {
        if (!this.warm()) throw new ClientError('native_read_worker_unavailable');
        job.send(this.worker!);
      } catch (error) {
        this.retire();
        this.current = undefined;
        job.finish(undefined, error);
      }
    }
  }
}

export type NativeReadWorkerScope = { storeId: string; sessionId: string };

type AgentReadWorker<Input extends object, Result extends WorkerReply> = {
  key: string;
  thread: NativeReadWorker<Input, Result>;
  jobs: number;
  retire?: ReturnType<typeof setTimeout>;
};

/** Reuse recently used isolates without keeping one alive for every retained conversation. */
export class NativeAgentReadWorkers<Input extends object, Result extends WorkerReply> {
  private readonly workers = new Map<string, AgentReadWorker<Input, Result>>();
  private readonly idle = new Set<AgentReadWorker<Input, Result>>();
  private readonly create: () => Worker;
  private readonly byteBudget: number;

  constructor(create: () => Worker, byteBudget = nativeReadWorkerQueuedBytes) {
    this.create = create;
    this.byteBudget = byteBudget;
  }

  warm(scope: NativeReadWorkerScope) {
    const worker = this.acquire(scope);
    const ready = worker.thread.warm();
    this.release(worker);
    return ready;
  }

  async run(
    scope: NativeReadWorkerScope,
    input: Input,
    signal: AbortSignal,
    timeoutMs: number,
    options?: WorkerInputOptions,
  ) {
    signal.throwIfAborted();
    const worker = this.acquire(scope);
    try {
      return await worker.thread.run(input, signal, timeoutMs, options);
    } finally {
      this.release(worker);
    }
  }

  private acquire({ storeId, sessionId }: NativeReadWorkerScope) {
    const key = JSON.stringify([storeId, sessionId]);
    let worker = this.workers.get(key);
    if (!worker) {
      worker = { key, thread: new NativeReadWorker(this.create, this.byteBudget), jobs: 0 };
      this.workers.set(key, worker);
    }
    this.idle.delete(worker);
    clearTimeout(worker.retire);
    worker.jobs++;
    return worker;
  }

  private release(worker: AgentReadWorker<Input, Result>) {
    if (--worker.jobs) return;
    this.idle.add(worker);
    worker.retire = setTimeout(() => this.retire(worker), 15_000);
    if (this.idle.size > 2) this.retire(this.idle.values().next().value!);
  }

  private retire(worker: AgentReadWorker<Input, Result>) {
    clearTimeout(worker.retire);
    this.idle.delete(worker);
    this.workers.delete(worker.key);
    worker.thread.dispose();
  }
}
