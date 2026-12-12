import {
  fetchMarketplaceJson,
  type MarketplaceFetch,
  marketplaceCommit,
  marketplaceGitRef,
  marketplacePluginPath,
  marketplaceRecord,
  normalizeMarketplaceRepository,
  type ReadMarketplaceGitIndex,
} from './agent-marketplace-git';
import type {
  MarketplaceComponent,
  MarketplaceEntry,
  MarketplaceSnapshot,
  MarketplaceSource,
  PluginDistribution,
} from './agent-marketplace-types';
import { resolveRegistryMcpOptions } from './agent-plugin-registry';

const registryMeta = 'io.modelcontextprotocol.registry/official';
const registryPageLimit = 1200;
const registryVersionPageLimit = 16;
const registryVersionLimit = 256;
export const marketplaceEntryLimit = 100_000;
const registryNamePattern = /^[a-z0-9_.-]+\/[a-z0-9_.-]+$/iu;
function validVersion(version: unknown): version is string {
  // Registry identifiers are opaque version strings. The exact value is kept
  // for the URL-encoded version request instead of interpreting it as semver.
  return (
    typeof version === 'string' &&
    version.length > 0 &&
    version.length <= 255 &&
    version !== '.' &&
    version !== '..' &&
    !/[\p{Cc}\p{Cs}]/u.test(version)
  );
}

export const builtInMarketplaceSources: readonly MarketplaceSource[] = [
  {
    id: 'mcp-registry',
    name: 'MCP Registry',
    type: 'mcp-registry',
    location: { kind: 'http', uri: 'https://registry.modelcontextprotocol.io' },
    enabled: true,
    builtin: true,
  },
  {
    id: 'clawhub',
    name: 'ClawHub',
    type: 'clawhub',
    location: { kind: 'http', uri: 'https://clawhub.ai' },
    enabled: true,
    builtin: true,
  },
  {
    id: 'skills-sh',
    name: 'skills.sh',
    type: 'skills-sh',
    location: { kind: 'http', uri: 'https://skills.sh' },
    enabled: true,
    builtin: true,
  },
];

export function marketplaceText(value: unknown, limit = 300) {
  if (typeof value !== 'string') return undefined;
  const text = value.trim();
  return text ? text.slice(0, limit) : undefined;
}

function publicLink(value: unknown) {
  if (typeof value !== 'string' || value.length > 2048) return undefined;
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' && !url.username && !url.password) {
      // Query strings and fragments may contain third-party tokens.
      url.search = '';
      url.hash = '';
      return url.href;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

export async function fetchGitMarketplaceIndex(
  source: MarketplaceSource,
  read: ReadMarketplaceGitIndex,
  signal: AbortSignal,
  pinned?: NonNullable<MarketplaceSnapshot['gitCatalogue']>,
) {
  const location = source.location;
  if (location.kind !== 'git') throw Error('marketplace_source_invalid');
  const indexPath = pinned?.indexPath ?? location.indexPath ?? 'marketplace.json';
  const { indexes, revision } = await read({
    repository: location.uri,
    ref: pinned?.revision ?? location.ref,
    indexPaths: [indexPath],
    signal,
  });
  if (!marketplaceCommit.test(revision) || (pinned && pinned.revision !== revision))
    throw Error('marketplace_response_invalid');
  if (!indexes.has(indexPath)) throw Error('marketplace_index_missing');
  const index = marketplaceRecord(indexes.get(indexPath));
  const name = marketplaceText(index?.name);
  if (!name || !Array.isArray(index?.plugins)) throw Error('marketplace_index_invalid');
  if (index.plugins.length > marketplaceEntryLimit) throw Error('marketplace_response_limit');
  const names = new Set<string>();
  const entries = index.plugins.map((value): MarketplaceEntry => {
    const row = marketplaceRecord(value);
    if (
      typeof row?.name !== 'string' ||
      !/^[a-z0-9][a-z0-9_.-]{0,199}$/iu.test(row.name) ||
      typeof row.path !== 'string' ||
      (row.repository !== undefined && typeof row.repository !== 'string') ||
      (row.ref !== undefined && typeof row.ref !== 'string') ||
      (row.commit !== undefined &&
        (typeof row.commit !== 'string' || !marketplaceCommit.test(row.commit))) ||
      (row.repository === undefined && (row.ref !== undefined || row.commit !== undefined))
    )
      throw Error('marketplace_index_invalid');
    const upstreamId = row.name;
    if (names.has(upstreamId)) throw Error('marketplace_duplicate_entry');
    names.add(upstreamId);
    const repository =
      row.repository === undefined ? location.uri : normalizeMarketplaceRepository(row.repository);
    return {
      id: `${source.id}:${upstreamId}`,
      sourceId: source.id,
      upstreamId,
      name: upstreamId,
      displayName: marketplaceText(row.displayName),
      description: marketplaceText(row.description, 1000),
      version: marketplaceText(row.version),
      author: marketplaceText(marketplaceRecord(row.author)?.name),
      category: marketplaceText(row.category),
      homepage: publicLink(row.homepage),
      repository,
      kind: 'package',
      compatibility: 'unknown',
      distribution: {
        type: 'git',
        repository,
        path: marketplacePluginPath(row.path),
        ...(row.repository === undefined
          ? { commit: revision, ref: location.ref }
          : {
              commit: typeof row.commit === 'string' ? row.commit : undefined,
              ref: typeof row.ref === 'string' ? marketplaceGitRef(row.ref) : undefined,
            }),
      },
    };
  });
  return {
    name,
    snapshot: { sourceId: source.id, entries, gitCatalogue: { revision, indexPath } },
  };
}

export function normalizeMarketplaceRegistry(value: string) {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    throw Error('marketplace_registry_invalid');
  }
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.port ||
    url.search ||
    url.hash ||
    !url.hostname.includes('.') ||
    !/^\/[a-z0-9._/-]*$/iu.test(url.pathname)
  )
    throw Error('marketplace_registry_invalid');
  return url.href.replace(/\/(?:v0\.1\/servers)?\/?$/u, '');
}

function registryRow(raw: unknown) {
  const row = marketplaceRecord(raw);
  const server = marketplaceRecord(row?.server);
  const official = marketplaceRecord(marketplaceRecord(row?._meta)?.[registryMeta]);
  const name = server?.name;
  const version = server?.version;
  if (
    !server ||
    typeof name !== 'string' ||
    name.length > 300 ||
    !registryNamePattern.test(name) ||
    !validVersion(version)
  )
    throw Error('marketplace_registry_response_invalid');
  const status = official?.status;
  if (status !== undefined && status !== 'active') return undefined;
  return { server, name, version };
}

function registryDistributions(server: Record<string, unknown>) {
  const options = new Set<string>();
  if (
    Array.isArray(server.remotes) &&
    server.remotes.some((remote) => marketplaceRecord(remote)?.type === 'streamable-http')
  )
    options.add('远程 HTTP');
  for (const item of Array.isArray(server.packages) ? server.packages : []) {
    const pkg = marketplaceRecord(item);
    if (marketplaceRecord(pkg?.transport)?.type !== 'stdio') continue;
    if (pkg?.registryType === 'npm') options.add('npm');
    if (pkg?.registryType === 'pypi') options.add('PyPI');
  }
  return [...options];
}

async function* registryPages(
  url: URL,
  fetch: MarketplaceFetch,
  signal: AbortSignal,
  pageLimit: number,
) {
  const cursors = new Set<string>();
  for (let page = 0; page < pageLimit; page++) {
    const result = marketplaceRecord(await fetchMarketplaceJson(fetch, url.href, signal));
    if (!Array.isArray(result?.servers)) throw Error('marketplace_registry_response_invalid');
    yield result.servers as unknown[];
    const next = marketplaceRecord(result.metadata)?.nextCursor;
    if (next === undefined || next === null || next === '') return;
    if (typeof next !== 'string' || next.length > 2048 || cursors.has(next))
      throw Error('marketplace_registry_cursor_invalid');
    cursors.add(next);
    url.searchParams.set('cursor', next);
  }
  throw Error('marketplace_response_limit');
}

export async function fetchRegistryMarketplaceIndex(
  source: MarketplaceSource,
  fetch: MarketplaceFetch,
  signal: AbortSignal,
): Promise<MarketplaceSnapshot> {
  const registryUrl = normalizeMarketplaceRegistry(source.location.uri);
  const url = new URL(`${registryUrl}/v0.1/servers`);
  url.searchParams.set('version', 'latest');
  url.searchParams.set('limit', '100');
  const entries = new Map<string, MarketplaceEntry>();
  for await (const page of registryPages(url, fetch, signal, registryPageLimit)) {
    for (const item of page) {
      const row = registryRow(item);
      if (!row) continue;
      const { name, server, version } = row;
      if (entries.has(name)) {
        if (entries.get(name)?.version !== version) throw Error('marketplace_duplicate_entry');
        continue;
      }
      if (entries.size >= marketplaceEntryLimit) throw Error('marketplace_response_limit');
      const suffix = name.slice(name.lastIndexOf('/') + 1);
      const categories = registryDistributions(server);
      entries.set(name, {
        id: `${source.id}:${name}`,
        sourceId: source.id,
        upstreamId: name,
        name: suffix,
        displayName: marketplaceText(server.title),
        description: marketplaceText(server.description, 1000),
        version,
        homepage: publicLink(server.websiteUrl),
        repository: publicLink(marketplaceRecord(server.repository)?.url),
        kind: 'virtual',
        distribution: { type: 'mcp-registry', registryUrl, serverName: name, version },
        componentTypes: ['mcp'],
        categories,
        compatibility: categories.length ? 'unknown' : 'unsupported',
      });
    }
  }
  return { sourceId: source.id, entries: [...entries.values()] };
}

type RegistryDistribution = Extract<PluginDistribution, { type: 'mcp-registry' }>;

function registryVersionsUrl({ registryUrl, serverName }: RegistryDistribution) {
  return `${normalizeMarketplaceRegistry(registryUrl)}/v0.1/servers/${encodeURIComponent(serverName)}/versions`;
}

export async function fetchRegistryVersions(
  distribution: RegistryDistribution,
  fetch: MarketplaceFetch,
  signal: AbortSignal,
) {
  const versions = new Set<string>();
  let component: MarketplaceComponent | undefined;
  const url = new URL(registryVersionsUrl(distribution));
  for await (const page of registryPages(url, fetch, signal, registryVersionPageLimit)) {
    for (const item of page) {
      const row = registryRow(item);
      if (!row) continue;
      if (row.name !== distribution.serverName)
        throw Error('marketplace_registry_response_invalid');
      versions.add(row.version);
      if (
        !component &&
        row.version === distribution.version &&
        (row.server.remotes || row.server.packages)
      ) {
        const choices = resolveRegistryMcpOptions(row.server, distribution);
        const ready = choices.filter((option) => option.status === 'ready');
        const configured = ready.some(
          ({ component }) =>
            !component.registryCredential &&
            !component.registryPackageArguments?.length &&
            !component.registryPackageEnvironment?.length,
        );
        component = {
          name: row.name,
          status: configured ? 'supported' : ready.length ? 'configuration' : 'unsupported',
          ...(!ready.length && choices[0]?.status !== 'ready' && { reason: choices[0]?.reason }),
        };
      }
      if (versions.size > registryVersionLimit) throw Error('marketplace_response_limit');
    }
  }
  return { versions: [...versions], component };
}

export async function fetchRegistryServer(
  distribution: RegistryDistribution,
  fetch: MarketplaceFetch,
  signal: AbortSignal,
  latest = false,
) {
  const { serverName, version } = distribution;
  const requested = latest ? 'latest' : encodeURIComponent(version);
  const url = `${registryVersionsUrl(distribution)}/${requested}`;
  const result = registryRow(await fetchMarketplaceJson(fetch, url, signal));
  if (!result || result.name !== serverName || (!latest && result.version !== version))
    throw Error('marketplace_entry_changed');
  return result;
}
