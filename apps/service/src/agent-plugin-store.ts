import { createHash, randomUUID } from 'node:crypto';
import {
  type BigIntStats,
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
import { setImmediate as yieldToHost } from 'node:timers/promises';
import { AgentError } from '@kite-ai/agent';
import type { ManagedPluginMcpSource } from '@kite-ai/agent/config';
import {
  isMcpRegistryCredential,
  type ManagedPluginMcpApprovalProof,
  managedPluginMcpServerId,
} from '@kite-ai/agent/mcp-entry';
import { type AgentPluginFiles, digestPluginFile, fileRangeChunks } from './agent-plugin-files';
import { assertAgentPluginFilePath } from './agent-plugin-github';
import {
  type AgentPluginMcp,
  type AgentPluginPackage,
  inspectAgentPluginMcp,
  inspectAgentPluginPackage,
  inspectMarketplacePluginPackage,
  type MarketplacePluginPackageOptions,
  marketplacePluginPackageOptions,
} from './agent-plugin-package';
import {
  type RegistryPluginContext,
  registryHostLaunch,
  registryHostMirrors,
  registryInspection,
  registryPackageArgumentFields,
  resolveRegistryPackageArguments,
} from './agent-plugin-registry';
import { pluginStdioEntry, withinPluginDirectory } from './agent-plugin-stdio';
import {
  type InstalledUserSkill,
  parsePluginSkillSnapshotPath,
  pluginSkillSnapshotPath,
  type SealedPluginSkill,
} from './installed-user-skills';
import type { McpEnvironmentReader } from './mcp-launch-configuration';
import type { RegistryPackageConfigurationTarget } from './registry-mcp-package-config';
import {
  type RegistryEnvironmentHead,
  type RegistryEnvironmentTarget,
  registryEnvironmentHeadSchema,
} from './registry-package-environment';
import type { RegistryRuntime } from './registry-python-runtime';

type PackageBytes = {
  source: string;
  revision: string;
  ref?: string | null;
  files: AgentPluginFiles;
  marketplace?: { entryId: string } & (
    | { options: MarketplacePluginPackageOptions; registry?: never }
    | { registry: RegistryPluginContext; options?: never }
  );
};
export type AgentPluginInstallation = AgentPluginPackage & {
  id: string;
  source: string;
  revision: string;
  ref?: string | null;
  enabled: boolean;
  disabledComponents?: PluginDisabledComponents;
  installedAt?: number;
  updatedAt?: number;
  marketplaceEntryId?: string;
  rollbackAvailable?: true;
  rollbackRevision?: string;
};
type PluginComponentKind = 'mcp' | 'skill';
type PluginDisabledComponents = Partial<Record<PluginComponentKind, readonly string[]>>;
type MarketplaceCurrentIdentity = {
  pluginId: string;
  previousRevision: string;
  previousContent: string;
  previousActivation: string | null;
};
type MarketplacePublicationIdentity = MarketplaceCurrentIdentity & {
  candidateRevision: string;
  candidateContent: string;
};
export type MarketplacePluginPublication = MarketplacePublicationIdentity &
  ({ kind: 'update' } | { kind: 'rollback' });
type MarketplacePluginUpdatePublication = Extract<MarketplacePluginPublication, { kind: 'update' }>;
export type MarketplacePluginWithdrawal = MarketplaceCurrentIdentity & {
  previousRecord: string;
} & (
    | { kind: 'disable' }
    | { kind: 'remove'; keepData: boolean; removalId: string }
    | { kind: 'component'; component: PluginComponentKind; name: string; enabled: boolean }
  );
type MarketplacePluginRemoval = Extract<MarketplacePluginWithdrawal, { kind: 'remove' }>;
type PluginComponentToggle = Extract<MarketplacePluginWithdrawal, { kind: 'component' }>;

type RecordEntry = Omit<
  AgentPluginInstallation,
  'enabled' | 'rollbackAvailable' | 'rollbackRevision'
> & {
  format?: 1 | 2;
  enabled?: false;
  packageFormat?: StoredPackageFormat;
  content: string;
  repositoryDirectory?: string;
  metadataPaths?: readonly string[];
  previousObject?: string;
  credentialInstance?: string;
  skillDigests: Record<string, string>;
  activation?: string;
  activations?: Record<string, string>;
};

type SnapshotProvenance = {
  format: 1;
  packageFormat: StoredPackageFormat;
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
// Historical format tags only identify sealed records for readback and removal.
const retiredPackageFormats = ['codex', 'claude'] as const;
type RetiredPackageFormat = (typeof retiredPackageFormats)[number];
type StoredPackageFormat = typeof packageFormat | RetiredPackageFormat | 'registry' | 'skill';
const retiredPackageFormat = (format: StoredPackageFormat | undefined) =>
  retiredPackageFormats.some((retired) => retired === format);
const revisionPattern = /^[a-f0-9]{40}$/;
const digestPattern = /^[a-f0-9]{64}$/;
const objectPattern = /^[a-f0-9]{40}-[a-f0-9]{64}$/;
const idPattern = /^plugin-[a-f0-9]{64}$/;
const repositoryPattern = /^[a-z\d][a-z\d-]{0,38}\/[a-z\d_.-]{1,100}$/i;
const workspacePattern = /^[a-z\d][a-z\d._:-]{0,199}$/i;
// Limit the full settings-list projection before it can exceed Native IPC's
// response budget. Workspaces are not projected, only their enabled flag is.
const projectionLimit = 512 * 1024;
const projectionBytes = (entry: RecordEntry) => Buffer.byteLength(JSON.stringify(project(entry)));
const activationPattern = /^[a-f0-9-]{36}$/;
const repositoryMetadata = '.kite-plugin';
const importContextPath = `${repositoryMetadata}/marketplace.json`;
const privateDirectory = '.kite-plugin-state';
const validPublicationTime = (value: unknown) =>
  value === undefined || (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0);
const fail = (code: string): never => {
  throw Error(code);
};
const sha256 = (bytes: string | Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const idFor = (source: string) => `plugin-${sha256(source.toLowerCase())}`;
const idForMarketplace = (entryId: string) =>
  `plugin-${sha256(JSON.stringify(['marketplace-entry', entryId]))}`;
const validMarketplaceId = (id: unknown): id is string =>
  typeof id === 'string' && id.length > 0 && id.length <= 512 && !/\p{Cc}/u.test(id);
function allowedGitSource(source: string) {
  if (repositoryPattern.test(source)) return true;
  try {
    const url = new URL(source);
    return (
      source.length <= 512 &&
      url.protocol === 'https:' &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash &&
      url.pathname.length > 1
    );
  } catch {
    return false;
  }
}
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

function validFilePath(path: unknown): path is string {
  if (typeof path !== 'string') return false;
  try {
    assertAgentPluginFilePath(path);
    return true;
  } catch {
    return false;
  }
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

function* verifiedFile<T>(
  path: string,
  read: (fd: number, size: number) => Generator<void, T>,
): Generator<void, T> {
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
    const result = yield* read(fd, stat.size);
    const after = fstatSync(fd);
    if (after.size !== stat.size || after.nlink !== 1) fail('plugin_mcp_snapshot_unavailable');
    return result;
  } finally {
    closeSync(fd);
  }
}
function completeVerification<T>(steps: Generator<void, T>) {
  let step = steps.next();
  while (!step.done) step = steps.next();
  return step.value;
}
async function completeCooperativeVerification<T>(steps: Generator<void, T>, signal: AbortSignal) {
  const turnBudgetMs = 8;
  let turn = performance.now();
  try {
    signal.throwIfAborted();
    for (let step = steps.next(); ; step = steps.next()) {
      if (step.done) return step.value;
      if (performance.now() - turn < turnBudgetMs) continue;
      await yieldToHost();
      signal.throwIfAborted();
      turn = performance.now();
    }
  } finally {
    // Closing the verifier also releases a file held between read chunks.
    steps.return(undefined as T);
  }
}
function verifiedByteSteps(path: string, maximum?: number) {
  return verifiedFile(path, function* (fd, size) {
    if (maximum !== undefined && size > maximum) fail('plugin_mcp_snapshot_unavailable');
    const buffer = Buffer.allocUnsafe(size);
    let offset = 0;
    for (const chunk of fileRangeChunks(fd, 0, size)) {
      buffer.set(chunk, offset);
      offset += chunk.length;
      yield;
    }
    return buffer;
  });
}
function verifiedBytes(path: string, maximum?: number) {
  return completeVerification(verifiedByteSteps(path, maximum));
}
function verifiedDigest(path: string, onMatch?: (fd: number) => void, expected?: string) {
  return verifiedFile(path, function* (fd, size) {
    const digest = createHash('sha256');
    for (const chunk of fileRangeChunks(fd, 0, size)) {
      digest.update(chunk);
      yield;
    }
    const value = digest.digest('hex');
    if (value === expected) onMatch?.(fd);
    return value;
  });
}
function sameSnapshotNode(before: BigIntStats, after: BigIntStats) {
  return (
    before.dev === after.dev &&
    before.ino === after.ino &&
    before.mode === after.mode &&
    before.size === after.size &&
    before.nlink === after.nlink &&
    before.mtimeNs === after.mtimeNs &&
    before.ctimeNs === after.ctimeNs
  );
}
function componentDisabled(entry: RecordEntry, component: PluginComponentKind, name: string) {
  return entry.disabledComponents?.[component]?.includes(name) ?? false;
}

function validComponentSelection(selection: unknown): boolean {
  return (
    !!selection &&
    typeof selection === 'object' &&
    !Array.isArray(selection) &&
    Object.entries(selection).every(
      ([kind, names]) =>
        (kind === 'skill' || kind === 'mcp') &&
        Array.isArray(names) &&
        names.length <= 256 &&
        new Set(names).size === names.length &&
        names.every((name) => typeof name === 'string' && !!name && name.length <= 128),
    )
  );
}

function validRecord(value: unknown, id: string): value is RecordEntry {
  if (!value || typeof value !== 'object') return false;
  const v = value as RecordEntry;
  const marketplace = v.marketplaceEntryId !== undefined;
  return (
    (v.format === 2
      ? v.enabled === false
      : (v.format === undefined || v.format === 1) && v.enabled === undefined) &&
    (v.packageFormat === undefined ||
      v.packageFormat === packageFormat ||
      (marketplace &&
        (retiredPackageFormat(v.packageFormat) ||
          v.packageFormat === 'registry' ||
          v.packageFormat === 'skill'))) &&
    v.id === id &&
    typeof v.source === 'string' &&
    validPublicationTime(v.installedAt) &&
    validPublicationTime(v.updatedAt) &&
    (v.credentialInstance === undefined ||
      (v.packageFormat === 'registry' &&
        typeof v.credentialInstance === 'string' &&
        activationPattern.test(v.credentialInstance))) &&
    (marketplace
      ? validMarketplaceId(v.marketplaceEntryId) &&
        idForMarketplace(v.marketplaceEntryId) === id &&
        v.repositoryDirectory === id &&
        (v.packageFormat === 'registry' || allowedGitSource(v.source)) &&
        Array.isArray(v.metadataPaths) &&
        v.metadataPaths.every(validFilePath) &&
        (v.previousObject === undefined || objectPattern.test(v.previousObject))
      : repositoryPattern.test(v.source) &&
        idFor(v.source) === id &&
        v.metadataPaths === undefined &&
        v.previousObject === undefined) &&
    (v.repositoryDirectory === undefined ||
      (typeof v.repositoryDirectory === 'string' &&
        /^[a-z\d_.-]{1,100}$/i.test(v.repositoryDirectory) &&
        (marketplace || v.repositoryDirectory.toLowerCase() === repoName(v.source).toLowerCase()) &&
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
        (marketplace
          ? validFilePath(s.path) && (s.path === 'SKILL.md' || s.path.endsWith('/SKILL.md'))
          : s.path === `skills/${s.name}/SKILL.md`),
    ) &&
    Array.isArray(v.mcp) &&
    v.mcp.every(
      (m) =>
        m &&
        typeof m.name === 'string' &&
        ['stdio', 'sse', 'streamable-http'].includes(m.transport) &&
        ((m.registryPackageArguments === undefined && m.registryPackageEnvironment === undefined) ||
          (v.packageFormat === 'registry' && m.transport === 'stdio')) &&
        (m.registryCredential === undefined ||
          (v.packageFormat === 'registry' &&
            m.transport === 'streamable-http' &&
            isMcpRegistryCredential(m.registryCredential))),
    ) &&
    Array.isArray(v.diagnostics) &&
    (v.disabledComponents === undefined || validComponentSelection(v.disabledComponents)) &&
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
  const {
    id,
    source,
    revision,
    ref,
    manifest,
    skills,
    mcp,
    diagnostics,
    marketplaceEntryId,
    installedAt,
    updatedAt,
    disabledComponents,
  } = entry;
  return {
    id,
    source,
    revision,
    ...(ref !== undefined ? { ref } : {}),
    ...(installedAt !== undefined ? { installedAt } : {}),
    ...(updatedAt !== undefined ? { updatedAt } : {}),
    ...(marketplaceEntryId !== undefined ? { marketplaceEntryId } : {}),
    ...(disabledComponents ? { disabledComponents } : {}),
    ...(entry.previousObject
      ? { rollbackAvailable: true as const, rollbackRevision: entry.previousObject.slice(0, 40) }
      : {}),
    manifest,
    skills,
    mcp,
    diagnostics,
    enabled: entry.enabled !== false,
  };
}

function withPublicationTimes(
  entry: RecordEntry,
  previous: RecordEntry | undefined,
  now: number,
): RecordEntry {
  const { installedAt: _installed, updatedAt: _updated, ...configuration } = entry;
  const installedAt = previous ? previous.installedAt : now;
  return {
    ...configuration,
    ...(installedAt !== undefined ? { installedAt } : {}),
    updatedAt: now,
  };
}

function assertPublicationBudget(
  entry: RecordEntry,
  previous: RecordEntry | undefined,
  installed: readonly RecordEntry[],
) {
  // Reserve enough room for the exact time to be assigned at publication.
  const record = withPublicationTimes(entry, previous, Number.MAX_SAFE_INTEGER);
  if (
    Buffer.byteLength(JSON.stringify(record)) > 131072 ||
    installed.reduce(
      (sum, other) => sum + (other.id === entry.id ? 0 : projectionBytes(other)),
      projectionBytes(record),
    ) > projectionLimit
  )
    fail('plugin_store_limit');
}

/** Trusted Plugin host only. Paths derive from the selected Profile and verified identities. */
export function createAgentPluginStore(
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
    if (!entry.mcp.length || retiredPackageFormat(entry.packageFormat)) return [];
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
        if (registry.revision !== entry.revision || registry.context.registryUrl !== entry.source)
          return [];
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
      if (retiredPackageFormat(entry.packageFormat) && entry.mcp.length)
        return {
          ...current,
          mcp: entry.mcp.map(({ name, transport }) => ({ name, transport })),
          diagnostics: [...current.diagnostics, { code: 'plugin_package_format_retired' }],
        };
      return { ...current, mcp: marketplaceMcp(entry) };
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

  function sourceRevision(entry: RecordEntry, workspaceId: string) {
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
    return `${entry.revision}:${identity}:${activationFor(entry, workspaceId)}`;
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
            ![packageFormat, ...retiredPackageFormats, 'registry', 'skill'].includes(
              header.packageFormat,
            ))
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
    if (registry && (registry.revision !== input.revision || input.files.size > 0))
      fail('plugin_source_invalid');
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
    skills(workspaceId: string): InstalledUserSkill[] {
      assertWorkspace(workspaceId);
      return records()
        .filter((entry) => entry.enabled !== false)
        .flatMap((entry) =>
          entry.skills
            .filter(({ name }) => !componentDisabled(entry, 'skill', name))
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
          return installed(entry).mcp.flatMap<ManagedPluginMcpSource>((mcp) => {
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
