import { defaultLoop, type LoopContext } from './loop';
import { type RunFileExecutor, runFileEffects } from './run-file-effects';
import { openRunFileWorker, toolDecision } from './run-loop-thread';
import { AgentError } from './storage/types';

type FileWorker = ReturnType<typeof openRunFileWorker>;

/**
 * One scheduler per paired Service. A suspended Run keeps only its continuation.
 * Only physical file effects need an isolate. Never lend a busy worker to a peer.
 */
export function createAgentLoopScheduler() {
  const idle = new Map<FileWorker, ReturnType<typeof setTimeout>>();
  const retiring = new Set<Promise<void>>();
  let stopping = false;
  let runs = 0;
  let cleanupFailure: unknown;

  function retire(worker: FileWorker) {
    clearTimeout(idle.get(worker));
    idle.delete(worker);
    const done = worker
      .close()
      .catch((error: unknown) => {
        cleanupFailure ??= error;
        throw error;
      })
      .finally(() => retiring.delete(done));
    retiring.add(done);
    return done;
  }

  function borrow() {
    for (const [worker, timer] of idle) {
      clearTimeout(timer);
      idle.delete(worker);
      if (worker.healthy) return worker;
      void retire(worker).catch(() => {});
    }
    // A pooled thread must not retain its first caller's Run-local executor.
    return runFileEffects.exit(openRunFileWorker);
  }

  async function drain() {
    for (const worker of idle.keys()) void retire(worker).catch(() => {});
    await Promise.allSettled(retiring);
  }

  function open() {
    if (stopping) throw new AgentError('agent_loop_thread_unavailable');
    runs++;
    const failed = new AbortController();
    const pending = new Set<Promise<unknown>>();
    let active: ReturnType<typeof Promise.withResolvers<void>> | undefined;
    let closing: Promise<void> | undefined;
    let unconfirmed: unknown;
    let worker: FileWorker | undefined;
    let inFlight = 0;

    const fileWork: RunFileExecutor = (work, signal) => {
      if (closing || stopping)
        return Promise.reject(new AgentError('agent_loop_thread_unavailable'));
      if (signal?.aborted) return Promise.reject(signal.reason);
      if (failed.signal.aborted) return Promise.reject(failed.signal.reason);
      try {
        worker ??= borrow();
      } catch (error) {
        return Promise.reject(error);
      }
      const current = worker;
      inFlight++;
      const done = current.fileWork(work, signal).finally(async () => {
        if (!current.healthy) failed.abort(new AgentError('agent_loop_thread_failed'));
        if (--inFlight) return;
        worker = undefined;
        if (current.healthy && !stopping) {
          // Archive publication and verification arrive in waves. Retain the
          // burst capacity briefly, not for the duration of a network request.
          const timer = setTimeout(() => {
            void retire(current).catch(() => {});
          }, 2000);
          timer.unref();
          idle.set(current, timer);
          return;
        }
        try {
          await retire(current);
        } catch (error) {
          unconfirmed ??= error;
          throw error;
        }
      });
      pending.add(done);
      const settled = () => pending.delete(done);
      void done.then(settled, settled);
      return done;
    };

    return {
      fileWork,
      async run(context: LoopContext) {
        if (closing || stopping || active) throw new AgentError('agent_loop_thread_unavailable');
        failed.signal.throwIfAborted();
        context.signal.throwIfAborted();
        active = Promise.withResolvers<void>();
        try {
          const checkpoint = context.checkpoint;
          context.checkpoint = undefined;
          context.toolFailureStreak ??= { signature: null, count: 0 };
          // The live model can change during recovery. Keep the getter and the
          // original failure streak, but never retain tool bodies in the batch.
          await defaultLoop({
            getMessages: context.getMessages,
            getTools: context.getTools,
            executeModel: context.executeModel,
            prepareToolCalls: context.prepareToolCalls,
            restoreToolCall: context.restoreToolCall,
            beginToolBatch: context.beginToolBatch,
            toolFailureStreak: context.toolFailureStreak,
            get modelId() {
              return context.modelId;
            },
            signal: AbortSignal.any([context.signal, failed.signal]),
            checkpoint,
            async executeTool(...args) {
              return toolDecision(await context.executeTool(...args));
            },
          });
        } finally {
          active.resolve();
          active = undefined;
        }
      },
      close() {
        closing ??= (async () => {
          if (active) {
            failed.abort(new AgentError('agent_loop_thread_closed'));
            await active.promise;
          }
          await Promise.allSettled(pending);
          if (--runs === 0) await drain();
          if (unconfirmed) throw unconfirmed;
        })();
        return closing;
      },
    };
  }
  return {
    open,
    async close() {
      stopping = true;
      if (runs) throw new AgentError('shutdown_cleanup_unconfirmed');
      await drain();
      // A failed lease belongs to its Run. Keep the Service shutdown fence
      // without making a healthy peer report someone else’s cleanup failure.
      if (cleanupFailure) throw cleanupFailure;
    },
  };
}
