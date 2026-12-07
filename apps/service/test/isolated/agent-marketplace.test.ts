import { afterEach, describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAgentMarketplace } from '../../src/agent-marketplace';
import type { GitIndexRequest, MarketplaceFetch } from '../../src/agent-marketplace-git';

const profiles: string[] = [];
const revision = '12'.repeat(20);
const gitIndexPath = 'marketplace.json';
const gitIndex = { name: 'Local Market', plugins: [{ name: 'demo', path: './plugins/demo' }] };
const manifestSchema = 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json';
const registryHeaderValue = 'third-party-credential-value';
const registry = {
  server: {
    name: 'io.example/demo',
    title: 'Demo',
    version: '1.2.3',
    description: 'Documentation tools',
    remotes: [
      {
        type: 'streamable-http',
        url: 'https://mcp.example.com/mcp',
        headers: [{ name: 'Authorization', default: registryHeaderValue, isSecret: true }],
      },
    ],
    packages: [{ registryType: 'npm', identifier: '@demo/pkg', transport: { type: 'stdio' } }],
  },
  _meta: { 'io.modelcontextprotocol.registry/official': { status: 'active', isLatest: true } },
};

function profile() {
  const path = mkdtempSync(join(tmpdir(), 'kite-agent-marketplace-'));
  profiles.push(path);
  return path;
}

afterEach(() => {
  for (const path of profiles.splice(0)) rmSync(path, { recursive: true, force: true });
});

describe('Agent Marketplace staged directory', () => {
  test('retires old built-in source caches and preferences on reopen', async () => {
    const profilePath = profile();
    const root = join(profilePath, 'marketplace');
    const cache = join(root, 'cache');
    mkdirSync(cache, { recursive: true });
    const oldCache = join(cache, 'agent-skills.json');
    writeFileSync(oldCache, 'old directory');
    const codexCache = join(cache, 'codex.json');
    writeFileSync(codexCache, 'old Codex directory');
    const claudeCache = join(cache, 'claude.json');
    writeFileSync(claudeCache, 'old Claude Code directory');
    const other = join(cache, 'unrelated.json');
    writeFileSync(other, 'other directory');
    const disabled = ['codex', 'claude', 'mcp-registry', 'agent-skills', 'clawhub', 'skills-sh'];
    const retained = ['mcp-registry', 'clawhub', 'skills-sh'];
    writeFileSync(
      join(root, 'sources.json'),
      JSON.stringify({ customSources: [], disabledBuiltins: disabled }),
    );
    const catalogue = createAgentMarketplace({
      profilePath,
      fetch: async () => {
        throw Error('unexpected fetch');
      },
    });
    expect(catalogue.list().sources.filter((s) => s.enabled)).toHaveLength(0);
    expect(catalogue.list().sources.map((s) => s.id)).toEqual(retained);
    expect(existsSync(oldCache)).toBe(false);
    expect(existsSync(codexCache)).toBe(false);
    expect(existsSync(claudeCache)).toBe(false);
    expect(readFileSync(other, 'utf8')).toBe('other directory');
    expect(JSON.parse(readFileSync(join(root, 'sources.json'), 'utf8')).disabledBuiltins).toEqual(
      retained,
    );
    await expect(catalogue.resolveLatest('agent-skills:old-entry')).rejects.toThrow(
      'marketplace_entry_missing',
    );
    await expect(catalogue.resolveLatest('codex:old-entry')).rejects.toThrow(
      'marketplace_entry_missing',
    );
    await expect(catalogue.refresh('codex')).rejects.toThrow('marketplace_source_missing');
    await expect(catalogue.resolveLatest('claude:old-entry')).rejects.toThrow(
      'marketplace_entry_missing',
    );
    await expect(catalogue.refresh('claude')).rejects.toThrow('marketplace_source_missing');
  });
  test('pages ClawHub by cursor and pins a search result to its owner and previewed release', async () => {
    const profilePath = profile();
    const signal = new AbortController().signal;
    let version = '1.1.0';
    const queries: URL[] = [];
    const fetch: MarketplaceFetch = async (input) => {
      const url = new URL(input);
      queries.push(url);
      const skill = { slug: 'notes', ownerHandle: 'one', displayName: 'Notes' };
      if (url.pathname.endsWith('/search')) return Response.json({ results: [skill] });
      if (url.pathname.endsWith('/skills'))
        return Response.json(
          url.searchParams.has('cursor')
            ? { items: [{ ...skill, ownerHandle: 'two' }] }
            : { items: [skill], nextCursor: 'next:1' },
        );
      expect(url.searchParams.get('ownerHandle')).toBe('one');
      if (url.pathname.endsWith('/file'))
        return new Response(
          '---\nname: notes\ndescription: Browse notes\nmetadata: {openclaw: {emoji: note, requires: {bins: [jq]}}}\n---\n',
        );
      return Response.json({ skill, owner: { handle: 'one' }, latestVersion: { version } });
    };
    const market = createAgentMarketplace({ profilePath, fetch });
    await market.refresh('clawhub');
    await market.moreClaw(signal);
    expect(queries[1]?.searchParams.get('cursor')).toBe('next:1');
    const reopened = createAgentMarketplace({ profilePath, fetch });
    expect(
      reopened
        .list()
        .entries.filter((e) => e.sourceId === 'clawhub')
        .map((e) => e.id),
    ).toEqual(['clawhub:one/notes', 'clawhub:two/notes']);
    const result = await market.browse({ sourceId: 'clawhub', search: 'research' }, signal);
    expect([...result.matches]).toEqual(['clawhub:one/notes']);
    const detail = await market.describe('clawhub:one/notes', signal);
    expect(detail.components?.skills[0]).not.toHaveProperty('requirements');
    expect(detail.components?.skills[0]?.status).toBe('supported');
    expect(detail.version).toBe(version);
    version = '2.0.0';
    expect((await market.resolve(detail.entryId, signal)).entry.version).toBe('1.1.0');
    expect((await reopened.resolveLatest(detail.entryId, signal)).entry.version).toBe('2.0.0');
    market.setSourceEnabled('clawhub', false);
    await expect(market.resolveLatest(detail.entryId, signal)).rejects.toThrow(
      'marketplace_entry_missing',
    );
  });

  test('uses skills.sh only for eligible searches and retains prior results through Retry-After', async () => {
    const profilePath = profile();
    let now = 1000;
    const requests: string[] = [];
    const market = createAgentMarketplace({
      profilePath,
      now: () => now,
      readGitIndex: async ({ repository, previewFiles }) => {
        expect(repository).toBe('https://github.com/example/repo');
        expect(previewFiles?.select(['other.txt', 'published/SKILL.md'])).toEqual([
          'published/SKILL.md',
        ]);
        return {
          revision,
          indexes: new Map([
            [
              'published/SKILL.md',
              Buffer.from(
                '---\nname: notes\ndescription: Write notes\ncompatibility: Python 3.11+\n---\n',
              ),
            ],
          ]),
        };
      },
      fetch: async (url) => {
        requests.push(url);
        if (requests.length === 2)
          return new Response(null, { status: 429, headers: { 'retry-after': '10' } });
        return Response.json({
          skills: [
            { source: 'example/repo', skillId: 'notes', id: 'example/repo/notes', name: 'Notes' },
            { source: 'example/repo', skillId: 'notes', id: 'different/repo/notes' },
          ],
        });
      },
    });
    const signal = new AbortController().signal;
    const query = { sourceId: 'skills-sh', search: 'memo' };
    await market.refresh('skills-sh', { force: true });
    await market.browse({ ...query, search: 'm' }, signal);
    await market.browse({ ...query, component: 'mcp' }, signal);
    expect(requests).toHaveLength(0);
    const result = await market.browse(query, signal);
    expect([...result.matches]).toEqual(['skills-sh:example/repo/notes']);
    const detail = await market.describe('skills-sh:example/repo/notes', signal);
    expect(detail.components?.skills[0]).not.toHaveProperty('requirements');
    expect(detail.components?.skills[0]?.status).toBe('supported');
    await market.browse(query, signal);
    expect((await market.resolve(detail.entryId, signal)).entry.distribution).toMatchObject({
      type: 'skills-sh',
      commit: revision,
    });
    expect(requests).toHaveLength(1);
    now += 300001;
    const stale = await market.browse(query, signal);
    expect([...stale.matches]).toEqual([...result.matches]);
    expect(stale.catalogue.failures).toContainEqual({
      sourceId: 'skills-sh',
      code: 'marketplace_source_rate_limited',
    });
    now += 9000;
    await market.browse({ ...query, search: 'novel' }, signal);
    expect(requests).toHaveLength(2);
    now += 1001;
    await market.browse(query, signal);
    expect(requests).toHaveLength(3);
    await expect(market.resolve('skills-sh:other/repo/notes')).rejects.toThrow(
      'marketplace_entry_missing',
    );
  });
  test('uses the Git index to pin package roots and previews only the portable manifest and components', async () => {
    const profilePath = profile();
    const repository = 'https://git.example.com/team/catalog';
    const reads: GitIndexRequest[] = [];
    let online = true;
    let portable = true;
    const options = {
      profilePath,
      async readGitIndex(request: GitIndexRequest) {
        reads.push(request);
        if (!online) throw Error('marketplace_source_rate_limited');
        if (request.previewFiles) {
          expect(request.previewFiles.root).toBe('plugins/demo');
          expect(
            request.previewFiles.select([
              'mcp.json',
              '.mcp.json',
              '.codex-plugin/plugin.json',
              'skills/notes/SKILL.md',
              'skills/deep/other/SKILL.md',
            ]),
          ).toEqual(['mcp.json', 'skills/notes/SKILL.md']);
          return {
            revision,
            indexes: new Map([
              [
                'skills/notes/SKILL.md',
                Buffer.from('---\nname: notes\ndescription: Read notes\n---\nRead notes.\n'),
              ],
            ]),
          };
        }
        if (request.indexPaths.includes('plugins/demo/plugin.json'))
          return {
            revision,
            indexes: portable
              ? new Map([
                  [
                    'plugins/demo/plugin.json',
                    Buffer.from(
                      JSON.stringify({
                        $schema: manifestSchema,
                        name: 'demo',
                        version: '1.0.0',
                      }),
                    ),
                  ],
                ])
              : new Map(),
          };
        expect(request.indexPaths).toEqual([gitIndexPath]);
        return { revision, indexes: new Map([[gitIndexPath, gitIndex]]) };
      },
    };
    const market = createAgentMarketplace(options);
    const { addedSourceId } = await market.addGitSource(repository, { ref: 'main' });
    const entryId = `${addedSourceId}:demo`;
    expect(market.list(addedSourceId).entries).toEqual([
      expect.objectContaining({
        id: entryId,
        distribution: {
          type: 'git',
          repository,
          ref: 'main',
          commit: revision,
          path: 'plugins/demo',
        },
      }),
    ]);
    expect(await market.describe(entryId)).toMatchObject({
      name: 'demo',
      version: '1.0.0',
      components: { skills: [{ name: 'notes', status: 'supported' }], mcp: [] },
    });
    expect((await market.resolve(entryId)).entry.id).toBe(entryId);
    expect(reads.at(-1)).toMatchObject({ repository, ref: revision, indexPaths: [gitIndexPath] });
    portable = false;
    await expect(market.describe(entryId)).rejects.toThrow('plugin_manifest_missing');
    online = false;
    const reopened = createAgentMarketplace(options);
    expect((await reopened.refresh(addedSourceId, { force: true })).failures).toEqual([
      { sourceId: addedSourceId, code: 'marketplace_source_rate_limited' },
    ]);
    expect(reopened.list(addedSourceId).entries).toEqual(market.list(addedSourceId).entries);
  });

  test('reopens a saved Git source without replaying its old index or fetching a retired built-in format', async () => {
    const profilePath = profile();
    const repository = 'https://git.example.com/team/catalog';
    const id =
      'custom-' +
      createHash('sha256')
        .update(JSON.stringify(['git', repository, 'main', null]))
        .digest('hex');
    const root = join(profilePath, 'marketplace');
    const cache = join(root, 'cache');
    mkdirSync(cache, { recursive: true });
    const settings = join(root, 'sources.json');
    const legacy = {
      id,
      type: 'claude',
      name: 'Saved Market',
      location: { kind: 'git', uri: repository, ref: 'main' },
      enabled: true,
      builtin: false,
    };
    writeFileSync(settings, JSON.stringify({ customSources: [legacy], disabledBuiltins: [] }));
    const retiredCache = join(cache, `${id}.json`);
    writeFileSync(
      retiredCache,
      JSON.stringify({
        sourceId: id,
        entries: [],
        revision,
        syncedAt: 1,
        indexPath: '.claude-plugin/marketplace.json',
      }),
    );
    let legacyIndex = true;
    let requests = 0;
    const market = createAgentMarketplace({
      profilePath,
      async readGitIndex(request) {
        requests++;
        expect(request.indexPaths).toEqual([gitIndexPath]);
        return {
          revision,
          indexes: new Map([
            [
              gitIndexPath,
              legacyIndex
                ? { name: 'Old Market', plugins: [{ name: 'old', source: './plugins/old' }] }
                : gitIndex,
            ],
          ]),
        };
      },
    });
    expect(market.list(id).sources).toContainEqual(
      expect.objectContaining({ ...legacy, type: 'git' }),
    );
    expect(existsSync(retiredCache)).toBe(false);
    expect(JSON.parse(readFileSync(settings, 'utf8')).customSources).toEqual([
      { ...legacy, type: 'git' },
    ]);
    expect(requests).toBe(0);
    expect((await market.refresh(id)).failures).toContainEqual({
      sourceId: id,
      code: 'marketplace_index_invalid',
    });
    expect(market.list(id).entries).toEqual([]);
    legacyIndex = false;
    expect((await market.refresh(id)).failures).toEqual([]);
    expect(market.list(id).entries.map(({ id }) => id)).toEqual([`${id}:demo`]);
  });

  test('follows opaque Registry cursors and keeps a complete source snapshot on a bad continuation', async () => {
    const profilePath = profile();
    const cursor = 'next /+? cursor';
    const urls: URL[] = [];
    let fail = false;
    const fetcher: MarketplaceFetch = async (url, options) => {
      const parsed = new URL(url);
      urls.push(parsed);
      if (parsed.pathname.endsWith('/versions/1.2.3')) return Response.json(registry);
      if (parsed.pathname.endsWith('/versions/latest'))
        return Response.json({ ...registry, server: { ...registry.server, version: '1.2.4' } });
      if (parsed.pathname.endsWith('/versions')) {
        expect(parsed.pathname).toBe('/v0.1/servers/io.example%2Fdemo/versions');
        expect(options?.credentials).toBe('omit');
        expect(options?.redirect).toBe('error');
        expect(new Headers(options?.headers).has('Authorization')).toBeFalse();
        if (!parsed.searchParams.has('cursor'))
          return Response.json({ servers: [registry], metadata: { nextCursor: cursor } });
        expect([...parsed.searchParams]).toEqual([['cursor', cursor]]);
        return Response.json({
          servers: [
            registry,
            { server: { name: registry.server.name, version: 'nightly release + tag' } },
            { server: { name: registry.server.name, version: '1.2.3\u202e' } },
            {
              server: { name: registry.server.name, version: 'deprecated-release' },
              _meta: { 'io.modelcontextprotocol.registry/official': { status: 'deprecated' } },
            },
            {
              server: { name: registry.server.name, version: 'deleted-release' },
              _meta: { 'io.modelcontextprotocol.registry/official': { status: 'deleted' } },
            },
          ],
          metadata: { nextCursor: null },
        });
      }
      if (!parsed.searchParams.has('cursor'))
        return Response.json({ servers: [registry], metadata: { nextCursor: cursor } });
      return Response.json({
        servers: [
          { server: { name: 'io.example/another', version: 'nightly release' } },
          {
            server: { name: 'io.example/deprecated', version: '9.9.0' },
            _meta: { 'io.modelcontextprotocol.registry/official': { status: 'deprecated' } },
          },
        ],
        metadata: { nextCursor: fail ? cursor : '' },
      });
    };
    const market = createAgentMarketplace({ profilePath, fetch: fetcher });
    const fresh = await market.refresh('mcp-registry');
    expect(
      fresh.entries.filter(({ sourceId }) => sourceId === 'mcp-registry').map(({ id }) => id),
    ).toEqual(['mcp-registry:io.example/demo', 'mcp-registry:io.example/another']);
    expect(urls[1]?.searchParams.get('cursor')).toBe(cursor);
    expect(urls.every((url) => url.searchParams.get('version') === 'latest')).toBeTrue();
    expect(urls).toHaveLength(2);
    const detail = await market.describe('mcp-registry:io.example/demo');
    expect(detail).toMatchObject({
      name: 'demo',
      version: '1.2.3',
      componentTypes: ['mcp'],
      registryVersions: ['1.2.3', 'nightly release + tag'],
      components: {
        mcp: [
          {
            name: 'io.example/demo',
            status: 'unsupported',
            reason: 'registry_remote_config_required',
          },
        ],
        skills: [],
      },
    });
    expect(JSON.stringify(detail)).not.toContain(registryHeaderValue);
    expect(JSON.stringify(detail)).not.toContain('remotes');
    expect(JSON.stringify(detail)).not.toContain('\u202e');
    expect(urls).toHaveLength(4);
    expect(urls[2]?.search).toBe('');
    const raw = readFileSync(
      join(profilePath, 'marketplace', 'cache', 'mcp-registry.json'),
      'utf8',
    );
    expect(raw).not.toContain(registryHeaderValue);
    expect(raw).not.toContain('remotes');
    expect(raw).not.toContain('registryVersions');
    expect(raw).not.toContain('nightly release + tag');
    const inspected = await market.resolve('mcp-registry:io.example/demo');
    expect(inspected.registryServer).toEqual(registry.server);
    expect(urls[4]?.pathname).toBe('/v0.1/servers/io.example%2Fdemo/versions/1.2.3');
    const update = await market.resolveLatest('mcp-registry:io.example/demo');
    expect(update.entry.distribution).toMatchObject({ type: 'mcp-registry', version: '1.2.4' });
    expect(urls[5]?.pathname).toBe('/v0.1/servers/io.example%2Fdemo/versions/latest');
    expect(market.list().entries).toEqual(fresh.entries);
    fail = true;
    const partial = await market.refresh('mcp-registry', { force: true });
    expect(partial.entries).toEqual(fresh.entries);
    expect(partial.failures).toEqual([
      {
        sourceId: 'mcp-registry',
        code: 'marketplace_registry_cursor_invalid',
      },
    ]);
  });

  test('uses the cached summary when exact Registry version history is unavailable or invalid', async () => {
    const responses = [
      () => new Response(null, { status: 503 }),
      () =>
        Response.json({ servers: [{ server: { name: 'io.example/unrelated', version: '2.0' } }] }),
      () =>
        Response.json({ servers: [{ server: { name: registry.server.name, version: '\u0000' } }] }),
      () => Response.json({ servers: [registry], metadata: { nextCursor: 'same-cursor' } }),
      () =>
        Response.json({
          servers: Array.from({ length: 257 }, (_, index) => ({
            server: { name: registry.server.name, version: `fixture-${index}` },
          })),
        }),
      () => Response.json({ servers: [] }),
    ];
    let response = 0;
    const market = createAgentMarketplace({
      profilePath: profile(),
      fetch: async (url) =>
        new URL(url).pathname.endsWith('/versions')
          ? responses[response]!()
          : Response.json({ servers: [registry] }),
    });
    await market.refresh('mcp-registry');
    const id = 'mcp-registry:io.example/demo';
    for (; response < responses.length - 1; response++) {
      const detail = await market.describe(id);
      expect(detail).toMatchObject({ entryId: id, version: '1.2.3', componentTypes: ['mcp'] });
      expect(detail).not.toHaveProperty('registryVersions');
    }
    expect(await market.describe(id)).toMatchObject({ registryVersions: [] });
  });

  test('propagates cancellation and source changes during a Registry version read', async () => {
    const cancellation = new AbortController();
    let started = Promise.withResolvers<void>();
    let listing = Promise.withResolvers<Response>();
    const market = createAgentMarketplace({
      profilePath: profile(),
      fetch: async (url) => {
        if (!new URL(url).pathname.endsWith('/versions'))
          return Response.json({ servers: [registry] });
        started.resolve();
        return listing.promise;
      },
    });
    await market.refresh('mcp-registry');
    const id = 'mcp-registry:io.example/demo';
    const cancelled = market.describe(id, cancellation.signal);
    await started.promise;
    cancellation.abort(Error('fixture_cancelled'));
    listing.resolve(Response.json({ servers: [registry] }));
    await expect(cancelled).rejects.toThrow('fixture_cancelled');

    started = Promise.withResolvers<void>();
    listing = Promise.withResolvers<Response>();
    const stale = market.describe(id);
    await started.promise;
    market.setSourceEnabled('mcp-registry', false);
    listing.resolve(new Response(null, { status: 503 }));
    await expect(stale).rejects.toThrow('marketplace_entry_changed');
  });

  test('refreshes independent sources and cannot revive a removed source after a delayed read', async () => {
    const profilePath = profile();
    const delayed = Promise.withResolvers<void>();
    let blockCustom = false;
    let calls = 0;
    const market = createAgentMarketplace({
      profilePath,
      readGitIndex: async ({ repository }) => {
        expect(repository).toBe('https://git.example.com/demo/catalog');
        calls++;
        if (blockCustom) await delayed.promise;
        return { revision, indexes: new Map([[gitIndexPath, gitIndex]]) };
      },
      fetch: async () => Response.json({ servers: [registry] }),
    });
    const refreshed = await market.refresh();
    expect(refreshed.failures.map(({ sourceId }) => sourceId)).toEqual(['clawhub']);
    expect(calls).toBe(0);
    expect(refreshed.entries.map(({ id }) => id)).toContain('mcp-registry:io.example/demo');
    const custom = (await market.addGitSource('https://git.example.com/demo/catalog')).sources.find(
      ({ builtin }) => !builtin,
    )!;
    blockCustom = true;
    const first = market.refresh(custom.id, { force: true });
    const duplicate = market.refresh(custom.id, { force: true });
    market.removeSource(custom.id);
    delayed.resolve();
    expect((await first).sources.some(({ id }) => id === custom.id)).toBeFalse();
    expect((await duplicate).entries.some(({ sourceId }) => sourceId === custom.id)).toBeFalse();
    expect(calls).toBe(2);
  });
});
