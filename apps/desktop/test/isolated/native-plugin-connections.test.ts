import { expect, test } from 'bun:test';
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAgentPluginStore, resolveMarketplaceApp } from '@kite-ai/service/agent-plugins';
import { decodeNativeRequest } from '../../electron/native-ipc';
import { isNativeSettingsRequest } from '../../src/native-settings-bridge';
import { pluginConnectionsFixture, pluginScope } from '../plugin-connections.fixture';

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
      bundledVersions: {
        'kite-apps:feishu': '0.1.0',
        'kite-apps:github': '0.1.0',
        'kite-apps:notion': '0.1.0',
        'kite-apps:linear': '0.1.0',
      },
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

test('desktop app sign-in uses one writable observation before any challenge or connection', async () => {
  const f = await pluginConnectionsFixture(true);
  try {
    const feishu = await install(f, 'feishu');
    const github = await install(f, 'github');
    const other = await install(f, 'linear');
    f.state.canWrite = false;
    const readOnly = await observe(f, feishu);
    expect(readOnly.facts.loginAllowed).toBeFalse();
    await expect(f.respond({ ...readOnly.submit, operation: 'login' })).rejects.toThrow(
      'plugin_mcp_observation_changed',
    );
    f.state.canWrite = true;
    const token = await observe(f, github);
    expect(token.facts.directLogin).toBeUndefined();
    await expect(f.respond({ ...token.submit, operation: 'login' })).rejects.toThrow(
      'plugin_mcp_observation_changed',
    );
    const initial = await observe(f, feishu);
    expect(initial.facts).toMatchObject({
      directLogin: true,
      loginAllowed: true,
      credentialPresent: false,
    });
    expect(f.operations).toEqual([]);
    const request = { ...initial.submit, operation: 'login' } as const;
    const login = await f.respond(request);
    if (login?.kind !== 'settings.plugins.mcp.submission') throw Error('missing_login');
    expect(login.submission).toMatchObject({
      operation: 'login',
      phase: 'pending',
      cancellable: true,
    });
    await expect(f.respond(request)).rejects.toThrow('plugin_mcp_observation_changed');
    const current = await observe(f, feishu);
    expect(current.facts.loginAllowed).toBeFalse();
    expect(current.facts.submissions).toEqual([login.submission]);
    for (const operation of ['login', 'connect'] as const)
      await expect(f.respond({ ...current.submit, operation })).rejects.toThrow(
        'plugin_mcp_observation_changed',
      );
    const lookup = {
      ...feishu,
      method: 'settings.plugins.mcp.lookup',
      commandId: login.submission.commandId,
    } as const;
    await expect(f.respond({ ...lookup, ...other })).rejects.toThrow(
      'plugin_mcp_submission_unavailable',
    );
    await expect(f.respond({ ...lookup, sessionId: 'b' })).rejects.toThrow(
      'plugin_mcp_session_unavailable',
    );
    expect(await f.respond(lookup)).toMatchObject({
      submission: { phase: 'pending', browserOpened: true },
    });
    expect(await f.respond({ ...lookup, method: 'settings.plugins.mcp.cancel' })).toMatchObject({
      submission: { phase: 'cancelled', operation: 'login' },
    });
    expect((await observe(f, feishu)).facts.loginAllowed).toBeTrue();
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
