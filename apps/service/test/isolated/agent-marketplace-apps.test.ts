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
  matchesMarketplaceAppContext,
  publicAppEndpoint,
  resolveDeferredMarketplaceApp,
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
        ...(slug === 'github' ? { registryCredential: 'authorization' } : {}),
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
    if (slug === 'github') expect(credential).toMatchObject({ endpoint, header: 'authorization' });
    else expect(credential).toBeUndefined();
  }
  const sources = createAgentPluginStore(profilePath).mcpSources('workspace');
  expect(sources).toHaveLength(expectedApps.length);
  for (const [name, url] of expectedApps) {
    const source = sources.find((item) => item.name === name);
    expect(source).toMatchObject({ pluginId: installedByName.get(name), name, url });
    expect(source?.credentialHeader).toBe(name === 'github' ? 'authorization' : undefined);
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

test('Yuque pins the official stdio package without offering an unverified installation', () => {
  const entryId = 'kite-apps:yuque';
  const candidate = resolveDeferredMarketplaceApp(entryId, '0.2.0');
  expect(candidate.context.kind).toBe('npm');
  expect(candidate.mcp).toEqual([
    {
      name: 'yuque',
      transport: 'stdio',
      stdio: {
        command: 'npx',
        args: [
          '--yes',
          '--ignore-scripts',
          '--registry=https://registry.npmjs.org/',
          '--',
          'yuque-mcp@1.3.1',
        ],
        env: {},
      },
      registryPackageEnvironment: [{ name: 'YUQUE_TOKEN', secret: true }],
    },
  ]);
  expect(publicAppEndpoint(entryId)).toBeUndefined();
  expect(resolveMarketplaceApp(entryId).context.version).toBe('0.1.0');
  expect(() => resolveMarketplaceApp(entryId, '0.2.0')).toThrow('marketplace_entry_missing');
  expect(matchesMarketplaceAppContext(entryId, candidate.context)).toBeFalse();
  expect(appVersionForRevision(entryId, candidate.revision)).toBeUndefined();
  const legacy = resolveMarketplaceApp(entryId, '0.1.0');
  expect(matchesMarketplaceAppContext(entryId, legacy.context)).toBeTrue();
  expect(appVersionForRevision(entryId, legacy.revision)).toBe('0.1.0');
});

test('all seven app forms keep their installed identity and address policy across reopen', () => {
  const path = profile();
  const store = createAgentPluginStore(path);
  for (const slug of ['obsidian', 'memos', 'siyuan', 'joplin', 'zotero', 'yuque', 'tencent-docs']) {
    const entryId = 'kite-apps:' + slug;
    expect(resolveMarketplaceApp(entryId).context.version).toBe('0.1.0');
    const { context, revision } = resolveMarketplaceApp(entryId, '0.1.0');
    const installed = store.install({
      source: context.registryUrl,
      revision,
      files: new Map(),
      marketplace: { entryId, registry: context },
    });
    const reopened = createAgentPluginStore(path);
    const id = managedPluginMcpServerId(installed.id, slug);
    expect(reopened.list().some((row) => row.id === installed.id)).toBeTrue();
    expect(
      reopened.pluginAccountBinding(installed.id, id)?.connectionConfig?.address,
    ).toBeDefined();
    expect(
      reopened.mcpSources('workspace').find((row) => row.pluginId === installed.id)?.name,
    ).toBe(slug);
    reopened.remove(installed.id);
    expect(reopened.pluginAccountBinding(installed.id, id)).toBeUndefined();
  }
});
