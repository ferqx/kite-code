import { parentPort, workerData } from 'node:worker_threads';
import {
  createAgentPluginStore,
  inspectAgentPluginPackage,
  type MarketplacePluginPublication,
  type MarketplacePluginWithdrawal,
  readGitPluginArchive,
} from '@kite-ai/service/agent-plugins';

export type PluginWorkerData = { profilePath: string } & (
  | {
      kind: 'prepare';
      archive: string;
      archiveRoot: string;
      source: string;
      revision: string;
    }
  | { kind: 'remove'; pluginId: string; keepData?: boolean }
  | {
      kind: 'finish-remove';
      withdrawal: Extract<MarketplacePluginWithdrawal, { kind: 'remove' }>;
    }
  | {
      kind: 'stage-rollback';
      pluginId: string;
      previousRevision: string;
      targetRevision?: string;
    }
);

export type PluginPublication = {
  ref?: string | null;
  workspaceId?: string;
  update?: { pluginId: string; revision: string };
  commitGate?: SharedArrayBuffer;
};

export type PluginWorkerReply =
  | {
      kind: 'prepared';
      revision: string;
      inspection: ReturnType<typeof inspectAgentPluginPackage>;
    }
  | { kind: 'skillPreview'; bytes?: Uint8Array }
  | { kind: 'progress'; completed: number; total: number }
  | { kind: 'commitReady' }
  | { kind: 'published' }
  | {
      kind: 'staged';
      publication?: MarketplacePluginPublication;
    }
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

function waitForCommit(memory: SharedArrayBuffer) {
  const gate = new Int32Array(memory);
  send({ kind: 'commitReady' });
  Atomics.wait(gate, 0, 0, 30_000);
  if (Atomics.load(gate, 0) !== 1) throw Error('plugin_update_not_committed');
}

async function run(data: PluginWorkerData) {
  const { profilePath } = data;
  if (data.kind === 'remove') {
    createAgentPluginStore(profilePath).remove(data.pluginId, data.keepData);
    send({ kind: 'published' });
    port.close();
    return;
  }
  if (data.kind === 'finish-remove') {
    createAgentPluginStore(profilePath).finishMarketplaceRemoval(data.withdrawal);
    send({ kind: 'published' });
    port.close();
    return;
  }
  if (data.kind === 'stage-rollback') {
    const publication = createAgentPluginStore(profilePath).stageMarketplaceRollback(
      data.pluginId,
      data.previousRevision,
      data.targetRevision,
    );
    send({ kind: 'staged', publication });
    port.close();
    return;
  }
  const { source } = data;
  const packed = readGitPluginArchive(
    data.archive,
    data.revision,
    data.archiveRoot,
    new AbortController().signal,
  );
  const inspection = inspectAgentPluginPackage(packed.files);
  const publish = ({ ref, workspaceId, update, commitGate }: PluginPublication) => {
    try {
      const store = createAgentPluginStore(profilePath);
      const input = { source, revision: packed.revision, files: packed.files, ref };
      const report = (completed: number, total: number) =>
        send({ kind: 'progress', completed, total });
      const beforeCommit = commitGate && (() => waitForCommit(commitGate));
      if (update)
        store.update(input, update.pluginId, update.revision, workspaceId, report, beforeCommit);
      else store.install(input, workspaceId, report);
      send({ kind: 'published' });
      port.close();
    } catch (error) {
      fail(error);
    }
  };
  // Preview requests leave the inspected archive available for installation.
  function receive(input: PluginPublication | { previewSkill: string }) {
    if ('previewSkill' in input) {
      const skill = inspection.skills.find((item) => item.name === input.previewSkill);
      try {
        send({ kind: 'skillPreview', bytes: skill ? packed.files.get(skill.path) : undefined });
      } catch {
        send({ kind: 'skillPreview' });
      }
      return;
    }
    port.off('message', receive);
    publish(input);
  }
  port.on('message', receive);
  send({
    kind: 'prepared',
    revision: packed.revision,
    inspection,
  });
}

void run(workerData as PluginWorkerData).catch(fail);
