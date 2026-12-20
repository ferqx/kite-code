import { createHash, randomUUID } from 'node:crypto';
import { existsSync, realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { AgentError } from '../storage/types';
import { CString, dlopen, ptr, toArrayBuffer } from './native-ffi';
import { defaultWindowsPathSecurity, privateDirectory } from './windows-path-security';
import {
  windowsSecurityDescriptorReader,
  windowsSecurityDescriptorSymbols,
} from './windows-security-descriptor';

/** Fixed native media policy. Import is inert on Node/POSIX; no supplied HANDLE, SID or DLL. */
export interface WindowsArtifactTemporary {
  write(bytes: Uint8Array): void;
  /** Private unpublished snapshot; reads the original temporary under unchanged ACL and identity. */
  sealSnapshot(): { chunks(): Generator<Uint8Array>; close(): void };
  publish(hash: string, size: string): void;
  /** Same complete publication proof, with cooperative steps when adopting existing bytes. */
  publishSteps(hash: string, size: string): Generator<void>;
  close(): void;
}
export class WindowsArtifactSnapshotCleanupUnknownError extends AggregateError {
  constructor(errors: unknown[]) {
    super(errors, 'artifact_snapshot_close_unknown');
  }
}
export interface WindowsGcArtifact {
  readonly metadata: Readonly<{ size: bigint; ctimeMs: number; mtimeMs: number }>;
  chunks(): Generator<Uint8Array>;
  verify(): void;
  remove(): void;
  close(): void;
}
export class WindowsGcArtifactAcquireUnknownError extends AggregateError {
  constructor(error: unknown, cleanup: unknown) {
    super([error, cleanup], 'windows_gc_artifact_acquire_unknown');
  }
}
/** Explicit maintenance deletion purpose; ordinary artifact readers never acquire DELETE. */
export function retainWindowsGcArtifact(profilePath: string, name: string): WindowsGcArtifact {
  if (
    !/^[a-f0-9]{64}$/.test(name) &&
    !/^\.publish-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(name)
  )
    throw new AgentError('artifact_hash_invalid');
  return api().gc(profilePath, name);
}
let implementation: ReturnType<typeof native> | undefined;
const api = () => (implementation ??= native());
const chunkBytes = 64 * 1024;
const fail = (): never => {
  throw new AgentError('artifact_content_mismatch');
};
function valid(hash: string, size?: string) {
  if (!/^[a-f0-9]{64}$/.test(hash)) throw new AgentError('artifact_hash_invalid');
  if (
    size !== undefined &&
    (!/^(0|[1-9][0-9]*)$/.test(size) || BigInt(size) > 9223372036854775807n)
  )
    throw new AgentError('artifact_size_invalid');
}
export function createWindowsArtifactTemporary(profilePath: string): WindowsArtifactTemporary {
  return api().temporary(profilePath);
}
/** Full EOF is mandatory; early return releases both file and retained directories. */
export function* readWindowsArtifactChunks(
  profilePath: string,
  hash: string,
  size: string,
): Generator<Uint8Array> {
  valid(hash, size);
  yield* api().read(profilePath, hash, size);
}
function native() {
  if (process.platform !== 'win32' || process.arch !== 'x64')
    throw new AgentError('artifact_platform_unsupported');

  const kernel = dlopen('kernel32.dll', {
    GetCurrentProcess: { args: [], returns: 'u64' },
    GetLastError: { args: [], returns: 'u32' },
    GetFileAttributesW: { args: ['ptr'], returns: 'u32' },
    GetSystemDirectoryW: { args: ['ptr', 'u32'], returns: 'u32' },
    CreateFileW: { args: ['ptr', 'u32', 'u32', 'ptr', 'u32', 'u32', 'u64'], returns: 'u64' },
    GetFileInformationByHandle: { args: ['u64', 'ptr'], returns: 'bool' },
    GetFileInformationByHandleEx: { args: ['u64', 'u32', 'ptr', 'u32'], returns: 'bool' },
    SetFileInformationByHandle: { args: ['u64', 'u32', 'ptr', 'u32'], returns: 'bool' },
    ReadFile: { args: ['u64', 'ptr', 'u32', 'ptr', 'ptr'], returns: 'bool' },
    WriteFile: { args: ['u64', 'ptr', 'u32', 'ptr', 'ptr'], returns: 'bool' },
    FlushFileBuffers: { args: ['u64'], returns: 'bool' },
    CloseHandle: { args: ['u64'], returns: 'bool' },
    LocalFree: { args: ['ptr'], returns: 'ptr' },
  });
  const system = new Uint16Array(32768);
  const length = kernel.symbols.GetSystemDirectoryW(ptr(system), system.length);
  if (!length || length >= system.length) fail();
  const ntdll = dlopen(
    `${Buffer.from(system.buffer, 0, length * 2).toString('utf16le')}\\ntdll.dll`,
    { NtSetInformationFile: { args: ['u64', 'ptr', 'ptr', 'u32', 'u32'], returns: 'i32' } },
  );
  const adv = dlopen(
    `${Buffer.from(system.buffer, 0, length * 2).toString('utf16le')}\\advapi32.dll`,
    {
      OpenProcessToken: { args: ['u64', 'u32', 'ptr'], returns: 'bool' },
      GetTokenInformation: { args: ['u64', 'u32', 'ptr', 'u32', 'ptr'], returns: 'bool' },
      ConvertSidToStringSidA: { args: ['ptr', 'ptr'], returns: 'bool' },
      ConvertStringSecurityDescriptorToSecurityDescriptorW: {
        args: ['ptr', 'u32', 'ptr', 'ptr'],
        returns: 'bool',
      },
      GetSecurityDescriptorControl: { args: ['ptr', 'ptr', 'ptr'], returns: 'bool' },
      ...windowsSecurityDescriptorSymbols,
      SetSecurityInfo: { args: ['u64', 'u32', 'u32', 'ptr', 'ptr', 'ptr', 'ptr'], returns: 'u32' },
      EqualSid: { args: ['ptr', 'ptr'], returns: 'bool' },
      GetAce: { args: ['ptr', 'u32', 'ptr'], returns: 'bool' },
    },
  );
  const pointer = (value: bigint): import('./native-ffi').Pointer => {
    const number = Number(value);
    if (!Number.isSafeInteger(number) || number <= 0) return fail();
    return number as import('./native-ffi').Pointer;
  };
  const out = () => new BigUint64Array(1);
  const wide = (path: string) => {
    if (!path || path.includes('\0') || path.length > 32760) return fail();
    return Buffer.from(`${path}\0`, 'utf16le');
  };
  const close = (handle: bigint | number) => {
    if (!kernel.symbols.CloseHandle(handle)) fail();
  };
  const closeAll = (handles: (bigint | number)[]) => {
    let error: unknown;
    for (const handle of handles.splice(0).reverse()) {
      try {
        close(handle);
      } catch (caught) {
        error ??= caught;
      }
    }
    if (error !== undefined) throw error;
  };
  const token = out();
  if (!adv.symbols.OpenProcessToken(kernel.symbols.GetCurrentProcess(), 8, ptr(token))) fail();
  // Keep the original TOKEN_USER bytes alive for the SID pointer's complete lifetime.
  let user: Uint8Array;
  let sid: import('./native-ffi').Pointer;
  let sidText: string;
  try {
    const size = new Uint32Array(1);
    adv.symbols.GetTokenInformation(token[0]!, 1, null, 0, ptr(size));
    if (!size[0] || size[0] > 65536) fail();
    // TOKEN_USER's embedded SID pointer must survive the first access to user.buffer.
    user = new Uint8Array(new ArrayBuffer(size[0]!));
    if (!adv.symbols.GetTokenInformation(token[0]!, 1, ptr(user), user.length, ptr(size))) fail();
    sid = pointer(new DataView(user.buffer).getBigUint64(0, true));
    const text = out();
    if (!adv.symbols.ConvertSidToStringSidA(sid, ptr(text))) fail();
    try {
      sidText = new CString(pointer(text[0]!)).toString();
    } finally {
      kernel.symbols.LocalFree(pointer(text[0]!));
    }
    if (!/^S-1-(?:\d+-)*\d+$/.test(sidText)) fail();
  } finally {
    close(token[0]!);
  }
  const descriptor = (readOnly: boolean) => {
    const value = out();
    if (
      !adv.symbols.ConvertStringSecurityDescriptorToSecurityDescriptorW(
        ptr(wide(`O:${sidText}D:P(A;;${readOnly ? 'FR' : 'FA'};;;${sidText})`)),
        1,
        ptr(value),
        null,
      )
    )
      fail();
    return pointer(value[0]!);
  };
  const info = (handle: bigint | number) => {
    const bytes = new Uint8Array(52);
    if (!kernel.symbols.GetFileInformationByHandle(handle, ptr(bytes))) fail();
    return new DataView(bytes.buffer);
  };
  const identity = (value: DataView) =>
    `${value.getUint32(28, true)}:${value.getUint32(44, true)}:${value.getUint32(48, true)}`;
  const fileSize = (value: DataView) =>
    (BigInt(value.getUint32(32, true)) << 32n) | BigInt(value.getUint32(36, true));
  const change = (handle: bigint | number) => {
    const bytes = new Uint8Array(40);
    if (!kernel.symbols.GetFileInformationByHandleEx(handle, 0, ptr(bytes), bytes.length)) fail();
    return new DataView(bytes.buffer).getBigInt64(24, true);
  };
  const open = (
    path: string,
    access: number,
    share: number,
    create = false,
    sd?: import('./native-ffi').Pointer,
  ) => {
    const sa = new Uint8Array(24);
    if (sd) {
      const view = new DataView(sa.buffer);
      view.setUint32(0, 24, true);
      view.setBigUint64(8, BigInt(sd), true);
    }
    const handle = kernel.symbols.CreateFileW(
      ptr(wide(path)),
      access,
      share,
      sd ? ptr(sa) : null,
      create ? 1 : 3,
      0x02200000 | (create ? 0x80000000 : 0),
      0,
    );
    if (!handle || BigInt(handle) === 18446744073709551615n) fail();
    return handle;
  };
  const readSecurity = windowsSecurityDescriptorReader(adv.symbols, ptr, fail);
  const roleAcl = (handle: bigint | number, readOnly: boolean, directory = false) => {
    // Referencing user here keeps its native SID storage live, not only the numeric pointer.
    if (!user.byteLength) fail();
    const security = readSecurity(handle);
    const owner = security.owner,
      dacl = security.dacl;
    if (!owner || !dacl || !adv.symbols.EqualSid(pointer(owner), sid)) fail();
    const control = new Uint16Array(1),
      revision = new Uint32Array(1);
    if (
      !adv.symbols.GetSecurityDescriptorControl(security.descriptor, ptr(control), ptr(revision)) ||
      (control[0]! & 0x1004) !== 0x1004
    )
      fail();
    const acl = new DataView(toArrayBuffer(pointer(dacl), 0, 8));
    if (acl.getUint16(4, true) !== 1) fail();
    const ace = out();
    if (!adv.symbols.GetAce(pointer(dacl), 0, ptr(ace))) fail();
    const address = pointer(ace[0]!);
    const header = new DataView(toArrayBuffer(address, 0, 8));
    if (
      header.getUint8(0) !== 0 ||
      (readOnly ? header.getUint8(1) !== 0 : (header.getUint8(1) & ~0x13) !== 0) ||
      (directory && (header.getUint8(1) & 3) !== 3) ||
      header.getUint16(2, true) < 12 ||
      header.getUint32(4, true) !== (readOnly ? 0x120089 : 0x1f01ff) ||
      !adv.symbols.EqualSid(pointer(BigInt(address) + 8n), sid)
    )
      fail();
  };
  const readonlyAcl = (handle: bigint | number) => roleAcl(handle, true);
  const verifyFile = (
    handle: bigint | number,
    path: string,
    readOnly: boolean,
    size?: string,
    closeProbe = close,
  ) => {
    defaultWindowsPathSecurity()!.verifyPath(path);
    const before = info(handle);
    if (
      (before.getUint32(0, true) & 0x410) !== 0 ||
      before.getUint32(40, true) !== 1 ||
      (size !== undefined && fileSize(before) !== BigInt(size))
    )
      fail();
    if (readOnly) readonlyAcl(handle);
    else defaultWindowsPathSecurity()!.verifyHandle(handle, path, false);
    const current = open(path, 0x20080, 7);
    try {
      const after = info(current);
      if (
        identity(before) !== identity(after) ||
        (after.getUint32(0, true) & 0x410) !== 0 ||
        after.getUint32(40, true) !== 1
      )
        fail();
      if (readOnly) readonlyAcl(current);
    } finally {
      closeProbe(current);
    }
    return before;
  };
  const retainDirectories = (paths: string[], create: boolean) => {
    const handles: (bigint | number)[] = [];
    const security = defaultWindowsPathSecurity()!;
    try {
      // Existing directories form one contiguous chain. Its deepest path
      // covers all ancestors. Each held handle still verifies its identity,
      // reparse flag and ACL, and the file is checked again before and after IO.
      if (!create) security.verifyPath(paths[paths.length - 1]!);
      for (const path of paths) {
        if (create) {
          if (!existsSync(path)) privateDirectory(path);
          security.verifyPath(path);
        }
        // Deny DELETE sharing while held: retained target ancestry cannot be moved away.
        const handle = open(path, 0x200a0, 3);
        handles.push(handle);
        security.verifyHandle(handle, path, true);
      }
      return {
        paths,
        handles,
        verify() {
          for (let i = 0; i < paths.length; i++)
            security.verifyHandle(handles[i]!, paths[i]!, true);
        },
        close() {
          closeAll(handles);
        },
      };
    } catch (error) {
      closeAll(handles);
      throw error;
    }
  };
  const directories = (profile: string, prefix?: string, create = false) =>
    retainDirectories(
      [profile, join(profile, 'blobs'), ...(prefix ? [join(profile, 'blobs', prefix)] : [])],
      create,
    );
  const read = function* (profile: string, hash: string, size: string): Generator<Uint8Array> {
    const dirs = directories(profile, hash.slice(0, 2));
    let handle: bigint | number | undefined;
    try {
      const path = join(profile, 'blobs', hash.slice(0, 2), hash);
      // Allow a concurrent trusted publisher's original WRITE/DELETE handle to finish flushing.
      // New write opens are denied by FR; identity/change-time/full EOF catch replacement or edit.
      handle = open(path, 0x80020000, 7);
      const before = verifyFile(handle, path, true, size),
        originalChange = change(handle);
      const digest = createHash('sha256');
      let count = 0n;
      for (;;) {
        const bytes = new Uint8Array(chunkBytes),
          length = new Uint32Array(1);
        if (!kernel.symbols.ReadFile(handle, ptr(bytes), bytes.length, ptr(length), null)) fail();
        if (!length[0]) break;
        if (length[0] > bytes.length) fail();
        count += BigInt(length[0]);
        if (count > BigInt(size)) fail();
        const part = bytes.subarray(0, length[0]);
        digest.update(part);
        yield part;
      }
      const after = verifyFile(handle, path, true, size);
      dirs.verify();
      if (
        count !== BigInt(size) ||
        identity(before) !== identity(after) ||
        originalChange !== change(handle) ||
        digest.digest('hex') !== hash
      )
        fail();
    } finally {
      try {
        if (handle !== undefined) close(handle);
      } finally {
        dirs.close();
      }
    }
  };
  const temporary = (profile: string): WindowsArtifactTemporary => {
    const dirs = directories(profile, undefined, true);
    const path = join(profile, 'blobs', `.publish-${randomUUID()}`);
    const sd = descriptor(false);
    let handle: bigint | number;
    try {
      handle = open(path, 0xc0070000, 7, true, sd);
    } catch (error) {
      dirs.close();
      throw error;
    } finally {
      kernel.symbols.LocalFree(sd);
    }
    let snapshotCleanupUnknown: WindowsArtifactSnapshotCleanupUnknownError | undefined;
    let closed = false,
      published = false,
      count = 0n;
    const live = () => {
      if (closed || published) throw new AgentError('artifact_closed');
    };
    return {
      write(bytes) {
        live();
        if (!(bytes instanceof Uint8Array) || bytes.length > chunkBytes)
          throw new AgentError('artifact_chunk_invalid');
        verifyFile(handle, path, false);
        dirs.verify();
        count += BigInt(bytes.length);
        if (count > 9223372036854775807n) throw new AgentError('artifact_size_invalid');
        for (let offset = 0; offset < bytes.length; ) {
          const written = new Uint32Array(1),
            part = bytes.subarray(offset);
          if (
            !kernel.symbols.WriteFile(handle, ptr(part), part.length, ptr(written), null) ||
            !written[0] ||
            written[0] > part.length
          )
            fail();
          offset += written[0]!;
        }
      },
      sealSnapshot() {
        live();
        const closeProbe = (probe: bigint | number) => {
          try {
            close(probe);
          } catch (error) {
            snapshotCleanupUnknown = new WindowsArtifactSnapshotCleanupUnknownError([error]);
            throw snapshotCleanupUnknown;
          }
        };
        const original = identity(verifyFile(handle, path, false, String(count), closeProbe));
        dirs.verify();
        let originalChange: bigint;
        let writerClosed = false;
        let probe: bigint | number | undefined;
        let probeCloseAttempted = false;
        let dirsCloseAttempted = false;
        try {
          close(handle);
          writerClosed = true;
          closed = true;
          // Windows may finalize write timestamps when the last writer closes.
          probe = open(path, 0x20080, 7);
          if (identity(verifyFile(probe, path, false, String(count), closeProbe)) !== original)
            fail();
          originalChange = change(probe);
          probeCloseAttempted = true;
          close(probe);
          probe = undefined;
          dirsCloseAttempted = true;
          dirs.close();
        } catch (error) {
          const failures = [error];
          let unknown =
            !writerClosed || (probe !== undefined && probeCloseAttempted) || dirsCloseAttempted;
          if (probe !== undefined && !probeCloseAttempted) {
            try {
              close(probe);
            } catch (cleanup) {
              failures.push(cleanup);
              unknown = true;
            }
          }
          if (!dirsCloseAttempted) {
            try {
              dirs.close();
            } catch (cleanup) {
              failures.push(cleanup);
              unknown = true;
            }
          }
          if (unknown) {
            snapshotCleanupUnknown = new WindowsArtifactSnapshotCleanupUnknownError(failures);
            throw snapshotCleanupUnknown;
          }
          throw error;
        }
        let removed = false;
        const closeSnapshot = (...cleanups: (() => void)[]) => {
          const failures: unknown[] = [];
          for (const cleanup of cleanups) {
            try {
              cleanup();
            } catch (error) {
              failures.push(error);
            }
          }
          if (failures.length) {
            snapshotCleanupUnknown = new WindowsArtifactSnapshotCleanupUnknownError(failures);
            throw snapshotCleanupUnknown;
          }
        };
        const verify = (reader: bigint | number) => {
          if (
            identity(verifyFile(reader, path, false, String(count), closeProbe)) !== original ||
            change(reader) !== originalChange
          )
            fail();
        };
        return {
          *chunks() {
            if (snapshotCleanupUnknown) throw snapshotCleanupUnknown;
            if (removed) throw new AgentError('artifact_closed');
            const retained = directories(profile);
            let reader: bigint | number | undefined;
            try {
              reader = open(path, 0x80020000, 7);
              verify(reader);
              let received = 0n;
              for (;;) {
                const bytes = new Uint8Array(chunkBytes),
                  length = new Uint32Array(1);
                if (!kernel.symbols.ReadFile(reader, ptr(bytes), bytes.length, ptr(length), null))
                  fail();
                if (!length[0]) break;
                if (length[0] > bytes.length) fail();
                received += BigInt(length[0]);
                if (received > count) fail();
                yield bytes.subarray(0, length[0]);
              }
              retained.verify();
              verify(reader);
              if (received !== count) fail();
            } finally {
              closeSnapshot(
                () => {
                  if (reader !== undefined) close(reader);
                },
                () => retained.close(),
              );
            }
          },
          close() {
            if (snapshotCleanupUnknown) throw snapshotCleanupUnknown;
            if (removed) return;
            const retained = directories(profile);
            let cleanup: bigint | number | undefined;
            try {
              cleanup = open(path, 0x30080, 7);
              retained.verify();
              verify(cleanup);
              const disposition = new Uint8Array([1]);
              if (!kernel.symbols.SetFileInformationByHandle(cleanup, 4, ptr(disposition), 1))
                fail();
              removed = true;
            } finally {
              closeSnapshot(
                () => {
                  if (cleanup !== undefined) close(cleanup);
                },
                () => retained.close(),
              );
            }
          },
        };
      },
      publish(hash, size) {
        for (const _step of this.publishSteps(hash, size)) {
          /* Synchronous maintenance caller. */
        }
      },
      *publishSteps(hash, size) {
        live();
        valid(hash, size);
        if (count !== BigInt(size)) fail();
        verifyFile(handle, path, false, size);
        dirs.verify();
        const target = join(profile, 'blobs', hash.slice(0, 2), hash);
        // The writer already retains Profile and blobs. Only the target bucket
        // needs another handle; verify both sets at the publication boundaries.
        const bucket = retainDirectories([dirname(target)], true);
        try {
          const ro = descriptor(true);
          try {
            const present = new Int32Array(1),
              dacl = out(),
              defaulted = new Int32Array(1);
            if (
              !adv.symbols.GetSecurityDescriptorDacl(ro, ptr(present), ptr(dacl), ptr(defaulted)) ||
              !present[0] ||
              !dacl[0] ||
              adv.symbols.SetSecurityInfo(
                handle,
                1,
                0x80000004,
                null,
                null,
                pointer(dacl[0]),
                null,
              ) !== 0
            )
              fail();
          } finally {
            kernel.symbols.LocalFree(ro);
          }
          readonlyAcl(handle);
          if (!kernel.symbols.FlushFileBuffers(handle)) fail();
          bucket.verify();
          dirs.verify();
          verifyFile(handle, path, true, size);
          const name = Buffer.from(hash, 'utf16le'),
            rename = new Uint8Array(20 + name.length + 2);
          const view = new DataView(rename.buffer);
          // FILE_RENAME_INFORMATION x64. NtSetInformationFile accepts the retained
          // RootDirectory; the Win32 wrapper rejects this relative form with error 87.
          view.setBigUint64(8, BigInt(bucket.handles[0]!), true);
          view.setUint32(16, name.length, true);
          rename.set(name, 20);
          const io = new Uint8Array(16);
          const status = ntdll.symbols.NtSetInformationFile(
            handle,
            ptr(io),
            ptr(rename),
            rename.length,
            10,
          );
          if (status !== 0) {
            if (status >>> 0 !== 0xc0000035) fail();
            // Only STATUS_OBJECT_NAME_COLLISION adopts an existing immutable object.
            for (const _part of read(profile, hash, size)) {
              yield; // Complete EOF before reuse; caller retains the original reader and directories.
            }
            return;
          }
          // From this point cleanup must never delete the published blob, including SQL failure.
          published = true;
          verifyFile(handle, target, true, size);
          bucket.verify();
          dirs.verify();
          if (!kernel.symbols.FlushFileBuffers(handle)) fail();
        } finally {
          bucket.close();
        }
      },
      close() {
        if (snapshotCleanupUnknown) throw snapshotCleanupUnknown;
        if (closed) return;
        closed = true;
        try {
          if (!published) {
            // Original DELETE right survives the FR DACL reduction. Never repair an existing blob.
            const disposition = new Uint8Array([1]);
            if (!kernel.symbols.SetFileInformationByHandle(handle, 4, ptr(disposition), 1)) fail();
          }
        } finally {
          try {
            close(handle);
          } finally {
            dirs.close();
          }
        }
      },
    };
  };
  const pendingGc = new Set<object>();
  const gc = (profile: string, name: string): WindowsGcArtifact => {
    if (resolve(profile) !== profile || realpathSync(profile) !== profile) fail();
    const published = /^[a-f0-9]{64}$/.test(name);
    const parent = published ? join(profile, 'blobs', name.slice(0, 2)) : join(profile, 'blobs');
    const path = join(parent, name);
    type Held = {
      path: string;
      handle: bigint | number;
      closed: boolean;
      directory: boolean;
      privateObject: boolean;
      identity: string;
    };
    const held: Held[] = [];
    pendingGc.add(held);
    let released = false,
      marked = false,
      removed = false,
      complete = false,
      started = false,
      reading = false;
    let file: Held;
    let original: string;
    let metadata: WindowsGcArtifact['metadata'];
    const basic = (handle: bigint | number) => {
      const bytes = new Uint8Array(40);
      if (!kernel.symbols.GetFileInformationByHandleEx(handle, 0, ptr(bytes), bytes.length)) fail();
      return new DataView(bytes.buffer);
    };
    const stamp = (handle: bigint | number) => {
      const value = info(handle),
        times = basic(handle);
      return (
        [0, 4, 8, 20, 24, 28, 32, 36, 40, 44, 48]
          .map((offset) => value.getUint32(offset, true))
          .join(':') +
        ':' +
        times.getBigInt64(24, true)
      );
    };
    const verifyObject = (entry: Held) => {
      if (entry.closed) fail();
      const value = info(entry.handle);
      if (
        value.getUint32(0, true) & 0x400 ||
        Boolean(value.getUint32(0, true) & 0x10) !== entry.directory ||
        (!entry.directory && value.getUint32(40, true) !== 1)
      )
        fail();
      if (entry.identity && identity(value) !== entry.identity) fail();
      if (entry.privateObject)
        roleAcl(entry.handle, !entry.directory && published, entry.directory);
    };
    const closeEntry = (entry: Held) => {
      if (entry.closed) return;
      close(entry.handle);
      entry.closed = true;
    };
    const closeOwned = () => {
      if (released) return;
      const errors: unknown[] = [];
      for (const entry of [...held].reverse()) {
        try {
          closeEntry(entry);
        } catch (error) {
          errors.push(error);
        }
      }
      if (errors.length) throw new AggregateError(errors, 'windows_gc_artifact_close_unknown');
      released = true;
      pendingGc.delete(held);
    };
    const verifyMapping = (entry: Held) => {
      verifyObject(entry);
      const handle = open(entry.path, 0x20080, 7);
      const probe: Held = { ...entry, handle, closed: false };
      held.push(probe);
      let failure: unknown;
      try {
        verifyObject(probe);
      } catch (error) {
        failure = error;
      }
      try {
        closeEntry(probe);
      } catch (cleanup) {
        throw new AggregateError(
          failure ? [failure, cleanup] : [cleanup],
          'windows_gc_artifact_close_unknown',
        );
      }
      held.pop();
      if (failure) throw failure;
    };
    const verify = () => {
      if (released || marked || removed) fail();
      for (const entry of [...held]) verifyMapping(entry);
      if (stamp(file.handle) !== original) fail();
    };
    try {
      const privatePaths = new Set([profile, join(profile, 'blobs'), parent]);
      const parents: string[] = [];
      for (let current = parent; ; current = dirname(current)) {
        if (parents.length >= 256) fail();
        parents.unshift(current);
        if (dirname(current) === current) break;
      }
      for (const current of parents) {
        const entry: Held = {
          path: current,
          handle: open(current, 0x200a0, 3),
          closed: false,
          directory: true,
          privateObject: privatePaths.has(current),
          identity: '',
        };
        held.push(entry);
        verifyObject(entry);
        entry.identity = identity(info(entry.handle));
      }
      file = {
        path,
        handle: open(path, 0x80030080, 1),
        closed: false,
        directory: false,
        privateObject: true,
        identity: '',
      };
      held.push(file);
      verifyObject(file);
      file.identity = identity(info(file.handle));
      original = stamp(file.handle);
      const times = basic(file.handle);
      const milliseconds = (ticks: bigint) => Number(ticks - 116444736000000000n) / 10000;
      metadata = Object.freeze({
        size: fileSize(info(file.handle)),
        ctimeMs: milliseconds(times.getBigInt64(24, true)),
        mtimeMs: milliseconds(times.getBigInt64(16, true)),
      });
      verify();
    } catch (error) {
      try {
        closeOwned();
      } catch (cleanup) {
        throw new WindowsGcArtifactAcquireUnknownError(error, cleanup);
      }
      throw error;
    }
    return Object.freeze({
      metadata,
      verify,
      *chunks() {
        if (started || reading) fail();
        verify();
        started = true;
        reading = true;
        const digest = createHash('sha256');
        let count = 0n;
        try {
          for (;;) {
            const bytes = new Uint8Array(chunkBytes),
              length = new Uint32Array(1);
            if (
              !kernel.symbols.ReadFile(file.handle, ptr(bytes), bytes.length, ptr(length), null) ||
              length[0]! > bytes.length
            )
              fail();
            if (!length[0]) break;
            count += BigInt(length[0]);
            if (count > metadata.size) fail();
            const part = bytes.subarray(0, length[0]);
            digest.update(part);
            yield part;
          }
          verify();
          if (count !== metadata.size || (published && digest.digest('hex') !== name)) fail();
          complete = true;
        } finally {
          reading = false;
        }
      },
      remove() {
        if (removed) return;
        if (released || reading || !complete) fail();
        if (!marked) {
          verify();
          if (
            !kernel.symbols.SetFileInformationByHandle(file.handle, 4, ptr(new Uint8Array([1])), 1)
          )
            fail();
          marked = true;
        }
        closeEntry(file);
        if (
          kernel.symbols.GetFileAttributesW(ptr(wide(path))) !== 0xffffffff ||
          ![2, 3].includes(kernel.symbols.GetLastError())
        )
          fail();
        removed = true;
      },
      close() {
        let failure: unknown;
        if (!released && !marked && held.every((entry) => !entry.closed)) {
          try {
            verify();
          } catch (error) {
            failure = error;
          }
        }
        try {
          closeOwned();
        } catch (cleanup) {
          throw new AggregateError(
            failure ? [failure, cleanup] : [cleanup],
            'windows_gc_artifact_close_unknown',
          );
        }
        if (failure) throw failure;
      },
    });
  };
  return { temporary, read, gc };
}
