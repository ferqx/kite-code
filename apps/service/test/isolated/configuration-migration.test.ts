import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  type CredentialBackend,
  createTemporaryCredentialBackend,
  readMcpSources,
} from '@kite-ai/agent/config';
import { fileServerId } from '@kite-ai/agent/mcp-entry';
import { selectProfile } from '@kite-ai/agent/profile';
import { privateDirectory, temporaryDirectory } from '../../../../tests/fixtures/test-filesystem';
import { migrate } from '../../scripts/migrate-configuration';
import { createUserConfiguration, routeId } from '../../src/user-configuration';

function fixture() {
  const home = temporaryDirectory('configuration-migration-');
  const root = join(home, '.kite-code');
  const profile = selectProfile({ dataRoot: root, profile: 'development' });
  privateDirectory(join(profile.profilePath, 'ui'));
  const main = join(root, 'kite-code.jsonc'),
    mcp = join(root, 'mcp.json');
  const vaults = new Map<string, CredentialBackend>();
  function backend(name: string) {
    if (!vaults.has(name)) vaults.set(name, createTemporaryCredentialBackend());
    return vaults.get(name)!;
  }
  return {
    home,
    root,
    profile,
    main,
    mcp,
    backend,
    vaults,
    options: { home, backend, apply: true },
    close: () => rmSync(home, { recursive: true, force: true }),
  };
}
const write = (file: string, value: unknown) =>
  writeFileSync(file, JSON.stringify(value), { mode: 0o600 });
const read = (file: string) => JSON.parse(readFileSync(file, 'utf8'));
test('global migration is offline, preserves exact original bytes and moves secrets to only the selected Profile', async () => {
  const f = fixture();
  try {
    const route = routeId('lab', 'chat:large');
    const ref = 'credential:00000000-0000-0000-0000-000000000001';
    const original =
      '// old settings\n' +
      JSON.stringify({
        theme: 'dark',
        provider: {
          lab: {
            type: 'openai-compatible',
            baseURL: 'https://example.com/v1',
            apiKey: 'PRIVATE_FIXTURE_KEY',
            modelKwargs: { temperature: 0.3 },
            models: [{ name: 'chat:large', contextWindow: 12000, maxOutputTokens: 700 }, 'small'],
          },
          ds: { type: 'deepseek', credentialRef: ref, models: ['remote'] },
        },
        model: { default: { provider: 'lab', name: 'chat:large' } },
        disabledModels: ['lab:small'],
        modelOptions: { [route]: { contextWindowTokens: 16000, reasoningEffort: 'low' } },
        modelRoles: { fast: { model: 'ds:remote' } },
        disabledSkillIds: ['disabled'],
        disabledUserMcpSources: [fileServerId('docs', 'user')],
        webFetch: { proxy: 'direct' },
      });
    writeFileSync(f.main, original, { mode: 0o600 });
    const legacy = join(f.profile.profilePath, 'mcp.json');
    write(legacy, {
      mcpServers: {
        docs: {
          type: 'http',
          url: 'https://example.com/mcp',
          timeout: 2000,
          required: false,
          bearerTokenEnv: 'DOCS_TOKEN',
        },
      },
    });
    write(join(f.profile.profilePath, 'ui', 'preferences.jsonc'), { language: 'en-US' });
    const before = await migrate({ home: f.home, backend: f.backend });
    expect(before.files).toEqual([f.main, f.mcp]);
    expect(before.credentials).toBe(2);
    expect(f.vaults.size).toBe(0);
    expect(existsSync(before.backupDirectory)).toBe(false);
    expect(existsSync(f.mcp)).toBe(false);
    expect(JSON.stringify(before)).not.toContain('PRIVATE_FIXTURE_KEY');
    await f.backend('user-models').put(ref, 'EXISTING_VAULT_SECRET');
    const result = await migrate(f.options);
    expect(
      readFileSync(join(result.backupDirectory, readdirSync(result.backupDirectory)[0]!), 'utf8'),
    ).toBe(original);
    expect(readFileSync(f.main, 'utf8')).not.toContain('PRIVATE_FIXTURE_KEY');
    const value = read(f.main);
    expect(value).toMatchObject({
      ui: { theme: 'dark', language: 'en-US' },
      network: { webFetch: { proxy: 'direct' } },
      agent: {
        model: 'lab:chat:large',
        skills: { mode: 'all', exclude: ['disabled'] },
        mcp: { mode: 'all', exclude: ['global:docs'] },
      },
    });
    expect(value.providers.lab.models['chat:large']).toMatchObject({
      contextWindowTokens: 16000,
      options: { reasoningEffort: 'low', temperature: 0.3, maxOutputTokens: 700 },
    });
    expect(value.providers.lab.models.small.enabled).toBe(false);
    const vault = f.backend('profile-' + f.profile.profileAccessKey);
    expect(await vault.resolve(value.providers.lab.credentialRef)).toBe('PRIVATE_FIXTURE_KEY');
    expect(await vault.resolve(value.providers.ds.credentialRef)).toBe('EXISTING_VAULT_SECRET');
    expect(await f.backend('user-models').resolve(ref)).toBe('EXISTING_VAULT_SECRET');
    expect(createUserConfiguration(f.main).read().value.modelId).toBe(route);
    expect(read(f.mcp).mcpServers.docs).toEqual({
      type: 'http',
      url: 'https://example.com/mcp',
      timeoutMs: 2000,
      auth: { type: 'bearer', tokenEnv: 'DOCS_TOKEN' },
    });
    expect(read(legacy).mcpServers.docs.timeout).toBe(2000);
    expect(
      readMcpSources({
        profilePath: f.profile.profilePath,
        userRoot: f.root,
        scope: {
          mode: 'user',
          storeId: 's',
          profileId: 'development',
          sessionId: null,
          workspaceId: null,
        },
      }).entries[0]?.server.name,
    ).toBe('docs');
    const saved = readFileSync(f.main);
    expect((await migrate(f.options)).files).toEqual([]);
    expect(readFileSync(f.main)).toEqual(saved);
  } finally {
    f.close();
  }
});
test('old array routes, role targets and selections retain exact names', async () => {
  const f = fixture();
  try {
    write(f.main, {
      models: [
        {
          id: 'a',
          provider: 'compatible',
          baseURL: 'http://localhost:1234/v1',
          model: 'foo:1',
          modelCapabilities: { contextWindowTokens: 12345 },
        },
      ],
      modelId: 'a',
      modelRoles: { fast: 'a' },
      tools: [{ id: 'files.read' }],
      mcp: [],
    });
    await migrate(f.options);
    expect(read(f.main).agent).toMatchObject({
      model: 'a:foo:1',
      modelRoles: { fast: { model: 'a:foo:1' } },
      tools: { mode: 'selected', include: ['files.read'] },
      mcp: { mode: 'selected', include: [] },
    });
    expect(read(f.main).providers.a.models['foo:1'].contextWindowTokens).toBe(12345);
  } finally {
    f.close();
  }
});
test('project migration keeps the original, never promotes commands and cannot configure providers', async () => {
  const f = fixture();
  try {
    const project = join(f.home, 'project'),
      target = join(project, '.kite-code');
    mkdirSync(target, { recursive: true });
    const old = join(project, 'kite-agent.jsonc');
    write(old, { provider: { bad: { apiKey: 'never-import' } } });
    const options = { ...f.options, project };
    await expect(migrate(options)).rejects.toThrow();
    expect(f.vaults.size).toBe(0);
    write(old, {
      skills: [{ id: 'guide', path: 'guide' }],
      tools: [{ id: 'files.write', enabled: false }],
      mcp: [{ id: fileServerId('docs', 'user') }],
    });
    write(join(target, 'mcp.json'), {
      mcpServers: { docs: { command: process.execPath, auth: { type: 'none' }, timeout: 4000 } },
    });
    await migrate(options);
    expect(read(join(target, 'kite-code.jsonc'))).toMatchObject({
      skillSources: [{ id: 'guide', path: 'guide' }],
      agent: {
        tools: { mode: 'all', exclude: ['files.write'] },
        mcp: { mode: 'selected', include: ['docs'] },
      },
    });
    expect(read(join(target, 'mcp.json')).mcpServers.docs).toEqual({
      command: process.execPath,
      type: 'stdio',
      timeoutMs: 4000,
    });
    expect((await migrate(options)).files).toEqual([]);
    expect(existsSync(old)).toBe(true);
    expect(existsSync(f.mcp)).toBe(false);
    expect(existsSync(f.main)).toBe(false);
  } finally {
    f.close();
  }
});
test('invalid inputs and conflicting profiles stop before touching the current files', async () => {
  const f = fixture();
  try {
    const original = '{"model":"lab:first","model":"lab:other"}';
    writeFileSync(f.main, original, { mode: 0o600 });
    await expect(migrate(f.options)).rejects.toThrow('invalid_jsonc');
    expect(readFileSync(f.main, 'utf8')).toBe(original);
    write(f.main, { disabledUserMcpSources: ['mcp-' + '0'.repeat(64)] });
    await expect(migrate(f.options)).rejects.toThrow('MCP');
    write(f.main, {
      provider: {
        lab: {
          type: 'deepseek',
          models: ['chat'],
          credentialRef: 'credential:00000000-0000-0000-0000-000000000001',
        },
      },
    });
    await expect(migrate(f.options)).rejects.toThrow('credential_unavailable');
    expect(read(f.main).provider.lab.models).toEqual(['chat']);
    privateDirectory(join(f.root, 'unified-agent', 'default'));
    await expect(migrate(f.options)).rejects.toThrow('--profile');
    expect(existsSync(f.mcp)).toBe(false);
  } finally {
    f.close();
  }
});
test('a concurrent edit during vault import wins and the uncommitted secret is revoked', async () => {
  const f = fixture();
  try {
    write(f.main, { provider: { lab: { type: 'deepseek', apiKey: 'secret', models: ['chat'] } } });
    const db = createTemporaryCredentialBackend();
    let id = '';
    const backend: CredentialBackend = {
      ...db,
      async put(key, value) {
        id = key;
        await db.put(key, value);
        write(f.main, { ui: { theme: 'light' } });
      },
    };
    await expect(migrate({ ...f.options, backend: () => backend })).rejects.toThrow('文件已改变');
    expect(id).toStartWith('credential:');
    expect(await db.resolve(id)).toBeNull();
    expect(read(f.main)).toEqual({ ui: { theme: 'light' } });
  } finally {
    f.close();
  }
});
test('CLI defaults to dry run and has no dependency on a running Desktop', () => {
  const f = fixture();
  try {
    write(f.main, {
      provider: { local: { type: 'ollama', models: ['sample'] } },
      model: 'local:sample',
    });
    const cli = (args: string[]) =>
      Bun.spawnSync(
        [
          process.execPath,
          resolve(import.meta.dir, '../../scripts/migrate-configuration.ts'),
          ...args,
        ],
        { env: { ...process.env, HOME: f.home, USERPROFILE: f.home } },
      );
    expect(cli([]).exitCode).toBe(0);
    expect(read(f.main).model).toBe('local:sample');
    expect(cli(['--apply']).exitCode).toBe(0);
    expect(read(f.main).agent.model).toBe('local:sample');
    expect(cli(['--apply']).stdout.toString()).toContain('没有需要迁移');
  } finally {
    f.close();
  }
});

test('strict JSON conversion keeps global definitions authoritative and preserves comments in the backup', async () => {
  const f = fixture();
  try {
    const entry = { type: 'http', url: 'https://example.com/current' };
    const text = '// previous global\n' + JSON.stringify({ mcpServers: { kept: entry } });
    writeFileSync(f.mcp, text, { mode: 0o600 });
    write(join(f.profile.profilePath, 'mcp.json'), {
      mcpServers: { kept: { type: 'http', url: 'https://example.com/other' } },
    });
    const result = await migrate(f.options);
    expect(result.files).toEqual([f.mcp]);
    expect(read(f.mcp)).toEqual({ mcpServers: { kept: entry } });
    expect(
      readFileSync(join(result.backupDirectory, readdirSync(result.backupDirectory)[0]!), 'utf8'),
    ).toBe(text);
    expect((await migrate(f.options)).files).toEqual([]);
  } finally {
    f.close();
  }
});

test('malformed MCP and credentials in a project cannot trigger secret imports or writes', async () => {
  const f = fixture();
  try {
    write(f.main, { provider: { local: { type: 'ollama', apiKey: 'SECRET', models: ['local'] } } });
    write(join(f.profile.profilePath, 'mcp.json'), {
      mcpServers: {
        test: {
          type: 'http',
          url: 'https://example.com/mcp',
          headers: { Authorization: 'Bearer SECRET' },
        },
      },
    });
    await expect(migrate(f.options)).rejects.toThrow();
    expect(f.vaults.size).toBe(0);
    expect(existsSync(f.mcp)).toBe(false);
    const project = join(f.home, 'workspace');
    privateDirectory(join(project, '.kite-code'));
    write(join(project, '.kite-code', 'mcp.json'), {
      mcpServers: {
        docs: { type: 'http', url: 'https://example.com/mcp', bearerTokenEnv: 'DOCS_TOKEN' },
      },
    });
    await expect(migrate({ ...f.options, project })).rejects.toThrow(
      'mcp_user_configuration_required',
    );
    expect(existsSync(join(project, '.kite-code', 'kite-code.jsonc'))).toBe(false);
  } finally {
    f.close();
  }
});
test('explicit production profile reads only that profile, and existing valid user files remain byte identical', async () => {
  const f = fixture();
  try {
    const dir = join(f.root, 'unified-agent', 'default');
    privateDirectory(dir);
    write(join(dir, 'mcp.json'), {
      mcpServers: { prod: { type: 'http', url: 'https://example.com/prod' } },
    });
    write(join(f.profile.profilePath, 'mcp.json'), {
      mcpServers: { dev: { type: 'http', url: 'https://example.com/dev' } },
    });
    const original = '// preserve\n{"agent":{"mcp":{"mode":"none"}}}';
    writeFileSync(f.main, original, { mode: 0o600 });
    const result = await migrate({ ...f.options, profile: 'default' });
    expect(result.files).toEqual([f.mcp]);
    expect(Object.keys(read(f.mcp).mcpServers)).toEqual(['prod']);
    expect(readFileSync(f.main, 'utf8')).toBe(original);
  } finally {
    f.close();
  }
});
