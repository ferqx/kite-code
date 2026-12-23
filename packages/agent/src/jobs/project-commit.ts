import { createHash } from 'node:crypto';
import { lstat, mkdtemp, open, rename } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { acquireFileLock } from '../platform/locks';
import {
  createWorkspaceFiles,
  type FileBaseline,
  type FileByteSnapshot,
  type WorkspaceFiles,
} from '../tools/files';
import {
  type LaunchIdentity,
  launchIdentity,
  removeRuntimeTempAsync,
  verifyLaunchIdentities,
} from './launch-identity';
import { editableProjectPath, type ProjectTree, projectTree } from './project-view';

type Change = { path: string; before?: FileByteSnapshot; after: FileByteSnapshot };
const maxBytes = 4 * 1024 * 1024;
function differences(before: ProjectTree, after: ProjectTree) {
  if (
    before.directories.size !== after.directories.size ||
    [...before.directories.keys()].some((key) => !after.directories.has(key)) ||
    [...before.files.keys()].some((path) => !after.files.has(path))
  )
    throw Error('project_removal_or_directory_change');
  const changes: Change[] = [];
  for (const [path, value] of after.files) {
    const prior = before.files.get(path);
    if (prior?.baseline.hash === value.baseline.hash) continue;
    if (
      !editableProjectPath(path) ||
      !/^[-\p{L}\p{N}_ .]+$/u.test(basename(path)) ||
      value.bytes.includes(0)
    )
      throw Error('project_change_unsupported');
    new TextDecoder('utf8', { fatal: true }).decode(value.bytes);
    changes.push({ path, before: prior, after: value });
  }
  return changes;
}
async function sync(path: string) {
  const fd = await open(path, 'r');
  try {
    await fd.sync();
  } finally {
    await fd.close();
  }
}
async function save(directory: string, name: string, content: Uint8Array | string) {
  const file = await open(join(directory, name), 'wx', 0o600);
  try {
    await file.writeFile(content);
    await file.sync();
  } finally {
    await file.close();
  }
  await sync(directory);
}

// Only the active directory can have unfinished publications. Never replay
// instructions from disk. Compare bounded records through the workspace FDs.
async function reconcile(
  active: string,
  root: LaunchIdentity,
  files: WorkspaceFiles,
  execution: string,
  signal: AbortSignal,
) {
  const stat = await lstat(active).catch((error) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (!stat) return;
  try {
    if (!stat.isDirectory()) throw Error();
    const journal = launchIdentity(active);
    if (journal.canonical !== active) throw Error();
    const records = createWorkspaceFiles({
      root: active,
      strictReads: true,
      protectReads: true,
      expectedRootIdentity: { dev: journal.device, ino: journal.inode },
    });
    try {
      const read = async (path: string) =>
        Buffer.from(
          (await records.readBytes(path, { maxBytes: 256 * 1024, signal })).bytes,
        ).toString('utf8');
      const intent = JSON.parse(await read('intent.json'));
      if (
        !isDeepStrictEqual(intent.root, root) ||
        !Array.isArray(intent.changes) ||
        !intent.changes.length ||
        intent.changes.length > 32 ||
        intent.execution === execution
      )
        throw Error();
      const settled = async (name: string) =>
        (await records.inspectIdentity(name)).file !== null && (await read(name)) === '1';
      if (!(await settled('committed')) && !(await settled('rolled-back'))) {
        let original = true,
          published = true;
        for (const change of intent.changes) {
          const actual =
            (await files.inspectIdentity(change.path)).file === null
              ? null
              : (await files.readBytes(change.path, { maxBytes, signal })).baseline.hash;
          original &&= actual === (change.before === null ? null : change.before.hash);
          published &&= actual === change.after;
        }
        if (!original && !published) throw Error();
      }
    } finally {
      await records.close();
    }
    verifyLaunchIdentities([root, journal]);
    await retire(journal);
  } catch {
    throw Error('project_outcome_unknown');
  }
}
async function retire(journal: LaunchIdentity) {
  verifyLaunchIdentities([journal]);
  const retired = journal.canonical + '-settled-' + crypto.randomUUID();
  await rename(journal.canonical, retired);
  await sync(dirname(retired));
  await removeRuntimeTempAsync({ ...journal, canonical: retired, path: retired });
}

/** Commit only after the coalition ended. Never publish a path supplied by
 * an untrusted receipt or repeat a command to resolve a missing receipt. */
export async function commitProject(input: {
  root: LaunchIdentity;
  view: LaunchIdentity;
  control: LaunchIdentity;
  protectedPaths: readonly string[];
  before: ProjectTree;
  signal: AbortSignal;
  executionId: string;
  consume: (files: number, bytes: number) => void;
}) {
  const { root, view, control, signal, before } = input;
  signal.throwIfAborted();
  verifyLaunchIdentities([root, view, control]);
  const after = await projectTree(view, undefined, [], signal);
  const changes = differences(before, after);
  if (!changes.length) return;
  const bytes = changes.reduce(
    (sum, c) => sum + c.after.bytes.length + (c.before?.bytes.length ?? 0),
    0,
  );
  input.consume(changes.length, bytes);
  const key = createHash('sha256')
    .update(JSON.stringify([root.device, root.inode]))
    .digest('hex');
  const lock = acquireFileLock(join(control.canonical, 'project-' + key + '.lock'), 'exclusive');
  try {
    const files = createWorkspaceFiles({
      root: root.canonical,
      strictReads: true,
      protectReads: true,
      protectedPaths: input.protectedPaths,
      expectedRootIdentity: { dev: root.device, ino: root.inode },
    });
    try {
      const active = join(control.canonical, 'project-journal-' + key);
      await reconcile(active, root, files, input.executionId, signal);
      for (const change of changes) {
        const { parent, file } = await files.inspectIdentity(change.path);
        const dir = dirname(change.path);
        if (
          !isDeepStrictEqual(parent, before.directories.get(dir === '.' ? '' : dir)) ||
          (change.before
            ? !isDeepStrictEqual(
                (await files.readBytes(change.path, { maxBytes, signal })).baseline,
                change.before.baseline,
              )
            : file !== null)
        )
          throw Error('project_conflict');
      }
      let dir = await mkdtemp(join(control.canonical, 'project-journal-'));
      let journal = launchIdentity(dir);
      await sync(control.canonical);
      const published: { change: Change; base: FileBaseline }[] = [];
      let settled = false;
      try {
        for (const [index, change] of changes.entries()) {
          if (change.before) await save(dir, 'before-' + index, change.before.bytes);
          await save(dir, 'after-' + index, change.after.bytes);
        }
        await save(
          dir,
          'intent.json',
          JSON.stringify({
            execution: input.executionId,
            root,
            changes: changes.map((c) => ({
              path: c.path,
              before: c.before?.baseline ?? null,
              after: c.after.baseline.hash,
            })),
          }),
        );
        verifyLaunchIdentities([root, control, journal]);
        await rename(dir, active);
        dir = active;
        journal = { ...journal, path: dir, canonical: dir };
        await sync(control.canonical);
        for (const [index, change] of changes.entries()) {
          signal.throwIfAborted();
          verifyLaunchIdentities([root, control, journal]);
          const dirName = dirname(change.path);
          const expected = before.directories.get(dirName === '.' ? '' : dirName);
          if (!isDeepStrictEqual((await files.inspectIdentity(change.path)).parent, expected))
            throw Error('project_conflict');
          const result = await files.restore({
            path: change.path,
            base: change.before?.baseline ?? null,
            bytes: change.after.bytes,
            maxBytes,
          });
          published.push({ change, base: result.baseline });
          await save(dir, 'published-' + index, JSON.stringify(result.baseline));
        }
        signal.throwIfAborted();
        await save(dir, 'committed', '1');
        settled = true;
      } catch (error) {
        if ((error as { code?: string })?.code === 'file_publish_outcome_unknown')
          throw Error('project_outcome_unknown');
        try {
          for (const { change, base } of published.reverse()) {
            if (change.before)
              await files.restore({
                path: change.path,
                bytes: change.before.bytes,
                base,
                maxBytes,
              });
            else await files.remove({ path: change.path, base, maxBytes });
          }
          await save(dir, 'rolled-back', '1');
          settled = true;
        } catch {
          throw Error('project_outcome_unknown');
        }
        throw error;
      } finally {
        if (settled) await retire(journal).catch(() => {});
      }
    } finally {
      await files.close();
    }
  } finally {
    lock.release();
  }
}
