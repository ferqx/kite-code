import { expect, spyOn, test } from 'bun:test';
import { createHash } from 'node:crypto';
import {
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createCredentialVault, createTemporaryCredentialBackend } from '@kite-ai/agent/config';
import { managedPluginMcpServerId } from '@kite-ai/agent/mcp-entry';
import { registryInspection, resolveRegistryMcpOptions } from '../../src/agent-plugin-registry';
import { createAgentPluginStore } from '../../src/agent-plugin-store';
import { createRegistryMcpCredentials } from '../../src/registry-mcp-credentials';
import {
  createRegistryPackageEnvironment,
  type RegistryEnvironmentTarget,
} from '../../src/registry-package-environment';

const source = 'https://github.com/example/market';
const revision = '1'.repeat(40);
const next = '2'.repeat(40);
const manifestSchema = 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json';
const mcpSchema = 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json';

function expectFreshReinstallation(
  original: ReturnType<ReturnType<typeof createAgentPluginStore>['install']>,
  reinstall: () => typeof original,
) {
  const before = Date.now();
  const result = reinstall();
  expect(result.installedAt!).toBeGreaterThanOrEqual(before);
  expect(result.installedAt!).toBeLessThanOrEqual(Date.now());
  expect(result).toEqual({
    ...original,
    installedAt: result.installedAt,
    updatedAt: result.installedAt,
  });
}

function portablePack(name: string, text: string) {
  return new Map([
    ['plugin.json', Buffer.from(JSON.stringify({ $schema: manifestSchema, name }))],
    [
      'skills/read-docs/SKILL.md',
      Buffer.from(`---\nname: read-docs\ndescription: read docs\n---\n${text}\n`),
    ],
    ['skills/read-docs/example.txt', Buffer.from(text)],
    [
      'mcp.json',
      Buffer.from(
        JSON.stringify({
          $schema: mcpSchema,
          mcpServers: { docs: { type: 'streamable-http', url: 'https://mcp.example.com' } },
        }),
      ),
    ],
  ]);
}

test('Marketplace pins sibling installs independently and keeps exact skill recovery across updates', () => {
  const profile = realpathSync.native(mkdtempSync(join(tmpdir(), 'kite-market-installation-')));
  try {
    const store = createAgentPluginStore(profile);
    const input = (entryId: string, snapshot: string, content: string) => ({
      source,
      revision: snapshot,
      files: portablePack(entryId.split(':')[1]!, content),
      marketplace: { entryId, options: {} },
    });
    const left = store.install(input('git:left', revision, 'Old package content'));
    const right = store.install(input('git:right', revision, 'Independent package'));
    const known = store.skills('a').find((skill) => skill.path.includes(left.id))!;
    const observed = store.mcpSources('a').find((item) => item.pluginId === left.id)!;
    expect(known.path).toContain(join('skills', 'read-docs'));
    expect(observed).toMatchObject({ url: 'https://mcp.example.com/' });
    expect(store.install(input('git:left', revision, 'Old package content'))).toEqual(left);
    expect(store.registration('example/market').state).toBe('absent');
    expect(store.marketplaceRegistration('git:right')).toMatchObject({
      state: 'installed',
      plugin: right,
    });

    store.setEnabled(left.id, false);
    const disabled = createAgentPluginStore(profile);
    expect(disabled.list().find(({ id }) => id === left.id)?.enabled).toBe(false);
    expect(disabled.skills('a').map(({ path }) => path)).not.toContain(known.path);
    expect(disabled.mcpSources('b').some(({ pluginId }) => pluginId === left.id)).toBe(false);
    expect(() =>
      disabled.update(
        { ...input('git:left', next, 'Changed'), files: new Map() },
        left.id,
        revision,
      ),
    ).toThrow();
    expect(disabled.marketplaceRegistration('git:left')).toMatchObject({ plugin: { revision } });

    const candidate = input('git:left', next, 'New package content');
    expect(() =>
      disabled.update(candidate, left.id, revision, undefined, undefined, () => {
        throw Error('work_started_after_staging');
      }),
    ).toThrow('work_started_after_staging');
    expect(disabled.marketplaceRegistration('git:left')).toMatchObject({ plugin: { revision } });
    disabled.update(candidate, left.id, revision);
    expect(disabled.list().find(({ id }) => id === left.id)?.enabled).toBe(false);
    disabled.setEnabled(left.id, true);
    expect(
      disabled.mcpSources('a').find(({ pluginId }) => pluginId === left.id)?.revision,
    ).not.toBe(observed.revision);
    const [old] = disabled.recoverSkills([
      { id: known.id, path: known.pluginSnapshotPath!, digest: known.digest! },
    ]);
    expect(readFileSync(join(old!.path, 'example.txt'), 'utf8')).toBe('Old package content');
    expect(readFileSync(join(known.path, 'example.txt'), 'utf8')).toBe('Old package content');
    const newSkill = disabled.skills('a').find(({ id }) => id === known.id)!;
    expect(readFileSync(join(newSkill.path, 'example.txt'), 'utf8')).toBe('New package content');
    const candidateMcp = disabled.mcpSources('a').find(({ pluginId }) => pluginId === left.id)!;
    expect(() => disabled.rollback(left.id, revision)).toThrow('plugin_update_changed');
    expect(disabled.rollback(left.id, next)).toMatchObject({ revision, enabled: true });
    expect(
      disabled.mcpSources('a').find(({ pluginId }) => pluginId === left.id)?.revision,
    ).not.toBe(candidateMcp.revision);
    expect(disabled.skills('a').find(({ id }) => id === known.id)?.path).toBe(known.path);
    disabled.remove(left.id);
    expect(disabled.list()).toEqual([right]);
    expect(() =>
      disabled.recoverSkills([
        { id: known.id, path: known.pluginSnapshotPath!, digest: known.digest! },
      ]),
    ).toThrow('plugin_skill_snapshot_unavailable');
  } finally {
    rmSync(profile, { recursive: true, force: true });
  }
});

test.each([
  'codex',
  'claude',
])('an installed %s format record stays manageable without starting its old MCP', (format) => {
  const profile = realpathSync.native(mkdtempSync(join(tmpdir(), 'kite-market-retired-format-')));
  try {
    const store = createAgentPluginStore(profile);
    const entryId = `${format}:retired`;
    const plugin = store.install({
      source,
      revision,
      files: portablePack('retired', 'Retained skill'),
      marketplace: { entryId, options: {} },
    });
    expect(store.mcpSources('a')).toHaveLength(1);
    const root = join(profile, 'agent-plugins', plugin.id);
    const active = join(root, '.kite-plugin', 'current.json');
    const current = { ...JSON.parse(readFileSync(active, 'utf8')), packageFormat: format };
    const sealed = join(root, 'versions', `${revision}-${current.content}`, '.kite-plugin');
    writeFileSync(active, JSON.stringify(current));
    writeFileSync(join(sealed, 'current.json'), JSON.stringify(current));
    const provenance = join(sealed, 'files.json');
    writeFileSync(
      provenance,
      JSON.stringify({ ...JSON.parse(readFileSync(provenance, 'utf8')), packageFormat: format }),
    );
    const reopened = createAgentPluginStore(profile);
    expect(reopened.list()).toEqual([
      expect.objectContaining({
        id: plugin.id,
        marketplaceEntryId: entryId,
        skills: plugin.skills,
        mcp: [{ name: 'docs', transport: 'streamable-http' }],
        diagnostics: expect.arrayContaining([{ code: 'plugin_package_format_retired' }]),
      }),
    ]);
    expect(reopened.mcpSources('a')).toEqual([]);
    expect(reopened.skills('a')).toHaveLength(1);
    expect(reopened.setEnabled(plugin.id, false).enabled).toBe(false);
    reopened.remove(plugin.id);
    expect(reopened.list()).toEqual([]);
  } finally {
    rmSync(profile, { recursive: true, force: true });
  }
});

test('Registry options can publish a managed logical install without a plugin manifest or raw Registry document', () => {
  const profile = realpathSync.native(mkdtempSync(join(tmpdir(), 'kite-market-registry-')));
  try {
    const serverName = 'io.github.example/verified';
    const registryUrl = 'https://registry.modelcontextprotocol.io';
    const version = '1.0.0';
    const ready = resolveRegistryMcpOptions(
      {
        name: serverName,
        version,
        remotes: [{ type: 'streamable-http', url: 'https://mcp.example.com/tools' }],
      },
      { serverName, version },
    )[0]!;
    if (ready.status !== 'ready') throw Error('test option did not resolve');
    const prepared = registryInspection({
      registryUrl,
      serverName,
      version,
      optionId: ready.id,
      kind: ready.kind,
      component: ready.component,
    });
    const store = createAgentPluginStore(profile);
    const entryId = `mcp-registry:${serverName}`;
    const installed = store.install({
      source: registryUrl,
      revision: prepared.revision,
      files: new Map(),
      marketplace: { entryId, registry: prepared.context },
    });
    expect(createAgentPluginStore(profile).mcpSources('a')).toEqual([
      expect.objectContaining({ pluginId: installed.id, url: 'https://mcp.example.com/tools' }),
    ]);
    const agentPlugins = join(profile, 'agent-plugins');
    const versions = join(agentPlugins, installed.id, 'versions');
    const snapshot = join(versions, readdirSync(versions)[0]!);
    expect(() => readFileSync(join(snapshot, 'plugin.json'))).toThrow();
    const context = join(snapshot, '.kite-plugin', 'marketplace.json');
    writeFileSync(context, readFileSync(context, 'utf8').replace('/tools', '/wrong'));
    expect(store.mcpSources('a')).toEqual([]);
    const data = join(agentPlugins, '.kite-plugin-state', installed.id, 'data');
    mkdirSync(data, { recursive: true });
    writeFileSync(join(data, 'state'), 'saved');
    store.remove(installed.id, false);
    expect(store.list()).toEqual([]);
    expect(() => readFileSync(join(data, 'state'))).toThrow();
  } finally {
    rmSync(profile, { recursive: true, force: true });
  }
});

test('a cold Marketplace reinstall cannot adopt runtime data from an interrupted discard', () => {
  const profile = realpathSync.native(mkdtempSync(join(tmpdir(), 'kite-market-discard-')));
  try {
    const input = (name: string) => ({
      source,
      revision,
      files: portablePack(name, name),
      marketplace: { entryId: `git:${name}`, options: {} },
    });
    const store = createAgentPluginStore(profile);
    const plugin = store.install(input('discard'));
    const sibling = store.install(input('keep'));
    const root = join(profile, 'agent-plugins');
    const state = (id: string) => join(root, '.kite-plugin-state', id);
    const pointer = (id: string) => join(root, id, '.kite-plugin', 'current.json');
    const owner = (id: string) =>
      createHash('sha256')
        .update(readFileSync(pointer(id)))
        .digest('hex');
    const originalOwner = owner(plugin.id);
    const siblingPointer = readFileSync(pointer(sibling.id));
    const intent = join(state(plugin.id), 'discard-data.json');
    const data = join(state(plugin.id), 'data');
    const siblingData = join(state(sibling.id), 'data');
    mkdirSync(siblingData, { recursive: true });
    writeFileSync(join(siblingData, 'retained'), 'sibling runtime data');
    writeFileSync(state(plugin.id), 'invalid private state directory');
    expect(() => store.remove(plugin.id, false)).toThrow('plugin_store_write_denied');
    expect(store.marketplaceRegistration(input('discard').marketplace.entryId)).toEqual({
      state: 'installed',
      plugin,
    });
    expect(owner(plugin.id)).toBe(originalOwner);
    expect(readFileSync(state(plugin.id), 'utf8')).toBe('invalid private state directory');
    rmSync(state(plugin.id));
    mkdirSync(state(plugin.id));
    writeFileSync(data, 'temporarily invalid data path');

    expect(() => store.remove(plugin.id, false)).toThrow('plugin_removed_data_pending');
    expect(lstatSync(pointer(plugin.id), { throwIfNoEntry: false })).toBeUndefined();
    const originalIntent = readFileSync(intent);
    expect(JSON.parse(originalIntent.toString())).toEqual({ registration: originalOwner });
    const cold = createAgentPluginStore(profile);
    expect(cold.marketplaceRegistration(input('discard').marketplace.entryId)).toEqual({
      state: 'absent',
    });
    expect(cold.mcpSources('a').map(({ pluginId }) => pluginId)).toEqual([sibling.id]);
    expect(() => cold.install(input('discard'))).toThrow('plugin_removed_data_pending');
    expect(() => cold.remove(plugin.id)).toThrow('plugin_removed_data_pending');
    expect(lstatSync(pointer(plugin.id), { throwIfNoEntry: false })).toBeUndefined();
    expect(readFileSync(data, 'utf8')).toBe('temporarily invalid data path');
    expect(readFileSync(intent)).toEqual(originalIntent);

    // The operator fixes the invalid directory. Any residual data there still belongs to the discard.
    rmSync(data);
    mkdirSync(data);
    writeFileSync(join(data, 'old'), 'must not reach the new installation');
    expectFreshReinstallation(plugin, () =>
      createAgentPluginStore(profile).install(input('discard')),
    );
    expect(lstatSync(data, { throwIfNoEntry: false })).toBeUndefined();
    expect(lstatSync(intent, { throwIfNoEntry: false })).toBeUndefined();
    const currentOwner = owner(plugin.id);
    expect(currentOwner).not.toBe(originalOwner);

    // A crash before withdrawal leaves a provably current installation and its earlier intent.
    writeFileSync(intent, JSON.stringify({ registration: currentOwner }));
    mkdirSync(data);
    writeFileSync(join(data, 'retained'), 'keep after reconsidering');
    cold.remove(plugin.id, true);
    expect(lstatSync(intent, { throwIfNoEntry: false })).toBeUndefined();
    expectFreshReinstallation(plugin, () =>
      createAgentPluginStore(profile).install(input('discard')),
    );
    expect(readFileSync(join(data, 'retained'), 'utf8')).toBe('keep after reconsidering');
    expect(readFileSync(pointer(sibling.id))).toEqual(siblingPointer);
    expect(readFileSync(join(siblingData, 'retained'), 'utf8')).toBe('sibling runtime data');
  } finally {
    rmSync(profile, { recursive: true, force: true });
  }
});

test('a new explicit remove supersedes a pre-withdrawal discard after disable or update', () => {
  const profile = realpathSync.native(mkdtempSync(join(tmpdir(), 'kite-market-discard-revise-')));
  try {
    const store = createAgentPluginStore(profile);
    for (const change of ['disable', 'update'] as const) {
      const entryId = `git:${change}`;
      const input = {
        source,
        revision,
        files: portablePack(change, 'Original snapshot'),
        marketplace: { entryId, options: {} },
      };
      const plugin = store.install(input);
      const root = join(profile, 'agent-plugins');
      const current = join(root, plugin.id, '.kite-plugin', 'current.json');
      const state = join(root, '.kite-plugin-state', plugin.id);
      const receipt = join(state, 'discard-data.json');
      const data = join(state, 'data');
      const original = readFileSync(current);
      const earlier = JSON.stringify({
        registration: createHash('sha256').update(original).digest('hex'),
      });
      mkdirSync(data, { recursive: true });
      writeFileSync(join(data, 'saved'), change);

      // Neither an unrecognized receipt nor a shared file is authority to remove an active install.
      writeFileSync(receipt, JSON.stringify({ version: 2, ...JSON.parse(earlier) }));
      expect(() => store.remove(plugin.id, true)).toThrow('plugin_store_write_denied');
      expect(readFileSync(current)).toEqual(original);
      rmSync(receipt);
      const shared = join(state, 'unrelated');
      writeFileSync(shared, earlier);
      linkSync(shared, receipt);
      expect(() => store.remove(plugin.id, false)).toThrow('plugin_store_write_denied');
      expect(readFileSync(receipt, 'utf8')).toBe(earlier);
      expect(readFileSync(shared, 'utf8')).toBe(earlier);
      expect(readFileSync(current)).toEqual(original);
      rmSync(receipt);
      writeFileSync(receipt, earlier);

      if (change === 'disable') store.setEnabled(plugin.id, false);
      else
        store.update(
          { ...input, revision: next, files: portablePack(change, 'Updated snapshot') },
          plugin.id,
          revision,
        );
      expect(readFileSync(current)).not.toEqual(original);
      expect(readFileSync(receipt, 'utf8')).toBe(earlier);
      const cold = createAgentPluginStore(profile);
      cold.remove(plugin.id, change === 'disable');
      expect(cold.marketplaceRegistration(entryId)).toEqual({ state: 'absent' });
      expect(lstatSync(receipt, { throwIfNoEntry: false })).toBeUndefined();
      if (change === 'disable') expect(readFileSync(join(data, 'saved'), 'utf8')).toBe(change);
      else expect(lstatSync(data, { throwIfNoEntry: false })).toBeUndefined();
    }
  } finally {
    rmSync(profile, { recursive: true, force: true });
  }
});

test('a damaged owner cannot make an existing Marketplace registration eligible for data cleanup', () => {
  const profile = realpathSync.native(mkdtempSync(join(tmpdir(), 'kite-market-owner-damage-')));
  try {
    const store = createAgentPluginStore(profile);
    const entryId = 'git:owner-damage';
    const plugin = store.install({
      source,
      revision,
      files: portablePack('owner-damage', 'Original snapshot'),
      marketplace: { entryId, options: {} },
    });
    const root = join(profile, 'agent-plugins');
    const metadata = join(root, plugin.id, '.kite-plugin');
    const current = join(metadata, 'current.json');
    const owner = join(metadata, 'owner');
    const versions = join(root, plugin.id, 'versions');
    const state = join(root, '.kite-plugin-state', plugin.id);
    const receipt = join(state, 'discard-data.json');
    const saved = join(state, 'data', 'saved');
    const original = readFileSync(current);
    const originalOwner = readFileSync(owner);
    const originalVersions = readdirSync(versions);
    const intent = JSON.stringify({
      registration: createHash('sha256').update(original).digest('hex'),
    });
    mkdirSync(join(state, 'data'), { recursive: true });
    writeFileSync(saved, 'original data');
    writeFileSync(receipt, intent);
    writeFileSync(owner, 'damaged owner');

    const cold = createAgentPluginStore(profile);
    expect(cold.marketplaceRegistration(entryId)).toEqual({ state: 'damaged' });
    expect(() => cold.remove(plugin.id, false)).toThrow('plugin_store_current_damaged');
    expect(readFileSync(current)).toEqual(original);
    expect(readdirSync(versions)).toEqual(originalVersions);
    expect(readFileSync(receipt, 'utf8')).toBe(intent);
    expect(readFileSync(saved, 'utf8')).toBe('original data');
    writeFileSync(owner, originalOwner);
    expect(cold.marketplaceRegistration(entryId)).toEqual({ state: 'installed', plugin });
  } finally {
    rmSync(profile, { recursive: true, force: true });
  }
});

test('keeping legacy Marketplace data preserves the original STDIO data directory without merging', () => {
  const profile = realpathSync.native(mkdtempSync(join(tmpdir(), 'kite-market-keep-data-')));
  try {
    const files = portablePack('legacy-data', 'Legacy package');
    files.set('server.js', Buffer.from('export {};'));
    files.set(
      'mcp.json',
      Buffer.from(
        JSON.stringify({
          $schema: mcpSchema,
          mcpServers: {
            docs: { type: 'stdio', command: 'node', args: ['./server.js'], cwd: `\${PLUGIN_DATA}` },
          },
        }),
      ),
    );
    const entryId = 'git:legacy-data';
    const input = {
      source,
      revision,
      files,
      marketplace: { entryId, options: {} },
    };
    const store = createAgentPluginStore(profile);
    const plugin = store.install(input);
    const root = join(profile, 'agent-plugins');
    const legacy = join(root, plugin.id, 'data');
    const sidecar = join(root, '.kite-plugin-state', plugin.id, 'data');
    const current = join(root, plugin.id, '.kite-plugin', 'current.json');
    const original = readFileSync(current);
    mkdirSync(legacy);
    writeFileSync(join(legacy, 'owner'), 'legacy runtime data');
    expect(store.mcpSources('a')).toMatchObject([{ stdio: { cwd: legacy } }]);

    mkdirSync(sidecar, { recursive: true });
    writeFileSync(join(sidecar, 'owner'), 'independent sidecar data');
    expect(() => store.remove(plugin.id, true)).toThrow('plugin_data_location_conflict');
    expect(readFileSync(current)).toEqual(original);
    expect(store.mcpSources('a')).toMatchObject([{ stdio: { cwd: legacy } }]);
    expect(readFileSync(join(legacy, 'owner'), 'utf8')).toBe('legacy runtime data');
    expect(readFileSync(join(sidecar, 'owner'), 'utf8')).toBe('independent sidecar data');

    rmSync(sidecar, { recursive: true });
    store.remove(plugin.id, true);
    expect(store.marketplaceRegistration(entryId)).toEqual({ state: 'absent' });
    expect(lstatSync(legacy, { throwIfNoEntry: false })).toBeUndefined();
    expect(readFileSync(join(sidecar, 'owner'), 'utf8')).toBe('legacy runtime data');
    const cold = createAgentPluginStore(profile);
    expectFreshReinstallation(plugin, () => cold.install(input));
    expect(cold.mcpSources('a')).toMatchObject([{ stdio: { cwd: sidecar } }]);
    expect(readFileSync(join(sidecar, 'owner'), 'utf8')).toBe('legacy runtime data');
  } finally {
    rmSync(profile, { recursive: true, force: true });
  }
});

test('Marketplace withdrawal fences the exact previous record and defers physical cleanup', () => {
  const profile = realpathSync.native(mkdtempSync(join(tmpdir(), 'kite-market-withdraw-')));
  try {
    const input = {
      source,
      revision,
      files: portablePack('withdraw', 'Original snapshot'),
      marketplace: { entryId: 'git:withdraw', options: {} },
    };
    const store = createAgentPluginStore(profile);
    const plugin = store.install(input);
    const sourceRevision = store.mcpSources('a')[0]!.revision;
    const connection = {
      pluginId: plugin.id,
      serverId: managedPluginMcpServerId(plugin.id, 'docs'),
      workspaceId: 'a',
      revision: sourceRevision,
    };
    const root = join(profile, 'agent-plugins');
    const active = join(root, plugin.id);
    const privateRoot = join(root, '.kite-plugin-state');
    const state = join(privateRoot, plugin.id);
    const data = join(state, 'data');
    const saved = join(data, 'saved');
    const intent = join(state, 'discard-data.json');
    const previousRemove = store.stageMarketplaceWithdrawal(plugin.id, 'remove', false)!;
    const disable = store.stageMarketplaceWithdrawal(plugin.id, 'disable')!;
    expect(disable).toMatchObject({ kind: 'disable', previousRevision: revision });
    const disableCurrent = store.prepareMarketplaceWithdrawal(disable);
    expect(disableCurrent.matchesCurrentSource(connection)).toBe(true);
    expect(disableCurrent.matchesCurrentSource({ ...connection, revision: next })).toBe(false);
    expect(disableCurrent.readPublication()).toBe('unchanged');
    disableCurrent(() => expect(store.mcpSources('a')).toHaveLength(1));
    expect(disableCurrent.readPublication()).toBe('published');
    expect(store.mcpSources('a')).toEqual([]);
    expect(store.stageMarketplaceWithdrawal(plugin.id, 'disable')).toBeUndefined();
    expect(() => store.prepareMarketplaceWithdrawal(previousRemove)).toThrow(
      'plugin_update_changed',
    );

    const plan = store.stageMarketplaceWithdrawal(plugin.id, 'remove', false);
    if (plan?.kind !== 'remove') throw Error('expected_marketplace_removal');
    const publish = store.prepareMarketplaceWithdrawal(plan);
    const parked = join(privateRoot, `retired-${plugin.id}-${plan.removalId}`);
    const current = (container: string) => join(container, '.kite-plugin', 'current.json');
    const original = readFileSync(current(active));
    mkdirSync(data, { recursive: true });
    writeFileSync(saved, 'discard only after publication');
    expect(publish.readPublication()).toBe('unchanged');
    expect(publish.matchesCurrentSource(connection)).toBe(false);
    mkdirSync(parked);
    expect(publish.readPublication()).toBe('unknown');
    expect(() => publish()).toThrow('plugin_update_changed');
    expect(readFileSync(current(active))).toEqual(original);
    expect(lstatSync(intent, { throwIfNoEntry: false })).toBeUndefined();
    rmSync(parked, { recursive: true });

    publish(() => {
      expect(readFileSync(current(active))).toEqual(original);
      expect(readFileSync(saved, 'utf8')).toBe('discard only after publication');
      expect(JSON.parse(readFileSync(intent, 'utf8'))).toEqual({
        registration: plan.previousRecord,
      });
    });
    expect(publish.readPublication()).toBe('published');
    expect(store.marketplaceRegistration(input.marketplace.entryId)).toEqual({ state: 'absent' });
    expect(readFileSync(current(parked))).toEqual(original);
    expect(readFileSync(saved, 'utf8')).toBe('discard only after publication');

    writeFileSync(
      current(parked),
      JSON.stringify({ ...JSON.parse(original.toString()), enabled: true }),
    );
    expect(publish.readPublication()).toBe('unknown');
    expect(() => store.finishMarketplaceRemoval(plan)).toThrow('plugin_update_changed');
    expect(readFileSync(saved, 'utf8')).toBe('discard only after publication');
    writeFileSync(current(parked), original);
    createAgentPluginStore(profile).finishMarketplaceRemoval(plan);
    expect(lstatSync(parked, { throwIfNoEntry: false })).toBeUndefined();
    expect(lstatSync(data, { throwIfNoEntry: false })).toBeUndefined();
    expect(lstatSync(intent, { throwIfNoEntry: false })).toBeUndefined();
    expect(publish.readPublication()).toBe('unknown');
    store.install(input);
    mkdirSync(data);
    writeFileSync(saved, 'belongs to the new installation');
    expect(() => store.finishMarketplaceRemoval(plan)).toThrow('plugin_update_changed');
    expect(readFileSync(saved, 'utf8')).toBe('belongs to the new installation');
  } finally {
    rmSync(profile, { recursive: true, force: true });
  }
});

test('staged Marketplace removal preserves legacy data and can recover an already parked discard', () => {
  const profile = realpathSync.native(mkdtempSync(join(tmpdir(), 'kite-market-finish-')));
  try {
    const input = {
      source,
      revision,
      files: portablePack('finish', 'Original snapshot'),
      marketplace: { entryId: 'git:finish', options: {} },
    };
    const store = createAgentPluginStore(profile);
    const plugin = store.install(input);
    const root = join(profile, 'agent-plugins');
    const legacy = join(root, plugin.id, 'data');
    const state = join(root, '.kite-plugin-state', plugin.id);
    const data = join(state, 'data');
    const saved = join(data, 'saved');
    const keep = store.stageMarketplaceWithdrawal(plugin.id, 'remove');
    if (keep?.kind !== 'remove') throw Error('expected_marketplace_removal');
    const publishKeep = store.prepareMarketplaceWithdrawal(keep);
    mkdirSync(legacy);
    writeFileSync(join(legacy, 'saved'), 'original legacy data');
    mkdirSync(data, { recursive: true });
    writeFileSync(saved, 'independent data');
    let beforeWrite = 0;
    expect(() => publishKeep(() => beforeWrite++)).toThrow('plugin_data_location_conflict');
    expect(beforeWrite).toBe(0);
    expect(publishKeep.readPublication()).toBe('unchanged');
    expect(readFileSync(saved, 'utf8')).toBe('independent data');
    expect(readFileSync(join(legacy, 'saved'), 'utf8')).toBe('original legacy data');
    rmSync(data, { recursive: true });

    publishKeep(() => beforeWrite++);
    expect(beforeWrite).toBe(1);
    expect(publishKeep.readPublication()).toBe('published');
    expect(readFileSync(saved, 'utf8')).toBe('original legacy data');
    store.finishMarketplaceRemoval(keep);
    expect(readFileSync(saved, 'utf8')).toBe('original legacy data');

    store.install(input);
    const discard = store.stageMarketplaceWithdrawal(plugin.id, 'remove', false);
    if (discard?.kind !== 'remove') throw Error('expected_marketplace_removal');
    const publishDiscard = store.prepareMarketplaceWithdrawal(discard);
    publishDiscard();
    expect(publishDiscard.readPublication()).toBe('published');
    expect(readFileSync(saved, 'utf8')).toBe('original legacy data');
    // The paired caller lost the positive reply before it could run its Worker.
    createAgentPluginStore(profile).install(input);
    expect(lstatSync(data, { throwIfNoEntry: false })).toBeUndefined();
    expect(() => store.finishMarketplaceRemoval(discard)).toThrow('plugin_update_changed');
  } finally {
    rmSync(profile, { recursive: true, force: true });
  }
});

test('a staged Marketplace update keeps the pointer and rejects stale intent before and after preparation', () => {
  const profile = realpathSync.native(mkdtempSync(join(tmpdir(), 'kite-market-publish-')));
  const installedAt = 1_800_000_000_000;
  let now = installedAt;
  const clock = spyOn(Date, 'now').mockImplementation(() => now);
  try {
    const store = createAgentPluginStore(profile);
    const observer = createAgentPluginStore(profile);
    const input = (revision: string, body: string) => ({
      source,
      revision,
      files: portablePack('staged', body),
      marketplace: { entryId: 'git:staged', options: {} },
    });
    const original = store.install(input(revision, 'Original'));
    expect(original).toMatchObject({ installedAt, updatedAt: installedAt });
    const current = join(profile, 'agent-plugins', original.id, '.kite-plugin', 'current.json');
    expect(JSON.parse(readFileSync(current, 'utf8'))).toMatchObject({
      installedAt,
      updatedAt: installedAt,
    });
    now += 100;
    expect(store.install(input(revision, 'Original'))).toEqual(original);
    const data = join(profile, 'agent-plugins', '.kite-plugin-state', original.id, 'data');
    mkdirSync(data, { recursive: true });
    const dataFile = join(data, 'user-state.txt');
    writeFileSync(dataFile, 'Persistent state');
    const [oldSkill] = store.skills('w');
    const proposed = input(next, 'Next');
    const first = store.stageMarketplaceUpdate(proposed, original.id, revision);
    if (first.kind !== 'staged') throw Error('candidate staging failed');
    expect(observer.list()).toEqual([original]);
    const stale = observer.prepareMarketplacePublication(first.publication);
    const workspaceId = 'w';
    const oldSource = store.mcpSources(workspaceId)[0]!;
    const carrierSource = {
      pluginId: original.id,
      workspaceId,
      serverId: managedPluginMcpServerId(original.id, oldSource.name),
      revision: oldSource.revision,
    };
    expect(stale.readPublication()).toBe('unchanged');
    expect(stale.matchesCurrentSource(carrierSource)).toBe(true);
    expect(stale.matchesCurrentSource({ ...carrierSource, revision: 'other' })).toBe(false);
    expect(stale.matchesCurrentSource({ ...carrierSource, serverId: 'other' })).toBe(false);
    store.setEnabled(original.id, false);
    expect(() => observer.prepareMarketplacePublication(first.publication)).toThrow(
      'plugin_update_changed',
    );
    let staleWriteStarted = false;
    expect(() =>
      stale(() => {
        staleWriteStarted = true;
      }),
    ).toThrow('plugin_update_changed');
    expect(staleWriteStarted).toBe(false);
    expect(stale.readPublication()).toBe('unknown');
    expect(observer.list()[0]).toMatchObject({
      revision,
      enabled: false,
      installedAt,
      updatedAt: installedAt,
    });

    // The candidate was already staged while enabled. Publish it using the current disabled state.
    const second = store.stageMarketplaceUpdate(proposed, original.id, revision);
    if (second.kind !== 'staged') throw Error('candidate restaging failed');
    expect(second.publication.candidateContent).toBe(first.publication.candidateContent);
    const importContext = (revision: string, content: string) =>
      join(
        profile,
        'agent-plugins',
        original.id,
        'versions',
        `${revision}-${content}`,
        '.kite-plugin',
        'marketplace.json',
      );
    const nextContext = importContext(next, second.publication.candidateContent);
    const archiveRecord = JSON.parse(
      readFileSync(join(dirname(nextContext), 'current.json'), 'utf8'),
    );
    expect(archiveRecord.installedAt).toBeUndefined();
    expect(archiveRecord.updatedAt).toBeUndefined();
    const nextContextBytes = readFileSync(nextContext);
    writeFileSync(nextContext, '{"standaloneSkill":"different"}');
    expect(() => observer.prepareMarketplacePublication(second.publication)).toThrow(
      'plugin_update_changed',
    );
    expect(observer.list()[0]?.revision).toBe(revision);
    writeFileSync(nextContext, nextContextBytes);
    const commit = observer.prepareMarketplacePublication(second.publication);
    expect(commit.readPublication()).toBe('unchanged');
    expect(commit.matchesCurrentSource(carrierSource)).toBe(false);
    const updatedAt = now + 100;
    expect(
      commit(() => {
        now = updatedAt;
      }),
    ).toBeUndefined();
    expect(commit.readPublication()).toBe('published');
    expect(observer.list()[0]).toMatchObject({
      revision: next,
      enabled: false,
      rollbackAvailable: true,
      rollbackRevision: revision,
      installedAt,
      updatedAt,
    });
    expect(observer.skills('w')).toEqual([]);
    expect(() => commit()).toThrow('plugin_update_changed');
    expect(readFileSync(join(oldSkill!.path, 'example.txt'), 'utf8')).toBe('Original');
    expect(store.stageMarketplaceUpdate(proposed, original.id, next)).toEqual({
      kind: 'unchanged',
    });
    expect(observer.list()[0]?.updatedAt).toBe(updatedAt);

    const oldResource = join(oldSkill!.path, 'example.txt');
    expect(() => store.stageMarketplaceRollback(original.id, next, 'f'.repeat(40))).toThrow(
      'plugin_update_changed',
    );
    writeFileSync(oldResource, 'Damaged before rollback preparation');
    expect(() => store.stageMarketplaceRollback(original.id, next)).toThrow(
      'plugin_mcp_snapshot_unavailable',
    );
    writeFileSync(oldResource, 'Original');
    const stagedRollback = store.stageMarketplaceRollback(original.id, next, revision);
    expect(stagedRollback.candidateRevision).toBe(revision);
    expect(() =>
      observer.prepareMarketplacePublication({
        ...stagedRollback,
        candidateContent: 'f'.repeat(64),
      }),
    ).toThrow('plugin_rollback_unavailable');
    const rollback = observer.prepareMarketplacePublication(stagedRollback);
    expect(observer.list()[0]?.revision).toBe(next);
    const oldContext = importContext(revision, stagedRollback.candidateContent);
    const oldContextBytes = readFileSync(oldContext);
    writeFileSync(oldContext, '{}');
    let rollbackWriteStarted = false;
    expect(() =>
      rollback(() => {
        rollbackWriteStarted = true;
      }),
    ).toThrow('plugin_rollback_unavailable');
    expect(rollbackWriteStarted).toBe(false);
    expect(rollback.readPublication()).toBe('unchanged');
    expect(observer.list()[0]?.revision).toBe(next);
    writeFileSync(oldContext, oldContextBytes);
    const verifiedRollback = observer.prepareMarketplacePublication(stagedRollback);
    now += 200;
    expect(verifiedRollback()).toBeUndefined();
    expect(verifiedRollback.readPublication()).toBe('published');
    expect(commit.readPublication()).toBe('unknown');
    expect(observer.list()[0]).toMatchObject({
      revision,
      enabled: false,
      installedAt,
      updatedAt: now,
    });
    store.setEnabled(original.id, true);
    expect(observer.list()[0]?.updatedAt).toBe(now);
    expect(observer.skills('w')[0]?.path).toBe(oldSkill!.path);
    expect(readFileSync(dataFile, 'utf8')).toBe('Persistent state');

    now += 100;
    expect(store.update(proposed, original.id, revision)).toMatchObject({
      installedAt,
      updatedAt: now,
    });
    now += 100;
    expect(store.rollback(original.id, next)).toMatchObject({
      installedAt,
      updatedAt: now,
    });
    const {
      installedAt: _initial,
      updatedAt: _latest,
      ...legacy
    } = JSON.parse(readFileSync(current, 'utf8'));
    writeFileSync(current, JSON.stringify(legacy));
    expect(observer.list()[0]?.installedAt).toBeUndefined();
    expect(observer.list()[0]?.updatedAt).toBeUndefined();
    now += 100;
    const updatedLegacy = store.update(proposed, original.id, revision);
    expect(updatedLegacy.installedAt).toBeUndefined();
    expect(updatedLegacy.updatedAt).toBe(now);

    const rootPackage = {
      source: 'example/clock-root',
      revision,
      files: new Map([
        [
          'plugin.json',
          Buffer.from(
            JSON.stringify({
              $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
              name: 'clock-root',
            }),
          ),
        ],
      ]),
    };
    now += 100;
    const rootInstalled = store.install(rootPackage);
    expect(rootInstalled).toMatchObject({ installedAt: now, updatedAt: now });
    const rootInstalledAt = now;
    now += 100;
    const rootUpdated = store.update(
      { ...rootPackage, revision: next },
      rootInstalled.id,
      revision,
    );
    expect(rootUpdated).toMatchObject({ installedAt: rootInstalledAt, updatedAt: now });
    expect(
      JSON.parse(
        readFileSync(
          join(profile, 'agent-plugins', 'clock-root', '.kite-plugin', 'current.json'),
          'utf8',
        ),
      ),
    ).toMatchObject({ installedAt: rootInstalledAt, updatedAt: now });
  } finally {
    clock.mockRestore();
    rmSync(profile, { recursive: true, force: true });
  }
});

test('Marketplace publication keeps the original version when staged Skill resources change', () => {
  const profile = realpathSync.native(mkdtempSync(join(tmpdir(), 'kite-market-snapshot-proof-')));
  try {
    const store = createAgentPluginStore(profile);
    const observer = createAgentPluginStore(profile);
    const input = (pin: string, resource: string) => ({
      source,
      revision: pin,
      files: portablePack('snapshot-proof', resource),
      marketplace: { entryId: 'git:snapshot-proof', options: {} },
    });
    const installed = store.install(input(revision, 'Original'));
    const original = join(store.skills('w')[0]!.path, 'example.txt');
    const data = join(profile, 'agent-plugins', '.kite-plugin-state', installed.id, 'data');
    mkdirSync(data, { recursive: true });
    const userFile = join(data, 'persistent.txt');
    writeFileSync(userFile, 'User data');
    const staged = store.stageMarketplaceUpdate(input(next, 'Verified'), installed.id, revision);
    if (staged.kind !== 'staged') throw Error('update not staged');
    const { publication } = staged;
    const candidateDirectory = join(
      profile,
      'agent-plugins',
      installed.id,
      'versions',
      `${next}-${publication.candidateContent}`,
      'skills',
      'read-docs',
    );
    const candidate = join(candidateDirectory, 'example.txt');
    const requireOriginal = (updatedAt = installed.updatedAt) => {
      expect(observer.list()).toEqual([{ ...installed, updatedAt }]);
      expect(join(observer.skills('w')[0]!.path, 'example.txt')).toBe(original);
      expect(readFileSync(original, 'utf8')).toBe('Original');
      expect(readFileSync(userFile, 'utf8')).toBe('User data');
    };

    unlinkSync(candidate);
    expect(() => observer.prepareMarketplacePublication(publication)).toThrow(
      'plugin_update_changed',
    );
    requireOriginal();

    writeFileSync(candidate, 'Replaced');
    expect(() => observer.prepareMarketplacePublication(publication)).toThrow(
      'plugin_update_changed',
    );
    requireOriginal();

    writeFileSync(candidate, 'Verified');
    const preservedMtime = new Date('2020-01-01T00:00:00.000Z');
    utimesSync(candidate, preservedMtime, preservedMtime);
    const before = lstatSync(candidate, { bigint: true });
    const prepared = observer.prepareMarketplacePublication(publication);
    writeFileSync(candidate, 'Replaced');
    utimesSync(candidate, preservedMtime, preservedMtime);
    const after = lstatSync(candidate, { bigint: true });
    expect([after.ino, after.size, after.mtimeNs]).toEqual([
      before.ino,
      before.size,
      before.mtimeNs,
    ]);
    expect(after.ctimeNs).not.toBe(before.ctimeNs);
    let writes = 0;
    const beforeWrite = () => {
      writes++;
    };
    expect(() => prepared(beforeWrite)).toThrow('plugin_update_changed');
    expect(prepared.readPublication()).toBe('unchanged');
    expect(writes).toBe(0);
    requireOriginal();

    writeFileSync(candidate, 'Verified');
    const preparedAgain = observer.prepareMarketplacePublication(publication);
    const extra = join(candidateDirectory, 'extra.txt');
    writeFileSync(extra, 'Unexpected');
    expect(() => preparedAgain(beforeWrite)).toThrow('plugin_update_changed');
    expect(preparedAgain.readPublication()).toBe('unchanged');
    expect(writes).toBe(0);
    requireOriginal();

    unlinkSync(extra);
    const update = observer.prepareMarketplacePublication(publication);
    update(beforeWrite);
    expect(update.readPublication()).toBe('published');
    expect(observer.list()[0]?.revision).toBe(next);
    expect(readFileSync(join(observer.skills('w')[0]!.path, 'example.txt'), 'utf8')).toBe(
      'Verified',
    );
    const rollback = store.stageMarketplaceRollback(installed.id, next, revision);
    unlinkSync(original);
    expect(() => observer.prepareMarketplacePublication(rollback)).toThrow(
      'plugin_rollback_unavailable',
    );
    writeFileSync(original, 'Original');
    const preparedRollback = observer.prepareMarketplacePublication(rollback);
    unlinkSync(original);
    expect(() => preparedRollback(beforeWrite)).toThrow('plugin_rollback_unavailable');
    expect(preparedRollback.readPublication()).toBe('unchanged');
    expect(writes).toBe(1);
    expect(observer.list()[0]?.revision).toBe(next);
    expect(readFileSync(join(observer.skills('w')[0]!.path, 'example.txt'), 'utf8')).toBe(
      'Verified',
    );
    expect(readFileSync(userFile, 'utf8')).toBe('User data');

    writeFileSync(original, 'Original');
    const restored = observer.prepareMarketplacePublication(rollback);
    const beforeRestore = Date.now();
    restored(beforeWrite);
    expect(restored.readPublication()).toBe('published');
    expect(writes).toBe(2);
    const restoredAt = observer.list()[0]?.updatedAt;
    expect(restoredAt!).toBeGreaterThanOrEqual(beforeRestore);
    expect(restoredAt!).toBeLessThanOrEqual(Date.now());
    requireOriginal(restoredAt);
  } finally {
    rmSync(profile, { recursive: true, force: true });
  }
});

test('a Registry update and exact restore preserve the saved credential without inheriting old source authority', async () => {
  const profile = realpathSync.native(mkdtempSync(join(tmpdir(), 'kite-market-credentials-')));
  try {
    const store = createAgentPluginStore(profile);
    const serverName = 'io.github.example/protected';
    const registryUrl = 'https://registry.modelcontextprotocol.io';
    const entryId = `mcp-registry:${serverName}`;
    const pack = (version: string) => {
      const option = resolveRegistryMcpOptions(
        {
          name: serverName,
          version,
          remotes: [
            {
              type: 'streamable-http',
              url: 'https://mcp.example.com/tools',
              headers: [{ name: 'X-Api-Key', isSecret: true }],
            },
          ],
        },
        { serverName, version },
      )[0]!;
      if (option.status !== 'ready') throw Error('test option unavailable');
      const prepared = registryInspection({
        registryUrl,
        serverName,
        version,
        optionId: option.id,
        kind: option.kind,
        component: option.component,
      });
      return {
        source: registryUrl,
        revision: prepared.revision,
        files: new Map(),
        marketplace: { entryId, registry: prepared.context },
      };
    };
    const first = store.install(pack('1.0.0'));
    const serverId = managedPluginMcpServerId(first.id, 'protected');
    const source = store.mcpSources('a')[0]!;
    const owner = store.registryCredential('a', first.id, serverId, source.revision)!;
    expect(owner).toMatchObject({ header: 'x-api-key', endpoint: 'https://mcp.example.com/tools' });
    expect(source).toMatchObject({ credentialHeader: 'x-api-key' });
    const credentials = createRegistryMcpCredentials(
      profile,
      createCredentialVault({ backend: createTemporaryCredentialBackend() }),
    );
    const scope = {
      expectedStoreId: 'owner-store',
      pluginId: first.id,
      serverId,
      sessionId: 'owner-session',
      workspaceId: 'a',
    };
    const context = {
      workspaceIdentity: 'workspace-identity',
      async confirmSession() {},
      assertCurrent() {},
      signal: new AbortController().signal,
    };
    const available = await credentials.manage({ ...scope, operation: 'status' }, owner, context);
    await credentials.manage(
      { ...scope, operation: 'save', observation: available.observation, secret: 'fixture-key' },
      owner,
      context,
    );
    const candidate = pack('2.0.0');
    const staged = store.stageMarketplaceUpdate(candidate, first.id, first.revision);
    if (staged.kind !== 'staged') throw Error('Registry candidate staging failed');
    expect(store.registryCredential('a', first.id, serverId, source.revision)).toEqual(owner);
    store.prepareMarketplacePublication(staged.publication)();
    expect(store.registryCredential('a', first.id, serverId, source.revision)).toBeUndefined();
    expect(store.registryCredential('a', first.id, serverId)?.installInstance).toBe(
      owner.installInstance,
    );
    store.setEnabled(first.id, false);
    expect(store.registryCredential('a', first.id, serverId)).toBeUndefined();
    store.setEnabled(first.id, true);
    store.prepareMarketplacePublication(
      store.stageMarketplaceRollback(first.id, candidate.revision, first.revision),
    )();
    const restored = store.registryCredential('a', first.id, serverId)!;
    expect(restored).toMatchObject({
      installInstance: owner.installInstance,
      endpoint: owner.endpoint,
    });
    expect(restored.revision).not.toBe(owner.revision);
    const connection = await credentials.pin(
      { storeId: scope.expectedStoreId, pluginId: first.id, serverId },
      restored,
      context.assertCurrent,
    );
    expect(await connection.use((header) => header)).toEqual({ 'x-api-key': 'fixture-key' });
    store.remove(first.id);
    store.install(pack('1.0.0'));
    expect(store.registryCredential('a', first.id, serverId)?.installInstance).not.toBe(
      owner.installInstance,
    );
  } finally {
    rmSync(profile, { recursive: true, force: true });
  }
});

test('the Registry startup budget qualifies only the exact enabled local package source', () => {
  const profile = realpathSync.native(mkdtempSync(join(tmpdir(), 'kite-market-registry-stdio-')));
  try {
    const launcher = join(profile, process.platform === 'win32' ? 'uvx.exe' : 'uvx');
    // Source resolution reads the authorized launcher path but does not start a process.
    writeFileSync(launcher, '', { mode: 0o700 });
    const store = createAgentPluginStore(profile, (name) =>
      name === 'PATH' ? profile : undefined,
    );
    const serverName = 'io.github.example/local';
    const registryUrl = 'https://registry.modelcontextprotocol.io';
    const version = '1.0.0';
    const option = resolveRegistryMcpOptions(
      {
        name: serverName,
        version,
        packages: [
          { registryType: 'pypi', identifier: 'test-local', version, transport: { type: 'stdio' } },
        ],
      },
      { serverName, version },
    )[0]!;
    if (option.status !== 'ready') throw Error('test option unavailable');
    const prepared = registryInspection({
      registryUrl,
      serverName,
      version,
      optionId: option.id,
      kind: option.kind,
      component: option.component,
    });
    const installed = store.install({
      source: registryUrl,
      revision: prepared.revision,
      files: new Map(),
      marketplace: { entryId: `mcp-registry:${serverName}`, registry: prepared.context },
    });
    const observed = store.mcpSources('a')[0]!;
    const id = managedPluginMcpServerId(installed.id, observed.name);
    expect(store.isRegistryStdioSource('a', observed, id)).toBe(true);
    expect(store.isRegistryStdioSource('a', observed, 'different-server')).toBe(false);
    store.setEnabled(installed.id, false);
    expect(store.isRegistryStdioSource('a', observed, id)).toBe(false);
    store.setEnabled(installed.id, true);
    expect(store.isRegistryStdioSource('a', observed, id)).toBe(false);
    const next = store.mcpSources('a')[0]!;
    expect(store.isRegistryStdioSource('a', next, id)).toBe(true);
    const versions = join(profile, 'agent-plugins', installed.id, 'versions');
    const context = join(versions, readdirSync(versions)[0]!, '.kite-plugin', 'marketplace.json');
    writeFileSync(context, readFileSync(context, 'utf8').replace('test-local', 'modified-local'));
    expect(store.isRegistryStdioSource('a', next, id)).toBe(false);
  } finally {
    rmSync(profile, { recursive: true, force: true });
  }
});

test('Registry package configuration follows the exact installed version and is restored on rollback', () => {
  const profile = realpathSync.native(mkdtempSync(join(tmpdir(), 'kite-market-arguments-')));
  try {
    const launcher = join(profile, process.platform === 'win32' ? 'uvx.exe' : 'uvx');
    writeFileSync(launcher, '', { mode: 0o700 });
    const store = createAgentPluginStore(profile, (name) =>
      name === 'PATH' ? profile : undefined,
    );
    const serverName = 'io.github.example/configured-package';
    const registryUrl = 'https://registry.modelcontextprotocol.io';
    const packageAt = (version: string) => {
      const option = resolveRegistryMcpOptions(
        {
          name: serverName,
          version,
          packages: [
            {
              registryType: 'pypi',
              identifier: 'configured-package',
              version,
              transport: { type: 'stdio' },
              packageArguments: [{ type: 'named', name: '--mode', isRequired: true }],
            },
          ],
        },
        { serverName, version },
      )[0]!;
      if (option.status !== 'ready') throw Error('package option must be installable');
      const prepared = registryInspection({
        registryUrl,
        serverName,
        version,
        optionId: option.id,
        kind: option.kind,
        component: option.component,
      });
      return {
        source: registryUrl,
        revision: prepared.revision,
        files: new Map(),
        marketplace: { entryId: `mcp-registry:${serverName}`, registry: prepared.context },
      };
    };
    const original = packageAt('1.0.0');
    const plugin = store.install(original);
    const serverId = managedPluginMcpServerId(plugin.id, 'configured-package');
    const status = () => store.registryPackageConfiguration('w', plugin.id, serverId)!;
    const initial = status();
    expect(initial.configured).toBe(false);
    expect(store.mcpSources('w')[0]).toMatchObject({ registryPackageConfigRequired: true });
    expect(() =>
      store.writeRegistryPackageConfiguration('w', plugin.id, serverId, initial.revision, {
        other: 'wrong-field',
      }),
    ).toThrow('mcp_registry_package_config_invalid');
    const values = { 'argument-0': 'fixture-local-mode' };
    const saved = store.writeRegistryPackageConfiguration(
      'w',
      plugin.id,
      serverId,
      initial.revision,
      values,
    );
    expect(saved).toMatchObject({ configured: true, values });
    expect(saved.revision).not.toBe(initial.revision);
    expect(store.mcpSources('w')[0]).toMatchObject({
      stdio: { args: expect.arrayContaining(['--mode=fixture-local-mode']) },
    });
    expect(JSON.stringify(store.list())).not.toContain('fixture-local-mode');
    expect(store.install(original).id).toBe(plugin.id);
    expect(status()).toEqual(saved);
    expect(() =>
      store.writeRegistryPackageConfiguration('w', plugin.id, serverId, initial.revision, {}),
    ).toThrow('mcp_registry_package_config_changed');

    const next = packageAt('2.0.0');
    const candidate = store.stageMarketplaceUpdate(next, plugin.id, plugin.revision);
    if (candidate.kind !== 'staged') throw Error('test update not staged');
    store.prepareMarketplacePublication(candidate.publication)();
    expect(status()).toMatchObject({ configured: false, values: {} });
    store.prepareMarketplacePublication(
      store.stageMarketplaceRollback(plugin.id, next.revision, original.revision),
    )();
    expect(status()).toMatchObject({ configured: true, values });
    expect(status().revision).not.toBe(saved.revision);
  } finally {
    rmSync(profile, { recursive: true, force: true });
  }
});

test('Registry package environment publishes only its version marker and restores it on rollback', async () => {
  const profile = realpathSync.native(mkdtempSync(join(tmpdir(), 'kite-market-environment-')));
  try {
    const store = createAgentPluginStore(profile);
    const registryUrl = 'https://registry.modelcontextprotocol.io';
    const serverName = 'io.github.example/environment-package';
    const packages = (version: string) => {
      const option = resolveRegistryMcpOptions(
        {
          name: serverName,
          version,
          packages: [
            {
              registryType: 'pypi',
              identifier: 'environment-package',
              version,
              transport: { type: 'stdio' },
              environmentVariables: [
                { name: 'FIXTURE_APP_TOKEN', isRequired: true, isSecret: true },
                { name: 'FIXTURE_LEVEL', isRequired: true, isSecret: false },
              ],
            },
          ],
        },
        { serverName, version },
      )[0]!;
      if (option.status !== 'ready') throw Error('test environment option unavailable');
      const prepared = registryInspection({
        registryUrl,
        serverName,
        version,
        optionId: option.id,
        kind: option.kind,
        component: option.component,
      });
      return {
        source: registryUrl,
        revision: prepared.revision,
        files: new Map(),
        marketplace: { entryId: `mcp-registry:${serverName}`, registry: prepared.context },
      };
    };
    const original = packages('1.0.0');
    const plugin = store.install(original);
    const serverId = managedPluginMcpServerId(plugin.id, 'environment-package');
    const status = () => store.registryPackageConfiguration('w', plugin.id, serverId)!;
    const owner = ({ instance, content }: RegistryEnvironmentTarget) => ({
      storeId: 'environment-test-store',
      pluginId: plugin.id,
      serverId,
      instance,
      content,
    });
    const environment = createRegistryPackageEnvironment(
      'environment-test-profile',
      createCredentialVault({ backend: createTemporaryCredentialBackend() }),
    );
    const save = (values: Record<string, string>) => {
      const observed = status();
      const target = observed.environment!;
      return environment.write(
        owner(target),
        target,
        values,
        () => {},
        (head) =>
          store.publishRegistryPackageEnvironment('w', plugin.id, serverId, observed.revision, {
            slot: head.slot,
            revision: head.revision,
            configured: head.configured,
          }),
      );
    };
    const values = {
      FIXTURE_APP_TOKEN: 'synthetic-original-environment-token',
      FIXTURE_LEVEL: 'synthetic-original-plain-level',
    };
    const nextValues = {
      FIXTURE_APP_TOKEN: 'synthetic-updated-environment-token',
      FIXTURE_LEVEL: 'synthetic-updated-plain-level',
    };
    const initial = status();
    expect(initial).toMatchObject({
      values: {},
      environment: {
        head: null,
        fields: [
          { name: 'FIXTURE_APP_TOKEN', secret: true },
          { name: 'FIXTURE_LEVEL', secret: false },
        ],
      },
    });
    expect(store.mcpSources('w')[0]).toMatchObject({ registryPackageConfigRequired: true });
    const saved = await save(values);
    const savedEnvironment = saved.environment!;
    const firstHead = savedEnvironment.head!;
    expect(firstHead).toMatchObject({ slot: 'a', configured: true });
    expect(saved.revision).not.toBe(initial.revision);
    expect(
      store.registryPackageEnvironment('w', plugin.id, serverId, initial.revision),
    ).toBeUndefined();
    expect(() =>
      store.publishRegistryPackageEnvironment('w', plugin.id, serverId, initial.revision, {
        slot: 'b',
        revision: 'baac53d3-7fa2-4b3c-9f5d-49b5775212ba',
        configured: false,
      }),
    ).toThrow('mcp_registry_package_config_changed');
    expect(status()).toEqual(saved);
    expect(
      await environment.read(owner(savedEnvironment), savedEnvironment, (value) => value),
    ).toEqual(values);

    const next = packages('2.0.0');
    const staged = store.stageMarketplaceUpdate(next, plugin.id, plugin.revision);
    if (staged.kind !== 'staged') throw Error('test environment update not staged');
    store.prepareMarketplacePublication(staged.publication)();
    const updated = status().environment!;
    expect(updated.head).toBeNull();
    expect(updated.instance).toBe(savedEnvironment.instance);
    expect(updated.content).not.toBe(savedEnvironment.content);
    expect(store.mcpSources('w')[0]).toMatchObject({ registryPackageConfigRequired: true });
    await expect(
      environment.read(owner(updated), { ...updated, head: firstHead }, () => {}),
    ).rejects.toThrow('mcp_registry_package_config_unavailable');
    const savedUpdate = await save(nextValues);
    const nextHead = savedUpdate.environment!.head!;
    expect(nextHead.revision).not.toBe(firstHead.revision);
    expect(
      await environment.read(owner(updated), savedUpdate.environment!, (value) => value),
    ).toEqual(nextValues);

    store.prepareMarketplacePublication(
      store.stageMarketplaceRollback(plugin.id, next.revision, original.revision),
    )();
    const restored = status();
    expect(restored.revision).not.toBe(saved.revision);
    expect(restored.revision).not.toBe(savedUpdate.revision);
    expect(restored.environment).toEqual(savedEnvironment);
    expect(store.registryPackageEnvironment('w', plugin.id, serverId, restored.revision)).toEqual(
      savedEnvironment,
    );
    expect(
      await environment.read(owner(savedEnvironment), restored.environment!, (value) => value),
    ).toEqual(values);

    const pluginRoot = join(profile, 'agent-plugins');
    const state = join(pluginRoot, '.kite-plugin-state', plugin.id);
    const markers = readdirSync(state)
      .filter((name) => /^registry-environment-[a-f0-9]{64}\.json$/u.test(name))
      .map((name) => JSON.parse(readFileSync(join(state, name), 'utf8')));
    expect(markers).toHaveLength(2);
    expect(markers).toContainEqual(firstHead);
    expect(markers).toContainEqual(nextHead);
    const persisted = readdirSync(pluginRoot, { recursive: true, encoding: 'utf8' })
      .map((path) => join(pluginRoot, path))
      .filter((path) => lstatSync(path).isFile())
      .map((path) => readFileSync(path, 'utf8'))
      .join('\n');
    const projected = JSON.stringify([store.list(), saved, savedUpdate, restored]);
    for (const value of [...Object.values(values), ...Object.values(nextValues)]) {
      expect(persisted).not.toContain(value);
      expect(projected).not.toContain(value);
    }
  } finally {
    rmSync(profile, { recursive: true, force: true });
  }
});
