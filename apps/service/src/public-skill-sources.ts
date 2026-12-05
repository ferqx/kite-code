import { createHash } from 'node:crypto';
import {
  fetchMarketplaceBytes,
  fetchMarketplaceJson,
  type MarketplaceFetch,
  marketplaceRecord,
  type ReadMarketplaceGitIndex,
} from './agent-marketplace-git';
import type {
  MarketplaceEntry,
  MarketplaceSnapshot,
  PluginDistribution,
} from './agent-marketplace-types';
import { type AgentPluginFiles, readPluginMetadata } from './agent-plugin-files';
import { portableSkillMetadata } from './agent-plugin-package';
import { isSkillMarketplaceSelection } from './skill-marketplace-contract';
import {
  documentBytes,
  fileLimit,
  registerSkillSnapshotPath,
  snapshotBytes,
} from './skill-snapshot-limits';

export type PublicSkillSource = 'clawhub' | 'skills-sh';
export const isPublicSkillSource = (id: string): id is PublicSkillSource =>
  id === 'clawhub' || id === 'skills-sh';
const claw = 'https://clawhub.ai/api/v1';
const segment = (s: unknown): s is string =>
  typeof s === 'string' && /^[a-z0-9][a-z0-9._-]{0,99}$/iu.test(s) && !s.endsWith('.');
const release = (s: unknown): s is string =>
  typeof s === 'string' && /^[0-9A-Za-z][0-9A-Za-z.+_-]{0,99}$/u.test(s);
function label(s: unknown, max: number) {
  return typeof s === 'string'
    ? s
        .replace(/[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu, ' ')
        .trim()
        .slice(0, max) || undefined
    : undefined;
}
type ClawDistribution = Extract<PluginDistribution, { type: 'clawhub' }>;

export function publicSkillEntry(
  source: PublicSkillSource,
  id: string,
  version?: string,
): MarketplaceEntry | undefined {
  const [owner, repo, skill, ...extra] = id.split('/');
  if (!owner || !repo || extra.length) return;
  const base = {
    id: `${source}:${id}`,
    sourceId: source,
    upstreamId: id,
    kind: 'virtual',
    componentTypes: ['skill'],
    compatibility: 'unknown',
  } as const;
  if (source === 'skills-sh') {
    const repository = `${owner}/${repo}`;
    if (!skill || !isSkillMarketplaceSelection({ source: repository, skillId: skill })) return;
    return {
      ...base,
      componentTypes: ['skill'],
      name: skill,
      author: repository,
      homepage: `https://skills.sh/${id}`,
      distribution: { type: 'skills-sh', repository, skillName: skill },
    };
  }
  if (
    skill !== undefined ||
    !segment(owner) ||
    !segment(repo) ||
    (version !== undefined && !release(version))
  )
    return;
  return {
    ...base,
    componentTypes: ['skill'],
    name: repo,
    version,
    author: owner,
    homepage: `https://clawhub.ai/${owner}/skills/${repo}`,
    distribution: { type: 'clawhub', owner, slug: repo, version },
  };
}

function clawEntry(value: unknown) {
  const row = marketplaceRecord(value);
  if (
    !row ||
    (row.source && row.source !== 'clawhub') ||
    (row.install && marketplaceRecord(row.install)?.kind !== 'clawhub')
  )
    return;
  const owner = row.ownerHandle ?? marketplaceRecord(row.owner)?.handle;
  const version = marketplaceRecord(row.latestVersion)?.version ?? row.version;
  if (!segment(owner) || !segment(row.slug)) return;
  const entry = publicSkillEntry(
    'clawhub',
    `${owner}/${row.slug}`,
    release(version) ? version : undefined,
  );
  if (!entry) return;
  return {
    ...entry,
    displayName: label(row.displayName, 300),
    description: label(row.summary, 1000),
    categories: Array.isArray(row.categories)
      ? [
          ...new Set(
            row.categories.slice(0, 32).flatMap((value: unknown) => label(value, 100) ?? []),
          ),
        ]
      : undefined,
  };
}

export async function readClawPage(
  fetch: MarketplaceFetch,
  signal: AbortSignal,
  cursor?: string,
): Promise<MarketplaceSnapshot> {
  const params = new URLSearchParams({ limit: '64', sort: 'downloads', nonSuspiciousOnly: 'true' });
  if (cursor) params.set('cursor', cursor);
  const data = marketplaceRecord(
    await fetchMarketplaceJson(fetch, `${claw}/skills?${params}`, signal),
  );
  if (
    !Array.isArray(data?.items) ||
    (data.nextCursor != null &&
      (typeof data.nextCursor !== 'string' || data.nextCursor.length > 2048))
  )
    throw Error('marketplace_index_invalid');
  const entries = data.items.flatMap((row) => clawEntry(row) ?? []);
  return {
    sourceId: 'clawhub',
    entries: [...new Map(entries.map((e) => [e.id, e])).values()],
    nextCursor: data.nextCursor || undefined,
  };
}

export async function searchPublicSkills(
  source: PublicSkillSource,
  q: string,
  fetch: MarketplaceFetch,
  signal: AbortSignal,
): Promise<MarketplaceEntry[]> {
  const url = new URL(source === 'clawhub' ? `${claw}/search` : 'https://skills.sh/api/search');
  url.searchParams.set('q', q);
  url.searchParams.set('limit', '30');
  if (source === 'clawhub') url.searchParams.set('nonSuspiciousOnly', 'true');
  const data = marketplaceRecord(
    await fetchMarketplaceJson(fetch, url.href, signal, 2 * 1024 * 1024),
  );
  const rows = source === 'clawhub' ? data?.results : data?.skills;
  if (!Array.isArray(rows)) throw Error('marketplace_index_invalid');
  return rows.slice(0, 30).flatMap((value) => {
    if (source === 'clawhub') return clawEntry(value) ?? [];
    const row = marketplaceRecord(value);
    if (
      typeof row?.id !== 'string' ||
      row.id !== `${row.source}/${row.skillId}` ||
      (row.sourceType && row.sourceType !== 'github')
    )
      return [];
    const entry = publicSkillEntry(source, row.id);
    return entry ? [{ ...entry, displayName: label(row.name, 300) }] : [];
  });
}

export async function clawDetail(
  dist: ClawDistribution,
  fetch: MarketplaceFetch,
  signal: AbortSignal,
) {
  const data = marketplaceRecord(
    await fetchMarketplaceJson(
      fetch,
      `${claw}/skills/${dist.slug}?ownerHandle=${dist.owner}`,
      signal,
    ),
  );
  const owner = marketplaceRecord(data?.owner)?.handle;
  const skill = marketplaceRecord(data?.skill);
  const version = marketplaceRecord(data?.latestVersion)?.version;
  if (owner !== dist.owner || skill?.slug !== dist.slug || !release(version))
    throw Error('marketplace_entry_changed');
  const entry = clawEntry({ ...skill, ownerHandle: owner, version });
  if (!entry) throw Error('marketplace_entry_changed');
  return entry;
}

export type ClawSkillArchive = {
  bytes: Uint8Array;
  files: { path: string; size: number; sha256: string }[];
  revision: string;
  source: string;
};

export async function previewClawSkill(
  dist: ClawDistribution,
  fetch: MarketplaceFetch,
  signal: AbortSignal,
) {
  if (!dist.version) return;
  const params = new URLSearchParams({
    ownerHandle: dist.owner,
    version: dist.version,
    path: 'SKILL.md',
  });
  const bytes = await fetchMarketplaceBytes(
    fetch,
    `${claw}/skills/${dist.slug}/file?${params}`,
    signal,
    documentBytes,
  );
  try {
    return { ...portableSkillMetadata(bytes), status: 'supported' as const };
  } catch {
    return {
      name: dist.slug,
      status: 'unsupported' as const,
      reason: 'marketplace_skill_format_unsupported',
    };
  }
}

export async function previewRepositorySkill(
  dist: Extract<PluginDistribution, { type: 'skills-sh' }>,
  readGit: ReadMarketplaceGitIndex,
  signal: AbortSignal,
) {
  const name = dist.skillName;
  let incomplete = false;
  const result = await readGit({
    repository: `https://github.com/${dist.repository}`,
    signal,
    indexPaths: [],
    maximumBlobBytes: documentBytes,
    previewFiles: {
      root: '',
      select(paths) {
        const docs = paths.filter((path) => path === 'SKILL.md' || path.endsWith('/SKILL.md'));
        const preferred = (path: string) => path.split('/').at(-2) === name;
        incomplete = docs.length > 12;
        return docs.sort((a, b) => Number(preferred(b)) - Number(preferred(a))).slice(0, 12);
      },
    },
  });
  const found = [];
  for (const value of result.indexes.values()) {
    if (!(value instanceof Uint8Array)) continue;
    try {
      found.push(portableSkillMetadata(value, name));
    } catch {
      /* Other Skills may share the repository. */
    }
  }
  const status =
    found.length > 1
      ? 'unsupported'
      : incomplete || result.partial
        ? 'unknown'
        : found.length
          ? 'supported'
          : 'unsupported';
  return {
    revision: result.revision,
    component: {
      name,
      description: found[0]?.description,
      status,
      ...(status === 'unsupported' && {
        reason: found.length ? 'marketplace_skill_ambiguous' : 'marketplace_skill_missing',
      }),
    },
  } as const;
}

export function selectRepositorySkill(files: AgentPluginFiles, name: string) {
  let root: string | undefined;
  for (const path of files.keys()) {
    if (path !== 'SKILL.md' && !path.endsWith('/SKILL.md')) continue;
    const bytes = readPluginMetadata(files, path, documentBytes);
    if (!bytes) continue;
    try {
      portableSkillMetadata(bytes, name);
    } catch {
      continue;
    }
    if (root !== undefined) throw Error('marketplace_skill_ambiguous');
    root = path.slice(0, -'SKILL.md'.length);
  }
  if (root === undefined) throw Error('marketplace_skill_missing');
  const selected = new Map<string, Uint8Array>();
  const paths = new Map<string, { spelling: string; file: boolean }>();
  let size = 0;
  for (const path of files.keys()) {
    if (!path.startsWith(root)) continue;
    const relative = path.slice(root.length);
    if (selected.size >= fileLimit || !registerSkillSnapshotPath(paths, relative, true))
      throw Error('plugin_package_path_invalid');
    const bytes = readPluginMetadata(files, path, snapshotBytes - size);
    if (!bytes) throw Error('plugin_store_limit');
    size += bytes.length;
    selected.set(`skills/${name}/${relative}`, bytes);
  }
  return selected;
}
export async function downloadClawSkill(
  dist: ClawDistribution,
  fetch: MarketplaceFetch,
  signal: AbortSignal,
): Promise<ClawSkillArchive> {
  const { owner, slug, version } = dist;
  if (!segment(owner) || !segment(slug) || !release(version))
    throw Error('marketplace_entry_changed');
  const record = marketplaceRecord(
    await fetchMarketplaceJson(
      fetch,
      `${claw}/skills/${slug}/versions/${version}?ownerHandle=${owner}`,
      signal,
    ),
  );
  const detail = marketplaceRecord(record?.version);
  if (
    marketplaceRecord(record?.skill)?.slug !== slug ||
    detail?.version !== version ||
    !Array.isArray(detail.files) ||
    !detail.files.length ||
    detail.files.length > fileLimit
  )
    throw Error('marketplace_entry_changed');
  const paths = new Map<string, { spelling: string; file: boolean }>();
  let size = 0;
  const files = detail.files
    .map((v: unknown) => {
      const row = marketplaceRecord(v);
      if (
        typeof row?.path !== 'string' ||
        !registerSkillSnapshotPath(paths, row.path, true) ||
        typeof row.sha256 !== 'string' ||
        !/^[a-f0-9]{64}$/u.test(row.sha256) ||
        typeof row.size !== 'number' ||
        !Number.isSafeInteger(row.size) ||
        row.size < 0 ||
        size + row.size > snapshotBytes
      )
        throw Error('marketplace_index_invalid');
      size += row.size;
      return { path: row.path, size: row.size, sha256: row.sha256 };
    })
    .sort((a, b) => (a.path < b.path ? -1 : 1));
  if (!files.some((f) => f.path === 'SKILL.md')) throw Error('plugin_skill_invalid');
  const bytes = await fetchMarketplaceBytes(
    fetch,
    `${claw}/download?${new URLSearchParams({ slug, ownerHandle: owner, version })}`,
    signal,
    snapshotBytes,
  );
  const source = `https://clawhub.ai/${owner}/skills/${slug}`;
  const revision = createHash('sha256')
    .update(JSON.stringify([source, version, files]))
    .digest('hex')
    .slice(0, 40);
  return { source, revision, files, bytes };
}
