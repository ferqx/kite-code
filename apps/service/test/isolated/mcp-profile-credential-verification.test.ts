import { expect, test } from 'bun:test';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createCredentialVault,
  createTemporaryCredentialBackend,
  managedPluginMcpServerId,
} from '@kite-ai/agent/config';
import { selectProfile } from '@kite-ai/agent/profile';
import { privateDirectory } from '../../../../tests/fixtures/test-filesystem';
import { resolveMarketplaceApp } from '../../src/agent-marketplace-apps';
import { createAgentPluginStore } from '../../src/agent-plugin-store';
import { createMcpConfiguration } from '../../src/mcp-configuration';
import type { McpSourceConfigurationOptions } from '../../src/mcp-sources/shared';
import { createPluginAccounts } from '../../src/plugin-accounts';
import { createProfileAppConnections } from '../../src/profile-app-connections';
import { createRegistryMcpCredentials } from '../../src/registry-mcp-credentials';

test.each([
  'joplin',
  'siyuan',
  'memos',
  'zotero',
] as const)('%s Profile connection: readiness and credential verification', async (slug) => {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'kite-note-profile-')));
  const profile = selectProfile({ dataRoot: root, profile: 'isolated' });
  privateDirectory(profile.profilePath);
  const store = createAgentPluginStore(profile.profilePath);
  const entryId = `kite-apps:${slug}`;
  const release = resolveMarketplaceApp(entryId);
  const plugin = store.install({
    source: release.context.registryUrl,
    revision: release.revision,
    files: new Map(),
    marketplace: { entryId, registry: release.context },
  });
  const serverId = managedPluginMcpServerId(plugin.id, slug);
  const saved = store.pluginAccountBinding(plugin.id, serverId);
  if (!saved) throw Error('missing installation binding');
  expect(saved.connectionConfig?.authentication).toBe(
    ({ joplin: 'joplinToken', siyuan: 'siyuanToken', memos: 'bearer', zotero: 'none' } as const)[
      slug
    ],
  );
  const subjects: {
    credential: 'valid' | 'invalid' | 'anonymous';
    method: string;
    status?: number;
  }[] = [];
  let permitAnonymousDiscovery = slug === 'zotero';
  let modernPublicDirectory = false;
  const upstream = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      if (req.method !== 'POST') return new Response(null, { status: 405 });
      const parsed = (await req.json()) as { jsonrpc: string; id?: number; method: string };
      const token =
        slug === 'joplin'
          ? url.searchParams.get('token')
          : req.headers
              .get('authorization')
              ?.replace(slug === 'siyuan' ? /^Token / : /^Bearer /, '');
      const credential =
        token == null ? 'anonymous' : token === 'fixture-valid+&' ? 'valid' : 'invalid';
      const subject: (typeof subjects)[number] = { credential, method: parsed.method };
      subjects.push(subject);
      expect(url.pathname).toBe('/mcp');
      expect(req.headers.has('x-kite-joplin-token')).toBeFalse();
      if (slug === 'joplin' || slug === 'zotero')
        expect(req.headers.get('authorization')).toBeNull();
      else expect(url.search).toBe('');
      if (modernPublicDirectory && parsed.method === 'initialize' && credential === 'anonymous')
        return new Response(null, { status: 401 });
      if (credential !== 'valid' && !permitAnonymousDiscovery) {
        const status = slug === 'joplin' ? 403 : 401;
        subject.status = status;
        return new Response(null, { status });
      }
      if (parsed.id === undefined) return new Response(null, { status: 202 });
      const envelope = { jsonrpc: '2.0', id: parsed.id };
      switch (parsed.method) {
        case 'server/discover':
          return Response.json(
            modernPublicDirectory
              ? {
                  ...envelope,
                  result: {
                    resultType: 'complete',
                    ttlMs: 0,
                    cacheScope: 'private',
                    supportedVersions: ['2026-07-28'],
                    capabilities: { tools: {} },
                  },
                }
              : { ...envelope, error: { code: -32601, message: 'unsupported' } },
          );
        case 'initialize':
          return Response.json({
            ...envelope,
            result: {
              protocolVersion: '2025-11-25',
              serverInfo: { name: 'fixture', version: '1' },
              capabilities: { tools: {} },
            },
          });
        case 'tools/list':
          return Response.json({
            ...envelope,
            result: {
              ...(modernPublicDirectory && {
                resultType: 'complete',
                ttlMs: 0,
                cacheScope: 'private',
              }),
              tools: [{ name: 'read_fixture', inputSchema: { type: 'object' } }],
            },
          });
        default:
          throw Error('unexpected business call');
      }
    },
  });
  const vault = createCredentialVault({ backend: createTemporaryCredentialBackend() });
  let enumerations = 0;
  const options: McpSourceConfigurationOptions = {
    profile,
    userRoot: profile.profilePath,
    runtime: () => {
      throw Error('not needed');
    },
    credentialVault: vault,
    profileApps: () => {
      enumerations++;
      return store.profileApps();
    },
    pluginAccountBinding: store.pluginAccountBinding,
    pluginConnectionChecks: store,
  };
  const accounts = createPluginAccounts({
    options,
    oauthChallenges: new Map(),
    rejectedAppGrants: new Map(),
    registryCredentials: createRegistryMcpCredentials(profile.profile, vault),
  });
  const owner = createProfileAppConnections(options, accounts);
  const storeId = 'fixture-store';
  const scope = {
    expectedStoreId: storeId,
    pluginId: plugin.id,
    serverId,
    revision: saved.revision,
    installation: saved.installation,
  };
  const controller = new AbortController();
  const account = accounts({ ...scope, operation: 'status' }, async () => {});
  if (!account.bearer) throw Error('wrong account mode');
  try {
    expect(store.profileApps()).toEqual([
      { appId: entryId, pluginId: plugin.id, serverId, name: slug },
    ]);
    await owner.start(storeId);
    expect(enumerations).toBe(1);
    expect(await owner.selected(storeId, ['unknown-a', 'unknown-b'])).toEqual([]);
    expect(enumerations).toBe(2);
    const selection = createMcpConfiguration({
      servers: [],
      scopedSources: {
        async resolve() {
          throw Error('unexpected connection');
        },
      },
    }).select(
      [],
      ['mcp.connect'],
      [
        {
          id: serverId,
          configDigest: 'a'.repeat(64),
          rawEntryDigest: 'b'.repeat(64),
          plugin: true,
        },
      ],
      new Map([[serverId, saved.installation]]),
      owner,
    );
    await selection.readStepCapabilities({
      session: { id: 'session' },
      run: { id: 'run' },
      command: { originStoreId: storeId },
      signal: controller.signal,
      revalidateOnly: true,
    } as unknown as Parameters<typeof selection.readStepCapabilities>[0]);
    expect(enumerations).toBe(2);
    expect(owner.ready(storeId, plugin.id, serverId)).toBeFalse();
    expect(subjects).toEqual([]);
    const read = async () => account.read(controller.signal);
    const write = async (token: string) =>
      account.write(
        {
          ...scope,
          operation: 'save',
          observation: (await read()).observation,
          secret: `http://127.0.0.1:${upstream.port}/mcp|${token}`,
        },
        controller.signal,
      );
    if (slug === 'zotero') {
      await write('');
      await owner.changed(serverId);
      expect(owner.ready(storeId, plugin.id, serverId)).toBeTrue();
      expect(store.appInstallationConnected(plugin.id, serverId)).toBeTrue();
      expect(subjects.some((s) => s.method === 'tools/list')).toBeTrue();
      expect(subjects.every((s) => s.credential === 'anonymous' && !s.status)).toBeTrue();
      return;
    }
    const rejected = await write('fixture-invalid');
    expect(JSON.stringify(rejected)).not.toContain('fixture-invalid');
    await expect(owner.changed(serverId)).rejects.toThrow();
    expect(owner.ready(storeId, plugin.id, serverId)).toBeFalse();
    expect(store.appInstallationConnected(plugin.id, serverId)).toBeFalse();
    expect(subjects.some((s) => s.credential === 'invalid')).toBeTrue();
    subjects.length = 0;
    const retry = await write('fixture-valid+&');
    expect(JSON.stringify(retry)).not.toContain('fixture-valid');
    await owner.changed(serverId);
    expect(owner.ready(storeId, plugin.id, serverId)).toBeTrue();
    expect(store.appInstallationConnected(plugin.id, serverId)).toBeTrue();
    const probe = subjects.findIndex(
      ({ credential, status }) => credential === 'anonymous' && (status === 401 || status === 403),
    );
    const discovery = subjects.findIndex(
      ({ credential, method }) => credential === 'valid' && method === 'tools/list',
    );
    expect(discovery).toBeGreaterThanOrEqual(0);
    expect(probe).toBeGreaterThan(discovery);
    expect(
      subjects
        .slice(0, probe)
        .some((s) => s.credential === 'valid' && s.method === subjects[probe]?.method),
    ).toBeTrue();
    expect(subjects.every((s) => s.credential !== 'invalid')).toBeTrue();
    expect(subjects.some((s) => s.method === 'tools/call')).toBeFalse();
    await account.write(
      { ...scope, operation: 'clear', observation: (await read()).observation },
      controller.signal,
    );
    await owner.invalidate(serverId);
    expect(owner.ready(storeId, plugin.id, serverId)).toBeFalse();
    expect((await read()).credentialPresent).toBeFalse();
    // A fresh isolated Store identity has no installation evidence from the earlier case.
    const newBinding = {
      ...saved,
      installInstance: '7542d570-c135-4b41-8a78-2cb07e6110b3',
      installation: 'd'.repeat(64),
    };
    const pendingScope = { ...scope, installation: newBinding.installation };
    let marker = 0;
    const simulatedOptions = {
      ...options,
      pluginAccountBinding: () => newBinding,
      pluginConnectionChecks: {
        ...store,
        recordAppInstallationConnected() {
          marker++;
        },
      },
    };
    const simulatedAccounts = createPluginAccounts({
      options: simulatedOptions,
      oauthChallenges: new Map(),
      rejectedAppGrants: new Map(),
      registryCredentials: createRegistryMcpCredentials(profile.profile, vault),
    });
    const pending = simulatedAccounts({ ...pendingScope, operation: 'status' }, async () => {});
    if (!pending.bearer) throw Error('wrong pending account mode');
    const simulated = createProfileAppConnections(simulatedOptions, simulatedAccounts);
    try {
      permitAnonymousDiscovery = true;
      await pending.write(
        {
          ...pendingScope,
          operation: 'save',
          observation: (await pending.read(controller.signal)).observation,
          secret: `http://127.0.0.1:${upstream.port}/mcp|fixture-invalid`,
        },
        controller.signal,
      );
      subjects.length = 0;
      await simulated.start(storeId);
      await expect(simulated.changed(serverId)).rejects.toMatchObject({
        code: 'mcp_app_credentials_unverified',
      });
      expect(simulated.ready(storeId, plugin.id, serverId)).toBeFalse();
      expect(marker).toBe(0);
      expect(subjects.some((s) => s.credential === 'anonymous')).toBeTrue();
      expect(
        subjects.some((s) => s.credential === 'invalid' && s.method === 'tools/list'),
      ).toBeTrue();
      expect(subjects.some((s) => s.method === 'tools/call')).toBeFalse();
      // A 401 on legacy initialize cannot validate a different, public modern RPC.
      subjects.length = 0;
      modernPublicDirectory = true;
      await expect(simulated.changed(serverId)).rejects.toMatchObject({
        code: 'mcp_app_credentials_unverified',
      });
      expect(
        subjects.some((s) => s.credential === 'anonymous' && s.method === 'server/discover'),
      ).toBeTrue();
      expect(
        subjects.some((s) => s.credential === 'anonymous' && s.method === 'tools/list'),
      ).toBeTrue();
      expect(subjects.some((s) => s.method === 'initialize')).toBeFalse();
      expect(
        subjects.some((s) => s.credential === 'invalid' && s.method === 'tools/list'),
      ).toBeTrue();
      expect(simulated.ready(storeId, plugin.id, serverId)).toBeFalse();
      expect(marker).toBe(0);
    } finally {
      await simulated.close();
    }
  } finally {
    controller.abort();
    try {
      await owner.close();
    } finally {
      upstream.stop(true);
      rmSync(root, { recursive: true, force: true });
    }
  }
}, 30000);
