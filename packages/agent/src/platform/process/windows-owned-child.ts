import { randomUUID } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { win32 } from 'node:path';
import { dlopen, ptr as nativePtr, ptr, toArrayBuffer } from '../native-ffi';

export interface WindowsOwnedChildEvidence {
  readonly version: 1;
  readonly coverage: 'windows-job-members';
  readonly root: {
    readonly pid: number;
    readonly creationTime: string;
    readonly exitCode: number | null;
    readonly waitConfirmed: boolean;
  };
  readonly job: {
    readonly activeProcesses: number | null;
    readonly treeStopped: boolean;
    readonly terminationRequested: boolean;
  };
  readonly closed: boolean;
  readonly closeUnknown: boolean;
}
export interface WindowsOwnedJobMember {
  readonly pid: number;
  readonly parentPid: number;
  readonly creationTime: string;
  readonly executablePath: string;
  inspect(): 'alive' | 'dead' | 'uncertain';
  close(): void;
}
export interface WindowsOwnedChildUsage {
  readonly cpuMs: number | null;
  readonly peakCommittedBytes: number | null;
  readonly totalProcesses: number | null;
}
export interface WindowsOwnedChild {
  readonly pid: number;
  readonly rootCreationTime: string;
  readonly stdout: AsyncIterable<Uint8Array>;
  readonly stderr: AsyncIterable<Uint8Array>;
  readonly exited: Promise<number>;
  /** Only a standby process may be claimed. Check the retained HANDLE, never a recycled PID. */
  claimStandby?(): boolean;
  writeStdin(bytes: Uint8Array): Promise<void>;
  endStdin(): Promise<void>;
  stop(options: { graceMs: number }): Promise<WindowsOwnedChildEvidence>;
  close(): Promise<void>;
  readEvidence(): WindowsOwnedChildEvidence;
  readResourceUsage(): WindowsOwnedChildUsage | undefined;
  retainMembers(): readonly WindowsOwnedJobMember[];
}
/** A failed start may already own native resources; consumers must await cleanup before exiting. */
export class WindowsOwnedChildStartError extends Error {
  readonly code = 'windows_owned_child_start_failed';
  readonly cleanup: Promise<void>;
  constructor(cause: unknown, cleanup: Promise<void>) {
    super('windows_owned_child_start_failed', { cause });
    this.cleanup = cleanup;
  }
}

export interface WindowsOwnedProcessObservation {
  readonly pid: number;
  readonly creationTime: string | undefined;
  verify(): boolean;
  inspect(): 'alive' | 'dead' | 'uncertain';
  close(): void;
}

const INVALID = 0xffffffffffffffffn;
const CREATE_NO_WINDOW = 0x08000000;
const retained = new Set<object>();
const borrowedMemory = new Set<object>();
const delay = () => new Promise<void>((resolve) => setTimeout(resolve, 5));
const wide = (value: string) => Buffer.from(`${value}\0`, 'utf16le');
const validPid = (pid: number) => Number.isSafeInteger(pid) && pid > 0 && pid <= 0xffffffff;
function failure(operation: string, win32Error?: number) {
  return Object.assign(Error(`windows_owned_child_${operation}`), {
    code: `windows_owned_child_${operation}`,
    ...(win32Error === undefined ? {} : { win32Error }),
  });
}
function native() {
  if (process.platform !== 'win32' || process.arch !== 'x64') throw failure('unsupported');
  // Fixed KnownDLL, lazy on import; no caller-provided DLL or native HANDLE.

  const kernel = dlopen('kernel32.dll', {
    CreateJobObjectW: { args: ['ptr', 'ptr'], returns: 'u64' },
    SetInformationJobObject: { args: ['u64', 'u32', 'ptr', 'u32'], returns: 'bool' },
    QueryInformationJobObject: { args: ['u64', 'u32', 'ptr', 'u32', 'ptr'], returns: 'bool' },
    AssignProcessToJobObject: { args: ['u64', 'u64'], returns: 'bool' },
    TerminateJobObject: { args: ['u64', 'u32'], returns: 'bool' },
    CreateProcessW: {
      args: ['ptr', 'ptr', 'ptr', 'ptr', 'bool', 'u32', 'ptr', 'ptr', 'ptr', 'ptr'],
      returns: 'bool',
    },
    GetShortPathNameW: { args: ['ptr', 'ptr', 'u32'], returns: 'u32' },
    InitializeProcThreadAttributeList: { args: ['ptr', 'u32', 'u32', 'ptr'], returns: 'bool' },
    UpdateProcThreadAttribute: {
      args: ['ptr', 'u32', 'u64', 'ptr', 'u64', 'ptr', 'ptr'],
      returns: 'bool',
    },
    DeleteProcThreadAttributeList: { args: ['ptr'], returns: 'void' },
    ResumeThread: { args: ['u64'], returns: 'u32' },
    WaitForSingleObject: { args: ['u64', 'u32'], returns: 'u32' },
    GetExitCodeProcess: { args: ['u64', 'ptr'], returns: 'bool' },
    GetProcessId: { args: ['u64'], returns: 'u32' },
    GetProcessTimes: { args: ['u64', 'ptr', 'ptr', 'ptr', 'ptr'], returns: 'bool' },
    OpenProcess: { args: ['u32', 'bool', 'u32'], returns: 'u64' },
    CreateToolhelp32Snapshot: { args: ['u32', 'u32'], returns: 'u64' },
    Process32FirstW: { args: ['u64', 'ptr'], returns: 'bool' },
    Process32NextW: { args: ['u64', 'ptr'], returns: 'bool' },
    IsProcessInJob: { args: ['u64', 'u64', 'ptr'], returns: 'bool' },
    QueryFullProcessImageNameW: { args: ['u64', 'u32', 'ptr', 'ptr'], returns: 'bool' },
    TerminateProcess: { args: ['u64', 'u32'], returns: 'bool' },
    CloseHandle: { args: ['u64'], returns: 'bool' },
    GetLastError: { args: [], returns: 'u32' },
    CreatePipe: { args: ['ptr', 'ptr', 'ptr', 'u32'], returns: 'bool' },
    SetHandleInformation: { args: ['u64', 'u32', 'u32'], returns: 'bool' },
    PeekNamedPipe: { args: ['u64', 'ptr', 'u32', 'ptr', 'ptr', 'ptr'], returns: 'bool' },
    ReadFile: { args: ['u64', 'ptr', 'u32', 'ptr', 'ptr'], returns: 'bool' },
    WriteFile: { args: ['u64', 'ptr', 'u32', 'ptr', 'ptr'], returns: 'bool' },
    CreateNamedPipeW: {
      args: ['ptr', 'u32', 'u32', 'u32', 'u32', 'u32', 'u32', 'ptr'],
      returns: 'u64',
    },
    ConnectNamedPipe: { args: ['u64', 'ptr'], returns: 'bool' },
    CreateFileW: { args: ['ptr', 'u32', 'u32', 'ptr', 'u32', 'u32', 'u64'], returns: 'u64' },
    CreateEventW: { args: ['ptr', 'bool', 'bool', 'ptr'], returns: 'u64' },
    GetOverlappedResult: { args: ['u64', 'ptr', 'ptr', 'bool'], returns: 'bool' },
    CancelIoEx: { args: ['u64', 'ptr'], returns: 'bool' },
    GetCurrentProcess: { args: [], returns: 'u64' },
    LocalFree: { args: ['u64'], returns: 'u64' },
  });
  const raw = kernel.symbols;
  // Bun's u64 fast path may return a number when exactly representable.
  const api = {
    ...raw,
    CreateJobObjectW: (...args: Parameters<typeof raw.CreateJobObjectW>) =>
      BigInt(raw.CreateJobObjectW(...args)),
    OpenProcess: (...args: Parameters<typeof raw.OpenProcess>) => BigInt(raw.OpenProcess(...args)),
    CreateToolhelp32Snapshot: (...args: Parameters<typeof raw.CreateToolhelp32Snapshot>) =>
      BigInt(raw.CreateToolhelp32Snapshot(...args)),
    CreateNamedPipeW: (...args: Parameters<typeof raw.CreateNamedPipeW>) =>
      BigInt(raw.CreateNamedPipeW(...args)),
    CreateFileW: (...args: Parameters<typeof raw.CreateFileW>) => BigInt(raw.CreateFileW(...args)),
    CreateEventW: (...args: Parameters<typeof raw.CreateEventW>) =>
      BigInt(raw.CreateEventW(...args)),
    GetCurrentProcess: () => BigInt(raw.GetCurrentProcess()),
    LocalFree: (...args: Parameters<typeof raw.LocalFree>) => BigInt(raw.LocalFree(...args)),
  };
  return { api, ptr, toArrayBuffer, kernel };
}
type Native = ReturnType<typeof native>;
function creation(system: Native, handle: bigint, pid: number): string {
  const start = new BigUint64Array(1),
    exit = new BigUint64Array(1),
    kernel = new BigUint64Array(1),
    user = new BigUint64Array(1);
  const { api, ptr } = system;
  const borrowed = [start, exit, kernel, user];
  borrowedMemory.add(borrowed);
  try {
    if (
      api.GetProcessId(handle) !== pid ||
      !api.GetProcessTimes(handle, ptr(start), ptr(exit), ptr(kernel), ptr(user)) ||
      start[0] === 0n
    )
      throw failure('identity_unknown', api.GetLastError());
    return start[0]!.toString();
  } finally {
    borrowedMemory.delete(borrowed);
  }
}

/** Read-only original process object; OpenProcess failure is never absence. */
export function retainWindowsOwnedProcessObservation(pid: number): WindowsOwnedProcessObservation {
  if (!validPid(pid)) throw failure('invalid_pid');
  const system = native(),
    { api } = system;
  const handle = api.OpenProcess(0x101000, false, pid);
  let closed = false,
    born: string | undefined;
  const owner = { system, handle, keeper: handle === 0n ? undefined : setInterval(() => {}, 1000) };
  if (handle !== 0n) {
    retained.add(owner);
    try {
      born = creation(system, handle, pid);
    } catch {
      /* Explicit unknown. */
    }
  }
  const inspect = (): 'alive' | 'dead' | 'uncertain' => {
    if (closed || handle === 0n || born === undefined) return 'uncertain';
    try {
      if (creation(system, handle, pid) !== born) return 'uncertain';
      const wait = api.WaitForSingleObject(handle, 0);
      return wait === 0 ? 'dead' : wait === 258 ? 'alive' : 'uncertain';
    } catch {
      return 'uncertain';
    }
  };
  return Object.freeze({
    pid,
    creationTime: born,
    inspect,
    verify: () => inspect() === 'alive',
    close() {
      if (closed) return;
      if (handle !== 0n && !api.CloseHandle(handle))
        throw failure('close_unknown', api.GetLastError());
      closed = true;
      system.kernel.close();
      if (owner.keeper) clearInterval(owner.keeper);
      retained.delete(owner);
    },
  });
}

function quote(value: string): string {
  // CommandLineToArgv/CRT backslash-before-quote rule, including trailing slashes.
  return `"${value.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/g, '$1$1')}"`;
}
function securityAttributes(sd = 0n, inherit = false): Buffer {
  const value = Buffer.alloc(24);
  value.writeUInt32LE(24, 0);
  value.writeBigUInt64LE(sd, 8);
  value.writeUInt32LE(inherit ? 1 : 0, 16);
  return value;
}

/** Owns only a fresh Job's members, not external broker launches or a filesystem sandbox. */
export function startWindowsOwnedChild(input: {
  executable: string;
  argv: readonly string[];
  cwd: string;
  env: Readonly<Record<string, string>>;
  stdin: 'pipe' | 'ignore';
  standby?: true;
  /** Optional limits for a trusted, fixed one-shot helper. Ordinary consumers keep their limits. */
  maxMemoryBytes?: number;
  maxProcesses?: number;
  /** A recoverable mutation needs an OS-owned Job even if the launcher dies during CreateProcess. */
  atomicJobAssignment?: true;
}): WindowsOwnedChild {
  const absolute = (path: string) =>
    win32.isAbsolute(path) && (/^[A-Za-z]:[\\/]/.test(path) || /^\\\\[^\\]+\\[^\\]+\\/.test(path));
  if (
    !absolute(input.executable) ||
    !absolute(input.cwd) ||
    input.argv.length > 256 ||
    !['pipe', 'ignore'].includes(input.stdin) ||
    (input.atomicJobAssignment !== undefined && input.atomicJobAssignment !== true) ||
    (input.maxMemoryBytes !== undefined &&
      (!Number.isSafeInteger(input.maxMemoryBytes) || input.maxMemoryBytes < 64 * 1024 * 1024)) ||
    (input.maxProcesses !== undefined &&
      (!Number.isSafeInteger(input.maxProcesses) ||
        input.maxProcesses < 1 ||
        input.maxProcesses > 256)) ||
    [input.executable, input.cwd, ...input.argv].some((value) => value.includes('\0')) ||
    Object.entries(input.env).length > 256 ||
    Object.entries(input.env).some(
      ([key, value]) =>
        !key ||
        key.includes('=') ||
        key.includes('\0') ||
        typeof value !== 'string' ||
        value.includes('\0'),
    )
  )
    throw failure('invalid_start');
  const command = wide([input.executable, ...input.argv].map(quote).join(' '));
  if (command.length > 65534) throw failure('invalid_start');
  const keys = Object.keys(input.env).sort((a, b) => {
    const left = a.toUpperCase(),
      right = b.toUpperCase();
    return left < right ? -1 : left > right ? 1 : 0;
  });
  if (new Set(keys.map((key) => key.toUpperCase())).size !== keys.length)
    throw failure('invalid_env');
  const environment = Buffer.from(
    `${keys.map((key) => `${key}=${input.env[key]}`).join('\0')}\0\0`,
    'utf16le',
  );
  if (environment.length > 1024 * 1024) throw failure('invalid_env');
  const system = native(),
    { api, ptr } = system;
  const handles = new Set<bigint>();
  const owner = {
    system,
    handles,
    pending: new Set<PendingWrite>(),
    memory: [] as unknown[],
    local: new Set<bigint>(),
    libraries: [] as { close(): void }[],
    keeper: setInterval(() => {}, 1000),
  };
  retained.add(owner);
  let job = 0n,
    processHandle = 0n,
    thread = 0n,
    stdinHandle = 0n;
  let pid = 0,
    born = '',
    exitCode: number | null = null,
    waited = false;
  let active: number | null = null,
    stopped = false,
    terminationRequested = false,
    closed = false,
    closeUnknown = false;
  let admissionClosed = false,
    stopping = false,
    outputsClosed = false,
    queuedBytes = 0;
  let stopPromise: Promise<WindowsOwnedChildEvidence> | undefined;
  let closePromise: Promise<void> | undefined;
  let writeQueue = Promise.resolve();
  type PendingWrite = {
    handle: bigint;
    event: bigint;
    overlap: Buffer;
    bytes: Buffer;
    cancelled: boolean;
  };
  const check = (operation: string, success: boolean) => {
    if (!success) throw failure(operation, api.GetLastError());
  };
  const take = (operation: string, handle: bigint) => {
    if (handle === 0n || handle === INVALID) throw failure(operation, api.GetLastError());
    handles.add(handle);
    return handle;
  };
  const releaseNativeMemory = () => {
    for (const address of owner.local) {
      if (api.LocalFree(address) !== 0n)
        throw failure('security_close_unknown', api.GetLastError());
      owner.local.delete(address);
    }
    for (const library of owner.libraries) library.close();
    owner.libraries.length = 0;
  };
  const closeHandle = (handle: bigint) => {
    if (!handles.has(handle)) return;
    try {
      if (!api.CloseHandle(handle)) throw failure('close_unknown', api.GetLastError());
      handles.delete(handle);
    } catch (error) {
      closeUnknown = true;
      throw error;
    }
  };
  const snapshot = (): WindowsOwnedChildEvidence =>
    Object.freeze({
      version: 1,
      coverage: 'windows-job-members',
      root: Object.freeze({ pid, creationTime: born, exitCode, waitConfirmed: waited }),
      job: Object.freeze({ activeProcesses: active, treeStopped: stopped, terminationRequested }),
      closed,
      closeUnknown,
    });
  const rootExit = () => {
    if (waited) return true;
    const wait = api.WaitForSingleObject(processHandle, 0);
    if (wait === 258) return false;
    if (wait !== 0) throw failure('wait_unknown', api.GetLastError());
    const code = new Uint32Array(1);
    check('exit_unknown', api.GetExitCodeProcess(processHandle, ptr(code)));
    exitCode = code[0]!;
    waited = true;
    return true;
  };
  const jobEmpty = () => {
    const accounting = Buffer.alloc(48);
    check('job_query_unknown', api.QueryInformationJobObject(job, 1, ptr(accounting), 48, null));
    active = accounting.readUInt32LE(40);
    return active === 0;
  };
  const cancelWrites = () => {
    for (const pending of owner.pending) {
      if (pending.cancelled) continue;
      if (!api.CancelIoEx(pending.handle, ptr(pending.overlap)) && api.GetLastError() !== 1168)
        throw failure('io_cancel_unknown', api.GetLastError());
      pending.cancelled = true;
    }
  };
  const stop = (options: { graceMs: number }): Promise<WindowsOwnedChildEvidence> => {
    if (!Number.isSafeInteger(options.graceMs) || options.graceMs < 0 || options.graceMs > 30000)
      return Promise.reject(failure('invalid_grace'));
    admissionClosed = true;
    stopping = true;
    if (stopPromise) return stopPromise;
    stopPromise = (async () => {
      cancelWrites();
      // Windows has no safe generic per-process SIGTERM. Grace permits natural exit;
      // force targets only this retained Job, never a console broadcast or numeric PID.
      const grace = Date.now() + options.graceMs;
      while (Date.now() < grace && !rootExit()) await delay();
      if (!jobEmpty()) {
        terminationRequested = true;
        check('terminate_unknown', api.TerminateJobObject(job, 1));
      }
      const deadline = Date.now() + 5000;
      while (!rootExit() || !jobEmpty()) {
        if (Date.now() >= deadline) throw failure('stop_unknown');
        await delay();
      }
      stopped = true;
      return snapshot();
    })();
    void stopPromise.catch(() => {
      closeUnknown = true;
      stopPromise = undefined;
    });
    return stopPromise;
  };
  const settleWrites = async () => {
    const deadline = Date.now() + 1000;
    while (owner.pending.size) {
      for (const pending of owner.pending) {
        const count = new Uint32Array(1);
        const complete = api.GetOverlappedResult(
          pending.handle,
          ptr(pending.overlap),
          ptr(count),
          false,
        );
        if (!complete && api.GetLastError() !== 995) continue;
        owner.pending.delete(pending);
        closeHandle(pending.event);
      }
      if (owner.pending.size) {
        if (Date.now() >= deadline) throw failure('io_close_unknown');
        await delay();
      }
    }
  };
  // Enumeration grants only observation of original objects in this retained Job.
  // No numeric PID stop operation is exposed, and partial acquisitions stay owned.
  const retainMembers = (): readonly WindowsOwnedJobMember[] => {
    if (admissionClosed || closed || closeUnknown) throw failure('members_unknown');
    const borrow = <T>(memory: unknown[], call: () => T): T => {
      owner.memory.push(...memory);
      try {
        return call();
      } finally {
        for (const value of memory) {
          const index = owner.memory.indexOf(value);
          if (index !== -1) owner.memory.splice(index, 1);
        }
      }
    };
    let ids: number[] | undefined;
    for (let capacity = 128; capacity <= 16384; capacity *= 2) {
      const list = Buffer.alloc(8 + capacity * 8),
        length = new Uint32Array(1);
      const success = borrow([list, length], () =>
        api.QueryInformationJobObject(job, 3, ptr(list), list.length, ptr(length)),
      );
      const assigned = list.readUInt32LE(0),
        count = list.readUInt32LE(4);
      if (!success) {
        if (api.GetLastError() === 234) continue;
        throw failure('members_unknown', api.GetLastError());
      }
      if (
        assigned !== count ||
        count > capacity ||
        length[0]! < 8 + count * 8 ||
        length[0]! > list.length
      )
        throw failure('members_unknown');
      ids = [];
      for (let index = 0; index < count; index++) {
        const value = list.readBigUInt64LE(8 + index * 8);
        if (value > 0xffffffffn || !validPid(Number(value)) || ids.includes(Number(value)))
          throw failure('members_unknown');
        ids.push(Number(value));
      }
      break;
    }
    if (!ids) throw failure('members_unknown');
    const members: WindowsOwnedJobMember[] = [];
    for (const memberPid of ids) {
      const handle = take('member_open_unknown', api.OpenProcess(0x101000, false, memberPid));
      const start = new BigUint64Array(1),
        exit = new BigUint64Array(1),
        kernel = new BigUint64Array(1),
        user = new BigUint64Array(1),
        inJob = new Int32Array(1),
        image = new Uint16Array(32768),
        size = new Uint32Array([32768]);
      const memberBirth = borrow([start, exit, kernel, user, inJob, image, size], () => {
        check('member_identity_unknown', api.GetProcessId(handle) === memberPid);
        check(
          'member_identity_unknown',
          api.GetProcessTimes(handle, ptr(start), ptr(exit), ptr(kernel), ptr(user)),
        );
        check('member_membership_unknown', api.IsProcessInJob(handle, job, ptr(inJob)));
        check('member_membership_unknown', inJob[0] === 1 && start[0] !== 0n);
        check(
          'member_image_unknown',
          api.QueryFullProcessImageNameW(handle, 0, ptr(image), ptr(size)),
        );
        return start[0]!.toString();
      });
      // Toolhelp PPID is only a locator within the already-authorized Job.
      // Hold the original process alive across this snapshot, excluding PID reuse.
      if (api.WaitForSingleObject(handle, 0) !== 258) throw failure('member_parent_unknown');
      const processSnapshot = take('member_snapshot_unknown', api.CreateToolhelp32Snapshot(2, 0));
      let parentPid: number | undefined;
      let snapshotFailure: unknown;
      try {
        const entry = Buffer.alloc(568);
        entry.writeUInt32LE(568, 0);
        borrow([entry], () => {
          let more = api.Process32FirstW(processSnapshot, ptr(entry));
          for (let count = 0; more; count++) {
            if (count >= 131072) throw failure('member_snapshot_unknown');
            if (entry.readUInt32LE(8) === memberPid) {
              if (parentPid !== undefined) throw failure('member_parent_unknown');
              parentPid = entry.readUInt32LE(32);
            }
            more = api.Process32NextW(processSnapshot, ptr(entry));
          }
          if (api.GetLastError() !== 18)
            throw failure('member_snapshot_unknown', api.GetLastError());
        });
        if (
          parentPid === undefined ||
          api.WaitForSingleObject(handle, 0) !== 258 ||
          creation(system, handle, memberPid) !== memberBirth
        )
          throw failure('member_parent_unknown');
      } catch (error) {
        snapshotFailure = error;
      }
      try {
        closeHandle(processSnapshot);
      } catch (error) {
        if (snapshotFailure !== undefined)
          throw new AggregateError(
            [snapshotFailure, error],
            'windows_owned_child_member_snapshot_close_unknown',
            { cause: snapshotFailure },
          );
        throw error;
      }
      if (snapshotFailure !== undefined) throw snapshotFailure;
      if (!size[0] || size[0] >= image.length) throw failure('member_image_unknown');
      const executablePath = Buffer.from(image.buffer, 0, size[0] * 2).toString('utf16le');
      if (!win32.isAbsolute(executablePath) || executablePath.includes('\0'))
        throw failure('member_image_unknown');
      let memberClosed = false;
      const member: WindowsOwnedJobMember = Object.freeze({
        pid: memberPid,
        parentPid: parentPid!,
        creationTime: memberBirth,
        executablePath,
        inspect() {
          if (closed || closeUnknown || memberClosed || !handles.has(handle)) return 'uncertain';
          try {
            if (creation(system, handle, memberPid) !== memberBirth) return 'uncertain';
            const wait = api.WaitForSingleObject(handle, 0);
            return wait === 0 ? 'dead' : wait === 258 ? 'alive' : 'uncertain';
          } catch {
            return 'uncertain';
          }
        },
        close() {
          if (memberClosed || closed || !handles.has(handle)) {
            memberClosed = true;
            return;
          }
          closeHandle(handle);
          memberClosed = true;
        },
      });
      members.push(member);
    }
    return Object.freeze(members);
  };
  const close = (): Promise<void> => {
    admissionClosed = true;
    if (closed) return Promise.resolve();
    if (closePromise) return closePromise;
    closePromise = (async () => {
      await stop({ graceMs: 0 });
      cancelWrites();
      await writeQueue;
      await settleWrites();
      outputsClosed = true;
      releaseNativeMemory();
      // Never release Job or root identity while any original I/O HANDLE is unknown.
      for (const handle of [...handles])
        if (handle !== job && handle !== processHandle && handle !== thread) closeHandle(handle);
      closeHandle(thread);
      closeHandle(processHandle);
      closeHandle(job);
      system.kernel.close();
      closed = true;
      closeUnknown = false;
      clearInterval(owner.keeper);
      retained.delete(owner);
    })();
    void closePromise.catch(() => {
      closeUnknown = true;
      closePromise = undefined;
    });
    return closePromise;
  };
  const output = (handle: bigint): AsyncIterable<Uint8Array> => {
    let consumed = false;
    return {
      async *[Symbol.asyncIterator]() {
        if (consumed) throw failure('output_consumer_conflict');
        consumed = true;
        while (!outputsClosed) {
          const available = new Uint32Array(1);
          if (!api.PeekNamedPipe(handle, null, 0, null, ptr(available), null)) {
            if ([109, 232].includes(api.GetLastError())) return;
            throw failure('output_unknown', api.GetLastError());
          }
          if (!available[0]) {
            await delay();
            continue;
          }
          const bytes = Buffer.alloc(Math.min(available[0]!, 32768)),
            read = new Uint32Array(1);
          check('output_unknown', api.ReadFile(handle, ptr(bytes), bytes.length, ptr(read), null));
          if (!read[0] || read[0] > bytes.length) throw failure('output_unknown');
          yield bytes.subarray(0, read[0]);
        }
      },
    };
  };
  const write = async (bytes: Buffer) => {
    for (let offset = 0; offset < bytes.length; ) {
      if (stopping || !handles.has(stdinHandle)) throw failure('stdin_closed');
      const chunk = bytes.subarray(offset, offset + 32768);
      const event = take('io_event', api.CreateEventW(null, true, false, null));
      const overlap = Buffer.alloc(32);
      overlap.writeBigUInt64LE(event, 24);
      const pending: PendingWrite = {
        handle: stdinHandle,
        event,
        overlap,
        bytes: chunk,
        cancelled: false,
      };
      owner.pending.add(pending);
      const count = new Uint32Array(1);
      let complete = false;
      try {
        const ok = api.WriteFile(stdinHandle, ptr(chunk), chunk.length, ptr(count), ptr(overlap));
        if (!ok && api.GetLastError() !== 997) {
          complete = true;
          throw failure('stdin_write', api.GetLastError());
        }
        const deadline = Date.now() + 5000;
        let cancelling = false,
          cancelDeadline = 0;
        while (!api.GetOverlappedResult(stdinHandle, ptr(overlap), ptr(count), false)) {
          const error = api.GetLastError();
          if (error !== 996) {
            complete = error === 995;
            throw failure('stdin_write', error);
          }
          if (!cancelling && (stopping || Date.now() >= deadline)) {
            check(
              'io_cancel_unknown',
              api.CancelIoEx(stdinHandle, ptr(overlap)) || api.GetLastError() === 1168,
            );
            pending.cancelled = true;
            cancelling = true;
            cancelDeadline = Date.now() + 1000;
          }
          if (cancelling && Date.now() >= cancelDeadline) throw failure('io_completion_unknown');
          await delay();
        }
        complete = true;
        if (count[0] === 0 || count[0]! > chunk.length) throw failure('stdin_write');
        offset += count[0]!;
      } finally {
        // Pending buffers/event stay strongly owned until real completion, including cancellation.
        if (complete) {
          owner.pending.delete(pending);
          closeHandle(event);
        }
      }
    }
  };
  let stdoutHandle = 0n,
    stderrHandle = 0n;
  let attribute: Buffer | undefined,
    attributeReady = false;
  try {
    job = take('job_create', api.CreateJobObjectW(null, null));
    const limits = Buffer.alloc(144);
    limits.writeUInt32LE(0x2000, 16); // KILL_ON_JOB_CLOSE only.
    if (input.maxMemoryBytes !== undefined) {
      limits.writeUInt32LE(limits.readUInt32LE(16) | 0x200, 16); // JOB_MEMORY
      limits.writeBigUInt64LE(BigInt(input.maxMemoryBytes), 120);
    }
    if (input.maxProcesses !== undefined) {
      limits.writeUInt32LE(limits.readUInt32LE(16) | 8, 16); // ACTIVE_PROCESS
      limits.writeUInt32LE(input.maxProcesses, 40);
    }
    check('job_configure', api.SetInformationJobObject(job, 9, ptr(limits), limits.length));
    const sa = securityAttributes(0n, true);
    const makeOutput = () => {
      const read = new BigUint64Array(1),
        write = new BigUint64Array(1);
      check('pipe_create', api.CreatePipe(ptr(read), ptr(write), ptr(sa), 0));
      const reader = take('pipe_create', read[0]!),
        writer = take('pipe_create', write[0]!);
      check('pipe_inherit', api.SetHandleInformation(reader, 1, 0));
      return { reader, writer };
    };
    const out = makeOutput(),
      err = makeOutput();
    stdoutHandle = out.reader;
    stderrHandle = err.reader;
    let childStdin: bigint;
    if (input.stdin === 'ignore') {
      const nullDevice = wide('NUL');
      owner.memory.push(nullDevice);
      childStdin = take(
        'null_open',
        api.CreateFileW(ptr(nullDevice), 0x80000000, 3, ptr(sa), 3, 0, 0n),
      );
    } else {
      // A private first-instance named pipe is needed: anonymous WriteFile cannot be overlapped.

      const adv = dlopen('advapi32.dll', {
        OpenProcessToken: { args: ['u64', 'u32', 'ptr'], returns: 'bool' },
        GetTokenInformation: { args: ['u64', 'u32', 'ptr', 'u32', 'ptr'], returns: 'bool' },
        ConvertSidToStringSidW: { args: ['ptr', 'ptr'], returns: 'bool' },
        ConvertStringSecurityDescriptorToSecurityDescriptorW: {
          args: ['ptr', 'u32', 'ptr', 'ptr'],
          returns: 'bool',
        },
      });
      owner.memory.push(adv);
      owner.libraries.push(adv);
      const token = new BigUint64Array(1),
        size = new Uint32Array(1);
      check(
        'token_open',
        adv.symbols.OpenProcessToken(api.GetCurrentProcess(), 8, nativePtr(token)),
      );
      take('token_open', token[0]!);
      adv.symbols.GetTokenInformation(token[0]!, 1, null, 0, nativePtr(size));
      if (!size[0] || size[0] > 16384) throw failure('token_unknown');
      const user = Buffer.alloc(size[0]!);
      owner.memory.push(user);
      check(
        'token_read',
        adv.symbols.GetTokenInformation(
          token[0]!,
          1,
          nativePtr(user),
          user.length,
          nativePtr(size),
        ),
      );
      const sid = new BigUint64Array(1),
        sd = new BigUint64Array(1);
      check(
        'sid_read',
        adv.symbols.ConvertSidToStringSidW(
          Number(user.readBigUInt64LE(0)) as import('../native-ffi').Pointer,
          nativePtr(sid),
        ),
      );
      owner.memory.push(sid, sd);
      owner.local.add(sid[0]!);
      let text = '';
      for (let index = 0; index < 184; index++) {
        const char = new DataView(
          system.toArrayBuffer(Number(sid[0]!) as import('../native-ffi').Pointer, index * 2, 2),
        ).getUint16(0, true);
        if (!char) break;
        text += String.fromCharCode(char);
      }
      if (!/^S-1-(?:\d+-)*\d+$/.test(text)) throw failure('sid_unknown');
      const sddl = wide(`O:${text}D:P(A;;FA;;;${text})`);
      owner.memory.push(sddl);
      check(
        'descriptor_create',
        adv.symbols.ConvertStringSecurityDescriptorToSecurityDescriptorW(
          nativePtr(sddl),
          1,
          nativePtr(sd),
          null,
        ),
      );
      owner.local.add(sd[0]!);
      const privateSA = securityAttributes(sd[0]!),
        childSA = securityAttributes(sd[0]!, true);
      const name = wide(`\\\\.\\pipe\\kite-owned-stdin-${randomUUID().replaceAll('-', '')}`);
      owner.memory.push(privateSA, childSA, name);
      stdinHandle = take(
        'stdin_create',
        api.CreateNamedPipeW(ptr(name), 0x40080002, 8, 1, 32768, 32768, 0, ptr(privateSA)),
      );
      childStdin = take(
        'stdin_connect',
        api.CreateFileW(ptr(name), 0x80000000, 0, ptr(childSA), 3, 0, 0n),
      );
      const connected = Buffer.alloc(32);
      const connectionEvent = take('io_event', api.CreateEventW(null, true, false, null));
      connected.writeBigUInt64LE(connectionEvent, 24);
      owner.memory.push(connected);
      const connectionOk = api.ConnectNamedPipe(stdinHandle, ptr(connected));
      const connectionError = connectionOk ? 0 : api.GetLastError();
      if (!connectionOk && connectionError !== 535) {
        if (connectionError === 997)
          owner.pending.add({
            handle: stdinHandle,
            event: connectionEvent,
            overlap: connected,
            bytes: Buffer.alloc(0),
            cancelled: false,
          });
        throw failure('stdin_connect', connectionError);
      }
      closeHandle(connectionEvent);
      releaseNativeMemory();
      closeHandle(token[0]!);
      owner.memory.splice(owner.memory.indexOf(adv), 1);
    }
    const inherited = BigUint64Array.from([childStdin, out.writer, err.writer]);
    const jobs = input.atomicJobAssignment ? BigUint64Array.from([job]) : undefined;
    const attributeCount = jobs ? 2 : 1;
    const bytes = new BigUint64Array(1);
    api.InitializeProcThreadAttributeList(null, attributeCount, 0, ptr(bytes));
    if (bytes[0] === 0n || bytes[0]! > 65536n) throw failure('attribute_size');
    attribute = Buffer.alloc(Number(bytes[0]));
    check(
      'attribute_init',
      api.InitializeProcThreadAttributeList(ptr(attribute), attributeCount, 0, ptr(bytes)),
    );
    attributeReady = true;
    check(
      'attribute_handles',
      api.UpdateProcThreadAttribute(ptr(attribute), 0, 0x20002n, ptr(inherited), 24n, null, null),
    );
    if (jobs) {
      check(
        'attribute_job',
        api.UpdateProcThreadAttribute(ptr(attribute), 0, 0x2000dn, ptr(jobs), 8n, null, null),
      );
      owner.memory.push(jobs);
    }
    const startup = Buffer.alloc(112),
      info = Buffer.alloc(24);
    startup.writeUInt32LE(112, 0);
    startup.writeUInt32LE(0x101, 60); // USESTDHANDLES | USESHOWWINDOW; zero wShowWindow = SW_HIDE.
    startup.writeBigUInt64LE(childStdin, 80);
    startup.writeBigUInt64LE(out.writer, 88);
    startup.writeBigUInt64LE(err.writer, 96);
    startup.writeBigUInt64LE(BigInt(ptr(attribute)), 104);
    const executable = wide(input.executable),
      cwd = wide(input.cwd);
    let processDirectory = cwd;
    // The Win32 working-directory parameter has a shorter limit than the filesystem.
    if (input.cwd.length >= 260) {
      const short = Buffer.alloc(260 * 2);
      const length = api.GetShortPathNameW(ptr(cwd), ptr(short), 260);
      if (
        !length ||
        length >= 260 ||
        win32.relative(
          realpathSync.native(input.cwd),
          realpathSync.native(short.toString('utf16le', 0, length * 2)),
        ) !== ''
      )
        throw failure('working_directory_unavailable');
      processDirectory = short;
    }
    owner.memory.push(
      attribute,
      inherited,
      startup,
      info,
      command,
      environment,
      executable,
      processDirectory,
    );
    check(
      'create',
      api.CreateProcessW(
        ptr(executable),
        ptr(command),
        null,
        null,
        true,
        CREATE_NO_WINDOW | 0x80404,
        ptr(environment),
        ptr(processDirectory),
        ptr(startup),
        ptr(info),
      ),
    );
    processHandle = take('create_process', info.readBigUInt64LE(0));
    thread = take('create_thread', info.readBigUInt64LE(8));
    pid = info.readUInt32LE(16);
    if (!validPid(pid)) throw failure('identity_unknown');
    born = creation(system, processHandle, pid);
    if (jobs) {
      const member = new Int32Array(1);
      check('membership_unknown', api.IsProcessInJob(processHandle, job, ptr(member)));
      check('membership_unknown', member[0] === 1);
    } else {
      check('assign', api.AssignProcessToJobObject(job, processHandle));
    }
    closeHandle(childStdin);
    closeHandle(out.writer);
    closeHandle(err.writer);
    if (api.ResumeThread(thread) !== 1) throw failure('resume_unknown', api.GetLastError());
  } catch (error) {
    admissionClosed = true;
    // The suspended process may exist even when assignment failed. Target its original H.
    if (processHandle) api.TerminateProcess(processHandle, 1);
    const cleanup = (async () => {
      if (processHandle) {
        const deadline = Date.now() + 5000;
        while (!rootExit()) {
          if (Date.now() >= deadline) throw failure('start_close_unknown');
          await delay();
        }
      }
      if (job) {
        if (!jobEmpty()) {
          terminationRequested = true;
          check('terminate_unknown', api.TerminateJobObject(job, 1));
        }
        const deadline = Date.now() + 5000;
        while (!jobEmpty()) {
          if (Date.now() >= deadline) throw failure('start_close_unknown');
          await delay();
        }
      }
      cancelWrites();
      await settleWrites();
      releaseNativeMemory();
      for (const handle of [...handles]) if (handle !== job) closeHandle(handle);
      closeHandle(job);
      system.kernel.close();
      clearInterval(owner.keeper);
      retained.delete(owner);
    })();
    void cleanup.catch(() => {
      closeUnknown = true; /* Original owner and keeper remain. */
    });
    throw new WindowsOwnedChildStartError(error, cleanup);
  } finally {
    if (attributeReady) api.DeleteProcThreadAttributeList(ptr(attribute!));
  }
  // Idle Runners block on their first pipe read. Do not poll each idle HANDLE every 5 ms.
  const observeExit = async () => {
    while (!rootExit()) await delay();
    // Natural root exit owns the same descendant stop path as explicit cancellation.
    void stop({ graceMs: 0 }).catch(() => {});
    return exitCode!;
  };
  let watching: Promise<number> | undefined;
  const watch = () => {
    if (!watching) {
      watching = observeExit();
      void watching.catch(() => {
        closeUnknown = true;
      });
    }
    return watching;
  };
  if (!input.standby) watch();
  return Object.freeze({
    pid,
    rootCreationTime: born,
    stdout: output(stdoutHandle),
    stderr: output(stderrHandle),
    get exited() {
      return watch();
    },
    ...(input.standby
      ? {
          claimStandby() {
            if (watching || stopping || closed || closeUnknown || rootExit()) return false;
            watch();
            return true;
          },
        }
      : {}),
    readEvidence: snapshot,
    readResourceUsage() {
      if (closed || closeUnknown) return;
      // x64 JOBOBJECT_BASIC_ACCOUNTING_INFORMATION and JOBOBJECT_EXTENDED_LIMIT_INFORMATION.
      const accounting = Buffer.alloc(48);
      const extended = Buffer.alloc(144);
      const hasAccounting = api.QueryInformationJobObject(
        job,
        1,
        ptr(accounting),
        accounting.length,
        null,
      );
      const hasPeak = api.QueryInformationJobObject(job, 9, ptr(extended), extended.length, null);
      if (!hasAccounting && !hasPeak) return;
      const ticks = accounting.readBigInt64LE(0) + accounting.readBigInt64LE(8);
      const peak = Number(extended.readBigUInt64LE(136));
      return {
        cpuMs: hasAccounting && ticks >= 0n ? Number(ticks / 10000n) : null,
        peakCommittedBytes: hasPeak && peak > 0 && Number.isSafeInteger(peak) ? peak : null,
        totalProcesses: hasAccounting ? accounting.readUInt32LE(36) : null,
      };
    },
    retainMembers,
    stop,
    close,
    writeStdin(bytes: Uint8Array) {
      if (
        admissionClosed ||
        input.stdin !== 'pipe' ||
        !(bytes instanceof Uint8Array) ||
        bytes.length > 1024 * 1024 ||
        queuedBytes + bytes.length > 1024 * 1024
      )
        return Promise.reject(failure('stdin_closed'));
      const owned = Buffer.from(bytes);
      queuedBytes += owned.length;
      const operation = writeQueue
        .then(() => write(owned))
        .finally(() => {
          queuedBytes -= owned.length;
        });
      // Preserve serialization after an ordinary broken-pipe result; pending native I/O stays owned.
      writeQueue = operation.catch(() => {});
      return operation;
    },
    async endStdin() {
      admissionClosed = true;
      await writeQueue;
      await settleWrites();
      if (stdinHandle) closeHandle(stdinHandle);
    },
  });
}
