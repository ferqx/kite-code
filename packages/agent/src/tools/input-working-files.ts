import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, realpathSync, rmdirSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { setImmediate as yieldIo } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import type {
  StartupWorkingInput,
  WorkingInputFilesPort,
  WorkingInputRecord,
} from '../input-working-files';
import { AgentError } from '../storage/types';
import { createWorkspaceFileIo, type WorkspaceFileIo, type WorkspaceFileStat } from './files-io';

const identity = (stat: Pick<WorkspaceFileStat, 'dev' | 'ino'>) => ({
  device: String(stat.dev),
  inode: String(stat.ino),
});
const missing = (error: unknown) => (error as { code?: string })?.code === 'ENOENT';
const sameIdentity = (
  a: WorkingInputRecord['rootIdentity'],
  b: WorkingInputRecord['rootIdentity'],
) => a.device === b.device && a.inode === b.inode;
const pathStat = (path: string) => lstatSync(path, { bigint: true });

function inputPath(path: string): [string, string, string] {
  const parts = path.split('/');
  if (
    parts.length !== 3 ||
    parts[0] !== '.kite-inputs' ||
    !/^[a-f0-9]{64}$/.test(parts[1]!) ||
    !parts[2] ||
    ['.', '..'].includes(parts[2]) ||
    parts[2].includes('\\')
  )
    throw new AgentError('input_preparation_invalid');
  return [parts[0], parts[1]!, parts[2]];
}

function workspaceIo(root: string, protectedPaths: readonly string[]) {
  const canonicalRoot = realpathSync.native(root);
  const protectedWithinRoot: string[] = [];
  const within = (path: string) =>
    !isAbsolute(path) && path !== '..' && !path.startsWith(`..${sep}`);
  for (const protectedPath of protectedPaths) {
    let canonicalProtected: string;
    try {
      canonicalProtected = realpathSync.native(protectedPath);
    } catch (error) {
      if (!missing(error)) throw error;
      canonicalProtected = resolve(protectedPath);
    }
    const below = relative(canonicalProtected, canonicalRoot);
    if (within(below)) throw new AgentError('input_preparation_scope_denied');
    const protectedRelative = relative(canonicalRoot, canonicalProtected);
    if (within(protectedRelative)) protectedWithinRoot.push(protectedRelative.split(sep).join('/'));
  }
  return { canonicalRoot, io: createWorkspaceFileIo(root, protectedWithinRoot, true) };
}

function assertUnchanged(before: WorkspaceFileStat, after: WorkspaceFileStat): void {
  if (
    before.dev !== after.dev ||
    before.ino !== after.ino ||
    before.mtimeNs !== after.mtimeNs ||
    before.ctimeNs !== after.ctimeNs ||
    before.size !== after.size
  )
    throw new AgentError('input_preparation_changed');
}

async function verifyContent(
  io: WorkspaceFileIo,
  fd: number,
  reference: StartupWorkingInput['reference'],
  verify: () => void,
): Promise<void> {
  const hash = createHash('sha256');
  const buffer = new Uint8Array(64 * 1024);
  const size = BigInt(reference.size);
  let length = 0n;
  let budget = 0;
  for (;;) {
    verify();
    const count = io.read(fd, buffer);
    if (!count) break;
    length += BigInt(count);
    if (length > size) throw new AgentError('input_file_content_mismatch');
    hash.update(buffer.subarray(0, count));
    budget += count;
    if (budget >= 4 * 1024 * 1024) {
      await yieldIo();
      budget = 0;
    }
  }
  if (length !== size || hash.digest('hex') !== reference.hash)
    throw new AgentError('input_file_content_mismatch');
}

function openExisting(
  io: WorkspaceFileIo,
  parent: number,
  name: string,
  kind: 'directory' | 'read',
) {
  try {
    return io.openAt(parent, name, kind, true);
  } catch (error) {
    if (!missing(error)) throw error;
    return null;
  }
}

function removeEmptyDirectory(io: WorkspaceFileIo, fd: number, path: string): void {
  let prior: WorkingInputRecord['rootIdentity'];
  try {
    io.verifyRoot();
    const current = pathStat(path);
    prior = identity(current);
    if (
      !current.isDirectory() ||
      realpathSync.native(path) !== path ||
      (process.platform !== 'win32' && !sameIdentity(prior, identity(io.stat(fd))))
    )
      throw new AgentError('input_preparation_changed');
    io.verifyOwner(fd);
  } finally {
    // Windows directory handles exclude the delete share. The parent remains pinned.
    io.closeHandle(fd);
  }
  try {
    io.verifyRoot();
    const current = pathStat(path);
    if (!current.isDirectory() || !sameIdentity(prior, identity(current)))
      throw new AgentError('input_preparation_changed');
    rmdirSync(path);
  } catch (error) {
    if (!missing(error) && (error as { code?: string })?.code !== 'ENOTEMPTY') throw error;
  }
}

async function cleanStartupCopy(
  io: WorkspaceFileIo,
  container: number,
  containerPath: string,
  input: StartupWorkingInput,
): Promise<void> {
  const [, directory, fileName] = inputPath(input.relativePath);
  const dir = openExisting(io, container, directory, 'directory');
  if (dir === null) return;
  try {
    io.verifyOwner(dir);
    const staged = input.staged;
    if (input.record && !sameIdentity(identity(io.stat(io.root)), input.record.rootIdentity))
      throw new AgentError('input_preparation_changed');
    if (
      staged &&
      (!sameIdentity(identity(io.stat(io.root)), staged.rootIdentity) ||
        !sameIdentity(identity(io.stat(container)), staged.containerIdentity) ||
        !sameIdentity(identity(io.stat(dir)), staged.directoryIdentity))
    )
      throw new AgentError('input_preparation_changed');
    const expected = input.record?.fileIdentity ?? staged?.fileIdentity;
    const candidates = [fileName, ...(staged ? [staged.temporaryName] : [])];
    const files: { name: string; fd: number; before: WorkspaceFileStat }[] = [];
    try {
      for (const name of candidates) {
        const fd = openExisting(io, dir, name, 'read');
        if (fd === null) continue;
        const before = io.stat(fd);
        files.push({ name, fd, before });
        if (!expected || !before.isFile() || !sameIdentity(expected, identity(before)))
          throw new AgentError('input_preparation_changed');
        io.verifyOwner(fd);
        if (name === fileName) await verifyContent(io, fd, input.reference, () => io.verifyRoot());
      }
      for (const { fd, before } of files) {
        assertUnchanged(before, io.stat(fd));
        if (before.nlink !== BigInt(files.length))
          throw new AgentError('input_preparation_changed');
      }
      for (const { name, before } of files) {
        const target = openExisting(io, dir, name, 'read');
        if (target === null) continue;
        try {
          const actual = io.stat(target);
          if (
            !sameIdentity(identity(before), identity(actual)) ||
            actual.size !== before.size ||
            actual.mtimeNs !== before.mtimeNs
          )
            throw new AgentError('input_preparation_changed');
          io.unlinkAt(dir, name, true);
        } finally {
          io.closeHandle(target);
        }
      }
    } finally {
      for (const { fd } of files) io.closeHandle(fd);
    }
  } catch (error) {
    io.closeHandle(dir);
    throw error;
  }
  if (input.staged?.directoryCreated) removeEmptyDirectory(io, dir, join(containerPath, directory));
  else io.closeHandle(dir);
}

/** Uses the existing handle-relative native file engine. No link to the private Blob is created. */
export function createWorkingInputFiles(
  options: { protectedPaths?: readonly string[] } = {},
): WorkingInputFilesPort {
  return {
    async materialize(input) {
      input.signal?.throwIfAborted();
      const parts = inputPath(input.relativePath);
      const root = fileURLToPath(input.rootUri);
      const { io, canonicalRoot } = workspaceIo(root, options.protectedPaths ?? []);
      const handles: number[] = [];
      const created = new Set<string>();
      let temp: string | undefined,
        parent = io.root;
      const verify = () => {
        input.signal?.throwIfAborted();
        io.verifyRoot();
        if (
          input.expectedRootIdentity &&
          !sameIdentity(input.expectedRootIdentity, identity(pathStat(canonicalRoot)))
        )
          throw new AgentError('input_preparation_changed');
      };
      const readExisting = async () => {
        const fd = io.openAt(parent, parts[2]!, 'read', true);
        try {
          const before = io.stat(fd);
          if (!before.isFile() || before.nlink !== 1n)
            throw new AgentError('input_preparation_changed');
          if (input.existing?.state !== 'bound')
            await verifyContent(io, fd, input.reference, verify);
          const after = io.stat(fd);
          assertUnchanged(before, after);
          verify();
          return identity(after);
        } finally {
          io.closeHandle(fd);
        }
      };
      let originalError: unknown;
      try {
        verify();
        io.verifyOwner(io.root);
        const rootIdentity = identity(io.stat(io.root));
        if (input.existing && !sameIdentity(rootIdentity, input.existing.rootIdentity))
          throw new AgentError('input_preparation_changed');
        for (const part of parts.slice(0, -1)) {
          let next: number;
          try {
            next = io.openAt(parent, part, 'directory', true);
          } catch (error) {
            if (!missing(error) || input.existing) throw error;
            next = io.openAt(parent, part, 'create-directory', true);
            created.add(part);
          }
          handles.push(next);
          parent = next;
          io.verifyOwner(parent);
        }
        try {
          const fileIdentity = await readExisting();
          if (input.stageStartupTemporary && !input.existing)
            throw new AgentError('input_preparation_conflict');
          return {
            rootIdentity,
            fileIdentity:
              input.existing?.state === 'bound' ? input.existing.fileIdentity : fileIdentity,
          };
        } catch (error) {
          if (!missing(error) || input.existing) throw error;
        }
        const name = `.kite-input-${randomUUID()}`;
        const fd = io.openAt(parent, name, 'temporary', true);
        temp = name;
        handles.push(fd);
        if (input.stageStartupTemporary) {
          await input.stageStartupTemporary({
            temporaryName: temp,
            fileIdentity: identity(io.stat(fd)),
            rootIdentity,
            containerIdentity: identity(io.stat(handles[0]!)),
            directoryIdentity: identity(io.stat(parent)),
            containerCreated: created.has(parts[0]),
            directoryCreated: created.has(parts[1]),
          });
          verify();
        }
        const hash = createHash('sha256');
        let length = 0n,
          budget = 0;
        for await (const chunk of input.content()) {
          verify();
          length += BigInt(chunk.byteLength);
          if (length > BigInt(input.reference.size) || length > 256n * 1024n * 1024n)
            throw new AgentError('input_file_content_mismatch');
          hash.update(chunk);
          io.write(fd, chunk);
          budget += chunk.byteLength;
          if (budget >= 4 * 1024 * 1024) {
            await yieldIo();
            budget = 0;
          }
        }
        if (length !== BigInt(input.reference.size) || hash.digest('hex') !== input.reference.hash)
          throw new AgentError('input_file_content_mismatch');
        io.sync(fd);
        verify();
        io.publishAt(parent, temp, parts[2]!, true);
        if (io.createOnlyLeavesTemporary) io.unlinkAt(parent, temp, true);
        temp = undefined;
        io.sync(parent);
        const fileIdentity = await readExisting();
        if (!sameIdentity(fileIdentity, identity(io.stat(fd))))
          throw new AgentError('input_preparation_changed');
        return { rootIdentity, fileIdentity };
      } catch (error) {
        originalError = error;
        throw error;
      } finally {
        // Never delete the published working copy, including after an unknown Store ACK.
        const errors: unknown[] = [];
        if (temp)
          try {
            io.unlinkAt(parent, temp, true);
          } catch (error) {
            if (!missing(error)) errors.push(error);
          }
        for (const handle of handles.reverse())
          try {
            io.closeHandle(handle);
          } catch (error) {
            errors.push(error);
          }
        try {
          io.close();
        } catch (error) {
          errors.push(error);
        }
        if (errors.length) {
          // Cleanup uncertainty must override success, retaining the original failure as evidence.
          // biome-ignore lint/correctness/noUnsafeFinally: an unclosed native owner must never report known completion
          throw new AggregateError(
            originalError === undefined ? errors : [originalError, ...errors],
            'input_preparation_cleanup_unknown',
          );
        }
      }
    },
    async cleanupStartup(input) {
      let candidate: ReturnType<typeof workspaceIo>;
      try {
        candidate = workspaceIo(fileURLToPath(input.rootUri), options.protectedPaths ?? []);
      } catch (error) {
        if (missing(error)) return;
        throw error;
      }
      const { io, canonicalRoot } = candidate;
      try {
        io.verifyOwner(io.root);
        if (!sameIdentity(identity(pathStat(canonicalRoot)), input.rootIdentity))
          throw new AgentError('input_preparation_changed');
        const container = openExisting(io, io.root, '.kite-inputs', 'directory');
        if (container === null) return;
        const path = join(canonicalRoot, '.kite-inputs');
        try {
          io.verifyOwner(container);
          for (const file of input.inputs) await cleanStartupCopy(io, container, path, file);
        } catch (error) {
          io.closeHandle(container);
          throw error;
        }
        const ownership = input.inputs.find((file) => file.staged?.containerCreated)?.staged;
        if (ownership && sameIdentity(ownership.containerIdentity, identity(io.stat(container))))
          removeEmptyDirectory(io, container, path);
        else io.closeHandle(container);
      } finally {
        io.close();
      }
    },
  };
}
