import { createHash } from 'node:crypto';
import { lstatSync } from 'node:fs';
import { lstat, mkdir, mkdtemp, open, rename, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { publishBuildDirectory } from '../files-native-binding';
import type { FileSelection } from '../permissions/direct-process';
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
import { materialize } from './node-project';

const editable = /\.(?:txt|md|csv|json|css|html|ts|tsx|js|jsx|py)$/iu;
export const restrictedProjectName =
  /(?:^|\/)(?:package(?:-lock)?|tsconfig(?:\..+)?|jsconfig|deno|composer|bun|.*\.config|.*\.lock|manifest)\.[^/]+$/iu;
export function editableProjectPath(path: string) {
  return editable.test(path) && !restrictedProjectName.test(path);
}

export interface ProjectTree {
  files: Map<string, FileByteSnapshot>;
  directories: Map<string, { device: string; inode: string }>;
}
export const privateName =
  /^(?:\.|node_modules$|__pycache__$|venv$|id_(?:rsa|dsa|ecdsa|ed25519)|credentials(?:\.|$)|secrets?(?:\.|$))|\.(?:p12|pfx|pem|key|kdbx|sqlite|db)$/iu;
const fileLimit = 8 * 1024 * 1024;

// The destination is the fresh Job-owned private temporary directory. No
// process can edit it before the host has finished populating the view.
export async function projectTree(
  root: LaunchIdentity,
  destination: string | undefined,
  protectedPaths: readonly string[],
  signal: AbortSignal,
  selection?: FileSelection,
) {
  const tree: ProjectTree = { files: new Map(), directories: new Map() };
  const excludes = protectedPaths
    .map((path) => relative(root.canonical, path))
    .filter((path) => path && path !== '..' && !path.startsWith('../') && !isAbsolute(path));
  const files = createWorkspaceFiles({
    root: root.canonical,
    expectedRootIdentity: { dev: root.device, ino: root.inode },
    strictReads: true,
    protectReads: true,
    protectedPaths: excludes,
  });
  let remaining = 64 * 1024 * 1024;
  let entries = selection ? 16 : 4096;
  const capture = async (path: string, expected?: FileSelection['sources'][number]) => {
    const snapshot = await files.readBytes(path, { maxBytes: fileLimit, signal });
    remaining -= snapshot.bytes.length;
    const { baseline, bytes } = snapshot;
    if (baseline.device !== root.device || remaining < 0) throw Error('project_view_limit');
    if (
      expected &&
      (baseline.device !== expected.dev ||
        baseline.inode !== expected.ino ||
        String(lstatSync(join(root.canonical, path), { bigint: true }).ctimeNs) !== expected.change)
    )
      throw Error('operand_changed');
    tree.files.set(path, snapshot);
    if (destination)
      await writeFile(join(destination, path), bytes, {
        flag: 'wx',
        mode: selection ? 0o400 : 0o600,
        signal,
      });
  };
  const visit = async (directory: string, depth: number): Promise<void> => {
    if (depth > 24) throw Error('project_view_limit');
    const identity = launchIdentity(join(root.canonical, directory));
    if (identity.device !== root.device || identity.canonical !== join(root.canonical, directory))
      throw Error('project_view_invalid');
    tree.directories.set(directory, { device: identity.device, inode: identity.inode });
    if (destination) await mkdir(join(destination, directory), { mode: 0o700 });
    if (selection && destination) {
      remaining = fileLimit;
      for (const name of selection.absent)
        if ((await files.inspectIdentity(name)).file) throw Error('file_baseline_conflict');
      for (const source of selection.sources) await capture(source.name, source);
      return;
    }
    let next: string | null = null;
    do {
      signal.throwIfAborted();
      const page = await files.list({ path: directory, afterName: next ?? undefined, limit: 200 });
      next = page.next;
      for (const entry of page.entries) {
        signal.throwIfAborted();
        if (--entries < 0) throw Error('project_view_limit');
        if (
          selection &&
          (entry.kind !== 'file' ||
            !(
              selection.sources.some((s) => s.name === entry.name) ||
              selection.absent.includes(entry.name)
            ))
        )
          throw Error('unadmitted_result');
        if (privateName.test(entry.name)) {
          if (!destination && entry.name !== '__pycache__') throw Error('project_view_unsupported');
          continue;
        }
        if (!entry.name || /[/\\\0]/u.test(entry.name)) throw Error('project_view_invalid');
        const path = join(directory, entry.name);
        if (entry.kind === 'directory') await visit(path, depth + 1);
        else {
          if (entry.kind !== 'file') throw Error('project_view_unsupported');
          await capture(path);
        }
      }
    } while (next !== null);
  };
  try {
    await visit('', 0);
    return tree;
  } finally {
    await files.close();
  }
}

type Change = { path: string; before?: FileByteSnapshot; after: FileByteSnapshot };
const maxBytes = 4 * 1024 * 1024;
function differences(
  before: ProjectTree,
  after: ProjectTree,
  selection?: FileSelection,
  task?: string,
) {
  const added = [...after.directories.keys()].filter((path) => !before.directories.has(path));
  const fresh = added.find((path) => ['build', 'dist', 'out'].includes(path));
  if (
    added.length &&
    (task !== 'build' ||
      !fresh ||
      !added.every((path) => path === fresh || path.startsWith(fresh + '/')))
  )
    throw Error('project_removal_or_directory_change');
  if (
    [...before.directories.keys()].some((key) => !after.directories.has(key)) ||
    [...before.files.keys()].some((path) => !after.files.has(path))
  )
    throw Error('project_removal_or_directory_change');
  const changes: Change[] = [];
  for (const [path, value] of after.files) {
    const prior = before.files.get(path);
    if (prior?.baseline.hash === value.baseline.hash) continue;
    if (
      (task === 'build' && !/^(?:dist|build|out)\//u.test(path)) ||
      (fresh && !path.startsWith(fresh + '/')) ||
      (task === 'format' && !prior)
    )
      throw Error('unadmitted_result');
    if (selection) {
      if (prior || changes.length || !selection.absent.includes(path))
        throw Error('unadmitted_result');
      changes.push({ path, after: value });
      continue;
    }
    if (
      (prior && prior.bytes.length > 0 && value.bytes.length === 0) ||
      !editableProjectPath(path) ||
      !/^[-\p{L}\p{N}_ .]+$/u.test(basename(path)) ||
      value.bytes.includes(0)
    )
      throw Error('project_change_unsupported');
    new TextDecoder('utf8', { fatal: true }).decode(value.bytes);
    changes.push({ path, before: prior, after: value });
  }
  if (fresh && !changes.length) throw Error('unadmitted_result');
  return { changes, fresh };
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
  selection?: FileSelection;
  task?: string;
  signal: AbortSignal;
  executionId: string;
  consume: (files: number, bytes: number) => void;
  inspectOnly?: boolean;
  observeRevisions?: (versions: Record<string, string>) => void;
}) {
  const { root, view, control, signal, before } = input;
  signal.throwIfAborted();
  verifyLaunchIdentities([root, view, control]);
  const after = await projectTree(view, undefined, [], signal, input.selection);
  // Observe the bounded, stopped view before eligibility checks can reject the
  // entire batch. A later stage must not mistake the untouched originals for it.
  if (input.observeRevisions) {
    const revisions: Record<string, string> = {};
    for (const path of new Set([...before.files.keys(), ...after.files.keys()])) {
      const file = after.files.get(path);
      if (before.files.get(path)?.baseline.hash === file?.baseline.hash) continue;
      const key = createHash('sha256')
        .update(JSON.stringify([join(root.canonical, path)]))
        .digest('hex');
      revisions[key] = file?.baseline.hash ?? 'removed';
    }
    if (Object.keys(revisions).length) input.observeRevisions(revisions);
  }
  if (input.inspectOnly) return;
  const { changes, fresh } = differences(before, after, input.selection, input.task);
  if (!changes.length && !input.selection) return;
  const bytes = changes.reduce(
    (sum, c) => sum + c.after.bytes.length + (c.before?.bytes.length ?? 0),
    0,
  );
  if (changes.length) input.consume(changes.length, bytes);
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
      if (input.selection || input.task === 'build') {
        for (const [name, source] of before.files) {
          const { baseline } = await files.readBytes(name, { maxBytes: fileLimit, signal });
          if (
            baseline.hash !== source.baseline.hash ||
            baseline.device !== source.baseline.device ||
            baseline.inode !== source.baseline.inode
          )
            throw Error('operand_changed');
        }
        if (!changes.length) return;
      }
      if (fresh) {
        if (input.protectedPaths.some((p) => p === fresh || p.startsWith(fresh + '/')))
          throw Error('project_conflict');
        // Recreate only checked bytes, never move a directory owned by the guest.
        const stage = launchIdentity(await mkdtemp(join(control.canonical, 'project-build-')));
        try {
          await materialize(
            stage.canonical,
            new Map(changes.map((c) => [c.path, c.after.bytes])),
            signal,
          );
          for (const change of changes) await sync(join(stage.canonical, change.path));
          verifyLaunchIdentities([control, root, stage]);
          signal.throwIfAborted();
          const pinned = (entry: LaunchIdentity) => [entry.canonical, entry.device, entry.inode];
          publishBuildDirectory(pinned(stage), pinned(root), fresh);
        } finally {
          await removeRuntimeTempAsync(stage);
        }
        return;
      }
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
