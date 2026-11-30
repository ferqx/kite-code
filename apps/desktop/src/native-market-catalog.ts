import githubSnapshot from './marketplace/github-curated.json';
import { type ClineCatalogEntry, clineCatalogEntries } from './native-cline-catalog';
import { isSkillMarketplaceSelection } from './skill-marketplace-contract';

type Fields = Record<string, unknown>;
const object = (value: unknown): value is Fields =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const workGroups = ['research', 'development', 'content', 'data', 'design', 'collaboration'];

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
  base: readonly ClineCatalogEntry[],
): ClineCatalogEntry[] {
  if (!object(snapshot) || snapshot.version !== 1 || !Array.isArray(snapshot.entries)) {
    return [...base];
  }
  const byId = new Map(base.map((entry) => [entry.id, entry]));
  const picked = new Map<string, ClineCatalogEntry>();
  const skillIds = new Set(
    base.flatMap((entry) => (entry.kind === 'skill' ? [entry.id.split(':').at(-1)] : [])),
  );
  for (const row of snapshot.entries) {
    if (
      !object(row) ||
      (row.kind !== 'skill' && row.kind !== 'mcp') ||
      typeof row.slug !== 'string' ||
      !/^[a-z0-9][a-z0-9-]{0,62}$/.test(row.slug) ||
      typeof row.repository !== 'string' ||
      !isSkillMarketplaceSelection({ source: row.repository, skillId: 'example' }) ||
      typeof row.repositoryStars !== 'number' ||
      !Number.isSafeInteger(row.repositoryStars) ||
      row.repositoryStars < 1 ||
      typeof row.name !== 'string' ||
      !row.name.trim() ||
      typeof row.description !== 'string' ||
      !row.description.trim() ||
      typeof row.work !== 'string' ||
      !workGroups.includes(row.work) ||
      typeof row.author !== 'string' ||
      !row.author.trim() ||
      typeof row.sourcePath !== 'string' ||
      !/^\/(?:[A-Za-z0-9._/-]+)?$/.test(row.sourcePath) ||
      row.sourcePath.split('/').some((part) => part === '..' || part === '.')
    )
      continue;
    const existing = typeof row.catalogId === 'string' ? byId.get(row.catalogId) : undefined;
    if (row.catalogId !== undefined && (!existing || existing.kind !== row.kind)) continue;
    if (!existing && row.kind === 'skill' && skillIds.has(row.slug)) continue;
    const id = existing?.id ?? `github:${row.kind}:${row.slug}`;
    if (picked.has(id)) continue;
    const selection = { source: row.repository, skillId: row.slug };
    const url = remoteEndpoint(row.endpoint);
    const action: ClineCatalogEntry['action'] =
      row.kind === 'mcp' && url
        ? { kind: 'http', name: row.slug, url }
        : row.kind === 'skill' && row.install === 'skill' && isSkillMarketplaceSelection(selection)
          ? { kind: 'skill', selection }
          : undefined;
    if (row.kind === 'skill') skillIds.add(row.slug);
    picked.set(id, {
      id,
      kind: row.kind,
      work: row.work as ClineCatalogEntry['work'],
      name: existing?.name ?? row.name,
      description: existing?.description ?? row.description,
      source: {
        name: row.author,
        url: `https://github.com/${row.repository}${row.sourcePath === '/' ? '' : row.sourcePath}`,
      },
      featured: existing?.featured ?? false,
      action: action ?? existing?.action,
      setupNote: typeof row.setupNote === 'string' ? row.setupNote : existing?.setupNote,
    });
  }
  return [...picked.values(), ...base.filter((entry) => !picked.has(entry.id))];
}

export const nativeMarketCatalog = buildNativeMarketCatalog(githubSnapshot, clineCatalogEntries);
const byId = new Map(nativeMarketCatalog.map((entry) => [entry.id, entry]));
export const nativeMarketCatalogEntry = (id: string) => byId.get(id);
