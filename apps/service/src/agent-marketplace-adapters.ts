import {
  fetchMarketplaceJson,
  type GitIndexRequest,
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

const codexIndex = '.agents/plugins/marketplace.json';
const codexApiIndex = '.agents/plugins/api_marketplace.json';
const claudeIndex = '.claude-plugin/marketplace.json';
const registryMeta = 'io.modelcontextprotocol.registry/official';
const registryPageLimit = 1200;
const registryVersionPageLimit = 16;
const registryVersionLimit = 256;
export const marketplaceEntryLimit = 100_000;
const gitNamePattern = /^[a-z0-9][a-z0-9_.-]{0,199}$/iu;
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
    id: 'claude',
    name: 'Claude Code',
    type: 'claude',
    location: {
      kind: 'git',
      uri: 'https://github.com/anthropics/claude-plugins-official',
      ref: 'main',
      indexPath: claudeIndex,
    },
    enabled: true,
    builtin: true,
  },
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

function optionalList(values: unknown) {
  if (!Array.isArray(values)) return undefined;
  const items = values.flatMap((value) => marketplaceText(value) ?? []).slice(0, 16);
  return items.length ? items : undefined;
}

function unsupported(reason: string): PluginDistribution {
  return { type: 'unsupported', reason };
}

function gitDistribution(
  source: MarketplaceSource & { location: Extract<MarketplaceSource['location'], { kind: 'git' }> },
  row: Record<string, unknown>,
  revision: string,
  pluginRoot: string | undefined,
): PluginDistribution {
  const input = row.source;
  const value = marketplaceRecord(input);
  const location = source.location;
  const policy = marketplaceRecord(row.policy);
  if (source.type === 'codex' && policy?.installation === 'NOT_AVAILABLE')
    return unsupported('marketplace_upstream_unavailable');
  try {
    if (typeof input === 'string' || value?.source === 'local') {
      const authored = typeof input === 'string' ? input : value?.path;
      if (typeof authored !== 'string') return unsupported('marketplace_plugin_path_invalid');
      let path = authored;
      if (source.type === 'claude' && path !== '.' && !path.startsWith('./')) {
        if (pluginRoot === undefined || !gitNamePattern.test(path))
          return unsupported('marketplace_plugin_path_invalid');
        path = pluginRoot ? `${pluginRoot}/${path}` : path;
      }
      return {
        type: 'git',
        repository: location.uri,
        ref: location.ref,
        commit: revision,
        path: marketplacePluginPath(path),
      };
    }
    if (value && ['git', 'github', 'url', 'git-subdir'].includes(String(value.source))) {
      const url = value.source === 'github' ? value.repo : value.url;
      if (typeof url !== 'string') return unsupported('marketplace_repository_invalid');
      if (value.source === 'url' && !url.startsWith('https://'))
        return unsupported('marketplace_repository_invalid');
      const repository = normalizeMarketplaceRepository(url);
      const ref = value.ref ?? value.refName;
      const sha = value.sha;
      const authored = value.path;
      if (
        (ref !== undefined && typeof ref !== 'string') ||
        (sha !== undefined && (typeof sha !== 'string' || !/^[a-f0-9]{40}$/iu.test(sha))) ||
        (authored !== undefined && typeof authored !== 'string') ||
        (value.source === 'git-subdir' && typeof authored !== 'string')
      )
        return unsupported('marketplace_distribution_invalid');
      return {
        type: 'git',
        repository,
        ref: ref === undefined ? undefined : marketplaceGitRef(ref),
        commit: typeof sha === 'string' ? sha.toLowerCase() : undefined,
        path: authored === undefined ? undefined : marketplacePluginPath(authored),
      };
    }
  } catch (error) {
    return unsupported((error as Error).message);
  }
  return unsupported('marketplace_distribution_unsupported');
}

function findClaudeAliases(
  renames: Record<string, unknown> | undefined,
  names: ReadonlySet<string>,
) {
  const aliases = new Map<string, string[]>();
  if (!renames) return aliases;
  const keys = Object.keys(renames);
  if (keys.length > marketplaceEntryLimit) throw Error('marketplace_response_limit');
  for (const oldName of keys) {
    if (!gitNamePattern.test(oldName) || names.has(oldName)) continue;
    const seen = new Set([oldName]);
    let current: unknown = renames[oldName];
    for (let depth = 0; depth < 32 && typeof current === 'string'; depth++) {
      if (seen.has(current)) break;
      if (names.has(current)) {
        const group = aliases.get(current) ?? [];
        if (group.length < 32) aliases.set(current, [...group, oldName]);
        break;
      }
      seen.add(current);
      current = Object.hasOwn(renames, current) ? renames[current] : undefined;
    }
  }
  return aliases;
}

export function projectGitMarketplaceIndex(
  source: MarketplaceSource,
  raw: unknown,
  revision: string,
) {
  const root = marketplaceRecord(raw);
  const name = marketplaceText(root?.name);
  if (source.location.kind !== 'git' || !name || !Array.isArray(root?.plugins))
    throw Error('marketplace_index_invalid');
  if (root.plugins.length > marketplaceEntryLimit) throw Error('marketplace_response_limit');
  const meta = marketplaceRecord(root.metadata);
  let pluginRoot: string | undefined;
  if (source.type === 'claude' && meta?.pluginRoot !== undefined) {
    if (typeof meta.pluginRoot !== 'string') throw Error('marketplace_index_invalid');
    pluginRoot = marketplacePluginPath(meta.pluginRoot) ?? '';
  }
  const sourceAtGit = { ...source, location: source.location };
  const rawRows = new Map<string, Record<string, unknown>>();
  for (const item of root.plugins) {
    const row = marketplaceRecord(item);
    if (!row || typeof row.name !== 'string' || !gitNamePattern.test(row.name))
      throw Error('marketplace_index_invalid');
    if (rawRows.has(row.name)) throw Error('marketplace_duplicate_entry');
    rawRows.set(row.name, row);
  }
  const aliases =
    source.type === 'claude'
      ? findClaudeAliases(marketplaceRecord(root.renames), new Set(rawRows.keys()))
      : new Map<string, string[]>();
  const entries = [...rawRows.entries()].map(([upstreamId, row]): MarketplaceEntry => {
    const info = marketplaceRecord(row.interface);
    const distribution = gitDistribution(sourceAtGit, row, revision, pluginRoot);
    const compatibility = distribution.type === 'unsupported' ? 'unsupported' : 'unknown';
    return {
      id: `${source.id}:${upstreamId}`,
      sourceId: source.id,
      upstreamId,
      name: upstreamId,
      displayName: marketplaceText(row.displayName ?? info?.displayName),
      description: marketplaceText(row.description ?? info?.shortDescription, 1000),
      version: marketplaceText(row.version),
      author: marketplaceText(marketplaceRecord(row.author)?.name),
      category: marketplaceText(row.category),
      tags: optionalList(row.tags ?? row.keywords),
      homepage: publicLink(row.homepage ?? info?.websiteURL),
      repository: distribution.type === 'git' ? distribution.repository : undefined,
      kind: 'package',
      distribution,
      previousUpstreamIds: aliases.get(upstreamId),
      compatibility,
    };
  });
  return { name, entries, rawRows };
}

function detectGitMarketplaceType(path: string, value: unknown): 'claude' | 'codex' {
  if (path === claudeIndex) return 'claude';
  if (path === codexIndex || path === codexApiIndex) return 'codex';
  const index = marketplaceRecord(value);
  const schema = index?.$schema;
  if (
    (typeof schema === 'string' && schema.includes('claude-code/marketplace.schema')) ||
    index?.renames !== undefined ||
    marketplaceRecord(index?.metadata)?.pluginRoot !== undefined
  )
    return 'claude';
  if (
    Array.isArray(index?.plugins) &&
    index.plugins.some((entry) => {
      const row = marketplaceRecord(entry);
      const distribution = marketplaceRecord(row?.source);
      return (
        typeof row?.source === 'string' ||
        row?.strict !== undefined ||
        ['github', 'git-subdir', 'url'].includes(String(distribution?.source))
      );
    })
  )
    return 'claude';
  return 'codex';
}

export async function fetchGitMarketplaceIndex(
  source: MarketplaceSource,
  read: ReadMarketplaceGitIndex,
  signal: AbortSignal,
  pinned?: { revision: string; indexPath: string },
) {
  if (source.location.kind !== 'git') throw Error('marketplace_source_invalid');
  const { uri, ref, indexPath } = source.location;
  const indexPaths = pinned
    ? [pinned.indexPath]
    : indexPath
      ? [indexPath]
      : [codexIndex, claudeIndex, codexApiIndex];
  const request: GitIndexRequest = {
    repository: uri,
    ref: pinned?.revision ?? ref,
    indexPaths,
    signal,
  };
  const { indexes, revision } = await read(request);
  if (!marketplaceCommit.test(revision) || (pinned && pinned.revision !== revision))
    throw Error('marketplace_response_invalid');
  const selected = indexPaths.find((path) => indexes.has(path));
  if (!selected) throw Error('marketplace_index_missing');
  const document = indexes.get(selected);
  const type = detectGitMarketplaceType(selected, document);
  if (pinned && type !== source.type) throw Error('marketplace_entry_changed');
  const projection = projectGitMarketplaceIndex({ ...source, type }, document, revision);
  return {
    ...projection,
    type,
    snapshot: {
      sourceId: source.id,
      entries: projection.entries,
      revision,
      indexPath: selected,
    } satisfies MarketplaceSnapshot,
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
