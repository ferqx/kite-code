import { mock } from 'bun:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { isMainThread } from 'node:worker_threads';
import { managedPluginMcpServerId } from '@kite-ai/agent/mcp-entry';
import * as releases from '@kite-ai/plugins/releases';

// This process and its rollback worker see several releases. The real catalogue,
// app entry points and other tests never load this replacement.
const realReleaseExports = { ...releases };
const github = { endpoint: 'https://api.githubcopilot.com/mcp/', bearer: true };
mock.module(join(import.meta.dir, '../../../packages/plugins/src/releases.ts'), () => ({
  ...realReleaseExports,
  pluginApps: [
    {
      id: 'github',
      releases: ['0.1.0', '0.10.0', '0.2.0'].map((version) => ({ ...github, version })),
    },
    {
      id: 'linear',
      releases: [
        { version: '0.1.0', endpoint: 'https://mcp.linear.app/mcp' },
        { version: '0.2.0', endpoint: 'https://mcp.linear.app/mcp', bearer: true },
      ],
    },
    {
      id: 'notion',
      releases: [
        { version: '0.1.0', endpoint: 'https://mcp.notion.com/mcp' },
        { version: '0.2.0', endpoint: 'https://mcp.notion.com/other' },
      ],
    },
  ],
}));

if (isMainThread) {
  await verifyReleases();
  console.log('verified plugin upgrade and rollback');
} else await import('../electron/agent-plugin-worker');

async function verifyReleases() {
  const { createAgentPluginStore, resolveMarketplaceApp } = await import(
    '@kite-ai/service/agent-plugins'
  );
  const { NativeAgentPlugins } = await import('../electron/native-agent-plugins');
  const { createNativeMarketplace } = await import('../electron/native-marketplace');
  const profilePath = process.argv[2];
  assert.ok(profilePath);
  const store = createAgentPluginStore(profilePath);
  const scope = { generation: 1, expectedStoreId: 'store', workspaceId: 'w' };
  let busy = false;
  const ports = createNativeMarketplace({
    profilePath,
    workerPath: import.meta.path,
    async fetch() {
      throw Error('unexpected network');
    },
    async publishMarketplace(intent) {
      if (intent.kind === 'remove' || intent.kind === 'disable' || intent.kind === 'component')
        store.prepareMarketplaceWithdrawal(intent)();
      else {
        if (busy) throw Error('plugin_update_active_work');
        store.prepareMarketplacePublication(intent)();
      }
    },
  });
  const owner = new NativeAgentPlugins(ports, (workspaceId) => ({
    workspaceId,
    generation: 1,
    storeId: 'store',
    selection: 1,
    sessionId: 'a',
  }));
  function input(entryId: string, version: string) {
    const { revision, context } = resolveMarketplaceApp(entryId, version);
    return {
      source: context.registryUrl,
      revision,
      files: new Map<string, Uint8Array>(),
      marketplace: { entryId, registry: context },
    };
  }
  try {
    const entryId = 'kite-apps:github';
    const seed = store.marketplaceRegistration(entryId, 'w');
    assert.ok(seed.state === 'installed');
    const initial = seed.plugin;
    assert.equal(initial.revision, input(entryId, '0.1.0').revision);
    const pluginId = initial.id;
    const serverId = managedPluginMcpServerId(pluginId, 'github');
    const credential = () =>
      createAgentPluginStore(profilePath).registryCredential('w', pluginId, serverId);
    const original = credential();
    assert.ok(original?.installInstance);
    const cold = () =>
      createAgentPluginStore(profilePath)
        .list('w')
        .find((p) => p.id === pluginId)!;
    const check = async () => {
      const reply = await owner.invoke({
        ...scope,
        method: 'settings.plugins.checkUpdate',
        pluginId,
      });
      assert.ok(reply?.kind === 'settings.plugins.inspection');
      assert.equal(reply.inspection.manifest.name, 'GitHub');
      assert.equal(reply.inspection.manifest.version, '0.10.0');
      return reply.inspection.inspectionId;
    };
    const commit = (inspectionId: string) =>
      owner.invoke({ ...scope, method: 'settings.plugins.update', inspectionId });
    const setEnabled = (enabled: boolean) =>
      owner.invoke({ ...scope, method: 'settings.plugins.setEnabled', pluginId, enabled });
    const cancelled = await check();
    await owner.invoke({ ...scope, method: 'settings.plugins.close' });
    await assert.rejects(commit(cancelled), /plugin_inspection_expired/);
    assert.equal(cold().revision, initial.revision);
    busy = true;
    const blocked = await check();
    await assert.rejects(commit(blocked), /plugin_update_active_work/);
    assert.equal(cold().revision, initial.revision);
    assert.deepEqual(credential(), original);
    busy = false;
    await assert.rejects(commit(blocked), /plugin_inspection_expired/);
    await setEnabled(false);
    const approved = await check();
    const result = await commit(approved);
    assert.ok(result?.kind === 'settings.plugins.list');
    assert.equal(result.bundledVersions?.[entryId], '0.10.0');
    const updated = result.plugins.find((p) => p.pluginId === pluginId)!;
    assert.equal(updated.manifest.version, '0.10.0');
    assert.equal(updated.rollbackVersion, '0.1.0');
    assert.equal(updated.rollbackRevision, initial.revision);
    assert.equal(cold().enabled, false);
    assert.equal(credential(), undefined);
    await assert.rejects(commit(approved), /plugin_inspection_expired/);
    await setEnabled(true);
    assert.equal(credential()?.installInstance, original.installInstance);
    assert.equal(credential()?.endpoint, original.endpoint);
    const revision = updated.revision;
    assert.equal(cold().revision, revision);
    assert.throws(
      () => store.stageMarketplaceUpdate(input(entryId, '0.2.0'), pluginId, revision, 'w'),
      /plugin_update_changed/,
    );
    const rollback = (targetRevision: string) =>
      owner.invoke({
        ...scope,
        method: 'settings.plugins.rollback',
        pluginId,
        revision,
        targetRevision,
      });
    await assert.rejects(rollback(input(entryId, '0.2.0').revision), /plugin_update_changed/);
    assert.equal(cold().revision, revision);
    const restored = await rollback(initial.revision);
    assert.ok(restored?.kind === 'settings.plugins.list');
    const previous = restored.plugins.find((p) => p.pluginId === pluginId)!;
    assert.equal(previous.manifest.version, '0.1.0');
    assert.equal(previous.rollbackVersion, undefined);
    assert.equal(cold().revision, initial.revision);
    assert.equal(credential()?.installInstance, original.installInstance);
    await commit(await check());
    assert.equal(cold().revision, revision);
    assert.equal(credential()?.installInstance, original.installInstance);

    // Same host with a new path, or the same endpoint with new credentials.
    // Check Main and Store independently, without sending an authorization.
    for (const id of ['kite-apps:notion', 'kite-apps:linear']) {
      const old = store.install(input(id, '0.1.0'), 'w');
      await assert.rejects(
        owner.invoke({ ...scope, method: 'settings.plugins.checkUpdate', pluginId: old.id }),
        /plugin_app_connection_changed/,
      );
      assert.throws(
        () => store.stageMarketplaceUpdate(input(id, '0.2.0'), old.id, old.revision, 'w'),
        /plugin_update_changed/,
      );
      assert.equal(
        createAgentPluginStore(profilePath)
          .list('w')
          .find((p) => p.id === old.id)?.revision,
        old.revision,
      );
    }
  } finally {
    await owner.close();
  }
}
