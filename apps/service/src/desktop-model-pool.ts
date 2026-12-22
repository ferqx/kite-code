import { MessageChannel, type MessagePort, Worker } from 'node:worker_threads';
import { developmentWorkspaceLoader } from '@kite-ai/agent/platform-runtime';
import type { DesktopModelWorkerData } from './desktop-model-host';

export type ModelAttempt = { id: number; port: MessagePort; data: DesktopModelWorkerData };
export type ModelRelease = { id: number; clean: boolean };

type Slot = {
  worker: Worker;
  attempts: Map<number, { port: MessagePort; settled: (clean: boolean) => void }>;
  timer?: ReturnType<typeof setTimeout>;
  stopping?: Promise<void>;
  draining: boolean;
  exited: boolean;
};

// Bound shared parsing and backpressure buffers, without queuing provider calls.
const streamsPerWorker = 6;

export function createModelWorkerPool(entry: URL, idleMs = 30_000) {
  const slots = new Set<Slot>();
  const idle = new Set<Slot>();
  let sequence = 0;
  let closed = false;

  function stop(slot: Slot) {
    clearTimeout(slot.timer);
    idle.delete(slot);
    if (slot.exited) return Promise.resolve();
    slot.stopping ??= slot.worker.terminate().then(() => {});
    return slot.stopping;
  }

  function acquire() {
    if (closed) throw Error('model_worker_pool_closed');
    for (const slot of slots) {
      if (slot.draining || slot.stopping || slot.attempts.size >= streamsPerWorker) continue;
      if (idle.delete(slot)) {
        clearTimeout(slot.timer);
        slot.worker.ref();
      }
      return slot;
    }
    const worker = new Worker(entry, {
      workerData: { kind: 'desktop-model-pool' },
      resourceLimits: { maxYoungGenerationSizeMb: 4 },
      execArgv: developmentWorkspaceLoader ? ['--import', developmentWorkspaceLoader] : [],
    });
    const slot: Slot = { worker, attempts: new Map(), draining: false, exited: false };
    slots.add(slot);
    worker.on('message', ({ id, clean }: ModelRelease) => {
      const attempt = slot.attempts.get(id);
      if (!attempt) return;
      if (!clean) slot.draining = true;
      attempt.settled(clean);
    });
    worker.once('error', () => {
      void stop(slot).catch(() => {});
    });
    worker.once('exit', () => {
      slot.exited = true;
      clearTimeout(slot.timer);
      slots.delete(slot);
      idle.delete(slot);
      for (const attempt of slot.attempts.values()) {
        attempt.port.close();
        attempt.settled(true);
      }
      slot.attempts.clear();
    });
    return slot;
  }

  async function retire(slot: Slot, id: number) {
    if (!slot.attempts.delete(id) || slot.attempts.size) return;
    if (closed || slot.draining || slot.stopping || idle.size >= 2) return stop(slot);
    idle.add(slot);
    slot.worker.unref();
    slot.timer = setTimeout(() => {
      void stop(slot).catch(() => {});
    }, idleMs);
    slot.timer.unref();
  }

  function start(data: DesktopModelWorkerData) {
    const slot = acquire();
    const id = ++sequence;
    const { port1, port2 } = new MessageChannel();
    const done = Promise.withResolvers<void>();
    const released = Promise.withResolvers<boolean>();
    slot.attempts.set(id, { port: port1, settled: released.resolve });
    port1.once('close', () => done.resolve());
    try {
      slot.worker.postMessage({ id, port: port2, data } satisfies ModelAttempt, [port2, data.lane]);
    } catch (error) {
      port1.close();
      port2.close();
      void retire(slot, id).catch(() => {});
      throw error;
    }

    let release: Promise<void> | undefined;
    async function finish(completed: boolean) {
      // A failed admission may still be waiting for 'start'. Never terminate a
      // healthy peer to dispose of this attempt.
      if (!completed) port1.postMessage({ kind: 'cancel' });
      const timeout = Promise.withResolvers<void>();
      const deadline = setTimeout(timeout.resolve, 2000);
      try {
        const clean = await Promise.race([
          Promise.all([done.promise, released.promise]).then(([, confirmed]) => confirmed),
          timeout.promise.then(() => false),
        ]);
        if (!clean) {
          slot.draining = true;
          if (slot.attempts.size > 1) throw Error('model_worker_cleanup_unconfirmed');
        }
      } finally {
        clearTimeout(deadline);
        port1.close();
        await retire(slot, id);
      }
    }
    return {
      port: port1,
      done: done.promise,
      release(completed: boolean) {
        release ??= finish(completed);
        return release;
      },
    };
  }
  return {
    start,
    async close() {
      closed = true;
      await Promise.all([...slots].map(stop));
    },
  };
}
