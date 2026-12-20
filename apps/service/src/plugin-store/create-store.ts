import { randomUUID } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync, renameSync, rmSync, unlinkSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import { AgentError } from '@kite-ai/agent';
import type { ManagedPluginMcpSource } from '@kite-ai/agent/config';
import {
  type ManagedPluginMcpApprovalProof,
  managedPluginMcpServerId,
} from '@kite-ai/agent/mcp-entry';
import { appBinding } from '@kite-ai/plugins/releases';
import { appVersionForRevision, isMarketplaceAppEntry } from '../agent-marketplace-apps';
import { resolveRegistryPackageArguments } from '../agent-plugin-registry';
import { pluginStdioEntry } from '../agent-plugin-stdio';
import {
  type InstalledUserSkill,
  parsePluginSkillSnapshotPath,
  pluginSkillSnapshotPath,
  type SealedPluginSkill,
} from '../installed-user-skills';
import type { RegistryPackageConfigurationTarget } from '../registry-mcp-package-config';
import type {
  RegistryEnvironmentHead,
  RegistryEnvironmentTarget,
} from '../registry-package-environment';
import { documentBytes } from '../skill-snapshot-limits';
import type { createPluginFiles } from './create-plugin-files';
import type { createPublication } from './create-publication';
import {
  activationFor,
  assertPublicationBudget,
  assertWorkspace,
  checkDirectory,
  completeCooperativeVerification,
  completeVerification,
  componentDisabled,
  digestPattern,
  directory,
  fail,
  fsyncDirectory,
  idForMarketplace,
  idPattern,
  type MarketplacePluginPublication,
  type MarketplacePluginRemoval,
  type MarketplacePluginUpdatePublication,
  type MarketplacePluginWithdrawal,
  managedPluginSkillId,
  objectPattern,
  type PackageBytes,
  type PluginComponentKind,
  type PluginComponentToggle,
  type PluginConnectionCheck,
  PluginSkillSnapshotUnavailable,
  privateDirectory,
  repositoryMetadata,
  repositoryPattern,
  safePath,
  sha256,
  storeJSON,
  validMarketplaceId,
  verifiedBytes,
  withPublicationTimes,
} from './shared';

export function createStore(
  pluginFiles: ReturnType<typeof createPluginFiles>,
  publication: ReturnType<typeof createPublication>,
) {
  const {
    root,
    statePath,
    marketPath,
    read,
    privateRoot,
    records,
    installed,
    sourceRegistration,
    readWritable,
    currentPath,
    versionsPath,
    readCurrent,
    verifySnapshotForLaunch,
    parkedPath,
    prepareDataDiscard,
    preserveLegacyData,
    park,
    readDiscardIntent,
    discardPluginData,
    legacyFolders,
    parkedFolders,
    removeFiles,
    pathFor,
    provenancePath,
    provenanceFiles,
    sourceRevision,
    installedStdio,
    stdioLaunch,
    environment,
    marketplaceMcp,
    packageConfigurationTarget,
    packageConfigPath,
    packageConfiguration,
  } = pluginFiles;
  const {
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
  } = publication;

  return {
    readConnectionCheck(
      pluginId: string,
      slot: string,
      binding: string,
    ): PluginConnectionCheck | undefined {
      try {
        let path = checkPath(pluginId, slot);
        const ancestors = [
          root,
          join(root, privateDirectory),
          statePath(pluginId),
          checksPath(pluginId),
        ];
        let stat = ancestors.every(checkDirectory)
          ? lstatSync(path, { throwIfNoEntry: false })
          : undefined;
        // A legacy connection observation is still scoped to its original installation binding.
        const legacy = join(marketPath(pluginId), 'connection-checks');
        if (!stat && [root, marketPath(pluginId), legacy].every(checkDirectory)) {
          path = join(legacy, `${slot}.json`);
          stat = lstatSync(path, { throwIfNoEntry: false });
        }
        if (!stat?.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size > 256) return;
        const entry = JSON.parse(readFileSync(path, 'utf8'));
        if (entry?.binding !== binding) return;
        if (
          entry.status === 'public' ||
          entry.status === 'authenticated' ||
          entry.status === 'blocked'
        )
          return entry.status;
      } catch {
        // Missing/damaged observations are not setup success.
      }
      return undefined;
    },
    recordConnectionCheck(
      pluginId: string,
      slot: string,
      binding: string,
      status: PluginConnectionCheck,
    ) {
      if (read(pluginId).kind !== 'ready' || !digestPattern.test(binding)) return;
      const file = checkPath(pluginId, slot);
      privateRoot();
      directory(statePath(pluginId));
      directory(checksPath(pluginId));
      storeJSON(file, { binding, status });
    },
    // The caller selects a declared skill, never a filesystem path. Inspecting
    // an installed document does not enable the skill or run its instructions.
    skillDocument(pluginId: string, revision: string, name: string) {
      const record = read(pluginId);
      if (record.kind !== 'ready' || record.entry.revision !== revision)
        return fail('plugin_skill_unavailable');
      const { entry } = record;
      const skill = entry.skills.find((item) => item.name === name);
      if (!skill || skill.path !== `skills/${name}/SKILL.md`)
        return fail('plugin_skill_unavailable');
      const path = safePath(skill.path);
      const digest = provenanceFiles(entry).get(skill.path);
      if (!digest || digest !== entry.skillDigests[name]) return fail('plugin_skill_unavailable');
      const bytes = verifiedBytes(join(pathFor(entry), ...path), documentBytes);
      if (sha256(bytes) !== digest) return fail('plugin_skill_unavailable');
      return new TextDecoder('utf-8', { fatal: true })
        .decode(bytes)
        .replace(/^---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/u, '')
        .trim();
    },
    list(workspaceId?: string) {
      assertWorkspace(workspaceId);
      return records().map(installed);
    },
    // readCurrent has verified each marketplace app's exact MCP snapshot.
    // Discovery returns no credentials or grants. Opening still checks the current installation.
    profileApps() {
      return records().flatMap((entry) => {
        const appId = entry.marketplaceEntryId;
        if (
          !appId ||
          !isMarketplaceAppEntry(appId) ||
          entry.enabled === false ||
          !entry.activation ||
          !entry.credentialInstance ||
          !appVersionForRevision(appId, entry.revision)
        )
          return [];
        return entry.mcp.flatMap((component) => {
          if (
            component.transport !== 'streamable-http' ||
            !component.endpoint ||
            componentDisabled(entry, 'mcp', component.name)
          )
            return [];
          return [
            {
              pluginId: entry.id,
              appId,
              serverId: managedPluginMcpServerId(entry.id, component.name),
              name: component.name,
            },
          ];
        });
      });
    },
    registration(source: string, workspaceId?: string) {
      assertWorkspace(workspaceId);
      if (!repositoryPattern.test(source)) fail('plugin_source_invalid');
      const record = sourceRegistration(source);
      return record.kind === 'ready'
        ? { state: 'installed' as const, plugin: installed(record.entry) }
        : { state: record.kind };
    },
    marketplaceRegistration(entryId: string, workspaceId?: string) {
      assertWorkspace(workspaceId);
      if (!validMarketplaceId(entryId)) fail('plugin_source_invalid');
      const record = read(idForMarketplace(entryId));
      return record.kind === 'ready'
        ? { state: 'installed' as const, plugin: installed(record.entry) }
        : { state: record.kind };
    },
    setEnabled(pluginId: string, enabled: boolean) {
      const entry = readWritable(pluginId);
      if (!entry) return fail('plugin_not_installed');
      if ((entry.enabled !== false) === enabled) return installed(entry);
      const next = setPluginEnabled(entry, enabled);
      const file = entry.repositoryDirectory
        ? join(root, entry.repositoryDirectory, repositoryMetadata, 'current.json')
        : currentPath(pluginId);
      storeJSON(file, next);
      return installed(next);
    },
    rollback(pluginId: string, expectedRevision: string, beforeCommit?: () => void) {
      const current = readWritable(pluginId);
      if (!current || current.revision !== expectedRevision) return fail('plugin_update_changed');
      if (!current.marketplaceEntryId || !current.previousObject)
        return fail('plugin_rollback_unavailable');
      const snapshot = join(versionsPath(pluginId), current.previousObject);
      const prior = readCurrent(pluginId, undefined, snapshot);
      if (
        prior.kind !== 'ready' ||
        prior.entry.id !== pluginId ||
        prior.entry.marketplaceEntryId !== current.marketplaceEntryId ||
        `${prior.entry.revision}-${prior.entry.content}` !== current.previousObject
      )
        return fail('plugin_rollback_unavailable');
      verifySnapshotForLaunch(prior.entry, '');
      const restored = nextMarketplacePublication(current, prior.entry, true);
      assertPublicationBudget(restored, current, records(true));
      beforeCommit?.();
      const installedEntry = withPublicationTimes(restored, current, Date.now());
      storeJSON(join(marketPath(pluginId), repositoryMetadata, 'current.json'), installedEntry);
      return installed(installedEntry);
    },
    install(
      input: PackageBytes,
      workspaceId?: string,
      progress?: (completed: number, total: number) => void,
    ) {
      return publish(input, workspaceId, undefined, progress);
    },
    stageMarketplaceUpdate(
      input: PackageBytes,
      pluginId: string,
      previousRevision: string,
      workspaceId?: string,
      progress?: (completed: number, total: number) => void,
    ): { kind: 'unchanged' } | { kind: 'staged'; publication: MarketplacePluginUpdatePublication } {
      if (!input.marketplace) return fail('plugin_source_invalid');
      let publication: MarketplacePluginUpdatePublication | undefined;
      publish(
        input,
        workspaceId,
        { id: pluginId, revision: previousRevision },
        progress,
        undefined,
        (candidate) => {
          publication = candidate;
        },
      );
      return publication ? { kind: 'staged', publication } : { kind: 'unchanged' };
    },
    stageMarketplaceRollback(
      pluginId: string,
      previousRevision: string,
      targetRevision?: string,
    ): Extract<MarketplacePluginPublication, { kind: 'rollback' }> {
      const current = currentMarketplaceVersion(pluginId, previousRevision);
      if (!current.previousObject) return fail('plugin_rollback_unavailable');
      const candidate = marketplacePublicationCandidate(
        current,
        current.previousObject,
        'plugin_rollback_unavailable',
      );
      if (targetRevision !== undefined && candidate.revision !== targetRevision)
        return fail('plugin_update_changed');
      verifySnapshotForLaunch(candidate, '');
      return { kind: 'rollback', ...marketplacePublicationIdentity(current, candidate) };
    },
    prepareMarketplacePublication(publication: MarketplacePluginPublication) {
      return completeVerification(prepareMarketplacePublicationSteps(publication));
    },
    prepareMarketplacePublicationAsync(
      publication: MarketplacePluginPublication,
      signal: AbortSignal,
    ) {
      return completeCooperativeVerification(
        prepareMarketplacePublicationSteps(publication),
        signal,
      );
    },
    stageMarketplaceWithdrawal(
      pluginId: string,
      kind: 'disable' | 'remove',
      keepData = true,
    ): MarketplacePluginWithdrawal | undefined {
      const current = readWritable(pluginId);
      if (
        !current ||
        (kind === 'remove' &&
          (!current.marketplaceEntryId || current.repositoryDirectory !== pluginId)) ||
        (kind === 'disable' && current.enabled === false)
      )
        return;
      return {
        ...marketplaceCurrentIdentity(current),
        previousRecord: sha256(JSON.stringify(current)),
        ...(kind === 'remove' ? { kind, keepData, removalId: randomUUID() } : { kind }),
      };
    },
    stageComponentToggle(
      pluginId: string,
      revision: string,
      component: PluginComponentKind,
      name: string,
      enabled: boolean,
    ): PluginComponentToggle | undefined {
      const current = readWritable(pluginId);
      if (!current || current.revision !== revision) return fail('plugin_update_changed');
      const toggle = { component, name, enabled };
      toggleComponent(current, toggle);
      if (componentDisabled(current, component, name) === !enabled) return;
      return {
        kind: 'component',
        ...marketplaceCurrentIdentity(current),
        previousRecord: sha256(JSON.stringify(current)),
        ...toggle,
      };
    },
    prepareMarketplaceWithdrawal(request: MarketplacePluginWithdrawal) {
      const plan = Object.freeze({ ...request });
      const id = plan.pluginId;
      const readCurrentWithdrawal = () => {
        if (plan.kind === 'remove') return marketplacePublicationCurrent(plan);
        const current = readWritable(id);
        if (
          !current ||
          current.revision !== plan.previousRevision ||
          current.content !== plan.previousContent ||
          (current.activation ?? null) !== plan.previousActivation
        )
          return fail('plugin_update_changed');
        return current;
      };
      const current = readCurrentWithdrawal();
      const before = JSON.stringify(current);
      if (
        (plan.kind === 'remove' && current.repositoryDirectory !== id) ||
        sha256(before) !== plan.previousRecord ||
        (plan.kind === 'disable' && current.enabled === false)
      )
        return fail('plugin_update_changed');
      const target = marketPath(id);
      const parked = plan.kind === 'remove' ? parkedPath(id, plan.removalId) : undefined;
      const next =
        plan.kind === 'component'
          ? toggleComponent(current, plan)
          : plan.kind === 'disable'
            ? setPluginEnabled(current, false)
            : undefined;
      if (next && plan.kind === 'component') assertPublicationBudget(next, current, records(true));
      const currentFile = current.repositoryDirectory
        ? join(root, current.repositoryDirectory, repositoryMetadata, 'current.json')
        : currentPath(id);
      let published = false;

      function readPublication(): 'unchanged' | 'published' | 'unknown' {
        try {
          const record = read(id);
          if (record.kind === 'ready') {
            const observed = JSON.stringify(record.entry);
            if (
              !published &&
              observed === before &&
              (!parked || !lstatSync(parked, { throwIfNoEntry: false }))
            )
              return 'unchanged';
            if (published && next && observed === JSON.stringify(next)) return 'published';
          } else if (
            published &&
            record.kind === 'absent' &&
            plan.kind === 'remove' &&
            !lstatSync(target, { throwIfNoEntry: false }) &&
            isExactParkedRemoval(plan, parked!)
          )
            return 'published';
        } catch {
          // A failed observation never proves the original withdrawal.
        }
        return 'unknown';
      }

      const commit = (beforeWrite?: () => void): undefined => {
        if (JSON.stringify(readCurrentWithdrawal()) !== before || readPublication() !== 'unchanged')
          return fail('plugin_update_changed');
        if (plan.kind === 'remove') {
          prepareDataDiscard(id, current, plan.keepData);
          if (plan.keepData) preserveLegacyData(id);
        }
        try {
          if (plan.kind === 'remove') {
            park(target, id, plan.removalId, beforeWrite);
            fsyncDirectory(dirname(parked!));
            fsyncDirectory(dirname(target));
          } else {
            beforeWrite?.();
            storeJSON(currentFile, next!);
          }
          published = true;
          if (readPublication() !== 'published') fail('plugin_update_outcome_unknown');
        } catch (cause) {
          if (readPublication() === 'unchanged') throw cause;
          throw Error('plugin_update_outcome_unknown', { cause });
        }
        return undefined;
      };
      return Object.assign(commit, {
        matchesCurrentSource(source: Parameters<typeof currentMarketplaceSource>[1]) {
          return currentMarketplaceSource(current, source);
        },
        readPublication,
      });
    },
    finishMarketplaceRemoval(plan: MarketplacePluginRemoval) {
      const id = plan.pluginId;
      const parked = parkedPath(id, plan.removalId);
      if (
        read(id).kind !== 'absent' ||
        lstatSync(marketPath(id), { throwIfNoEntry: false }) ||
        !isExactParkedRemoval(plan, parked)
      )
        fail('plugin_update_changed');
      const discard = readDiscardIntent(id);
      if (discard !== (plan.keepData ? undefined : plan.previousRecord))
        fail('plugin_removed_data_pending');
      try {
        rmSync(parked, { recursive: true, maxRetries: 2, retryDelay: 100 });
        fsyncDirectory(dirname(parked));
      } catch {
        fail('plugin_removed_files_pending');
      }
      if (discard !== undefined) discardPluginData(id, discard);
    },
    update(
      input: PackageBytes,
      pluginId: string,
      previousRevision: string,
      workspaceId?: string,
      progress?: (completed: number, total: number) => void,
      beforeCommit?: () => void,
    ) {
      return publish(
        input,
        workspaceId,
        { id: pluginId, revision: previousRevision },
        progress,
        beforeCommit,
      );
    },
    remove(pluginId: string, keepData = true) {
      const entry = readWritable(pluginId);
      const discard = prepareDataDiscard(pluginId, entry, keepData);
      if (!entry) {
        if (keepData && discard !== undefined) fail('plugin_removed_data_pending');
        const legacy = legacyFolders(pluginId);
        if (!legacy.length && !parkedFolders(pluginId).length && keepData)
          fail('plugin_not_installed');
        if (!removeFiles(pluginId, legacy)) fail('plugin_removed_files_pending');
        if (discard !== undefined) discardPluginData(pluginId, discard);
        return;
      }
      if (keepData && entry.repositoryDirectory === pluginId) preserveLegacyData(pluginId);
      if (
        entry.repositoryDirectory &&
        !entry.marketplaceEntryId &&
        checkDirectory(marketPath(pluginId)) &&
        lstatSync(currentPath(pluginId), { throwIfNoEntry: false })
      ) {
        // An interrupted legacy update must not make the old registration reappear.
        unlinkSync(currentPath(pluginId));
        fsyncDirectory(marketPath(pluginId));
      }
      const target = entry.repositoryDirectory
        ? join(root, entry.repositoryDirectory)
        : versionsPath(pluginId);
      const parked = park(target, pluginId);
      if (!entry.repositoryDirectory) {
        try {
          unlinkSync(currentPath(pluginId));
        } catch (error) {
          renameSync(parked, target);
          throw error;
        }
      }
      fsyncDirectory(dirname(target));
      if (!removeFiles(pluginId, legacyFolders(pluginId))) fail('plugin_removed_files_pending');
      if (discard !== undefined) discardPluginData(pluginId, discard);
    },
    skills(workspaceId: string, view: 'enabled' | 'catalogue' = 'enabled'): InstalledUserSkill[] {
      assertWorkspace(workspaceId);
      return records()
        .filter((entry) => entry.enabled !== false)
        .flatMap((entry) =>
          entry.skills
            .filter(({ name }) => view === 'catalogue' || !componentDisabled(entry, 'skill', name))
            .map((skill) => {
              const packageRoot = pathFor(entry);
              const path = dirname(join(packageRoot, skill.path));
              const root = path === packageRoot ? packageRoot : dirname(path);
              return {
                id: managedPluginSkillId(entry.id, skill.name),
                path,
                root,
                digest: entry.skillDigests[skill.name],
                plugin: true,
                pluginResourceSnapshot: {
                  root: packageRoot,
                  manifestPath: provenancePath(entry),
                  content: entry.content,
                },
                pluginSnapshotPath: pluginSkillSnapshotPath(
                  entry.id,
                  entry.revision,
                  entry.content,
                  skill.name,
                ),
              };
            }),
        );
    },
    /** Resolve exact original bytes from the current repository or a legacy snapshot. */
    recoverSkills(sealed: readonly SealedPluginSkill[]): InstalledUserSkill[] {
      const unavailable = (): never => {
        throw new PluginSkillSnapshotUnavailable();
      };
      return sealed.map((record) => {
        const portable = parsePluginSkillSnapshotPath(record.path);
        if (!portable && !isAbsolute(record.path)) unavailable();
        const segments = portable
          ? [portable.plugin, 'versions', portable.object, 'skills', portable.name]
          : relative(root, record.path).split(sep);
        const [plugin, versions, object, layout, name] = segments;
        if (
          segments.length !== 5 ||
          versions !== 'versions' ||
          !plugin ||
          !idPattern.test(plugin) ||
          !object ||
          !objectPattern.test(object) ||
          layout !== 'skills' ||
          !name ||
          !/^[a-z0-9][a-z0-9-]{0,63}$/.test(name) ||
          managedPluginSkillId(plugin, name) !== record.id
        )
          unavailable();
        const current = portable ? read(plugin!) : undefined;
        let installedEntry =
          current?.kind === 'ready' &&
          current.entry.repositoryDirectory &&
          object === `${current.entry.revision}-${current.entry.content}`
            ? current.entry
            : undefined;
        let install = installedEntry && pathFor(installedEntry);
        if (!install && portable && current?.kind === 'ready' && current.entry.marketplaceEntryId) {
          const candidate = join(versionsPath(plugin!), object!);
          const archived = readCurrent(plugin!, undefined, candidate);
          if (
            archived.kind === 'ready' &&
            archived.entry.id === plugin &&
            object === `${archived.entry.revision}-${archived.entry.content}`
          ) {
            installedEntry = archived.entry;
            install = candidate;
          } else unavailable();
        }
        const pack = install ?? join(versionsPath(plugin!), object!);
        const saved = installedEntry?.skills.find((skill) => skill.name === name);
        if (installedEntry && !saved) unavailable();
        const path = dirname(join(pack, saved?.path ?? `skills/${name}/SKILL.md`));
        const skillRoot = path === pack ? pack : dirname(path);
        try {
          const document = join(path, 'SKILL.md');
          // Don't supply a readable binding for missing or untrusted originals.
          // The normal reader independently reopens and verifies their digest.
          if (
            (!portable && relative(record.path, path) !== '') ||
            !checkDirectory(root) ||
            (!install &&
              (!checkDirectory(marketPath(plugin!)) || !checkDirectory(versionsPath(plugin!)))) ||
            !checkDirectory(pack) ||
            !checkDirectory(skillRoot) ||
            !checkDirectory(path)
          )
            unavailable();
          const stat = lstatSync(document, { throwIfNoEntry: false });
          if (
            !stat?.isFile() ||
            stat.nlink !== 1 ||
            relative(document, realpathSync.native(document)) !== ''
          )
            unavailable();
        } catch {
          unavailable();
        }
        return {
          id: record.id,
          path,
          root: skillRoot,
          digest: record.digest,
          plugin: true,
          ...(portable ? { pluginSnapshotPath: record.path } : {}),
          ...(installedEntry
            ? {
                pluginResourceSnapshot: {
                  root: pack,
                  manifestPath: provenancePath(installedEntry),
                  content: installedEntry.content,
                },
              }
            : {}),
        };
      });
    },
    isRegistryStdioSource(
      workspaceId: string,
      binding: ManagedPluginMcpApprovalProof,
      serverId: string,
    ) {
      assertWorkspace(workspaceId);
      const record = read(binding.pluginId);
      if (
        record.kind !== 'ready' ||
        record.entry.enabled === false ||
        record.entry.packageFormat !== 'registry' ||
        sourceRevision(record.entry, workspaceId) !== binding.revision
      )
        return false;
      return installedStdio(record.entry).some(
        ({ name }) =>
          !componentDisabled(record.entry, 'mcp', name) &&
          managedPluginMcpServerId(record.entry.id, name) === serverId,
      );
    },
    prepareStdio(
      workspaceId: string,
      binding: ManagedPluginMcpApprovalProof,
      serverId: string,
      signal = new AbortController().signal,
    ) {
      assertWorkspace(workspaceId);
      const record = read(binding.pluginId);
      if (
        record.kind !== 'ready' ||
        record.entry.enabled === false ||
        sourceRevision(record.entry, workspaceId) !== binding.revision
      )
        return fail('plugin_mcp_source_unavailable');
      const entry = record.entry;
      const component = installedStdio(entry).find(
        ({ name }) =>
          !componentDisabled(entry, 'mcp', name) &&
          managedPluginMcpServerId(entry.id, name) === serverId,
      );
      if (!component?.stdio) return fail('plugin_mcp_source_unavailable');
      const { stdio, root, data, runtime } = stdioLaunch(entry, component);
      const transport = pluginStdioEntry(stdio, root, data, environment, runtime);
      verifySnapshotForLaunch(entry, stdio.command);
      if (dirname(data) === statePath(entry.id)) {
        privateRoot();
        directory(statePath(entry.id));
      }
      directory(data);
      if (!transport.cwd || !checkDirectory(transport.cwd)) fail('plugin_mcp_path_invalid');
      return runtime?.verify?.(signal);
    },
    registryPythonRevision(workspaceId: string, pluginId: string, serverId: string) {
      assertWorkspace(workspaceId);
      const record = read(pluginId);
      if (
        record.kind !== 'ready' ||
        record.entry.enabled === false ||
        record.entry.packageFormat !== 'registry'
      )
        return;
      const entry = record.entry;
      if (
        !marketplaceMcp(entry).some(
          ({ name, stdio }) =>
            stdio?.command === 'uvx' &&
            !componentDisabled(entry, 'mcp', name) &&
            managedPluginMcpServerId(entry.id, name) === serverId,
        )
      )
        return;
      return sha256(
        JSON.stringify([entry.revision, entry.content, activationFor(entry, workspaceId)]),
      );
    },
    appInstallationConnected(pluginId: string, serverId: string) {
      const binding = this.pluginAccountBinding(pluginId, serverId, 'completion');
      if (!binding) return false;
      const slot = sha256(JSON.stringify(['app-installation-completion', serverId]));
      const identity = sha256(JSON.stringify([binding.installInstance, binding.endpoint]));
      return this.readConnectionCheck(pluginId, slot, identity) === 'authenticated';
    },
    recordAppInstallationConnected(pluginId: string, serverId: string, installation: string) {
      const binding = this.pluginAccountBinding(pluginId, serverId);
      if (!binding || binding.installation !== installation) return;
      const slot = sha256(JSON.stringify(['app-installation-completion', serverId]));
      const identity = sha256(JSON.stringify([binding.installInstance, binding.endpoint]));
      if (this.readConnectionCheck(pluginId, slot, identity) !== 'authenticated')
        this.recordConnectionCheck(pluginId, slot, identity, 'authenticated');
    },
    /** Completion reads a local receipt only; connection and credential operations require enablement. */
    pluginAccountBinding(pluginId: string, serverId: string, purpose?: 'completion') {
      // Marketplace entries require repositoryDirectory === id. Resolve that exact
      // pointer instead of walking every repository owner for each account check.
      if (!idPattern.test(pluginId)) return fail('plugin_id_invalid');
      const record = pluginFiles.readCurrent(pluginId);
      if (record.kind !== 'ready' || record.entry.id !== pluginId) return;
      const entry = record.entry;
      if (
        (purpose !== 'completion' && entry.enabled === false) ||
        entry.packageFormat !== 'registry' ||
        !entry.marketplaceEntryId ||
        !entry.activation ||
        !entry.credentialInstance ||
        !appVersionForRevision(entry.marketplaceEntryId, entry.revision)
      )
        return;
      // readCurrent has already verified the installed app's MCP bytes and fields.
      const component = entry.mcp.find(
        (part) => managedPluginMcpServerId(entry.id, part.name) === serverId,
      );
      if (
        component?.transport !== 'streamable-http' ||
        !component.endpoint ||
        (purpose !== 'completion' && componentDisabled(entry, 'mcp', component.name))
      )
        return;
      const binding = sourceRevision(entry);
      return {
        endpoint: component.endpoint,
        header: component.registryCredential,
        ...appBinding(entry.marketplaceEntryId, component.endpoint),
        installInstance: entry.credentialInstance,
        sourceRevision: binding,
        revision: entry.revision,
        installation: sha256(JSON.stringify([entry.credentialInstance, binding])),
      };
    },
    registryCredential(
      workspaceId: string,
      pluginId: string,
      serverId: string,
      expectedSourceRevision?: string,
    ) {
      assertWorkspace(workspaceId);
      const record = read(pluginId);
      if (
        record.kind !== 'ready' ||
        record.entry.enabled === false ||
        record.entry.packageFormat !== 'registry' ||
        !record.entry.credentialInstance
      )
        return;
      const entry = record.entry;
      const revision = sourceRevision(entry, workspaceId);
      if (expectedSourceRevision !== undefined && revision !== expectedSourceRevision) return;
      const component = marketplaceMcp(entry).find(
        ({ name }) =>
          !componentDisabled(entry, 'mcp', name) &&
          managedPluginMcpServerId(entry.id, name) === serverId,
      );
      if (
        component?.transport !== 'streamable-http' ||
        !component.endpoint ||
        !component.registryCredential
      )
        return;
      return {
        endpoint: component.endpoint,
        header: component.registryCredential,
        ...appBinding(entry.marketplaceEntryId, component.endpoint),
        installInstance: record.entry.credentialInstance,
        revision,
      };
    },
    registryPackageConfiguration(workspaceId: string, pluginId: string, serverId: string) {
      return packageConfigurationTarget(workspaceId, pluginId, serverId)?.target;
    },
    writeRegistryPackageConfiguration(
      workspaceId: string,
      pluginId: string,
      serverId: string,
      revision: string,
      values: Readonly<Record<string, string>>,
    ): RegistryPackageConfigurationTarget {
      const current = packageConfigurationTarget(workspaceId, pluginId, serverId);
      if (!current) throw new AgentError('mcp_registry_package_config_scope_changed');
      if (current.target.revision !== revision)
        throw new AgentError('mcp_registry_package_config_changed');
      const { entry, component } = current;
      if (!component.registryPackageArguments)
        throw new AgentError('mcp_registry_package_config_scope_changed');
      if (Object.keys(values).length && !resolveRegistryPackageArguments(component, values))
        throw new AgentError('mcp_registry_package_config_invalid');
      const saved = { revision: randomUUID(), values };
      try {
        privateRoot();
        directory(statePath(entry.id));
      } catch {
        throw new AgentError('mcp_registry_package_config_unavailable');
      }
      if (packageConfigurationTarget(workspaceId, pluginId, serverId)?.target.revision !== revision)
        throw new AgentError('mcp_registry_package_config_changed');
      try {
        storeJSON(packageConfigPath(entry, component), saved);
        const view = packageConfigurationTarget(workspaceId, pluginId, serverId);
        if (
          !view ||
          JSON.stringify(view.entry) !== JSON.stringify(entry) ||
          JSON.stringify(packageConfiguration(entry, component)) !== JSON.stringify(saved)
        )
          throw new AgentError('mcp_registry_package_config_outcome_unknown');
        return view.target;
      } catch {
        throw new AgentError('mcp_registry_package_config_outcome_unknown');
      }
    },
    publishRegistryPackageEnvironment(
      workspaceId: string,
      pluginId: string,
      serverId: string,
      revision: string,
      head: RegistryEnvironmentHead,
    ) {
      const current = packageConfigurationTarget(workspaceId, pluginId, serverId);
      if (!current?.target.environment)
        throw new AgentError('mcp_registry_package_config_scope_changed');
      if (current.target.revision !== revision)
        throw new AgentError('mcp_registry_package_config_changed');
      const { entry, component } = current;
      try {
        privateRoot();
        directory(statePath(entry.id));
      } catch {
        throw new AgentError('mcp_registry_package_config_unavailable');
      }
      if (packageConfigurationTarget(workspaceId, pluginId, serverId)?.target.revision !== revision)
        throw new AgentError('mcp_registry_package_config_changed');
      try {
        storeJSON(packageConfigPath(entry, component, 'environment'), head);
        const saved = packageConfigurationTarget(workspaceId, pluginId, serverId);
        const readback = saved?.target.environment?.head;
        if (
          !saved ||
          JSON.stringify(saved.entry) !== JSON.stringify(entry) ||
          readback?.revision !== head.revision ||
          readback.slot !== head.slot ||
          readback.configured !== head.configured
        )
          throw new AgentError('mcp_registry_package_config_outcome_unknown');
        return saved.target;
      } catch {
        throw new AgentError('mcp_registry_package_config_outcome_unknown');
      }
    },
    registryPackageEnvironment(
      workspaceId: string,
      pluginId: string,
      serverId: string,
      revision: string,
    ): RegistryEnvironmentTarget | undefined {
      const target = packageConfigurationTarget(workspaceId, pluginId, serverId)?.target;
      return target?.revision === revision ? target.environment : undefined;
    },
    mcpSources(workspaceId: string): ManagedPluginMcpSource[] {
      assertWorkspace(workspaceId);
      return records()
        .filter((entry) => entry.enabled !== false)
        .flatMap((entry) => {
          const identity = { pluginId: entry.id, revision: sourceRevision(entry, workspaceId) };
          const components = isMarketplaceAppEntry(entry.marketplaceEntryId)
            ? entry.mcp
            : installed(entry).mcp;
          return components.flatMap<ManagedPluginMcpSource>((mcp) => {
            if (componentDisabled(entry, 'mcp', mcp.name)) return [];
            const source = { ...identity, name: mcp.name };
            if (mcp.transport === 'streamable-http' && mcp.endpoint)
              return mcp.registryCredential && !entry.credentialInstance
                ? []
                : [
                    {
                      ...source,
                      url: mcp.endpoint,
                      ...(mcp.registryCredential
                        ? { credentialHeader: mcp.registryCredential }
                        : {}),
                    },
                  ];
            if (mcp.transport === 'stdio' && mcp.stdio) {
              try {
                const { stdio, root, data, runtime } = stdioLaunch(entry, mcp);
                return [
                  {
                    ...source,
                    stdio: pluginStdioEntry(stdio, root, data, environment, runtime),
                  },
                ];
              } catch (error) {
                if (
                  error instanceof AgentError &&
                  error.code === 'mcp_registry_package_config_required'
                )
                  return [{ ...source, registryPackageConfigRequired: true }];
                // A missing launcher only disables this component, not the rest of the package.
              }
            }
            return [];
          });
        });
    },
  };
}
