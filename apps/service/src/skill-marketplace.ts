import { createBuiltinSkillSources } from '@kite-ai/agent/skills';
import { createHash } from 'node:crypto';
import { type BigIntStats, constants } from 'node:fs';
import {
  lstat,
  mkdir,
  mkdtemp,
  open,
  opendir,
  readdir,
  realpath,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative } from 'node:path';
import {
  installedSkillIdPrefix,
  isSkillMarketplaceQuery,
  isSkillMarketplaceSelection,
  isSkillMarketplaceUninstallSelection,
  type SkillMarketplaceInstallResult,
  type SkillMarketplaceResult,
  type SkillMarketplaceSelection,
  type SkillMarketplaceUninstallResult,
  type SkillMarketplaceUninstallSelection,
} from './skill-marketplace-contract';

import { portableSkillDescription, portableSkillMetadata } from './agent-plugin-package';
import {
  documentBytes,
  fileLimit,
  registerSkillSnapshotPath,
  safeSegment,
  snapshotBytes,
} from './skill-snapshot-limits';

const registry = 'https://www.skills.sh';
const resultLimit = 30;
const searchBytes = 256 * 1024;
const documentName = 'SKILL.md';
const reservedSkillNames = new Set(createBuiltinSkillSources().map(({ id }) => id));

type ErrorCode =
  | 'invalid_skill_marketplace_query'
  | 'invalid_skill_marketplace_selection'
  | 'skill_marketplace_unavailable'
  | 'skill_marketplace_rate_limited'
  | 'skill_marketplace_invalid_response'
  | 'skill_marketplace_snapshot_unavailable'
  | 'skill_marketplace_invalid_snapshot'
  | 'skill_marketplace_unsafe_directory'
  | 'skill_marketplace_target_occupied'
  | 'skill_marketplace_reserved_name'
  | 'skill_marketplace_install_failed'
  | 'skill_marketplace_version_changed'
  | 'skill_marketplace_uninstall_failed';

class SkillMarketplaceError extends Error {
  readonly code: ErrorCode;

  constructor(code: ErrorCode) {
    super(code);
    this.code = code;
  }
}

type Fetch = (url: URL, init: RequestInit) => Promise<Response>;
type SnapshotFile = { path: string; contents: string };
type Directory = { path: string; stat: BigIntStats };

type GithubSkillSource = {
  repository: string;
  ref: string;
  directory: string;
  name?: string;
};
type GithubSkillApproval = Readonly<
  GithubSkillSource & {
    name: string;
    revision: string;
    description: string;
    snapshotSha256: string;
  }
>;
type GithubSkillInstaller = {
  acquire: (
    repository: string,
    ref: string,
    directory: string,
    signal?: AbortSignal,
  ) => Promise<{
    source: string;
    revision: string;
    files: ReadonlyMap<string, Uint8Array>;
  }>;
  validateDocument: (name: string, bytes: Uint8Array) => string;
};

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

async function registryJson(
  fetch: Fetch,
  url: URL,
  action: 'search' | 'download',
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  const timeout = AbortSignal.timeout(12_000);
  const download = action === 'download';
  const byteLimit = download ? snapshotBytes : searchBytes;
  const invalid = download
    ? 'skill_marketplace_invalid_snapshot'
    : 'skill_marketplace_invalid_response';
  try {
    const response = await fetch(url, {
      headers: { Accept: 'application/json' },
      credentials: 'omit',
      redirect: 'error',
      signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
    });
    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      if (response.status === 429)
        throw new SkillMarketplaceError('skill_marketplace_rate_limited');
      if (download && response.status === 404)
        throw new SkillMarketplaceError('skill_marketplace_snapshot_unavailable');
      throw new SkillMarketplaceError('skill_marketplace_unavailable');
    }
    const body = response.body;
    if (!body) throw new SkillMarketplaceError(invalid);
    if (Number(response.headers.get('content-length')) > byteLimit) {
      void body.cancel().catch(() => {});
      throw new SkillMarketplaceError(invalid);
    }
    const reader = body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      while (true) {
        const chunk = await reader.read();
        if (chunk.done) break;
        size += chunk.value.byteLength;
        if (size > byteLimit) {
          void reader.cancel().catch(() => {});
          throw new SkillMarketplaceError(invalid);
        }
        chunks.push(chunk.value);
      }
    } finally {
      reader.releaseLock();
    }
    signal?.throwIfAborted();
    try {
      const contents = new TextDecoder('utf-8', { fatal: true }).decode(
        Buffer.concat(chunks, size),
      );
      const decoded = record(JSON.parse(contents) as unknown);
      if (!decoded) throw new SkillMarketplaceError(invalid);
      return decoded;
    } catch {
      throw new SkillMarketplaceError(invalid);
    }
  } catch (error) {
    signal?.throwIfAborted();
    if (error instanceof SkillMarketplaceError) throw error;
    throw new SkillMarketplaceError('skill_marketplace_unavailable');
  }
}

function readResults(value: unknown): SkillMarketplaceResult[] {
  if (!Array.isArray(value)) throw new SkillMarketplaceError('skill_marketplace_invalid_response');
  const results = new Map<string, SkillMarketplaceResult>();
  for (const item of value) {
    const row = record(item);
    if (!row || (row.sourceType !== undefined && row.sourceType !== 'github')) continue;
    const selection = { source: row.source, skillId: row.skillId };
    if (!isSkillMarketplaceSelection(selection)) continue;
    const id = `${selection.source}/${selection.skillId}`;
    const key = id.toLowerCase();
    if (row.id !== id || results.has(key)) continue;
    const { name, installs } = row;
    if (
      typeof name !== 'string' ||
      name.length > 160 ||
      !name.trim() ||
      /[\p{C}\p{Zl}\p{Zp}]/u.test(name) ||
      typeof installs !== 'number' ||
      !Number.isSafeInteger(installs) ||
      installs < 0
    )
      continue;
    results.set(key, { ...selection, name: name.trim(), installs });
    if (results.size === resultLimit) break;
  }
  return [...results.values()];
}

function readSnapshot(value: Record<string, unknown>): SnapshotFile[] {
  const invalid = 'skill_marketplace_invalid_snapshot';
  const files = value.files;
  if (!Array.isArray(files) || !files.length || files.length > fileLimit)
    throw new SkillMarketplaceError(invalid);
  const paths = new Map<string, { spelling: string; file: boolean }>();
  const snapshot: SnapshotFile[] = [];
  let hasDocument = false;
  for (const item of files) {
    const row = record(item);
    if (typeof row?.path !== 'string' || typeof row.contents !== 'string')
      throw new SkillMarketplaceError(invalid);
    const { path, contents } = row;
    if (!registerSkillSnapshotPath(paths, path, true)) throw new SkillMarketplaceError(invalid);
    if (path === documentName) {
      if (
        !contents.trim() ||
        contents.includes('\0') ||
        Buffer.byteLength(contents) > documentBytes
      )
        throw new SkillMarketplaceError(invalid);
      hasDocument = true;
    }
    snapshot.push({ path, contents });
  }
  if (!hasDocument) throw new SkillMarketplaceError(invalid);
  return snapshot;
}

async function statIfPresent(path: string) {
  try {
    return await lstat(path, { bigint: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

async function checkDirectory(path: string, expected?: BigIntStats): Promise<Directory> {
  const stat = await statIfPresent(path);
  if (
    !stat?.isDirectory() ||
    stat.isSymbolicLink() ||
    relative(path, await realpath(path)) !== '' ||
    (expected && (stat.dev !== expected.dev || stat.ino !== expected.ino))
  )
    throw new SkillMarketplaceError('skill_marketplace_unsafe_directory');
  return { path, stat };
}

async function ensureDirectory(path: string): Promise<Directory> {
  try {
    await mkdir(path, { mode: 0o700 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }
  return checkDirectory(path);
}

async function userDirectoryPaths(root: string) {
  // The host selects the user root. Canonicalize its trusted home ancestor, then
  // create only the fixed application and skill directories below that ancestor.
  const configuration = dirname(root);
  const home = await realpath(dirname(configuration));
  const parent = join(home, basename(configuration));
  return { parent, skills: join(parent, basename(root)) };
}

async function userDirectories(root: string) {
  const paths = await userDirectoryPaths(root);
  const parent = await ensureDirectory(paths.parent);
  const skills = await ensureDirectory(paths.skills);
  return { parent, skills };
}

async function checkRoot({ parent, skills }: Awaited<ReturnType<typeof userDirectories>>) {
  await checkDirectory(parent.path, parent.stat);
  await checkDirectory(skills.path, skills.stat);
}

async function removeOwnedDirectory(
  root: Awaited<ReturnType<typeof userDirectories>>,
  directory: Directory,
) {
  await checkRoot(root);
  await checkDirectory(directory.path, directory.stat);
  await rm(directory.path, { recursive: true });
}

async function occupied(path: string): Promise<boolean> {
  const stat = await statIfPresent(path);
  if (!stat) return false;
  if (stat.isDirectory() && !stat.isSymbolicLink() && relative(path, await realpath(path)) === '') {
    const document = await statIfPresent(join(path, documentName));
    if (document?.isFile() && document.nlink === 1n && document.size > 0) return true;
  }
  throw new SkillMarketplaceError('skill_marketplace_target_occupied');
}

function verifyUninstallDocument(stat: BigIntStats | undefined, expected?: BigIntStats) {
  if (
    !stat?.isFile() ||
    stat.nlink !== 1n ||
    stat.size === 0n ||
    stat.size > documentBytes ||
    (expected &&
      (stat.dev !== expected.dev ||
        stat.ino !== expected.ino ||
        stat.size !== expected.size ||
        stat.mtimeNs !== expected.mtimeNs ||
        stat.ctimeNs !== expected.ctimeNs))
  )
    throw new SkillMarketplaceError('skill_marketplace_version_changed');
  return stat;
}

async function verifyUninstallVersion(path: string, version: string) {
  const expected = verifyUninstallDocument(await statIfPresent(path));
  const handle = await open(
    path,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
  );
  try {
    verifyUninstallDocument(await handle.stat({ bigint: true }), expected);
    const bytes = Buffer.alloc(Number(expected.size));
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
      if (bytesRead === 0) throw new SkillMarketplaceError('skill_marketplace_version_changed');
      offset += bytesRead;
    }
    verifyUninstallDocument(await handle.stat({ bigint: true }), expected);
    let body: string;
    try {
      // Match the Service's catalogue version, including UTF-8 BOM handling.
      body = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      throw new SkillMarketplaceError('skill_marketplace_version_changed');
    }
    if (body.includes('\0') || createHash('sha256').update(body).digest('hex') !== version)
      throw new SkillMarketplaceError('skill_marketplace_version_changed');
    return expected;
  } finally {
    await handle.close();
  }
}

type ProtectSkillRead = (absolutePath: string) => void | Promise<void>;

async function localSkillSnapshot(
  source: string,
  check: () => void,
  signal?: AbortSignal,
  protectRead?: ProtectSkillRead,
) {
  check();
  signal?.throwIfAborted();
  await protectRead?.(source);
  const root = await checkDirectory(source);
  const files: SnapshotFile[] = [];
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let bytes = 0;
  let entries = 0;
  const visit = async (directory: Directory, prefix: string) => {
    signal?.throwIfAborted();
    check();
    await checkDirectory(root.path, root.stat);
    await checkDirectory(directory.path, directory.stat);
    await protectRead?.(directory.path);
    await checkDirectory(directory.path, directory.stat);
    const children = await opendir(directory.path);
    for await (const child of children) {
      signal?.throwIfAborted();
      check();
      if (++entries > fileLimit || !safeSegment(child.name))
        throw new SkillMarketplaceError('skill_marketplace_invalid_snapshot');
      const path = prefix + child.name;
      if (Buffer.byteLength(path) > 512 || path.split('/').length > 12)
        throw new SkillMarketplaceError('skill_marketplace_invalid_snapshot');
      const absolute = join(directory.path, child.name);
      await protectRead?.(absolute);
      check();
      signal?.throwIfAborted();
      await checkDirectory(directory.path, directory.stat);
      const stat = await lstat(absolute, { bigint: true });
      if (stat.isDirectory() && !stat.isSymbolicLink()) {
        await visit(await checkDirectory(absolute, stat), `${path}/`);
        continue;
      }
      if (
        !stat.isFile() ||
        stat.isSymbolicLink() ||
        stat.nlink !== 1n ||
        stat.size > BigInt(snapshotBytes - bytes)
      )
        throw new SkillMarketplaceError('skill_marketplace_invalid_snapshot');
      const unchanged = (actual: BigIntStats) =>
        actual.isFile() &&
        actual.nlink === 1n &&
        actual.dev === stat.dev &&
        actual.ino === stat.ino &&
        actual.size === stat.size &&
        actual.mtimeNs === stat.mtimeNs &&
        actual.ctimeNs === stat.ctimeNs;
      check();
      signal?.throwIfAborted();
      const handle = await open(
        absolute,
        constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
      );
      try {
        if (!unchanged(await handle.stat({ bigint: true })))
          throw new SkillMarketplaceError('skill_marketplace_version_changed');
        const length = Number(stat.size);
        const data = Buffer.alloc(length + 1);
        let offset = 0;
        while (offset < data.length) {
          const { bytesRead } = await handle.read(data, offset, data.length - offset, offset);
          if (!bytesRead) break;
          offset += bytesRead;
        }
        await checkDirectory(directory.path, directory.stat);
        if (
          offset !== length ||
          !unchanged(await handle.stat({ bigint: true })) ||
          !unchanged(await lstat(absolute, { bigint: true }))
        )
          throw new SkillMarketplaceError('skill_marketplace_version_changed');
        bytes += length;
        files.push({ path, contents: decoder.decode(data.subarray(0, length)) });
      } finally {
        await handle.close();
      }
    }
  };
  await visit(root, '');
  return readSnapshot({ files });
}

/**
 * Read/validate only, for the trusted conversation workspace. The workspace
 * root is host-resolved; Tool JSON may supply only its relative directory.
 * Keep the returned primitive bytes in memory for the later confirmation.
 */
export async function prepareWorkspaceLocalSkill(
  input: { workspaceRoot: string; relativeDirectory: string },
  options: {
    checkCurrent: () => void;
    protectRead: ProtectSkillRead;
    signal?: AbortSignal;
  },
): Promise<
  Readonly<{
    name: string;
    description: string;
    directory: string;
    files: readonly Readonly<SnapshotFile>[];
  }>
> {
  const { workspaceRoot, relativeDirectory } = input;
  const { checkCurrent, protectRead, signal } = options;
  if (
    !isAbsolute(workspaceRoot) ||
    typeof relativeDirectory !== 'string' ||
    Buffer.byteLength(relativeDirectory) > 400
  )
    throw new SkillMarketplaceError('invalid_skill_marketplace_selection');
  const parts = relativeDirectory.split('/');
  const name = parts.at(-1)!;
  if (
    parts.length > 10 ||
    !parts.every(safeSegment) ||
    !isSkillMarketplaceSelection({ source: 'local/custom', skillId: name })
  )
    throw new SkillMarketplaceError('invalid_skill_marketplace_selection');

  checkCurrent();
  signal?.throwIfAborted();
  const workspace = await checkDirectory(workspaceRoot);
  const guardedRead = async (path: string) => {
    checkCurrent();
    signal?.throwIfAborted();
    await checkDirectory(workspace.path, workspace.stat);
    await protectRead(path);
    checkCurrent();
    signal?.throwIfAborted();
  };
  const files = await localSkillSnapshot(
    join(workspace.path, ...parts),
    checkCurrent,
    signal,
    guardedRead,
  );
  checkCurrent();
  signal?.throwIfAborted();
  await checkDirectory(workspace.path, workspace.stat);
  checkCurrent();
  signal?.throwIfAborted();
  const document = files.find((file) => file.path === documentName)!;
  let description: string;
  try {
    description = portableSkillDescription(name, Buffer.from(document.contents, 'utf8'));
  } catch {
    throw new SkillMarketplaceError('skill_marketplace_invalid_snapshot');
  }
  return Object.freeze({
    name,
    description,
    directory: relativeDirectory,
    files: Object.freeze(files.map((file) => Object.freeze(file))),
  });
}

async function stageSnapshot(stage: Directory, files: SnapshotFile[], signal?: AbortSignal) {
  const directories = new Set<string>();
  for (const { path, contents } of files) {
    signal?.throwIfAborted();
    await checkDirectory(stage.path, stage.stat);
    const parts = path.split('/');
    for (let index = 1; index < parts.length; index++) {
      const directory = join(stage.path, ...parts.slice(0, index));
      if (directories.has(directory)) continue;
      await mkdir(directory, { mode: 0o700 });
      directories.add(directory);
    }
    await writeFile(join(stage.path, ...parts), contents, { flag: 'wx', mode: 0o600 });
  }
}

async function publishSnapshot(
  root: Awaited<ReturnType<typeof userDirectories>>,
  name: string,
  files: SnapshotFile[],
  signal?: AbortSignal,
  check?: () => void,
): Promise<SkillMarketplaceInstallResult> {
  await checkRoot(root);
  signal?.throwIfAborted();
  check?.();
  const stage = await checkDirectory(await mkdtemp(join(root.skills.path, '.install-')));
  const destination = join(root.skills.path, name);
  try {
    await stageSnapshot(stage, files, signal);
    const entries = (await readdir(stage.path)).filter((entry) => entry !== documentName);
    await checkRoot(root);
    await checkDirectory(stage.path, stage.stat);
    signal?.throwIfAborted();
    try {
      check?.();
      await mkdir(destination, { mode: 0o700 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      if (await occupied(destination)) return { status: 'already-installed', name };
      throw new SkillMarketplaceError('skill_marketplace_target_occupied');
    }
    const target = await checkDirectory(destination);
    try {
      // The exclusive reservation never replaces an existing directory. Readers
      // can only discover the skill once its complete entrypoint is published.
      for (const entry of [...entries, documentName]) {
        await checkRoot(root);
        await checkDirectory(stage.path, stage.stat);
        await checkDirectory(target.path, target.stat);
        const output = join(target.path, entry);
        if (await statIfPresent(output))
          throw new SkillMarketplaceError('skill_marketplace_target_occupied');
        signal?.throwIfAborted();
        check?.();
        await rename(join(stage.path, entry), output);
      }
    } catch (error) {
      if (
        !(
          error instanceof SkillMarketplaceError &&
          error.code === 'skill_marketplace_target_occupied'
        )
      )
        await removeOwnedDirectory(root, target).catch(() => {});
      throw error;
    }
    return { status: 'installed', name };
  } finally {
    await removeOwnedDirectory(root, stage).catch(() => {});
  }
}

export function createSkillMarketplace(options: {
  userSkillRoot: string;
  fetch?: Fetch;
  trashItem?: (path: string) => Promise<void>;
  github?: GithubSkillInstaller;
}) {
  if (!isAbsolute(options.userSkillRoot))
    throw new SkillMarketplaceError('skill_marketplace_unsafe_directory');
  const fetch = options.fetch ?? globalThis.fetch;
  const mutations = new Map<string, Promise<unknown>>();

  async function mutate<T>(name: string, operation: () => Promise<T>): Promise<T> {
    const next = (mutations.get(name) ?? Promise.resolve()).then(operation, operation);
    mutations.set(name, next);
    try {
      return await next;
    } finally {
      if (mutations.get(name) === next) mutations.delete(name);
    }
  }

  async function install(
    selection: SkillMarketplaceSelection,
    signal?: AbortSignal,
  ): Promise<SkillMarketplaceInstallResult> {
    const name = selection.skillId;
    try {
      signal?.throwIfAborted();
      const root = await userDirectories(options.userSkillRoot);
      await checkRoot(root);
      if (await occupied(join(root.skills.path, name)))
        return { status: 'already-installed', name };
      const url = new URL(`/api/download/${selection.source}/${name}`, registry);
      const files = readSnapshot(await registryJson(fetch, url, 'download', signal));
      return await publishSnapshot(root, name, files, signal);
    } catch (error) {
      signal?.throwIfAborted();
      if (error instanceof SkillMarketplaceError) throw error;
      throw new SkillMarketplaceError('skill_marketplace_install_failed');
    }
  }

  async function uninstall(
    { skillId, skillVersion }: SkillMarketplaceUninstallSelection,
    name: string,
  ): Promise<SkillMarketplaceUninstallResult> {
    if (!options.trashItem) throw new SkillMarketplaceError('skill_marketplace_uninstall_failed');
    const absent = { status: 'already-uninstalled', skillId } as const;
    try {
      const paths = await userDirectoryPaths(options.userSkillRoot);
      if (!(await statIfPresent(paths.parent))) return absent;
      const parent = await checkDirectory(paths.parent);
      if (!(await statIfPresent(paths.skills))) return absent;
      const skills = await checkDirectory(paths.skills);
      const destination = join(skills.path, name);
      if (!(await statIfPresent(destination))) return absent;
      const target = await checkDirectory(destination);
      const document = join(target.path, documentName);
      const expected = await verifyUninstallVersion(document, skillVersion);
      await checkRoot({ parent, skills });
      await checkDirectory(target.path, target.stat);
      verifyUninstallDocument(await statIfPresent(document), expected);
      await options.trashItem(target.path);
      return { status: 'uninstalled', skillId };
    } catch (error) {
      if (error instanceof SkillMarketplaceError) throw error;
      throw new SkillMarketplaceError('skill_marketplace_uninstall_failed');
    }
  }

  async function registerPrepared<T extends object>(
    snapshot: { name: string; files: readonly Readonly<SnapshotFile>[]; evidence: T },
    approve: (preview: Readonly<T & { name: string; snapshotSha256: string }>) => Promise<boolean>,
    check: () => void,
    signal?: AbortSignal,
    validateBeforePublish?: () => Promise<void>,
  ): Promise<
    (SkillMarketplaceInstallResult & { documentSha256: string }) | { status: 'not-approved' }
  > {
    const { name } = snapshot;
    if (!isSkillMarketplaceSelection({ source: 'local/custom', skillId: name }))
      throw new SkillMarketplaceError('invalid_skill_marketplace_selection');
    if (reservedSkillNames.has(name))
      throw new SkillMarketplaceError('skill_marketplace_reserved_name');
    check();
    signal?.throwIfAborted();
    const files = readSnapshot({ files: snapshot.files });
    const document = files.find((file) => file.path === documentName)!;
    portableSkillDescription(name, Buffer.from(document.contents, 'utf8'));
    const documentSha256 = createHash('sha256').update(document.contents).digest('hex');
    const snapshotSha256 = createHash('sha256')
      .update(
        JSON.stringify(
          [...files].sort((left, right) =>
            left.path < right.path ? -1 : left.path > right.path ? 1 : 0,
          ),
        ),
      )
      .digest('hex');
    check();
    signal?.throwIfAborted();
    if ((await approve(Object.freeze({ ...snapshot.evidence, name, snapshotSha256 }))) !== true)
      return { status: 'not-approved' };

    return mutate(name, async () => {
      check();
      signal?.throwIfAborted();
      await validateBeforePublish?.();
      check();
      signal?.throwIfAborted();
      const root = await userDirectories(options.userSkillRoot);
      const installed = await publishSnapshot(root, name, files, signal, check);
      // An occupied name is not evidence for the inspected source.
      if (installed.status === 'already-installed')
        throw new SkillMarketplaceError('skill_marketplace_target_occupied');
      return { ...installed, documentSha256 };
    });
  }

  return {
    /** Scoped conversation registration only; settings import remains independent. */
    registerPrepared,
    /** Host-only foundation. The caller supplies a trusted, scoped user-confirmation handler. */
    async registerGithub(
      source: GithubSkillSource,
      approve: (preview: GithubSkillApproval) => Promise<boolean>,
      check: () => void,
      signal?: AbortSignal,
      validateBeforePublish?: () => Promise<void>,
    ): Promise<
      (SkillMarketplaceInstallResult & { documentSha256: string }) | { status: 'not-approved' }
    > {
      const { repository, ref, directory, name: expectedName } = source;
      const github = options.github;
      if (
        !github ||
        !isSkillMarketplaceSelection({ source: repository, skillId: expectedName ?? 'skill' }) ||
        !ref ||
        ref.length > 255 ||
        ref !== ref.trim() ||
        /[\p{C}]/u.test(ref) ||
        Buffer.byteLength(directory) > 400 ||
        (directory !== '' &&
          (directory.split('/').length > 10 || !directory.split('/').every(safeSegment)))
      )
        throw new SkillMarketplaceError('invalid_skill_marketplace_selection');

      check();
      signal?.throwIfAborted();
      const snapshot = await github.acquire(repository, ref, directory, signal);
      check();
      signal?.throwIfAborted();
      if (
        snapshot.source.toLowerCase() !== repository.toLowerCase() ||
        !/^[a-f0-9]{40}$/u.test(snapshot.revision) ||
        (/^[a-f0-9]{40}$/iu.test(ref) && ref.toLowerCase() !== snapshot.revision)
      )
        throw new SkillMarketplaceError('skill_marketplace_invalid_snapshot');
      const prefix = directory ? directory + '/' : '';
      const bytes = snapshot.files.get(prefix + documentName);
      if (!bytes || bytes.byteLength > documentBytes)
        throw new SkillMarketplaceError('skill_marketplace_invalid_snapshot');
      let name: string, description: string;
      try {
        name = portableSkillMetadata(bytes, expectedName).name;
        description = github.validateDocument(name, bytes);
      } catch {
        throw new SkillMarketplaceError('skill_marketplace_invalid_snapshot');
      }
      const rawFiles: SnapshotFile[] = [];
      const decoder = new TextDecoder('utf-8', { fatal: true });
      let total = 0;
      for (const [path, value] of snapshot.files) {
        if (!path.startsWith(prefix)) continue;
        total += value.byteLength;
        if (total > snapshotBytes || rawFiles.length >= fileLimit)
          throw new SkillMarketplaceError('skill_marketplace_invalid_snapshot');
        try {
          rawFiles.push({
            path: path.slice(prefix.length),
            contents: decoder.decode(value),
          });
        } catch {
          throw new SkillMarketplaceError('skill_marketplace_invalid_snapshot');
        }
      }
      return registerPrepared(
        {
          name,
          files: rawFiles,
          evidence: { repository, ref, directory, revision: snapshot.revision, description },
        },
        approve,
        check,
        signal,
        validateBeforePublish,
      );
    },
    async registerLocal(path: string, check: () => void, signal?: AbortSignal) {
      const name = basename(path);
      if (
        !isAbsolute(path) ||
        !isSkillMarketplaceSelection({ source: 'local/custom', skillId: name })
      )
        throw new SkillMarketplaceError('invalid_skill_marketplace_selection');
      return mutate(name, async () => {
        try {
          check();
          signal?.throwIfAborted();
          const files = await localSkillSnapshot(path, check, signal);
          check();
          signal?.throwIfAborted();
          const root = await userDirectories(options.userSkillRoot);
          return await publishSnapshot(root, name, files, signal, check);
        } catch (error) {
          signal?.throwIfAborted();
          if (error instanceof SkillMarketplaceError) throw error;
          check();
          throw new SkillMarketplaceError('skill_marketplace_install_failed');
        }
      });
    },
    async search(query: string, signal?: AbortSignal): Promise<readonly SkillMarketplaceResult[]> {
      if (!isSkillMarketplaceQuery(query))
        throw new SkillMarketplaceError('invalid_skill_marketplace_query');
      const url = new URL('/api/search', registry);
      url.search = new URLSearchParams({ q: query, limit: String(resultLimit) }).toString();
      return readResults((await registryJson(fetch, url, 'search', signal)).skills);
    },
    async install(
      selection: SkillMarketplaceSelection,
      signal?: AbortSignal,
    ): Promise<SkillMarketplaceInstallResult> {
      if (!isSkillMarketplaceSelection(selection))
        throw new SkillMarketplaceError('invalid_skill_marketplace_selection');
      return mutate(selection.skillId, () => install(selection, signal));
    },
    async uninstall(
      selection: SkillMarketplaceUninstallSelection,
    ): Promise<SkillMarketplaceUninstallResult> {
      if (!isSkillMarketplaceUninstallSelection(selection))
        throw new SkillMarketplaceError('invalid_skill_marketplace_selection');
      const name = selection.skillId.slice(installedSkillIdPrefix.length);
      return mutate(name, () => uninstall(selection, name));
    },
  };
}
