import { setTimeout as delay } from 'node:timers/promises';
import { AgentError } from '../../storage/types';
import { NodeWorker } from './node-worker';
import { retainWorkerThread } from './worker-thread.darwin';

/** Private adapter failure: business cancellation cannot turn uncertain cleanup into success. */
export class WorkerCleanupError extends AgentError {
  constructor(cause: unknown, originalThread: unknown) {
    super('worker_exit_unconfirmed');
    this.cause = cause;
    Object.assign(this, { originalThread });
  }
}
export function isWorkerCleanupFailure(error: unknown): boolean {
  return (
    error instanceof WorkerCleanupError ||
    (error instanceof AggregateError &&
      error.errors.some((cause) => cause instanceof WorkerCleanupError))
  );
}

declare const __KITE_DOCUMENT_HELPER__: boolean;

/** The reviewed preload is separate from the original Worker entrypoint. Pure metadata. */
export function ownedWorkerPreloadAsset(): URL {
  // The standalone document helper is bundled two directories below the agent entry.
  if (typeof __KITE_DOCUMENT_HELPER__ !== 'undefined' && __KITE_DOCUMENT_HELPER__)
    return new URL('../../storage/worker/observer-preload.js', import.meta.url);
  return new URL(
    import.meta.url.endsWith('.ts')
      ? '../../storage/worker/observer-preload.ts'
      : './storage/worker/observer-preload.js',
    import.meta.url,
  );
}

/** Exact executed source leaves, or the built chunk and bundled preload. No directory grant. */
export function ownedWorkerAssets() {
  return Object.freeze({
    preload: ownedWorkerPreloadAsset(),
    modules: Object.freeze([
      new URL(import.meta.url),
      ...(import.meta.url.endsWith('.ts')
        ? [new URL('./worker-thread.darwin.ts', import.meta.url)]
        : []),
    ]),
  });
}

/** One original Worker and its own thread right; no global registry or execution authority. */
export function createOwnedWorker(script: string | URL, maxYoungGenerationSizeMb?: number) {
  const native = process.platform === 'darwin';
  const worker = process.versions.bun
    ? new Worker(script, native ? { preload: [ownedWorkerPreloadAsset().href] } : undefined)
    : new NodeWorker(
        script,
        native ? ownedWorkerPreloadAsset() : undefined,
        maxYoungGenerationSizeMb,
      );
  let termination: Promise<void> | undefined;
  let originalThread: unknown;
  let resolveOrigin!: (lease: ReturnType<typeof retainWorkerThread>) => void;
  let rejectOrigin!: (error: unknown) => void;
  const origin = new Promise<ReturnType<typeof retainWorkerThread>>((resolve, reject) => {
    resolveOrigin = resolve;
    rejectOrigin = reject;
  });
  // Startup failure may precede the caller's eventual termination request.
  void origin.catch(() => {});
  if (native) {
    const missingOrigin = () => rejectOrigin(new AgentError('worker_exit_unconfirmed'));
    const capture = (event: Event) => {
      const { data } = event as MessageEvent;
      // This listener runs before the business handler. The trusted preload's first
      // frame never enters the original parser/SQL message protocol.
      if (data?.protocol !== 'kite_worker_thread@1') {
        missingOrigin();
        return;
      }
      event.stopImmediatePropagation();
      worker.removeEventListener('message', capture);
      worker.removeEventListener('error', missingOrigin);
      worker.removeEventListener('close', missingOrigin);
      originalThread = data.thread;
      try {
        if (data.failure)
          throw Object.assign(new AgentError('worker_exit_unconfirmed'), {
            cause: data.failure,
          });
        resolveOrigin(retainWorkerThread(data.thread));
      } catch (cause) {
        // Retain failure does not release the trusted capture's original send right.
        // Preserve that exact custody and all native cleanup diagnostics through close.
        rejectOrigin(
          Object.assign(new AgentError('worker_exit_unconfirmed'), {
            cause,
            originalThread: data.thread,
          }),
        );
      }
    };
    worker.addEventListener('message', capture);
    worker.addEventListener('error', missingOrigin, { once: true });
    worker.addEventListener('close', missingOrigin, { once: true });
  }
  return {
    worker,
    terminate(): Promise<void> {
      if (termination) return termination;
      termination = (async () => {
        if (!native) {
          // Deferred platform paths retain their existing behavior and unclosed gate.
          // No Bun close/exit notification is promoted to native termination evidence.
          await worker.terminate();
          return;
        }
        const timeoutMs = 5000;
        const deadline = performance.now() + timeoutMs;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const expired = new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new AgentError('worker_exit_unconfirmed')), timeoutMs);
        });
        try {
          let lease: Awaited<typeof origin>;
          try {
            // Allow the trusted preload to capture the original right before stopping it.
            lease = await Promise.race([origin, expired]);
          } catch (cause) {
            void Promise.resolve(worker.terminate()).catch(() => {});
            throw Object.assign(new AgentError('worker_exit_unconfirmed'), { cause });
          }
          await Promise.race([worker.terminate(), expired]);
          for (;;) {
            if (performance.now() >= deadline) throw new AgentError('worker_exit_unconfirmed');
            if (lease.inspect() === 'terminated') break;
            await delay(1);
          }
          // Observation and accurate right release are separate necessary facts.
          lease.release();
        } finally {
          clearTimeout(timer);
        }
      })().catch((cause: unknown) => {
        throw new WorkerCleanupError(cause, originalThread);
      });
      return termination;
    },
  };
}
