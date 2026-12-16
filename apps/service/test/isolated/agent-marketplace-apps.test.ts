import { afterEach, expect, test } from 'bun:test';
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { managedPluginMcpServerId } from '@kite-ai/agent/mcp-entry';
import {
  appVersionForRevision,
  indexPluginReleases,
  resolveMarketplaceApp,
} from '../../src/agent-marketplace-apps';
import { registryInspection, resolveRegistryMcpOptions } from '../../src/agent-plugin-registry';
import { createAgentPluginStore } from '../../src/agent-plugin-store';
import { idForMarketplace } from '../../src/plugin-store/shared';

const expectedApps = [
  ['feishu', 'https://mcp.feishu.cn/mcp'],
  ['linear', 'https://mcp.linear.app/mcp'],
  ['notion', 'https://mcp.notion.com/mcp'],
  ['github', 'https://api.githubcopilot.com/mcp/'],
  ['obsidian', 'https://127.0.0.1:27124/mcp/'],
  ['cloudbase-cn', 'https://tcb-api.cloud.tencent.com/mcp/v1'],
  ['yunxiao', 'https://openapi-rdc.aliyuncs.com/ai/mcp'],
  ['maxcompute-cn', 'https://mcp.maxcompute.aliyun.com/mcp'],
  ['atlassian', 'https://mcp.atlassian.com/v2/mcp'],
  ['clickup', 'https://mcp.clickup.com/mcp'],
  ['monday', 'https://mcp.monday.com/mcp'],
  ['gitlab', 'https://gitlab.com/api/v4/mcp'],
  ['sentry', 'https://mcp.sentry.dev/mcp'],
  ['cloudflare', 'https://mcp.cloudflare.com/mcp'],
  ['posthog', 'https://mcp.posthog.com/mcp'],
  ['airtable', 'https://mcp.airtable.com/mcp'],
  ['miro', 'https://mcp.miro.com/'],
] as const;
const profiles: string[] = [];

function profile() {
  const path = realpathSync.native(mkdtempSync(join(tmpdir(), 'kite-market-apps-')));
  profiles.push(path);
  return path;
}

afterEach(() => {
  for (const path of profiles.splice(0)) rmSync(path, { recursive: true, force: true });
});

test('the latest stable bundled release is numeric and independent of insertion order', () => {
  const release = (version: string) => ({ version, endpoint: 'https://example.com/mcp' });
  const id = 'app';
  const index = indexPluginReleases([
    {
      id,
      releases: [
        release('1.20.9'),
        release('0.1.0'),
        release('2.10.10'),
        release('2.9.99'),
        release('2.10.2'),
      ],
    },
  ]);
  expect(index.get('kite-apps:app')?.latest.version).toBe('2.10.10');
  expect(index.get('kite-apps:app')?.releases.get('1.20.9')).toEqual(release('1.20.9'));
  for (const version of [
    '01.0.0',
    '1.2',
    '1.1.-1',
    '1.0.0-beta',
    '1.0.0+build',
    '1.0.9007199254740992',
    '0.0.1',
    '0.1.0',
  ]) {
    expect(() =>
      indexPluginReleases([{ id, releases: [release('0.1.0'), release(version)] }]),
    ).toThrow('plugin_app_release_invalid');
  }
  expect(() => indexPluginReleases([{ id, releases: [release('0.2.0')] }])).toThrow(
    'plugin_app_release_invalid',
  );
  expect(() =>
    indexPluginReleases([
      { id, releases: [release('0.1.0')] },
      { id, releases: [release('0.1.0'), release('0.2.0')] },
    ]),
  ).toThrow('plugin_app_release_invalid');
});

test('the displayed installed version must agree with the trusted release after reopening', () => {
  const profilePath = profile();
  const entryId = 'kite-apps:github';
  const { context, revision } = resolveMarketplaceApp(entryId);
  const { id } = createAgentPluginStore(profilePath).install({
    source: context.registryUrl,
    revision,
    files: new Map(),
    marketplace: { entryId, registry: context },
  });
  const file = join(profilePath, 'agent-plugins', id, '.kite-plugin', 'current.json');
  const record = JSON.parse(readFileSync(file, 'utf8'));
  record.manifest.version = '9.9.9';
  writeFileSync(file, JSON.stringify(record));
  const reopened = createAgentPluginStore(profilePath);
  expect(reopened.marketplaceRegistration(entryId).state).toBe('damaged');
  expect(reopened.mcpSources('workspace')).toEqual([]);
  expect(
    reopened.registryCredential('workspace', id, managedPluginMcpServerId(id, 'github')),
  ).toBeUndefined();
});

test('only shipped declarations resolve to a fixed version and HTTPS service', () => {
  // Already-installed releases rely on this exact normalization. Append a new
  // release when the declaration changes, keeping these prior receipts valid.
  const original: Partial<Record<string, string>> = {
    feishu: '4477a9f45964e68d58f8a87cfe427a13f73b355d',
    linear: '69673b0637b4f49c1c98eb41d79fd8166e85d768',
    notion: 'a064146b06e104d0094fdbabdf7df2a62641b2eb',
    github: '128b891a755d6155db2e375c9624f0a7c08a76da',
  };
  for (const [slug, endpoint] of expectedApps) {
    const entryId = `kite-apps:${slug}`;
    const resolved = resolveMarketplaceApp(entryId, '0.1.0');
    expect(resolved.revision).toMatch(/^[a-f0-9]{40}$/);
    if (original[slug]) expect(resolved.revision).toBe(original[slug]);
    expect(resolved.mcp).toEqual([
      {
        name: slug,
        transport: 'streamable-http',
        endpoint,
        ...(slug === 'github' || slug === 'obsidian'
          ? { registryCredential: 'authorization' }
          : {}),
      },
    ]);
    expect(() => resolveMarketplaceApp(entryId, '500.0.0')).toThrow('marketplace_entry_missing');
  }
  expect(() => resolveMarketplaceApp('kite-apps:fake')).toThrow('marketplace_entry_missing');
});

test('app installation and credential targets use exactly the published app declarations', async () => {
  const profilePath = profile();
  const store = createAgentPluginStore(profilePath);
  const installedByName = new Map<string, string>();
  for (const [slug, endpoint] of expectedApps) {
    const entryId = `kite-apps:${slug}`;
    const { context, revision } = resolveMarketplaceApp(entryId);
    const installed = store.install({
      source: context.registryUrl,
      revision,
      files: new Map(),
      marketplace: { entryId, registry: context },
    });
    installedByName.set(slug, installed.id);
    const serverId = managedPluginMcpServerId(installed.id, slug);
    const credential = store.registryCredential('workspace', installed.id, serverId);
    if (slug === 'obsidian') {
      expect(credential?.obsidianLocal).toBe(true);
      expect(store.pluginAccountBinding(installed.id, serverId)?.obsidianLocal).toBe(true);
    }
    if (slug === 'github' || slug === 'obsidian')
      expect(credential).toMatchObject({ endpoint, header: 'authorization' });
    else expect(credential).toBeUndefined();
  }
  const sources = createAgentPluginStore(profilePath).mcpSources('workspace');
  expect(sources).toHaveLength(expectedApps.length);
  for (const [name, url] of expectedApps) {
    const source = sources.find((item) => item.name === name);
    expect(source).toMatchObject({ pluginId: installedByName.get(name), name, url });
    expect(source?.credentialHeader).toBe(
      name === 'github' || name === 'obsidian' ? 'authorization' : undefined,
    );
  }
});

test('a Registry declaration with recomputed option and Store receipts still cannot impersonate a built-in app', async () => {
  const profilePath = profile();
  const store = createAgentPluginStore(profilePath);
  const githubId = 'kite-apps:github';
  const { context } = resolveMarketplaceApp(githubId);
  const { serverName, version } = context;
  const [choice] = resolveRegistryMcpOptions(
    {
      name: serverName,
      version,
      remotes: [{ type: 'streamable-http', url: 'https://other.example.com/mcp' }],
    },
    { serverName, version },
  );
  if (choice?.status !== 'ready' || choice.kind !== 'streamable-http')
    throw Error('expected HTTPS option');
  const forged = registryInspection({
    ...context,
    optionId: choice.id,
    component: choice.component,
  });
  const input = {
    source: forged.context.registryUrl,
    revision: forged.revision,
    files: new Map<string, Uint8Array>(),
    marketplace: { entryId: githubId, registry: forged.context },
  };
  expect(() => store.install(input)).toThrow('plugin_source_invalid');
  expect(store.marketplaceRegistration(githubId).state).toBe('absent');

  const other = store.install({
    ...input,
    marketplace: { ...input.marketplace, entryId: 'custom-example:github' },
  });
  const appId = placeSnapshot(profilePath, other.id, githubId);
  const reopened = createAgentPluginStore(profilePath);
  expect(reopened.marketplaceRegistration(githubId).state).toBe('damaged');
  expect(reopened.mcpSources('workspace')).toEqual([]);
  expect(
    reopened.registryCredential('workspace', appId, managedPluginMcpServerId(appId, 'github')),
  ).toBeUndefined();
});

// Recreate a historical on-disk record without teaching the installer to
// accept preview data or caller-defined app declarations.
function placeSnapshot(profilePath: string, oldId: string, entryId: string) {
  const appId = idForMarketplace(entryId);
  const root = join(profilePath, 'agent-plugins');
  const target = join(root, appId);
  renameSync(join(root, oldId), target);
  const versions = join(target, 'versions');
  const snapshot = join(versions, readdirSync(versions)[0]!, '.kite-plugin');
  const head = join(target, '.kite-plugin');
  for (const metadata of [head, snapshot]) {
    const currentFile = join(metadata, 'current.json');
    const record = JSON.parse(readFileSync(currentFile, 'utf8'));
    writeFileSync(
      currentFile,
      JSON.stringify({
        ...record,
        id: appId,
        repositoryDirectory: appId,
        marketplaceEntryId: entryId,
      }),
    );
    writeFileSync(
      join(metadata, 'owner'),
      metadata === head ? `${appId}:marketplace` : `${appId}:${record.revision}:${record.content}`,
    );
  }
  return appId;
}

test('exact initial desktop preview receipts retain registration and credentials at 0.1.0', () => {
  const profilePath = profile();
  const store = createAgentPluginStore(profilePath);
  for (const [slug, endpoint] of expectedApps.slice(0, 4)) {
    const entryId = `kite-apps:${slug}`;
    const released = resolveMarketplaceApp(entryId, '0.1.0');
    const version = '1.0.0';
    const serverName = `kite-apps/${slug}`;
    const [option] = resolveRegistryMcpOptions(
      {
        name: serverName,
        version,
        remotes: [
          {
            type: 'streamable-http',
            url: endpoint,
            ...(slug === 'github' && {
              headers: [
                {
                  name: 'Authorization',
                  value: 'Bearer {token}',
                  isRequired: true,
                  isSecret: true,
                },
              ],
            }),
          },
        ],
      },
      { serverName, version },
    );
    if (option?.status !== 'ready' || option.kind !== 'streamable-http')
      throw Error('missing preview');
    const legacy = registryInspection({
      ...released.context,
      serverName,
      version,
      optionId: option.id,
      component: option.component,
    });
    const input = {
      source: legacy.context.registryUrl,
      revision: legacy.revision,
      files: new Map<string, Uint8Array>(),
      marketplace: { entryId, registry: legacy.context },
    };
    expect(() => store.install(input)).toThrow('plugin_source_invalid');
    const old = store.install({
      ...input,
      marketplace: { ...input.marketplace, entryId: `custom-preview:${slug}` },
    });
    const appId = placeSnapshot(profilePath, old.id, entryId);
    const file = join(profilePath, 'agent-plugins', appId, '.kite-plugin', 'current.json');
    const before = readFileSync(file);
    const reopened = createAgentPluginStore(profilePath);
    const registration = reopened.marketplaceRegistration(entryId);
    if (registration.state !== 'installed') throw Error(`unrecognized preview for ${slug}`);
    expect(registration.plugin.manifest.version).toBe('0.1.0');
    expect(registration.plugin.revision).toBe(legacy.revision);
    expect(appVersionForRevision(entryId, legacy.revision)).toBe('0.1.0');
    expect(registration.plugin.mcp).toEqual(released.mcp);
    if (slug === 'github')
      expect(
        reopened.registryCredential('workspace', appId, managedPluginMcpServerId(appId, slug))
          ?.installInstance,
      ).toBe(JSON.parse(before.toString()).credentialInstance);
    expect(
      reopened.stageMarketplaceUpdate(
        {
          ...input,
          revision: released.revision,
          marketplace: { entryId, registry: released.context },
        },
        appId,
        legacy.revision,
        'workspace',
      ),
    ).toEqual({ kind: 'unchanged' });
    expect(readFileSync(file)).toEqual(before);
  }
});

test('raw authorization is derived only from the verified Tencent Docs installation', () => {
  const entryId = 'kite-apps:tencent-docs';
  const { context, revision } = resolveMarketplaceApp(entryId);
  const store = createAgentPluginStore(profile());
  const installed = store.install({
    source: context.registryUrl,
    revision,
    files: new Map(),
    marketplace: { entryId, registry: context },
  });
  const id = managedPluginMcpServerId(installed.id, 'tencent-docs');
  const declared = {
    endpoint: 'https://docs.qq.com/openapi/mcp',
    header: 'authorization',
    tencentDocsAuthorization: true,
  };
  expect(store.pluginAccountBinding(installed.id, id)).toMatchObject(declared);
  expect(store.registryCredential('workspace', installed.id, id)).toMatchObject(declared);
  expect(store.appInstallationConnected(installed.id, id)).toBe(false);
  const external = {
    registryUrl: 'https://registry.example',
    serverName: 'example/tencent-docs',
    version: '1.0.0',
  };
  const [option] = resolveRegistryMcpOptions(
    {
      name: external.serverName,
      version: external.version,
      remotes: [
        {
          type: 'streamable-http',
          url: declared.endpoint,
          headers: [{ name: 'Authorization', isSecret: true, isRequired: true, value: '{token}' }],
        },
      ],
    },
    external,
  );
  expect(option?.status).not.toBe('ready');
});

test('a fresh Yuque application receives the same fixed read-only adapter in both connection paths', () => {
  const entryId = 'kite-apps:yuque';
  const { context, revision } = resolveMarketplaceApp(entryId);
  const store = createAgentPluginStore(profile());
  const installed = store.install({
    source: context.registryUrl,
    revision,
    files: new Map(),
    marketplace: { entryId, registry: context },
  });
  const id = managedPluginMcpServerId(installed.id, 'yuque');
  const expected = {
    endpoint: 'https://www.yuque.com/api/v2',
    header: 'authorization',
    yuqueReadOnlyAdapter: true,
  };
  expect(store.pluginAccountBinding(installed.id, id)).toMatchObject(expected);
  expect(store.registryCredential('workspace', installed.id, id)).toMatchObject(expected);
  expect(store.appInstallationConnected(installed.id, id)).toBe(false);
});

test('knowledge accounts require the exact application binding for both profile and session use', async () => {
  const { knowledgeBinding, knowledgeEndpoints, memosCredential } = await import(
    '@kite-ai/plugins/releases'
  );
  const { publicAppEndpoint } = await import('../../src/agent-marketplace-apps');
  const store = createAgentPluginStore(profile());
  for (const [name, endpoint] of Object.entries(knowledgeEndpoints)) {
    const entryId = `kite-apps:${name}`;
    const { context, revision } = resolveMarketplaceApp(entryId);
    const plugin = store.install({
      source: context.registryUrl,
      revision,
      files: new Map(),
      marketplace: { entryId, registry: context },
    });
    const server = managedPluginMcpServerId(plugin.id, name);
    expect(store.pluginAccountBinding(plugin.id, server)).toMatchObject({
      endpoint,
      knowledgeApp: name,
      header: 'authorization',
    });
    expect(store.registryCredential('workspace', plugin.id, server)).toMatchObject({
      endpoint,
      knowledgeApp: name,
    });
    expect(publicAppEndpoint(entryId)).toBeUndefined();
    expect(knowledgeBinding('other:' + name, endpoint)).toEqual({});
    expect(knowledgeBinding(entryId, endpoint + '/other')).toEqual({});
  }
  for (const address of [
    'http://example.com',
    'https://user@example.com',
    'https://example.com/?token=a',
    'https://example.com/other',
    'https://localhost',
    'https://example.com/#x',
  ])
    expect(memosCredential(`${address}|sample`)).toBeUndefined();
  expect(memosCredential('https://example.com|sample')).toEqual({
    endpoint: 'https://example.com/mcp',
    token: 'sample',
  });
});

test('SiYuan only routes validated calls after catalogue discovery', async () => {
  const { siyuanRequest } = await import('../../src/siyuan-mcp');
  const paths: string[] = [];
  const call = async (name: string, args: unknown, allowed = true) => {
    const body = new TextEncoder().encode(
      JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name, arguments: args },
      }),
    );
    const response = await siyuanRequest('POST', body, allowed, async (path) => {
      paths.push(path);
      return Response.json({ code: 0, data: [] });
    });
    return response.json();
  };
  const update = { id: '20260101123456-abcdefg', dataType: 'markdown', data: 'test' };
  expect(await call('siyuan_update_block', update, false)).toHaveProperty('error');
  expect(await call('siyuan_update_block', { ...update, path: '/other' })).toHaveProperty('error');
  expect(await call('siyuan_read_block', { id: '../other' })).toHaveProperty('error');
  expect(paths).toEqual([]);
  await call('siyuan_update_block', update);
  await call('siyuan_read_block', { id: update.id });
  await call('siyuan_search', { query: 'fixture' });
  expect(paths).toEqual([
    '/api/block/updateBlock',
    '/api/block/getBlockKramdown',
    '/api/search/fullTextSearchBlock',
  ]);
});
