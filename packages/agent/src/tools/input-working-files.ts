import { createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { setImmediate as yieldIo } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { artifactRelativePath, isArtifactAddress } from '../artifact-port';
import { checkArtifactAddress } from '../artifact-publication';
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

export function createWorkingInputFiles(
  options: { protectedPaths?: readonly string[] } = {},
): WorkingInputFilesPort {
  return {
    async inspect(input) {
      input.signal?.throwIfAborted();
      if (!isArtifactAddress(input.relativePath, input.reference.hash))
        throw new AgentError('input_preparation_invalid');
      const parts = artifactRelativePath(input.reference.hash).split('/');
      const root = fileURLToPath(input.rootUri);
      const { io } = workspaceIo(root, options.protectedPaths ?? []);
      const handles: number[] = [];
      let parent = io.root;
      const verify = () => {
        input.signal?.throwIfAborted();
        io.verifyRoot();
      };
      const readExisting = async () => {
        const fd = io.openAt(parent, parts[2]!, 'read', true);
        try {
          const before = io.stat(fd);
          if (!before.isFile() || before.nlink !== 1n)
            throw new AgentError('input_preparation_changed');
          await verifyContent(io, fd, input.reference, verify);
          const after = io.stat(fd);
          assertUnchanged(before, after);
          verify();
          return identity(after);
        } finally {
          io.closeHandle(fd);
        }
      };
      try {
        verify();
        io.verifyOwner(io.root);
        const rootIdentity = identity(io.stat(io.root));
        if (input.existing && !sameIdentity(rootIdentity, input.existing.rootIdentity))
          throw new AgentError('input_preparation_changed');
        for (const part of parts.slice(0, -1)) {
          parent = io.openAt(parent, part, 'directory', true);
          handles.push(parent);
          io.verifyOwner(parent);
        }
        const fileIdentity = await readExisting();
        if (input.existing && !sameIdentity(fileIdentity, input.existing.fileIdentity))
          throw new AgentError('input_preparation_changed');
        checkArtifactAddress(root, input.reference.hash, input.relativePath, true);
        verify();
        return { rootIdentity, fileIdentity };
      } finally {
        for (const handle of handles.reverse()) io.closeHandle(handle);
        io.close();
      }
    },
  };
}
