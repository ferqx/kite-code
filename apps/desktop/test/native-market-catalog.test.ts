import { expect, test } from 'bun:test';
import snapshot from '../src/marketplace/github-curated.json';
import { clineCatalogEntries } from '../src/native-cline-catalog';
import {
  buildNativeMarketCatalog,
  nativeMarketCatalog,
  nativeMarketCatalogEntry,
} from '../src/native-market-catalog';

test('adds reviewed GitHub entries, reuses duplicate identities and preserves existing routes', () => {
  const additions = snapshot.entries.filter((entry) => !('catalogId' in entry));
  expect(nativeMarketCatalog).toHaveLength(clineCatalogEntries.length + additions.length);
  expect(new Set(nativeMarketCatalog.map((entry) => entry.id)).size).toBe(
    nativeMarketCatalog.length,
  );
  expect(nativeMarketCatalog[0]?.id).toBe('github:skill:systematic-debugging');
  expect(nativeMarketCatalogEntry('github:mcp:playwright')).toBeUndefined();
  expect(nativeMarketCatalogEntry('cline:mcp:playwright')?.source.url).toBe(
    'https://github.com/microsoft/playwright-mcp',
  );
  expect(nativeMarketCatalogEntry('cline:mcp:github')?.action).toEqual({
    kind: 'http',
    name: 'github',
    url: 'https://api.githubcopilot.com/mcp/',
  });
  expect(nativeMarketCatalogEntry('github:mcp:gitmcp')?.action).toEqual({
    kind: 'http',
    name: 'gitmcp',
    url: 'https://gitmcp.io/docs',
  });
  expect(nativeMarketCatalogEntry('github:skill:internal-comms')?.action).toEqual({
    kind: 'skill',
    selection: { source: 'anthropics/skills', skillId: 'internal-comms' },
  });
  expect(nativeMarketCatalogEntry('github:skill:systematic-debugging')?.action).toBeUndefined();
  expect(nativeMarketCatalogEntry('github:mcp:markitdown')?.action).toBeUndefined();
});

test('blocks unknown overlays, duplicate skills, and unsafe endpoints without hiding valid source links', () => {
  const row = snapshot.entries.find((entry) => entry.slug === 'gitmcp')!;
  const original = clineCatalogEntries.find((entry) => entry.id === 'cline:mcp:context7')!;
  const result = buildNativeMarketCatalog(
    {
      version: 1,
      entries: [
        { ...row, catalogId: 'unknown' },
        { ...row, repository: 'other/../repo', slug: 'escaped' },
        { ...row, sourcePath: '/tree/../evil', slug: 'escaped-path' },
        { ...row, kind: 'skill', slug: 'web-design-guidelines', install: 'skill' },
        { ...row, endpoint: 'https://token@example.com/mcp', slug: 'with-token' },
        { ...row, endpoint: 'https://127.0.0.1/mcp', slug: 'with-ip' },
        { ...row, endpoint: 'https://example.com/?token=1', slug: 'with-query' },
        { ...row, catalogId: original.id, endpoint: '__invalid' },
      ],
    },
    clineCatalogEntries,
  );
  expect(result).toHaveLength(clineCatalogEntries.length + 3);
  expect(result.slice(0, 3).every((entry) => !entry.action)).toBe(true);
  expect(result.find((entry) => entry.id === original.id)?.action).toEqual(original.action);
  expect(result.some((entry) => entry.id === 'github:skill:web-design-guidelines')).toBe(false);
});

test('bilingual descriptions refer to exact catalog MCP IDs and have complete sourced copy', async () => {
  const { default: descriptions } = await import('../src/marketplace/mcp-descriptions.json');
  for (const [id, copy] of Object.entries(descriptions)) {
    expect(nativeMarketCatalogEntry(id)?.kind).toBe('mcp');
    expect(new URL(copy.source).protocol).toBe('https:');
    expect(copy.zh.short).toMatch(/[\u3400-\u9fff]/u);
    expect(copy.zh.detail.length).toBeGreaterThan(copy.zh.short.length);
    expect(copy.en.detail.length).toBeGreaterThan(copy.en.short.length);
  }
});

test('bilingual descriptions link each exact catalog skill to its publisher instructions', async () => {
  const { default: descriptions } = await import('../src/marketplace/skill-descriptions.json');
  for (const [id, copy] of Object.entries(descriptions)) {
    const entry = nativeMarketCatalogEntry(id);
    expect(entry?.kind).toBe('skill');
    expect(new URL(copy.source).protocol).toBe('https:');
    expect(new URL(copy.source).pathname).toEndWith('/SKILL.md');
    if (entry?.action?.kind === 'skill') {
      expect(new URL(copy.source).pathname.toLowerCase()).toStartWith(
        `/${entry.action.selection.source.toLowerCase()}/`,
      );
    }
    expect(copy.zh.detail.length).toBeGreaterThan(copy.zh.short.length);
    expect(copy.en.detail.length).toBeGreaterThan(copy.en.short.length);
  }
});
