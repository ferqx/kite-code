import { Worker } from 'node:worker_threads';
import {
  type ContextTokenProjection,
  registerBackgroundContextProjection,
} from '@kite-ai/agent/context-estimate';
import { developmentWorkspaceLoader } from '@kite-ai/agent/platform-runtime';

/** The paired host owns the background estimator from readiness through shutdown. */
export function startBackgroundContextProjection(): () => Promise<void> {
  const worker = new Worker(
    `const { parentPort, workerData } = require('node:worker_threads');
     import(workerData).then(({ prewarmModelTokenizer, projectModelContext }) => {
       prewarmModelTokenizer();
       parentPort.on('message', ({ id, input }) => {
         let projection;
         try { projection = projectModelContext(...input); } catch {}
         parentPort.postMessage({ id, projection });
       });
     }).catch((error) => { throw error; });`,
    {
      eval: true,
      workerData: import.meta.resolve('@kite-ai/agent/context-estimate'),
      execArgv: developmentWorkspaceLoader ? ['--import', developmentWorkspaceLoader] : [],
    },
  );
  let nextId = 0;
  const pending = new Map<number, (value: ContextTokenProjection | undefined) => void>();
  const unregister = registerBackgroundContextProjection(
    (input) =>
      new Promise((resolve) => {
        const id = ++nextId;
        pending.set(id, resolve);
        try {
          worker.postMessage({ id, input });
        } catch {
          pending.delete(id);
          resolve(undefined);
        }
      }),
  );
  const release = () => {
    unregister();
    for (const resolve of pending.values()) resolve(undefined);
    pending.clear();
  };
  worker.on('message', ({ id, projection }) => {
    pending.get(id)?.(projection);
    pending.delete(id);
  });
  worker.once('error', release);
  worker.once('exit', release);
  worker.unref();
  return async () => {
    release();
    await worker.terminate();
  };
}
