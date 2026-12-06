import { parentPort, workerData } from 'node:worker_threads';
import {
  agentPluginFilesAtPath,
  type ClawSkillArchive,
  createAgentPluginStore,
  inspectAgentPluginPackage,
  inspectMarketplacePluginPackage,
  type MarketplacePluginPackageOptions,
  type MarketplacePluginPublication,
  type MarketplacePluginWithdrawal,
  marketplacePluginPackageOptions,
  readGitPluginArchive,
  selectRepositorySkill,
} from '@kite-ai/service/agent-plugins';
import { unpackClawSkill } from './claw-skill-archive';
import { runMarketplaceCatalogue } from './marketplace-catalogue-worker';

export type MarketplaceGitPluginSpec = {
  discoverSkill?: string;
  entryId: string;
  path?: string;
  options: MarketplacePluginPackageOptions;
};

export type PluginWorkerData = { profilePath: string } & (
  | { kind: 'marketplace' }
  | { kind: 'claw-skill'; archive: ClawSkillArchive; entryId: string; source: string }
  | {
      kind: 'prepare';
      archive: string;
      archiveRoot: string;
      source: string;
      revision: string;
      marketplace?: MarketplaceGitPluginSpec;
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
  stageUpdate?: true;
  commitGate?: SharedArrayBuffer;
};

export type PluginWorkerReply =
  | {
      kind: 'prepared';
      revision: string;
      inspection: ReturnType<
        typeof inspectAgentPluginPackage | typeof inspectMarketplacePluginPackage
      >;
    }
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
  if (data.kind === 'marketplace') {
    runMarketplaceCatalogue(port, profilePath);
    return;
  }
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
  const claw = data.kind === 'claw-skill' ? await unpackClawSkill(data.archive) : undefined;
  const packed =
    data.kind === 'claw-skill'
      ? { files: claw!.files, revision: data.archive.revision }
      : readGitPluginArchive(
          data.archive,
          data.revision,
          data.archiveRoot,
          new AbortController().signal,
        );
  const marketplace: MarketplaceGitPluginSpec | undefined =
    data.kind === 'claw-skill'
      ? { entryId: data.entryId, options: { standaloneSkill: claw!.name } }
      : data.marketplace;
  const context = marketplace && {
    entryId: marketplace.entryId,
    options: marketplacePluginPackageOptions(marketplace.options),
  };
  const standaloneSkill = context?.options.standaloneSkill;
  const skillPath = standaloneSkill ? `skills/${standaloneSkill}` : undefined;
  if (skillPath && !claw && !marketplace?.discoverSkill && marketplace?.path !== skillPath)
    throw Error('marketplace_plugin_path_missing');
  // Keep the publisher's entire Skill directory apart from the store's sidecar metadata.
  const files = marketplace?.discoverSkill
    ? selectRepositorySkill(packed.files, marketplace.discoverSkill)
    : marketplace?.path
      ? agentPluginFilesAtPath(packed.files, marketplace.path, skillPath)
      : packed.files;
  const inspection = context
    ? inspectMarketplacePluginPackage(files, context.options)
    : inspectAgentPluginPackage(files);
  const publish = ({ ref, workspaceId, update, stageUpdate, commitGate }: PluginPublication) => {
    try {
      const store = createAgentPluginStore(profilePath);
      const input = {
        source,
        revision: packed.revision,
        files,
        ref,
        ...(context && { marketplace: context }),
      };
      const report = (completed: number, total: number) =>
        send({ kind: 'progress', completed, total });
      if (stageUpdate) {
        if (!context || !update) throw Error('plugin_inspection_expired');
        const staged = store.stageMarketplaceUpdate(
          input,
          update.pluginId,
          update.revision,
          workspaceId,
          report,
        );
        send(staged.kind === 'staged' ? staged : { kind: 'staged' });
      } else {
        const beforeCommit = commitGate && (() => waitForCommit(commitGate));
        if (update)
          store.update(input, update.pluginId, update.revision, workspaceId, report, beforeCommit);
        else store.install(input, workspaceId, report);
        send({ kind: 'published' });
      }
      port.close();
    } catch (error) {
      fail(error);
    }
  };
  port.once('message', publish);
  send({
    kind: 'prepared',
    revision: packed.revision,
    inspection,
  });
}

void run(workerData as PluginWorkerData).catch(fail);
