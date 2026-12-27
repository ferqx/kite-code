import { expect, test } from 'bun:test';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  type JsonObject,
  type McpSourceOptions,
  readMcpSources,
  saveWindowsSandboxEnabled,
  selectedSources,
  writeMcpSourceEntry,
} from '@kite-ai/agent/config';
import {
  createPrivateText,
  privateDirectory,
  temporaryDirectory,
} from '../../../../tests/fixtures/test-filesystem';
import { resolveSettings } from '../../src/configuration/resolve-settings';
import { projectSettings, readProject, userSettings } from '../../src/configuration-document';
import { createUserConfiguration, routeId } from '../../src/user-configuration';
import {
  manualWebSearchConfiguration,
  webSearchPreference,
} from '../../src/web-search-configuration';

test('sandbox.enabled is user-only and preserves comments and unrelated preferences', () => {
  const home = temporaryDirectory('kite-sandbox-preference-');
  const file = join(home, 'kite-code.jsonc');
  try {
    createPrivateText(file, '{\n  // keep this\n  "network": { "proxy": "direct" },\n}\n');
    for (const enabled of [false, true, false]) {
      saveWindowsSandboxEnabled(enabled, file);
      const text = readFileSync(file, 'utf8');
      expect(text).toContain('// keep this');
      expect(text).toContain('"proxy": "direct"');
      const user = createUserConfiguration(file).read();
      expect(userSettings({ sandbox: { enabled } }).sandbox).toEqual({ enabled });
      expect(user.value.network).toEqual({ proxy: 'direct' });
      expect(text).toContain('"enabled": ' + enabled);
      saveWindowsSandboxEnabled(enabled, file);
      expect(readFileSync(file, 'utf8')).toBe(text);
    }
    expect(() => projectSettings({ sandbox: { enabled: true } })).toThrow();
    expect(() => userSettings({ sandbox: { enabled: 'false' } })).toThrow();
    const malformed = '{"sandbox":{"enabled":false,"enabled":true}}';
    writeFileSync(file, malformed);
    expect(() => saveWindowsSandboxEnabled(true, file)).toThrow();
    expect(readFileSync(file, 'utf8')).toBe(malformed);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('two Profiles share just the global MCP definition and compare the same file revision', () => {
  const base = temporaryDirectory('kite-global-settings-');
  try {
    const userRoot = join(base, '.kite-code');
    const workspacePath = join(base, 'workspace');
    privateDirectory(workspacePath);
    function options(profileId: string): McpSourceOptions {
      const profilePath = join(base, profileId);
      privateDirectory(profilePath);
      writeFileSync(join(profilePath, 'mcp.json'), '{bad retired file');
      return {
        profilePath,
        userRoot,
        workspacePath,
        scope: { profileId, storeId: profileId, sessionId: 's', workspaceId: 'w' },
      };
    }
    const first = options('A'),
      second = options('B');
    const start = readMcpSources(first),
      other = readMcpSources(second);
    expect(start.user.exists).toBe(false);
    expect(existsSync(userRoot)).toBe(false);
    const add = (options: McpSourceOptions, expectedReadSet: typeof start.readSet) =>
      writeMcpSourceEntry({
        ...options,
        expectedReadSet,
        operationId: 'add',
        validatePublication() {},
        mutation: {
          kind: 'add',
          scope: 'user',
          name: 'docs',
          entry: { type: 'http', url: 'https://docs.example.com/mcp' },
        },
      });
    add(first, start.readSet);
    expect(() => add(second, other.readSet)).toThrow('mcp_source_conflict');
    const a = readMcpSources(first),
      b = readMcpSources(second);
    expect(a.user.path).toBe(join(userRoot, 'mcp.json'));
    expect(b.user.etag).toBe(a.user.etag);
    expect(b.registry.servers[0]?.name).toBe('docs');
    expect(a.approvals.path).not.toBe(b.approvals.path);
    expect(a.bindings.path).not.toBe(b.bindings.path);
    expect(a.readSet.scopeDigest).not.toBe(b.readSet.scopeDigest);
    expect(readFileSync(join(first.profilePath, 'mcp.json'), 'utf8')).toBe('{bad retired file');
    privateDirectory(join(workspacePath, '.kite-code'));
    writeFileSync(
      join(workspacePath, '.kite-code', 'mcp.json'),
      JSON.stringify({
        mcpServers: { docs: { type: 'http', url: 'https://project.example.com', enabled: false } },
      }),
      { mode: 0o600 },
    );
    const { servers } = readMcpSources(second).registry;
    const global = servers.find((s) => s.source.kind === 'user')!;
    const project = servers.find((s) => s.source.kind === 'workspace')!;
    expect(global.id).not.toBe(project.id);
    expect(project.admitted).toBe(false);
    expect([...selectedSources(servers)]).toEqual([project]);
    const rule = { mode: 'selected' as const, include: ['global:docs'] };
    expect([...selectedSources(servers, rule)]).toEqual([global]);
    expect([...selectedSources(servers, rule, { mode: 'all' }, rule)]).toEqual([global]);
    expect(selectedSources(servers, rule, { mode: 'none' }, rule).size).toBe(0);
    expect(selectedSources(servers, rule, { mode: 'selected', include: ['docs'] }).size).toBe(0);
    expect(selectedSources(servers, rule, { mode: 'all', exclude: ['docs'] }).size).toBe(0);
    expect(selectedSources(servers, rule, { mode: 'selected', include: [] }).size).toBe(0);
    expect(readMcpSources({ ...first, workspacePath: base }).workspace).toBeNull();
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});
test('project overrides only policy leaves and cannot re-enable excluded resources', () => {
  const user = createUserConfiguration().decode({
    providers: {
      z: { type: 'ollama', models: { first: {} } },
      local: { type: 'ollama', models: { 'one:8b': {} } },
    },
    agent: {
      tools: { mode: 'all', exclude: ['computer.execute'] },
      compression: { thresholdTokens: 24000 },
      autoApproval: { timeoutMs: 800 },
    },
  });
  expect(user.value.modelId).toBe(routeId('local', 'one:8b'));
  const workspace: JsonObject = {
    agent: {
      compression: { thresholdTokens: 1234 },
      autoApproval: {},
      tools: { mode: 'selected', include: ['computer.execute', 'files.read'] },
    },
  };
  const { effective: current, allowedTool } = resolveSettings({
    defaults: {},
    user,
    project: workspace,
    explicit: {},
  });
  expect(current.compression?.thresholdTokens).toBe(1234);
  expect(current.autoApproval?.timeoutMs).toBe(800);
  expect(['files.read', 'files.write', 'computer.execute'].filter(allowedTool)).toEqual([
    'files.read',
  ]);
  for (const bad of [
    { model: 'p:m' },
    { maxSubagents: 2 },
    { tools: { mode: 'selected' } },
    { skills: { mode: 'none', include: [] } },
    { mcp: { mode: 'all', include: ['docs'] } },
    { mcp: { mode: 'selected', include: ['unknown:docs'] } },
  ]) {
    expect(() => projectSettings({ agent: bad } as unknown as JsonObject)).toThrow(
      'invalid_configuration',
    );
  }
  expect(() => userSettings({ providers: { a: { type: 'deepseek', apiKey: 'private' } } })).toThrow(
    'invalid_configuration',
  );
});
test('project path ignores old root and treats a home workspace as user scope only', () => {
  const root = temporaryDirectory('kite-workspace-settings-');
  try {
    writeFileSync(join(root, 'kite-agent.jsonc'), '{bad');
    const path = join(root, '.kite-code', 'kite-code.jsonc');
    expect(readProject(root, path)).toEqual({});
    privateDirectory(join(root, '.kite-code'));
    writeFileSync(path, '{"providers":{}}', { mode: 0o600 });
    expect(readProject(root, path)).toEqual({});
    expect(() => projectSettings(readProject(root, join(root, 'elsewhere.jsonc')))).toThrow();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
test('named search bindings resolve only the exact configured account', () => {
  const user = createUserConfiguration().normalize({
    providers: { p: { type: 'deepseek', models: { chat: {} } } },
    searchProviders: {
      docs: { adapter: 'deepseek-search', connection: { kind: 'provider', providerAlias: 'p' } },
    },
    agent: { webSearch: { mode: 'provider', providerId: 'docs' } },
  });
  const preference = webSearchPreference(user);
  expect(preference.mode).toBe('provider');
  if (preference.mode !== 'provider') throw Error('missing search choice');
  expect(preference.providerId).toMatch(/^bind-[a-f0-9]{64}$/);
  expect(manualWebSearchConfiguration(user, preference.providerId).searchProviders[0]?.id).toBe(
    'docs',
  );
  expect(manualWebSearchConfiguration(user, 'missing').searchProviders).toEqual([]);
});

test('implicit routing skips unconfigured accounts and explicit routing keeps the selected identity', () => {
  const source = createUserConfiguration();
  const providers = {
    a: { type: 'deepseek', models: { chat: {} } },
    b: { type: 'ollama', models: { local: {} } },
  };
  expect(source.normalize({ providers }).modelId).toBe(routeId('b', 'local'));
  expect(source.normalize({ providers, agent: { model: 'a:chat' } }).modelId).toBe(
    routeId('a', 'chat'),
  );
});

test('only a user can opt into registered tools and no narrower layer can reverse a denial', () => {
  const project = {
    agent: {
      tools: { mode: 'selected', include: ['host', 'blocked', 'missing'] },
      skills: { mode: 'all', exclude: ['other'] },
    },
  };
  const defaults: JsonObject = { tools: [{ id: 'blocked', enabled: false }, { id: 'outside' }] };
  const read = (agent: JsonObject) =>
    resolveSettings({
      defaults,
      user: createUserConfiguration().decode({ agent }),
      project,
      explicit: {},
    });
  const registered = () => ['host', 'outside', 'blocked'];
  expect(read({}).runTools(registered)).toEqual([{ id: 'blocked', enabled: false }]);
  const current = read({
    tools: { mode: 'selected', include: ['host', 'outside', 'blocked', 'missing'] },
    skills: { mode: 'selected', include: ['allowed', 'other'] },
  });
  expect(current.runTools(registered)).toEqual([{ id: 'blocked', enabled: false }, { id: 'host' }]);
  expect(['denied', 'allowed', 'other'].filter(current.allowedSkill)).toEqual(['allowed']);
  expect(read({ tools: { mode: 'none' } }).runTools(registered)).toEqual([]);
  expect(defaults.tools).toHaveLength(2);
});

test('MCP distinguishes host overrides, named selection and file-backed identities', () => {
  const fileId = 'mcp-' + 'a'.repeat(64);
  const user = createUserConfiguration().decode({
    agent: { mcp: { mode: 'selected', include: ['host', 'docs', 'local'] } },
  });
  const project = { agent: { mcp: { mode: 'all', exclude: ['docs'] } } };
  const resolve = (explicit: JsonObject) =>
    resolveSettings({ defaults: {}, user, project, explicit });
  expect(resolve({}).sourceSelection.present).toBe(false);
  expect(resolve({ mcp: [] }).sourceSelection.present).toBe(true);
  const settings = resolve({ mcp: [{ id: 'host', enabled: false }, { id: fileId }] });
  expect(
    settings.programmaticMcp(['host', 'docs', 'local', 'other'].map((id) => ({ id }))),
  ).toEqual([
    { id: 'host', enabled: false },
    { id: 'docs', enabled: false },
    { id: 'local', enabled: true },
    { id: 'other', enabled: false },
  ]);
  expect(settings.programmaticMcp([{ id: fileId }])).toContainEqual({ id: fileId });
  expect(settings.sourceSelection.configurations).toHaveLength(2);
});

test('invalid resource rules fail at both document boundaries', () => {
  for (const rule of [
    {},
    null,
    { mode: 'selected' },
    { mode: 'selected', include: ['a', 'a'] },
    { mode: 'none', exclude: [] },
    { mode: 'all', exclude: null },
    { mode: 'all', exclude: ['*'] },
  ]) {
    for (const field of ['tools', 'skills', 'mcp']) {
      const raw = { agent: { [field]: rule } } as JsonObject;
      for (const parse of [projectSettings, userSettings])
        expect(() => parse(raw)).toThrow('invalid_configuration');
    }
  }
});
