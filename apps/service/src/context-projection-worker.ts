import { Worker } from 'node:worker_threads';
import {
  type ContextProjectionInput,
  type ContextProjectionResult,
  registerBackgroundContextProjection,
} from '@kite-ai/agent/context-estimate';
import { developmentWorkspaceLoader } from '@kite-ai/agent/platform-runtime';

declare const __KITE_CONTEXT_MODULE__: string;

type PendingProjection = {
  id: number;
  input?: ContextProjectionInput;
  priority: 'execution' | 'observation';
  finish(result?: ContextProjectionResult): void;
};

/** Registration lasts until shutdown; a verified desktop host can release its idle isolate. */
function createProjectionWorker(activeTimeoutMs: number, idleMs?: number) {
  const waiting: PendingProjection[] = [];
  let active: { item: PendingProjection; deadline: ReturnType<typeof setTimeout> } | undefined;
  let worker: Worker | undefined;
  let retiring: Promise<number> | undefined;
  let idle: ReturnType<typeof setTimeout> | undefined;
  let idleExit = false;
  const armIdle = () => {
    clearTimeout(idle);
    if (!idleMs || closing || retiring || !worker || active || waiting.length) return;
    idle = setTimeout(() => {
      if (closing || retiring || !worker || active || waiting.length) return;
      idleExit = true;
      retire();
    }, idleMs);
    idle.unref();
  };
  let nextId = 0;
  let closing: Promise<void> | undefined;

  const finishActive = (result?: ContextProjectionResult) => {
    if (!active) return;
    const { item, deadline } = active;
    active = undefined;
    clearTimeout(deadline);
    item.finish(result);
  };
  const settleWaiting = () => {
    for (const item of waiting.splice(0)) item.finish();
  };
  const retire = () => {
    if (!worker || retiring) return;
    clearTimeout(idle);
    finishActive();
    retiring = worker.terminate();
    // Keep ownership until exit. A new computation must not overlap an unconfirmed thread.
    void retiring.catch(() => {
      idleExit = false;
      settleWaiting();
    });
  };
  const open = () => {
    const instance = new Worker(
      `const { parentPort, workerData } = require('node:worker_threads');
       import(workerData).then(({
         computeContextProjection, createContextObservationCounter, prewarmModelTokenizer
       }) => {
         prewarmModelTokenizer();
         const count = createContextObservationCounter();
         parentPort.on('message', ({ id, input }) => {
           let result;
           try { result = computeContextProjection(input, count); } catch {}
           parentPort.postMessage({ id, result });
         });
       }).catch((error) => { throw error; });`,
      {
        eval: true,
        workerData: import.meta.resolve(
          typeof __KITE_CONTEXT_MODULE__ === 'undefined'
            ? '@kite-ai/agent/context-estimate'
            : __KITE_CONTEXT_MODULE__,
        ),
        execArgv: developmentWorkspaceLoader ? ['--import', developmentWorkspaceLoader] : [],
      },
    );
    worker = instance;
    instance.on('message', ({ id, result }: { id: number; result?: ContextProjectionResult }) => {
      if (worker !== instance || active?.item.id !== id) return;
      finishActive(result);
      instance.unref();
      dispatch();
    });
    instance.once('error', retire);
    instance.once('messageerror', retire);
    instance.once('exit', () => {
      worker = undefined;
      idleExit = false;
      retiring = undefined;
      finishActive();
      dispatch();
    });
    instance.unref();
    return instance;
  };
  function dispatch() {
    if (active || retiring || closing) return;
    if (!waiting.length) return armIdle();
    clearTimeout(idle);
    const execution = waiting.findIndex(({ priority }) => priority === 'execution');
    const item = waiting.splice(Math.max(0, execution), 1)[0]!;
    const deadline = setTimeout(retire, activeTimeoutMs);
    deadline.unref();
    active = { item, deadline };
    try {
      const instance = worker ?? open();
      instance.ref();
      instance.postMessage({ id: item.id, input: item.input });
      item.input = undefined;
    } catch {
      finishActive();
      worker?.unref();
      dispatch();
    }
  }

  const project: Parameters<typeof registerBackgroundContextProjection>[0] = async (
    input,
    priority,
    signal,
  ) => {
    // Requests racing normal idle exit wait for the original thread to exit.
    if (closing || (retiring && !idleExit) || signal?.aborted) return;
    // Post one job at a time. Retain at most one waiting observation and a bounded
    // set of compression requests, which take the next slot when queued.
    const queued = waiting.filter((item) => item.priority === priority).length;
    if (queued >= (priority === 'execution' ? 4 : 1)) return;
    return new Promise((resolve) => {
      const id = ++nextId;
      const abort = () => {
        if (active?.item === item) {
          retire();
          return;
        }
        const index = waiting.indexOf(item);
        if (index >= 0) waiting.splice(index, 1);
        item.finish();
      };
      const item: PendingProjection = {
        id,
        input,
        priority,
        finish(result) {
          signal?.removeEventListener('abort', abort);
          resolve(result);
        },
      };
      waiting.push(item);
      signal?.addEventListener('abort', abort, { once: true });
      dispatch();
    });
  };
  const unregister = registerBackgroundContextProjection(project);
  const close = () =>
    (closing ??= (async () => {
      clearTimeout(idle);
      unregister();
      finishActive();
      settleWaiting();
      await (retiring ?? worker?.terminate());
    })());
  function warm() {
    if (closing || retiring) return;
    try {
      if (!worker) open();
      armIdle();
    } catch {
      // A hint cannot prevent a Run. The next real projection can try again.
    }
  }
  return { project, close, warm };
}

export function startBackgroundContextProjection(activeTimeoutMs = 15_000) {
  return createProjectionWorker(activeTimeoutMs).close;
}

/** Exercise both queues directly so synchronous compression fallback cannot hide a broken worker. */
export async function startVerifiedContextProjection(signal?: AbortSignal, idleMs = 60_000) {
  const { project, close, warm } = createProjectionWorker(15_000, idleMs);
  try {
    const request = {
      modelId: 'probe',
      messages: [{ role: 'user' as const, content: 'hello' }],
      tools: [],
    };
    const observation = await project(
      {
        request,
        breakdown: {
          sourceIds: new Set(),
          workspaceId: 'probe',
          toolBindings: [],
          publicToolOrder: true,
        },
      },
      'observation',
      signal,
    );
    if (!observation?.breakdown?.messages || !observation.projection.totalInputTokens)
      throw Error('context_worker_observation_failed');
    const execution = await project({ request }, 'execution', signal);
    if (execution?.projection.totalInputTokens !== observation.projection.totalInputTokens)
      throw Error('context_worker_compression_failed');
    return Object.assign(close, { warm });
  } catch (error) {
    await close();
    throw error;
  }
}
