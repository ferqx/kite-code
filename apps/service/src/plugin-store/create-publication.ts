import { randomUUID } from 'node:crypto';
import {
  type BigIntStats,
  closeSync,
  fsyncSync,
  lstatSync,
  openSync,
  readdirSync,
  renameSync,
  rmSync,
  unlinkSync,
} from 'node:fs';
import { join } from 'node:path';
import { managedPluginMcpServerId } from '@kite-ai/agent/mcp-entry';
import {
  canSwitchAppRelease,
  matchesMarketplaceAppContext,
  previewAppVersion,
} from '../agent-marketplace-apps';
import { digestPluginFile } from '../agent-plugin-files';
import {
  inspectAgentPluginPackage,
  inspectMarketplacePluginPackage,
  marketplacePluginPackageOptions,
} from '../agent-plugin-package';
import { registryInspection } from '../agent-plugin-registry';
import type { createPluginFiles } from './create-plugin-files';
import {
  allowedGitSource,
  assertPublicationBudget,
  assertWorkspace,
  checkDirectory,
  componentDisabled,
  digestPattern,
  directory,
  fail,
  fsyncDirectory,
  idFor,
  idForMarketplace,
  idPattern,
  importContextPath,
  type MarketplaceCurrentIdentity,
  type MarketplacePluginPublication,
  type MarketplacePluginRemoval,
  type MarketplacePluginUpdatePublication,
  type MarketplacePublicationIdentity,
  objectPattern,
  type PackageBytes,
  type PluginComponentToggle,
  packageFormat,
  privateDirectory,
  project,
  put,
  type RecordEntry,
  repoName,
  repositoryMetadata,
  repositoryPattern,
  revisionPattern,
  type SnapshotProvenance,
  safePath,
  sameSnapshotNode,
  sha256,
  storeJSON,
  validComponentSelection,
  validMarketplaceId,
  validRecord,
  verifiedBytes,
  withPublicationTimes,
} from './shared';

export function createPublication(pluginFiles: ReturnType<typeof createPluginFiles>) {
  const {
    read,
    sourceRegistration,
    writeRoot,
    root,
    installed,
    records,
    readDiscardIntent,
    removeFiles,
    legacyFolders,
    discardPluginData,
    privateRoot,
    pathFor,
    verifySnapshotForLaunch,
    versionsPath,
    park,
    currentPath,
    marketPath,
    readCurrent,
    sourceRevision,
    repositoryClaim,
    provenanceFiles,
    verifySnapshotSteps,
    statePath,
  } = pluginFiles;

  function publish(
    input: PackageBytes,
    workspaceId?: string,
    update?: { id: string; revision: string },
    progress?: (completed: number, total: number) => void,
    beforeCommit?: () => void,
    stageUpdate?: (publication: MarketplacePluginUpdatePublication) => void,
  ) {
    assertWorkspace(workspaceId);
    const marketplace = input.marketplace;
    if (
      !revisionPattern.test(input.revision) ||
      (marketplace
        ? !validMarketplaceId(marketplace.entryId) ||
          (marketplace.registry
            ? input.source !== marketplace.registry.registryUrl
            : !allowedGitSource(input.source))
        : !repositoryPattern.test(input.source))
    )
      fail('plugin_source_invalid');
    const id = marketplace ? idForMarketplace(marketplace.entryId) : idFor(input.source);
    const registration = marketplace ? read(id) : sourceRegistration(input.source);
    if (registration.kind === 'damaged') fail('plugin_store_current_damaged');
    if (registration.kind === 'unsupported') fail('plugin_store_current_unsupported');
    const previous = registration.kind === 'ready' ? registration.entry : undefined;
    const folder = previous?.repositoryDirectory ?? (marketplace ? id : repoName(input.source));
    safePath(folder);
    if (folder.toLowerCase() === privateDirectory) fail('plugin_repository_conflict');
    if (
      update &&
      (!previous ||
        id !== update.id ||
        previous.revision !== update.revision ||
        (!marketplace && previous.ref !== input.ref))
    )
      fail('plugin_update_changed');
    if (previous && !update && previous.revision !== input.revision)
      fail('plugin_update_requires_confirmation');

    const registry = marketplace?.registry && registryInspection(marketplace.registry);
    if (!matchesMarketplaceAppContext(marketplace?.entryId, registry?.context))
      fail('plugin_source_invalid');
    if (
      update &&
      previous &&
      registry &&
      !canSwitchAppRelease(marketplace?.entryId, previous, registry, 'update')
    )
      fail('plugin_update_changed');
    if (registry && (registry.revision !== input.revision || input.files.size > 0))
      fail('plugin_source_invalid');
    if (
      update &&
      previous &&
      registry &&
      previewAppVersion(marketplace?.entryId, previous.revision) === registry.context.version
    )
      return installed(previous);
    const marketOptions =
      marketplace?.options && marketplacePluginPackageOptions(marketplace.options);
    const marketPackage =
      registry ?? (marketOptions && inspectMarketplacePluginPackage(input.files, marketOptions));
    const inspected = marketPackage ?? inspectAgentPluginPackage(input.files);
    const { manifest, skills, mcp, diagnostics } = inspected;
    const storedFormat =
      !marketPackage || marketPackage.format === 'agent-plugins'
        ? packageFormat
        : marketPackage.format;
    const importContext = marketplace
      ? JSON.stringify(registry?.context ?? marketOptions)
      : undefined;
    if (importContext !== undefined && Buffer.byteLength(importContext) > 256 * 1024)
      fail('plugin_store_limit');
    writeRoot();
    const target = join(root, folder);
    const occupied = readdirSync(root).some((name) => name.toLowerCase() === folder.toLowerCase());
    if (occupied && !previous?.repositoryDirectory) fail('plugin_repository_conflict');
    const prepared = [...input.files.keys()].sort();
    const folded = new Map<string, string>();
    for (const path of prepared) {
      const parts = safePath(path);
      if (parts[0]!.toLowerCase() === repositoryMetadata) fail('plugin_package_path_invalid');
      for (let i = 1; i <= parts.length; i++) {
        const prefix = parts.slice(0, i).join('/');
        const key = prefix.toLowerCase().normalize('NFC');
        if (folded.has(key) && folded.get(key) !== prefix) fail('plugin_package_path_invalid');
        folded.set(key, prefix);
      }
    }
    if (previous?.revision === input.revision && (!update || !marketplace)) {
      const files = prepared.map((path) => [path, digestPluginFile(input.files, path)]);
      if (importContext !== undefined) files.push([importContextPath, sha256(importContext)]);
      if (previous.content !== sha256(JSON.stringify(files))) fail('plugin_inspection_changed');
      return installed(previous);
    }
    const existing = records(true);
    if (!previous && existing.length >= 96) fail('plugin_store_limit');
    if (!marketplace || !previous) {
      const discard = previous ? undefined : readDiscardIntent(id);
      if (discard !== undefined && read(id).kind !== 'absent') fail('plugin_removed_data_pending');
      const cleaned = removeFiles(id, previous ? [] : legacyFolders(id));
      if (discard !== undefined) {
        if (!cleaned) fail('plugin_removed_files_pending');
        discardPluginData(id, discard);
      }
    }
    const stage = directory(join(privateRoot(), `.install-${randomUUID()}`));
    const files: SnapshotProvenance['files'] = [];
    let lastReport = 0;
    try {
      if (prepared.length) progress?.(0, prepared.length);
      for (const path of prepared) {
        const parts = safePath(path);
        let base = stage;
        for (const part of parts.slice(0, -1)) base = directory(join(base, part));
        const fd = openSync(join(base, parts.at(-1)!), 'wx', 0o600);
        try {
          files.push([path, digestPluginFile(input.files, path, fd)]);
          fsyncSync(fd);
        } finally {
          closeSync(fd);
        }
        const now = Date.now();
        if (now - lastReport >= 200 || files.length === prepared.length) {
          progress?.(files.length, prepared.length);
          lastReport = now;
        }
      }
      if (importContext !== undefined) files.push([importContextPath, sha256(importContext)]);
      const content = sha256(JSON.stringify(files));
      if (previous?.revision === input.revision && previous.content === content)
        return installed(previous);
      const digests = new Map(files);
      const entry: RecordEntry = {
        manifest,
        skills,
        diagnostics,
        mcp: mcp.map(({ stdio: _configuration, ...part }) => part),
        ...(previous?.enabled === false
          ? { enabled: false as const, format: 2 as const }
          : { format: 1 as const }),
        ...(previous?.disabledComponents
          ? { disabledComponents: previous.disabledComponents }
          : {}),
        packageFormat: storedFormat,
        id,
        ...(marketplace && marketPackage
          ? { marketplaceEntryId: marketplace.entryId, metadataPaths: marketPackage.metadataPaths }
          : {}),
        ...(marketplace && previous
          ? { previousObject: `${previous.revision}-${previous.content}` }
          : {}),
        ...(registry ? { credentialInstance: previous?.credentialInstance ?? randomUUID() } : {}),
        source: input.source,
        revision: input.revision,
        ...(input.ref !== undefined ? { ref: input.ref } : {}),
        repositoryDirectory: folder,
        content,
        skillDigests: Object.fromEntries(
          skills.map((skill) => [skill.name, digests.get(skill.path)!]),
        ),
        activation: randomUUID(),
      };
      assertPublicationBudget(entry, previous, existing);

      const metadata = directory(join(stage, repositoryMetadata));
      if (importContext !== undefined) put(join(stage, importContextPath), importContext);
      const provenance: SnapshotProvenance = {
        format: 1,
        packageFormat: storedFormat,
        source: input.source,
        ...(input.ref !== undefined ? { ref: input.ref } : {}),
        revision: input.revision,
        content,
        files,
      };
      storeJSON(join(metadata, 'files.json'), provenance);
      if (marketplace) storeJSON(join(metadata, 'current.json'), entry);
      put(join(metadata, 'owner'), `${entry.id}:${entry.revision}:${entry.content}`);
      fsyncDirectory(metadata);
      fsyncDirectory(stage);
      if (marketplace) {
        if (!previous) {
          if (readDiscardIntent(id) !== undefined) fail('plugin_removed_data_pending');
          // A new registration and its first immutable version appear together.
          const container = directory(join(privateRoot(), `.publish-${randomUUID()}`));
          try {
            const snapshots = directory(join(container, 'versions'));
            const state = directory(join(container, repositoryMetadata));
            put(join(state, 'owner'), `${id}:marketplace`);
            renameSync(stage, join(snapshots, `${entry.revision}-${entry.content}`));
            fsyncDirectory(snapshots);
            const installedEntry = withPublicationTimes(entry, undefined, Date.now());
            storeJSON(join(state, 'current.json'), installedEntry);
            fsyncDirectory(container);
            renameSync(container, target);
            fsyncDirectory(root);
            return installed(installedEntry);
          } finally {
            if (checkDirectory(container)) rmSync(container, { recursive: true });
          }
        } else {
          const snapshot = pathFor(entry);
          if (lstatSync(snapshot, { throwIfNoEntry: false })) verifySnapshotForLaunch(entry, '');
          else renameSync(stage, snapshot);
          fsyncDirectory(versionsPath(entry.id));
          if (stageUpdate) {
            stageUpdate({
              kind: 'update',
              ...marketplacePublicationIdentity(previous, entry),
            });
            return project(previous);
          }
          // This single pointer switches publication. Existing runs keep their versioned paths.
          beforeCommit?.();
          const installedEntry = withPublicationTimes(entry, previous, Date.now());
          storeJSON(join(target, repositoryMetadata, 'current.json'), installedEntry);
          return installed(installedEntry);
        }
      }
      beforeCommit?.();
      if (!previous && readDiscardIntent(id) !== undefined) fail('plugin_removed_data_pending');
      const installedEntry = withPublicationTimes(entry, previous, Date.now());
      storeJSON(join(metadata, 'current.json'), installedEntry);
      const parked = previous?.repositoryDirectory ? park(target, id) : undefined;
      try {
        renameSync(stage, target);
      } catch (error) {
        if (parked) renameSync(parked, target);
        throw error;
      }
      fsyncDirectory(root);
      if (previous && !previous.repositoryDirectory) {
        // The new directory and its record are already committed together.
        // If withdrawing the legacy record fails, prefer the new record on reads.
        try {
          unlinkSync(currentPath(id));
          fsyncDirectory(marketPath(id));
        } catch {
          // Legacy originals remain readable until their user explicitly removes this plugin.
        }
      }
      if (parked) removeFiles(id);
      return installed(installedEntry);
    } finally {
      if (checkDirectory(stage)) rmSync(stage, { recursive: true });
    }
  }

  function marketplaceCurrentIdentity(current: RecordEntry): MarketplaceCurrentIdentity {
    return {
      pluginId: current.id,
      previousRevision: current.revision,
      previousContent: current.content,
      previousActivation: current.activation ?? null,
    };
  }

  function marketplacePublicationIdentity(
    current: RecordEntry,
    candidate: RecordEntry,
  ): MarketplacePublicationIdentity {
    return {
      ...marketplaceCurrentIdentity(current),
      candidateRevision: candidate.revision,
      candidateContent: candidate.content,
    };
  }

  function currentMarketplaceVersion(pluginId: string, expectedRevision: string): RecordEntry {
    if (!idPattern.test(pluginId)) return fail('plugin_id_invalid');
    const current = readCurrent(pluginId);
    if (
      current.kind !== 'ready' ||
      current.entry.id !== pluginId ||
      !current.entry.marketplaceEntryId ||
      current.entry.revision !== expectedRevision
    )
      return fail('plugin_update_changed');
    return current.entry;
  }

  function marketplacePublicationCurrent(publication: MarketplaceCurrentIdentity): RecordEntry {
    const current = currentMarketplaceVersion(publication.pluginId, publication.previousRevision);
    if (
      current.content !== publication.previousContent ||
      (current.activation ?? null) !== publication.previousActivation
    )
      return fail('plugin_update_changed');
    return current;
  }

  function currentMarketplaceSource(
    current: RecordEntry,
    source: { pluginId: string; serverId: string; workspaceId: string; revision: string },
  ) {
    return (
      current.id === source.pluginId &&
      current.enabled !== false &&
      current.mcp.some(
        ({ name }) =>
          !componentDisabled(current, 'mcp', name) &&
          managedPluginMcpServerId(current.id, name) === source.serverId,
      ) &&
      sourceRevision(current, source.workspaceId) === source.revision
    );
  }

  function setPluginEnabled(entry: RecordEntry, enabled: boolean): RecordEntry {
    const { enabled: _disabled, activations: _legacy, ...installedEntry } = entry;
    return {
      ...installedEntry,
      ...(enabled ? { format: 1 } : { format: 2, enabled: false }),
      activation: randomUUID(),
    };
  }

  function toggleComponent(
    entry: RecordEntry,
    input: Pick<PluginComponentToggle, 'component' | 'name' | 'enabled'>,
  ) {
    const { component, name, enabled } = input;
    const components = component === 'mcp' ? entry.mcp : entry.skills;
    if (entry.enabled === false || !components.some((item) => item.name === name))
      return fail('plugin_component_unavailable');
    const { disabledComponents, ...installedEntry } = entry;
    const disabled = new Set(disabledComponents?.[component]);
    if (enabled) disabled.delete(name);
    else disabled.add(name);
    const preferences = { ...disabledComponents };
    if (disabled.size) preferences[component] = [...disabled];
    else delete preferences[component];
    if (!validComponentSelection(preferences)) return fail('plugin_store_limit');
    return {
      ...installedEntry,
      ...(Object.keys(preferences).length ? { disabledComponents: preferences } : {}),
    };
  }

  function isExactParkedRemoval(removal: MarketplacePluginRemoval, target: string) {
    const id = removal.pluginId;
    const metadata = join(target, repositoryMetadata);
    try {
      if (
        ![root, join(root, privateDirectory), target, metadata].every(checkDirectory) ||
        repositoryClaim(id, target) !== `${id}:marketplace`
      )
        return false;
      const entry: unknown = JSON.parse(
        verifiedBytes(join(metadata, 'current.json'), 131072).toString('utf8'),
      );
      return (
        validRecord(entry, id) &&
        entry.marketplaceEntryId !== undefined &&
        entry.repositoryDirectory === id &&
        entry.revision === removal.previousRevision &&
        entry.content === removal.previousContent &&
        (entry.activation ?? null) === removal.previousActivation &&
        sha256(JSON.stringify(entry)) === removal.previousRecord
      );
    } catch {
      return false;
    }
  }

  function marketplacePublicationCandidate(
    current: RecordEntry,
    object: string,
    error: string,
  ): RecordEntry {
    if (!objectPattern.test(object)) return fail(error);
    const snapshot = join(versionsPath(current.id), object);
    const candidate = readCurrent(current.id, undefined, snapshot);
    if (
      candidate.kind !== 'ready' ||
      candidate.entry.id !== current.id ||
      candidate.entry.marketplaceEntryId !== current.marketplaceEntryId ||
      `${candidate.entry.revision}-${candidate.entry.content}` !== object
    )
      return fail(error);
    return candidate.entry;
  }

  function nextMarketplacePublication(
    current: RecordEntry,
    candidate: RecordEntry,
    rollback: boolean,
  ): RecordEntry {
    const {
      enabled: _enabled,
      activations: _activations,
      previousObject: _previous,
      credentialInstance: _credential,
      disabledComponents: _previousComponents,
      ...entry
    } = candidate;
    const credentialInstance =
      entry.packageFormat === 'registry'
        ? (current.credentialInstance ?? (rollback ? undefined : randomUUID()))
        : undefined;
    return {
      ...entry,
      ...(current.enabled === false ? { enabled: false, format: 2 } : { format: 1 }),
      ...(current.disabledComponents ? { disabledComponents: current.disabledComponents } : {}),
      ...(!rollback && { previousObject: `${current.revision}-${current.content}` }),
      ...(credentialInstance && { credentialInstance }),
      activation: randomUUID(),
    };
  }

  function* prepareMarketplacePublicationSteps(publication: MarketplacePluginPublication) {
    const current = marketplacePublicationCurrent(publication);
    const rollback = publication.kind === 'rollback';
    const object = `${publication.candidateRevision}-${publication.candidateContent}`;
    const code = rollback ? 'plugin_rollback_unavailable' : 'plugin_update_changed';
    if (
      object === `${current.revision}-${current.content}` ||
      (rollback && object !== current.previousObject)
    )
      return fail(code);
    const candidate = marketplacePublicationCandidate(current, object, code);
    if (!canSwitchAppRelease(current.marketplaceEntryId, current, candidate, publication.kind))
      return fail(code);
    const witness = new Map<string, BigIntStats>();
    let digests: ReturnType<typeof provenanceFiles>;
    try {
      digests = yield* verifySnapshotSteps(candidate, '', (path) => {
        witness.set(path, lstatSync(path, { bigint: true }));
      });
    } catch (cause) {
      throw Error(code, { cause });
    }
    const verifyPublicationMetadata = () => {
      try {
        const snapshot = pathFor(candidate);
        for (const path of [importContextPath, ...(candidate.metadataPaths ?? [])]) {
          const bytes = verifiedBytes(join(snapshot, path), 256 * 1024);
          if (sha256(bytes) !== digests.get(path)) fail(code);
        }
      } catch {
        fail(code);
      }
    };
    const verifyPublicationWitness = () => {
      for (const [path, before] of witness) {
        const after = lstatSync(path, { bigint: true, throwIfNoEntry: false });
        if (!after || !sameSnapshotNode(before, after)) fail(code);
      }
    };
    verifyPublicationMetadata();
    const before = JSON.stringify(current);
    const prepared = JSON.stringify(candidate);
    const next = nextMarketplacePublication(current, candidate, rollback);
    assertPublicationBudget(next, current, records(true));
    let written: RecordEntry | undefined;
    const publish = (beforeWrite?: () => void): undefined => {
      const observed = marketplacePublicationCurrent(publication);
      if (JSON.stringify(observed) !== before) return fail('plugin_update_changed');
      if (JSON.stringify(marketplacePublicationCandidate(observed, object, code)) !== prepared)
        return fail(code);
      // The archive was streamed before the Store writer was acquired. Inside
      // that gate, recheck the observed object identities and small metadata.
      try {
        verifyPublicationWitness();
        verifyPublicationMetadata();
      } catch (cause) {
        throw Error(code, { cause });
      }
      beforeWrite?.();
      written = withPublicationTimes(next, current, Date.now());
      try {
        storeJSON(join(marketPath(current.id), repositoryMetadata, 'current.json'), written);
      } catch (cause) {
        const receipt = readCurrent(current.id);
        if (receipt.kind === 'ready' && JSON.stringify(receipt.entry) === before) throw cause;
        throw Error('plugin_update_outcome_unknown', { cause });
      }
      return undefined;
    };
    return Object.assign(publish, {
      matchesCurrentSource(source: {
        pluginId: string;
        serverId: string;
        workspaceId: string;
        revision: string;
      }) {
        return currentMarketplaceSource(current, source);
      },
      readPublication(): 'unchanged' | 'published' | 'unknown' {
        try {
          const record = readCurrent(current.id);
          if (record.kind !== 'ready') return 'unknown';
          const observed = JSON.stringify(record.entry);
          if (observed === before) return 'unchanged';
          if (written && observed === JSON.stringify(written)) return 'published';
        } catch {
          // Reading the original pointer cannot prove a result.
        }
        return 'unknown';
      },
    });
  }

  const checksPath = (pluginId: string) => join(statePath(pluginId), 'connection-checks');
  const checkPath = (pluginId: string, slot: string) => {
    if (!digestPattern.test(slot)) fail('plugin_connection_check_invalid');
    return join(checksPath(pluginId), `${slot}.json`);
  };
  return {
    checkPath,
    checksPath,
    setPluginEnabled,
    nextMarketplacePublication,
    publish,
    currentMarketplaceVersion,
    marketplacePublicationCandidate,
    marketplacePublicationIdentity,
    prepareMarketplacePublicationSteps,
    marketplaceCurrentIdentity,
    toggleComponent,
    marketplacePublicationCurrent,
    isExactParkedRemoval,
    currentMarketplaceSource,
  };
}
