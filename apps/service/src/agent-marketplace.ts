import { createHash, randomUUID } from 'node:crypto';
import {
  closeSync,
  constants,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { z } from 'zod';
import {
  builtInMarketplaceSources,
  fetchGitMarketplaceIndex,
  fetchRegistryMarketplaceIndex,
  fetchRegistryServer,
  fetchRegistryVersions,
  marketplaceEntryLimit,
  marketplaceText,
  normalizeMarketplaceRegistry,
} from './agent-marketplace-adapters';
import {
  createMarketplaceGitReader,
  type MarketplaceFetch,
  marketplaceCommit,
  marketplaceGitRef,
  marketplacePluginPath,
  marketplaceRecord,
  normalizeMarketplaceRepository,
  parseMarketplaceJson,
  type ReadMarketplaceGitIndex,
} from './agent-marketplace-git';
import { bundledMarketplaceSnapshots } from './agent-marketplace-seed';
import {
  type MarketplaceCatalogue,
  type MarketplaceComponent,
  type MarketplaceEntry,
  type MarketplaceEntryDetail,
  type MarketplaceResolvedEntry,
  type MarketplaceSnapshot,
  type MarketplaceSource,
  marketplaceEntrySchema,
  marketplaceSourceSchema,
} from './agent-marketplace-types';
import {
  availableMcp,
  inspectMarketplacePluginPackage,
  type MarketplacePluginPackage,
} from './agent-plugin-package';
import {
  clawDetail,
  isPublicSkillSource,
  previewClawSkill,
  previewRepositorySkill,
  publicSkillEntry,
  readClawPage,
  searchPublicSkills,
} from './public-skill-sources';

const ttl = 24 * 60 * 60 * 1000;
const maximumSourceCount = 32;
const maxSnapshotBytes = 64 * 1024 * 1024;
const maxSettingsBytes = 128 * 1024;
const maxManifestBytes = 256 * 1024;

export function marketplaceSingleComponent(
  entry: MarketplaceEntry,
): MarketplaceEntryDetail['components'] {
  const dist = entry.distribution;
  if (dist.type === 'clawhub' || dist.type === 'skills-sh')
    return {
      mcp: [],
      skills: [
        {
          name: dist.type === 'clawhub' ? dist.slug : dist.skillName,
          status: 'unknown',
          description: entry.description,
        },
      ],
    };
  if (dist.type === 'mcp-registry')
    return {
      mcp: [
        {
          name: dist.serverName,
          status:
            entry.compatibility === 'compatible'
              ? 'supported'
              : entry.compatibility === 'unsupported'
                ? 'unsupported'
                : 'unknown',
        },
      ],
      skills: [],
    };
  return undefined;
}

function previewComponents(
  inspected: MarketplacePluginPackage,
  partial: boolean,
): MarketplaceEntryDetail['components'] {
  const mcp: MarketplaceComponent[] = inspected.mcp.map((item) => ({
    name: item.name,
    status: !availableMcp(item) ? 'unsupported' : partial ? 'unknown' : 'supported',
    description: item.transport,
  }));
  const skills: MarketplaceComponent[] = inspected.skills.map(({ name, description }) => ({
    name,
    description: detailText(description, 512),
    status: partial ? 'unknown' : 'supported',
  }));
  for (const { code, component } of inspected.diagnostics) {
    if (!component) continue;
    const entries = code.startsWith('plugin_mcp_')
      ? mcp
      : code === 'plugin_skill_invalid' || code === 'plugin_skill_duplicate'
        ? skills
        : undefined;
    if (!entries) continue;
    const existing = entries.find(({ name }) => name === component);
    if (!existing) {
      if (!partial) entries.push({ name: component, status: 'unsupported', reason: code });
    } else if (existing.status === 'unsupported') {
      existing.reason = code;
    }
  }
  return { mcp, skills, ...(partial ? { partial: true } : {}) };
}
const snapshotSchema = z.object({
  nextCursor: z.string().max(2048).optional(),
  sourceId: z.string(),
  entries: z.array(marketplaceEntrySchema).max(marketplaceEntryLimit),
  syncedAt: z.number().int().nonnegative(),
  revision: z.string().regex(marketplaceCommit).optional(),
  indexPath: z.string().min(1).max(1024).optional(),
});
const retiredBuiltInSources = new Set(['codex', 'agent-skills']);
const sourceSettingsSchema = z.object({
  customSources: z.array(marketplaceSourceSchema).max(maximumSourceCount),
  disabledBuiltins: z
    .array(z.string())
    .max(builtInMarketplaceSources.length + retiredBuiltInSources.size),
});
type SourceSettings = z.infer<typeof sourceSettingsSchema>;
type RefreshOptions = { force?: boolean; signal?: AbortSignal };
type AddGitOptions = { ref?: string; indexPath?: string; signal?: AbortSignal };

function requireDirectory(path: string, create: boolean) {
  if (create && !lstatSync(path, { throwIfNoEntry: false })) {
    try {
      mkdirSync(path, { mode: 0o700 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
  }
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return false;
  if (!stat.isDirectory() || stat.isSymbolicLink() || relative(path, realpathSync.native(path)))
    throw Error('marketplace_store_unavailable');
  return true;
}

function readJSON(path: string, maxBytes: number) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return undefined;
  if (!stat.isFile() || stat.nlink !== 1 || relative(path, realpathSync.native(path)))
    throw Error('marketplace_store_unavailable');
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const opened = fstatSync(fd);
    if (
      !opened.isFile() ||
      opened.nlink !== 1 ||
      opened.dev !== stat.dev ||
      opened.ino !== stat.ino
    )
      throw Error('marketplace_store_unavailable');
    if (opened.size > maxBytes) throw Error('marketplace_response_limit');
    const bytes = readFileSync(fd);
    if (bytes.length !== opened.size) throw Error('marketplace_store_unavailable');
    return parseMarketplaceJson(bytes);
  } finally {
    closeSync(fd);
  }
}

function writeJSON(path: string, data: object, maxBytes: number) {
  const text = JSON.stringify(data);
  if (Buffer.byteLength(text) > maxBytes) throw Error('marketplace_response_limit');
  const temporary = join(dirname(path), `.market-write-${randomUUID()}`);
  const fd = openSync(temporary, 'wx', 0o600);
  try {
    try {
      writeFileSync(fd, text);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(temporary, path);
  } finally {
    if (lstatSync(temporary, { throwIfNoEntry: false })) unlinkSync(temporary);
  }
}

function sourceKey(location: MarketplaceSource['location']) {
  const parts =
    location.kind === 'git'
      ? [location.kind, location.uri, location.ref, location.indexPath]
      : [location.kind, location.uri];
  return `custom-${createHash('sha256').update(JSON.stringify(parts)).digest('hex')}`;
}

function refreshFailure(error: unknown) {
  const message = (error as Error)?.message;
  return /^marketplace_[a-z_]+$/u.test(message) ? message : 'marketplace_source_unavailable';
}

function snapshotSignal(signal?: AbortSignal, registry = false) {
  const timeout = AbortSignal.timeout(registry ? 600_000 : 180_000);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

function detailText(text: string | undefined, max: number) {
  return text === undefined
    ? undefined
    : marketplaceText(text.replace(/[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu, ' '), max);
}

/**
 * Trusted Host discovery. Directory snapshots contain browse metadata; the
 * selected version's inline Claude and Registry launch declarations are ephemeral.
 */
export function createAgentMarketplace(options: {
  profilePath: string;
  fetch?: MarketplaceFetch;
  readGitIndex?: ReadMarketplaceGitIndex;
  now?: () => number;
}) {
  const fetcher = options.fetch ?? fetch;
  const readGit = options.readGitIndex ?? createMarketplaceGitReader(options.profilePath, fetcher);
  const now = options.now ?? Date.now;
  const root = join(realpathSync.native(options.profilePath), 'marketplace');
  const cache = join(root, 'cache');
  const settingsPath = join(root, 'sources.json');
  try {
    if (requireDirectory(root, false) && requireDirectory(cache, false)) {
      for (const sourceId of retiredBuiltInSources) {
        const retired = join(cache, `${sourceId}.json`);
        if (lstatSync(retired, { throwIfNoEntry: false })?.isFile()) unlinkSync(retired);
      }
    }
  } catch {
    // Unreadable old caches are ignored by the catalogue and retried on the next open.
  }
  const bundled = new Map(
    bundledMarketplaceSnapshots.map((snapshot) => [snapshot.sourceId, snapshot]),
  );
  const snapshots = new Map<string, MarketplaceSnapshot | undefined>();
  const failures = new Map<string, string>();
  const pending = new Map<string, Promise<void>>();
  const epochs = new Map<string, number>();
  const remoteEntries = new Map<string, MarketplaceEntry>();
  function rememberEntry(entry: MarketplaceEntry) {
    remoteEntries.delete(entry.id);
    if (remoteEntries.size >= 4000) remoteEntries.delete(remoteEntries.keys().next().value!);
    remoteEntries.set(entry.id, entry);
  }
  const searches = new Map<string, { entries: MarketplaceEntry[]; time: number }>();
  const retryAt = new Map<string, number>();
  function checkRate(source: string) {
    const remaining = (retryAt.get(source) ?? 0) - now();
    if (remaining > 0)
      throw Object.assign(Error('marketplace_source_rate_limited'), { retryAfterMs: remaining });
  }
  function failedRemote(source: string, error: unknown) {
    const code = refreshFailure(error);
    if (code === 'marketplace_source_rate_limited')
      retryAt.set(source, now() + ((error as { retryAfterMs?: number }).retryAfterMs ?? 60_000));
    return code;
  }

  function readSettings(): SourceSettings {
    const empty = { customSources: [], disabledBuiltins: [] };
    if (!requireDirectory(root, false)) return empty;
    const raw = readJSON(settingsPath, maxSettingsBytes);
    if (raw === undefined) return empty;
    const settings = sourceSettingsSchema.safeParse(raw);
    if (!settings.success) throw Error('marketplace_sources_damaged');
    const ids = new Set<string>();
    for (const source of settings.data.customSources) {
      const { kind, uri } = source.location;
      const normalized =
        kind === 'git' ? normalizeMarketplaceRepository(uri) : normalizeMarketplaceRegistry(uri);
      if (
        normalized !== uri ||
        source.builtin ||
        isPublicSkillSource(source.type) ||
        sourceKey(source.location) !== source.id ||
        ids.has(source.id) ||
        (kind === 'git') === (source.type === 'mcp-registry')
      )
        throw Error('marketplace_sources_damaged');
      ids.add(source.id);
    }
    const disabledBuiltins = settings.data.disabledBuiltins.filter(
      (id) => !retiredBuiltInSources.has(id),
    );
    if (disabledBuiltins.length !== settings.data.disabledBuiltins.length) {
      settings.data.disabledBuiltins = disabledBuiltins;
      try {
        writeJSON(settingsPath, settings.data, maxSettingsBytes);
      } catch {
        // The remaining source settings still apply if the migration cannot be saved.
      }
    }
    return settings.data;
  }

  function sources() {
    try {
      const settings = readSettings();
      return [
        ...builtInMarketplaceSources.map((source) =>
          settings.disabledBuiltins.includes(source.id) ? { ...source, enabled: false } : source,
        ),
        ...settings.customSources,
      ];
    } catch {
      return [...builtInMarketplaceSources];
    }
  }

  const cachePath = (sourceId: string) => join(cache, `${sourceId}.json`);

  function readSnapshot(source: MarketplaceSource) {
    if (snapshots.has(source.id)) return snapshots.get(source.id);
    let snapshot: MarketplaceSnapshot | undefined;
    try {
      if (requireDirectory(root, false) && requireDirectory(cache, false)) {
        const raw = readJSON(cachePath(source.id), maxSnapshotBytes);
        const candidate = snapshotSchema.safeParse(raw);
        if (
          candidate.success &&
          candidate.data.sourceId === source.id &&
          candidate.data.entries.every(
            (entry) =>
              entry.sourceId === source.id &&
              entry.id === `${source.id}:${entry.upstreamId}` &&
              (isPublicSkillSource(source.type)
                ? source.type === 'clawhub' &&
                  entry.distribution.type === 'clawhub' &&
                  !!publicSkillEntry('clawhub', entry.upstreamId, entry.version) &&
                  entry.upstreamId === `${entry.distribution.owner}/${entry.distribution.slug}` &&
                  entry.distribution.version === entry.version
                : source.location.kind === 'http'
                  ? entry.distribution.type === 'mcp-registry' &&
                    entry.distribution.registryUrl === source.location.uri &&
                    entry.distribution.serverName === entry.upstreamId &&
                    entry.distribution.version === entry.version
                  : entry.distribution.type === 'git' || entry.distribution.type === 'unsupported'),
          ) &&
          new Set(candidate.data.entries.map(({ id }) => id)).size === candidate.data.entries.length
        )
          snapshot = candidate.data;
      }
    } catch {
      // A damaged cache does not prevent reading the bundled directory.
    }
    snapshot ??= bundled.get(source.id);
    snapshots.set(source.id, snapshot);
    return snapshot;
  }

  function writeSnapshot(snapshot: MarketplaceSnapshot, syncedAt = now()) {
    requireDirectory(root, true);
    requireDirectory(cache, true);
    const parsed = snapshotSchema.safeParse({ ...snapshot, syncedAt });
    if (!parsed.success) throw Error('marketplace_index_invalid');
    const candidate = parsed.data;
    writeJSON(cachePath(snapshot.sourceId), candidate, maxSnapshotBytes);
    snapshots.set(snapshot.sourceId, candidate);
    failures.delete(snapshot.sourceId);
  }

  function list(sourceId?: string | null): MarketplaceCatalogue {
    const entries: MarketplaceCatalogue['entries'] = [];
    const paged: MarketplaceCatalogue['entries'] = [];
    const errors: MarketplaceCatalogue['failures'] = [];
    const available = sources().map((source) => {
      const snapshot = readSnapshot(source);
      if (source.enabled && snapshot && (sourceId === undefined || sourceId === source.id)) {
        const target = source.type === 'clawhub' ? paged : entries;
        for (const entry of snapshot.entries) target.push(entry);
      }
      const code = failures.get(source.id);
      if (source.enabled && code) errors.push({ sourceId: source.id, code });
      return { ...source, lastSyncedAt: snapshot?.syncedAt, revision: snapshot?.revision };
    });
    return { sources: available, entries: entries.concat(paged), failures: errors };
  }

  const epoch = (sourceId: string) => epochs.get(sourceId) ?? 0;
  function retire(sourceId: string) {
    epochs.set(sourceId, epoch(sourceId) + 1);
    pending.delete(sourceId);
    failures.delete(sourceId);
    for (const key of searches.keys()) if (key.startsWith(`${sourceId}:`)) searches.delete(key);
    for (const key of remoteEntries.keys())
      if (key.startsWith(`${sourceId}:`)) remoteEntries.delete(key);
  }

  async function readSource(source: MarketplaceSource, signal: AbortSignal) {
    if (source.type === 'clawhub') {
      checkRate(source.id);
      return readClawPage(fetcher, signal);
    }
    if (source.location.kind === 'git') {
      const result = await fetchGitMarketplaceIndex(source, readGit, signal);
      if (result.type !== source.type) throw Error('marketplace_source_format_changed');
      return result.snapshot;
    }
    return fetchRegistryMarketplaceIndex(source, fetcher, signal);
  }

  async function refresh(sourceId?: string, refreshOptions?: RefreshOptions) {
    const available = sources();
    if (sourceId && !available.some(({ id }) => id === sourceId))
      throw Error('marketplace_source_missing');
    const selected = available.filter(
      (source) => source.enabled && (!sourceId || source.id === sourceId),
    );
    await Promise.all(
      selected.map(async (source) => {
        if (isPublicSkillSource(source.type) && refreshOptions?.force)
          for (const [key, page] of searches)
            if (key.startsWith(`${source.id}:`)) page.time = -Infinity;
        if (source.type === 'skills-sh') return;
        const existing = pending.get(source.id);
        if (existing) return existing;
        const lastSync = readSnapshot(source)?.syncedAt;
        const age = lastSync === undefined ? undefined : now() - lastSync;
        if (!refreshOptions?.force && age !== undefined && age >= 0 && age < ttl) return undefined;
        const generation = epoch(source.id);
        const signal = snapshotSignal(refreshOptions?.signal, source.type === 'mcp-registry');
        const operation = (async () => {
          try {
            const snapshot = await readSource(source, signal);
            signal.throwIfAborted();
            if (generation === epoch(source.id)) writeSnapshot(snapshot);
          } catch (error) {
            if (generation === epoch(source.id) && !refreshOptions?.signal?.aborted)
              failures.set(source.id, failedRemote(source.id, error));
          }
        })();
        pending.set(source.id, operation);
        try {
          await operation;
        } finally {
          if (pending.get(source.id) === operation) pending.delete(source.id);
        }
        return undefined;
      }),
    );
    refreshOptions?.signal?.throwIfAborted();
    return list();
  }

  function confirmSourceAdmission(sourceId: string) {
    const settings = readSettings();
    if (settings.customSources.some(({ id }) => id === sourceId))
      throw Error('marketplace_source_exists');
    if (settings.customSources.length >= maximumSourceCount)
      throw Error('marketplace_source_limit');
    return settings;
  }

  function remember(source: MarketplaceSource, snapshot: MarketplaceSnapshot) {
    const settings = confirmSourceAdmission(source.id);
    requireDirectory(root, true);
    writeSnapshot(snapshot);
    try {
      writeJSON(
        settingsPath,
        { ...settings, customSources: [...settings.customSources, source] },
        maxSettingsBytes,
      );
    } catch (error) {
      snapshots.delete(source.id);
      throw error;
    }
    return { ...list(source.id), addedSourceId: source.id };
  }

  async function addGitSource(repository: string, addOptions?: AddGitOptions) {
    const uri = normalizeMarketplaceRepository(repository);
    const ref = addOptions?.ref?.trim();
    const indexPath = addOptions?.indexPath?.trim();
    const location: MarketplaceSource['location'] = {
      kind: 'git',
      uri,
      ref: ref ? marketplaceGitRef(ref) : undefined,
      indexPath: indexPath ? marketplacePluginPath(indexPath) : undefined,
    };
    if (indexPath && !location.indexPath) throw Error('marketplace_index_path_invalid');
    const source: MarketplaceSource = {
      id: sourceKey(location),
      name: uri,
      type: 'codex',
      location,
      enabled: true,
      builtin: false,
    };
    confirmSourceAdmission(source.id);
    const signal = snapshotSignal(addOptions?.signal);
    const result = await fetchGitMarketplaceIndex(source, readGit, signal);
    signal.throwIfAborted();
    return remember({ ...source, name: result.name, type: result.type }, result.snapshot);
  }

  async function addRegistrySource(address: string, signal?: AbortSignal) {
    const uri = normalizeMarketplaceRegistry(address);
    const location: MarketplaceSource['location'] = { kind: 'http', uri };
    const source: MarketplaceSource = {
      id: sourceKey(location),
      name: new URL(uri).hostname,
      type: 'mcp-registry',
      location,
      enabled: true,
      builtin: false,
    };
    confirmSourceAdmission(source.id);
    const bounded = snapshotSignal(signal, true);
    const snapshot = await readSource(source, bounded);
    bounded.throwIfAborted();
    return remember(source, snapshot);
  }

  function setSourceEnabled(sourceId: string, enabled: boolean) {
    const settings = readSettings();
    const isBuiltin = builtInMarketplaceSources.some(({ id }) => id === sourceId);
    if (!isBuiltin && !settings.customSources.some(({ id }) => id === sourceId))
      throw Error('marketplace_source_missing');
    const disabledBuiltins = settings.disabledBuiltins.filter((id) => id !== sourceId);
    if (isBuiltin && !enabled) disabledBuiltins.push(sourceId);
    const customSources = settings.customSources.map((source) =>
      source.id === sourceId ? { ...source, enabled } : source,
    );
    requireDirectory(root, true);
    writeJSON(settingsPath, { disabledBuiltins, customSources }, maxSettingsBytes);
    retire(sourceId);
    return list();
  }

  function removeSource(sourceId: string) {
    const settings = readSettings();
    const customSources = settings.customSources.filter(({ id }) => id !== sourceId);
    if (customSources.length === settings.customSources.length)
      throw Error('marketplace_source_not_removable');
    writeJSON(settingsPath, { ...settings, customSources }, maxSettingsBytes);
    retire(sourceId);
    snapshots.delete(sourceId);
    try {
      if (requireDirectory(cache, false)) unlinkSync(cachePath(sourceId));
    } catch {
      // The cache is no longer reachable through a registered source.
    }
    return list();
  }

  function selectedSource(entryId: string) {
    const separator = entryId.indexOf(':');
    if (separator < 1) throw Error('marketplace_entry_missing');
    const source = sources().find(
      ({ id, enabled }) => enabled && id === entryId.slice(0, separator),
    );
    if (!source) throw Error('marketplace_entry_missing');
    return { source, upstreamId: entryId.slice(separator + 1) };
  }

  function selectedSnapshot(entryId: string, source: MarketplaceSource, upstreamId: string) {
    const snapshot = readSnapshot(source);
    const entry =
      remoteEntries.get(entryId) ??
      snapshot?.entries.find(
        (entry) => entry.id === entryId || entry.previousUpstreamIds?.includes(upstreamId),
      );
    if (!entry) throw Error('marketplace_entry_missing');
    return { entry, snapshot };
  }

  async function describe(
    entryId: string,
    requestSignal?: AbortSignal,
  ): Promise<MarketplaceEntryDetail> {
    const { source, upstreamId } = selectedSource(entryId);
    const { entry, snapshot } = selectedSnapshot(entryId, source, upstreamId);
    const fallback: MarketplaceEntryDetail = {
      entryId,
      name: detailText(entry.name, 300) ?? entry.upstreamId,
      description: detailText(entry.description, 1000),
      version: detailText(entry.version, 300),
      componentTypes: entry.componentTypes,
      author: detailText(entry.author, 128),
      ...(isPublicSkillSource(source.type) && {
        listingUrl: publicSkillEntry(source.type, entry.upstreamId)?.homepage,
      }),
      components: marketplaceSingleComponent(entry),
    };
    const signal = snapshotSignal(requestSignal);
    signal.throwIfAborted();
    const distribution = entry.distribution;
    if (distribution.type === 'skills-sh') {
      const generation = epoch(source.id);
      const preview = await previewRepositorySkill(distribution, readGit, signal).catch(
        () => undefined,
      );
      signal.throwIfAborted();
      if (generation !== epoch(source.id)) throw Error('marketplace_entry_changed');
      if (!preview) return fallback;
      rememberEntry({ ...entry, distribution: { ...distribution, commit: preview.revision } });
      return {
        ...fallback,
        description: preview.component.description ?? fallback.description,
        components: { skills: [preview.component], mcp: [] },
      };
    }
    if (distribution.type === 'clawhub') {
      const generation = epoch(source.id);
      const current = await readClawDetail(distribution, signal).catch((error) => {
        signal.throwIfAborted();
        if ((error as Error).message === 'marketplace_entry_changed') throw error;
        return undefined;
      });
      if (generation !== epoch(source.id)) throw Error('marketplace_entry_changed');
      if (!current) return fallback;
      const pinned = distribution.version ? distribution : current.distribution;
      if (pinned.type !== 'clawhub') throw Error('marketplace_entry_changed');
      const component = await previewClawSkill(pinned, fetcher, signal).catch((error) => {
        failedRemote(source.id, error);
        signal.throwIfAborted();
        return undefined;
      });
      if (generation !== epoch(source.id)) throw Error('marketplace_entry_changed');
      if (!distribution.version) rememberEntry(current);
      return {
        ...fallback,
        version: entry.version ?? current.version,
        description: current.description ?? fallback.description,
        ...(component && { components: { skills: [component], mcp: [] } }),
      };
    }
    const generation = epoch(source.id);
    const assertCurrent = () => {
      signal.throwIfAborted();
      if (generation !== epoch(source.id) || readSnapshot(source) !== snapshot)
        throw Error('marketplace_entry_changed');
    };
    if (distribution.type === 'mcp-registry') {
      const listingSignal = AbortSignal.any([signal, AbortSignal.timeout(20_000)]);
      const registryVersions = await fetchRegistryVersions(
        distribution,
        fetcher,
        listingSignal,
      ).catch(() => undefined);
      assertCurrent();
      if (registryVersions === undefined) return fallback;
      const labels = registryVersions.versions
        .map((version) => detailText(version, 255))
        .filter((version) => version !== undefined);
      return {
        ...fallback,
        registryVersions: [...new Set(labels)],
        ...(registryVersions.component && {
          components: { mcp: [registryVersions.component], skills: [] },
        }),
      };
    }
    if (distribution.type !== 'git') return fallback;
    const format = source.type === 'claude' ? 'claude' : 'codex';
    const manifests = ['plugin.json', `.${format}-plugin/plugin.json`];
    const prefix = distribution.path ? marketplacePluginPath(distribution.path) : undefined;
    if (prefix !== distribution.path) throw Error('marketplace_plugin_path_invalid');
    const indexPaths = prefix ? manifests.map((path) => `${prefix}/${path}`) : manifests;
    const result = await readGit({
      repository: distribution.repository,
      ref: distribution.commit ?? distribution.ref,
      indexPaths,
      maximumBlobBytes: maxManifestBytes,
      signal,
    });
    assertCurrent();
    if (
      !marketplaceCommit.test(result.revision) ||
      (distribution.commit !== undefined && distribution.commit !== result.revision)
    )
      throw Error('marketplace_entry_changed');
    const manifestIndex = indexPaths.findIndex((path) => result.indexes.has(path));
    const manifestPath = manifests[manifestIndex];
    const blob = indexPaths[manifestIndex];
    const files = new Map<string, Uint8Array>();
    let presentation: Record<string, unknown> | undefined;
    if (manifestPath !== undefined && blob !== undefined) {
      const raw = marketplaceRecord(result.indexes.get(blob));
      if (!raw) throw Error('plugin_manifest_invalid');
      if (manifestPath !== 'plugin.json') presentation = marketplaceRecord(raw.interface);
      files.set(manifestPath, Buffer.from(JSON.stringify(raw)));
    }
    const claudeEntry =
      format === 'claude' && manifestPath !== 'plugin.json'
        ? (await resolve(entryId, signal)).claudeEntry
        : undefined;
    assertCurrent();
    if (!files.size && !claudeEntry) return fallback;
    const options = { format, claudeEntry, claudeSourceAtRoot: !prefix } as const;
    let inspected = inspectMarketplacePluginPackage(files, options);
    let partial = true;
    const metadataSignal = AbortSignal.any([signal, AbortSignal.timeout(15_000)]);
    try {
      const metadata = await readGit({
        repository: distribution.repository,
        ref: result.revision,
        signal: metadataSignal,
        maximumBlobBytes: maxManifestBytes,
        indexPaths: [],
        previewFiles: {
          root: prefix ?? '',
          select(paths) {
            const available = new Set(paths);
            const needed = new Set<string>();
            // Let the same format reader choose default and manifest-declared component paths.
            inspectMarketplacePluginPackage(
              {
                size: available.size,
                keys: () => available.keys(),
                has: (path) => available.has(path) || files.has(path),
                get(path) {
                  if (!files.has(path) && available.has(path)) needed.add(path);
                  return files.get(path);
                },
              },
              options,
            );
            return [...needed].sort(
              (a, b) => Number(a.endsWith('SKILL.md')) - Number(b.endsWith('SKILL.md')),
            );
          },
        },
      });
      if (metadata.revision !== result.revision) throw Error('marketplace_entry_changed');
      for (const [path, bytes] of metadata.indexes) {
        if (bytes instanceof Uint8Array && !files.has(path)) files.set(path, bytes);
      }
      inspected = inspectMarketplacePluginPackage(files, options);
      partial = metadata.partial === true;
    } catch (error) {
      if ((error as Error).message === 'marketplace_entry_changed') throw error;
      // Keep exact manifest metadata when the optional component listing cannot be read.
    }
    assertCurrent();
    const { name, description, version } = inspected.manifest;
    const examples = Array.isArray(presentation?.defaultPrompt)
      ? presentation.defaultPrompt
          .slice(0, 2)
          .flatMap((value) => (typeof value === 'string' ? (detailText(value, 300) ?? []) : []))
      : [];
    const componentTypes = new Set(fallback.componentTypes);
    if (inspected.mcp.length) componentTypes.add('mcp');
    if (inspected.skills.length) componentTypes.add('skill');
    return {
      entryId,
      name: detailText(name, 300) ?? fallback.name,
      description:
        detailText(
          typeof presentation?.longDescription === 'string'
            ? presentation.longDescription
            : description,
          1000,
        ) ?? fallback.description,
      ...(examples.length ? { examples } : {}),
      version: detailText(version, 300) ?? fallback.version,
      componentTypes: componentTypes.size ? [...componentTypes] : undefined,
      author: detailText(inspected.manifest.author?.name, 128) ?? fallback.author,
      components: previewComponents(inspected, partial),
    };
  }

  async function resolve(
    entryId: string,
    requestSignal?: AbortSignal,
    latest = false,
  ): Promise<MarketplaceResolvedEntry> {
    const { source, upstreamId } = selectedSource(entryId);
    if (isPublicSkillSource(source.type)) {
      const entry = latest
        ? publicSkillEntry(source.type, upstreamId)
        : selectedSnapshot(entryId, source, upstreamId).entry;
      if (!entry || entry.distribution.type !== source.type)
        throw Error('marketplace_entry_missing');
      if (entry.distribution.type === 'skills-sh') return { entry };
      const generation = epoch(source.id);
      const fresh = await readClawDetail(entry.distribution, snapshotSignal(requestSignal));
      if (epoch(source.id) !== generation) throw Error('marketplace_entry_changed');
      return { entry: !latest && entry.version ? entry : fresh };
    }
    if (latest && source.location.kind === 'git') {
      const refreshed = await refresh(source.id, { force: true, signal: requestSignal });
      const failure = refreshed.failures.find(({ sourceId }) => sourceId === source.id);
      if (failure) throw Error(failure.code);
      return resolve(entryId, requestSignal);
    }
    const { entry, snapshot } = selectedSnapshot(entryId, source, upstreamId);
    if (entry.distribution.type === 'unsupported') throw Error(entry.distribution.reason);
    const signal = snapshotSignal(requestSignal);
    const generation = epoch(source.id);
    const current = () => {
      signal.throwIfAborted();
      if (generation !== epoch(source.id)) throw Error('marketplace_entry_changed');
    };
    current();
    if (entry.distribution.type === 'mcp-registry') {
      const result = await fetchRegistryServer(entry.distribution, fetcher, signal, latest);
      current();
      return {
        entry: latest
          ? {
              ...entry,
              version: result.version,
              distribution: { ...entry.distribution, version: result.version },
            }
          : entry,
        registryServer: result.server,
      };
    }
    if (source.location.kind === 'git') {
      const pinned =
        snapshot?.revision && snapshot.indexPath
          ? { revision: snapshot.revision, indexPath: snapshot.indexPath }
          : undefined;
      const result = await fetchGitMarketplaceIndex(source, readGit, signal, pinned);
      current();
      const exact = result.entries.find(({ id }) => id === entry.id)?.distribution;
      const rawEntry = result.rawRows.get(entry.upstreamId);
      const original = entry.distribution;
      if (
        exact?.type !== 'git' ||
        original.type !== 'git' ||
        !rawEntry ||
        exact.repository !== original.repository ||
        exact.commit !== original.commit ||
        exact.ref !== original.ref ||
        exact.path !== original.path
      )
        throw Error('marketplace_entry_changed');
      return { entry, ...(source.type === 'claude' ? { claudeEntry: rawEntry } : {}) };
    }
    return { entry };
  }

  async function readClawDetail(
    dist: Extract<MarketplaceEntry['distribution'], { type: 'clawhub' }>,
    signal: AbortSignal,
  ) {
    checkRate('clawhub');
    try {
      return await clawDetail(dist, fetcher, signal);
    } catch (error) {
      failedRemote('clawhub', error);
      throw error;
    }
  }
  async function browse(
    query: { search?: string; sourceId?: string; component?: string },
    signal: AbortSignal,
  ) {
    const sourceId = query.sourceId ?? sources().find((s) => s.enabled)?.id;
    const catalogue = list(sourceId ?? null);
    const source = catalogue.sources.find((s) => s.enabled && s.id === sourceId);
    const matches = new Set<string>();
    const q = query.search?.trim() ?? '';
    if (!source || !isPublicSkillSource(source.type) || q.length < 2 || query.component === 'mcp')
      return { catalogue, matches };
    const generation = epoch(source.id);
    const key = `${source.id}:${q}`;
    let page = searches.get(key);
    if (!page || now() - page.time > 300_000) {
      try {
        checkRate(source.id);
        const found = await searchPublicSkills(source.type, q, fetcher, signal);
        signal.throwIfAborted();
        if (epoch(source.id) !== generation) throw Error('marketplace_entry_changed');
        page = { entries: found, time: now() };
        if (searches.size >= 100) searches.delete(searches.keys().next().value!);
        searches.set(key, page);
      } catch (error) {
        signal.throwIfAborted();
        if (epoch(source.id) !== generation) throw Error('marketplace_entry_changed');
        const code = failedRemote(source.id, error);
        if (!catalogue.failures.some((f) => f.sourceId === source.id))
          catalogue.failures.push({ sourceId: source.id, code });
      }
    }
    const entries = new Map(catalogue.entries.map((entry) => [entry.id, entry]));
    for (const entry of page?.entries ?? []) {
      matches.add(entry.id);
      entries.set(entry.id, entry);
      const retained = remoteEntries.get(entry.id);
      if (!retained || (entry.version && entry.version !== retained.version)) rememberEntry(entry);
    }
    return { catalogue: { ...catalogue, entries: [...entries.values()] }, matches };
  }
  function clawCursor() {
    const source = sources().find((s) => s.id === 'clawhub' && s.enabled);
    return source && readSnapshot(source)?.nextCursor;
  }
  async function moreClaw(signal: AbortSignal) {
    const { source } = selectedSource('clawhub:');
    const prior = readSnapshot(source);
    if (!prior?.nextCursor) return;
    checkRate(source.id);
    const generation = epoch(source.id);
    try {
      const page = await readClawPage(fetcher, signal, prior.nextCursor);
      signal.throwIfAborted();
      if (epoch(source.id) !== generation || readSnapshot(source) !== prior) return;
      if (page.nextCursor === prior.nextCursor) throw Error('marketplace_index_invalid');
      const merged = new Map(prior.entries.map((e) => [e.id, e]));
      for (const e of page.entries) merged.set(e.id, e);
      writeSnapshot({ ...page, entries: [...merged.values()] }, prior.syncedAt);
    } catch (error) {
      failedRemote(source.id, error);
      throw error;
    }
  }
  return {
    list,
    browse,
    clawCursor,
    moreClaw,
    refresh,
    addGitSource,
    addRegistrySource,
    removeSource,
    setSourceEnabled,
    describe,
    resolve: (entryId: string, signal?: AbortSignal) => resolve(entryId, signal),
    resolveLatest: (entryId: string, signal?: AbortSignal) => resolve(entryId, signal, true),
  };
}
