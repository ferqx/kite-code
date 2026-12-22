/** Diagnostic native observation only; callers supply their already-owned process IDs. */
export interface NativeProcessObservation {
  collector: 'darwin-libproc' | 'unavailable';
  pid: number;
  parentPid: number | null;
  startIdentity: { kind: 'darwin-start-time'; value: string } | null;
  fileDescriptors: number | null;
  unavailable: string[];
}

function validPid(pid: number): void {
  if (!Number.isSafeInteger(pid) || pid < 1 || pid > 2147483647)
    throw Error('native_process_pid_invalid');
}

function unavailable(pid: number, reason: string): NativeProcessObservation {
  return {
    collector: 'unavailable',
    pid,
    parentPid: null,
    startIdentity: null,
    fileDescriptors: null,
    unavailable: [reason],
  };
}

let darwinCollector: ((pid: number) => NativeProcessObservation) | undefined;
function createDarwinCollector() {
  if (process.platform !== 'darwin' || !['arm64', 'x64'].includes(process.arch))
    throw Error('native_process_platform_unsupported');
  // Fixed public libproc ABI. Import of this module itself does not load a native library.
  const { dlopen, ptr } = require('bun:ffi') as typeof import('bun:ffi');
  const api = dlopen('/usr/lib/libproc.dylib', {
    proc_pidinfo: { args: ['i32', 'i32', 'u64', 'ptr', 'i32'], returns: 'i32' },
  });
  const files = new Uint8Array(1024 * 1024);
  const identity = (pid: number) => {
    // Public proc_bsdinfo arm64/x64: pid@12, ppid@16, start sec@120 and microsec@128, sizeof=136.
    const bytes = new Uint8Array(136);
    if (api.symbols.proc_pidinfo(pid, 3, 0, ptr(bytes), bytes.length) !== bytes.length)
      throw Error('native_process_identity_unavailable');
    const view = new DataView(bytes.buffer);
    const seconds = view.getBigUint64(120, true),
      microseconds = view.getBigUint64(128, true);
    if (view.getUint32(12, true) !== pid || seconds === 0n || microseconds >= 1000000n)
      throw Error('native_process_identity_invalid');
    return { value: `${seconds}:${microseconds}`, parentPid: view.getUint32(16, true) };
  };
  return (pid: number): NativeProcessObservation => {
    const before = identity(pid);
    const count = api.symbols.proc_pidinfo(pid, 1, 0, ptr(files), files.length);
    // proc_fdinfo is two 32-bit fields. A full buffer cannot prove that the list was complete.
    if (count <= 0 || count % 8 !== 0 || count >= files.length)
      throw Error('native_process_fds_unavailable');
    const descriptors = new Set<number>(),
      view = new DataView(files.buffer);
    for (let offset = 0; offset < count; offset += 8) {
      const fd = view.getInt32(offset, true);
      if (fd < 0 || descriptors.has(fd)) throw Error('native_process_fds_invalid');
      descriptors.add(fd);
    }
    const after = identity(pid);
    if (before.value !== after.value || before.parentPid !== after.parentPid)
      throw Error('native_process_identity_changed');
    return {
      collector: 'darwin-libproc',
      pid,
      parentPid: before.parentPid,
      startIdentity: { kind: 'darwin-start-time', value: before.value },
      fileDescriptors: descriptors.size,
      unavailable: [],
    };
  };
}

/** Failure is unavailable, never a supported zero or proof that a previously owned process exited. */
export function observeNativeProcess(pid = process.pid): NativeProcessObservation {
  validPid(pid);
  try {
    if (process.platform === 'darwin') {
      darwinCollector ??= createDarwinCollector();
      return darwinCollector(pid);
    }
    return unavailable(pid, 'native_process_platform_unsupported');
  } catch {
    return unavailable(pid, 'native_process_observation_unavailable');
  }
}

export function sameNativeProcess(
  a: NativeProcessObservation,
  b: NativeProcessObservation,
): boolean {
  return (
    a.pid === b.pid &&
    a.startIdentity !== null &&
    b.startIdentity !== null &&
    a.startIdentity.kind === b.startIdentity.kind &&
    a.startIdentity.value === b.startIdentity.value
  );
}

/** Process EventEmitter listeners are introspectable; this is not Bun's stub handle/resource API. */
export function observeProcessListeners(): { listeners: number | null; unavailable: string[] } {
  try {
    const names = process.eventNames();
    if (!Array.isArray(names) || new Set(names).size !== names.length)
      throw Error('process_listener_observation_invalid');
    let total = 0;
    for (const name of names) {
      if (typeof name !== 'string' && typeof name !== 'symbol')
        throw Error('process_listener_observation_invalid');
      const count = process.listenerCount(name);
      if (!Number.isSafeInteger(count) || count < 0 || process.rawListeners(name).length !== count)
        throw Error('process_listener_observation_invalid');
      total += count;
    }
    if (!Number.isSafeInteger(total)) throw Error('process_listener_observation_invalid');
    return { listeners: total, unavailable: [] };
  } catch {
    return { listeners: null, unavailable: ['process_listener_observation_unavailable'] };
  }
}

/** Independent v1 observation. This does not change the persisted NativeProcessObservation. */
export interface NativeProcessResources {
  version: 1 | 2;
  pid: number;
  observedAt: number;
  before: NativeProcessObservation;
  after: NativeProcessObservation;
  rssBytes: number | null;
  fileDescriptors: number | null;
  activeResources: null;
  handles: null;
  unsupported: ['activeResources', 'handles'];
  unavailable: string[];
}
let darwinResources: ReturnType<typeof createDarwinResourceCollector> | undefined;
function createDarwinResourceCollector() {
  const { dlopen, ptr } = require('bun:ffi') as typeof import('bun:ffi');
  const api = dlopen('/usr/lib/libproc.dylib', {
    proc_pidinfo: { args: ['i32', 'i32', 'u64', 'ptr', 'i32'], returns: 'i32' },
  });
  return (pid: number) => {
    // Local SDK sys/proc_info.h: PROC_PIDTASKINFO=4, sizeof=96, resident bytes@8.
    const bytes = new Uint8Array(96);
    if (api.symbols.proc_pidinfo(pid, 4, 0, ptr(bytes), bytes.length) !== bytes.length)
      throw Error('native_process_rss_unavailable');
    const rss = new DataView(bytes.buffer).getBigUint64(8, true);
    if (rss > BigInt(Number.MAX_SAFE_INTEGER)) throw Error('native_process_rss_invalid');
    return Number(rss);
  };
}
/** Only an explicitly already-owned PID; not a tree, VM, handles or heap census. */
export function observeNativeProcessResources(pid: number): NativeProcessResources {
  validPid(pid);
  const before = observeNativeProcess(pid);
  let rssBytes: number | null = null;
  const resourceUnavailable: string[] = [];
  try {
    if (process.platform !== 'darwin' || !['arm64', 'x64'].includes(process.arch))
      throw Error('native_process_rss_platform_unsupported');
    darwinResources ??= createDarwinResourceCollector();
    rssBytes = darwinResources(pid);
  } catch {
    resourceUnavailable.push('native_process_rss_unavailable');
  }
  const after = observeNativeProcess(pid);
  if (
    !sameNativeProcess(before, after) ||
    before.parentPid !== after.parentPid ||
    before.unavailable.length ||
    after.unavailable.length
  ) {
    rssBytes = null;
    resourceUnavailable.push('native_process_resource_identity_unavailable');
  }
  return {
    version: 1,
    pid,
    observedAt: Date.now(),
    before,
    after,
    rssBytes,
    fileDescriptors: resourceUnavailable.length ? null : after.fileDescriptors,
    activeResources: null,
    handles: null,
    unsupported: ['activeResources', 'handles'],
    unavailable: resourceUnavailable,
  };
}
/** An unavailable native query is never an exit proof. No signals are sent. */
export function observeOwnedProcessExit(
  pid: number,
  original: NativeProcessObservation,
): 'absent' | 'reused' | 'alive' | 'unavailable' {
  if (original.pid !== pid || !original.startIdentity) return 'unavailable';
  const after = observeNativeProcess(pid);
  if (after.startIdentity) return sameNativeProcess(original, after) ? 'alive' : 'reused';
  try {
    process.kill(pid, 0);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') return 'absent';
  }
  return 'unavailable';
}
