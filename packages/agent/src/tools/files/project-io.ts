import { AgentError } from '../../storage/types';
import type { FileIdentity } from '../files';
import type { WorkspaceFileIo } from '../files-io';

export function projectStamp(io: WorkspaceFileIo, parent: number, name: string) {
  const fd = io.openAt(parent, name, 'read', true);
  try {
    io.verifyOwner(fd);
    const stat = io.stat(fd);
    if (!stat.isFile() || stat.nlink !== 1n) throw new AgentError('file_baseline_conflict');
    return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs, stat.birthtimeNs].join(':');
  } finally {
    io.closeHandle(fd);
  }
}

// Create one component under the verified parent. A racing directory belongs to the other writer.
export function createProjectDirectory(
  io: WorkspaceFileIo,
  parent: number,
  name: string,
  expected: FileIdentity,
): FileIdentity {
  const stat = io.stat(parent);
  if (String(stat.dev) !== expected.device || String(stat.ino) !== expected.inode)
    throw new AgentError('file_baseline_conflict');
  let fd: number;
  try {
    fd = io.openAt(parent, name, 'create-directory', true);
  } catch (error) {
    if (error instanceof AgentError && error.code === 'EEXIST')
      throw new AgentError('file_baseline_conflict');
    throw error;
  }
  try {
    try {
      io.verifyOwner(fd);
      const child = io.stat(fd);
      io.sync(parent);
      return { device: String(child.dev), inode: String(child.ino) };
    } finally {
      io.closeHandle(fd);
    }
  } catch {
    throw new AgentError('file_publish_outcome_unknown');
  }
}
