import { expect, spyOn, test } from 'bun:test';
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRuntime, type RuntimeOptions } from '@kite-ai/agent';
import * as shell from '@kite-ai/agent/jobs/shell';
import { selectProfile } from '@kite-ai/agent/profile';
import { openSqliteStore } from '@kite-ai/agent/sqlite';
import { createFixedModel } from '@kite-ai/ai';
import {
  prepareWindowsSidecars,
  privateDirectory,
} from '../../../../tests/fixtures/test-filesystem';
import { createPermissionManagement, effectiveMode } from '../../src/permission-management';
import { ownedUserConfiguration } from '../fixtures/user-configuration-fixture';

async function expectCode(work: Promise<unknown>, code: string) {
  let actual: unknown;
  try {
    await work;
  } catch (error) {
    actual = error;
  }
  expect((actual as { code?: string })?.code).toBe(code);
}

async function fixture(child = false) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-permission-control-'))),
    workspace = join(root, 'workspace');
  mkdirSync(workspace);
  const profile = selectProfile({ dataRoot: join(root, 'data'), profile: 'new' });
  if (process.platform === 'win32') privateDirectory(profile.profilePath);
  prepareWindowsSidecars(profile);
  let store = await openSqliteStore({ dataRoot: profile.dataRoot, profile: profile.profile });
  let childSessionId: string | undefined;
  const finish = {
    type: 'finish' as const,
    reason: 'stop' as const,
    usage: { inputTokens: 1, outputTokens: 1 },
  };
  const childOptions: Pick<
    RuntimeOptions,
    'model' | 'modelId' | 'modelConcurrency' | 'childConfigurations' | 'extensions'
  > = child
    ? {
        model: createFixedModel([
          [
            { type: 'tool_call' as const, id: 'delegate', name: 'delegate', arguments: '{}' },
            { ...finish, reason: 'tool_calls' as const },
          ],
          [finish],
        ]),
        modelId: 'fixed-parent',
        modelConcurrency: 1,
        childConfigurations: [
          {
            id: 'role',
            version: '1',
            modelId: 'fixed-child',
            model: createFixedModel([[finish]]),
            toolIds: [],
            snapshot: {},
          },
        ],
        extensions: [
          {
            id: 'fixture',
            version: '1',
            apiMajor: 1,
            tools: [
              {
                id: 'delegate',
                version: '1',
                description: 'Create actual harmless child for scope reads',
                inputSchema: { type: 'object' },
                async execute(
                  _input: import('@kite-ai/agent/extensions').Json,
                  context: import('@kite-ai/agent/extensions').ToolContext,
                ) {
                  const ref = await context.operations.ensure({
                    key: 'scope-child',
                    request: {
                      kind: 'agent',
                      configurationId: 'role',
                      input: { content: 'scope proof' },
                    },
                  });
                  childSessionId = ref.childSessionId ?? undefined;
                  await context.operations.wait(ref);
                  return { outcome: 'succeeded' as const, content: 'actual child completed' };
                },
              },
            ],
          },
        ],
      }
    : {};
  const permissions = {
    async authorize() {
      return { allowed: child, revision: 'management-scope-fixture' };
    },
  };
  let runtime = createRuntime({ store, permissions, ...childOptions });
  const expectedStoreId = (await runtime.getMetadata()).storeId;
  const identity = { expectedStoreId, subjectId: 'owner' };
  let management = createPermissionManagement({ runtime, profile });
  await runtime.createWorkspace({
    expectedStoreId,
    id: 'w',
    name: 'Temporary',
    rootUri: pathToFileURL(workspace).href,
  });
  for (const [sessionId, subjectId] of [
    ['s', 'owner'],
    ['second', 'owner'],
    ['other', 'other'],
  ] as const)
    await runtime.createSession({
      expectedStoreId,
      sessionId,
      subjectId,
      commandId: `create-${sessionId}`,
      workspaceId: 'w',
      title: sessionId,
    });
  return {
    root,
    workspace,
    profile,
    identity,
    get childSessionId() {
      return childSessionId;
    },
    get runtime() {
      return runtime;
    },
    get management() {
      return management;
    },
    async reopen() {
      await runtime.close();
      prepareWindowsSidecars(profile);
      store = await openSqliteStore({ dataRoot: profile.dataRoot, profile: profile.profile });
      runtime = createRuntime({ store, permissions });
      management = createPermissionManagement({ runtime, profile });
    },
    async close() {
      await runtime.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

test('actual SQLite mode CAS/default/duplicate survive reopening and remain exact Store/subject controls', async () => {
  const f = await fixture();
  // Both concurrent writes must be eligible so only the revision decides the winner.
  const guard = spyOn(shell, 'windowsGuardStatus').mockResolvedValue('ready');
  try {
    f.runtime.getView = async () => {
      throw new Error('permission_controls_must_not_read_history');
    };
    const initial = await f.management.readMode({ ...f.identity, sessionId: 's' });

    expect(initial).toMatchObject({
      mode: 'auto',
      defaultMode: 'auto',
      revision: '0',
      defaultRevision: '0',
      scopeSessionId: 's',
    });
    const request = {
      ...f.identity,
      sessionId: 's',
      commandId: 'mode',
      mode: 'accept_edits' as const,
      ifRevision: initial.revision,
      makeDefault: true,
      ifDefaultRevision: initial.defaultRevision,
    };
    const saved = await f.management.setMode(request);

    expect(saved.state).toBe('applied');
    expect(saved.receipt).toMatchObject({
      status: 'applied',
      mode: 'accept_edits',
      makeDefault: true,
    });
    expect(await f.management.setMode(request)).toEqual(saved);

    const state = await f.management.readMode({ ...f.identity, sessionId: 's' });

    expect(state.mode).toBe('accept_edits');
    expect(state.revision).not.toBe('0');
    expect(state.defaultRevision).toBe(state.revision);
    expect((await f.management.readMode({ ...f.identity, sessionId: 'second' })).mode).toBe(
      'accept_edits',
    );

    expect(
      (await f.management.readMode({ ...f.identity, subjectId: 'other', sessionId: 'other' }))
        .defaultMode,
    ).toBe('auto');

    await expectCode(
      f.management.readMode({ ...f.identity, subjectId: 'other', sessionId: 's' }),
      'host_control_scope_denied',
    );

    await expectCode(
      f.management.setMode({ ...request, commandId: 'stale', mode: 'full' }),
      'host_control_conflict',
    );

    await expectCode(f.management.setMode({ ...request, mode: 'full' }), 'host_mutation_conflict');

    await expectCode(
      f.management.getMutation({ ...f.identity, expectedStoreId: 'wrong', commandId: 'mode' }),
      'store_mismatch',
    );
    await expectCode(
      f.management.getMutation({ ...f.identity, subjectId: 'other', commandId: 'mode' }),
      'host_mutation_scope_denied',
    );
    await f.reopen();

    expect(await f.management.getMutation({ ...f.identity, commandId: 'mode' })).toEqual(saved);
    expect((await f.management.readMode({ ...f.identity, sessionId: 'second' })).defaultMode).toBe(
      'accept_edits',
    );
    const current = await f.management.readMode({ ...f.identity, sessionId: 's' });
    const results = await Promise.allSettled(
      ['auto', 'full'].map((mode, i) =>
        f.management.setMode({
          ...request,
          commandId: `concurrent-${i}`,
          mode: mode as 'auto' | 'full',
          makeDefault: false,
          ifRevision: current.revision,
          ifDefaultRevision: current.defaultRevision,
        }),
      ),
    );
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((result) => result.status === 'rejected')).toHaveLength(1);
    expect((await f.management.readMode({ ...f.identity, sessionId: 's' })).mode).not.toBe(
      'accept_edits',
    );
  } finally {
    guard.mockRestore();
    await f.close();
  }
});

test('project trust follows its registered path while physical snapshots and external Skill scopes stay separate', async () => {
  const f = await fixture();
  try {
    const initial = await f.management.readTrust({ ...f.identity, workspaceId: 'w' });

    expect(initial).toMatchObject({ status: 'untrusted', trusted: false, revision: '0' });
    const request = {
      ...f.identity,
      workspaceId: 'w',
      commandId: 'trust',
      trusted: true,
      ifRevision: initial.revision,
      canonicalIdentity: initial.canonicalIdentity,
      externalReadScopeDigest: initial.externalReadScopeDigest,
    };
    const saved = await f.management.setTrust(request);

    expect(saved.receipt).toMatchObject({
      status: 'applied',
      trusted: true,
      canonicalIdentity: initial.canonicalIdentity,
    });
    expect(await f.management.setTrust(request)).toEqual(saved);
    expect((await f.management.readTrust({ ...f.identity, workspaceId: 'w' })).trusted).toBe(true);
    expect(
      (await f.management.readTrust({ ...f.identity, subjectId: 'other', workspaceId: 'w' }))
        .trusted,
    ).toBe(false);
    mkdirSync(join(f.workspace, '.git'));
    writeFileSync(join(f.workspace, '.git', 'HEAD'), 'ref: harmless');
    expect((await f.management.readTrust({ ...f.identity, workspaceId: 'w' })).trusted).toBe(true);
    await f.reopen();
    expect((await f.management.readTrust({ ...f.identity, workspaceId: 'w' })).trusted).toBe(true);
    mkdirSync(join(f.profile.profilePath, 'skills'));
    const changed = await f.management.readTrust({ ...f.identity, workspaceId: 'w' });
    const project = await f.management.readTrust({
      ...f.identity,
      workspaceId: 'w',
      workspaceOnly: true,
    });
    expect(project.readScopes.map((scope) => scope.kind)).toEqual(['workspace']);
    expect(project.canonicalIdentity).toBe(changed.canonicalIdentity);
    expect(project.trusted).toBe(true);
    expect(changed.status).toBe('trusted');
    expect(changed.trusted).toBe(true);
    expect(await f.management.setTrust(request)).toEqual(saved);
    expect(changed.readScopes.map((scope) => scope.kind)).toEqual([
      'workspace',
      'profile_skills_pending',
    ]);
    expect(changed.canonicalIdentity).toBe(initial.canonicalIdentity);
    expect(changed.externalReadScopeDigest).not.toBe(initial.externalReadScopeDigest);
    await expectCode(
      f.management.setTrust({ ...request, commandId: 'old-scope', ifRevision: changed.revision }),
      'workspace_scope_changed',
    );
    expect((await f.management.getMutation({ ...f.identity, commandId: 'old-scope' }))?.state).toBe(
      'failed',
    );
    await f.management.setTrust({
      ...request,
      commandId: 'new-scope',
      ifRevision: changed.revision,
      externalReadScopeDigest: changed.externalReadScopeDigest,
    });
    expect((await f.management.readTrust({ ...f.identity, workspaceId: 'w' })).trusted).toBe(true);
    expect((await f.management.readTrust(request)).readScopes.map((s) => s.kind)).toContain(
      'profile_skills',
    );
    renameSync(f.workspace, `${f.workspace}-original`);
    mkdirSync(f.workspace);
    const replaced = await f.management.readTrust({ ...f.identity, workspaceId: 'w' });
    expect(replaced.status).toBe('trusted');
    expect(replaced.trusted).toBe(true);
    await f.reopen();
    expect(await f.management.readTrust(request)).toMatchObject({
      trusted: true,
      revision: replaced.revision,
    });
    expect(replaced.canonicalIdentity).not.toBe(initial.canonicalIdentity);
    const readonly = createPermissionManagement({
      runtime: f.runtime,
      profile: f.profile,
      writable: false,
    });
    await expectCode(
      readonly.setTrust({ ...request, commandId: 'external-authority' }),
      'permission_authority_external',
    );
  } finally {
    await f.close();
  }
});

test('an actual same-Loop child reads its root mode but cannot mutate the root control under its own Session', async () => {
  const f = await fixture(true);
  try {
    const current = await f.management.readMode({ ...f.identity, sessionId: 's' });
    await f.management.setMode({
      ...f.identity,
      sessionId: 's',
      commandId: 'root-mode',
      mode: 'accept_edits',
      ifRevision: current.revision,
      makeDefault: false,
      ifDefaultRevision: current.defaultRevision,
    });
    await f.runtime.submitCommand({
      ...f.identity,
      commandId: 'child-work',
      sessionId: 's',
      request: { kind: 'run.start', content: 'create scope child' },
    });
    await f.runtime.waitForCommand('child-work', { timeoutMs: 5000 });
    expect(f.childSessionId).toBeString();
    const child = await f.management.readMode({ ...f.identity, sessionId: f.childSessionId! });
    const root = await f.management.readMode({ ...f.identity, sessionId: 's' });
    expect(child).toMatchObject({
      sessionId: f.childSessionId,
      scopeSessionId: 's',
      mode: 'accept_edits',
      revision: root.revision,
    });
    await expectCode(
      f.management.setMode({
        ...f.identity,
        sessionId: f.childSessionId!,
        commandId: 'child-mode',
        mode: 'full',
        ifRevision: child.revision,
        makeDefault: false,
        ifDefaultRevision: child.defaultRevision,
      }),
      'group_root_required',
    );
    expect(await f.management.getMutation({ ...f.identity, commandId: 'child-mode' })).toBeNull();
    expect((await f.management.readMode({ ...f.identity, sessionId: 's' })).mode).toBe(
      'accept_edits',
    );
  } finally {
    await f.close();
  }
});

test('paired desktop lists registered project skills independently of session trust without changing grants', async () => {
  const f = await fixture();
  const { createDefaultSkillCatalogueSource } = await import('../../src/skill-catalogue');
  const { createUserConfiguration } = await import('../../src/user-configuration');
  const { startService } = await import('../../src');
  const source = createDefaultSkillCatalogueSource({
    profile: f.profile,
    userConfiguration: createUserConfiguration(ownedUserConfiguration(f.root).path),
    explicit: () => ({}),
  });
  const service = await startService({
    runtime: f.runtime,
    permissionManagement: f.management,
    desktopPaired: true,
    skillCatalogue: source,
    subjectId: f.identity.subjectId,
    buildId: 'project-skills',
    profile: {
      dataRoot: f.profile.dataRoot,
      name: f.profile.profile,
      accessKey: f.profile.profileAccessKey,
    },
  });
  const identity = { ...f.identity, workspaceId: 'w' };
  const context = {
    runtime: f.runtime,
    permissions: f.management,
    workspaceId: 'w',
    subjectId: f.identity.subjectId,
    storeId: f.identity.expectedStoreId,
  };
  const list = () =>
    fetch(new URL(`/v1/workspaces/w/skills?storeId=${context.storeId}`, service.endpoint), {
      headers: { authorization: `Bearer ${service.bootstrap.token}` },
    });
  const install = () => {
    mkdirSync(join(f.workspace, '.kite-code'), { recursive: true });
    mkdirSync(join(f.workspace, 'guide'));
    writeFileSync(
      join(f.workspace, '.kite-code', 'kite-code.jsonc'),
      JSON.stringify({ skillSources: [{ id: 'guide', path: 'guide' }] }),
    );
    writeFileSync(
      join(f.workspace, 'guide', 'SKILL.md'),
      '---\nname: guide\ndescription: Project guide\n---\nPrivate body\n',
    );
  };
  try {
    install();
    const initial = await f.management.readTrust(identity);
    expect(initial.trusted).toBe(false);
    await expectCode(source.list(context), 'workspace_untrusted');
    const check = async () => {
      const response = await list();
      expect(response.status).toBe(200);
      const text = await response.text();
      expect(text).not.toContain('Private body');
      expect(JSON.parse(text).entries).toContainEqual(
        expect.objectContaining({
          name: 'guide',
          source: { scope: 'project', origin: 'configured' },
          state: 'available',
        }),
      );
    };
    await check();
    expect(await f.management.readTrust(identity)).toEqual(initial);
    writeFileSync(
      join(f.workspace, '.kite-code', 'kite-code.jsonc'),
      JSON.stringify({ skillSources: [{ id: 'guide', path: 'guide', enabled: false }] }),
    );
    const disabled = await list();
    expect(disabled.status).toBe(200);
    expect(JSON.parse(await disabled.text()).entries).toContainEqual(
      expect.objectContaining({
        name: 'guide',
        description: 'Project guide',
        state: 'disabled',
        enabled: false,
      }),
    );

    const set = async (trusted: boolean) => {
      const current = await f.management.readTrust(identity);
      await f.management.setTrust({
        ...identity,
        commandId: trusted ? 'grant' : 'revoke',
        trusted,
        ifRevision: current.revision,
        canonicalIdentity: current.canonicalIdentity,
        externalReadScopeDigest: current.externalReadScopeDigest,
      });
    };
    await set(true);
    renameSync(f.workspace, join(f.root, 'previous'));
    mkdirSync(f.workspace);
    install();
    const changed = await f.management.readTrust(identity);
    expect(changed.status).toBe('trusted');
    await check();
    expect(await f.management.readTrust(identity)).toEqual(changed);
    await source.list(context);
    await set(false);
    await expectCode(source.list(context), 'workspace_untrusted');
    expect((await list()).status).toBe(403);
  } finally {
    await service.close();
    await f.close();
  }
});

test('profile Skill replacement blocks old reads without withdrawing project access', async () => {
  const f = await fixture();
  const { createConfiguredSkillSource } = await import('../../src/skill-source');
  const manager = createPermissionManagement({
    runtime: f.runtime,
    profile: f.profile,
  });
  const identity = { ...f.identity, workspaceId: 'w' };
  const path = join(f.profile.profilePath, 'skills');
  const grant = async (commandId: string) => {
    const { canonicalIdentity, externalReadScopeDigest, revision } =
      await manager.readTrust(identity);
    await manager.setTrust({
      ...identity,
      commandId,
      canonicalIdentity,
      externalReadScopeDigest,
      ifRevision: revision,
      trusted: true,
    });
  };
  const install = () => {
    mkdirSync(join(path, 'guide'), { recursive: true });
    writeFileSync(
      join(path, 'guide', 'SKILL.md'),
      '---\nname: guide\ndescription: Sample guide\n---\nSample',
    );
  };
  const source = createConfiguredSkillSource({
    profile: f.profile,
    workspaceRoot: f.workspace,
    toolIds: [],
    skills: [{ id: 'guide', path: join(path, 'guide') }],
    profileSkillsAllowed: async () =>
      (await manager.readTrust(identity)).readScopes.some((row) => row.kind === 'profile_skills'),
  });
  try {
    await grant('native');
    install();
    expect((await source.list()).states.find((row) => row.id === 'guide')?.reason).toBe(
      'skill_path_denied',
    );
    await grant('both');
    const entry = (await source.list()).entries.find((row) => row.name === 'guide')!;
    expect(entry).toBeDefined();
    renameSync(path, path + '-old');
    install();
    const changed = await manager.readTrust(identity);
    expect(changed.trusted).toBe(true);
    expect(changed.readScopes.map((row) => row.kind)).toEqual([
      'workspace',
      'profile_skills_pending',
    ]);
    await expectCode(source.load({ id: entry.id, version: entry.version }), 'skill_path_denied');
    await expectCode(
      source.readResource({ skillId: entry.id, version: entry.version, path: 'guide.md' }),
      'skill_path_denied',
    );
  } finally {
    await source.dispose();
    await f.close();
  }
});

test('workspace-only preparation never authorizes pre-existing external scopes', async () => {
  const f = await fixture();
  try {
    mkdirSync(join(f.profile.profilePath, 'skills'));
    const manager = createPermissionManagement({
      runtime: f.runtime,
      profile: f.profile,
    });
    const identity = { ...f.identity, workspaceId: 'w' };
    const observed = await manager.readTrust(identity);
    const request = {
      ...identity,
      commandId: 'automatic',
      trusted: true,
      canonicalIdentity: observed.canonicalIdentity,
      externalReadScopeDigest: observed.externalReadScopeDigest,
      ifRevision: observed.revision,
    };
    const automatic = {
      ...request,
      workspaceOnly: true as const,
      externalReadScopeDigest: '0'.repeat(64),
    };
    const receipt = await manager.setTrust(automatic);
    expect(
      await manager.setTrust({
        ...automatic,
        externalReadScopeDigest: observed.externalReadScopeDigest,
      }),
    ).toEqual(receipt);
    const actual = await manager.readTrust(identity);
    expect(actual.trusted).toBe(true);
    expect(actual.readScopes.map((row) => row.kind)).toEqual([
      'workspace',
      'profile_skills_pending',
    ]);
    await manager.setTrust({ ...request, commandId: 'explicit', ifRevision: actual.revision });
    expect((await manager.readTrust(identity)).readScopes.map((row) => row.kind)).toEqual([
      'workspace',
      'profile_skills',
    ]);
  } finally {
    await f.close();
  }
});

test('project addition initializes only workspace trust and respects later revocation and replacement', async () => {
  const f = await fixture();
  const { startService } = await import('../../src');
  const service = await startService({
    runtime: f.runtime,
    permissionManagement: f.management,
    subjectId: f.identity.subjectId,
    buildId: 'project-add',
    profile: {
      dataRoot: f.profile.dataRoot,
      name: f.profile.profile,
      accessKey: f.profile.profileAccessKey,
    },
  });
  try {
    mkdirSync(join(f.profile.profilePath, 'skills'), { recursive: true });
    const project = join(f.root, 'added');
    mkdirSync(project);
    const rootUri = pathToFileURL(project).href;
    const add = async (id: string, projectCommandId?: string, uri = rootUri) =>
      fetch(new URL('/v1/workspaces', service.endpoint), {
        method: 'POST',
        headers: {
          authorization: 'Bearer ' + service.bootstrap.token,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          id,
          expectedStoreId: f.identity.expectedStoreId,
          name: 'added',
          rootUri: uri,
          projectCommandId,
        }),
      });
    const scope = { ...f.identity, workspaceId: 'added' };
    const read = () => f.management.readTrust(scope);
    expect((await add('added')).status).toBe(201);
    expect((await read()).trusted).toBe(false);
    expect((await add('added', 'first')).status).toBe(201);
    const first = await read();
    expect(first.trusted).toBe(true);
    expect(first.readScopes.map((row) => row.kind)).toEqual([
      'workspace',
      'profile_skills_pending',
    ]);
    expect((await add('added', 'again')).status).toBe(201);
    expect((await read()).revision).toBe(first.revision);
    expect((await add('added', 'wrong', pathToFileURL(f.workspace).href)).status).toBe(409);
    await f.management.setTrust({
      ...scope,
      commandId: 'revoke',
      canonicalIdentity: first.canonicalIdentity,
      externalReadScopeDigest: first.externalReadScopeDigest,
      trusted: false,
      ifRevision: first.revision,
    });
    expect((await add('added', 'after-revoke')).status).toBe(201);
    expect((await read()).trusted).toBe(false);
    const alias = await add('other-client', 'after-revoke-other', rootUri + '/');
    expect(alias.status).toBe(201);
    expect(await alias.json()).toMatchObject({ id: 'added' });
    expect(await f.runtime.getWorkspace('other-client')).toBeNull();
    expect((await read()).trusted).toBe(false);
    expect((await add('w', 'existing', pathToFileURL(f.workspace).href)).status).toBe(201);
    renameSync(f.workspace, join(f.root, 'original'));
    mkdirSync(f.workspace);
    expect((await add('w', 'replaced', pathToFileURL(f.workspace).href)).status).toBe(201);
    expect((await f.management.readTrust({ ...f.identity, workspaceId: 'w' })).status).toBe(
      'trusted',
    );
    const fresh = join(f.root, 'fresh');
    mkdirSync(fresh);
    const requests = await Promise.all(
      ['fresh', 'parallel'].map((id) => add(id, 'new-' + id, pathToFileURL(fresh).href)),
    );
    expect(requests.map((r) => r.status)).toEqual([201, 201]);
    const [winner, other] = await Promise.all(
      requests.map(async (r) => (await r.json()) as { id: string }),
    );
    expect(other).toEqual(winner);
    expect(await f.runtime.getWorkspace(winner!.id === 'fresh' ? 'parallel' : 'fresh')).toBeNull();
    expect((await f.management.readTrust({ ...f.identity, workspaceId: winner!.id })).trusted).toBe(
      true,
    );
    const active = { ...f.identity, workspaceId: winner!.id };
    await f.runtime.removeWorkspace({ ...active, commandId: 'remove-w' });
    await expectCode(f.management.readTrust(active), 'workspace_missing');
    await expectCode(
      f.runtime.readHostControl({
        ...f.identity,
        kind: 'workspace.trust',
        scope: `workspace:${winner!.id}`,
      }),
      'workspace_missing',
    );
    const readded = await add('new-id', 'readded', pathToFileURL(fresh).href);
    expect(await readded.json()).toMatchObject({ id: 'new-id' });
    expect(await f.management.readTrust({ ...f.identity, workspaceId: 'new-id' })).toMatchObject({
      trusted: true,
    });
    expect(await f.runtime.getWorkspace(winner!.id)).toBeNull();
  } finally {
    await service.close();
    await f.close();
  }
});

test('a pending permission write still checks the observed directory before committing', async () => {
  const f = await fixture();
  try {
    const input = { ...f.identity, workspaceId: 'w', workspaceOnly: true as const };
    const before = await f.management.readTrust(input);
    renameSync(f.workspace, f.workspace + '-moved');
    mkdirSync(f.workspace);
    await expectCode(
      f.management.setTrust({
        ...input,
        commandId: 'stale-directory',
        trusted: true,
        ifRevision: before.revision,
        canonicalIdentity: before.canonicalIdentity,
        externalReadScopeDigest: before.externalReadScopeDigest,
      }),
      'workspace_scope_changed',
    );
    const after = await f.management.readTrust(input);
    expect(after.trusted).toBe(false);
    expect(after.canonicalIdentity).not.toBe(before.canonicalIdentity);
  } finally {
    await f.close();
  }
});

test.skipIf(process.platform === 'win32')(
  'project trust does not follow a redirected ancestor or a missing root',
  async () => {
    const f = await fixture();
    try {
      const { symlinkSync, unlinkSync } = await import('node:fs');
      const parent = join(f.root, 'registered');
      const path = join(parent, 'project');
      mkdirSync(path, { recursive: true });
      const input = { ...f.identity, workspaceId: 'nested', workspaceOnly: true as const };
      await f.runtime.createWorkspace({
        id: input.workspaceId,
        name: 'nested',
        expectedStoreId: input.expectedStoreId,
        rootUri: pathToFileURL(path).href,
      });
      const observed = await f.management.readTrust(input);
      await f.management.setTrust({
        ...input,
        commandId: 'nested-trust',
        trusted: true,
        ifRevision: observed.revision,
        canonicalIdentity: observed.canonicalIdentity,
        externalReadScopeDigest: observed.externalReadScopeDigest,
      });
      renameSync(parent, parent + '-previous');
      await expectCode(f.management.readTrust(input), 'workspace_identity_unavailable');
      symlinkSync(parent + '-previous', parent);
      await expectCode(f.management.readTrust(input), 'workspace_identity_unavailable');
      unlinkSync(parent);
      mkdirSync(path, { recursive: true });
      expect((await f.management.readTrust(input)).trusted).toBe(true);
    } finally {
      await f.close();
    }
  },
);

test('unavailable guard suspends saved and default Auto without changing manual or Full', () => {
  for (const state of ['offer', 'hidden'] as const) {
    expect(effectiveMode('auto', state)).toBe('accept_edits');
    expect(effectiveMode('full', state)).toBe('full');
    expect(effectiveMode('accept_edits', state)).toBe('accept_edits');
  }
  expect(effectiveMode('auto', 'ready')).toBe('auto');
});

test.skipIf(process.platform !== 'win32' || process.env.KITE_EXPECT_GUARD !== '0')(
  'Windows unavailable sandbox pauses Auto at the host and preserves explicit Full',
  async () => {
    const f = await fixture();
    const scope = { ...f.identity, sessionId: 's' };
    try {
      let ready: boolean | undefined;
      const initial = await f.management.readMode(scope, (value) => {
        ready = value;
      });
      expect(ready).toBe(false);
      expect(initial).toMatchObject({ mode: 'accept_edits', defaultMode: 'accept_edits' });
      const request = {
        ...scope,
        commandId: 'disabled-auto',
        mode: 'auto' as const,
        ifRevision: initial.revision,
        ifDefaultRevision: initial.defaultRevision,
        makeDefault: false,
      };
      await expectCode(f.management.setMode(request), 'windows_sandbox_required');
      expect((await f.management.readMode(scope)).revision).toBe(initial.revision);
      await f.management.setMode({ ...request, mode: 'full', commandId: 'explicit-full' });
      await f.reopen();
      expect((await f.management.readMode(scope)).mode).toBe('full');
      expect((await f.management.readDefaultMode!(f.identity)).mode).toBe('accept_edits');
    } finally {
      await f.close();
    }
  },
);
