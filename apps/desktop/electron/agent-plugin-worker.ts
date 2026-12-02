import { parentPort, workerData } from 'node:worker_threads';
import {
  createAgentPluginStore,
  inspectAgentPluginPackage,
  readGitPluginArchive,
} from '@kite-ai/service/agent-plugins';

export type PluginWorkerData = { profilePath: string } & (
  | { kind: 'prepare'; archive: string; source: string; revision: string }
  | { kind: 'remove'; pluginId: string }
);

export type PluginPublication = {
  ref?: string | null;
  workspaceId?: string;
  update?: { pluginId: string; revision: string };
};

export type PluginWorkerReply =
  | {
      kind: 'prepared';
      revision: string;
      inspection: ReturnType<typeof inspectAgentPluginPackage>;
    }
  | { kind: 'progress'; completed: number; total: number }
  | { kind: 'published' }
  | { kind: 'error'; message: string; code?: string };

if (!parentPort) throw Error('plugin_worker_unavailable');
const port = parentPort;
const send = (reply: PluginWorkerReply) => port.postMessage(reply);
const fail = (error: unknown) => {
  const failure = error as NodeJS.ErrnoException;
  send({
    kind: 'error',
    message: failure?.message ?? 'plugin_worker_unavailable',
    ...(failure?.code ? { code: failure.code } : {}),
  });
  port.close();
};

function run(data: PluginWorkerData) {
  const { profilePath } = data;
  if (data.kind === 'remove') {
    createAgentPluginStore(profilePath).remove(data.pluginId);
    send({ kind: 'published' });
    port.close();
    return;
  }
  const { archive, source, revision } = data;
  const packed = readGitPluginArchive(
    archive,
    revision,
    source.slice(source.indexOf('/') + 1),
    new AbortController().signal,
  );
  const inspection = inspectAgentPluginPackage(packed.files);
  port.once('message', ({ ref, workspaceId, update }: PluginPublication) => {
    try {
      const store = createAgentPluginStore(profilePath);
      const input = { source, ...packed, ref };
      const report = (completed: number, total: number) =>
        send({ kind: 'progress', completed, total });
      if (update) store.update(input, update.pluginId, update.revision, workspaceId, report);
      else store.install(input, workspaceId, report);
      send({ kind: 'published' });
      port.close();
    } catch (error) {
      fail(error);
    }
  });
  send({ kind: 'prepared', revision: packed.revision, inspection });
}

try {
  run(workerData as PluginWorkerData);
} catch (error) {
  fail(error);
}
