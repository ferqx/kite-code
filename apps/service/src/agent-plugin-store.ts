import { createHash, randomUUID } from 'node:crypto';
import {
  closeSync,
  constants,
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
import { assertAgentPluginFilePath } from './agent-plugin-github';
import { type AgentPluginPackage, inspectAgentPluginPackage } from './agent-plugin-package';
import {
  type InstalledUserSkill,
  parsePluginSkillSnapshotPath,
  pluginSkillSnapshotPath,
  type SealedPluginSkill,
} from './installed-user-skills';

type PackageBytes = {
  source: string;
  revision: string;
  ref?: string | null;
  files: ReadonlyMap<string, Uint8Array>;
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
const fail = (code: string): never => {
  throw Error(code);
};
const sha256 = (bytes: string | Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const idFor = (source: string) => `plugin-${sha256(source.toLowerCase())}`;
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
export function createAgentPluginStore(profilePath: string) {
  const root = join(profilePath, 'agent-plugins');
  const marketPath = (id: string) => {
    if (!idPattern.test(id)) fail('plugin_id_invalid');
    return join(root, id);
  };
  const currentPath = (id: string) => join(marketPath(id), 'current.json');
  const versionsPath = (id: string) => join(marketPath(id), 'versions');
  const pathFor = (entry: Pick<RecordEntry, 'id' | 'revision' | 'content'>) =>
    join(versionsPath(entry.id), `${entry.revision}-${entry.content}`);
  const provenancePath = (
    entry: Pick<RecordEntry, 'id' | 'source' | 'ref' | 'revision' | 'content'>,
  ) => {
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
      versionsPath(entry.id),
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
  const writeRoot = () => {
    if (!checkDirectory(profilePath)) fail('plugin_store_unavailable');
    directory(root);
  };
  const read = (id: string): CurrentRecord => {
    const file = currentPath(id);
    try {
      for (const path of [root, marketPath(id)]) {
        if (!lstatSync(path, { throwIfNoEntry: false })) return { kind: 'absent' };
        if (!checkDirectory(path)) return { kind: 'damaged' };
      }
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
      if (!validRecord(value, id) || !hasSnapshot(value)) return { kind: 'damaged' };
      return { kind: 'ready', entry: value };
    } catch {
      return { kind: 'damaged' };
    }
  };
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
    return names
      .filter((name) => idPattern.test(name))
      .sort()
      .flatMap((id) => {
        const record = read(id);
        return record.kind === 'ready' ? [record.entry] : [];
      });
  }
  function publish(
    input: PackageBytes,
    workspaceId?: string,
    update?: { id: string; revision: string },
  ) {
    assertWorkspace(workspaceId);
    if (!repositoryPattern.test(input.source) || !revisionPattern.test(input.revision))
      fail('plugin_source_invalid');
    const id = idFor(input.source);
    const previous = readWritable(id);
    if (input.files.size > 4096) fail('plugin_store_limit');
    let total = 0;
    for (const bytes of input.files.values()) {
      total += bytes.length;
      if (bytes.length > 16 * 1024 * 1024 || total > 64 * 1024 * 1024) fail('plugin_store_limit');
    }
    const inspected = inspectAgentPluginPackage(input.files);
    writeRoot();
    const prepared = [...input.files].sort(([a], [b]) => (a < b ? -1 : a === b ? 0 : 1));
    const folded = new Map<string, string>();
    for (const [path] of prepared) {
      const parts = safePath(path);
      for (let i = 1; i <= parts.length; i++) {
        const prefix = parts.slice(0, i).join('/');
        const key = prefix.toLowerCase().normalize('NFC');
        if (folded.has(key) && folded.get(key) !== prefix) fail('plugin_package_path_invalid');
        folded.set(key, prefix);
      }
    }
    // The commit is displayed and the content digest binds the exact staged bytes.
    const fileDigests: SnapshotProvenance['files'] = prepared.map(([path, bytes]) => [
      path,
      sha256(bytes),
    ]);
    const content = sha256(JSON.stringify(fileDigests));
    if (update) {
      if (
        !previous ||
        id !== update.id ||
        previous.revision !== update.revision ||
        previous.ref !== input.ref
      )
        fail('plugin_update_changed');
    }
    if (previous?.revision === input.revision) {
      if (previous.content !== content) fail('plugin_inspection_changed');
      // Duplicate installation does not rotate the existing installation identity.
      return project(previous);
    }
    if (previous && !update) fail('plugin_update_requires_confirmation');
    const existing = records(true);
    if (!previous && existing.length >= 96) fail('plugin_store_limit');
    const entry: RecordEntry = {
      ...inspected,
      format: 1,
      packageFormat,
      id,
      source: input.source,
      revision: input.revision,
      ...(input.ref !== undefined ? { ref: input.ref } : {}),
      content,
      skillDigests: Object.fromEntries(
        inspected.skills.map((skill) => [skill.name, sha256(input.files.get(skill.path)!)]),
      ),
      // Update or reinstall never carries an older installation's MCP grant.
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
    const market = directory(marketPath(id));
    const parent = directory(versionsPath(id));
    const target = pathFor(entry);
    const stage = directory(join(parent, `.stage-${randomUUID()}`));
    try {
      for (const [path, bytes] of prepared) {
        const parts = safePath(path);
        let base = stage;
        for (const part of parts.slice(0, -1)) base = directory(join(base, part));
        put(join(base, parts.at(-1)!), bytes);
      }
      // A still-referenced snapshot is not replaced. Validate the exact cached
      // bytes before reuse and never resolve a ref after confirmation.
      if (lstatSync(target, { throwIfNoEntry: false })) {
        if (!checkDirectory(target)) fail('plugin_store_unavailable');
        for (const [path, bytes] of prepared) {
          const parts = safePath(path);
          let base = target;
          for (const part of parts.slice(0, -1)) {
            base = join(base, part);
            if (!checkDirectory(base)) fail('plugin_store_unavailable');
          }
          const file = join(base, parts.at(-1)!);
          const stat = lstatSync(file);
          if (
            !stat.isFile() ||
            stat.nlink !== 1 ||
            stat.size !== bytes.length ||
            sha256(readFileSync(file)) !== sha256(bytes)
          )
            fail('plugin_store_unavailable');
        }
      } else {
        fsyncDirectory(stage);
        renameSync(stage, target);
        fsyncDirectory(parent);
      }
      const sourceFact: SnapshotProvenance = {
        format: 1,
        packageFormat,
        source: input.source,
        ...(input.ref !== undefined ? { ref: input.ref } : {}),
        revision: input.revision,
        content,
        files: fileDigests,
      };
      // Keep provenance outside the package tree: no archive entry can replace it.
      // Distinct explicit selectors for identical bytes can coexist after reinstall.
      const sourcePath = provenancePath(entry);
      directory(join(market, 'provenance'));
      const existingFact = lstatSync(sourcePath, { throwIfNoEntry: false });
      if (!existingFact) storeJSON(sourcePath, sourceFact);
      else {
        const expected = JSON.stringify(sourceFact);
        const { packageFormat: _format, ...legacyFact } = sourceFact;
        const legacy = JSON.stringify(legacyFact);
        if (
          !existingFact.isFile() ||
          existingFact.nlink !== 1 ||
          (existingFact.size !== Buffer.byteLength(expected) &&
            existingFact.size !== Buffer.byteLength(legacy))
        )
          fail('plugin_store_unavailable');
        const actual = readFileSync(sourcePath, 'utf8');
        if (actual !== expected && actual !== legacy) fail('plugin_store_unavailable');
      }
      storeJSON(currentPath(id), entry);
    } finally {
      if (lstatSync(stage, { throwIfNoEntry: false })) rmSync(stage, { recursive: true });
    }
    return project(entry);
  }
  const checksPath = (pluginId: string) => join(marketPath(pluginId), 'connection-checks');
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
        if (![root, marketPath(pluginId), checksPath(pluginId)].every(checkDirectory)) return;
        const path = checkPath(pluginId, slot);
        const stat = lstatSync(path, { throwIfNoEntry: false });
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
      directory(checksPath(pluginId));
      storeJSON(file, { binding, status });
    },
    list(workspaceId?: string) {
      assertWorkspace(workspaceId);
      return records().map((entry) => project(entry));
    },
    install(input: PackageBytes, workspaceId?: string) {
      return publish(input, workspaceId);
    },
    update(input: PackageBytes, pluginId: string, previousRevision: string, workspaceId?: string) {
      return publish(input, workspaceId, { id: pluginId, revision: previousRevision });
    },
    remove(pluginId: string) {
      if (!readWritable(pluginId)) fail('plugin_not_installed');
      unlinkSync(currentPath(pluginId));
      fsyncDirectory(marketPath(pluginId));
      // Do not delete a snapshot a live Run can still be reading. It is not a
      // registration after removing the record and cannot be found by a new Run.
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
    /** Only original persisted Runtime selections may use records no longer enabled. */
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
        const install = join(versionsPath(plugin!), object!);
        const skillRoot = join(install, 'skills');
        const path = join(skillRoot, name!);
        try {
          const document = join(path, 'SKILL.md');
          // Don't supply a readable binding for missing or untrusted originals.
          // The normal reader independently reopens and verifies their digest.
          if (
            (!portable && relative(record.path, path) !== '') ||
            !checkDirectory(root) ||
            !checkDirectory(marketPath(plugin!)) ||
            !checkDirectory(versionsPath(plugin!)) ||
            !checkDirectory(install) ||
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
    mcpSources(workspaceId: string) {
      assertWorkspace(workspaceId);
      return records().flatMap((entry) =>
        entry.mcp.flatMap((mcp) =>
          mcp.transport === 'streamable-http' && mcp.endpoint
            ? [
                {
                  pluginId: entry.id,
                  revision: `${entry.revision}:${entry.content}:${activationFor(entry, workspaceId)}`,
                  name: mcp.name,
                  url: mcp.endpoint,
                },
              ]
            : [],
        ),
      );
    },
  };
}
