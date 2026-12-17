import { expect, test } from 'bun:test';
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pluginPackage } from '@kite-ai/plugins';
import {
  bundledAppVersions,
  createAgentPluginStore,
  resolveMarketplaceApp,
} from '@kite-ai/service/agent-plugins';
import { directory } from '../../../../packages/plugins/scripts/sync-plugin-tools';
import type { NativeCaller } from '../../electron/caller/core';
import { invokeSettings } from '../../electron/caller/settings';
import { GlobalPluginTools } from '../../electron/global-plugin-tools';
import { decodeNativeRequest } from '../../electron/native-ipc';
import { isNativeSettingsRequest } from '../../src/native-settings-bridge';
import { pluginConnectionsFixture, pluginScope } from '../plugin-connections.fixture';

test('vendor catalogues are display-only and unknown providers have no fallback', async () => {
  for (const [id, name] of [
    ['linear', 'list_issues'],
    ['feishu', 'search-user'],
    ['notion', 'notion-search'],
    ['github', 'actions_get'],
  ] as const) {
    const { tools, partial } = pluginPackage(`kite-apps:${id}`, '0.1.0')!;
    expect(partial).toBe(id === 'linear');
    expect(pluginPackage(`kite-apps:${id}`, '0.1.0')).not.toHaveProperty('skills');
    expect(pluginPackage(`kite-apps:${id}`, '0.2.0')).toBeUndefined();
    expect(tools.some((tool) => tool.name === name)).toBe(true);
    expect(new Set(tools.map((tool) => tool.name)).size).toBe(tools.length);
    expect(tools.every((tool) => tool.description && tool.access === 'unknown')).toBe(true);
  }
  expect(pluginPackage('kite-apps:other', '0.1.0')).toBeUndefined();
  await expect(directory(async () => '<html>unavailable</html>')).rejects.toThrow(
    'Unexpected Notion index',
  );
});

type Fixture = Awaited<ReturnType<typeof pluginConnectionsFixture>>;

test('bundled releases upgrade and roll back through Main, the worker and cold Store reads', async () => {
  const profilePath = await realpath(await mkdtemp(join(tmpdir(), 'kite-app-releases-')));
  try {
    const entryId = 'kite-apps:github';
    const { context, revision } = resolveMarketplaceApp(entryId, '0.1.0');
    const input = {
      source: context.registryUrl,
      revision,
      files: new Map<string, Uint8Array>(),
      marketplace: { entryId, registry: context },
    };
    const initial = createAgentPluginStore(profilePath).install(input, 'w');
    const child = Bun.spawn(
      [
        process.execPath,
        join(import.meta.dir, '../plugin-release-lifecycle.fixture.ts'),
        profilePath,
      ],
      { stdout: 'pipe', stderr: 'pipe' },
    );
    const [code, out, err] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);
    if (code !== 0) throw Error(out + err);
    expect(out).toContain('verified plugin upgrade and rollback');

    // Open the upgraded profile with the old catalogue. Its installation and
    // credentials stay on disk, and an older client cannot silently replace it.
    const pointer = join(profilePath, 'agent-plugins', initial.id, '.kite-plugin', 'current.json');
    const before = await readFile(pointer);
    const older = createAgentPluginStore(profilePath);
    expect(older.marketplaceRegistration(entryId, 'w').state).toBe('unsupported');
    expect(older.mcpSources('w').some((s) => s.pluginId === initial.id)).toBe(false);
    expect(() => older.install(input, 'w')).toThrow('plugin_store_current_unsupported');
    expect(await readFile(pointer)).toEqual(before);
  } finally {
    await rm(profilePath, { recursive: true, force: true });
  }
}, 30_000);

async function install({ respond }: Fixture, slug: string) {
  const entryId = `kite-apps:${slug}`;
  const intent = {
    ...pluginScope,
    method: 'settings.plugins.marketplace.inspect',
    entryId,
  } as const;
  expect(decodeNativeRequest(intent)).toEqual(intent);
  expect(isNativeSettingsRequest(intent)).toBe(true);
  const inspected = await respond(intent);
  if (inspected?.kind !== 'settings.plugins.inspection') throw Error('missing_inspection');
  const install = {
    method: 'settings.plugins.install',
    ...pluginScope,
    inspectionId: inspected.inspection.inspectionId,
  } as const;
  const result = await respond(install);
  if (result?.kind !== 'settings.plugins.list') throw Error('missing_registration');
  const plugin = result.plugins.find((item) => item.marketplaceEntryId === entryId)!;
  expect(plugin.revision).toBe(inspected.inspection.revision);
  expect(plugin.mcp).toHaveLength(1);
  expect(plugin.mcp[0]?.ready).toBe(false);
  await expect(respond(install)).rejects.toThrow('plugin_inspection_expired');
  return {
    ...pluginScope,
    sessionId: 'a',
    pluginId: plugin.pluginId,
    serverId: plugin.mcp[0]!.serverId!,
  };
}

async function observe(f: Fixture, scope: Awaited<ReturnType<typeof install>>) {
  const facts = await f.respond({ ...scope, method: 'settings.plugins.mcp.read' });
  if (facts?.kind !== 'settings.plugins.mcp') throw Error('missing_facts');
  return {
    facts,
    submit: {
      ...scope,
      method: 'settings.plugins.mcp.submit',
      observationId: facts.observationId,
    } as const,
  };
}

test('the native install bridge takes only a released app ID and rejects caller-supplied endpoints and options', async () => {
  const intent = {
    ...pluginScope,
    method: 'settings.plugins.marketplace.inspect',
    entryId: 'kite-apps:linear',
  };
  for (const extra of [
    { entryId: 'kite-apps:other' },
    { entryId: 'KITE-APPS:linear' },
    { optionId: 'override' },
    { url: 'https://example.com' },
    { headers: { Authorization: 'Bearer unknown' } },
  ]) {
    expect(isNativeSettingsRequest({ ...intent, ...extra })).toBe(false);
    expect(() => decodeNativeRequest({ ...intent, ...extra })).toThrow('invalid_native_request');
  }
  const f = await pluginConnectionsFixture();
  try {
    const preview = await f.respond({
      ...pluginScope,
      method: 'settings.plugins.marketplace.inspect',
      entryId: 'kite-apps:feishu',
    });
    if (preview?.kind !== 'settings.plugins.inspection') throw Error('missing_inspection');
    f.state.selection++;
    await expect(
      f.respond({
        ...pluginScope,
        method: 'settings.plugins.install',
        inspectionId: preview.inspection.inspectionId,
      }),
    ).rejects.toThrow('plugin_inspection_expired');
    expect(await f.respond({ ...pluginScope, method: 'settings.plugins.list' })).toEqual({
      kind: 'settings.plugins.list',
      plugins: [],
      bundledVersions: bundledAppVersions,
    });
    for (const slug of ['feishu', 'linear', 'notion', 'github']) await install(f, slug);
    const list = await f.respond({ ...pluginScope, method: 'settings.plugins.list' });
    if (list?.kind !== 'settings.plugins.list') throw Error('missing_plugins');
    expect(list.plugins.map((p) => p.manifest.name).sort()).toEqual(
      ['GitHub', 'Linear', 'Notion', '飞书'].sort(),
    );
    for (const plugin of list.plugins) {
      const check = await f.respond({
        ...pluginScope,
        method: 'settings.plugins.checkUpdate',
        pluginId: plugin.pluginId,
      });
      expect(check).toMatchObject({
        kind: 'settings.plugins.inspection',
        inspection: {
          manifest: {
            name: plugin.manifest.name,
            version: plugin.manifest.version,
            description: plugin.manifest.description,
          },
          revision: plugin.revision,
        },
      });
      expect(plugin.manifest.version).toBe(list.bundledVersions?.[plugin.marketplaceEntryId!]);
    }
    expect(f.operations).toEqual([]);
    expect(f.loggedIn.size).toBe(0);
  } finally {
    await f.close();
  }
});

test('catalogue reads use pinned desktop identities and never accept renderer-selected resource paths', async () => {
  const f = await pluginConnectionsFixture();
  try {
    const scope = await install(f, 'linear');
    const list = await f.respond({ ...pluginScope, method: 'settings.plugins.list' });
    if (list?.kind !== 'settings.plugins.list') throw Error('missing_plugins');
    const revision = list.plugins[0]!.revision;
    const tools = { ...scope, revision, method: 'settings.plugins.mcp.tools' } as const;
    f.ready.add(scope.serverId);
    await expect(f.respond({ ...tools, revision: 'f'.repeat(40) })).rejects.toThrow(
      'plugin_mcp_source_unavailable',
    );
    expect(f.catalogueReads).toEqual([]);
    const page = await f.respond(tools);
    if (page?.kind !== 'settings.plugins.mcp.tools' || !page.snapshot) throw Error('missing_tools');
    const snapshot = page.snapshot;
    const skills = { ...scope, revision, snapshot, method: 'settings.plugins.mcp.skills' } as const;
    const published = await f.respond(skills);
    if (published?.kind !== 'settings.plugins.mcp.skills') throw Error('missing_skills');
    const skill = {
      ...skills,
      method: 'settings.plugins.mcp.skill',
      skillId: published.skills[0]!.id,
    } as const;
    const bundle = f.installBundle();
    const local = {
      ...pluginScope,
      method: 'settings.plugins.skill.document',
      pluginId: bundle.id,
      revision: bundle.revision,
      name: 'meeting-notes',
    } as const;
    for (const request of [tools, skills, skill, local, { ...tools, snapshot, start: 7 }]) {
      expect(isNativeSettingsRequest(request)).toBe(true);
      expect(decodeNativeRequest(request)).toEqual(request);
    }
    for (const request of [
      { ...tools, start: 7 },
      { ...tools, snapshot },
      { ...tools, snapshot, start: 0 },
      { ...tools, snapshot, start: 16384 },
      { ...skills, snapshot: 'other' },
      { ...skills, uri: 'file:///example' },
      { ...skill, skillId: '../notes' },
      { ...skill, path: 'SKILL.md' },
      { ...local, name: '../meeting-notes' },
      { ...local, path: 'skills/meeting-notes/SKILL.md' },
    ]) {
      expect(isNativeSettingsRequest(request)).toBe(false);
      expect(() => decodeNativeRequest(request)).toThrow('invalid_native_request');
    }
    expect(await f.respond(skill)).toMatchObject({
      kind: 'settings.plugins.mcp.skill',
      verified: true,
      snapshot,
      skillId: skill.skillId,
    });
    expect(await f.respond(local)).toMatchObject({
      kind: 'settings.plugins.skill.document',
      body: expect.stringContaining('整理步骤'),
    });
    expect(f.catalogueReads).toEqual(['tools', 'skills', 'skill']);
    expect(f.operations).toEqual([]);
  } finally {
    await f.close();
  }
}, 30000);

test('plugin readiness survives session changes without probing a session catalogue', async () => {
  const f = await pluginConnectionsFixture(true);
  try {
    const app = await install(f, 'linear');
    f.loggedIn.add(app.serverId);
    f.ready.add(app.serverId);
    const caller = {
      agentPlugins: f.owner,
      generation: pluginScope.generation,
      selected: 'a',
      mcp: {},
      client: {
        serverInfo: { storeId: pluginScope.expectedStoreId },
        getPluginReadiness: async () => ({ readyServerIds: [app.serverId] }),
      },
    };
    async function view() {
      const reply = await invokeSettings.call(
        caller as unknown as NativeCaller,
        { ...pluginScope, method: 'settings.plugins.list' },
        { generation: pluginScope.generation, localDraftRequest: false, openingDraft: undefined },
      );
      if (
        !reply ||
        !('kind' in reply) ||
        reply.kind !== 'settings.plugins.list' ||
        !('plugins' in reply)
      )
        throw Error('missing_state');
      return reply.plugins[0];
    }
    expect(await view()).toMatchObject({ account: 'authorized', mcp: [{ ready: true }] });
    f.state.away = true;
    expect(await view()).toMatchObject({ account: 'authorized', mcp: [{ ready: true }] });
    caller.selected = 'another';
    expect(await view()).toMatchObject({ account: 'authorized', mcp: [{ ready: true }] });
    expect(f.catalogueReads).toEqual([]);
    expect(f.accountReads).toEqual([]);
    expect(f.operations).toEqual([]);
  } finally {
    await f.close();
  }
}, 30000);

test('public tool metadata needs no installation, session or account and accepts no endpoint', async () => {
  const f = await pluginConnectionsFixture(true);
  try {
    const request = {
      method: 'settings.plugins.publicTools',
      generation: 1,
      expectedStoreId: 'store',
      entryId: 'kite-apps:linear',
    } as const;
    expect(decodeNativeRequest(request)).toEqual(request);
    for (const extra of [
      { workspaceId: 'w' },
      { url: 'https://example.test' },
      { secret: 'private' },
      { sessionId: 'a' },
      { operation: 'login' },
    ])
      expect(isNativeSettingsRequest({ ...request, ...extra })).toBeFalse();
    expect(await f.respond(request)).toMatchObject({
      kind: 'settings.plugins.mcp.tools',
      total: 8,
      supportsSkills: false,
    });
    expect(await f.respond({ ...request, entryId: 'kite-apps:github' })).toMatchObject({
      snapshot: null,
      tools: [],
    });
    expect(f.operations).toEqual([]);
    expect(f.accountReads).toEqual([]);
    expect(f.catalogueReads).toEqual([]);
  } finally {
    await f.close();
  }
});

test('app cards reflect global accounts without consuming the selected account observation or opening a session', async () => {
  const f = await pluginConnectionsFixture(true);
  try {
    const linear = await install(f, 'linear');
    const github = await install(f, 'github');
    const scope = { generation: 1, expectedStoreId: 'store' };
    async function card(pluginId: string) {
      const reply = await f.respond({ ...scope, method: 'settings.plugins.list' });
      if (reply?.kind !== 'settings.plugins.list') throw Error('missing_list');
      return reply.plugins.find((plugin) => plugin.pluginId === pluginId)!;
    }
    const initial = await card(linear.pluginId);
    expect(initial.account).toBe('missing');
    f.loggedIn.add(linear.serverId);
    const target = {
      ...scope,
      method: 'settings.plugins.account' as const,
      pluginId: linear.pluginId,
      serverId: linear.serverId,
      revision: initial.revision,
    };
    const status = await f.respond({ ...target, operation: 'status' });
    if (status?.kind !== 'settings.plugins.account') throw Error('missing_status');
    expect((await card(linear.pluginId)).account).toBe('authorized');
    expect((await card(github.pluginId)).account).toBe('missing');
    expect(f.catalogueReads).toEqual([]);
    expect(f.operations).toEqual([]);
    const request = { ...target, operation: 'tools' } as const;
    expect(decodeNativeRequest(request)).toEqual(request);
    for (const extra of [
      { workspaceId: 'w' },
      { sessionId: 'a' },
      { serverUrl: 'https://example.test' },
      { observationId: 1 },
      { secret: 'private' },
      { commandId: 'x' },
    ])
      expect(isNativeSettingsRequest({ ...request, ...extra })).toBeFalse();
    expect(await f.respond(request)).toMatchObject({
      kind: 'settings.plugins.mcp.tools',
      serverId: linear.serverId,
      supportsSkills: false,
      total: 8,
      next: null,
    });
    expect(f.operations).toEqual([]);
    await f.respond({ ...target, operation: 'clear', observationId: status.observationId });
    f.ready.add(linear.serverId);
    expect((await card(linear.pluginId)).account).toBe('missing');
    await expect(f.respond(request)).rejects.toThrow();
    f.loggedIn.add(linear.serverId);
    f.state.refreshRejected = true;
    expect((await card(linear.pluginId)).account).toBe('reauth');
    f.state.vaultLocked = true;
    expect((await card(linear.pluginId)).account).toBe('unavailable');
  } finally {
    await f.close();
  }
}, 30000);

test('app account authorization belongs to the installation and consumes its own observation without any workspace', async () => {
  const f = await pluginConnectionsFixture(true);
  try {
    const feishu = await install(f, 'feishu');
    const github = await install(f, 'github');
    const linear = await install(f, 'linear');
    f.state.canWrite = false;
    const list = await f.respond({
      method: 'settings.plugins.list',
      generation: 1,
      expectedStoreId: 'store',
    });
    if (list?.kind !== 'settings.plugins.list') throw Error('missing_list');
    const account = ({ pluginId, serverId }: typeof feishu) => ({
      generation: 1,
      expectedStoreId: 'store',
      pluginId,
      serverId,
      revision: list.plugins.find((plugin) => plugin.pluginId === pluginId)!.revision,
      method: 'settings.plugins.account' as const,
    });
    async function status(plugin: typeof feishu) {
      const request = { ...account(plugin), operation: 'status' } as const;
      expect(decodeNativeRequest(request)).toEqual(request);
      const value = await f.respond(request);
      if (value?.kind !== 'settings.plugins.account') throw Error('missing_account');
      return value;
    }
    const token = await status(github);
    expect(token.requiresLogin).toBeFalse();
    await expect(
      f.respond({ ...account(github), operation: 'login', observationId: token.observationId }),
    ).rejects.toThrow('plugin_mcp_observation_changed');
    const initial = await status(feishu);
    expect(initial).toMatchObject({ requiresLogin: true, credentialPresent: false });
    const request = {
      ...account(feishu),
      operation: 'login',
      observationId: initial.observationId,
    } as const;
    for (const extra of [
      { sessionId: 'a' },
      { workspaceId: 'w' },
      { secret: 'fixture-token' },
      { url: 'https://example.org' },
      { operation: 'connect' },
      { revision: 'bad' },
    ]) {
      expect(isNativeSettingsRequest({ ...request, ...extra })).toBeFalse();
      expect(() => decodeNativeRequest({ ...request, ...extra })).toThrow('invalid_native_request');
    }
    expect(f.operations).toEqual([]);
    const login = await f.respond(request);
    if (login?.kind !== 'settings.plugins.mcp.submission') throw Error('missing_login');
    expect(login.submission).toMatchObject({
      operation: 'login',
      phase: 'pending',
      cancellable: true,
    });
    await expect(f.respond(request)).rejects.toThrow('plugin_mcp_observation_changed');
    f.state.selection++;
    const current = await status(feishu);
    expect(current.submission).toEqual(login.submission);
    await expect(f.respond({ ...request, observationId: current.observationId })).rejects.toThrow(
      'plugin_mcp_observation_changed',
    );
    const lookup = {
      ...account(feishu),
      operation: 'lookup',
      commandId: login.submission.commandId,
    } as const;
    await expect(f.respond({ ...lookup, ...account(linear) })).rejects.toThrow(
      'plugin_mcp_submission_unavailable',
    );
    await expect(f.respond({ ...lookup, expectedStoreId: 'another' })).rejects.toThrow(
      'plugin_mcp_scope_changed',
    );
    expect(await f.respond(lookup)).toMatchObject({
      submission: { phase: 'pending', browserOpened: true },
    });
    expect(await f.respond({ ...lookup, operation: 'cancel' })).toMatchObject({
      submission: { phase: 'cancelled', operation: 'login' },
    });
    expect((await status(feishu)).requiresLogin).toBeTrue();
    expect(f.operations).toEqual(['login', 'cancel']);
    expect(f.journal.size).toBe(0);
  } finally {
    await f.close();
  }
});

test('without the desktop sign-in port, OAuth requires a challenge and binds to one pending command', async () => {
  const f = await pluginConnectionsFixture();
  try {
    const linear = await install(f, 'linear');
    const other = await install(f, 'notion');
    const initial = await observe(f, linear);
    expect(initial.facts.loginAllowed).toBeFalse();
    await expect(f.respond({ ...initial.submit, operation: 'login' })).rejects.toThrow(
      'plugin_mcp_observation_changed',
    );
    const challenge = await f.respond({ ...initial.submit, operation: 'connect' });
    expect(challenge).toMatchObject({
      submission: { phase: 'failed', error: 'mcp_oauth_login_required' },
    });
    const { submit, facts } = await observe(f, linear);
    expect(facts.loginAllowed).toBeTrue();
    const login = await f.respond({ ...submit, operation: 'login' });
    if (login?.kind !== 'settings.plugins.mcp.submission') throw Error('missing_login');
    expect(login.submission).toMatchObject({ phase: 'pending', cancellable: true });
    const cancel = {
      ...linear,
      method: 'settings.plugins.mcp.cancel',
      commandId: login.submission.commandId,
    } as const;
    expect(decodeNativeRequest(cancel)).toEqual(cancel);
    await expect(f.respond({ ...cancel, ...other })).rejects.toThrow(
      'plugin_mcp_submission_unavailable',
    );
    await expect(f.respond({ ...cancel, sessionId: 'b' })).rejects.toThrow(
      'plugin_mcp_session_unavailable',
    );
    await expect(f.respond({ ...cancel, commandId: 'different' })).rejects.toThrow(
      'plugin_mcp_submission_unavailable',
    );
    expect(f.operations).toEqual(['connect', 'login']);
    expect(await f.respond(cancel)).toMatchObject({
      submission: { phase: 'cancelled', operation: 'login' },
    });
    await expect(f.respond(cancel)).rejects.toThrow('plugin_mcp_submission_unavailable');
    expect(f.operations).toEqual(['connect', 'login', 'cancel']);
    expect(f.loggedIn.size).toBe(0);
  } finally {
    await f.close();
  }
});

test('authorization clearing needs a writable observation and unsupported revocation keeps credentials', async () => {
  const f = await pluginConnectionsFixture();
  try {
    const app = await install(f, 'feishu');
    const initial = await observe(f, app);
    await expect(f.respond({ ...initial.submit, operation: 'clear' })).rejects.toThrow(
      'plugin_mcp_observation_changed',
    );
    f.loggedIn.add(app.serverId);
    f.ready.add(app.serverId);
    f.state.canWrite = false;
    const readonly = await observe(f, app);
    expect(readonly.facts.canClearAuthorization).toBeUndefined();
    f.state.canWrite = true;
    await expect(f.respond({ ...readonly.submit, operation: 'revoke' })).rejects.toThrow(
      'plugin_mcp_observation_changed',
    );
    const stale = await observe(f, app);
    f.state.selection++;
    await expect(f.respond({ ...stale.submit, operation: 'clear' })).rejects.toThrow(
      'plugin_mcp_observation_changed',
    );
    const { submit, facts } = await observe(f, app);
    expect(facts.canClearAuthorization).toBeTrue();
    f.state.supportsRevocation = false;
    expect(await f.respond({ ...submit, operation: 'revoke' })).toMatchObject({
      submission: { revocationUnsupported: true },
    });
    const current = await observe(f, app);
    expect(current.facts.credentialPresent).toBeTrue();
    expect(await f.respond({ ...current.submit, operation: 'clear' })).toMatchObject({
      submission: { phase: 'completed' },
    });
    expect((await observe(f, app)).facts.credentialPresent).toBeFalse();
    expect(f.operations).toEqual(['revoke', 'clear']);
  } finally {
    await f.close();
  }
});

test('a GitHub token belongs to the scoped Vault only and never enables OAuth actions', async () => {
  const f = await pluginConnectionsFixture();
  try {
    const app = await install(f, 'github');
    f.state.vaultLocked = true;
    const locked = await observe(f, app);
    expect(locked.facts.registryCredential?.canWrite).toBeFalse();
    f.state.vaultLocked = false;
    const initial = await observe(f, app);
    expect(initial.facts.canConnect).toBeFalse();
    const update = {
      ...app,
      method: 'settings.plugins.mcp.credential',
      operation: 'save',
      secret: 'fixture-token',
    } as const;
    await expect(
      f.respond({ ...update, observationId: locked.facts.observationId }),
    ).rejects.toThrow('plugin_mcp_observation_changed');
    await f.respond({ ...update, observationId: initial.facts.observationId });
    const { facts, submit } = await observe(f, app);
    expect(facts.canConnect).toBeTrue();
    expect(facts.canClearAuthorization).toBeUndefined();
    expect(JSON.stringify(facts)).not.toContain('fixture-token');
    for (const operation of ['login', 'clear', 'revoke'] as const)
      await expect(f.respond({ ...submit, operation })).rejects.toThrow(
        'plugin_mcp_observation_changed',
      );
    expect(f.operations).toEqual([]);
  } finally {
    await f.close();
  }
});

test('inspected skills are read-only, revision-bound and retired on installation', async () => {
  const f = await pluginConnectionsFixture();
  try {
    const result = await f.respond({
      ...pluginScope,
      method: 'settings.plugins.inspect',
      repository: 'kite-test/team-notes',
    });
    if (result?.kind !== 'settings.plugins.inspection') throw Error('missing_inspection');
    const { inspectionId, revision } = result.inspection;
    const read = {
      ...pluginScope,
      method: 'settings.plugins.skill.preview',
      inspectionId,
      revision,
      name: 'meeting-notes',
    } as const;
    expect(decodeNativeRequest(read)).toEqual(read);
    expect(isNativeSettingsRequest({ ...read, path: '/file' })).toBeFalse();
    expect(isNativeSettingsRequest({ ...read, name: '../file' })).toBeFalse();
    await expect(f.respond({ ...read, name: 'missing' })).rejects.toThrow(
      'plugin_skill_unavailable',
    );
    await expect(f.respond({ ...read, revision: '1'.repeat(40) })).rejects.toThrow(
      'plugin_inspection_expired',
    );
    const preview = await f.respond(read);
    expect(preview).toMatchObject({ kind: read.method, body: expect.stringContaining('整理步骤') });
    expect(JSON.stringify(preview)).not.toContain('description:');
    expect(await f.respond({ ...pluginScope, method: 'settings.plugins.list' })).toMatchObject({
      plugins: [],
    });
    await f.respond({ ...pluginScope, method: 'settings.plugins.install', inspectionId });
    await expect(f.respond(read)).rejects.toThrow('plugin_inspection_expired');
  } finally {
    await f.close();
  }
}, 30000);

test('account previews share discovery across selections and panels without a startup handshake', async () => {
  const f = await pluginConnectionsFixture(true);
  try {
    const linear = await install(f, 'linear');
    await install(f, 'notion');
    f.loggedIn.add(linear.serverId);
    const scope = { generation: 1, expectedStoreId: 'store' };
    const list = await f.respond({ ...scope, method: 'settings.plugins.list' });
    if (list?.kind !== 'settings.plugins.list') throw Error('missing_list');
    const revision = list.plugins.find((plugin) => plugin.pluginId === linear.pluginId)!.revision;
    const request = {
      ...scope,
      method: 'settings.plugins.account',
      operation: 'tools',
      pluginId: linear.pluginId,
      serverId: linear.serverId,
      revision,
    } as const;
    expect(f.accountReads).toEqual([]);
    f.owner.release();
    f.state.selection++;
    await Promise.all([f.respond(request), f.respond(request)]);
    expect(f.accountReads).toEqual([linear.serverId]);
    f.state.credentialRevision++;
    await Promise.all([f.respond(request), f.respond(request)]);
    expect(f.accountReads).toEqual([linear.serverId, linear.serverId]);
    f.loggedIn.clear();
    await expect(f.respond(request)).rejects.toThrow();
    expect(f.operations).toEqual([]);
    expect(f.catalogueReads).toEqual([]);
  } finally {
    await f.close();
  }
});

test('knowledge apps register distinct application accounts through Main without credentials', async () => {
  const f = await pluginConnectionsFixture();
  try {
    const ids = new Set<string>();
    for (const id of ['zotero', 'memos', 'siyuan', 'joplin']) {
      const scope = await install(f, id);
      ids.add(scope.pluginId);
      expect(scope.serverId).toBeTruthy();
    }
    expect(ids.size).toBe(4);
    expect(f.loggedIn.size).toBe(0);
  } finally {
    await f.close();
  }
});

test('Obsidian confirms the installed endpoint before saving and cancellation keeps the account unchanged', async () => {
  let accepted = false;
  const f = await pluginConnectionsFixture(true, async (target, verify) => {
    verify();
    expect(target.kind).toBe('obsidian');
    expect(target.endpoint).toBe('https://127.0.0.1:27124/mcp/');
    expect(JSON.stringify(target)).not.toContain('fixture-token');
    if (!accepted) throw Error('mcp_certificate_cancelled');
  });
  try {
    const { pluginId, serverId } = await install(f, 'obsidian');
    const scope = { generation: 1, expectedStoreId: 'store' };
    const list = await f.respond({ ...scope, method: 'settings.plugins.list' });
    if (list?.kind !== 'settings.plugins.list') throw Error('missing_list');
    const account = {
      ...scope,
      method: 'settings.plugins.account' as const,
      pluginId,
      serverId,
      revision: list.plugins.find((p) => p.pluginId === pluginId)!.revision,
    };
    const status = await f.respond({ ...account, operation: 'status' });
    if (status?.kind !== 'settings.plugins.account') throw Error('missing_status');
    const save = () =>
      f.respond({
        ...account,
        operation: 'save',
        observationId: status.observationId,
        secret: 'fixture-token',
      });
    await expect(save()).rejects.toThrow('mcp_certificate_cancelled');
    expect(f.loggedIn.has(serverId)).toBeFalse();
    accepted = true;
    await save();
    expect(f.loggedIn.has(serverId)).toBeTrue();
  } finally {
    await f.close();
  }
});

test('the TLS preference accepts only the current store and a boolean, never request trust material', () => {
  const request = {
    method: 'settings.general.mcpTls.save' as const,
    generation: 1,
    expectedStoreId: 'store',
    enabled: true,
  };
  expect(isNativeSettingsRequest(request)).toBeTrue();
  expect(decodeNativeRequest(request)).toEqual(request);
  for (const value of [
    { ...request, enabled: 'false' },
    { ...request, certificate: 'test' },
    { ...request, expectedStoreId: '' },
  ]) {
    expect(isNativeSettingsRequest(value)).toBeFalse();
    expect(() => decodeNativeRequest(value)).toThrow();
  }
});

test('account catalogue capacity bounds live reads without blocking later applications', async () => {
  const cache = new GlobalPluginTools();
  const gate = Promise.withResolvers<void>();
  let loads = 0;
  const read = (serverId: string) =>
    cache.read(
      async (input) => {
        if (input.operation === 'status')
          return {
            kind: 'status',
            credentialPresent: true,
            requiresLogin: false,
            observation: 'valid',
          };
        loads++;
        await gate.promise;
        return { kind: 'tools', snapshot: serverId, protocol: 'test', tools: [] };
      },
      {
        expectedStoreId: 'store',
        pluginId: serverId,
        serverId,
        revision: 'revision',
        installation: 'installed',
      },
      () => {},
    );
  const active = Array.from({ length: 8 }, (_, i) => read(String(i)));
  await expect(read('ninth')).rejects.toThrow('mcp_plugin_catalogue_unavailable');
  gate.resolve();
  await Promise.all(active);
  await read('7');
  expect(loads).toBe(8);
  expect((await read('ninth')).snapshot).toBe('ninth');
  expect(loads).toBe(9);
  cache.reset();
});
