import type { BigIntStats } from 'node:fs';
import { lstat, mkdir, mkdtemp, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join, relative } from 'node:path';
import type { SkillMarketplaceInstallResult } from './skill-marketplace-contract';

const documentName = 'SKILL.md';
type SnapshotFile = { path: string; contents: string | Uint8Array };
type ErrorCode =
  | 'invalid_skill_marketplace_selection'
  | 'skill_marketplace_invalid_snapshot'
  | 'skill_marketplace_unsafe_directory'
  | 'skill_marketplace_target_occupied'
  | 'skill_marketplace_reserved_name'
  | 'skill_marketplace_install_failed'
  | 'skill_marketplace_version_changed'
  | 'skill_marketplace_uninstall_failed';

export class SkillMarketplaceError extends Error {
  readonly code: ErrorCode;

  constructor(code: ErrorCode) {
    super(code);
    this.code = code;
  }
}

export type Directory = { path: string; stat: BigIntStats };

export async function statIfPresent(path: string) {
  try {
    return await lstat(path, { bigint: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

export async function checkDirectory(path: string, expected?: BigIntStats): Promise<Directory> {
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

export async function userDirectoryPaths(root: string) {
  // The host selects the user root. Canonicalize its trusted home ancestor, then
  // create only the fixed application and skill directories below that ancestor.
  const configuration = dirname(root);
  const home = await realpath(dirname(configuration));
  const parent = join(home, basename(configuration));
  return { parent, skills: join(parent, basename(root)) };
}

export async function userDirectories(root: string) {
  const paths = await userDirectoryPaths(root);
  const parent = await ensureDirectory(paths.parent);
  const skills = await ensureDirectory(paths.skills);
  return { parent, skills };
}

export async function checkRoot({ parent, skills }: Awaited<ReturnType<typeof userDirectories>>) {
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

export async function publishSnapshot(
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
