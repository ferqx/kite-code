import { win32 } from 'node:path';
import type { WindowsOwnedJobMember } from '../../../packages/agent/src/platform/process/windows-owned-child';

function withRelease<T>(read: () => T, close: () => void): T {
  let result: { ok: true; value: T } | { ok: false; error: unknown };
  try {
    result = { ok: true, value: read() };
  } catch (error) {
    result = { ok: false, error };
  }
  try {
    close();
  } catch (cleanup) {
    if (!result.ok)
      throw new AggregateError([result.error, cleanup], 'windows_service_observer_cleanup_unknown');
    throw cleanup;
  }
  if (!result.ok) throw result.error;
  return result.value;
}

/** Probe only an authorized live Job member; raw command lines never leave the Win32 helper. */
export function createWindowsNativeServiceObserver() {
  if (process.platform !== 'win32' || process.arch !== 'x64')
    throw Error('windows_service_observer_platform_required');
  const { dlopen, ptr, toArrayBuffer } = require('bun:ffi') as typeof import('bun:ffi');
  const kernel = dlopen('kernel32.dll', {
    OpenProcess: { args: ['u32', 'bool', 'u32'], returns: 'u64' },
    GetProcessId: { args: ['u64'], returns: 'u32' },
    GetProcessTimes: { args: ['u64', 'ptr', 'ptr', 'ptr', 'ptr'], returns: 'bool' },
    WaitForSingleObject: { args: ['u64', 'u32'], returns: 'u32' },
    CloseHandle: { args: ['u64'], returns: 'bool' },
    LocalFree: { args: ['ptr'], returns: 'ptr' },
    lstrlenW: { args: ['ptr'], returns: 'i32' },
  });
  const nt = dlopen('ntdll.dll', {
    NtQueryInformationProcess: {
      args: ['u64', 'u32', 'ptr', 'u32', 'ptr'],
      returns: 'i32',
    },
  });
  const shell = dlopen('shell32.dll', {
    CommandLineToArgvW: { args: ['ptr', 'ptr'], returns: 'ptr' },
  });
  const samePath = (left: string, right: string) =>
    win32.normalize(left).toLowerCase() === win32.normalize(right).toLowerCase();
  let closed = false;
  return {
    matches(member: WindowsOwnedJobMember, expectedEntry: string): boolean {
      if (closed || !win32.isAbsolute(expectedEntry))
        throw Error('windows_service_observer_invalid');
      if (member.inspect() !== 'alive') return false;
      const k = kernel.symbols;
      const processHandle = k.OpenProcess(0x101000, false, member.pid);
      if (!processHandle) return false;
      return withRelease(
        () => {
          const times = new BigUint64Array(4);
          const identitiesMatch = () =>
            member.inspect() === 'alive' &&
            k.GetProcessId(processHandle) === member.pid &&
            k.WaitForSingleObject(processHandle, 0) === 258 &&
            k.GetProcessTimes(
              processHandle,
              ptr(times, 0),
              ptr(times, 8),
              ptr(times, 16),
              ptr(times, 24),
            ) &&
            times[0]!.toString() === member.creationTime;
          if (!identitiesMatch()) return false;
          const bytes = Buffer.alloc(65552),
            used = new Uint32Array(1);
          const start = ptr(bytes);
          const status = nt.symbols.NtQueryInformationProcess(
            processHandle,
            60, // ProcessCommandLineInformation, read-only and copied to our own buffer.
            start,
            bytes.length,
            ptr(used),
          );
          if (status !== 0) {
            if (!identitiesMatch()) return false;
            throw Error('windows_service_observer_command_unavailable');
          }
          const length = bytes.readUInt16LE(0),
            capacity = bytes.readUInt16LE(2),
            offset = Number(bytes.readBigUInt64LE(8) - BigInt(start));
          if (
            used[0]! > bytes.length ||
            !Number.isInteger(offset) ||
            offset < 16 ||
            length === 0 ||
            length % 2 !== 0 ||
            capacity < length ||
            offset + length > used[0]!
          )
            throw Error('windows_service_observer_command_invalid');
          const input = Buffer.alloc(length + 2),
            argc = new Int32Array(1);
          bytes.copy(input, 0, offset, offset + length);
          const argcPointer = ptr(argc);
          const args = shell.symbols.CommandLineToArgvW(ptr(input), argcPointer);
          if (!args) throw Error('windows_service_observer_arguments_unavailable');
          return withRelease(
            () => {
              if (argc[0] !== 2) return false;
              const argv = new DataView(toArrayBuffer(args, 0, 16));
              const read = (index: number) => {
                const address = Number(argv.getBigUint64(index * 8, true)) as typeof args;
                const size = k.lstrlenW(address);
                if (size < 1 || size > 32767)
                  throw Error('windows_service_observer_arguments_invalid');
                return Buffer.from(toArrayBuffer(address, 0, size * 2)).toString('utf16le');
              };
              return (
                samePath(read(0), member.executablePath) &&
                samePath(read(1), expectedEntry) &&
                identitiesMatch()
              );
            },
            () => {
              if (k.LocalFree(args))
                throw Error('windows_service_observer_arguments_close_unknown');
            },
          );
        },
        () => {
          if (!k.CloseHandle(processHandle))
            throw Error('windows_service_observer_process_close_unknown');
        },
      );
    },
    close() {
      if (closed) return;
      closed = true;
      shell.close();
      nt.close();
      kernel.close();
    },
  };
}
