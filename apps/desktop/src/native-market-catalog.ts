import githubSnapshot from './marketplace/github-curated.json';
import {
  clineCatalogEntries,
  type MarketCatalogEntry,
  type MarketCatalogLegal,
  type MarketCatalogStars,
  pluginWorkGroups,
} from './native-cline-catalog';
import { isSkillMarketplaceSelection } from './skill-marketplace-contract';

type Fields = Record<string, unknown>;
const object = (value: unknown): value is Fields =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const workGroups = new Set<string>(pluginWorkGroups.map(([id]) => id));

function textList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string' && !!item.trim());
}

function legalMetadata(value: unknown): MarketCatalogLegal | undefined {
  if (
    !object(value) ||
    (value.section !== '案件' && value.section !== '领域' && value.section !== '通用') ||
    typeof value.topic !== 'string' ||
    !value.topic.trim() ||
    !textList(value.tags) ||
    !textList(value.jurisdictions) ||
    !value.jurisdictions.length ||
    !textList(value.uses) ||
    !value.uses.length
  )
    return undefined;
  const { section, topic, tags, jurisdictions, uses } = value;
  return { section, topic, tags, jurisdictions, uses };
}

function repositoryStars(count: unknown, scope: unknown): MarketCatalogStars | undefined {
  if (
    typeof count !== 'number' ||
    !Number.isSafeInteger(count) ||
    count < 0 ||
    (scope !== '来源仓库' &&
      scope !== '项目仓库' &&
      scope !== '技能发布仓库' &&
      scope !== '技能合集仓库')
  )
    return undefined;
  return { count, scope };
}

function remoteEndpoint(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  try {
    const url = new URL(value);
    if (
      url.protocol === 'https:' &&
      /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(url.hostname) &&
      /[a-z]$/i.test(url.hostname) &&
      !url.hostname.endsWith('.localhost') &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash
    )
      return url.href;
  } catch {
    return undefined;
  }
  return undefined;
}

export function buildNativeMarketCatalog(
  snapshot: unknown,
  plugins: readonly MarketCatalogEntry[],
): MarketCatalogEntry[] {
  if (!object(snapshot) || snapshot.version !== 1 || !Array.isArray(snapshot.entries)) {
    return [...plugins];
  }
  const picked = new Map<string, MarketCatalogEntry>();
  for (const row of snapshot.entries) {
    if (
      !object(row) ||
      (row.kind !== 'skill' && row.kind !== 'mcp') ||
      typeof row.slug !== 'string' ||
      !/^[a-z0-9][a-z0-9-]{0,62}$/.test(row.slug) ||
      typeof row.repository !== 'string' ||
      !isSkillMarketplaceSelection({ source: row.repository, skillId: 'example' }) ||
      typeof row.name !== 'string' ||
      !row.name.trim() ||
      typeof row.description !== 'string' ||
      !row.description.trim() ||
      typeof row.work !== 'string' ||
      !workGroups.has(row.work) ||
      typeof row.author !== 'string' ||
      !row.author.trim() ||
      typeof row.sourcePath !== 'string' ||
      !/^\/(?:[A-Za-z0-9._/-]+)?$/.test(row.sourcePath) ||
      row.sourcePath.split('/').some((part) => part === '..' || part === '.')
    )
      continue;
    const id = `github:${row.kind}:${row.slug}`;
    if (picked.has(id)) continue;
    const selection = { source: row.repository, skillId: row.skillId ?? row.slug };
    const url = remoteEndpoint(row.endpoint);
    const fragment =
      typeof row.sourceFragment === 'string' &&
      /^#[A-Za-z0-9.%_~-]{1,384}$/.test(row.sourceFragment)
        ? row.sourceFragment
        : '';
    const stars = repositoryStars(row.repositoryStars, row.starScope);
    const legal = row.work === 'law' ? legalMetadata(row.legal) : undefined;
    if (row.work === 'law' && !legal) continue;
    const action: MarketCatalogEntry['action'] =
      row.kind === 'mcp' && url
        ? { kind: 'http', name: row.slug, url }
        : row.kind === 'skill' && row.install === 'skill' && isSkillMarketplaceSelection(selection)
          ? { kind: 'skill', selection }
          : undefined;
    picked.set(id, {
      id,
      kind: row.kind,
      work: row.work as MarketCatalogEntry['work'],
      name: row.name,
      description: row.description,
      source: {
        name: row.author,
        url: `https://github.com/${row.repository}${row.sourcePath === '/' ? '' : row.sourcePath}${fragment}`,
      },
      action,
      setupNote: typeof row.setupNote === 'string' ? row.setupNote : undefined,
      ...(stars && { stars }),
      ...(legal && { legal }),
    });
  }
  const recommendations = [...picked.values()].sort(
    (left, right) => (right.stars?.count ?? 0) - (left.stars?.count ?? 0),
  );
  return [...recommendations, ...plugins];
}

export const nativeMarketCatalog = buildNativeMarketCatalog(githubSnapshot, clineCatalogEntries);
const byId = new Map(nativeMarketCatalog.map((entry) => [entry.id, entry]));
export const nativeMarketCatalogEntry = (id: string) => byId.get(id);
