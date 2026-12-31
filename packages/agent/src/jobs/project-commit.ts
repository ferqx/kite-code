import { createHash } from 'node:crypto';
import { constants, lstatSync, writeSync } from 'node:fs';
import { lstat, mkdir, mkdtemp, open, rename, unlink } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import {
  filePreviewHeaderBytes,
  filePreviewHeaderType,
  officeTypeFromZipParts,
  pdfPreviewMediaType,
  readOfficeParts,
  zipPreviewMediaType,
} from '@kite-ai/trajectory';
import { publishBuildDirectory, removeEmptyProjectDirectory } from '../files-native-binding';
import { fileObjectKey, outputMediaType } from '../output-files';
import type { FileSelection } from '../permissions/direct-process';
import { filePathHazards } from '../permissions/file-path-hazards';
import { acquireFileLock } from '../platform/locks';
import { createProjectFiles, createWorkspaceFiles, type FileBaseline } from '../tools/files';
import { privateName } from '../tools/private-file-name';
import {
  type LaunchIdentity,
  launchIdentity,
  removeRuntimeTempAsync,
  verifyLaunchIdentities,
} from './launch-identity';

const editable = /\.(?:txt|md|csv|json|css|html|ts|tsx|js|jsx|py)$/iu;
export const restrictedProjectName =
  /(?:^|\/)(?:package(?:-lock)?|tsconfig(?:\..+)?|jsconfig|deno|composer|bun|.*\.config|.*\.lock|manifest)\.[^/]+$/iu;
export function editableProjectPath(path: string) {
  return editable.test(path) && !restrictedProjectName.test(path);
}

type ProjectFiles = ReturnType<typeof createProjectFiles>;
type ProjectFile = { baseline: FileBaseline; validText: boolean };

export interface ProjectTree {
  files: Map<string, ProjectFile>;
  directories: Map<string, { device: string; inode: string }>;
}
export { privateName };

const database = /\.(?:db|sqlite)$/iu;

// Copy only into a new host-owned private file. The reader retains the
// verified source descriptor and rechecks identity at EOF.
async function privateCopy(
  files: ProjectFiles,
  path: string,
  target: string,
  signal: AbortSignal,
  mode = 0o600,
  expected?: FileBaseline,
) {
  const output = await open(target, 'wx', mode);
  try {
    const baseline = await files.streamProjectFile(path, signal, (block) => {
      let offset = 0;
      while (offset < block.length) {
        const written = writeSync(output.fd, block, offset, block.length - offset);
        if (!written) throw Error('project_copy_failed');
        offset += written;
      }
    });
    if (expected) {
      if (!isDeepStrictEqual(baseline, expected)) throw Error('project_conflict');
      await output.sync();
    }
    return baseline;
  } finally {
    await output.close();
  }
}

async function captureResult(
  files: ProjectFiles,
  path: string,
  signal: AbortSignal,
): Promise<ProjectFile> {
  const decoder = editableProjectPath(path) ? new TextDecoder('utf8', { fatal: true }) : undefined;
  let validText = !!decoder;
  const baseline = await files.streamProjectFile(path, signal, (block) => {
    if (!decoder || !validText) return;
    if (block.includes(0)) validText = false;
    else {
      try {
        decoder.decode(block, { stream: true });
      } catch {
        validText = false;
      }
    }
  });
  if (validText) {
    try {
      decoder?.decode();
    } catch {
      validText = false;
    }
  }
  return { baseline, validText };
}

// The destination is the fresh Job-owned private temporary directory. No
// process can edit it before the host has finished populating the view.
export async function projectTree(
  root: LaunchIdentity,
  destination: string | undefined,
  protectedPaths: readonly string[],
  signal: AbortSignal,
  selection?: FileSelection,
  publishedDatabases?: ReadonlyMap<string, string>,
) {
  const tree: ProjectTree = { files: new Map(), directories: new Map() };
  const excludes = protectedPaths
    .map((path) => relative(root.canonical, path))
    .filter((path) => path && path !== '..' && !path.startsWith('../') && !isAbsolute(path));
  const files = createProjectFiles(
    {
      root: root.canonical,
      expectedRootIdentity: { dev: root.device, ino: root.inode },
      strictReads: true,
      protectReads: true,
      protectedPaths: excludes,
    },
    true,
  );

  const capture = async (path: string, expected?: FileSelection['sources'][number]) => {
    const snapshot = destination
      ? {
          baseline: await privateCopy(
            files,
            path,
            join(destination, path),
            signal,
            selection ? 0o400 : 0o600,
          ),
          validText: false,
        }
      : await captureResult(files, path, signal);
    const { baseline } = snapshot;
    if (baseline.device !== root.device) throw Error('project_view_invalid');
    if (
      expected &&
      (baseline.device !== expected.dev ||
        baseline.inode !== expected.ino ||
        String(lstatSync(join(root.canonical, path), { bigint: true }).ctimeNs) !== expected.change)
    )
      throw Error('operand_changed');
    if (
      destination &&
      database.test(path) &&
      publishedDatabases?.get(join(root.canonical, path)) !== baseline.hash
    ) {
      await unlink(join(destination, path));
      return;
    }
    tree.files.set(path, snapshot);
  };
  const visit = async (directory: string, depth: number): Promise<void> => {
    if (depth >= 64) throw Error('project_view_limit');
    const identity = launchIdentity(join(root.canonical, directory));
    if (identity.device !== root.device || identity.canonical !== join(root.canonical, directory))
      throw Error('project_view_invalid');
    tree.directories.set(directory, { device: identity.device, inode: identity.inode });
    if (destination) await mkdir(join(destination, directory), { mode: 0o700 });
    if (selection && destination) {
      for (const name of selection.absent)
        if ((await files.inspectIdentity(name)).file) throw Error('file_baseline_conflict');
      for (const source of selection.sources) await capture(source.name, source);
      return;
    }
    signal.throwIfAborted();
    // A single sorted, protected listing for this directory. Paging the public
    // list API repeatedly enumerates the same directory on large projects.
    const listing = files.projectEntries(directory);

    for (const [index, entry] of listing.entries()) {
      if (index && index % 128 === 0) await new Promise<void>((resolve) => setImmediate(resolve));
      signal.throwIfAborted();
      if (
        selection &&
        (entry.kind !== 'file' ||
          !(
            selection.sources.some((s) => s.name === entry.name) ||
            selection.absent.includes(entry.name)
          ))
      )
        throw Error('unadmitted_result');
      const db =
        entry.kind === 'file' &&
        database.test(entry.name) &&
        !privateName.test(entry.name.replace(database, '.data')) &&
        (!destination || publishedDatabases?.has(join(root.canonical, directory, entry.name)));
      if (privateName.test(entry.name) && !db) {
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
  };
  try {
    await visit('', 0);
    return tree;
  } finally {
    await files.close();
  }
}

type Change = { path: string; before?: ProjectFile; after: ProjectFile };

// Treat installation, startup and project configuration as separate effects.
function ordinaryOutputPath(path: string) {
  const hazards = filePathHazards(path);
  if (
    hazards.sensitive ||
    hazards.security ||
    restrictedProjectName.test(path) ||
    /^(?:(?:settings|config|application)\.(?:ini|cfg|conf|toml|ya?ml)|(?:docker-compose|compose|pnpm-workspace|pubspec|environment|mkdocs)\.ya?ml|(?:rust-toolchain|netlify|wrangler|poetry|ruff)\.toml|(?:tox|pytest|pip|desktop|mypy|alembic)\.ini|(?:nginx|httpd)\.conf)$/iu.test(
      path,
    ) ||
    /(?:^|\/)(?:Makefile|Dockerfile|Procfile|Gemfile|Cargo\.toml|pyproject\.toml|setup\.cfg|.*\.(?:exe|dll|dylib|so|node|app|pkg|command|bat|cmd|ps1|sh|bash|zsh|scpt|vbs|lnk|desktop|service|plist|lock|mjs|cjs|wasm))(?:\/|$)/iu.test(
      path,
    )
  )
    return false;
  return true;
}

// Rebuild data without executable permissions. Known documents still need matching content.
async function ordinaryOutput(
  view: LaunchIdentity,
  path: string,
  baseline: FileBaseline,
  signal: AbortSignal,
) {
  if (!ordinaryOutputPath(path)) return false;
  const file = await open(join(view.canonical, path), constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = await file.stat({ bigint: true });
    if (
      !stat.isFile() ||
      stat.nlink !== 1n ||
      String(stat.dev) !== baseline.device ||
      String(stat.ino) !== baseline.inode ||
      Number(stat.size) !== baseline.size
    )
      return false;
    const read = async (length: number, position: number) => {
      const buffer = Buffer.alloc(length);
      for (let offset = 0; offset < length; ) {
        signal.throwIfAborted();
        const { bytesRead } = await file.read(buffer, offset, length - offset, position + offset);
        if (!bytesRead) throw Error('project_conflict');
        offset += bytesRead;
      }
      return buffer;
    };
    const bytes = await read(Math.min(baseline.size, filePreviewHeaderBytes), 0);
    const magic =
      bytes.length >= 4 ? new DataView(bytes.buffer, bytes.byteOffset, 4).getUint32(0) : 0;
    if (
      (bytes[0] === 35 && bytes[1] === 33) ||
      (bytes[0] === 77 && bytes[1] === 90) ||
      [0x7f454c46, 0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe, 0xcafebabe].includes(magic)
    )
      return false;
    const expected = outputMediaType(path);
    const header = filePreviewHeaderType(bytes);
    if (expected === pdfPreviewMediaType)
      return (
        header === expected &&
        /%%EOF\s*$/u.test(
          new TextDecoder().decode(
            await read(Math.min(baseline.size, 1024), Math.max(0, baseline.size - 1024)),
          ),
        )
      );
    if (!/\.(docx|xlsx|pptx)$/iu.test(path)) return true;
    return (
      header === zipPreviewMediaType &&
      officeTypeFromZipParts(await readOfficeParts(read, baseline.size, signal)) === expected
    );
  } finally {
    await file.close();
  }
}

function differences(
  before: ProjectTree,
  after: ProjectTree,
  selection?: FileSelection,
  task?: string,
) {
  const added = [...after.directories.keys()].filter((path) => !before.directories.has(path));
  const fresh = added.find((path) => !path.includes('/'));
  if (
    added.length &&
    (selection ||
      (task
        ? task !== 'build' ||
          !fresh ||
          !['build', 'dist', 'out'].includes(fresh) ||
          added.some((path) => path !== fresh && !path.startsWith(fresh + '/'))
        : added.some((path) => !ordinaryOutputPath(path))))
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
    if ((task === 'build' && !/^(?:dist|build|out)\//u.test(path)) || (task === 'format' && !prior))
      throw Error('unadmitted_result');
    if (selection) {
      if (prior || changes.length || !selection.absent.includes(path))
        throw Error('unadmitted_result');
      changes.push({ path, after: value });
      continue;
    }
    if (!task && !prior && !editable.test(path)) {
      changes.push({ path, after: value });
      continue;
    }
    if (
      (prior && prior.baseline.size > 0 && value.baseline.size === 0) ||
      !editableProjectPath(path) ||
      !value.validText
    )
      throw Error('project_change_unsupported');
    changes.push({ path, before: prior, after: value });
  }
  if (task) {
    const populated = new Set<string>();
    for (const { path } of changes) {
      for (let dir = dirname(path); dir !== '.' && !populated.has(dir); dir = dirname(dir))
        populated.add(dir);
    }
    if (added.some((path) => !populated.has(path))) throw Error('unadmitted_result');
  }
  // Preserve the single no-replace rename when the complete result is one tree.
  return {
    changes,
    added,
    fresh:
      fresh &&
      added.every((dir) => dir === fresh || dir.startsWith(fresh + '/')) &&
      changes.every((c) => c.path.startsWith(fresh + '/'))
        ? fresh
        : undefined,
  };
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

const intentName = (index: number) => (index === 0 ? 'intent.json' : `intent-${index}.json`);
// Only the active directory can have unfinished publications. Never replay
// instructions from disk. Compare bounded records through the workspace FDs.
async function reconcile(
  active: string,
  root: LaunchIdentity,
  files: ProjectFiles,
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
          (await records.readBytes(path, { maxBytes: 1024 * 1024, signal })).bytes,
        ).toString('utf8');
      const readBatch = async (index: number) => {
        const intent = JSON.parse(await read(intentName(index)));
        if (
          !isDeepStrictEqual(intent.root, root) ||
          !Array.isArray(intent.changes) ||
          !intent.changes.length ||
          intent.changes.length > 128 ||
          intent.execution === execution
        )
          throw Error();
        return intent;
      };
      const intent = await readBatch(0);
      const batches = intent.batches ?? 1;
      if (!Number.isSafeInteger(batches) || batches < 1) throw Error();
      const settled = async (name: string) =>
        (await records.inspectIdentity(name)).file !== null && (await read(name)) === '1';
      if (!(await settled('committed')) && !(await settled('rolled-back'))) {
        let original = true,
          published = true;
        const absent = new Set<string>();
        const listings = new Map<string, Map<string, string>>();
        for (let i = 0; i < batches; i++) {
          const batch = i === 0 ? intent : await readBatch(i);
          if (batch.execution !== intent.execution || batch.batches !== intent.batches)
            throw Error();
          for (const change of batch.changes) {
            const parent = dirname(change.path);
            if (absent.has(parent)) {
              if (change.directory) absent.add(change.path);
              published = false;
              continue;
            }
            if (change.directory) {
              let listing = listings.get(parent);
              if (!listing) {
                listing = new Map(
                  files
                    .projectEntries(parent === '.' ? '' : parent)
                    .map((item) => [item.name, item.kind]),
                );
                listings.set(parent, listing);
              }
              const found = listing.get(basename(change.path));
              if (found && found !== 'directory') throw Error();
              if (!found) absent.add(change.path);
              original &&= !found;
              published &&= !!found;
              continue;
            }
            const actual =
              (await files.inspectIdentity(change.path)).file === null
                ? null
                : (await files.streamProjectFile(change.path, signal)).hash;
            original &&= actual === (change.before === null ? null : change.before.hash);
            published &&= actual === change.after;
          }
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
  checkPublication: () => void;
  publishedDatabases?: Map<string, string>;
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
      const prior = before.files.get(path)?.baseline;
      if (!prior || prior.hash === after.files.get(path)?.baseline.hash) continue;
      // Only the unchanged original could be mistaken for a failed edit.
      revisions[fileObjectKey(prior)] = prior.hash;
    }
    if (Object.keys(revisions).length) input.observeRevisions(revisions);
  }
  if (input.inspectOnly) return;
  const { changes, fresh, added } = differences(before, after, input.selection, input.task);
  if (!changes.length && !added.length && !input.selection) return;

  for (const change of changes) {
    signal.throwIfAborted();
    if (!change.before && !input.task && !input.selection) {
      if (
        !editable.test(change.path) &&
        !(await ordinaryOutput(view, change.path, change.after.baseline, signal))
      )
        throw Error('project_change_unsupported');
      const stat = await lstat(join(view.canonical, change.path), { bigint: true });
      if (
        !stat.isFile() ||
        stat.mode & 0o111n ||
        String(stat.ino) !== change.after.baseline.inode ||
        String(stat.dev) !== change.after.baseline.device
      )
        throw Error('project_change_unsupported');
    }
  }
  input.checkPublication();
  signal.throwIfAborted();
  const rememberDatabases = () => {
    if (!input.publishedDatabases) return;
    for (const { path, after } of changes)
      if (database.test(path))
        input.publishedDatabases.set(join(root.canonical, path), after.baseline.hash);
  };
  const addedSet = new Set(added);
  if (
    input.protectedPaths.some((p) =>
      p.split('/').some((_, i, parts) => addedSet.has(parts.slice(0, i + 1).join('/'))),
    )
  )
    throw Error('project_conflict');
  const key = createHash('sha256')
    .update(JSON.stringify([root.device, root.inode]))
    .digest('hex');
  const lock = acquireFileLock(join(control.canonical, 'project-' + key + '.lock'), 'exclusive');
  try {
    const sources = createProjectFiles({
      root: view.canonical,
      expectedRootIdentity: { dev: view.device, ino: view.inode },
      strictReads: true,
      protectReads: true,
    });
    try {
      const files = createProjectFiles(
        {
          root: root.canonical,
          strictReads: true,
          protectReads: true,
          protectedPaths: input.protectedPaths,
          expectedRootIdentity: { dev: root.device, ino: root.inode },
        },
        true,
      );
      try {
        const active = join(control.canonical, 'project-journal-' + key);
        await reconcile(active, root, files, input.executionId, signal);
        if (input.selection || input.task === 'build') {
          for (const [name, source] of before.files) {
            const baseline = await files.streamProjectFile(name, signal);
            if (
              baseline.hash !== source.baseline.hash ||
              baseline.device !== source.baseline.device ||
              baseline.inode !== source.baseline.inode
            )
              throw Error('operand_changed');
          }
          if (!changes.length) return;
        }
        if (fresh && (input.task || control.device === root.device)) {
          // Recreate only checked bytes, never move a directory owned by the guest.
          const stage = launchIdentity(await mkdtemp(join(control.canonical, 'project-build-')));
          try {
            for (const path of added) {
              signal.throwIfAborted();
              await mkdir(join(stage.canonical, path), { mode: 0o700 });
            }
            for (const change of changes) {
              signal.throwIfAborted();
              const target = join(stage.canonical, change.path);
              await privateCopy(sources, change.path, target, signal, 0o600, change.after.baseline);
            }
            verifyLaunchIdentities([control, root, stage]);
            signal.throwIfAborted();
            const pinned = (entry: LaunchIdentity) => [entry.canonical, entry.device, entry.inode];
            input.checkPublication();
            publishBuildDirectory(pinned(stage), pinned(root), fresh);
            rememberDatabases();
          } finally {
            await removeRuntimeTempAsync(stage);
          }
          return;
        }
        for (const change of changes) {
          if (addedSet.has(dirname(change.path))) continue;
          const { parent, file } = await files.inspectIdentity(change.path);
          const dir = dirname(change.path);
          if (
            !isDeepStrictEqual(parent, before.directories.get(dir === '.' ? '' : dir)) ||
            (change.before
              ? !isDeepStrictEqual(
                  await files.streamProjectFile(change.path, signal),
                  change.before.baseline,
                )
              : file !== null)
          )
            throw Error('project_conflict');
        }
        const parents = new Map(before.directories);
        const created: string[] = [];
        const parentOf = (path: string) => {
          const name = dirname(path);
          const parent = parents.get(name === '.' ? '' : name);
          if (!parent) throw Error('project_conflict');
          return [join(root.canonical, name), parent.device, parent.inode];
        };
        let dir = await mkdtemp(join(control.canonical, 'project-journal-'));
        let journal = launchIdentity(dir);
        const published: { change: Change; base: FileBaseline; index: number }[] = [];
        let settled = false;
        let committed = false;
        try {
          await sync(control.canonical);
          for (const [index, change] of changes.entries()) {
            if (change.before)
              await privateCopy(
                files,
                change.path,
                join(dir, 'before-' + index),
                signal,
                0o600,
                change.before.baseline,
              );
          }
          // Bound each recovery read, not the number of files in a transaction.
          const records = [
            ...added.map((path) => ({ path, directory: true })),
            ...changes.map((c) => ({
              path: c.path,
              before: c.before?.baseline ?? null,
              after: c.after.baseline.hash,
            })),
          ];
          const batches = Math.ceil(records.length / 128);
          for (let i = 0; i < batches; i++) {
            signal.throwIfAborted();
            await save(
              dir,
              intentName(i),
              JSON.stringify({
                execution: input.executionId,
                root,
                batches,
                changes: records.slice(i * 128, (i + 1) * 128),
              }),
            );
          }
          verifyLaunchIdentities([root, control, journal]);
          await rename(dir, active);
          dir = active;
          journal = { ...journal, path: dir, canonical: dir };
          await sync(control.canonical);
          // Mixed output and cross-volume ordinary directories use the workspace
          // handle directly. Only empty, still-owned directories can be rolled back.
          for (const path of added) {
            input.checkPublication();
            signal.throwIfAborted();
            const [, device, inode] = parentOf(path);
            const child = files.createProjectDirectory(path, { device: device!, inode: inode! });
            created.push(path);
            parents.set(path, child);
          }
          for (const [index, change] of changes.entries()) {
            input.checkPublication();
            signal.throwIfAborted();
            verifyLaunchIdentities([root, control, journal]);
            const dirName = dirname(change.path);
            const expected = parents.get(dirName === '.' ? '' : dirName);
            if (!isDeepStrictEqual((await files.inspectIdentity(change.path)).parent, expected))
              throw Error('project_conflict');
            const base = await files.publishProjectFile({
              path: change.path,
              parent: expected!,
              base: change.before?.baseline ?? null,
              expected: change.after.baseline,
              signal,
              produce: (write) => sources.streamProjectFile(change.path, signal, write),
            });
            published.push({ change, base, index });
            await save(dir, 'published-' + index, JSON.stringify(base));
          }
          signal.throwIfAborted();
          // A failed marker flush must never certify a subsequent partial rollback.
          await save(dir, 'commit-ready', '1');
          input.checkPublication();
          signal.throwIfAborted();
          await rename(join(dir, 'commit-ready'), join(dir, 'committed'));
          committed = true;
          await sync(dir);
          rememberDatabases();
          settled = true;
        } catch (error) {
          // Before activation no workspace operation has started. A second write
          // to a full staging volume cannot establish anything about rollback.
          if (dir !== active) {
            await removeRuntimeTempAsync(journal).catch(() => {});
            throw error;
          }
          if (
            committed ||
            (error as { code?: string })?.code === 'file_publish_outcome_unknown' ||
            (error instanceof Error && error.message === 'project_outcome_unknown')
          )
            throw Error('project_outcome_unknown');
          try {
            const rollback = new AbortController().signal;
            const backups = createProjectFiles({
              root: journal.canonical,
              expectedRootIdentity: { dev: journal.device, ino: journal.inode },
              strictReads: true,
              protectReads: true,
            });
            try {
              for (const { change, base, index } of published.reverse()) {
                if (change.before) {
                  const parent = dirname(change.path);
                  await files.publishProjectFile({
                    path: change.path,
                    parent: before.directories.get(parent === '.' ? '' : parent)!,
                    base,
                    expected: change.before.baseline,
                    signal: rollback,
                    produce: (write) =>
                      backups.streamProjectFile('before-' + index, rollback, write),
                  });
                } else
                  await files.remove({
                    path: change.path,
                    base,
                    maxBytes: Number.MAX_SAFE_INTEGER,
                  });
              }
            } finally {
              await backups.close();
            }
            for (const path of created.reverse()) {
              const own = parents.get(path)!;
              removeEmptyProjectDirectory(parentOf(path), basename(path), [own.device, own.inode]);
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
      await sources.close();
    }
  } finally {
    lock.release();
  }
}
