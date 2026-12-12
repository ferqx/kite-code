import { expect, test } from 'bun:test';
import clineSnapshot from '../src/marketplace/cline-catalog.json';
import snapshot from '../src/marketplace/github-curated.json';
import { clineCatalogEntries, readClineCatalog } from '../src/native-cline-catalog';
import {
  buildNativeMarketCatalog,
  nativeMarketCatalog,
  nativeMarketCatalogEntry,
} from '../src/native-market-catalog';
import { mcpCatalogueSetup } from '../src/native-mcp-catalogue-setup';
import { nativeMcpMarketPicks } from '../src/native-mcp-market-picks';

test('ships the confirmed high-star catalog and retains the source-only plugin packages', () => {
  expect(clineSnapshot.entries.every((entry) => entry.type === 'plugin')).toBeTrue();
  expect(clineCatalogEntries).toHaveLength(clineSnapshot.entries.length);
  expect(clineCatalogEntries.every((entry) => entry.kind === 'plugin' && !entry.action)).toBeTrue();
  expect(snapshot.entries).toHaveLength(89);
  expect(nativeMcpMarketPicks).toEqual([]);
  const recommendations = nativeMarketCatalog.filter((entry) => entry.kind !== 'plugin');
  expect(recommendations.filter((entry) => entry.kind === 'mcp')).toHaveLength(33);
  expect(recommendations.filter((entry) => entry.kind === 'skill')).toHaveLength(56);
  expect(new Set(recommendations.map((entry) => entry.work)).size).toBe(9);
  expect(recommendations.every((entry) => (entry.stars?.count ?? 0) > 5_000)).toBeTrue();
  const stars = recommendations.map((entry) => entry.stars!.count);
  expect(stars).toEqual([...stars].sort((left, right) => right - left));
  expect(new Set(recommendations.map((entry) => entry.source.url)).size).toBe(89);
  expect(recommendations.filter((entry) => entry.action?.kind === 'http')).toHaveLength(8);
  expect(recommendations.filter((entry) => entry.action?.kind === 'skill')).toHaveLength(47);
  expect(nativeMarketCatalog.filter((entry) => entry.kind === 'plugin')).toEqual(
    clineCatalogEntries,
  );
  expect(new Set(nativeMarketCatalog.map((entry) => entry.id)).size).toBe(
    nativeMarketCatalog.length,
  );
  expect(nativeMarketCatalogEntry('cline:plugin:web-search')?.source.url).toStartWith('https://');
  expect(nativeMarketCatalogEntry('github:skill:claim-chart')?.legal).toMatchObject({
    section: '案件',
    topic: '民事案件',
    jurisdictions: ['美国'],
  });
  expect(nativeMarketCatalogEntry('github:mcp:trendradar')?.source.url).toEndWith(
    '#-mcp-%E5%AE%A2%E6%88%B7%E7%AB%AF',
  );
  expect(nativeMarketCatalogEntry('github:skill:ui-ux-pro-max')).toBeUndefined();
  expect(nativeMarketCatalogEntry('github:skill:diagram-design')).toBeUndefined();
  const creativeSkills = [
    ['baoyu-infographic', 'JimLiu/baoyu-skills'],
    ['infographic-creator', 'antvis/Infographic'],
    ['excalidraw-diagram', 'coleam00/excalidraw-diagram-skill'],
  ];
  for (const [skillId, source] of creativeSkills) {
    expect(nativeMarketCatalogEntry(`github:skill:${skillId}`)).toMatchObject({
      kind: 'skill',
      work: 'design',
      action: { kind: 'skill', selection: { source, skillId } },
    });
  }
});

test('MCP recommendations use fixed hosted addresses or complete local launch settings', () => {
  for (const [slug, url] of [
    ['baserow', 'https://api.baserow.io/mcp'],
    ['activepieces', 'https://cloud.activepieces.com/mcp'],
    ['nocodb', 'https://app.nocodb.com/mcp'],
    ['firecrawl-mcp-server', 'https://mcp.firecrawl.dev/v2/mcp'],
  ] as const) {
    const item = nativeMarketCatalogEntry(`github:mcp:${slug}`)!;
    expect(item.action).toEqual({ kind: 'http', name: slug, url });
    expect(mcpCatalogueSetup(item)).toEqual({
      kind: 'add',
      name: slug,
      entry: { type: 'http', url },
    });
  }
  for (const slug of [
    'dify',
    'payload',
    'coroot',
    'aspire',
    'n8n',
    'twenty',
    'superset',
    'metabase',
    'datahub',
  ]) {
    expect(nativeMarketCatalogEntry(`github:mcp:${slug}`)).toBeUndefined();
  }
  expect(nativeMarketCatalogEntry('github:mcp:voicebox')).toBeUndefined();
  expect(mcpCatalogueSetup(nativeMarketCatalogEntry('github:mcp:penpot')!)).toMatchObject({
    name: 'penpot',
    entry: { type: 'http', url: 'http://localhost:4401/mcp' },
  });
  expect(
    mcpCatalogueSetup(nativeMarketCatalogEntry('github:mcp:chrome-devtools-mcp')!),
  ).toMatchObject({
    name: 'chrome-devtools-mcp',
    entry: { type: 'stdio', command: 'npx', args: ['-y', 'chrome-devtools-mcp@latest'] },
  });
  for (const slug of ['excalidraw-mcp', 'crawl4ai']) {
    const item = nativeMarketCatalogEntry(`github:mcp:${slug}`)!;
    expect(item.action).toBeUndefined();
    expect(mcpCatalogueSetup(item)).toBeUndefined();
  }
  expect(mcpCatalogueSetup(nativeMarketCatalogEntry('github:mcp:trendradar')!)).toBeUndefined();
});

test('ignores third-party MCP and skill entries even if a full Cline snapshot is supplied', () => {
  const plugin = clineSnapshot.entries[0]!;
  expect(
    readClineCatalog({
      version: 1,
      entries: [plugin, { ...plugin, type: 'mcp' }, { ...plugin, type: 'skill' }],
    }).map(({ kind }) => kind),
  ).toEqual(['plugin']);
});

test('blocks invalid sources, duplicate skills, and unsafe endpoints without hiding valid source links', () => {
  const skill = {
    kind: 'skill',
    slug: 'sample-skill',
    name: 'Sample skill',
    description: 'A test skill.',
    repository: 'example/skills',
    sourcePath: '/blob/main/skills/sample-skill/SKILL.md',
    author: 'Example',
    work: 'development',
    install: 'skill',
  };
  const row = { ...skill, kind: 'mcp', slug: 'sample-mcp', sourcePath: '/' };
  const result = buildNativeMarketCatalog(
    {
      version: 1,
      entries: [
        { ...row, repository: 'other/../repo', slug: 'escaped' },
        { ...row, sourcePath: '/tree/../evil', slug: 'escaped-path' },
        { ...row, endpoint: 'https://token@example.com/mcp', slug: 'with-token' },
        { ...row, endpoint: 'https://127.0.0.1/mcp', slug: 'with-ip' },
        { ...row, endpoint: 'https://example.com/?token=1', slug: 'with-query' },
        { ...row, endpoint: 'https://example.com/mcp' },
        skill,
        { ...skill, repository: 'another/repo' },
      ],
    },
    clineCatalogEntries,
  );
  expect(result).toHaveLength(clineCatalogEntries.length + 5);
  expect(result.slice(0, 3).every((entry) => !entry.action)).toBe(true);
  expect(result[3]?.action).toEqual({
    kind: 'http',
    name: row.slug,
    url: 'https://example.com/mcp',
  });
  expect(result[4]?.source.url).toContain(skill.repository);
  expect(result[4]?.action).toEqual({
    kind: 'skill',
    selection: { source: skill.repository, skillId: skill.slug },
  });
});

test('uses the approved snapshot without copy overrides from the former recommendations', async () => {
  const [{ default: mcp }, { default: skills }] = await Promise.all([
    import('../src/marketplace/mcp-descriptions.json'),
    import('../src/marketplace/skill-descriptions.json'),
  ]);
  expect(mcp).toEqual({});
  expect(skills).toEqual({});
});
