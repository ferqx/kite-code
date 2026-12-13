import { randomUUID } from 'node:crypto';
import {
  fchmodSync,
  fstatSync,
  lstatSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  unlinkSync,
} from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { AgentError } from '@kite-ai/agent';
import { managedPluginMcpServerId } from '@kite-ai/agent/mcp-entry';
import {
  isMarketplaceAppEntry,
  isNewerAppRelease,
  matchesMarketplaceAppContext,
  previewAppVersion,
} from '../agent-marketplace-apps';
import type { AgentPluginFiles } from '../agent-plugin-files';
import {
  type AgentPluginMcp,
  inspectAgentPluginMcp,
  inspectMarketplacePluginPackage,
  type MarketplacePluginPackageOptions,
} from '../agent-plugin-package';
import {
  registryHostLaunch,
  registryHostMirrors,
  registryInspection,
  registryPackageArgumentFields,
  resolveRegistryPackageArguments,
} from '../agent-plugin-registry';
import { withinPluginDirectory } from '../agent-plugin-stdio';
import type { McpEnvironmentReader } from '../mcp-launch-configuration';
import type { RegistryPackageConfigurationTarget } from '../registry-mcp-package-config';
import { registryEnvironmentHeadSchema } from '../registry-package-environment';
import type { RegistryRuntime } from '../registry-python-runtime';
import {
  type AgentPluginInstallation,
  activationFor,
  activationPattern,
  assertWorkspace,
  type CurrentRecord,
  checkDirectory,
  completeVerification,
  componentDisabled,
  digestPattern,
  directory,
  fail,
  fsyncDirectory,
  idFor,
  idPattern,
  importContextPath,
  packageFormat,
  privateDirectory,
  project,
  type RecordEntry,
  repoName,
  repositoryMetadata,
  type SnapshotProvenance,
  safePath,
  sha256,
  storeJSON,
  validRecord,
  verifiedByteSteps,
  verifiedBytes,
  verifiedDigest,
} from './shared';

export function createPluginFiles(
  profilePath: string,
  environment?: McpEnvironmentReader,
  registryRuntime?: RegistryRuntime,
) {
  const root = join(profilePath, 'agent-plugins');
  const privateRoot = () => directory(join(directory(root), privateDirectory));
  const marketPath = (id: string) => {
    if (!idPattern.test(id)) fail('plugin_id_invalid');
    return join(root, id);
  };
  const currentPath = (id: string) => join(marketPath(id), 'current.json');
  const versionsPath = (id: string) => join(marketPath(id), 'versions');
  const statePath = (id: string) => {
    if (!idPattern.test(id)) fail('plugin_id_invalid');
    return join(root, privateDirectory, id);
  };
  const discardIntentPath = (id: string) => join(statePath(id), 'discard-data.json');
  const dataPath = (id: string) => {
    const legacy = join(marketPath(id), 'data');
    if (checkDirectory(marketPath(id)) && checkDirectory(legacy)) return legacy;
    return join(statePath(id), 'data');
  };
  const pathFor = (
    entry: Pick<
      RecordEntry,
      'id' | 'revision' | 'content' | 'repositoryDirectory' | 'marketplaceEntryId'
    >,
  ) =>
    entry.repositoryDirectory && !entry.marketplaceEntryId
      ? join(root, entry.repositoryDirectory)
      : join(versionsPath(entry.id), `${entry.revision}-${entry.content}`);
  const provenancePath = (
    entry: Pick<
      RecordEntry,
      | 'id'
      | 'source'
      | 'ref'
      | 'revision'
      | 'content'
      | 'repositoryDirectory'
      | 'marketplaceEntryId'
    >,
  ) => {
    if (entry.repositoryDirectory) return join(pathFor(entry), repositoryMetadata, 'files.json');
    const key = sha256(
      JSON.stringify([
        entry.source,
        entry.ref,
        entry.ref !== undefined,
        entry.revision,
        entry.content,
      ]),
    );
    return join(marketPath(entry.id), 'provenance', `${key}.json`);
  };
  const hasSnapshot = (entry: RecordEntry, snapshot = pathFor(entry)) => {
    if (
      !checkDirectory(snapshot) ||
      ((!entry.repositoryDirectory || entry.marketplaceEntryId) &&
        !checkDirectory(versionsPath(entry.id)))
    )
      return false;
    const metadata = entry.metadataPaths
      ? [importContextPath, ...entry.metadataPaths]
      : ['plugin.json', ...(entry.mcp.length ? ['mcp.json'] : [])];
    return [...metadata, ...entry.skills.map((skill) => skill.path)].every((path) => {
      const file = join(snapshot, path);
      const stat = lstatSync(file, { throwIfNoEntry: false });
      return (
        !!stat?.isFile() && stat.nlink === 1 && relative(file, realpathSync.native(file)) === ''
      );
    });
  };
  function* provenanceSteps(entry: RecordEntry) {
    const path = provenancePath(entry);
    if (!checkDirectory(dirname(path))) fail('plugin_mcp_snapshot_unavailable');
    const fact = JSON.parse(
      (yield* verifiedByteSteps(path)).toString('utf8'),
    ) as Partial<SnapshotProvenance> | null;
    if (
      fact?.format !== 1 ||
      (fact.packageFormat !== undefined &&
        fact.packageFormat !== (entry.packageFormat ?? packageFormat)) ||
      fact.source !== entry.source ||
      fact.revision !== entry.revision ||
      fact.ref !== entry.ref ||
      fact.content !== entry.content ||
      !Array.isArray(fact.files) ||
      sha256(JSON.stringify(fact.files)) !== entry.content
    )
      return fail('plugin_mcp_snapshot_unavailable');
    return new Map(fact.files);
  }
  function provenanceFiles(entry: RecordEntry) {
    return completeVerification(provenanceSteps(entry));
  }
  function marketplaceMcp(entry: RecordEntry): readonly AgentPluginMcp[] {
    const result = readMarketplaceMcp(entry);
    return result === 'unsupported' ? [] : result;
  }
  function readMarketplaceMcp(entry: RecordEntry): readonly AgentPluginMcp[] | 'unsupported' {
    if (!entry.mcp.length) return [];
    try {
      const digests = provenanceFiles(entry);
      const snapshot = pathFor(entry);
      const checked = (path: string, digest: string) => {
        const bytes = verifiedBytes(join(snapshot, path), 256 * 1024);
        if (sha256(bytes) !== digest) fail('plugin_mcp_snapshot_unavailable');
        return bytes;
      };
      const context: unknown = JSON.parse(
        checked(importContextPath, digests.get(importContextPath)!).toString('utf8'),
      );
      if (entry.packageFormat === 'registry') {
        const registry = registryInspection(context);
        if (
          registry.revision !== entry.revision ||
          registry.context.registryUrl !== entry.source ||
          (isMarketplaceAppEntry(entry.marketplaceEntryId) &&
            !isDeepStrictEqual(entry.manifest, registry.manifest))
        )
          return [];
        if (
          !previewAppVersion(entry.marketplaceEntryId, registry.revision) &&
          !matchesMarketplaceAppContext(entry.marketplaceEntryId, registry.context)
        ) {
          if (
            isNewerAppRelease(entry.marketplaceEntryId, registry.context) &&
            isDeepStrictEqual(entry.mcp, registry.mcp)
          )
            return 'unsupported';
          return [];
        }
        return registry.mcp.map((component) =>
          component.stdio
            ? {
                ...component,
                stdio: registryHostLaunch(component.stdio, registryHostMirrors(environment)),
              }
            : component,
        );
      }
      const metadata = new Set(entry.metadataPaths);
      const verified: AgentPluginFiles = {
        size: metadata.size,
        has: (path) => metadata.has(path),
        keys: () => metadata.keys(),
        get(path) {
          if (!metadata.has(path)) return;
          return checked(path, digests.get(path)!);
        },
      };
      return inspectMarketplacePluginPackage(
        verified,
        context as MarketplacePluginPackageOptions,
      ).mcp.filter((part) =>
        entry.mcp.some((saved) => saved.name === part.name && saved.transport === part.transport),
      );
    } catch {
      return [];
    }
  }
  function installedStdio(entry: RecordEntry): AgentPluginMcp[] {
    if (!entry.mcp.some(({ transport }) => transport === 'stdio')) return [];
    if (entry.marketplaceEntryId) return marketplaceMcp(entry).filter(({ stdio }) => !!stdio);
    try {
      const files = provenanceFiles(entry);
      const bytes = verifiedBytes(join(pathFor(entry), 'mcp.json'), 256 * 1024);
      if (sha256(bytes) !== files.get('mcp.json')) fail('plugin_mcp_snapshot_unavailable');
      const mcp = inspectAgentPluginMcp(new Map([['mcp.json', bytes]]));
      return mcp.filter(
        ({ stdio, name }) =>
          stdio && entry.mcp.some((part) => part.transport === 'stdio' && part.name === name),
      );
    } catch {
      return [];
    }
  }
  function installed(entry: RecordEntry): AgentPluginInstallation {
    const current = project(entry);
    if (entry.marketplaceEntryId) {
      const version = previewAppVersion(entry.marketplaceEntryId, entry.revision);
      return {
        ...current,
        ...(version && { manifest: { ...current.manifest, version } }),
        mcp: marketplaceMcp(entry),
      };
    }
    const stdio = new Map(installedStdio(entry).map((part) => [part.name, part]));
    return {
      ...current,
      mcp: current.mcp.map(({ stdio: _unverified, ...part }) => stdio.get(part.name) ?? part),
      diagnostics: current.diagnostics.filter(
        ({ code, component }) =>
          code !== 'plugin_mcp_transport_unsupported' || !component || !stdio.has(component),
      ),
    };
  }

  type PackageConfiguration = { revision: string; values: Record<string, string> };
  function packageConfigPath(
    entry: RecordEntry,
    component: AgentPluginMcp,
    kind: 'arguments' | 'environment' = 'arguments',
  ) {
    const key = sha256(JSON.stringify([entry.credentialInstance, entry.content, component.name]));
    return join(statePath(entry.id), `registry-${kind}-${key}.json`);
  }

  function environmentHead(entry: RecordEntry, component: AgentPluginMcp) {
    try {
      const state = statePath(entry.id);
      for (const directory of [root, dirname(state), state]) {
        if (!lstatSync(directory, { throwIfNoEntry: false })) return null;
        if (!checkDirectory(directory)) return undefined;
      }
      const path = packageConfigPath(entry, component, 'environment');
      if (!lstatSync(path, { throwIfNoEntry: false })) return null;
      return registryEnvironmentHeadSchema.parse(
        JSON.parse(verifiedBytes(path, 1024).toString('utf8')),
      );
    } catch {
      return undefined;
    }
  }
  function packageConfiguration(
    entry: RecordEntry,
    component: AgentPluginMcp,
  ): PackageConfiguration | null | undefined {
    try {
      const state = statePath(entry.id);
      const privatePath = dirname(state);
      for (const directory of [root, privatePath, state]) {
        if (!lstatSync(directory, { throwIfNoEntry: false })) return null;
        if (!checkDirectory(directory)) return undefined;
      }
      const path = packageConfigPath(entry, component);
      if (!lstatSync(path, { throwIfNoEntry: false })) return null;
      const saved = JSON.parse(
        verifiedBytes(path, 16 * 1024).toString('utf8'),
      ) as Partial<PackageConfiguration> | null;
      if (
        !saved ||
        Object.keys(saved).sort().join(',') !== 'revision,values' ||
        typeof saved.revision !== 'string' ||
        !activationPattern.test(saved.revision) ||
        !saved.values ||
        Object.getPrototypeOf(saved.values) !== Object.prototype ||
        (Object.keys(saved.values).length > 0 &&
          !resolveRegistryPackageArguments(component, saved.values))
      )
        return undefined;
      return { revision: saved.revision, values: saved.values };
    } catch {
      return undefined;
    }
  }

  function sourceRevision(entry: RecordEntry, workspaceId?: string) {
    let identity =
      entry.credentialInstance && entry.mcp.some(({ registryCredential }) => registryCredential)
        ? sha256(JSON.stringify([entry.content, entry.credentialInstance]))
        : entry.content;
    if (
      entry.packageFormat === 'registry' &&
      entry.mcp.some(({ transport }) => transport === 'stdio')
    ) {
      try {
        const mirrors = registryHostMirrors(environment);
        const components =
          registryRuntime ||
          entry.mcp.some((part) => part.registryPackageArguments || part.registryPackageEnvironment)
            ? marketplaceMcp(entry)
            : [];
        const launchers = registryRuntime
          ? components.flatMap(({ stdio }) =>
              stdio && (stdio.command === 'npx' || stdio.command === 'uvx')
                ? [
                    registryRuntime.launcher(stdio.command, dataPath(entry.id))?.identity ??
                      'runtime-unavailable',
                  ]
                : [],
            )
          : [];
        if (mirrors.npm || mirrors.pypi || launchers.length)
          identity = sha256(
            JSON.stringify([identity, mirrors, ...(launchers.length ? [launchers] : [])]),
          );
        for (const component of components) {
          if (component.registryPackageArguments) {
            const configured = packageConfiguration(entry, component);
            identity = sha256(
              JSON.stringify([
                identity,
                entry.credentialInstance,
                configured === undefined ? 'invalid' : configured,
              ]),
            );
          }
          if (component.registryPackageEnvironment) {
            const head = environmentHead(entry, component);
            identity = sha256(
              JSON.stringify([
                identity,
                entry.credentialInstance,
                'registry-application-environment',
                head === undefined ? 'invalid' : head,
              ]),
            );
          }
        }
      } catch {
        // An invalid override also makes the launcher unavailable.
        identity = sha256(JSON.stringify([identity, 'invalid-registry-mirror']));
      }
    }
    const activation =
      workspaceId === undefined ? entry.activation : activationFor(entry, workspaceId);
    if (!activation) return fail('plugin_mcp_source_unavailable');
    return `${entry.revision}:${identity}:${activation}`;
  }

  function packageConfigurationTarget(workspaceId: string, pluginId: string, serverId: string) {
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
    const component = marketplaceMcp(entry).find(
      (part) =>
        part.stdio &&
        !componentDisabled(entry, 'mcp', part.name) &&
        (part.registryPackageArguments || part.registryPackageEnvironment) &&
        managedPluginMcpServerId(entry.id, part.name) === serverId,
    );
    if (!component) return;
    const saved = component.registryPackageArguments
      ? packageConfiguration(entry, component)
      : null;
    if (saved === undefined) throw new AgentError('mcp_registry_package_config_unavailable');
    const values = saved?.values ?? {};
    const head = component.registryPackageEnvironment ? environmentHead(entry, component) : null;
    if (head === undefined) throw new AgentError('mcp_registry_package_config_unavailable');
    const target: RegistryPackageConfigurationTarget = {
      fields: registryPackageArgumentFields(component),
      configured: !component.registryPackageArguments || Object.keys(values).length > 0,
      values,
      revision: sourceRevision(entry, workspaceId),
      ...(component.registryPackageEnvironment && entry.credentialInstance
        ? {
            environment: {
              fields: component.registryPackageEnvironment,
              instance: entry.credentialInstance,
              content: entry.content,
              head,
            },
          }
        : {}),
    };
    return { entry, component, target };
  }

  function stdioRuntime(entry: RecordEntry, command: string) {
    if (
      !registryRuntime ||
      entry.packageFormat !== 'registry' ||
      (command !== 'npx' && command !== 'uvx')
    )
      return;
    const runtime = registryRuntime.launcher(command, dataPath(entry.id));
    if (!runtime) fail('mcp_registry_python_unavailable');
    return runtime;
  }

  function stdioLaunch(entry: RecordEntry, component: AgentPluginMcp) {
    const stdio = component.registryPackageArguments
      ? resolveRegistryPackageArguments(component, packageConfiguration(entry, component)?.values)
      : component.stdio;
    if (!stdio) throw new AgentError('mcp_registry_package_config_required');
    const root = pathFor(entry);
    const data = dataPath(entry.id);
    if (component.registryPackageEnvironment) {
      if (!environmentHead(entry, component)?.configured)
        throw new AgentError('mcp_registry_package_config_required');
      const runtime = registryRuntime?.applicationLauncher(
        stdio,
        data,
        component.registryPackageEnvironment.map(({ name }) => name),
      );
      if (!runtime) throw new AgentError('mcp_registry_package_config_unavailable');
      return { stdio: { ...stdio, args: [], cwd: '${PLUGIN_DATA}' }, root, data, runtime };
    }
    return { stdio, root, data, runtime: stdioRuntime(entry, stdio.command) };
  }

  function* verifySnapshotSteps(
    entry: RecordEntry,
    command: string,
    observe?: (path: string) => void,
  ) {
    const snapshot = pathFor(entry);
    if (observe) {
      const provenance = provenancePath(entry);
      observe(dirname(provenance));
      observe(provenance);
    }
    const files = yield* provenanceSteps(entry);
    const directories = new Map<string, Set<string>>([['', new Set()]]);
    for (const [path, digest] of files) {
      if (path === importContextPath && entry.marketplaceEntryId) {
        const file = join(snapshot, path);
        observe?.(file);
        if ((yield* verifiedDigest(file)) !== digest) fail('plugin_mcp_snapshot_unavailable');
        yield;
        continue;
      }
      const parts = safePath(path);
      for (let index = 0; index < parts.length; index++) {
        const parent = parts.slice(0, index).join('/');
        let children = directories.get(parent);
        if (!children) {
          children = new Set();
          directories.set(parent, children);
        }
        children.add(parts[index]!);
      }
      const file = join(snapshot, ...parts);
      if (!checkDirectory(dirname(file))) fail('plugin_mcp_snapshot_unavailable');
      observe?.(file);
      if ((yield* verifiedDigest(file)) !== digest) fail('plugin_mcp_snapshot_unavailable');
      yield;
    }
    for (const [path, children] of directories) {
      const folder = join(snapshot, path);
      if (!checkDirectory(folder)) fail('plugin_mcp_snapshot_unavailable');
      observe?.(folder);
      const actual = readdirSync(folder).filter(
        (name) => path || !entry.repositoryDirectory || name !== repositoryMetadata,
      );
      if (actual.length !== children.size || actual.some((name) => !children.has(name)))
        fail('plugin_mcp_snapshot_unavailable');
      yield;
    }
    // Archive files are written non-executable. Only the explicitly approved bundled launcher receives execute permission.
    if (process.platform !== 'win32' && command.startsWith('./')) {
      const path = withinPluginDirectory(snapshot, command);
      const digest = files.get(relative(snapshot, path).split(sep).join('/'));
      const actual = yield* verifiedDigest(
        path,
        (fd) => {
          if ((fstatSync(fd).mode & 0o100) === 0) fchmodSync(fd, 0o700);
        },
        digest,
      );
      if (!digest || actual !== digest) fail('plugin_mcp_snapshot_unavailable');
    }
    return files;
  }
  function verifySnapshotForLaunch(entry: RecordEntry, command: string) {
    completeVerification(verifySnapshotSteps(entry, command));
  }
  const writeRoot = () => {
    if (!checkDirectory(profilePath)) fail('plugin_store_unavailable');
    directory(root);
  };
  function readCurrent(folder: string, id?: string, retired?: string): CurrentRecord {
    try {
      const packageFolder = retired ?? join(root, folder);
      const location = id ? packageFolder : join(packageFolder, repositoryMetadata);
      for (const path of [root, packageFolder, location]) {
        if (!lstatSync(path, { throwIfNoEntry: false })) return { kind: 'absent' };
        if (!checkDirectory(path)) return { kind: 'damaged' };
      }
      const file = join(location, 'current.json');
      const stat = lstatSync(file, { throwIfNoEntry: false });
      if (!stat) return { kind: 'absent' };
      if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size > 131072)
        return { kind: 'damaged' };
      const value: unknown = JSON.parse(readFileSync(file, 'utf8'));
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        const header = value as { format?: unknown; packageFormat?: unknown; enabled?: unknown };
        if (
          (Number.isSafeInteger(header.format) && Number(header.format) > 2) ||
          (header.format === 2 && header.enabled !== false) ||
          (typeof header.packageFormat === 'string' &&
            ![packageFormat, 'registry', 'skill'].includes(header.packageFormat))
        )
          return { kind: 'unsupported' };
      }
      const recordId = id ?? (value as Partial<RecordEntry> | null)?.id;
      if (
        typeof recordId !== 'string' ||
        !idPattern.test(recordId) ||
        !validRecord(value, recordId) ||
        value.repositoryDirectory !== (id ? undefined : folder) ||
        (!id &&
          repositoryClaim(folder, packageFolder) !==
            (value.marketplaceEntryId && !retired
              ? `${value.id}:marketplace`
              : `${value.id}:${value.revision}:${value.content}`)) ||
        !hasSnapshot(value, retired)
      )
        return { kind: 'damaged' };
      if (isMarketplaceAppEntry(value.marketplaceEntryId)) {
        if (
          value.packageFormat !== 'registry' ||
          value.skills.length !== 0 ||
          value.mcp.length !== 1 ||
          !value.credentialInstance
        )
          return { kind: 'damaged' };
        const components = readMarketplaceMcp(value);
        if (components === 'unsupported') return { kind: 'unsupported' };
        if (!isDeepStrictEqual(components, value.mcp)) return { kind: 'damaged' };
      }
      return { kind: 'ready', entry: value };
    } catch {
      return { kind: 'damaged' };
    }
  }
  function repositoryClaim(folder: string, packageFolder = join(root, folder)) {
    const metadata = join(packageFolder, repositoryMetadata);
    if (![root, packageFolder, metadata].every(checkDirectory)) return;
    try {
      return verifiedBytes(join(metadata, 'owner'), 192).toString('utf8');
    } catch {
      return undefined;
    }
  }
  function read(id: string): CurrentRecord {
    if (!idPattern.test(id)) return fail('plugin_id_invalid');
    if (checkDirectory(root)) {
      const folder = readdirSync(root).find((name) => repositoryClaim(name)?.startsWith(`${id}:`));
      if (folder) return readCurrent(folder);
    }
    // A damaged owner file must not hide an exact Marketplace pointer from ID-based mutations.
    const marketplace = readCurrent(id);
    if (marketplace.kind !== 'absent')
      return marketplace.kind === 'ready' && marketplace.entry.id !== id
        ? { kind: 'damaged' }
        : marketplace;
    return readCurrent(id, id);
  }
  const readWritable = (id: string) => {
    const record = read(id);
    switch (record.kind) {
      case 'ready':
        return record.entry;
      case 'absent':
        return undefined;
      case 'unsupported':
        return fail('plugin_store_current_unsupported');
      case 'damaged':
        return fail('plugin_store_current_damaged');
    }
  };
  function sourceRegistration(source: string): CurrentRecord {
    const id = idFor(source);
    const record = read(id);
    if (record.kind !== 'absent' || !checkDirectory(root)) return record;
    const name = readdirSync(root).find(
      (value) => value.toLowerCase() === repoName(source).toLowerCase(),
    );
    if (!name) return record;
    const repository = readCurrent(name);
    return repository.kind === 'ready' ? record : repository;
  }
  function records(writing = false): RecordEntry[] {
    let names: string[];
    try {
      if (!checkDirectory(root)) {
        if (writing) fail('plugin_store_unavailable');
        return [];
      }
      names = readdirSync(root);
    } catch {
      if (writing) fail('plugin_store_unavailable');
      return [];
    }
    const entries = new Map<string, RecordEntry>();
    for (const name of names.sort()) {
      if (name === privateDirectory) continue;
      const current = readCurrent(name);
      if (current.kind === 'ready') entries.set(current.entry.id, current.entry);
      else if (idPattern.test(name) && !entries.has(name)) {
        const legacy = readCurrent(name, name);
        if (legacy.kind === 'ready') entries.set(name, legacy.entry);
      }
    }
    return [...entries.values()].sort((a, b) => a.id.localeCompare(b.id));
  }
  function parkedPath(id: string, removalId: string) {
    if (!idPattern.test(id) || !activationPattern.test(removalId)) fail('plugin_update_changed');
    return join(root, privateDirectory, `retired-${id}-${removalId}`);
  }
  function park(
    target: string,
    id: string,
    removalId: string = randomUUID(),
    beforeWrite?: () => void,
  ) {
    if (!checkDirectory(target)) fail('plugin_store_current_damaged');
    privateRoot();
    const parked = parkedPath(id, removalId);
    if (lstatSync(parked, { throwIfNoEntry: false })) fail('plugin_update_changed');
    beforeWrite?.();
    try {
      renameSync(target, parked);
    } catch (error) {
      if (
        ['EACCES', 'EPERM', 'EBUSY', 'ENOTEMPTY'].includes(
          (error as NodeJS.ErrnoException).code ?? '',
        )
      )
        fail('plugin_files_in_use');
      throw error;
    }
    return parked;
  }

  function parkedFolders(id: string) {
    if (!idPattern.test(id)) fail('plugin_id_invalid');
    const location = join(root, privateDirectory);
    if (!checkDirectory(root) || !checkDirectory(location)) return [];
    const prefix = `retired-${id}-`;
    return readdirSync(location)
      .filter(
        (name) => name.startsWith(prefix) && activationPattern.test(name.slice(prefix.length)),
      )
      .map((name) => join(location, name));
  }

  function legacyFolders(id: string) {
    if (!checkDirectory(marketPath(id))) return [];
    return [versionsPath(id), join(marketPath(id), 'provenance')].filter((path) =>
      lstatSync(path, { throwIfNoEntry: false }),
    );
  }

  function removeFiles(id: string, additional: readonly string[] = []) {
    let clean = true;
    for (const path of additional) {
      try {
        park(path, id);
      } catch {
        clean = false;
      }
    }
    for (const path of parkedFolders(id)) {
      try {
        if (!checkDirectory(path)) fail('plugin_store_unavailable');
        rmSync(path, { recursive: true, maxRetries: 2, retryDelay: 100 });
      } catch {
        clean = false;
      }
    }
    return clean;
  }

  function discardDirectory(path: string) {
    if (!lstatSync(path, { throwIfNoEntry: false })) return false;
    if (!checkDirectory(path)) fail('plugin_removed_data_pending');
    return true;
  }
  function discardDataPaths(id: string) {
    return [
      [root, marketPath(id)],
      [root, join(root, privateDirectory), statePath(id)],
    ]
      .filter((ancestors) => ancestors.every(discardDirectory))
      .map((ancestors) => join(ancestors.at(-1)!, 'data'));
  }
  function readDiscardIntent(id: string): string | null | undefined {
    try {
      if (![root, join(root, privateDirectory), statePath(id)].every(discardDirectory)) return;
      const path = discardIntentPath(id);
      if (!lstatSync(path, { throwIfNoEntry: false })) return;
      const bytes = verifiedBytes(path, 128).toString('utf8');
      const owner: unknown = JSON.parse(bytes)?.registration;
      if (
        (owner === null || (typeof owner === 'string' && digestPattern.test(owner))) &&
        JSON.stringify({ registration: owner }) === bytes
      )
        return owner;
    } catch {
      // Absence must be proved without following an aliased directory or intent file.
    }
    return fail('plugin_removed_data_pending');
  }
  function clearDiscardIntent(id: string, owner: string | null) {
    if (readDiscardIntent(id) !== owner) fail('plugin_removed_data_pending');
    try {
      unlinkSync(discardIntentPath(id));
      fsyncDirectory(statePath(id));
    } catch {
      fail('plugin_removed_data_pending');
    }
  }
  function prepareDataDiscard(id: string, entry: RecordEntry | undefined, keepData: boolean) {
    try {
      const discard = readDiscardIntent(id);
      const owner = entry ? sha256(JSON.stringify(entry)) : null;
      if (discard !== undefined) {
        // Only a fresh remove of a positively current installation may supersede its receipt.
        if (!entry) return discard;
        if (JSON.stringify(readWritable(id)) !== JSON.stringify(entry))
          fail('plugin_store_write_denied');
        if (keepData) {
          clearDiscardIntent(id, discard);
          return;
        }
        if (discard === owner) return discard;
      }
      if (
        keepData ||
        (!entry && !discardDataPaths(id).some((path) => lstatSync(path, { throwIfNoEntry: false })))
      )
        return;
      privateRoot();
      directory(statePath(id));
      storeJSON(discardIntentPath(id), { registration: owner });
      return owner;
    } catch (cause) {
      // A pending-data result for removal confirms its registration was already withdrawn.
      throw Error(entry ? 'plugin_store_write_denied' : 'plugin_removed_data_pending', { cause });
    }
  }
  function discardPluginData(id: string, owner: string | null) {
    if (read(id).kind !== 'absent' || readDiscardIntent(id) !== owner)
      fail('plugin_removed_data_pending');
    try {
      for (const path of discardDataPaths(id)) {
        if (!discardDirectory(path)) continue;
        rmSync(path, { recursive: true, maxRetries: 2, retryDelay: 100 });
        fsyncDirectory(dirname(path));
      }
    } catch {
      fail('plugin_removed_data_pending');
    }
    clearDiscardIntent(id, owner);
  }
  function preserveLegacyData(id: string) {
    const legacy = join(marketPath(id), 'data');
    if (!lstatSync(legacy, { throwIfNoEntry: false })) return;
    if (!checkDirectory(legacy)) fail('plugin_store_write_denied');
    privateRoot();
    const parent = directory(statePath(id));
    const target = join(parent, 'data');
    if (lstatSync(target, { throwIfNoEntry: false })) fail('plugin_data_location_conflict');
    try {
      renameSync(legacy, target);
      fsyncDirectory(parent);
      fsyncDirectory(dirname(legacy));
    } catch (cause) {
      throw Error('plugin_store_write_denied', { cause });
    }
    // If retiring the package fails, dataPath will use the same bytes in the private directory.
  }
  return {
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
    readWritable,
    parkedPath,
    prepareDataDiscard,
    preserveLegacyData,
    parkedFolders,
    provenancePath,
    installedStdio,
    stdioLaunch,
    environment,
    marketplaceMcp,
    packageConfigurationTarget,
    packageConfigPath,
    packageConfiguration,
  };
}
