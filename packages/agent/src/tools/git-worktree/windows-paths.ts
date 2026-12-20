import { lstatSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { dlopen, ptr } from '../../platform/native-ffi';
import { windowsLocalFilePath } from '../../platform/windows-local-file-path';

const invalidHandle = 0xffffffffffffffffn;
const fileDirectory = 0x10;
const fileReparsePoint = 0x400;
const denyReplacement = 3; // FILE_SHARE_READ | FILE_SHARE_WRITE
const openPhysicalDirectory = 0x02200000; // OPEN_REPARSE_POINT | BACKUP_SEMANTICS

function windowsWorktreeKernel() {
  return dlopen('kernel32.dll', {
    CreateFileW: { args: ['ptr', 'u32', 'u32', 'ptr', 'u32', 'u32', 'u64'], returns: 'u64' },
    GetFileInformationByHandle: { args: ['u64', 'ptr'], returns: 'bool' },
    SetFileInformationByHandle: { args: ['u64', 'u32', 'ptr', 'u32'], returns: 'bool' },
    CloseHandle: { args: ['u64'], returns: 'bool' },
  });
}

const pendingClose = new Set<bigint>();
let kernel: ReturnType<typeof windowsWorktreeKernel> | undefined;

function nativePath(path: string): Buffer {
  if (
    !/^[a-z]:\\/iu.test(path) ||
    resolve(path) !== path ||
    path.length > 32760 ||
    /[<>:"/|?*]|[. ](?:\\|$)/u.test(path.slice(3)) ||
    [...path].some((character) => character.charCodeAt(0) < 32)
  )
    throw Error('windows_worktree_path_unavailable');
  return Buffer.from(`${windowsLocalFilePath(path)}\0`, 'utf16le');
}

/** Retain each actual ancestor without delete sharing so Win32 path resolution cannot enter a replaced directory. */
function withNativeWorktreePath<T>(
  paths: readonly string[],
  action: (io: { open(path: string, directory: boolean, remove: boolean): bigint }) => T,
): T {
  if (process.platform !== 'win32' || process.arch !== 'x64')
    throw Error('windows_worktree_path_unavailable');
  kernel ??= windowsWorktreeKernel();
  const api = kernel.symbols;
  for (const handle of pendingClose) {
    if (!api.CloseHandle(handle)) throw Error('windows_worktree_close_unconfirmed');
    pendingClose.delete(handle);
  }
  const open = (path: string, directory: boolean, remove: boolean) => {
    const name = nativePath(path);
    const handle = BigInt(
      api.CreateFileW(
        ptr(name),
        0x80 | (directory ? 0x20 : 0) | (remove ? 0x10000 : 0),
        denyReplacement,
        null,
        3,
        openPhysicalDirectory,
        0n,
      ),
    );
    if (!handle || handle === invalidHandle) throw Error('windows_worktree_path_changed');
    held.push(handle);
    const bytes = new Uint8Array(52);
    if (!api.GetFileInformationByHandle(handle, ptr(bytes)))
      throw Error('windows_worktree_path_changed');
    const info = new DataView(bytes.buffer);
    if (
      (info.getUint32(0, true) & (fileDirectory | fileReparsePoint)) !==
        (directory ? fileDirectory : 0) ||
      (!directory && info.getUint32(40, true) !== 1)
    )
      throw Error('windows_worktree_path_changed');
    return handle;
  };
  const held: bigint[] = [];
  let result!: T;
  let failure: unknown;
  let failed = false;
  try {
    const pinned = new Set<string>();
    for (const path of paths) {
      const ancestors: string[] = [];
      for (let current = dirname(path); ; current = dirname(current)) {
        ancestors.unshift(current);
        if (dirname(current) === current) break;
      }
      for (const ancestor of ancestors) {
        if (pinned.has(ancestor)) continue;
        open(ancestor, true, false);
        pinned.add(ancestor);
      }
    }
    result = action({ open });
  } catch (error) {
    failed = true;
    failure = error;
  }
  for (const handle of held.reverse()) if (!api.CloseHandle(handle)) pendingClose.add(handle);
  if (pendingClose.size) {
    const close = Error('windows_worktree_close_unconfirmed');
    if (failed) throw new AggregateError([failure, close], close.message);
    throw close;
  }
  if (failed) throw failure;
  return result;
}

/** SetFileInformationByHandle renames the exact opened directory and refuses an occupied destination. */
export function renameWindowsWorktreeDirectoryExclusive(
  source: string,
  target: string,
  verifyIdentity: () => boolean,
): void {
  withNativeWorktreePath([source, target], ({ open }) => {
    const handle = open(source, true, true);
    if (!verifyIdentity()) throw Error('windows_worktree_path_changed');
    const name = nativePath(target);
    // FILE_RENAME_INFO on x64. ReplaceIfExists and RootDirectory are both zero.
    const rename = Buffer.alloc(20 + name.length);
    rename.writeUInt32LE(name.length - 2, 16);
    name.copy(rename, 20);
    if (!kernel!.symbols.SetFileInformationByHandle(handle, 3, ptr(rename), rename.length))
      throw Error('worktree_directory_publication_failed');
  });
}

/** The caller verifies the durable file identity while both the entry and its parents are pinned. */
export function removeWindowsWorktreeEntry(
  path: string,
  directory: boolean,
  verifyIdentity: () => boolean,
): void {
  withNativeWorktreePath([path], ({ open }) => {
    const handle = open(path, directory, true);
    if (!verifyIdentity()) throw Error('windows_worktree_path_changed');
    const deleteOnClose = new Uint8Array([1]);
    // FileDispositionInfo refuses a directory with children. It marks this handle's object.
    if (!kernel!.symbols.SetFileInformationByHandle(handle, 4, ptr(deleteOnClose), 1))
      throw Error('windows_worktree_remove_unconfirmed');
  });
  if (lstatSync(path, { throwIfNoEntry: false }))
    throw Error('windows_worktree_remove_unconfirmed');
}
