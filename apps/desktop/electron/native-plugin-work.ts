import { Worker } from 'node:worker_threads';
import {
  createAgentPluginStore,
  type MarketplacePluginWithdrawal,
  stageGithubPlugin,
} from '@kite-ai/service/agent-plugins';
import type { PluginPublication, PluginWorkerData, PluginWorkerReply } from './agent-plugin-worker';
import type { NativeAgentPluginPackage, NativeAgentPluginPorts } from './native-agent-plugins';

type Prepared = Extract<PluginWorkerReply, { kind: 'prepared' }>;
type PublicationResult = Extract<PluginWorkerReply, { kind: 'published' | 'staged' }>;
type ReportFiles = (completed: number, total: number) => void;
type WorkOptions = {
  profilePath: string;
  workerPath: string;
  fetch?: (url: string, init: RequestInit) => Promise<Response>;
};
function workerError(reply: Extract<PluginWorkerReply, { kind: 'error' }>) {
  const error = Error(reply.message);
  return reply.code ? Object.assign(error, { code: reply.code }) : error;
}
const pluginWork = Symbol('pluginWork');
type BackgroundPackage = NativeAgentPluginPackage & {
  [pluginWork]: {
    inspection: Prepared['inspection'];
    publish(
      publication: PluginPublication,
      report?: ReportFiles,
      beforeCommit?: () => Promise<void>,
    ): Promise<PublicationResult>;
  };
};

function work(packed: NativeAgentPluginPackage) {
  if (!(pluginWork in packed)) throw Error('plugin_inspection_expired');
  return (packed as BackgroundPackage)[pluginWork];
}

function pluginCommitGate(check: () => Promise<void>) {
  const gate = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT));
  let failure: unknown;
  return {
    memory: gate.buffer,
    failure: () => failure,
    async verify() {
      try {
        await check();
        Atomics.store(gate, 0, 1);
      } catch (error) {
        failure = error;
        Atomics.store(gate, 0, -1);
      } finally {
        Atomics.notify(gate, 0);
      }
    },
  };
}

export function createNativePluginWork(
  options: WorkOptions,
): Omit<NativeAgentPluginPorts, 'registerSkill'> {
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
      skillDocument: store.skillDocument,
      registration: store.registration,
      remove: (pluginId: string, keepData?: boolean) =>
        runPluginMutation(workerPath, { profilePath, kind: 'remove', pluginId, keepData }),
      install: (packed, workspaceId, report) =>
        work(packed).publish({ ref: packed.ref, workspaceId }, report),
      update: (packed, pluginId, priorRevision, workspaceId, report, beforeCommit) =>
        work(packed).publish(
          { ref: packed.ref, workspaceId, update: { pluginId, revision: priorRevision } },
          report,
          beforeCommit,
        ),
    },
  };
}

export async function stageMarketplaceRollback(
  { workerPath, profilePath }: WorkOptions,
  pluginId: string,
  previousRevision: string,
  targetRevision?: string,
) {
  const result = await runPluginMutation(workerPath, {
    kind: 'stage-rollback',
    profilePath,
    pluginId,
    previousRevision,
    targetRevision,
  });
  if (result.kind !== 'staged' || !result.publication) throw Error('plugin_worker_unavailable');
  return result.publication;
}

export async function finishMarketplaceRemoval(
  { workerPath, profilePath }: WorkOptions,
  withdrawal: Extract<MarketplacePluginWithdrawal, { kind: 'remove' }>,
) {
  await runPluginMutation(workerPath, { kind: 'finish-remove', profilePath, withdrawal });
}

async function runPluginMutation(
  workerPath: string,
  workerData: Extract<PluginWorkerData, { kind: 'remove' | 'finish-remove' | 'stage-rollback' }>,
) {
  const worker = new Worker(workerPath, { workerData });
  const closed = Promise.withResolvers<void>();
  let result: PluginWorkerReply | undefined;
  let failure: unknown;
  worker.on('message', (reply: PluginWorkerReply) => {
    result = reply;
  });
  worker.once('error', (error) => {
    failure = error;
  });
  worker.once('exit', () => closed.resolve());
  await closed.promise;
  if (result?.kind === 'error') throw workerError(result);
  if (result?.kind !== 'published' && result?.kind !== 'staged')
    throw failure ?? Error('plugin_worker_unavailable');
  return result;
}

export async function preparePluginArchive(
  stage: Awaited<ReturnType<typeof stageGithubPlugin>>,
  workerPath: string,
  profilePath: string,
  signal: AbortSignal,
): Promise<BackgroundPackage> {
  const { archive, archiveRoot, source, revision } = stage;
  return prepareWorker(
    { kind: 'prepare', profilePath, archive, archiveRoot, source, revision },
    workerPath,
    signal,
    stage.dispose,
  );
}

async function prepareWorker(
  data: Extract<PluginWorkerData, { kind: 'prepare' }>,
  workerPath: string,
  signal: AbortSignal,
  disposeStage?: () => Promise<void>,
): Promise<BackgroundPackage> {
  let worker: Worker;
  try {
    signal.throwIfAborted();
    worker = new Worker(workerPath, {
      workerData: data,
    });
  } catch (error) {
    await disposeStage?.().catch(() => {});
    throw error;
  }
  const prepared = Promise.withResolvers<Prepared>();
  let preview: ReturnType<typeof Promise.withResolvers<Uint8Array | undefined>> | undefined;
  const exited = Promise.withResolvers<void>();
  let publication: ReturnType<typeof Promise.withResolvers<PublicationResult>> | undefined;
  let reportFiles: ReportFiles | undefined;
  let gate: ReturnType<typeof pluginCommitGate> | undefined;
  let retirement: Promise<void> | undefined;
  let stopped = false;
  const fail = (error: unknown) => {
    preview?.reject(error);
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
        fail(gate?.failure() ?? workerError(reply));
        break;
      case 'skillPreview':
        preview?.resolve(reply.bytes);
        break;
      case 'prepared':
        prepared.resolve(reply);
        break;
      case 'progress':
        reportFiles?.(reply.completed, reply.total);
        break;
      case 'commitReady':
        void gate?.verify();
        break;
      case 'published':
      case 'staged':
        publication?.resolve(reply);
        break;
    }
  });
  const dispose = () =>
    (retirement ??= (async () => {
      if (publication) await exited.promise;
      else await worker.terminate();
      await disposeStage?.();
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
      source: data.source,
      revision: ready.revision,
      async previewSkill(name) {
        if (preview || publication || retirement || stopped)
          throw Error('plugin_skill_unavailable');
        preview = Promise.withResolvers<Uint8Array | undefined>();
        try {
          worker.postMessage({ previewSkill: name });
          return await preview.promise;
        } finally {
          preview = undefined;
        }
      },
      dispose,
      [pluginWork]: {
        inspection: ready.inspection,
        async publish(input, report, beforeCommit) {
          if (publication || retirement) throw Error('plugin_inspection_expired');
          if (stopped) throw Error('plugin_worker_unavailable');
          reportFiles = report;
          if (beforeCommit) gate = pluginCommitGate(beforeCommit);
          publication = Promise.withResolvers<PublicationResult>();
          try {
            worker.ref();
            worker.postMessage(gate ? { ...input, commitGate: gate.memory } : input);
          } catch (error) {
            publication.reject(error);
            // A failed dispatch has no matching worker reply or work to drain.
            void worker.terminate().catch(() => {});
          }
          return publication.promise;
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
