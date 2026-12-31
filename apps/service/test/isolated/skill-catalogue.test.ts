import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRuntime } from '@kite-ai/agent';
import { selectProfile } from '@kite-ai/agent/profile';
import { createSkillSource } from '@kite-ai/agent/skills';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import { privateDirectory } from '@kite-ai/agent/windows-path-security';
import { createClient } from '@kite-ai/client';
import { startService } from '../../src';
import { createDefaultProcessConfiguration } from '../../src/configuration';
import { createConfiguredSkillSource } from '../../src/skill-source';

const availableBuiltinSkillIds = [
  'kite.skill-creator',
  'kite.skill-installer',
  'office.docx',
  'office.pdf',
  'office.pptx',
  'office.xlsx',
];

test('default scoped Skill HTTP catalogue is complete, locally unavailable and strictly read only', async () => {
  const started = Date.now();
  const timing = (phase: string, detail = {}) =>
    console.log(
      JSON.stringify({
        stage: 'skill_catalogue_http',
        phase,
        elapsedMs: Date.now() - started,
        ...detail,
      }),
    );
  const startedAt = performance.now();
  let catalogueReads = 0;
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-skills-http-')));
  const workspace = join(root, 'workspace');
  mkdirSync(workspace);
  const profile = selectProfile({ dataRoot: join(root, 'data'), profile: 'owned' });
  privateDirectory(profile.profilePath);
  const skills: Array<{
    id: string;
    path: string;
    enabled?: boolean;
    digest?: string;
    options?: Record<string, unknown>;
  }> = [];
  for (let i = 0; i < 301; i++) {
    const id = `skill-${String(i).padStart(3, '0')}`;
    mkdirSync(join(workspace, id));
    writeFileSync(
      join(workspace, id, 'SKILL.md'),
      `---\nname: ${id}\ndescription: Metadata ${i}\n---\nprivate-body-${i}\n`,
    );
    skills.push({ id, path: id });
  }
  mkdirSync(join(workspace, 'needs'));
  writeFileSync(
    join(workspace, 'needs', 'SKILL.md'),
    '---\nname: needs\ndescription: requires authority\nrequired-capabilities: files.write\n---\nprivate-needs',
  );
  skills.push(
    { id: 'missing', path: 'absent' },
    { id: 'disabled', path: '/outside/secret', enabled: false },
    { id: 'needs', path: 'needs' },
    { id: 'options', path: 'skill-000', options: { unsupported: true } },
    { id: 'pinned', path: 'skill-001', digest: 'f'.repeat(64) },
  );
  const userRoot = join(root, 'user');
  privateDirectory(userRoot);
  const configPath = join(userRoot, 'config.jsonc');
  const config = { skillSources: skills, agent: { tools: { mode: 'none' } } };
  writeFileSync(configPath, JSON.stringify(config));
  let model = 0,
    vault = 0;
  const host = createDefaultProcessConfiguration({
    userConfigurationPath: configPath,
    profile,
    credentialBackend: {
      kind: 'temporary',
      async put() {
        vault++;
      },
      async remove() {
        vault++;
      },
      async resolve() {
        vault++;
        return 'secret';
      },
    },
  });
  const store = await openSqliteStore({ dataRoot: profile.dataRoot, profile: profile.profile });
  const runtime = createRuntime({
    store,
    permissions: host.permissions!,
    resolveRunConfiguration: async (input) => {
      model++;
      return host.resolveRunConfiguration!(input);
    },
  });
  const permissions = host.permissionManagement!(runtime);
  const storeId = (await runtime.getMetadata()).storeId;
  const identity = { expectedStoreId: storeId, subjectId: 'owner' };
  await runtime.createWorkspace({
    expectedStoreId: storeId,
    id: 'w',
    name: 'owned',
    rootUri: pathToFileURL(workspace).href,
  });
  timing('workspace_ready');
  const service = await startService({
    runtime,
    skillCatalogue: {
      ...host.skillCatalogue!,
      async list(context) {
        const read = ++catalogueReads;
        const readStartedAt = performance.now();
        try {
          return await host.skillCatalogue!.list(context);
        } finally {
          console.log(
            JSON.stringify({
              case: 'skill_catalogue_read',
              read,
              afterId: context.afterId ?? null,
              limit: context.limit ?? null,
              durationMs: Math.round(performance.now() - readStartedAt),
              elapsedMs: Math.round(performance.now() - startedAt),
            }),
          );
        }
      },
    },
    permissionManagement: permissions,
    subjectId: 'owner',
    buildId: 'owned-skills',
    profile: {
      dataRoot: profile.dataRoot,
      name: profile.profile,
      accessKey: profile.profileAccessKey,
    },
  });
  const client = createClient({
    endpoint: service.endpoint,
    token: service.bootstrap.token,
    expected: {
      apiMajor: 1,
      profile: service.bootstrap.profile,
      instanceId: service.bootstrap.instanceId,
      buildId: service.bootstrap.buildId,
      requiredCapabilities: ['skill_catalogue'],
    },
  });
  const get = (query: string, id = 'w') =>
    fetch(`${service.endpoint}/v1/workspaces/${id}/skills?${query}`, {
      headers: { authorization: `Bearer ${service.bootstrap.token}` },
    });
  try {
    await client.connect();
    expect((await get(`storeId=${storeId}`)).status).toBe(403);
    const trust = await permissions.readTrust({ ...identity, workspaceId: 'w' });
    await permissions.setTrust({
      ...identity,
      workspaceId: 'w',
      commandId: 'trust',
      trusted: true,
      canonicalIdentity: trust.canonicalIdentity,
      externalReadScopeDigest: trust.externalReadScopeDigest,
      ifRevision: trust.revision,
    });
    const before = await runtime.getChanges({ after: '0' });
    timing('paging_begin');
    console.log(
      JSON.stringify({
        case: 'skill_catalogue_setup',
        elapsedMs: Math.round(performance.now() - startedAt),
      }),
    );
    const first = await client.listSkills('w', { storeId, limit: 37 });
    expect(first.entries).toHaveLength(37);
    expect(first.complete).toBe(false);
    const all = [...first.entries];
    let page = first;
    while (!page.complete) {
      page = await client.listSkills('w', {
        storeId,
        limit: 37,
        revision: first.revision,
        afterId: page.nextAfterId!,
      });
      all.push(...page.entries);
    }
    timing('paging_complete', { entries: all.length });
    expect(all.map((entry) => entry.id).sort()).toEqual(
      [
        ...skills.map((skill) => skill.id),
        'browser-use',
        'computer-use',
        ...availableBuiltinSkillIds,
      ].sort(),
    );
    expect(all.find((entry) => entry.id === 'browser-use')).toMatchObject({
      name: 'browser-use',
      source: null,
      enabled: true,
      state: 'unavailable',
      reason: 'skill_capability_missing',
      requiredCapabilities: ['browser.execute'],
      missingCapabilities: ['browser.execute'],
    });
    expect(all.every((entry) => Object.hasOwn(entry, 'source'))).toBe(true);
    expect(all.find((entry) => entry.id === 'skill-000')?.source).toEqual({
      scope: 'project',
      origin: 'configured',
    });
    expect(all.find((e) => e.id === 'disabled')).toMatchObject({
      state: 'disabled',
      source: null,
      name: null,
      version: null,
      reason: null,
    });
    expect(all.find((e) => e.id === 'missing')).toMatchObject({
      state: 'unavailable',
      source: { scope: 'project', origin: 'configured' },
      reason: 'skill_unavailable',
    });
    expect(all.find((e) => e.id === 'needs')).toMatchObject({
      state: 'unavailable',
      reason: 'skill_capability_missing',
      missingCapabilities: ['files.write'],
    });
    expect(all.find((e) => e.id === 'options')).toMatchObject({
      state: 'unavailable',
      reason: 'unsupported_skill_options',
    });
    expect(all.find((e) => e.id === 'pinned')).toMatchObject({
      state: 'unavailable',
      reason: 'duplicate_skill_location',
    });
    expect(all.find((e) => e.id === 'skill-001')).toMatchObject({
      state: 'unavailable',
      reason: 'duplicate_skill_location',
    });
    expect((await client.listAllSkills('w', { storeId })).entries).toEqual(all);
    const installed = join(userRoot, 'skills', 'installed-guide');
    mkdirSync(installed, { recursive: true });
    writeFileSync(
      join(installed, 'SKILL.md'),
      '---\nname: installed-guide\ndescription: Personal guide\n---\nPrivate guide',
    );
    const withInstall = await client.listAllSkills('w', { storeId });
    expect(withInstall.revision).not.toBe(first.revision);
    expect(withInstall.entries).toHaveLength(all.length + 1);
    expect(
      withInstall.entries.find((entry) => entry.id === 'user-skill.installed-guide'),
    ).toMatchObject({
      name: 'installed-guide',
      source: { scope: 'user', origin: '.kite-code' },
    });
    timing('all_pages_complete');
    for (const hidden of [
      root,
      'private-body',
      'private-needs',
      '/outside/secret',
      'secret',
      service.bootstrap.token,
    ])
      expect(JSON.stringify(all)).not.toContain(hidden);
    for (const query of [
      `storeId=${storeId}&subjectId=forged`,
      `storeId=${storeId}&owner=forged`,
      `storeId=${storeId}&path=/tmp`,
      `storeId=${storeId}&storeId=other`,
    ])
      expect((await get(query)).status).toBe(400);
    expect((await get('storeId=wrong')).status).toBe(409);
    expect((await get(`storeId=${storeId}`, 'absent')).status).toBe(404);
    expect(
      (await get(`storeId=${storeId}&afterId=forged&revision=${withInstall.revision}`)).status,
    ).toBe(400);
    writeFileSync(
      join(workspace, 'skill-100', 'SKILL.md'),
      '---\nname: skill-100\ndescription: changed\n---\nchanged body',
    );
    expect(
      (
        await get(
          `storeId=${storeId}&afterId=${first.nextAfterId}&revision=${withInstall.revision}`,
        )
      ).status,
    ).toBe(409);
    const automatic = join(workspace, '.kite-code', 'skills', 'auto-guide');
    mkdirSync(automatic, { recursive: true });
    writeFileSync(
      join(automatic, 'SKILL.md'),
      '---\nname: auto-guide\ndescription: Local guide\n---\nprivate-body',
    );
    const found = await client.listAllSkills('w', { storeId });
    expect(found.entries.find((entry) => entry.id === 'auto-guide')).toMatchObject({
      state: 'available',
      source: { scope: 'project', origin: '.kite-code' },
    });
    expect(JSON.stringify(found)).not.toContain('private-body');
    writeFileSync(
      join(workspace, '.kite-code', 'kite-code.jsonc'),
      JSON.stringify({
        skillSources: [
          { id: 'custom-guide', path: '.kite-code/skills/auto-guide', enabled: false },
        ],
      }),
    );
    const changed = await client.listAllSkills('w', { storeId });
    expect(changed.entries.some((entry) => entry.id === 'auto-guide')).toBeFalse();
    expect(changed.entries.find((entry) => entry.id === 'custom-guide')?.state).toBe('disabled');
    const fresh = await client.listSkills('w', { storeId, limit: 37 });
    writeFileSync(configPath, '{ malformed');
    expect(
      (await get(`storeId=${storeId}&afterId=${fresh.nextAfterId}&revision=${fresh.revision}`))
        .status,
    ).toBe(409);
    expect(await client.listAllSkills('w', { storeId })).toMatchObject({
      availability: 'unavailable',
      reason: 'configuration_unavailable',
      entries: [],
      complete: true,
    });
    const unavailable = await startService({
      runtime,
      capabilities: ['skill_catalogue'],
      subjectId: 'owner',
      buildId: 'no-source',
      profile: {
        dataRoot: profile.dataRoot,
        name: profile.profile,
        accessKey: profile.profileAccessKey,
      },
    });
    try {
      const read = (id: string, suffix = '') =>
        fetch(`${unavailable.endpoint}/v1/workspaces/${id}/skills?storeId=${storeId}${suffix}`, {
          headers: { authorization: `Bearer ${unavailable.bootstrap.token}` },
        });
      const advertised = await fetch(`${unavailable.endpoint}/v1/server`, {
        headers: { authorization: `Bearer ${unavailable.bootstrap.token}` },
      }).then((r) => r.json());
      expect(advertised.capabilities).not.toContain('skill_catalogue');
      expect(advertised.capabilities).not.toContain('skill_workflow_catalogue');
      const unsupportedWorkflow = await read('w', '&workflow=manual');
      expect(unsupportedWorkflow.status).toBe(400);
      expect((await read('absent')).status).toBe(404);
      expect(await (await read('w')).json()).toMatchObject({
        availability: 'unavailable',
        reason: 'skill_catalogue_source_unavailable',
        workspaceId: 'w',
      });
      expect((await read('w', `&revision=${first.revision}`)).status).toBe(409);
      const unavailablePage = await (await read('w')).json();
      expect((await read('w', `&afterId=forged&revision=${unavailablePage.revision}`)).status).toBe(
        400,
      );
      expect(await runtime.getChanges({ after: '0' })).toEqual(before);
      expect(await runtime.listSessions()).toHaveLength(0);
      expect(await runtime.listWorkspaces()).toHaveLength(1);
      expect(model).toBe(0);
      expect(vault).toBe(0);
      expect(client.lastAppliedCursor).toBeUndefined();
      timing('all_assertions_complete');
    } finally {
      await unavailable.close();
    }
  } finally {
    client.disposeNetwork();
    await service.close();
    await runtime.close();
    await store.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('configured aliases keep the first configured identity and reject both bindings even when its digest is invalid', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-skill-ordered-')));
  const workspace = join(root, 'workspace');
  const profile = selectProfile({ dataRoot: join(root, 'data'), profile: 'owned' });
  mkdirSync(workspace);
  for (const name of ['shared', 'independent']) {
    mkdirSync(join(workspace, name));
    writeFileSync(
      join(workspace, name, 'SKILL.md'),
      `---\nname: ${name}\ndescription: ${name} metadata\n---\noriginal ${name} body`,
    );
  }
  symlinkSync(
    join(workspace, 'shared'),
    join(workspace, 'alias'),
    process.platform === 'win32' ? 'junction' : 'dir',
  );
  try {
    const source = createConfiguredSkillSource({
      workspaceRoot: workspace,
      profile,
      toolIds: [],
      skills: [
        { id: 'first-pinned', path: 'shared', digest: 'f'.repeat(64) },
        { id: 'independent', path: 'independent' },
        { id: 'later-alias', path: 'alias' },
        { id: 'disabled', path: 'missing', enabled: false },
      ],
    });
    const shared = (
      await createSkillSource({
        trustedRoots: [workspace],
        locations: [join(workspace, 'shared')],
      }).list()
    ).entries[0]!;
    const listed = await source.list();
    for (const id of ['first-pinned', 'later-alias'])
      expect(listed.states.find((entry) => entry.id === id)).toMatchObject({
        state: 'unavailable',
        reason: 'duplicate_skill_location',
        version: shared.version,
      });
    expect(source.configuredId(shared)).toBe('first-pinned');
    expect(listed.entries.map((entry) => source.configuredId(entry))).toEqual([
      'independent',
      ...availableBuiltinSkillIds,
    ]);
    expect(listed.states.find((entry) => entry.id === 'disabled')).toMatchObject({
      state: 'disabled',
      reason: null,
      version: null,
    });
    expect(() => source.load({ id: shared.id, version: shared.version })).toThrow(
      'skill_not_discovered',
    );
    const independent = listed.entries[0]!;
    writeFileSync(
      join(workspace, 'independent', 'SKILL.md'),
      '---\nname: independent\ndescription: changed\n---\nchanged body',
    );
    await expect(source.load({ id: independent.id, version: independent.version })).rejects.toThrow(
      'skill_version_changed',
    );
    const fresh = await source.list();
    expect(fresh.entries).toHaveLength(1 + availableBuiltinSkillIds.length);
    expect(fresh.entries[0]!.version).not.toBe(independent.version);
    expect(source.configuredId(fresh.entries[0]!)).toBe('independent');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('configured Skill source reports bounded location facts and never reads disabled metadata', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-skill-source-')));
  const workspace = join(root, 'workspace');
  mkdirSync(workspace);
  const profile = selectProfile({ dataRoot: join(root, 'data'), profile: 'owned' });
  const locations = [
    {
      id: 'agents',
      path: join(workspace, '.agents', 'skills', 'agents'),
      source: { scope: 'project', origin: '.agents' },
    },
    {
      id: 'kite',
      path: join(workspace, '.kite-code', 'skills', 'kite'),
      source: { scope: 'project', origin: '.kite-code' },
    },
    {
      id: 'custom',
      path: join(workspace, 'custom'),
      source: { scope: 'project', origin: 'configured' },
    },
    {
      id: 'profile',
      path: join(profile.profilePath, 'skills', 'profile'),
      source: { scope: 'user', origin: 'profile' },
    },
    {
      id: 'disabled',
      path: join(workspace, '.agents', 'skills', 'disabled'),
      source: { scope: 'project', origin: '.agents' },
    },
  ] as const;
  try {
    writeFileSync(
      join(workspace, 'SKILL.md'),
      '---\nname: workspace\ndescription: Root skill\n---\nBody',
    );
    for (const location of locations) {
      mkdirSync(location.path, { recursive: true });
      writeFileSync(
        join(location.path, 'SKILL.md'),
        `---\nname: ${location.id}\ndescription: private metadata ${location.id}\n---\nprivate-body`,
      );
    }
    const outside = join(root, 'outside');
    mkdirSync(outside);
    writeFileSync(
      join(outside, 'SKILL.md'),
      '---\nname: outside\ndescription: private outside\n---\nprivate-body',
    );
    symlinkSync(
      outside,
      join(workspace, 'escaped'),
      process.platform === 'win32' ? 'junction' : 'dir',
    );
    const source = createConfiguredSkillSource({
      workspaceRoot: workspace,
      profile,
      toolIds: [],
      skills: [
        ...locations.map(({ id, path }) => ({
          id,
          path,
          ...(id === 'disabled' ? { enabled: false } : {}),
        })),
        { id: 'disabled-missing', path: '.kite-code/skills/absent', enabled: false },
        { id: 'denied', path: outside },
        { id: 'escaped', path: 'escaped' },
        { id: 'invalid', path: 42 },
        { id: 'empty', path: '' },
        { id: 'explicit-root', path: '.' },
        { id: 'missing', path: 'absent' },
      ],
    });
    const listed = await source.list();
    for (const location of locations) {
      expect(listed.states.find((row) => row.id === location.id)?.source).toEqual(location.source);
    }
    expect(listed.states.find((row) => row.id === 'disabled')).toMatchObject({
      state: 'disabled',
      name: null,
      description: null,
      version: null,
      reason: null,
    });
    expect(listed.states.find((row) => row.id === 'disabled-missing')).toMatchObject({
      state: 'disabled',
      name: null,
      source: { scope: 'project', origin: '.kite-code' },
    });
    for (const id of ['denied', 'escaped', 'invalid', 'empty'])
      expect(listed.states.find((row) => row.id === id)?.source).toBeNull();
    expect(listed.states.find((row) => row.id === 'missing')).toMatchObject({
      state: 'unavailable',
      source: { scope: 'project', origin: 'configured' },
    });
    expect(listed.states.find((row) => row.id === 'empty')).toMatchObject({
      state: 'unavailable',
      reason: 'invalid_skill_configuration',
      name: null,
    });
    expect(listed.states.find((row) => row.id === 'explicit-root')).toMatchObject({
      state: 'available',
      name: 'workspace',
    });
    expect(listed.entries).toHaveLength(5 + availableBuiltinSkillIds.length);
    expect(JSON.stringify(listed.states)).not.toContain(root);
    expect(JSON.stringify(listed.states)).not.toContain('private-body');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('project diagnostics omit canonical profile targets without changing normal Skill bindings', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-skill-canonical-audit-')));
  const workspace = join(root, 'workspace');
  const profile = selectProfile({ dataRoot: join(root, 'data'), profile: 'owned' });
  const user = join(profile.profilePath, 'skills', 'user-owned');
  const local = join(workspace, 'local');
  mkdirSync(user, { recursive: true });
  mkdirSync(local, { recursive: true });
  for (const [dir, name] of [
    [user, 'profile-target'],
    [local, 'local-target'],
  ] as const)
    writeFileSync(
      join(dir, 'SKILL.md'),
      `---\nname: ${name}\ndescription: Synthetic guide\n---\nBody`,
    );
  symlinkSync(
    user,
    join(workspace, 'profile-link'),
    process.platform === 'win32' ? 'junction' : 'dir',
  );
  const source = createConfiguredSkillSource({
    workspaceRoot: workspace,
    profile,
    profileSkillsAllowed: async () => true,
    toolIds: [],
    skills: [
      { id: 'profile-alias', path: 'profile-link' },
      { id: 'local-alias', path: 'local' },
    ],
  });
  try {
    const original = await source.list();
    expect(original.states.find((item) => item.id === 'profile-alias')).toMatchObject({
      source: { scope: 'project' },
    });
    const diagnostic = await source.list('project-diagnostics');
    expect(diagnostic.states.map(({ id }) => id)).toEqual(['local-alias']);
    expect(diagnostic.entries).toEqual(original.entries);
    expect(await source.list()).toEqual(original);
  } finally {
    await source.dispose();
    rmSync(root, { recursive: true, force: true });
  }
});
