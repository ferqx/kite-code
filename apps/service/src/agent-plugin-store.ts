import { createHash, randomUUID } from 'node:crypto';
import {
  closeSync,
  constants,
  fchmodSync,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import type { ManagedPluginMcpSource } from '@kite-ai/agent/config';
import {
  type ManagedPluginMcpApprovalProof,
  managedPluginMcpServerId,
} from '@kite-ai/agent/mcp-entry';
import { type AgentPluginFiles, digestPluginFile, visitFileRange } from './agent-plugin-files';
import { assertAgentPluginFilePath } from './agent-plugin-github';
import {
  type AgentPluginMcp,
  type AgentPluginPackage,
  inspectAgentPluginMcp,
  inspectAgentPluginPackage,
} from './agent-plugin-package';
import { pluginStdioEntry, withinPluginDirectory } from './agent-plugin-stdio';
import {
  type InstalledUserSkill,
  parsePluginSkillSnapshotPath,
  pluginSkillSnapshotPath,
  type SealedPluginSkill,
} from './installed-user-skills';
import type { McpEnvironmentReader } from './mcp-launch-configuration';

type PackageBytes = {
  source: string;
  revision: string;
  ref?: string | null;
  files: AgentPluginFiles;
};
export type AgentPluginInstallation = AgentPluginPackage & {
  id: string;
  source: string;
  revision: string;
  ref?: string | null;
  enabled: boolean;
};
type RecordEntry = Omit<AgentPluginInstallation, 'enabled'> & {
  format?: 1;
  packageFormat?: 'agent-plugins@1';
  content: string;
  repositoryDirectory?: string;
  skillDigests: Record<string, string>;
  activation?: string;
  activations?: Record<string, string>;
};

type SnapshotProvenance = {
  format: 1;
  packageFormat: 'agent-plugins@1';
  source: string;
  ref?: string | null;
  revision: string;
  content: string;
  files: Array<[path: string, sha256: string]>;
};

type CurrentRecord =
  | { kind: 'absent' | 'damaged' | 'unsupported' }
  | { kind: 'ready'; entry: RecordEntry };

const packageFormat = 'agent-plugins@1';
const revisionPattern = /^[a-f0-9]{40}$/;
const digestPattern = /^[a-f0-9]{64}$/;
const idPattern = /^plugin-[a-f0-9]{64}$/;
const repositoryPattern = /^[a-z\d][a-z\d-]{0,38}\/[a-z\d_.-]{1,100}$/i;
const workspacePattern = /^[a-z\d][a-z\d._:-]{0,199}$/i;
// Limit the full settings-list projection before it can exceed Native IPC's
// response budget. Workspaces are not projected, only their enabled flag is.
const projectionLimit = 512 * 1024;
const projectionBytes = (entry: RecordEntry) => Buffer.byteLength(JSON.stringify(project(entry)));
const activationPattern = /^[a-f0-9-]{36}$/;
const repositoryMetadata = '.kite-plugin';
const privateDirectory = '.kite-plugin-state';
const fail = (code: string): never => {
  throw Error(code);
};
const sha256 = (bytes: string | Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const idFor = (source: string) => `plugin-${sha256(source.toLowerCase())}`;
const repoName = (source: string) => source.slice(source.indexOf('/') + 1);
export const managedPluginSkillId = (pluginId: string, name: string) =>
  `plugin-skill-${sha256(JSON.stringify([pluginId, name]))}`;

export type PluginConnectionCheck = 'public' | 'authenticated' | 'blocked';

export class PluginSkillSnapshotUnavailable extends Error {
  readonly code = 'plugin_skill_snapshot_unavailable';
  readonly retryable = false;
  constructor() {
    super('plugin_skill_snapshot_unavailable');
  }
}

function assertWorkspace(workspaceId: string | undefined) {
  if (workspaceId !== undefined && !workspacePattern.test(workspaceId))
    fail('plugin_workspace_invalid');
}

function safePath(path: string) {
  assertAgentPluginFilePath(path);
  return path.split('/');
}
function checkDirectory(path: string) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  return (
    !!stat?.isDirectory() &&
    !stat.isSymbolicLink() &&
    relative(path, realpathSync.native(path)) === ''
  );
}
function directory(path: string) {
  if (!lstatSync(path, { throwIfNoEntry: false })) {
    try {
      mkdirSync(path, { mode: 0o700 });
      // Publish new directory entries before a current record can refer to them.
      fsyncDirectory(dirname(path));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
  }
  if (!checkDirectory(path)) fail('plugin_store_unavailable');
  return path;
}
function fsyncDirectory(path: string) {
  if (process.platform === 'win32') return;
  const fd = openSync(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}
function put(path: string, bytes: Uint8Array | string) {
  const fd = openSync(path, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, 0o600);
  try {
    writeFileSync(fd, bytes);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}
function storeJSON(file: string, data: object) {
  const temporary = join(dirname(file), `.write-${randomUUID()}`);
  put(temporary, JSON.stringify(data));
  try {
    renameSync(temporary, file);
    fsyncDirectory(dirname(file));
  } finally {
    if (lstatSync(temporary, { throwIfNoEntry: false })) unlinkSync(temporary);
  }
}

function verifiedFile<T>(path: string, read: (fd: number, size: number) => T): T {
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.nlink !== 1 || relative(path, realpathSync.native(path)))
    fail('plugin_mcp_snapshot_unavailable');
  const fd = openSync(
    path,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
  );
  try {
    const actual = fstatSync(fd);
    if (
      !actual.isFile() ||
      actual.nlink !== 1 ||
      actual.dev !== stat.dev ||
      actual.ino !== stat.ino ||
      actual.size !== stat.size
    )
      fail('plugin_mcp_snapshot_unavailable');
    const result = read(fd, stat.size);
    const after = fstatSync(fd);
    if (after.size !== stat.size || after.nlink !== 1) fail('plugin_mcp_snapshot_unavailable');
    return result;
  } finally {
    closeSync(fd);
  }
}
function verifiedBytes(path: string, maximum?: number) {
  return verifiedFile(path, (fd, size) => {
    if (maximum !== undefined && size > maximum) fail('plugin_mcp_snapshot_unavailable');
    const buffer = Buffer.allocUnsafe(size);
    let offset = 0;
    visitFileRange(fd, 0, size, (chunk) => {
      buffer.set(chunk, offset);
      offset += chunk.length;
    });
    return buffer;
  });
}
function verifiedDigest(path: string, onMatch?: (fd: number) => void, expected?: string) {
  return verifiedFile(path, (fd, size) => {
    const digest = createHash('sha256');
    visitFileRange(fd, 0, size, (chunk) => digest.update(chunk));
    const value = digest.digest('hex');
    if (value === expected) onMatch?.(fd);
    return value;
  });
}
function validRecord(value: unknown, id: string): value is RecordEntry {
  if (!value || typeof value !== 'object') return false;
  const v = value as RecordEntry;
  return (
    (v.format === undefined || v.format === 1) &&
    (v.packageFormat === undefined || v.packageFormat === packageFormat) &&
    v.id === id &&
    typeof v.source === 'string' &&
    repositoryPattern.test(v.source) &&
    idFor(v.source) === id &&
    (v.repositoryDirectory === undefined ||
      (typeof v.repositoryDirectory === 'string' &&
        /^[a-z\d_.-]{1,100}$/i.test(v.repositoryDirectory) &&
        v.repositoryDirectory.toLowerCase() === repoName(v.source).toLowerCase() &&
        !['.', '..', privateDirectory].includes(v.repositoryDirectory.toLowerCase()))) &&
    typeof v.revision === 'string' &&
    revisionPattern.test(v.revision) &&
    (v.ref == null || (typeof v.ref === 'string' && v.ref.length > 0 && v.ref.length <= 256)) &&
    typeof v.content === 'string' &&
    digestPattern.test(v.content) &&
    !!v.manifest &&
    typeof v.manifest.name === 'string' &&
    Array.isArray(v.skills) &&
    v.skills.every(
      (s) =>
        s &&
        typeof s.name === 'string' &&
        /^[a-z0-9][a-z0-9-]{0,63}$/.test(s.name) &&
        s.path === `skills/${s.name}/SKILL.md`,
    ) &&
    Array.isArray(v.mcp) &&
    v.mcp.every(
      (m) =>
        m &&
        typeof m.name === 'string' &&
        ['stdio', 'sse', 'streamable-http'].includes(m.transport),
    ) &&
    Array.isArray(v.diagnostics) &&
    !!v.skillDigests &&
    typeof v.skillDigests === 'object' &&
    v.skills.every((s) => digestPattern.test(v.skillDigests[s.name] ?? '')) &&
    ((typeof v.activation === 'string' &&
      activationPattern.test(v.activation) &&
      v.activations === undefined) ||
      (v.activation === undefined &&
        !!v.activations &&
        typeof v.activations === 'object' &&
        !Array.isArray(v.activations) &&
        Object.entries(v.activations).every(
          ([key, activation]) =>
            workspacePattern.test(key) &&
            typeof activation === 'string' &&
            activationPattern.test(activation),
        )))
  );
}

function activationFor(entry: RecordEntry, workspaceId: string) {
  if (entry.activation) return entry.activation;
  // Preserve explicitly approved legacy bindings only in their original Workspace.
  if (entry.activations && Object.hasOwn(entry.activations, workspaceId))
    return entry.activations[workspaceId]!;
  // Existing registrations are now global but must enter the normal MCP approval flow.
  const fallback = sha256(JSON.stringify(['legacy-market-activation', entry.id, entry.content]));
  return [
    fallback.slice(0, 8),
    fallback.slice(8, 12),
    fallback.slice(12, 16),
    fallback.slice(16, 20),
    fallback.slice(20, 32),
  ].join('-');
}

function project(entry: RecordEntry): AgentPluginInstallation {
  const { id, source, revision, ref, manifest, skills, mcp, diagnostics } = entry;
  return {
    id,
    source,
    revision,
    ...(ref !== undefined ? { ref } : {}),
    manifest,
    skills,
    mcp,
    diagnostics,
    enabled: true,
  };
}

/** Main is the writer; Service consumes records, never derives paths from user configuration. */
export function createAgentPluginStore(profilePath: string, environment?: McpEnvironmentReader) {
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
  const dataPath = (id: string) => {
    const legacy = join(marketPath(id), 'data');
    if (checkDirectory(marketPath(id)) && checkDirectory(legacy)) return legacy;
    return join(statePath(id), 'data');
  };
  const pathFor = (
    entry: Pick<RecordEntry, 'id' | 'revision' | 'content' | 'repositoryDirectory'>,
  ) =>
    entry.repositoryDirectory
      ? join(root, entry.repositoryDirectory)
      : join(versionsPath(entry.id), `${entry.revision}-${entry.content}`);
  const provenancePath = (
    entry: Pick<
      RecordEntry,
      'id' | 'source' | 'ref' | 'revision' | 'content' | 'repositoryDirectory'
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
  const hasSnapshot = (entry: RecordEntry) => {
    const snapshot = pathFor(entry);
    const directories = [
      ...(entry.repositoryDirectory ? [] : [versionsPath(entry.id)]),
      snapshot,
      ...(entry.skills.length
        ? [
            join(snapshot, 'skills'),
            ...entry.skills.map((skill) => join(snapshot, 'skills', skill.name)),
          ]
        : []),
    ];
    if (!directories.every(checkDirectory)) return false;
    return [
      'plugin.json',
      ...(entry.mcp.length ? ['mcp.json'] : []),
      ...entry.skills.map((skill) => skill.path),
    ].every((path) => {
      const stat = lstatSync(join(snapshot, path), { throwIfNoEntry: false });
      return !!stat?.isFile() && stat.nlink === 1;
    });
  };
  function provenanceFiles(entry: RecordEntry) {
    const path = provenancePath(entry);
    if (!checkDirectory(dirname(path))) fail('plugin_mcp_snapshot_unavailable');
    const fact = JSON.parse(
      verifiedBytes(path).toString('utf8'),
    ) as Partial<SnapshotProvenance> | null;
    if (
      fact?.format !== 1 ||
      (fact.packageFormat !== undefined && fact.packageFormat !== packageFormat) ||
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
  function installedStdio(entry: RecordEntry): AgentPluginMcp[] {
    if (!entry.mcp.some(({ transport }) => transport === 'stdio')) return [];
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
  const sourceRevision = (entry: RecordEntry, workspaceId: string) =>
    `${entry.revision}:${entry.content}:${activationFor(entry, workspaceId)}`;

  function verifySnapshotForLaunch(entry: RecordEntry, command: string) {
    const snapshot = pathFor(entry);
    const files = provenanceFiles(entry);
    const directories = new Map<string, Set<string>>([['', new Set()]]);
    for (const [path, digest] of files) {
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
      if (verifiedDigest(file) !== digest) fail('plugin_mcp_snapshot_unavailable');
    }
    for (const [path, children] of directories) {
      const folder = join(snapshot, path);
      if (!checkDirectory(folder)) fail('plugin_mcp_snapshot_unavailable');
      const actual = readdirSync(folder).filter(
        (name) => path || !entry.repositoryDirectory || name !== repositoryMetadata,
      );
      if (actual.length !== children.size || actual.some((name) => !children.has(name)))
        fail('plugin_mcp_snapshot_unavailable');
    }
    // Archive files are written non-executable. Only the explicitly approved bundled launcher receives execute permission.
    if (process.platform !== 'win32' && command.startsWith('./')) {
      const path = withinPluginDirectory(snapshot, command);
      const digest = files.get(relative(snapshot, path).split(sep).join('/'));
      const actual = verifiedDigest(
        path,
        (fd) => {
          if ((fstatSync(fd).mode & 0o100) === 0) fchmodSync(fd, 0o700);
        },
        digest,
      );
      if (!digest || actual !== digest) fail('plugin_mcp_snapshot_unavailable');
    }
  }
  const writeRoot = () => {
    if (!checkDirectory(profilePath)) fail('plugin_store_unavailable');
    directory(root);
  };
  function readCurrent(folder: string, id?: string): CurrentRecord {
    try {
      const packageFolder = join(root, folder);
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
        const header = value as { format?: unknown; packageFormat?: unknown };
        if (
          (Number.isSafeInteger(header.format) && Number(header.format) > 1) ||
          (typeof header.packageFormat === 'string' && header.packageFormat !== packageFormat)
        )
          return { kind: 'unsupported' };
      }
      const recordId = id ?? (value as Partial<RecordEntry> | null)?.id;
      if (
        typeof recordId !== 'string' ||
        !idPattern.test(recordId) ||
        !validRecord(value, recordId) ||
        value.repositoryDirectory !== (id ? undefined : folder) ||
        (!id && repositoryClaim(folder) !== `${value.id}:${value.revision}:${value.content}`) ||
        !hasSnapshot(value)
      )
        return { kind: 'damaged' };
      return { kind: 'ready', entry: value };
    } catch {
      return { kind: 'damaged' };
    }
  }
  function repositoryClaim(folder: string) {
    const packageFolder = join(root, folder);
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
  function park(target: string, id: string) {
    if (!checkDirectory(target)) fail('plugin_store_current_damaged');
    const parked = join(privateRoot(), `retired-${id}-${randomUUID()}`);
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

  function publish(
    input: PackageBytes,
    workspaceId?: string,
    update?: { id: string; revision: string },
    progress?: (completed: number, total: number) => void,
  ) {
    assertWorkspace(workspaceId);
    if (!repositoryPattern.test(input.source) || !revisionPattern.test(input.revision))
      fail('plugin_source_invalid');
    const id = idFor(input.source);
    const registration = sourceRegistration(input.source);
    if (registration.kind === 'damaged') fail('plugin_store_current_damaged');
    if (registration.kind === 'unsupported') fail('plugin_store_current_unsupported');
    const previous = registration.kind === 'ready' ? registration.entry : undefined;
    const folder = previous?.repositoryDirectory ?? repoName(input.source);
    safePath(folder);
    if (folder.toLowerCase() === privateDirectory) fail('plugin_repository_conflict');
    if (
      update &&
      (!previous ||
        id !== update.id ||
        previous.revision !== update.revision ||
        previous.ref !== input.ref)
    )
      fail('plugin_update_changed');
    if (previous && !update && previous.revision !== input.revision)
      fail('plugin_update_requires_confirmation');

    const inspected = inspectAgentPluginPackage(input.files);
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
    if (previous?.revision === input.revision) {
      const files = prepared.map((path) => [path, digestPluginFile(input.files, path)]);
      if (previous.content !== sha256(JSON.stringify(files))) fail('plugin_inspection_changed');
      return installed(previous);
    }
    const existing = records(true);
    if (!previous && existing.length >= 96) fail('plugin_store_limit');
    removeFiles(id, previous ? [] : legacyFolders(id));
    const stage = directory(join(privateRoot(), `.install-${randomUUID()}`));
    const files: SnapshotProvenance['files'] = [];
    let lastReport = 0;
    try {
      progress?.(0, prepared.length);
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
      const content = sha256(JSON.stringify(files));
      const digests = new Map(files);
      const entry: RecordEntry = {
        ...inspected,
        mcp: inspected.mcp.map(({ stdio: _configuration, ...part }) => part),
        format: 1,
        packageFormat,
        id,
        source: input.source,
        revision: input.revision,
        ...(input.ref !== undefined ? { ref: input.ref } : {}),
        repositoryDirectory: folder,
        content,
        skillDigests: Object.fromEntries(
          inspected.skills.map((skill) => [skill.name, digests.get(skill.path)!]),
        ),
        activation: randomUUID(),
      };
      if (
        Buffer.byteLength(JSON.stringify(entry)) > 131072 ||
        existing.reduce(
          (sum, other) => sum + (other.id === id ? 0 : projectionBytes(other)),
          projectionBytes(entry),
        ) > projectionLimit
      )
        fail('plugin_store_limit');

      const metadata = directory(join(stage, repositoryMetadata));
      const provenance: SnapshotProvenance = {
        format: 1,
        packageFormat,
        source: input.source,
        ...(input.ref !== undefined ? { ref: input.ref } : {}),
        revision: input.revision,
        content,
        files,
      };
      storeJSON(join(metadata, 'files.json'), provenance);
      storeJSON(join(metadata, 'current.json'), entry);
      put(join(metadata, 'owner'), `${entry.id}:${entry.revision}:${entry.content}`);
      fsyncDirectory(metadata);
      fsyncDirectory(stage);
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
      return installed(entry);
    } finally {
      if (checkDirectory(stage)) rmSync(stage, { recursive: true });
    }
  }

  const checksPath = (pluginId: string) => join(statePath(pluginId), 'connection-checks');
  const checkPath = (pluginId: string, slot: string) => {
    if (!digestPattern.test(slot)) fail('plugin_connection_check_invalid');
    return join(checksPath(pluginId), `${slot}.json`);
  };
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
    list(workspaceId?: string) {
      assertWorkspace(workspaceId);
      return records().map(installed);
    },
    registration(source: string, workspaceId?: string) {
      assertWorkspace(workspaceId);
      if (!repositoryPattern.test(source)) fail('plugin_source_invalid');
      const record = sourceRegistration(source);
      return record.kind === 'ready'
        ? { state: 'installed' as const, plugin: installed(record.entry) }
        : { state: record.kind };
    },
    install(
      input: PackageBytes,
      workspaceId?: string,
      progress?: (completed: number, total: number) => void,
    ) {
      return publish(input, workspaceId, undefined, progress);
    },
    update(
      input: PackageBytes,
      pluginId: string,
      previousRevision: string,
      workspaceId?: string,
      progress?: (completed: number, total: number) => void,
    ) {
      return publish(input, workspaceId, { id: pluginId, revision: previousRevision }, progress);
    },
    remove(pluginId: string) {
      const entry = readWritable(pluginId);
      if (!entry) {
        const legacy = legacyFolders(pluginId);
        if (!legacy.length && !parkedFolders(pluginId).length) fail('plugin_not_installed');
        if (!removeFiles(pluginId, legacy)) fail('plugin_removed_files_pending');
        return;
      }
      if (
        entry.repositoryDirectory &&
        checkDirectory(marketPath(pluginId)) &&
        lstatSync(currentPath(pluginId), { throwIfNoEntry: false })
      ) {
        // An interrupted legacy update must not make the old registration reappear.
        unlinkSync(currentPath(pluginId));
        fsyncDirectory(marketPath(pluginId));
      }
      const target = entry.repositoryDirectory ? pathFor(entry) : versionsPath(pluginId);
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
    },
    skills(workspaceId: string): InstalledUserSkill[] {
      assertWorkspace(workspaceId);
      return records().flatMap((entry) =>
        entry.skills.map((skill) => {
          const root = join(pathFor(entry), 'skills');
          return {
            id: managedPluginSkillId(entry.id, skill.name),
            path: join(root, skill.name),
            root,
            digest: entry.skillDigests[skill.name],
            plugin: true,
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
          !/^[a-f0-9]{40}-[a-f0-9]{64}$/.test(object) ||
          layout !== 'skills' ||
          !name ||
          !/^[a-z0-9][a-z0-9-]{0,63}$/.test(name) ||
          managedPluginSkillId(plugin, name) !== record.id
        )
          unavailable();
        const current = portable ? read(plugin!) : undefined;
        const install =
          current?.kind === 'ready' &&
          current.entry.repositoryDirectory &&
          object === `${current.entry.revision}-${current.entry.content}`
            ? pathFor(current.entry)
            : undefined;
        const pack = install ?? join(versionsPath(plugin!), object!);
        const skillRoot = join(pack, 'skills');
        const path = join(skillRoot, name!);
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
        };
      });
    },
    prepareStdio(workspaceId: string, binding: ManagedPluginMcpApprovalProof, serverId: string) {
      assertWorkspace(workspaceId);
      const record = read(binding.pluginId);
      if (record.kind !== 'ready' || sourceRevision(record.entry, workspaceId) !== binding.revision)
        return fail('plugin_mcp_source_unavailable');
      const entry = record.entry;
      const component = installedStdio(entry).find(
        ({ name }) => managedPluginMcpServerId(entry.id, name) === serverId,
      );
      if (!component?.stdio) return fail('plugin_mcp_source_unavailable');
      const root = pathFor(entry);
      const data = dataPath(entry.id);
      const transport = pluginStdioEntry(component.stdio, root, data, environment);
      verifySnapshotForLaunch(entry, component.stdio.command);
      if (dirname(data) === statePath(entry.id)) {
        privateRoot();
        directory(statePath(entry.id));
      }
      directory(data);
      if (!transport.cwd || !checkDirectory(transport.cwd)) fail('plugin_mcp_path_invalid');
    },
    mcpSources(workspaceId: string): ManagedPluginMcpSource[] {
      assertWorkspace(workspaceId);
      return records().flatMap((entry) => {
        const identity = { pluginId: entry.id, revision: sourceRevision(entry, workspaceId) };
        return installed(entry).mcp.flatMap<ManagedPluginMcpSource>((mcp) => {
          const source = { ...identity, name: mcp.name };
          if (mcp.transport === 'streamable-http' && mcp.endpoint)
            return [{ ...source, url: mcp.endpoint }];
          if (mcp.transport === 'stdio' && mcp.stdio) {
            try {
              return [
                {
                  ...source,
                  stdio: pluginStdioEntry(
                    mcp.stdio,
                    pathFor(entry),
                    dataPath(entry.id),
                    environment,
                  ),
                },
              ];
            } catch {
              // A missing launcher only disables this component, not the rest of the package.
            }
          }
          return [];
        });
      });
    },
  };
}
