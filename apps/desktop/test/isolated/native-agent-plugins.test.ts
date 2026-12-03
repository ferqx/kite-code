import { expect, test } from 'bun:test';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { managedPluginMcpServerId } from '@kite-ai/agent/mcp-entry';
import { createAgentPluginStore } from '@kite-ai/service/agent-plugins';
import {
  type NativeAgentPluginPorts,
  NativeAgentPlugins,
} from '../../electron/native-agent-plugins';
import { decodeNativeRequest } from '../../electron/native-ipc';
import { createNativeMarketplace } from '../../electron/native-marketplace';
import { createSkillMarketplace } from '../../electron/skill-marketplace';
import type { NativeMcpFacts, NativeMcpSubmission } from '../../src/mcp-bridge';
import { isNativeSettingsReply, isNativeSettingsRequest } from '../../src/native-settings-bridge';

const identity = { generation: 1, expectedStoreId: 'store', workspaceId: 'workspace' };

test('a Marketplace Registry option only installs from its exact confirmed preview and survives source deletion', async () => {
  const profilePath = await realpath(await mkdtemp(join(tmpdir(), 'kite-native-marketplace-')));
  const name = 'io.github.example/fixture';
  const registry = 'https://registry.example.com';
  const requests: string[] = [];
  let activeInService = false;
  let servicePublications = 0;
  let desktopActivityReads = 0;
  let selection = 1;
  let retireSelectionDuringStage = false;
  const ports = createNativeMarketplace({
    profilePath,
    workerPath: fileURLToPath(new URL('../../electron/agent-plugin-worker.ts', import.meta.url)),
    async publishMarketplace(publication) {
      servicePublications++;
      if (activeInService && publication.kind !== 'disable' && publication.kind !== 'component')
        throw Error('plugin_update_active_work');
      const store = createAgentPluginStore(profilePath);
      if (
        publication.kind === 'remove' ||
        publication.kind === 'disable' ||
        publication.kind === 'component'
      )
        store.prepareMarketplaceWithdrawal(publication)();
      else store.prepareMarketplacePublication(publication)();
    },
    async fetch(url) {
      requests.push(url);
      const target = new URL(url);
      expect(target.origin).toBe(registry);
      const server = {
        name,
        version: target.pathname.endsWith('/latest') ? '2.0.0' : '1.0.0',
        remotes: [{ type: 'streamable-http', url: 'https://mcp.example.com/service' }],
      };
      return Response.json(
        target.pathname === '/v0.1/servers' ? { servers: [{ server }] } : { server },
      );
    },
  });
  const owner = new NativeAgentPlugins(
    {
      ...ports,
      store: {
        ...ports.store,
        update(packed, id, revision, workspaceId, reportFiles, beforeCommit) {
          return ports.store.update!(packed, id, revision, workspaceId, reportFiles, async () => {
            if (retireSelectionDuringStage) selection++;
            await beforeCommit?.();
          });
        },
      },
    },
    () => ({ generation: 1, storeId: 'store', workspaceId: 'workspace', selection }),
    async () => {
      desktopActivityReads++;
      return true;
    },
  );
  try {
    const result = await owner.invoke({
      ...identity,
      method: 'settings.plugins.marketplace.add',
      repository: registry,
      registry: true,
    });
    if (result?.kind !== 'settings.plugins.marketplace') throw Error('missing source');
    const entry = result.entries.find((row) => row.name === 'fixture')!;
    expect(requests).toHaveLength(1);
    const store = createAgentPluginStore(profilePath);
    expect(store.list()).toEqual([]);
    const inspect = {
      ...identity,
      method: 'settings.plugins.marketplace.inspect',
      entryId: entry.id,
    } as const;
    expect(() => decodeNativeRequest({ ...inspect, command: 'unapproved' })).toThrow();
    const preview = await owner.invoke(inspect);
    if (preview?.kind !== 'settings.plugins.inspection') throw Error('missing options');
    const submit = { ...identity, method: 'settings.plugins.install' } as const;
    await expect(
      owner.invoke({ ...submit, inspectionId: preview.inspection.inspectionId }),
    ).rejects.toThrow('plugin_inspection_expired');
    const select = { ...inspect, optionId: preview.inspection.marketplaceOptions![0]!.id };
    const initial = await owner.invoke(select);
    if (initial?.kind !== 'settings.plugins.inspection') throw Error('missing preview');
    selection++;
    await expect(
      owner.invoke({ ...submit, inspectionId: initial.inspection.inspectionId }),
    ).rejects.toThrow('plugin_inspection_expired');
    const selected = await owner.invoke(select);
    if (selected?.kind !== 'settings.plugins.inspection') throw Error('missing selected preview');
    const published = await owner.invoke({
      ...submit,
      inspectionId: selected.inspection.inspectionId,
    });
    if (published?.kind !== 'settings.plugins.list') throw Error('missing publication');
    const plugin = published.plugins[0]!;
    expect(plugin).toMatchObject({
      marketplaceEntryId: entry.id,
      revision: selected.inspection.revision,
      enabled: true,
    });
    expect(plugin.mcp[0]?.endpoint).toBe('https://mcp.example.com');
    const update = await owner.invoke({
      ...identity,
      method: 'settings.plugins.checkUpdate',
      pluginId: plugin.pluginId,
    });
    if (update?.kind !== 'settings.plugins.inspection') throw Error('missing update preview');
    expect(update.inspection.manifest.version).toBe('2.0.0');
    activeInService = true;
    await expect(
      owner.invoke({
        ...identity,
        method: 'settings.plugins.update',
        inspectionId: update.inspection.inspectionId,
      }),
    ).rejects.toThrow('plugin_update_active_work');
    expect(store.list()[0]?.revision).toBe(plugin.revision);
    expect(servicePublications).toBe(1);
    expect(desktopActivityReads).toBe(0);
    activeInService = false;
    const staleUpdate = await owner.invoke({
      ...identity,
      method: 'settings.plugins.checkUpdate',
      pluginId: plugin.pluginId,
    });
    if (staleUpdate?.kind !== 'settings.plugins.inspection') throw Error('missing update preview');
    retireSelectionDuringStage = true;
    await expect(
      owner.invoke({
        ...identity,
        method: 'settings.plugins.update',
        inspectionId: staleUpdate.inspection.inspectionId,
      }),
    ).rejects.toThrow('plugin_workspace_scope_changed');
    expect(store.list()[0]?.revision).toBe(plugin.revision);
    expect(servicePublications).toBe(1);
    retireSelectionDuringStage = false;
    const allowedUpdate = await owner.invoke({
      ...identity,
      method: 'settings.plugins.checkUpdate',
      pluginId: plugin.pluginId,
    });
    if (allowedUpdate?.kind !== 'settings.plugins.inspection')
      throw Error('missing update preview');
    const updated = await owner.invoke({
      ...identity,
      method: 'settings.plugins.update',
      inspectionId: allowedUpdate.inspection.inspectionId,
    });
    if (updated?.kind !== 'settings.plugins.list') throw Error('missing updated plugin');
    expect(updated.plugins[0]?.rollbackAvailable).toBe(true);
    expect(servicePublications).toBe(2);
    expect(desktopActivityReads).toBe(0);
    await owner.invoke({
      ...identity,
      method: 'settings.plugins.marketplace.remove',
      sourceId: entry.sourceId,
    });
    expect(store.list()).toHaveLength(1);
    const rollback = {
      ...identity,
      method: 'settings.plugins.rollback',
      pluginId: plugin.pluginId,
      revision: updated.plugins[0]!.revision,
      targetRevision: plugin.revision,
    } as const;
    await expect(owner.invoke({ ...rollback, targetRevision: undefined })).rejects.toThrow(
      'plugin_update_changed',
    );
    await expect(owner.invoke({ ...rollback, targetRevision: 'c'.repeat(40) })).rejects.toThrow(
      'plugin_update_changed',
    );
    expect(servicePublications).toBe(2);
    activeInService = true;
    await expect(owner.invoke(rollback)).rejects.toThrow('plugin_update_active_work');
    expect(store.list()[0]?.revision).toBe(updated.plugins[0]?.revision);
    expect(servicePublications).toBe(3);
    activeInService = false;
    const restored = await owner.invoke(rollback);
    if (restored?.kind !== 'settings.plugins.list') throw Error('missing restored plugin');
    expect(restored.plugins[0]?.revision).toBe(plugin.revision);
    expect(servicePublications).toBe(4);
    expect(desktopActivityReads).toBe(0);
    const disable = {
      ...identity,
      method: 'settings.plugins.setEnabled',
      pluginId: plugin.pluginId,
      enabled: false,
    } as const;
    const remove = {
      ...identity,
      method: 'settings.plugins.remove',
      pluginId: plugin.pluginId,
      keepData: false,
    } as const;
    activeInService = true;
    await owner.invoke(disable);
    await expect(owner.invoke(remove)).rejects.toThrow('plugin_update_active_work');
    expect(store.list()[0]?.enabled).toBe(false);
    expect(store.mcpSources('workspace')).toEqual([]);
    const callsAfterDisable = servicePublications;
    await owner.invoke(disable);
    expect(servicePublications).toBe(callsAfterDisable);
    activeInService = false;
    const pluginState = join(profilePath, 'agent-plugins', '.kite-plugin-state', plugin.pluginId);
    await mkdir(pluginState, { recursive: true });
    await writeFile(join(pluginState, 'data'), 'blocked cleanup fixture');
    await owner.invoke(remove).then(
      () => {
        throw Error('expected the removal worker to report incomplete cleanup');
      },
      (error: Error) => {
        expect(error.message).toBe('plugin_removed_data_pending');
        expect('code' in error).toBe(false);
      },
    );
    expect(store.list()).toEqual([]);
    expect(servicePublications).toBe(callsAfterDisable + 1);
    expect(await readFile(join(pluginState, 'data'), 'utf8')).toBe('blocked cleanup fixture');
  } finally {
    await owner.close();
    await rm(profilePath, { recursive: true, force: true });
  }
});

for (const kind of ['streamable-http', 'npm', 'pypi'] as const) {
  test(`Registry ${kind} updates retain the exact installed distribution target`, async () => {
    const profilePath = await realpath(await mkdtemp(join(tmpdir(), 'kite-native-marketplace-')));
    const name = 'io.github.example/fixed-target';
    const original =
      kind === 'streamable-http'
        ? 'https://mcp.example.com/first-service'
        : kind === 'npm'
          ? '@fixture/first-service'
          : 'first-service';
    const different = original.replace('first-service', 'second-service');
    const distribution = (target: string, variant: '1.0.0' | '2.0.0' | '2.0.1') =>
      kind === 'streamable-http'
        ? {
            type: kind,
            url: target,
            ...(variant === '2.0.1'
              ? { headers: [{ name: 'x-api-key', isRequired: true, isSecret: true }] }
              : {}),
          }
        : {
            identifier: target,
            version: variant,
            registryType: kind,
            transport: { type: 'stdio' },
          };
    const alternative = distribution(different, '2.0.0');
    const matching = distribution(original, '2.0.0');
    let latest = [alternative];
    const store = createAgentPluginStore(profilePath);
    let publications = 0;
    const ports = createNativeMarketplace({
      profilePath,
      workerPath: fileURLToPath(new URL('../../electron/agent-plugin-worker.ts', import.meta.url)),
      async publishMarketplace(publication) {
        if (publication.kind !== 'update') throw Error('unexpected publication');
        publications++;
        store.prepareMarketplacePublication(publication)();
      },
      async fetch(url) {
        const target = new URL(url);
        expect(target.origin).toBe('https://registry.example.com');
        const update = target.pathname.endsWith('/latest');
        const choices = update ? latest : [distribution(original, '1.0.0')];
        const server = {
          name,
          version: update ? '2.0.0' : '1.0.0',
          [kind === 'streamable-http' ? 'remotes' : 'packages']: choices,
        };
        return Response.json(
          target.pathname === '/v0.1/servers' ? { servers: [{ server }] } : { server },
        );
      },
    });
    const owner = new NativeAgentPlugins(ports, () => ({
      generation: 1,
      storeId: 'store',
      workspaceId: 'workspace',
      selection: 1,
    }));
    try {
      const market = await owner.invoke({
        ...identity,
        method: 'settings.plugins.marketplace.add',
        repository: 'https://registry.example.com',
        registry: true,
      });
      if (market?.kind !== 'settings.plugins.marketplace') throw Error('missing source');
      const entryId = market.entries.find((entry) => entry.name === 'fixed-target')!.id;
      const inspect = {
        ...identity,
        method: 'settings.plugins.marketplace.inspect',
        entryId,
      } as const;
      const preview = await owner.invoke(inspect);
      if (preview?.kind !== 'settings.plugins.inspection') throw Error('missing preview');
      const selected = await owner.invoke({
        ...inspect,
        optionId: preview.inspection.marketplaceOptions![0]!.id,
      });
      if (selected?.kind !== 'settings.plugins.inspection') throw Error('missing selection');
      const initial = await owner.invoke({
        ...identity,
        method: 'settings.plugins.install',
        inspectionId: selected.inspection.inspectionId,
      });
      if (initial?.kind !== 'settings.plugins.list') throw Error('missing installation');
      const plugin = initial.plugins[0]!;
      const check = {
        ...identity,
        method: 'settings.plugins.checkUpdate',
        pluginId: plugin.pluginId,
      } as const;

      const missing = await owner.invoke(check).then(
        () => undefined,
        (error: Error) => error.message,
      );
      expect(missing).toBe('marketplace_option_unavailable');
      latest = [matching, distribution(original, '2.0.1')];
      const ambiguous = await owner.invoke(check).then(
        () => undefined,
        (error: Error) => error.message,
      );
      expect(ambiguous).toBe('marketplace_option_unavailable');
      expect(store.list()[0]?.revision).toBe(plugin.revision);
      expect(publications).toBe(0);

      latest = [alternative, matching];
      const update = await owner.invoke(check);
      if (update?.kind !== 'settings.plugins.inspection') throw Error('missing update preview');
      expect(update.inspection.manifest.version).toBe('2.0.0');
      expect(update.inspection.marketplaceOptionId).toBe(
        update.inspection.marketplaceOptions![1]!.id,
      );
      expect(JSON.stringify(update)).not.toContain(original);
      expect(JSON.stringify(update)).not.toContain(different);
      expect(store.list()[0]?.revision).toBe(plugin.revision);
      const result = await owner.invoke({
        ...identity,
        method: 'settings.plugins.update',
        inspectionId: update.inspection.inspectionId,
      });
      if (result?.kind !== 'settings.plugins.list') throw Error('missing publication');
      expect(result.plugins[0]).toMatchObject({
        pluginId: plugin.pluginId,
        revision: update.inspection.revision,
        rollbackRevision: plugin.revision,
      });
      const installedTarget = store.list()[0]!.mcp[0]!;
      if (kind === 'streamable-http') expect(installedTarget.endpoint).toBe(original);
      else
        expect(installedTarget.stdio?.args).toContain(
          kind === 'npm' ? `${original}@2.0.0` : `${original}==2.0.0`,
        );
      expect(publications).toBe(1);
    } finally {
      await owner.close();
      await rm(profilePath, { recursive: true, force: true });
    }
  });
}

test('the removed preset install command is rejected', () => {
  expect(() =>
    decodeNativeRequest({
      ...identity,
      method: 'settings.plugins.installPreset',
      presetId: 'removed',
    }),
  ).toThrow();
});

test('validated settings requests carry intent but never package bytes or MCP configuration', () => {
  const inspect = {
    ...identity,
    method: 'settings.plugins.inspect' as const,
    repository: 'owner/repo',
  };
  expect(isNativeSettingsRequest(inspect)).toBe(true);
  expect(decodeNativeRequest(inspect)).toEqual(inspect);
  const wrong = { ...identity, method: 'settings.plugins.install', inspectionId: 'id', files: [] };
  expect(isNativeSettingsRequest(wrong)).toBe(false);
  expect(() => decodeNativeRequest(wrong)).toThrow('invalid_native_request');
  expect(() =>
    decodeNativeRequest({ ...identity, method: 'settings.plugins.enabled', pluginId: 'id' }),
  ).toThrow('invalid_native_request');
});

test('the private package config bridge carries only scoped argument edits and exact readbacks', () => {
  const edit = {
    ...identity,
    sessionId: 'session',
    pluginId: 'local-plugin',
    serverId: 'local-server',
    method: 'settings.plugins.mcp.packageConfiguration',
    observationId: 1,
    operation: 'save',
    values: { 'argument-0': 'compact' },
  } as const;
  expect(isNativeSettingsRequest(edit)).toBe(true);
  expect(decodeNativeRequest(edit)).toEqual(edit);
  expect(isNativeSettingsRequest({ ...edit, operation: 'clear' })).toBe(false);
  expect(isNativeSettingsRequest({ ...edit, values: { executable: 'unexpected' } })).toBe(false);
  expect(isNativeSettingsRequest({ ...edit, values: { 'argument-0': 'x'.repeat(2049) } })).toBe(
    false,
  );
  const reply = { ok: true, value: { kind: edit.method, configured: true } };
  expect(isNativeSettingsReply(reply)).toBe(true);
  expect(isNativeSettingsReply({ ok: true, value: { ...reply.value, values: edit.values } })).toBe(
    false,
  );
  expect(
    isNativeSettingsReply({
      ok: true,
      value: { kind: 'settings.plugins.mcp.credential', credentialPresent: true },
    }),
  ).toBe(true);
});

test('closing waits for an already dispatched installation and its cleanup', async () => {
  const repository = 'example/package';
  const revision = 'a'.repeat(40);
  const writing = Promise.withResolvers<void>();
  const publish = Promise.withResolvers<void>();
  const disposal = Promise.withResolvers<void>();
  const description = {
    manifest: { name: 'fixture' },
    skills: [{ name: 'skill', description: 'Owned', path: 'skills/skill/SKILL.md' }],
    mcp: [],
    diagnostics: [],
  };
  let installed = false;
  const owner = new NativeAgentPlugins(
    {
      async acquire() {
        return { source: repository, revision, files: new Map(), dispose: () => disposal.promise };
      },
      inspect: () => description,
      store: {
        list: () =>
          installed
            ? [{ ...description, id: 'id', source: repository, revision, enabled: true }]
            : [],
        async install() {
          writing.resolve();
          await publish.promise;
          installed = true;
        },
        remove: () => {
          throw Error('removal raced with publication');
        },
      },
    },
    () => ({ generation: 1, storeId: 'store', workspaceId: 'workspace', selection: 1 }),
  );
  const preview = await owner.invoke({
    ...identity,
    method: 'settings.plugins.inspect',
    repository,
  });
  if (preview?.kind !== 'settings.plugins.inspection') throw Error('missing preview');
  const install = {
    ...identity,
    method: 'settings.plugins.install',
    inspectionId: preview.inspection.inspectionId,
  } as const;
  const pending = owner.invoke(install);
  await writing.promise;
  await expect(owner.invoke(install)).rejects.toThrow('plugin_install_pending');
  await expect(
    owner.invoke({ ...identity, method: 'settings.plugins.remove', pluginId: 'id' }),
  ).rejects.toThrow('plugin_install_pending');
  expect(
    await owner.invoke({ ...identity, method: 'settings.plugins.registration', repository }),
  ).toMatchObject({ state: 'pending' });
  let closed = false;
  const close = owner.close().then(() => {
    closed = true;
  });
  publish.resolve();
  expect(await pending).toMatchObject({ plugins: [{ revision }] });
  expect(closed).toBe(false);
  disposal.resolve();
  await close;
  expect(closed).toBe(true);
});

test('Main installs the inspected revision once and does not reveal the endpoint path or re-fetch it', async () => {
  const files = new Map([['plugin.json', new Uint8Array([1, 2, 3])]]);
  const packed = { source: 'owner/repo', revision: 'a'.repeat(40), files };
  const descriptor = {
    manifest: { name: 'fixture' },
    skills: [],
    mcp: [
      {
        name: 'remote',
        transport: 'streamable-http' as const,
        endpoint: 'https://example.test/service?private=value',
      },
    ],
    diagnostics: [],
  };
  const operations: unknown[] = [];
  const ports: NativeAgentPluginPorts = {
    async acquire(repository, ref) {
      operations.push(['acquire', repository, ref]);
      return packed;
    },
    inspect(value) {
      expect(value).toEqual({ ...packed, ref: 'main' });
      expect(value.files).toBe(files);
      return descriptor;
    },
    store: {
      list: (id) => [{ ...packed, ...descriptor, id: 'id', enabled: id === 'workspace' }],
      install: (value, workspace) => operations.push(['install', value, workspace]),
      remove: (id) => operations.push(['remove', id]),
    },
  };
  const owner = new NativeAgentPlugins(ports, (requested) => ({
    generation: 1,
    storeId: 'store',
    selection: 3,
    workspaceId: requested === 'workspace' ? requested : undefined,
  }));
  const preview = await owner.invoke({
    ...identity,
    method: 'settings.plugins.inspect',
    repository: 'owner/repo',
    ref: 'main',
  });
  if (preview?.kind !== 'settings.plugins.inspection') throw Error('expected_inspection');
  expect(preview.inspection.mcp[0]?.endpoint).toBe('https://example.test');
  expect(isNativeSettingsReply({ ok: true, value: preview })).toBe(true);
  const install = {
    ...identity,
    method: 'settings.plugins.install' as const,
    inspectionId: preview.inspection.inspectionId,
  };
  await expect(owner.invoke({ ...install, workspaceId: 'other' })).rejects.toThrow(
    'plugin_workspace_scope_changed',
  );
  const result = await owner.invoke(install);
  if (result?.kind !== 'settings.plugins.list') throw Error('expected_list');
  expect(result.plugins[0]?.enabled).toBe(true);
  expect(result.plugins[0]).not.toHaveProperty('files');
  await expect(owner.invoke(install)).rejects.toThrow('plugin_inspection_expired');
  expect(operations).toEqual([
    ['acquire', 'owner/repo', 'main'],
    ['install', { ...packed, ref: 'main' }, 'workspace'],
  ]);
});

test('a later workspace selection or settings close retires an in-flight plugin inspection', async () => {
  const held = Promise.withResolvers<{
    source: string;
    revision: string;
    files: Map<string, Uint8Array>;
  }>();
  let selection = 1;
  let installCount = 0;
  const owner = new NativeAgentPlugins(
    {
      acquire: () => held.promise,
      inspect: () => ({ manifest: { name: 'sample' }, mcp: [], diagnostics: [], skills: [] }),
      store: {
        list: () => [],
        install: () => ++installCount,
        remove: () => {},
      },
    },
    () => ({ generation: 1, storeId: 'store', workspaceId: 'workspace', selection }),
  );
  const fetching = owner.invoke({
    ...identity,
    method: 'settings.plugins.inspect',
    repository: 'owner/repo',
  });
  selection++;
  await owner.invoke({ ...identity, method: 'settings.plugins.close' });
  held.resolve({ source: 'owner/repo', revision: 'b'.repeat(40), files: new Map() });
  await expect(fetching).rejects.toThrow('plugin_inspection_superseded');
  expect(installCount).toBe(0);
});

test('local registration uses the existing managed user Skill directory without replacing files', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'kite-native-plugin-')));
  try {
    const source = join(root, 'local-skill');
    await mkdir(join(source, 'references'), { recursive: true });
    await writeFile(join(source, 'SKILL.md'), '---\nname: local-skill\n---\nRead a note.\n');
    await writeFile(join(source, 'references', 'note.md'), 'fixture note');
    const userSkillRoot = join(root, '.kite-code', 'skills');
    const skills = createSkillMarketplace({ userSkillRoot });
    const result = await skills.registerLocal(source, () => {});
    expect(result).toEqual({ status: 'installed', name: 'local-skill' });
    expect(
      await readFile(join(userSkillRoot, 'local-skill', 'references', 'note.md'), 'utf8'),
    ).toBe('fixture note');
    await writeFile(join(source, 'SKILL.md'), 'different custom copy');
    expect((await skills.registerLocal(source, () => {})).status).toBe('already-installed');
    expect(await readFile(join(userSkillRoot, 'local-skill', 'SKILL.md'), 'utf8')).toContain(
      'Read a note.',
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test.each([false, true])('managed MCP scopes source and operation (STDIO: %p)', async (local) => {
  const packageId = 'plugin-id';
  const sourceId = managedPluginMcpServerId(packageId, 'remote');
  const request = { ...identity, sessionId: 'session', pluginId: packageId, serverId: sourceId };
  const facts: NativeMcpFacts = {
    kind: 'settings.mcp',
    observationId: 7,
    storeId: 'store',
    sessionId: 'session',
    workspaceId: 'workspace',
    canWrite: true,
    errors: [],
    servers: [],
    sources: [],
    nextAfterId: 'first-page',
    snapshots: [],
    nextAfterKey: null,
  };
  const row: NativeMcpSubmission = {
    kind: 'settings.mcp.submission',
    storeId: facts.storeId,
    sessionId: facts.sessionId,
    workspaceId: facts.workspaceId,
    serverId: sourceId,
    name: 'remote',
    actionId: 'mcp.source.approve',
    commandId: 'original',
    bodySha256: '0'.repeat(64),
    requestSha256: '1'.repeat(64),
    phase: 'pending',
    association: 'current',
  };
  let enabled = true;
  let active = false;
  let reads = 0;
  let submissions = 0;
  let disconnectBeforeDispatch = false;
  const operations = {
    async read() {
      reads++;
      return facts;
    },
    async sources(obs: number, after: string) {
      expect([obs, after]).toEqual([7, 'first-page']);
      return {
        kind: 'settings.mcp.sources' as const,
        observationId: obs,
        nextAfterId: null,
        sources: [
          {
            id: sourceId,
            name: 'remote',
            source: { kind: 'workspace' as const, pathDigest: 'a', rootIdentity: 'b' },
            rawEntryDigest: 'c',
            transportDigest: 'd',
            transport: local ? ('stdio' as const) : ('http' as const),
            enabled: true,
            admitted: false,
            reason: 'mcp_project_approval_pending',
            configDigest: null,
          },
        ],
      };
    },
    async auth(): Promise<never> {
      throw Error('approval_not_yet_granted');
    },
    async submit(observationId: number, operation: unknown, check?: () => void) {
      expect(observationId).toBe(7);
      expect(operation).toEqual({ kind: 'approve', serverId: sourceId });
      if (disconnectBeforeDispatch) enabled = false;
      check?.();
      submissions++;
      return row;
    },
    async lookup() {
      return row;
    },
    get submissions() {
      return submissions ? [row] : [];
    },
  };
  const owner = new NativeAgentPlugins(
    {
      async acquire() {
        throw Error('not_needed');
      },
      inspect() {
        throw Error('not_needed');
      },
      store: {
        list: () => [
          {
            id: packageId,
            manifest: { name: 'plugin' },
            revision: 'a'.repeat(40),
            source: 'fixture/plugin',
            enabled,
            diagnostics: [],
            skills: [],
            mcp: [
              local
                ? {
                    name: 'remote',
                    transport: 'stdio',
                    stdio: { command: 'npx', args: ['fixture'] },
                  }
                : {
                    name: 'remote',
                    transport: 'streamable-http',
                    endpoint: 'https://example.test/mcp',
                  },
            ],
          },
        ],
        install: () => {},
        remove: () => {},
      },
    },
    () => ({
      generation: 1,
      storeId: 'store',
      workspaceId: 'workspace',
      selection: 2,
      ...(active ? { sessionId: 'session' } : {}),
    }),
  );
  const read = { ...request, method: 'settings.plugins.mcp.read' as const };
  await expect(owner.invokeMcp(read, operations)).rejects.toThrow('plugin_mcp_session_unavailable');
  active = true;
  await expect(owner.invokeMcp({ ...read, serverId: 'custom' }, operations)).rejects.toThrow(
    'plugin_mcp_source_unavailable',
  );
  expect(reads).toBe(0);
  const data = await owner.invokeMcp(read, operations);
  if (data.kind !== 'settings.plugins.mcp') throw Error('expected_mcp_facts');
  expect(data.admitted).toBe(false);
  expect(data.canConnect).toBe(false);
  expect(data.reason).toBe('mcp_project_approval_pending');
  expect(data.launch).toBe(local ? '["npx","fixture"]' : undefined);
  expect(data.submissions).toEqual([]);
  expect(isNativeSettingsReply({ ok: true, value: data })).toBe(true);
  const submit = {
    ...request,
    method: 'settings.plugins.mcp.submit' as const,
    observationId: data.observationId,
    operation: 'approve' as const,
  };
  expect(() => decodeNativeRequest({ ...submit, operation: 'remove' })).toThrow(
    'invalid_native_request',
  );
  expect(decodeNativeRequest(submit)).toEqual(submit);
  await expect(owner.invokeMcp({ ...submit, operation: 'login' }, operations)).rejects.toThrow(
    'plugin_mcp_observation_changed',
  );
  const pending = await owner.invokeMcp(submit, operations);
  expect(pending).toEqual({
    kind: 'settings.plugins.mcp.submission',
    submission: { commandId: 'original', phase: 'pending', operation: 'approve' },
  });
  const lookup = {
    ...request,
    method: 'settings.plugins.mcp.lookup' as const,
    commandId: 'original',
  };
  await expect(owner.invokeMcp({ ...lookup, commandId: 'other' }, operations)).rejects.toThrow(
    'plugin_mcp_submission_unavailable',
  );
  expect(await owner.invokeMcp(lookup, operations)).toEqual(pending);
  disconnectBeforeDispatch = true;
  await expect(owner.invokeMcp(submit, operations)).rejects.toThrow(
    'plugin_mcp_source_unavailable',
  );
  expect(submissions).toBe(1);
});

for (const remainsUnknown of [false, true]) {
  test(`reading plugin B checks the disabled plugin A original and ${remainsUnknown ? 'retains an unknown lock' : 'unlocks after verified settlement'}`, async () => {
    const sourceName = 'remote';
    const packageA = 'plugin-a',
      packageB = 'plugin-b',
      serverA = managedPluginMcpServerId(packageA, sourceName),
      serverB = managedPluginMcpServerId(packageB, sourceName);
    const request = {
      ...identity,
      sessionId: 'session',
      pluginId: packageB,
      serverId: serverB,
    };
    const facts: NativeMcpFacts = {
      kind: 'settings.mcp',
      observationId: 11,
      storeId: 'store',
      sessionId: 'session',
      workspaceId: 'workspace',
      canWrite: true,
      errors: [],
      servers: [],
      sources: [
        {
          id: serverB,
          name: sourceName,
          source: { kind: 'workspace', pathDigest: 'fixture', rootIdentity: 'fixture' },
          rawEntryDigest: 'raw',
          transportDigest: 'transport',
          transport: 'http',
          enabled: true,
          admitted: false,
          reason: 'mcp_project_approval_pending',
          configDigest: null,
        },
      ],
      nextAfterId: null,
      snapshots: [],
      nextAfterKey: null,
    };
    const row: NativeMcpSubmission = {
      kind: 'settings.mcp.submission',
      storeId: 'store',
      sessionId: 'session',
      workspaceId: 'workspace',
      serverId: serverA,
      name: sourceName,
      actionId: 'mcp.source.approve',
      commandId: 'original-a',
      bodySha256: '0'.repeat(64),
      requestSha256: '1'.repeat(64),
      phase: 'outcome_unknown',
      association: 'current',
    };
    const events: unknown[] = [];
    const operations = {
      async read() {
        events.push('read-b');
        return facts;
      },
      async sources(): Promise<never> {
        throw Error('single_page');
      },
      async auth(): Promise<never> {
        throw Error('approval_not_yet_granted');
      },
      async submit(_observationId: number, operation: unknown, check?: () => void) {
        check?.();
        if (row.phase === 'outcome_unknown') throw Error('mcp_operation_pending');
        events.push(['submit', operation]);
        return { ...row, commandId: 'new-b', serverId: serverB, phase: 'pending' as const };
      },
      async lookup(commandId: string) {
        events.push(['lookup', commandId]);
        if (commandId !== row.commandId) throw Error('unrelated_lookup');
        if (!remainsUnknown) row.phase = 'completed';
        return row;
      },
      get submissions(): NativeMcpSubmission[] {
        return [
          row,
          { ...row, phase: 'outcome_unknown', commandId: 'other-session', sessionId: 'other' },
          { ...row, phase: 'outcome_unknown', commandId: 'other-store', storeId: 'other' },
          { ...row, phase: 'outcome_unknown', commandId: 'other-workspace', workspaceId: 'other' },
          { ...row, phase: 'outcome_unknown', commandId: 'custom', serverId: 'custom' },
        ];
      },
    };
    const owner = new NativeAgentPlugins(
      {
        async acquire() {
          throw Error('not_needed');
        },
        inspect() {
          throw Error('not_needed');
        },
        store: {
          list: () =>
            [packageA, packageB].map((id) => ({
              id,
              enabled: id === packageB,
              source: 'fixture/plugin',
              revision: 'a'.repeat(40),
              manifest: { name: id },
              skills: [],
              diagnostics: [],
              mcp: [
                {
                  name: sourceName,
                  transport: 'streamable-http',
                  endpoint: 'https://example.test/mcp',
                },
              ],
            })),
          install: () => {},
          remove: () => {},
        },
      },
      () => ({
        generation: 1,
        storeId: 'store',
        sessionId: 'session',
        workspaceId: 'workspace',
        selection: 1,
      }),
    );
    const fresh = await owner.invokeMcp(
      { ...request, method: 'settings.plugins.mcp.read' },
      operations,
    );
    if (fresh.kind !== 'settings.plugins.mcp') throw Error('expected_mcp_facts');
    expect(events).toEqual([['lookup', 'original-a'], 'read-b']);
    expect(fresh.submissions).toEqual([]);
    const submitted = owner.invokeMcp(
      {
        ...request,
        method: 'settings.plugins.mcp.submit',
        observationId: fresh.observationId,
        operation: 'approve',
      },
      operations,
    );
    if (remainsUnknown) {
      await expect(submitted).rejects.toThrow('mcp_operation_pending');
      expect(events).toEqual([['lookup', 'original-a'], 'read-b']);
    } else {
      expect(await submitted).toEqual({
        kind: 'settings.plugins.mcp.submission',
        submission: { commandId: 'new-b', phase: 'pending', operation: 'approve' },
      });
      expect(events).toEqual([
        ['lookup', 'original-a'],
        'read-b',
        ['submit', { kind: 'approve', serverId: serverB }],
      ]);
    }
  });
}

test('Main checks the recorded ref and only updates the originally inspected market', async () => {
  const oldRevision = 'a'.repeat(40);
  const nextRevision = 'b'.repeat(40);
  const files = new Map([['plugin.json', new Uint8Array([1])]]);
  const switched = {
    name: 'switching-service',
    transport: 'streamable-http',
    endpoint: 'https://mcp.example.com/switching',
  } as const;
  const moved = {
    name: 'moving-service',
    transport: 'streamable-http',
    endpoint: 'https://mcp.example.com/previous-entrypoint',
  } as const;
  const unchanged = { ...switched, name: 'same-service' };
  const description = {
    manifest: { name: 'market' },
    skills: [],
    diagnostics: [],
    mcp: [
      unchanged,
      {
        name: switched.name,
        transport: 'stdio' as const,
        stdio: { command: 'node', args: ['private-launcher.js'] },
      },
      {
        ...moved,
        endpoint: 'https://mcp.example.com/new-entrypoint',
        registryCredential: 'api-key' as const,
      },
      { ...switched, name: 'added-service' },
    ],
  };
  const installed = {
    id: 'market-a',
    source: 'owner/market',
    revision: oldRevision,
    ref: 'release/next',
    enabled: true,
    ...description,
    mcp: [unchanged, switched, moved, { ...switched, name: 'removed-service' }],
  };
  const requests: unknown[] = [];
  const changes: unknown[] = [];
  let desktopActive = true;
  const owner = new NativeAgentPlugins(
    {
      async acquire(repository, ref) {
        requests.push([repository, ref]);
        return { source: repository, revision: nextRevision, files };
      },
      inspect: () => description,
      store: {
        list: () => [installed],
        install: () => {
          throw Error('not an install');
        },
        async update(input, pluginId, previousRevision, workspaceId, _reportFiles, beforeCommit) {
          await beforeCommit?.();
          changes.push([pluginId, previousRevision, workspaceId, input.ref]);
          expect(input.files).toBe(files);
          installed.revision = input.revision;
        },
        remove() {},
      },
    },
    () => ({ generation: 1, storeId: 'store', workspaceId: 'workspace', selection: 3 }),
    async () => desktopActive,
  );
  const check = {
    ...identity,
    method: 'settings.plugins.checkUpdate',
    pluginId: 'market-a',
  } as const;
  const checked = await owner.invoke(check);
  if (checked?.kind !== 'settings.plugins.inspection') throw Error('expected_inspection');
  expect(requests).toEqual([['owner/market', 'release/next']]);
  expect(checked.inspection.mcpChanges).toEqual([
    { name: switched.name, before: 'streamable-http', after: 'stdio' },
    {
      name: moved.name,
      before: 'streamable-http',
      after: 'streamable-http',
      credentialRequirementChanged: true,
    },
    { name: 'added-service', before: undefined, after: 'streamable-http' },
    { name: 'removed-service', before: 'streamable-http' },
  ]);
  const preview = JSON.stringify(checked.inspection);
  expect(preview).not.toContain('new-entrypoint');
  expect(preview).not.toContain('previous-entrypoint');
  expect(preview).not.toContain('private-launcher.js');
  expect(changes).toBeEmpty();
  expect(installed.revision).toBe(oldRevision);
  const confirm = { ...identity, inspectionId: checked.inspection.inspectionId };
  await expect(owner.invoke({ ...confirm, method: 'settings.plugins.install' })).rejects.toThrow(
    'plugin_inspection_expired',
  );
  await expect(owner.invoke({ ...confirm, method: 'settings.plugins.update' })).rejects.toThrow(
    'plugin_update_active_work',
  );
  expect(installed.revision).toBe(oldRevision);
  expect(changes).toBeEmpty();
  desktopActive = false;
  const next = await owner.invoke(check);
  if (next?.kind !== 'settings.plugins.inspection') throw Error('expected_inspection');
  expect(
    await owner.invoke({
      ...confirm,
      method: 'settings.plugins.update',
      inspectionId: next.inspection.inspectionId,
    }),
  ).toMatchObject({
    kind: 'settings.plugins.list',
    plugins: [{ pluginId: 'market-a', revision: nextRevision, enabled: true }],
  });
  expect(changes).toEqual([['market-a', oldRevision, 'workspace', 'release/next']]);
  expect(requests).toEqual([
    ['owner/market', 'release/next'],
    ['owner/market', 'release/next'],
  ]);
  await expect(owner.invoke({ ...confirm, method: 'settings.plugins.update' })).rejects.toThrow(
    'plugin_inspection_expired',
  );
  expect(changes).toHaveLength(1);
});

test('a missing historical selector does not silently track HEAD; a blank new selector does', async () => {
  const revision = 'a'.repeat(40);
  const files = new Map([['plugin.json', new Uint8Array([1])]]);
  const description = { manifest: { name: 'market' }, skills: [], mcp: [], diagnostics: [] };
  const installed = {
    id: 'market-a',
    source: 'owner/market',
    revision,
    ref: undefined as string | null | undefined,
    enabled: true,
    ...description,
  };
  const refs: Array<string | undefined> = [];
  const owner = new NativeAgentPlugins(
    {
      async acquire(repository, ref) {
        refs.push(ref);
        return { source: repository, revision, files };
      },
      inspect: () => description,
      store: {
        list: () => [installed],
        install(input) {
          installed.ref = input.ref;
        },
        remove() {},
      },
    },
    () => ({ generation: 1, storeId: 'store', workspaceId: 'workspace', selection: 3 }),
  );
  const request = {
    ...identity,
    method: 'settings.plugins.checkUpdate' as const,
    pluginId: 'market-a',
  };
  const latest = await owner.invoke(request);
  if (latest?.kind !== 'settings.plugins.inspection') throw Error('expected_inspection');
  expect(latest.inspection.revision).toBe(revision);
  await expect(
    owner.invoke({
      ...identity,
      method: 'settings.plugins.update',
      inspectionId: latest.inspection.inspectionId,
    }),
  ).rejects.toThrow('plugin_inspection_expired');
  const added = await owner.invoke({
    ...identity,
    method: 'settings.plugins.inspect',
    repository: installed.source,
  });
  if (added?.kind !== 'settings.plugins.inspection') throw Error('expected_inspection');
  await owner.invoke({
    ...identity,
    method: 'settings.plugins.install',
    inspectionId: added.inspection.inspectionId,
  });
  expect(installed.ref).toBeNull();
  await owner.invoke(request);
  expect(refs).toEqual([revision, undefined, undefined]);
});

test('real local store loss does not produce a market row, remote request, or repair', async () => {
  const profile = await realpath(await mkdtemp(join(tmpdir(), 'kite-native-filter-')));
  try {
    const store = createAgentPluginStore(profile);
    const manifest = Buffer.from(
      JSON.stringify({
        $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
        name: 'a-market',
      }),
    );
    const files = new Map([['plugin.json', manifest]]);
    store.install({ source: 'first/market', revision: 'a'.repeat(40), files }, 'workspace');
    const other = store.install(
      { source: 'second/other-market', revision: 'a'.repeat(40), files },
      'workspace',
    );
    const owner = new NativeAgentPlugins(
      {
        acquire: async () => {
          throw Error('unexpected_remote_fetch');
        },
        inspect: () => {
          throw Error('unexpected_inspect');
        },
        store,
      },
      () => ({ generation: 1, storeId: 'store', workspaceId: 'workspace', selection: 3 }),
    );
    const root = join(profile, 'agent-plugins');
    const current = join(root, 'market', '.kite-plugin', 'current.json');
    const original = await readFile(current, 'utf8');
    await rm(join(root, 'market', 'plugin.json'));
    expect(await owner.invoke({ ...identity, method: 'settings.plugins.list' })).toMatchObject({
      kind: 'settings.plugins.list',
      plugins: [{ pluginId: other.id, enabled: true }],
    });
    expect(await readFile(current, 'utf8')).toBe(original);
    await rm(root, { recursive: true });
    expect(await owner.invoke({ ...identity, method: 'settings.plugins.list' })).toEqual({
      kind: 'settings.plugins.list',
      plugins: [],
    });
  } finally {
    await rm(profile, { recursive: true, force: true });
  }
});
