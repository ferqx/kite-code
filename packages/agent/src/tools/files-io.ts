import { createNativeWorkspaceFileIo } from '../files-native-binding';
import type { FileChangeWindow } from '../output-files';

export interface WorkspaceFileStat {
  readonly dev: bigint;
  readonly ino: bigint;
  readonly size: bigint;
  readonly birthtimeNs?: bigint | undefined;
  readonly mtimeNs: bigint;
  readonly ctimeNs: bigint;
  readonly nlink: bigint;
  readonly owner: string;
  isFile(): boolean;
  isDirectory(): boolean;
}

// Native Windows timestamps use the FILETIME epoch. Keep the raw stamps intact
// for identity/cache checks, and compare only creation and content-write times.
const epochNs = process.platform === 'win32' ? 11_644_473_600_000_000_000n : 0n;
export function changedInWindow(
  stat: Pick<WorkspaceFileStat, 'birthtimeNs' | 'mtimeNs'>,
  window: FileChangeWindow,
) {
  const start = BigInt(window.fromMs) * 1_000_000n + epochNs;
  const end = (BigInt(window.throughMs) + 1n) * 1_000_000n + epochNs;
  // A newer version cannot be delivered for an earlier turn, even if the
  // original file was created in that turn. Copies may preserve an old mtime.
  if (stat.mtimeNs >= end || (stat.birthtimeNs !== undefined && stat.birthtimeNs >= end))
    return false;
  return stat.mtimeNs >= start || (stat.birthtimeNs !== undefined && stat.birthtimeNs >= start);
}

/** Private live resources only; identifiers never travel through Tools, HTTP or persisted state. */
export interface WorkspaceFileIo {
  readonly root: number;
  readonly createOnlyLeavesTemporary: boolean;
  verifyRoot(): void;
  stat(id: number): WorkspaceFileStat;
  verifyOwner(id: number): void;
  openAt(
    parent: number,
    name: string,
    kind: 'directory' | 'create-directory' | 'read' | 'temporary',
    strict?: boolean,
  ): number;
  projectDirectory?(
    parent: number,
    expected: string,
  ): {
    stamp: string;
    entries?: ReturnType<WorkspaceFileIo['listAt']> | null;
  };
  readProjectSiblings?(
    directories: number[],
    names: string[],
    remaining: number,
    stamps?: string[],
  ): {
    stamp?: string;
    reused?: boolean;
    length?: number;
    bytes: Uint8Array;
    device: string;
    inode: string;
  }[];
  read(id: number, bytes: Uint8Array): number;
  write(id: number, bytes: Uint8Array): void;
  sync(id: number): void;
  publishAt(parent: number, temp: string, target: string, createOnly: boolean): void;
  unlinkAt(parent: number, name: string, strict?: boolean): void;
  /** Optional encountered-entry budget, including protected entries; overflow returns no list. */
  listAt(
    parent: number,
    maxEntries?: number,
  ): {
    name: string;
    kind: 'file' | 'directory' | 'symlink' | 'other';
  }[];
  closeHandle(id: number): void;
  close(): void;
}

export function createWorkspaceFileIo(
  root: string,
  protectedPaths: readonly string[],
  protectReads: boolean,
): WorkspaceFileIo {
  return createNativeWorkspaceFileIo(root, protectedPaths, protectReads);
}
