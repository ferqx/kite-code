import { Worker } from 'node:worker_threads';
import { createAgentPluginStore, stageGithubPlugin } from '@kite-ai/service/agent-plugins';
import type { PluginPublication, PluginWorkerData, PluginWorkerReply } from './agent-plugin-worker';
import type { NativeAgentPluginPackage, NativeAgentPluginPorts } from './native-agent-plugins';

type Prepared = Extract<PluginWorkerReply, { kind: 'prepared' }>;
type ReportFiles = (completed: number, total: number) => void;
const workerError = (reply: Extract<PluginWorkerReply, { kind: 'error' }>) =>
  Object.assign(Error(reply.message), { code: reply.code });
const pluginWork = Symbol('pluginWork');
type BackgroundPackage = NativeAgentPluginPackage & {
  [pluginWork]: {
    inspection: Prepared['inspection'];
    publish(publication: PluginPublication, report?: ReportFiles): Promise<void>;
  };
};

function work(packed: NativeAgentPluginPackage) {
  if (!(pluginWork in packed)) throw Error('plugin_inspection_expired');
  return (packed as BackgroundPackage)[pluginWork];
}

export function createNativePluginWork(options: {
  profilePath: string;
  workerPath: string;
  fetch?: (url: string, init: RequestInit) => Promise<Response>;
}): Omit<NativeAgentPluginPorts, 'registerSkill'> {
  const { profilePath, workerPath, fetch } = options;
  const store = createAgentPluginStore(profilePath);
  return {
    async acquire(repository, ref, signal) {
      const stage = await stageGithubPlugin(repository, ref, { profilePath, signal, fetch });
      return preparePluginArchive(stage, workerPath, profilePath, signal);
    },
    inspect: (packed) => work(packed).inspection,
    store: {
      list: store.list,
      registration: store.registration,
      remove: (pluginId) => removePluginRepository(profilePath, workerPath, pluginId),
      install: (packed, workspaceId, report) =>
        work(packed).publish({ ref: packed.ref, workspaceId }, report),
      update: (packed, pluginId, priorRevision, workspaceId, report) =>
        work(packed).publish(
          { ref: packed.ref, workspaceId, update: { pluginId, revision: priorRevision } },
          report,
        ),
    },
  };
}

async function removePluginRepository(profilePath: string, workerPath: string, pluginId: string) {
  const worker = new Worker(workerPath, {
    workerData: { kind: 'remove', profilePath, pluginId } satisfies PluginWorkerData,
  });
  const closed = Promise.withResolvers<void>();
  let result: PluginWorkerReply | undefined;
  let failure: unknown;
  worker.once('message', (reply: PluginWorkerReply) => {
    result = reply;
  });
  worker.once('error', (error) => {
    failure = error;
  });
  worker.once('exit', () => closed.resolve());
  await closed.promise;
  if (result?.kind === 'error') throw workerError(result);
  if (result?.kind !== 'published') throw failure ?? Error('plugin_worker_unavailable');
}

export async function preparePluginArchive(
  stage: Awaited<ReturnType<typeof stageGithubPlugin>>,
  workerPath: string,
  profilePath: string,
  signal: AbortSignal,
): Promise<BackgroundPackage> {
  let worker: Worker;
  try {
    signal.throwIfAborted();
    const { archive, source, revision } = stage;
    worker = new Worker(workerPath, {
      workerData: {
        kind: 'prepare',
        profilePath,
        archive,
        source,
        revision,
      } satisfies PluginWorkerData,
    });
  } catch (error) {
    await stage.dispose().catch(() => {});
    throw error;
  }
  const prepared = Promise.withResolvers<Prepared>();
  const exited = Promise.withResolvers<void>();
  let publication: ReturnType<typeof Promise.withResolvers<void>> | undefined;
  let reportFiles: ReportFiles | undefined;
  let retirement: Promise<void> | undefined;
  let stopped = false;
  const fail = (error: unknown) => {
    prepared.reject(error);
    publication?.reject(error);
  };
  worker.on('error', fail);
  worker.once('exit', () => {
    stopped = true;
    fail(Error('plugin_worker_unavailable'));
    exited.resolve();
  });
  worker.on('message', (reply: PluginWorkerReply) => {
    switch (reply.kind) {
      case 'error':
        fail(workerError(reply));
        break;
      case 'prepared':
        prepared.resolve(reply);
        break;
      case 'progress':
        reportFiles?.(reply.completed, reply.total);
        break;
      case 'published':
        publication?.resolve();
        break;
    }
  });
  const dispose = () =>
    (retirement ??= (async () => {
      if (publication) await exited.promise;
      else await worker.terminate();
      await stage.dispose();
    })());
  const abort = () => {
    prepared.reject(signal.reason);
  };
  signal.addEventListener('abort', abort, { once: true });
  if (signal.aborted) abort();
  try {
    const ready = await prepared.promise;
    signal.throwIfAborted();
    worker.unref();
    return {
      source: stage.source,
      revision: ready.revision,
      dispose,
      [pluginWork]: {
        inspection: ready.inspection,
        async publish(input, report) {
          if (publication || retirement) throw Error('plugin_inspection_expired');
          if (stopped) throw Error('plugin_worker_unavailable');
          reportFiles = report;
          publication = Promise.withResolvers<void>();
          try {
            worker.ref();
            worker.postMessage(input);
          } catch (error) {
            publication.reject(error);
            // A failed dispatch has no matching worker reply or work to drain.
            void worker.terminate().catch(() => {});
          }
          await publication.promise;
        },
      },
    };
  } catch (error) {
    await dispose().catch(() => {});
    throw error;
  } finally {
    signal.removeEventListener('abort', abort);
  }
}
