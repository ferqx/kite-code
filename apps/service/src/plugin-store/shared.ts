import { createHash, randomUUID } from 'node:crypto';
import {
  type BigIntStats,
  closeSync,
  constants,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { setImmediate as yieldToHost } from 'node:timers/promises';
import { isMcpRegistryCredential } from '@kite-ai/agent/mcp-entry';
import { type AgentPluginFiles, fileRangeChunks } from '../agent-plugin-files';
import { assertAgentPluginFilePath } from '../agent-plugin-github';
import type { AgentPluginPackage, MarketplacePluginPackageOptions } from '../agent-plugin-package';
import type { RegistryPluginContext } from '../agent-plugin-registry';

export type PackageBytes = {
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
export type PluginComponentKind = 'mcp' | 'skill';
type PluginDisabledComponents = Partial<Record<PluginComponentKind, readonly string[]>>;
export type MarketplaceCurrentIdentity = {
  pluginId: string;
  previousRevision: string;
  previousContent: string;
  previousActivation: string | null;
};
export type MarketplacePublicationIdentity = MarketplaceCurrentIdentity & {
  candidateRevision: string;
  candidateContent: string;
};
export type MarketplacePluginPublication = MarketplacePublicationIdentity &
  ({ kind: 'update' } | { kind: 'rollback' });
export type MarketplacePluginUpdatePublication = Extract<
  MarketplacePluginPublication,
  { kind: 'update' }
>;
export type MarketplacePluginWithdrawal = MarketplaceCurrentIdentity & {
  previousRecord: string;
} & (
    | { kind: 'disable' }
    | { kind: 'remove'; keepData: boolean; removalId: string }
    | { kind: 'component'; component: PluginComponentKind; name: string; enabled: boolean }
  );
export type MarketplacePluginRemoval = Extract<MarketplacePluginWithdrawal, { kind: 'remove' }>;
export type PluginComponentToggle = Extract<MarketplacePluginWithdrawal, { kind: 'component' }>;

export type RecordEntry = Omit<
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

export type SnapshotProvenance = {
  format: 1;
  packageFormat: StoredPackageFormat;
  source: string;
  ref?: string | null;
  revision: string;
  content: string;
  files: Array<[path: string, sha256: string]>;
};

export type CurrentRecord =
  | { kind: 'absent' | 'damaged' | 'unsupported' }
  | { kind: 'ready'; entry: RecordEntry };

export const packageFormat = 'agent-plugins@1';
type StoredPackageFormat = typeof packageFormat | 'registry' | 'skill';
export const revisionPattern = /^[a-f0-9]{40}$/;
export const digestPattern = /^[a-f0-9]{64}$/;
export const objectPattern = /^[a-f0-9]{40}-[a-f0-9]{64}$/;
export const idPattern = /^plugin-[a-f0-9]{64}$/;
export const repositoryPattern = /^[a-z\d][a-z\d-]{0,38}\/[a-z\d_.-]{1,100}$/i;
const workspacePattern = /^[a-z\d][a-z\d._:-]{0,199}$/i;
// Limit the full settings-list projection before it can exceed Native IPC's
// response budget. Workspaces are not projected, only their enabled flag is.
const projectionLimit = 512 * 1024;
const projectionBytes = (entry: RecordEntry) => Buffer.byteLength(JSON.stringify(project(entry)));
export const activationPattern = /^[a-f0-9-]{36}$/;
export const repositoryMetadata = '.kite-plugin';
export const importContextPath = `${repositoryMetadata}/marketplace.json`;
export const privateDirectory = '.kite-plugin-state';
const validPublicationTime = (value: unknown) =>
  value === undefined || (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0);
export const fail = (code: string): never => {
  throw Error(code);
};
export const sha256 = (bytes: string | Uint8Array) =>
  createHash('sha256').update(bytes).digest('hex');
export const idFor = (source: string) => `plugin-${sha256(source.toLowerCase())}`;
export const idForMarketplace = (entryId: string) =>
  `plugin-${sha256(JSON.stringify(['marketplace-entry', entryId]))}`;
export const validMarketplaceId = (id: unknown): id is string =>
  typeof id === 'string' && id.length > 0 && id.length <= 512 && !/\p{Cc}/u.test(id);
export function allowedGitSource(source: string) {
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
export const repoName = (source: string) => source.slice(source.indexOf('/') + 1);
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

export function assertWorkspace(workspaceId: string | undefined) {
  if (workspaceId !== undefined && !workspacePattern.test(workspaceId))
    fail('plugin_workspace_invalid');
}

export function safePath(path: string) {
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
export function checkDirectory(path: string) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  return (
    !!stat?.isDirectory() &&
    !stat.isSymbolicLink() &&
    relative(path, realpathSync.native(path)) === ''
  );
}
export function directory(path: string) {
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
export function fsyncDirectory(path: string) {
  if (process.platform === 'win32') return;
  const fd = openSync(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}
export function put(path: string, bytes: Uint8Array | string) {
  const fd = openSync(path, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, 0o600);
  try {
    writeFileSync(fd, bytes);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}
export function storeJSON(file: string, data: object) {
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
export function completeVerification<T>(steps: Generator<void, T>) {
  let step = steps.next();
  while (!step.done) step = steps.next();
  return step.value;
}
export async function completeCooperativeVerification<T>(
  steps: Generator<void, T>,
  signal: AbortSignal,
) {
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
export function verifiedByteSteps(path: string, maximum?: number) {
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
export function verifiedBytes(path: string, maximum?: number) {
  return completeVerification(verifiedByteSteps(path, maximum));
}
export function verifiedDigest(path: string, onMatch?: (fd: number) => void, expected?: string) {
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
export function sameSnapshotNode(before: BigIntStats, after: BigIntStats) {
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
export function componentDisabled(
  entry: RecordEntry,
  component: PluginComponentKind,
  name: string,
) {
  return entry.disabledComponents?.[component]?.includes(name) ?? false;
}

export function validComponentSelection(selection: unknown): boolean {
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

export function validRecord(value: unknown, id: string): value is RecordEntry {
  if (!value || typeof value !== 'object') return false;
  const v = value as RecordEntry;
  const marketplace = v.marketplaceEntryId !== undefined;
  return (
    (v.format === 2
      ? v.enabled === false
      : (v.format === undefined || v.format === 1) && v.enabled === undefined) &&
    (v.packageFormat === undefined ||
      v.packageFormat === packageFormat ||
      (marketplace && (v.packageFormat === 'registry' || v.packageFormat === 'skill'))) &&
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

export function activationFor(entry: RecordEntry, workspaceId: string) {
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

export function project(entry: RecordEntry): AgentPluginInstallation {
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

export function withPublicationTimes(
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

export function assertPublicationBudget(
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
