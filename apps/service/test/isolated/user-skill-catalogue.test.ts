import { expect, test } from 'bun:test';
import { existsSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import type { AgentRuntime } from '@kite-ai/agent';
import type { JsonObject } from '@kite-ai/agent/config';
import { selectProfile } from '@kite-ai/agent/profile';
import { privateDirectory } from '@kite-ai/agent/windows-path-security';
import { createClient } from '@kite-ai/client';
import { startService } from '../../src';
import { userSkillEnablementPath } from '../../src/http/schema/skill-catalogue';
import { discoverInstalledUserSkills } from '../../src/installed-user-skills';
import { createDefaultSkillCatalogueSource } from '../../src/skill-catalogue';
import { createConfiguredSkillSource, disabledUserSkillIds } from '../../src/skill-source';
import { createUserConfiguration } from '../../src/user-configuration';

const officeEntries = [
  ['docx', 'docx'],
  ['pdf', 'pdf'],
  ['pptx', 'pptx'],
  ['xlsx', 'xlsx'],
].map(([key, name]) => ({
  id: `office.${key}`,
  name,
  source: null,
  state: 'available',
  reason: null,
  requiredCapabilities: [],
  missingCapabilities: [],
}));

function fixture(userDirectory = 'user') {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-user-skills-')));
  const userRoot = join(root, userDirectory);
  privateDirectory(userRoot);
  const profile = selectProfile({ dataRoot: join(root, 'data'), profile: 'owned' });
  privateDirectory(profile.profilePath);
  const path = join(userRoot, 'config.jsonc');
  const calls: string[] = [];
  const runtime = new Proxy(
    {
      async getMetadata() {
        calls.push('getMetadata');
        return { storeId: 'owned-store' };
      },
    },
    {
      get(target, property) {
        if (property in target) return Reflect.get(target, property);
        throw Error(`unexpected_runtime_operation_${String(property)}`);
      },
    },
  ) as unknown as AgentRuntime;
  const skill = (parent: string, name: string, required = '') => {
    privateDirectory(parent);
    writeFileSync(
      join(parent, 'SKILL.md'),
      `---\nname: ${basename(parent)}\ndescription: metadata ${name}\n${required}---\nPRIVATE_SKILL_BODY\n`,
      { mode: 0o600 },
    );
  };
  let explicit: JsonObject = {},
    defaults: JsonObject | undefined;
  const source = (computerAccess?: () => Promise<boolean>, agentsRoot?: string) =>
    createDefaultSkillCatalogueSource({
      profile,
      userConfiguration: createUserConfiguration(path),
      agentsRoot,
      explicit: () => explicit,
      defaults,
      computerAccess,
      allowedCapabilities: ['files.read'],
    });
  return {
    root,
    userRoot,
    profile,
    path,
    calls,
    runtime,
    skill,
    source,
    context: { runtime, storeId: 'owned-store', subjectId: 'owner' },
    configure(value: JsonObject) {
      writeFileSync(path, JSON.stringify(value), { mode: 0o600 });
    },
    explicit(value: JsonObject) {
      explicit = value;
    },
    defaults(value: JsonObject) {
      defaults = value;
    },
    close() {
      rmSync(root, { recursive: true, force: true });
    },
  };
}

test('the paired skill switch updates only the selected global skill and excludes it from new bindings', async () => {
  const f = fixture();
  const install = join(f.userRoot, 'skills', 'notes');
  f.skill(install, 'notes');
  f.skill(join(f.userRoot, 'configured'), 'configured');
  f.configure({ skillSources: [{ id: 'configured', path: 'configured', enabled: false }] });
  const catalogue = f.source();
  const runtime = {
    getMetadata: () => f.runtime.getMetadata(),
    getExtensionCatalogue: () => [],
    getLifecycleState: () => ({ state: 'accepting', reasons: [] }),
    tryBeginShutdown: (_mode: unknown, hooks: { beforeResourceClose: () => Promise<void> }) => ({
      accepted: true,
      completion: hooks.beforeResourceClose(),
    }),
  } as unknown as AgentRuntime;
  const service = await startService({
    runtime,
    skillCatalogue: catalogue,
    userSkillEnablement: catalogue.setUserEnabled,
    subjectId: 'owner',
    buildId: 'skill-enablement',
    profile: {
      dataRoot: f.profile.dataRoot,
      name: f.profile.profile,
      accessKey: f.profile.profileAccessKey,
    },
  });
  const list = () => catalogue.listUser!(f.context);
  const skillId = 'user-skill.notes';
  const toggle = (revision: string, enabled: boolean, id = skillId, storeId = f.context.storeId) =>
    fetch(new URL(userSkillEnablementPath, service.endpoint), {
      method: 'POST',
      headers: {
        authorization: `Bearer ${service.bootstrap.token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ expectedStoreId: storeId, skillId: id, revision, enabled }),
    });
  try {
    const initial = await list();
    expect(initial.entries.find(({ id }) => id === skillId)?.enabled).toBe(true);
    expect((await toggle(initial.revision, false, skillId, 'other-store')).status).toBe(409);
    expect((await toggle(initial.revision, false)).status).toBe(204);
    const disabled = await list();
    expect(disabled.entries.find(({ id }) => id === skillId)).toMatchObject({
      name: 'notes',
      description: 'metadata notes',
      enabled: false,
      state: 'disabled',
    });
    expect(disabled.entries.filter(({ id }) => id !== skillId)).toEqual(
      initial.entries.filter(({ id }) => id !== skillId),
    );
    expect(existsSync(join(install, 'SKILL.md'))).toBe(true);
    expect((await toggle(initial.revision, true)).status).toBe(409);

    expect((await toggle(disabled.revision, false, 'browser-use')).status).toBe(204);
    const noBuiltin = await list();
    expect(noBuiltin.entries.find(({ id }) => id === 'browser-use')?.state).toBe('disabled');
    const configuration = createUserConfiguration(f.path).read().value;
    const bindings = createConfiguredSkillSource({
      userRoot: f.userRoot,
      profile: f.profile,
      toolIds: ['browser.execute'],
      disabledSkills: disabledUserSkillIds(configuration),
      installedUserSkills: await discoverInstalledUserSkills(f.userRoot),
    });
    try {
      const facts = await bindings.list();
      expect(facts.states.find(({ id }) => id === skillId)?.state).toBe('disabled');
      expect(facts.entries.some(({ name }) => ['notes', 'browser-use'].includes(name))).toBe(false);
    } finally {
      await bindings.dispose();
    }
    expect((await toggle(noBuiltin.revision, true, 'configured')).status).toBe(204);
    const configured = await list();
    expect(configured.entries.find(({ id }) => id === 'configured')?.enabled).toBe(true);
    expect((await toggle(configured.revision, true)).status).toBe(204);
    expect((await list()).entries.find(({ id }) => id === skillId)?.state).toBe('available');
  } finally {
    await service.close();
    f.close();
  }
});

test('user Skill document HTTP preview is authenticated, version bound and readonly even when execution dependencies are unavailable', async () => {
  const f = fixture();
  f.skill(join(f.userRoot, 'guide'), 'guide', 'required-capabilities: [files.write]\n');
  f.configure({
    skillSources: [
      { id: 'guide', path: 'guide' },
      { id: 'disabled', path: '/never/read', enabled: false },
    ],
  });
  const source = f.source();
  const runtime = new Proxy(
    {
      getMetadata: () => f.runtime.getMetadata(),
      getExtensionCatalogue: () => [],
      getLifecycleState: () => ({ state: 'accepting', reasons: [] }),
      tryBeginShutdown: (_mode: unknown, hooks: { beforeResourceClose: () => Promise<void> }) => ({
        accepted: true,
        completion: hooks.beforeResourceClose(),
      }),
    },
    {
      get(target, property) {
        if (property in target) return Reflect.get(target, property);
        return undefined;
      },
    },
  ) as unknown as AgentRuntime;
  let oversized = false;
  const service = await startService({
    runtime,
    skillCatalogue: {
      ...source,
      async readUserDocument(context) {
        const value = await source.readUserDocument!(context);
        return oversized ? { ...value, body: '雪'.repeat(400000) } : value;
      },
    },
    subjectId: 'owner',
    buildId: 'skill-preview',
    profile: {
      dataRoot: f.profile.dataRoot,
      name: f.profile.profile,
      accessKey: f.profile.profileAccessKey,
    },
  });
  const client = createClient({
    endpoint: service.endpoint,
    token: service.bootstrap.token,
    expected: { apiMajor: 1, profile: service.bootstrap.profile, requiredCapabilities: [] },
  });
  try {
    const info = await client.connect();
    expect(info.capabilities).toContain('user_skill_document');
    const catalogue = await client.listUserSkills({ storeId: 'owned-store' });
    const row = catalogue.entries.find((row) => row.id === 'guide')!;
    expect(row.state).toBe('unavailable');
    const identity = {
      storeId: 'owned-store',
      skillId: row.id,
      skillVersion: row.version!,
      revision: catalogue.revision,
    };
    const document = await client.readUserSkillDocument(identity);
    expect(document.body).toContain('PRIVATE_SKILL_BODY');
    expect(Object.keys(document).sort()).toEqual([
      'body',
      'revision',
      'skillId',
      'skillVersion',
      'storeId',
    ]);
    expect(
      (await client.listUserSkills({ storeId: 'owned-store' })).entries.find(
        (row) => row.id === 'guide',
      )!.state,
    ).toBe('unavailable');
    await expect(
      client.readUserSkillDocument({ ...identity, revision: 'f'.repeat(64) }),
    ).rejects.toMatchObject({ code: 'skill_catalogue_changed' });
    await expect(
      client.readUserSkillDocument({ ...identity, skillId: 'disabled' }),
    ).rejects.toMatchObject({ code: 'skill_unavailable' });
    await expect(
      client.readUserSkillDocument({ ...identity, skillId: '../outside' }),
    ).rejects.toMatchObject({ code: 'skill_unavailable' });
    const query = new URLSearchParams(identity);
    const raw = await fetch(`${service.endpoint}/v1/config/user/skills/document?${query}`, {
      headers: { authorization: `Bearer ${service.bootstrap.token}` },
    });
    expect(raw.headers.get('cache-control')).toBe('no-store');
    expect(raw.status).toBe(200);
    oversized = true;
    await expect(client.readUserSkillDocument(identity)).rejects.toMatchObject({
      code: 'skill_text_limit',
    });
    oversized = false;
    expect(
      (await fetch(`${service.endpoint}/v1/config/user/skills/document?${query}`)).status,
    ).toBe(401);
    query.set('path', '/outside');
    expect(
      (
        await fetch(`${service.endpoint}/v1/config/user/skills/document?${query}`, {
          headers: { authorization: `Bearer ${service.bootstrap.token}` },
        })
      ).status,
    ).toBe(400);
    writeFileSync(join(f.userRoot, 'guide', 'SKILL.md'), 'changed');
    await expect(client.readUserSkillDocument(identity)).rejects.toMatchObject({
      code: 'skill_catalogue_changed',
    });
    const beforeInstall = await client.listUserSkills({ storeId: 'owned-store' });
    expect(beforeInstall.entries.find((entry) => entry.id === 'guide')?.description).toBeNull();
    const installedRoot = join(f.userRoot, 'skills');
    f.skill(join(installedRoot, '.install-staging'), 'stage');
    f.skill(join(installedRoot, 'browser-use'), 'forged builtin');
    privateDirectory(join(installedRoot, 'incomplete'));
    symlinkSync(
      join(f.userRoot, 'guide'),
      join(installedRoot, 'linked'),
      process.platform === 'win32' ? 'junction' : 'dir',
    );
    expect(await client.listUserSkills({ storeId: 'owned-store' })).toEqual(beforeInstall);
    const marketGuide = join(installedRoot, 'market-guide');
    privateDirectory(marketGuide);
    writeFileSync(
      join(marketGuide, 'SKILL.md'),
      '---\nname: market-guide\ndescription: >-\n  User installed guidance.\n  With a folded description.\n---\nPRIVATE_SKILL_BODY\n',
    );
    const afterInstall = await client.listUserSkills({ storeId: 'owned-store' });
    expect(afterInstall.revision).not.toBe(beforeInstall.revision);
    expect(afterInstall.entries).toHaveLength(beforeInstall.entries.length + 1);
    const installed = afterInstall.entries.find((entry) => entry.id === 'user-skill.market-guide')!;
    expect(installed).toMatchObject({
      name: 'market-guide',
      description: 'User installed guidance. With a folded description.',
      source: { scope: 'user', origin: '.kite-code' },
      state: 'available',
    });
    expect(
      await client.readUserSkillDocument({
        storeId: 'owned-store',
        skillId: installed.id,
        skillVersion: installed.version!,
        revision: afterInstall.revision,
      }),
    ).toMatchObject({ body: expect.stringContaining('PRIVATE_SKILL_BODY') });
    expect(f.calls.every((call) => call === 'getMetadata')).toBe(true);
    expect(client.lastAppliedCursor).toBeUndefined();
  } finally {
    client.disposeNetwork();
    await service.close();
    f.close();
  }
});

test('global Skills reads only merged user configuration and trusted user/Profile locations without Workspace authority', async () => {
  const f = fixture();
  const rows: JsonObject[] = [];
  for (let i = 0; i < 301; i++) {
    const id = `user-${String(i).padStart(3, '0')}`;
    f.skill(join(f.userRoot, 'skills', id), id);
    rows.push({ id, path: `skills/${id}` });
  }
  f.skill(join(f.profile.profilePath, 'skills', 'owned'), 'Owned profile');
  const projectRoot = join(f.root, 'project');
  f.skill(join(projectRoot, 'private'), 'PROJECT_METADATA_MUST_NOT_APPEAR');
  privateDirectory(join(projectRoot, '.kite-code'));
  writeFileSync(
    join(projectRoot, '.kite-code', 'kite-code.jsonc'),
    '{ malformed project configuration',
  );
  symlinkSync(
    projectRoot,
    join(f.userRoot, 'project-link'),
    process.platform === 'win32' ? 'junction' : 'dir',
  );
  f.defaults({
    modelId: null,
    models: [],
    tools: [{ id: 'files.read' }],
    skills: [{ id: 'overridden', path: 'absent-default' }],
    mcp: [],
  });
  f.configure({
    skillSources: [
      ...rows,
      { id: 'profile', path: join(f.profile.profilePath, 'skills', 'owned') },
      { id: 'project-denied', path: join(projectRoot, 'private') },
      { id: 'project-symlink', path: 'project-link/private' },
      { id: 'disabled', path: join(projectRoot, 'private'), enabled: false },
      { id: 'overridden', path: 'absent-user' },
    ],
  });
  f.explicit({ skills: [{ id: 'overridden', enabled: false }] });
  const source = f.source();
  try {
    const first = await source.listUser!({ ...f.context, limit: 37 });
    const all = [...first.entries];
    let page = first;
    while (!page.complete) {
      page = await source.listUser!({
        ...f.context,
        revision: first.revision,
        afterId: page.nextAfterId!,
        limit: 37,
      });
      all.push(...page.entries);
    }
    const builtinIds = new Set([
      'browser-use',
      'computer-use',
      'kite.skill-creator',
      'kite.skill-installer',
      ...officeEntries.map(({ id }) => id),
    ]);
    expect(all.filter((row) => builtinIds.has(row.id)).map((row) => row.id)).toEqual([
      ...builtinIds,
    ]);
    expect(all.filter((row) => !builtinIds.has(row.id))).toHaveLength(306);
    expect(all.find((row) => row.id === 'browser-use')).toMatchObject({
      name: 'browser-use',
      source: null,
      enabled: true,
      state: 'unavailable',
      reason: 'skill_capability_missing',
      requiredCapabilities: ['browser.execute'],
      missingCapabilities: ['browser.execute'],
    });
    expect(new Set(all.map((row) => row.id)).size).toBe(all.length);
    expect(first.scope).toBe('user');
    expect('workspaceId' in first || 'sessionId' in first).toBe(false);
    expect(all.find((row) => row.id === 'user-000')?.source).toEqual({
      scope: 'user',
      origin: 'configured',
    });
    expect(all.find((row) => row.id === 'profile')?.source).toEqual({
      scope: 'user',
      origin: 'profile',
    });
    for (const id of ['project-denied', 'project-symlink'])
      expect(all.find((row) => row.id === id)).toMatchObject({
        state: 'unavailable',
        reason: 'skill_path_denied',
        name: null,
        description: null,
      });
    expect(all.find((row) => row.id === 'disabled')).toMatchObject({
      state: 'disabled',
      source: null,
      name: null,
    });
    expect(all.find((row) => row.id === 'overridden')).toMatchObject({
      state: 'disabled',
      name: null,
    });
    expect(all.every((row) => row.source == null || row.source.scope === 'user')).toBe(true);
    expect(all.every((row) => !('workflow' in row))).toBe(true);
    for (const privateText of [
      f.root,
      'PRIVATE_SKILL_BODY',
      'PROJECT_METADATA_MUST_NOT_APPEAR',
      '"path":',
      '"token":',
    ])
      expect(JSON.stringify(all).includes(privateText)).toBe(false);
    expect(f.calls.every((call) => call === 'getMetadata')).toBe(true);
    expect(await source.listUser!(f.context)).toMatchObject({ revision: first.revision });
    f.skill(join(f.userRoot, 'skills', 'user-000'), 'Changed user metadata');
    await expect(
      source.listUser!({ ...f.context, revision: first.revision, afterId: first.nextAfterId! }),
    ).rejects.toMatchObject({ code: 'skill_catalogue_changed' });
  } finally {
    await source.dispose!();
    f.close();
  }
});

test('global user source lists builtins without creating a missing configuration directory', async () => {
  const f = fixture();
  rmSync(f.userRoot, { recursive: true });
  const source = f.source();
  try {
    const first = await source.listUser!(f.context);
    expect(first).toMatchObject({
      scope: 'user',
      availability: 'available',
      reason: null,
      entries: [
        {
          id: 'browser-use',
          name: 'browser-use',
          state: 'unavailable',
          reason: 'skill_capability_missing',
          requiredCapabilities: ['browser.execute'],
          missingCapabilities: ['browser.execute'],
        },
        {
          id: 'computer-use',
          name: 'computer-use',
          source: null,
          state: 'unavailable',
          missingCapabilities: ['shell.execute'],
        },
        { id: 'kite.skill-creator', name: 'skill-creator', source: null, state: 'available' },
        { id: 'kite.skill-installer', name: 'skill-installer', source: null, state: 'available' },
        ...officeEntries,
      ],
      complete: true,
      nextAfterId: null,
    });
    expect(existsSync(f.userRoot)).toBe(false);
    const document = await source.readUserDocument!({
      ...f.context,
      skillId: 'browser-use',
      skillVersion: first.entries[0]!.version!,
      revision: first.revision,
    });
    expect(document.body).toContain('# Browser use');
    expect(document.skillId).toBe('browser-use');
    expect('resources' in document).toBe(false);
    expect((await source.listUser!(f.context)).entries[0]!.missingCapabilities).toEqual([
      'browser.execute',
    ]);
    expect((await source.listUser!(f.context)).revision).toBe(first.revision);
    await expect(source.listUser!({ ...f.context, storeId: 'forged' })).rejects.toMatchObject({
      code: 'store_identity_mismatch',
    });
    await expect(source.listUser!({ ...f.context, afterId: 'unknown' })).rejects.toMatchObject({
      code: 'invalid_skill_catalogue_query',
    });
    f.skill(join(f.userRoot, 'skills', 'docx'), 'docx');
    const withUserDocx = await source.listUser!(f.context);
    expect(withUserDocx.entries.filter((entry) => entry.name === 'docx')).toMatchObject([
      { id: 'office.docx', source: null, state: 'available' },
      { id: 'user-skill.docx', source: { scope: 'user' }, state: 'available' },
    ]);
    await source.dispose!();
    await expect(source.listUser!(f.context)).rejects.toMatchObject({
      code: 'knowledge_source_closed',
    });
  } finally {
    await source.dispose!();
    f.close();
  }
});

test('user Skill pages count UTF-8 bytes in entries and cursors at the page limit', async () => {
  const f = fixture();
  f.skill(join(f.userRoot, 'guide'), '项目 "指南" \\ 路径 📘');
  f.configure({
    skillSources: [
      { id: 'a-guide', path: 'guide' },
      { id: 'b-team', path: 'missing', enabled: false },
    ],
  });
  const source = f.source();
  try {
    const first = await source.listUser!({ ...f.context, limit: 1 });
    const firstTwo = await source.listUser!({ ...f.context, limit: 2 });
    expect(firstTwo.entries.map(({ id }) => id)).toEqual(['a-guide', 'b-team']);
    expect(firstTwo.complete).toBe(false);
    const serialized = JSON.stringify(firstTwo);
    const exact = Buffer.byteLength(serialized);
    expect(exact).toBeGreaterThan(serialized.length);
    expect(await source.listUser!({ ...f.context, byteLimit: exact })).toEqual(firstTwo);
    expect(await source.listUser!({ ...f.context, byteLimit: exact - 1 })).toEqual(first);
    await expect(
      source.listUser!({ ...f.context, byteLimit: Buffer.byteLength(JSON.stringify(first)) - 1 }),
    ).rejects.toMatchObject({ code: 'skill_catalogue_page_too_small' });
    const continuation = await source.listUser!({
      ...f.context,
      byteLimit: exact,
      revision: firstTwo.revision,
      afterId: firstTwo.nextAfterId!,
    });
    expect(continuation.entries[0]?.id).toBe('browser-use');
    expect(Buffer.byteLength(JSON.stringify(continuation))).toBeLessThanOrEqual(exact);
  } finally {
    await source.dispose!();
    f.close();
  }
});

test('malformed user JSONC is unavailable, cannot continue a previous revision, and recovers after correction', async () => {
  const f = fixture();
  f.configure({ skillSources: [] });
  const source = f.source();
  try {
    const initial = await source.listUser!(f.context);
    writeFileSync(f.path, '{ malformed', { mode: 0o600 });
    const unavailable = await source.listUser!(f.context);
    expect(unavailable).toMatchObject({
      scope: 'user',
      availability: 'unavailable',
      reason: 'configuration_unavailable',
      entries: [],
      complete: true,
    });
    await expect(
      source.listUser!({ ...f.context, revision: initial.revision }),
    ).rejects.toMatchObject({ code: 'skill_catalogue_changed' });
    f.configure({ skillSources: [] });
    expect((await source.listUser!(f.context)).revision).toBe(initial.revision);
  } finally {
    await source.dispose!();
    f.close();
  }
});

test('macOS computer use requires confirmed access and never persists a transient denial', async () => {
  const f = fixture();
  let access: boolean | undefined = false;
  const source = f.source(async () => {
    if (access === undefined) throw Error('permission_check_failed');
    return access;
  });
  const list = () => source.listUser!(f.context);
  const enabled = async (id = 'computer-use') =>
    (await list()).entries.find((entry) => entry.id === id)?.enabled;
  const toggle = async (enabled: boolean, skillId = 'computer-use') =>
    source.setUserEnabled!({ ...f.context, revision: (await list()).revision, skillId, enabled });
  try {
    expect(await enabled()).toBe(false);
    await expect(toggle(true)).rejects.toMatchObject({ code: 'computer_access_required' });
    await toggle(false, 'browser-use');
    access = true;
    expect(await enabled()).toBe(true);
    expect(await enabled('browser-use')).toBe(false);
    await toggle(false);
    access = undefined;
    await expect(toggle(true)).rejects.toMatchObject({ code: 'computer_access_required' });
    access = true;
    expect(await enabled()).toBe(false);
    await toggle(true);
    expect(await enabled()).toBe(true);
    access = false;
    expect(await enabled()).toBe(false);
    access = undefined;
    expect(await enabled()).toBe(false);
  } finally {
    await source.dispose?.();
    f.close();
  }
});

test('shared .agents skills are independently identified, previewed and disabled alongside Kite skills', async () => {
  const f = fixture('.kite-code');
  const source = f.source(undefined, join(f.root, '.agents'));
  try {
    f.configure({});
    const shared = join(f.root, '.agents', 'skills', 'notes');
    f.skill(shared, 'notes');
    f.skill(join(f.userRoot, 'skills', 'notes'), 'notes');
    const page = await source.listUser!(f.context);
    expect(page.entries.filter((e) => e.name === 'notes')).toMatchObject([
      {
        id: 'agents-skill.notes',
        source: { scope: 'user', origin: '.agents' },
        state: 'available',
      },
      {
        id: 'user-skill.notes',
        source: { scope: 'user', origin: '.kite-code' },
        state: 'available',
      },
    ]);
    const sharedEntry = page.entries.find((e) => e.id === 'agents-skill.notes')!;
    expect(
      (
        await source.readUserDocument!({
          ...f.context,
          skillId: sharedEntry.id,
          skillVersion: sharedEntry.version!,
          revision: page.revision,
        })
      ).body,
    ).toContain('PRIVATE_SKILL_BODY');
    await source.setUserEnabled!({
      ...f.context,
      skillId: sharedEntry.id,
      enabled: false,
      revision: page.revision,
    });
    const changed = await source.listUser!(f.context);
    expect(changed.entries.find((e) => e.id === sharedEntry.id)?.state).toBe('disabled');
    expect(changed.entries.find((e) => e.id === 'user-skill.notes')?.state).toBe('available');
    await source.setUserEnabled!({
      ...f.context,
      skillId: sharedEntry.id,
      enabled: true,
      revision: changed.revision,
    });
    expect(
      (await source.listUser!(f.context)).entries.find((e) => e.id === sharedEntry.id)?.state,
    ).toBe('available');
    // Custom hosts do not opt in by naming their directory .kite-code.
    const isolated = f.source();
    try {
      expect(
        (await isolated.listUser!(f.context)).entries
          .filter((e) => e.name === 'notes')
          .map((e) => e.id),
      ).toEqual(['user-skill.notes']);
    } finally {
      await isolated.dispose!();
    }
    expect(existsSync(join(shared, 'SKILL.md'))).toBe(true);
  } finally {
    await source.dispose!();
    f.close();
  }
});

test('a linked .agents root cannot import arbitrary Skills', async () => {
  const f = fixture('.kite-code');
  try {
    f.skill(join(f.userRoot, 'skills', 'mine'), 'mine');
    symlinkSync(
      f.userRoot,
      join(f.root, '.agents'),
      process.platform === 'win32' ? 'junction' : 'dir',
    );
    expect(
      (await discoverInstalledUserSkills(f.userRoot, join(f.root, '.agents'))).map((e) => e.id),
    ).toEqual(['user-skill.mine']);
  } finally {
    f.close();
  }
});
