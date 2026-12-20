import { createHash } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { dlopen, ptr, toArrayBuffer } from './native-ffi';
import { windowsLocalFilePath } from './windows-local-file-path';
import {
  windowsSecurityDescriptorReader,
  windowsSecurityDescriptorSymbols,
} from './windows-security-descriptor';

export interface WindowsArtifactScope {
  verify(): void;
  release(): void;
}

export interface WindowsArtifactObject {
  readonly directory: boolean;
  readonly size: bigint;
  readonly identity: string;
}
const objectOwners = new WeakMap<
  WindowsArtifactScope,
  {
    live: boolean;
    objects: ReadonlyMap<string, WindowsArtifactObject>;
    hash(path: string): string;
    read(path: string): Uint8Array;
  }
>();

/** Read-only facts from a genuine original owner, never a supplied HANDLE or metadata proof. */
export function readWindowsArtifactObject(scope: WindowsArtifactScope, path: string) {
  const state = objectOwners.get(scope);
  if (!state?.live) throw Error('artifact_scope_denied');
  return state.objects.get(path);
}
/** Hash every byte through the exact original read HANDLE, without reopening its pathname. */
export function hashWindowsArtifactFile(scope: WindowsArtifactScope, path: string): string {
  const state = objectOwners.get(scope);
  if (!state?.live) throw Error('artifact_scope_denied');
  return state.hash(path);
}
export function readWindowsArtifactFile(scope: WindowsArtifactScope, path: string): Uint8Array {
  const state = objectOwners.get(scope);
  if (!state?.live) throw Error('artifact_scope_denied');
  return state.read(path);
}

/** Public candidate directories are readable assets, not private Profile objects. */
let backend:
  | ((
      root: string,
      relativeFiles?: readonly string[],
      relativeDirectories?: readonly string[],
      allowDirectoryEntryChanges?: boolean,
    ) => WindowsArtifactScope)
  | undefined;
export function retainWindowsArtifactScope(root: string): WindowsArtifactScope {
  if (process.platform !== 'win32' || process.arch !== 'x64')
    throw Error('artifact_scope_platform_unsupported');
  backend ??= createBackend();
  return backend(root);
}
/** Internal shared native policy; callers must supply canonical manifest-relative paths. */
export function retainWindowsArtifactObjects(
  root: string,
  relativeFiles: readonly string[],
  relativeDirectories: readonly string[] = [],
  allowDirectoryEntryChanges = false,
): WindowsArtifactScope {
  if (process.platform !== 'win32' || process.arch !== 'x64')
    throw Error('artifact_scope_platform_unsupported');
  backend ??= createBackend();
  return backend(root, relativeFiles, relativeDirectories, allowDirectoryEntryChanges);
}
function createBackend(): (
  root: string,
  relativeFiles?: readonly string[],
  relativeDirectories?: readonly string[],
  allowDirectoryEntryChanges?: boolean,
) => WindowsArtifactScope {
  const kernel = dlopen('kernel32.dll', {
    GetCurrentProcess: { args: [], returns: 'u64' },
    GetSystemDirectoryW: { args: ['ptr', 'u32'], returns: 'u32' },
    CreateFileW: { args: ['ptr', 'u32', 'u32', 'ptr', 'u32', 'u32', 'u64'], returns: 'u64' },
    GetFileInformationByHandle: { args: ['u64', 'ptr'], returns: 'bool' },
    GetFinalPathNameByHandleW: { args: ['u64', 'ptr', 'u32', 'u32'], returns: 'u32' },
    ReadFile: { args: ['u64', 'ptr', 'u32', 'ptr', 'ptr'], returns: 'bool' },
    SetFilePointerEx: { args: ['u64', 'i64', 'ptr', 'u32'], returns: 'bool' },
    CloseHandle: { args: ['u64'], returns: 'bool' },
    LocalFree: { args: ['ptr'], returns: 'ptr' },
  });
  const fail = (): never => {
    throw Error('artifact_scope_denied');
  };
  const pointer = (value: bigint): import('./native-ffi').Pointer => {
    const number = Number(value);
    if (!Number.isSafeInteger(number) || number <= 0) return fail();
    return number as import('./native-ffi').Pointer;
  };
  const out = () => new BigUint64Array(1);
  let closeAdv = () => {};
  try {
    const system = new Uint16Array(32768);
    const size = kernel.symbols.GetSystemDirectoryW(ptr(system), system.length);
    if (!size || size >= system.length) fail();
    const systemPath = Buffer.from(system.buffer, 0, size * 2).toString('utf16le');
    const adv = dlopen(`${systemPath}\\advapi32.dll`, {
      OpenProcessToken: { args: ['u64', 'u32', 'ptr'], returns: 'bool' },
      GetTokenInformation: { args: ['u64', 'u32', 'ptr', 'u32', 'ptr'], returns: 'bool' },
      ...windowsSecurityDescriptorSymbols,
      GetSecurityDescriptorControl: { args: ['ptr', 'ptr', 'ptr'], returns: 'bool' },
      GetAce: { args: ['ptr', 'u32', 'ptr'], returns: 'bool' },
      EqualSid: { args: ['ptr', 'ptr'], returns: 'bool' },
      IsWellKnownSid: { args: ['ptr', 'u32'], returns: 'bool' },
      IsValidSid: { args: ['ptr'], returns: 'bool' },
      GetLengthSid: { args: ['ptr'], returns: 'u32' },
    });
    closeAdv = () => adv.close();
    const token = out();
    if (!adv.symbols.OpenProcessToken(kernel.symbols.GetCurrentProcess(), 8, ptr(token))) fail();
    let user: Uint8Array;
    let sid: import('./native-ffi').Pointer;
    try {
      const bytes = new Uint32Array(1);
      adv.symbols.GetTokenInformation(token[0]!, 1, null, 0, ptr(bytes));
      if (!bytes[0] || bytes[0] > 65536) fail();
      // Allocate stable backing before GetTokenInformation writes its embedded SID pointer.
      user = new Uint8Array(new ArrayBuffer(bytes[0]!));
      if (!adv.symbols.GetTokenInformation(token[0]!, 1, ptr(user), user.length, ptr(bytes)))
        fail();
      sid = pointer(new DataView(user.buffer).getBigUint64(0, true));
      if (!adv.symbols.IsValidSid(sid)) fail();
    } finally {
      if (!kernel.symbols.CloseHandle(token[0]!)) fail();
    }
    // The native calls are synchronous. Private backing stores stay live while
    // the same pointers are used to check each original HANDLE and its probe.
    const name = Buffer.from(new ArrayBuffer(65536)),
      information = Buffer.from(new ArrayBuffer(52)),
      mapped = new Uint16Array(new ArrayBuffer(65536));
    const metadata = new DataView(information.buffer);
    const nameAddress = ptr(name),
      informationAddress = ptr(information),
      mappedAddress = ptr(mapped);
    const open = (
      path: string,
      strict = false,
      directory = false,
      probe = false,
    ): bigint | number => {
      // Include FILE_READ_DATA / FILE_LIST_DIRECTORY, not just attributes:
      // attribute-only opens do not establish the intended sharing protection.
      const nativePath = windowsLocalFilePath(path);
      if (!nativePath || nativePath.includes('\0') || nativePath.length > 32760) return fail();
      name.write(nativePath, 0, 'utf16le');
      name.writeUInt16LE(0, nativePath.length * 2);
      const handle = kernel.symbols.CreateFileW(
        nameAddress,
        probe ? 0x20080 : strict ? 0x80020080 | (directory ? 0x20 : 0) : 0x200a0,
        strict ? 1 : 3,
        null,
        3,
        0x02200000,
        0,
      );
      if (!handle || BigInt(handle) === 18446744073709551615n) fail();
      return handle;
    };
    const info = (handle: bigint | number, file = false, full = false) => {
      if (!kernel.symbols.GetFileInformationByHandle(handle, informationAddress)) fail();
      const attributes = metadata.getUint32(0, true);
      if (attributes & 0x400 || !!(attributes & 0x10) === file) fail();
      if (file && metadata.getUint32(40, true) !== 1) fail();
      // LastAccessTime (12..19) may change during legitimate code reads.
      // Attributes, creation/write times, volume, size, link count and FileID remain pinned.
      if (full) return information.toString('hex', 0, 12) + information.toString('hex', 20);
      return `${metadata.getUint32(28, true)}:${metadata.getUint32(44, true)}:${metadata.getUint32(48, true)}`;
    };
    const readSecurity = windowsSecurityDescriptorReader(adv.symbols, ptr, fail);
    const descriptorControl = new ArrayBuffer(8);
    const control = new Uint16Array(descriptorControl, 0, 1),
      entry = new BigUint64Array(new ArrayBuffer(8));
    const controlAddress = ptr(control),
      revisionAddress = ptr(new Uint32Array(descriptorControl, 4, 1)),
      entryAddress = ptr(entry);
    const acl = (handle: bigint | number) => {
      const security = readSecurity(handle);
      const owner = security.owner,
        dacl = security.dacl;
      if (!owner || !dacl || !adv.symbols.EqualSid(pointer(owner), sid)) fail();
      if (
        !adv.symbols.GetSecurityDescriptorControl(
          security.descriptor,
          controlAddress,
          revisionAddress,
        ) ||
        !(control[0]! & 4)
      )
        fail();
      const daclAddress = pointer(dacl);
      const header = new DataView(toArrayBuffer(daclAddress, 0, 8));
      const aclSize = header.getUint16(2, true),
        count = header.getUint16(4, true);
      if (aclSize < 8 || count > 4096) fail();
      for (let index = 0; index < count; index++) {
        if (!adv.symbols.GetAce(daclAddress, index, entryAddress)) fail();
        const address = pointer(entry[0]!);
        const offset = address - daclAddress;
        if (offset < 8 || offset + 8 > aclSize) fail();
        const ace = new DataView(toArrayBuffer(address, 0, 8));
        const type = ace.getUint8(0),
          flags = ace.getUint8(1),
          length = ace.getUint16(2, true);
        if ((type !== 0 && type !== 1) || flags & ~0x1f || length < 16 || offset + length > aclSize)
          fail();
        const principal = pointer(BigInt(address) + 8n);
        if (!adv.symbols.IsValidSid(principal) || adv.symbols.GetLengthSid(principal) > length - 8)
          fail();
        if (type === 1) continue; // Denials never compensate an unsafe allow grant.
        const mask = ace.getUint32(4, true);
        const privileged =
          adv.symbols.EqualSid(principal, sid) ||
          adv.symbols.IsWellKnownSid(principal, 22) ||
          adv.symbols.IsWellKnownSid(principal, 26);
        // FR/FX plus GENERIC_READ/GENERIC_EXECUTE only for every other principal.
        // Also inspect inherit-only grants: they must not create unsafe descendants.
        if (!privileged && (mask & ~0xa01200a9) !== 0) fail();
      }
    };
    // Failed CloseHandle retains the owned collection for retry/diagnosis; DLLs remain live.
    const owned = new Set<object>();
    return (root, relativeFiles, relativeDirectories = [], allowDirectoryEntryChanges = false) => {
      const entries: {
        path: string;
        handle: bigint | number;
        identity: string;
        closed: boolean;
        file?: boolean;
        strict?: boolean;
        checked?: boolean;
      }[] = [];
      const strictEntries = new Map<string, (typeof entries)[number]>();
      const readBuffer = new Uint8Array(new ArrayBuffer(65536)),
        readCount = new Uint32Array(new ArrayBuffer(4));
      const readAddress = ptr(readBuffer),
        countAddress = ptr(readCount);
      const objectState = {
        live: true,
        objects: new Map<string, WindowsArtifactObject>(),
        hash(path: string) {
          const entry = strictEntries.get(path),
            facts = objectState.objects.get(path);
          if (
            !entry?.file ||
            entry.closed ||
            !facts ||
            !kernel.symbols.SetFilePointerEx(entry.handle, 0, null, 0)
          )
            return fail();
          const hash = createHash('sha256');
          let total = 0n;
          for (;;) {
            if (
              !kernel.symbols.ReadFile(
                entry.handle,
                readAddress,
                readBuffer.length,
                countAddress,
                null,
              ) ||
              readCount[0]! > readBuffer.length
            )
              return fail();
            if (!readCount[0]) break;
            total += BigInt(readCount[0]!);
            if (total > facts.size) return fail();
            hash.update(readBuffer.subarray(0, readCount[0]));
          }
          if (total !== facts.size) return fail();
          return hash.digest('hex');
        },
        read(path: string) {
          const entry = strictEntries.get(path),
            facts = objectState.objects.get(path);
          if (
            !entry?.file ||
            entry.closed ||
            !facts ||
            facts.size > 1024n * 1024n * 1024n ||
            !kernel.symbols.SetFilePointerEx(entry.handle, 0, null, 0)
          )
            return fail();
          const bytes = new Uint8Array(Number(facts.size));
          let total = 0;
          while (total < bytes.length) {
            const chunk = bytes.subarray(total, Math.min(bytes.length, total + 65536));
            if (
              !kernel.symbols.ReadFile(
                entry.handle,
                ptr(chunk),
                chunk.length,
                countAddress,
                null,
              ) ||
              !readCount[0] ||
              readCount[0]! > chunk.length
            )
              return fail();
            total += readCount[0]!;
          }
          if (
            !kernel.symbols.ReadFile(entry.handle, readAddress, 1, countAddress, null) ||
            readCount[0]
          )
            return fail();
          return bytes;
        },
      };
      const openStrict = (path: string, file: boolean) => open(path, true, !file);
      if (relativeFiles) owned.add(entries);
      const close = () => {
        let failure = false;
        for (const entry of [...entries].reverse()) {
          if (entry.closed) continue;
          if (kernel.symbols.CloseHandle(entry.handle)) entry.closed = true;
          else failure = true;
        }
        if (failure) throw Error('artifact_scope_release_failed');
        owned.delete(entries);
      };
      try {
        let path = resolve(root);
        for (;;) {
          if (entries.length >= 256) fail();
          const handle = open(path);
          const entry = { path, handle, identity: '', closed: false };
          entries.push(entry);
          entry.identity = info(handle);
          if (entries.length <= 2) acl(handle);
          const parent = dirname(path);
          if (parent === path) break;
          path = parent;
        }
        if (relativeFiles) {
          const paths = new Map<string, boolean>([[root, false]]);
          for (const [relativeFile, isFile] of [
            ...relativeFiles.map((path) => [path, true] as const),
            ...relativeDirectories.map((path) => [path, false] as const),
          ]) {
            const file = join(root, ...relativeFile.split('/'));
            const parents: string[] = [];
            for (
              let directory = dirname(file);
              directory !== root;
              directory = dirname(directory)
            ) {
              if (directory === dirname(directory)) fail();
              parents.push(directory);
            }
            for (const directory of parents.reverse()) paths.set(directory, false);
            if (paths.has(file)) fail();
            paths.set(file, isFile);
          }
          // Root and all descendants deny WRITE and DELETE sharing. Original ancestry
          // handles keep the existing directory policy and prevent rename/reparse races.
          for (const [path, file] of paths) {
            const handle = openStrict(path, file);
            const entry = {
              path,
              handle,
              identity: '',
              closed: false,
              file,
              strict: true,
              checked: true,
            };
            entries.push(entry);
            strictEntries.set(path, entry);
            const stampHex = info(handle, file, true);
            const stamp = Buffer.from(stampHex, 'hex');
            const identity = `${stamp.readUInt32LE(20)}:${stamp.readUInt32LE(36)}:${stamp.readUInt32LE(40)}`;
            entry.identity = allowDirectoryEntryChanges && !file ? identity : stampHex;
            objectState.objects.set(
              path,
              Object.freeze({
                directory: !file,
                size: (BigInt(stamp.readUInt32LE(24)) << 32n) | BigInt(stamp.readUInt32LE(28)),
                identity,
              }),
            );
            acl(handle);
            const length = kernel.symbols.GetFinalPathNameByHandleW(
              handle,
              mappedAddress,
              mapped.length,
              0,
            );
            if (!length || length >= mapped.length) fail();
            const actual = Buffer.from(mapped.buffer, 0, length * 2).toString('utf16le');
            const normalized = actual.startsWith('\\\\?\\UNC\\')
              ? `\\\\${actual.slice(8)}`
              : actual.startsWith('\\\\?\\')
                ? actual.slice(4)
                : actual;
            if (normalized !== path) fail();
          }
        }
        let released = false;
        const scope: WindowsArtifactScope = {
          verify() {
            if (released) throw Error('artifact_scope_released');
            // Keep TOKEN_USER backing storage alive while EqualSid uses its pointer.
            if (!user.byteLength) fail();
            for (const [index, entry] of entries.entries()) {
              const stampRequired = entry.strict && (entry.file || !allowDirectoryEntryChanges);
              if (entry.closed || info(entry.handle, entry.file, stampRequired) !== entry.identity)
                fail();
              // The original strong HANDLE continues to deny data writes/deletes.
              // A fresh probe only reads identity, stamps and ACL; requesting
              // another data-read open adds no lifetime protection.
              const current = open(entry.path, entry.strict, false, true);
              try {
                if (info(current, entry.file, stampRequired) !== entry.identity) fail();
                if (index < 2 || entry.checked) {
                  acl(entry.handle);
                  acl(current);
                }
              } finally {
                if (!kernel.symbols.CloseHandle(current)) {
                  // The verification probe is still ours; release must retry its real HANDLE.
                  entries.push({ ...entry, handle: current, closed: false });
                  fail();
                }
              }
            }
          },
          release() {
            if (released) return;
            // A partially closed owner cannot authorize a content read, even before retry succeeds.
            objectState.live = false;
            close();
            released = true;
            objectOwners.delete(scope);
          },
        };
        scope.verify();
        objectOwners.set(scope, objectState);
        return Object.freeze(scope);
      } catch (error) {
        if (relativeFiles) {
          try {
            close();
          } catch (cleanupError) {
            throw new AggregateError([error, cleanupError], 'artifact_scope_release_failed');
          }
        } else close();
        throw error;
      }
    };
  } catch (error) {
    closeAdv();
    kernel.close();
    throw error;
  }
}
