import { randomUUID } from 'node:crypto';
import {
  closeSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import {
  acquireExistingProcessLock,
  acquireExistingWindowsProcessLock,
  acquireFileLock,
  type FileLock,
  LockBusyError,
} from '../../platform/locks';
import { dlopen, ptr } from '../../platform/native-ffi';
import { defaultWindowsPathSecurity } from '../../platform/windows-path-security';
import type { GitResult } from './git';
import {
  canonicalDirectory,
  exists,
  identity,
  inspectPath,
  type PathIdentity,
  type RepositoryLockIdentity,
  readOrdinaryFile,
  removeOwnedEmptyWorktreeDirectory,
  renameWorktreeDirectoryExclusive,
  sameIdentity,
  samePath,
} from './paths';
import { limits, validateFrame, type WorktreeFrame, type WorktreeRequest } from './protocol';
import { removeWindowsWorktreeEntry } from './windows-paths';

export const desktopStartupWorktreeGateEnvironment = 'KITE_DESKTOP_WORKTREE_GATE';
export const desktopStartupWorktreeCleanupEnvironment = 'KITE_DESKTOP_WORKTREE_CLEANUP';

export interface StartupWorktreeGate {
  directory: string;
  token: string;
}
export interface StartupWorktreeCleanup {
  allocation: PathIdentity;
  baseOid: string;
  partial: boolean;
}

export const startupWorktreeGitOutputLimit = 2048;

export interface StartupWorktreeGitResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  truncated: boolean;
  running?: true;
}

export type StartupWorktreeGitResults = Partial<
  Record<'add' | 'checkout', StartupWorktreeGitResult>
>;

interface WorktreeMutationJournal {
  token: string;
  fenced?: true;
  allocation?: PathIdentity;
  repositoryLockStarted?: true;
  repositoryLock?: RepositoryLockIdentity;
  frame?: WorktreeFrame;
  gitResults?: StartupWorktreeGitResults;
  windows?: { bootId: string; stopped?: true };
}

function secureDirectory(path: string) {
  const windows = defaultWindowsPathSecurity();
  if (windows) {
    windows.verifyDirectory(path);
    return;
  }
  inspectPath(path, true);
  const stat = lstatSync(path);
  if ((stat.mode & 0o022) !== 0 || stat.uid !== process.getuid?.())
    throw Error('startup_worktree_gate_unavailable');
}

function check(gate: StartupWorktreeGate) {
  if (!/^[a-f0-9]{64}$/.test(gate.token) || basename(gate.directory) !== gate.token)
    throw Error('startup_worktree_gate_unavailable');
  secureDirectory(dirname(gate.directory));
  secureDirectory(gate.directory);
}

export function isDesktopStartupWorktreeRoot(root: string, defaultRoot: string) {
  return (
    samePath(root, defaultRoot) ||
    (process.platform === 'win32' && samePath(root, join(defaultRoot, 'new-conversation')))
  );
}

function startupGateRoot(gate: StartupWorktreeGate) {
  const defaultRoot = join(homedir(), '.kite-code', 'worktrees');
  // A recovered Windows attempt keeps its original journal beside its target.
  const root = process.platform === 'win32' ? dirname(dirname(gate.directory)) : defaultRoot;
  if (!isDesktopStartupWorktreeRoot(root, defaultRoot))
    throw Error('startup_worktree_gate_unavailable');
  const canonical = canonicalDirectory(root);
  if (!samePath(gate.directory, join(canonical, '.kite-startup', gate.token)))
    throw Error('startup_worktree_gate_unavailable');
  defaultWindowsPathSecurity()?.verifyDirectory(canonical);
  return canonical;
}

function createPrivateDirectory(path: string) {
  const windows = defaultWindowsPathSecurity();
  if (windows) windows.createDirectory(path, true);
  else mkdirSync(path, { mode: 0o700 });
}

function createPrivateFile(path: string) {
  const windows = defaultWindowsPathSecurity();
  if (windows) windows.writePrivateFile(path, new Uint8Array());
  else closeSync(openSync(path, 'wx', 0o600));
}

/** The paired Service keeps this lock until its original in-flight dispatches settle. */
export function tryAcquireStartupWorktreeLease(directory: string, key: string) {
  if (!/^[a-f0-9]{64}$/.test(key)) throw Error('startup_worktree_gate_unavailable');
  secureDirectory(directory);
  try {
    return acquireFileLock(join(directory, `startup-worktree-${key}.lock`), 'exclusive');
  } catch (error) {
    if (error instanceof LockBusyError) return;
    throw error;
  }
}

function read(gate: StartupWorktreeGate): WorktreeMutationJournal {
  const path = join(gate.directory, 'receipt.json');
  const windows = defaultWindowsPathSecurity();
  const bytes = windows
    ? windows.readScopeFile(path, limits.frameBytes * 2, true)
    : readOrdinaryFile(path, limits.frameBytes * 2);
  if (!bytes) throw Error('startup_worktree_gate_unavailable');
  const journal: WorktreeMutationJournal = JSON.parse(Buffer.from(bytes).toString('utf8'));
  if (
    journal?.token !== gate.token ||
    (journal.repositoryLockStarted !== undefined && journal.repositoryLockStarted !== true) ||
    (journal.windows !== undefined &&
      (!journal.windows ||
        !/^[a-f0-9]{32}$/.test(journal.windows.bootId) ||
        /^0+$/.test(journal.windows.bootId) ||
        (journal.windows.stopped !== undefined && journal.windows.stopped !== true)))
  )
    throw Error('startup_worktree_gate_unavailable');
  return journal;
}

/** Read a separate preview so a poll never holds the authoritative receipt open. */
export function readStartupWorktreeGitProgress(gate: StartupWorktreeGate) {
  try {
    check(gate);
    const path = join(gate.directory, 'git-progress.json');
    const windows = defaultWindowsPathSecurity();
    const bytes = windows
      ? windows.readScopeFile(path, limits.frameBytes, true)
      : readOrdinaryFile(path, limits.frameBytes);
    if (!bytes) return undefined;
    const { token, results, revision } = JSON.parse(Buffer.from(bytes).toString('utf8'));
    if (
      token === gate.token &&
      results &&
      typeof revision === 'number' &&
      Number.isSafeInteger(revision) &&
      revision > 0
    )
      return { results: results as StartupWorktreeGitResults, revision };
  } catch {
    // The worker's next atomic replacement or committed receipt may become available later.
  }
  return undefined;
}

function publish(
  gate: StartupWorktreeGate,
  journal:
    | WorktreeMutationJournal
    | { token: string; results: StartupWorktreeGitResults; revision: number },
  name: 'receipt.json' | 'git-progress.json' = 'receipt.json',
) {
  const temporary = join(gate.directory, `receipt-${randomUUID()}.tmp`);
  const destination = join(gate.directory, name);
  const bytes = Buffer.from(JSON.stringify(journal));
  const windows = defaultWindowsPathSecurity();
  if (windows) {
    windows.writePrivateFile(temporary, bytes);
    windows.movePrivateEntry(temporary, destination, true);
    return;
  }
  const fd = openSync(temporary, 'wx', 0o600);
  try {
    writeFileSync(fd, bytes);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(temporary, destination);
  const directory = openSync(gate.directory, 'r');
  try {
    fsyncSync(directory);
  } finally {
    closeSync(directory);
  }
}

function fenceJournal(gate: StartupWorktreeGate, journal: WorktreeMutationJournal) {
  if (journal.fenced) return journal;
  const gitResults =
    journal.gitResults ??
    (!journal.frame ? readStartupWorktreeGitProgress(gate)?.results : undefined);
  const stopped = { ...journal, gitResults, fenced: true } as const;
  publish(gate, stopped);
  return stopped;
}

function allocate(
  gate: StartupWorktreeGate,
  target: string,
  record: (identity: PathIdentity) => void,
) {
  const staging = join(gate.directory, 'allocation');
  createPrivateDirectory(staging);
  const allocation = identity(staging);
  record(allocation);
  renameWorktreeDirectoryExclusive(staging, target, allocation);
}

/** Opens the exact private default-root gate before the corresponding mutation can launch. */
export function initializeStartupWorktreeGate(gate: StartupWorktreeGate) {
  createPrivateDirectory(gate.directory);
  check(gate);
  createPrivateFile(join(gate.directory, 'process.lock'));
  if (process.platform === 'win32') createPrivateFile(join(gate.directory, 'launcher.lock'));
  publish(gate, { token: gate.token });
}

/** Requests the next safe checkpoint. Already-started Git filesystem operations can finish. */
export function requestStartupWorktreeStop(gate: StartupWorktreeGate): boolean {
  if (!exists(gate.directory)) return false;
  check(gate);
  const path = join(gate.directory, 'stop');
  try {
    createPrivateFile(path);
  } catch (error) {
    if (process.platform === 'win32') {
      if (!exists(path)) throw error;
      defaultWindowsPathSecurity()!.verifyFile(path);
    } else {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      inspectPath(path, false);
    }
  }
  return true;
}

/** Acquiring the POSIX lock proves the worker and inherited Git children have stopped.
 * On Windows the guardian retains the separate launch lock and proves its Job has drained.
 */
export function fenceStartupWorktreeGate(
  gate: StartupWorktreeGate,
): { state: 'busy' } | { state: 'fenced'; journal?: WorktreeMutationJournal } {
  if (!exists(gate.directory)) return { state: 'fenced' };
  check(gate);
  const lockPath = join(gate.directory, 'process.lock');
  const receiptPath = join(gate.directory, 'receipt.json');
  if (process.platform === 'win32') return fenceWindows(gate, lockPath, receiptPath);
  if (!exists(lockPath)) return { state: 'fenced' };
  let lock: FileLock;
  try {
    lock = acquireExistingProcessLock(lockPath);
  } catch (error) {
    if (error instanceof LockBusyError) return { state: 'busy' };
    throw error;
  }
  try {
    if (!exists(receiptPath)) return { state: 'fenced' };
    return { state: 'fenced', journal: fenceJournal(gate, read(gate)) };
  } finally {
    lock.release();
  }
}

function windowsBootId() {
  // The NT boot environment GUID identifies the live kernel, including across user sessions.
  const native = dlopen('ntdll.dll', {
    NtQuerySystemInformation: { args: ['u32', 'ptr', 'u32', 'ptr'], returns: 'i32' },
  });
  try {
    const environment = Buffer.from(new ArrayBuffer(32));
    const length = new Uint32Array(1);
    if (
      native.symbols.NtQuerySystemInformation(
        90,
        ptr(environment),
        environment.length,
        ptr(length),
      ) !== 0 ||
      length[0] !== environment.length
    )
      throw Error('startup_worktree_boot_identity_unavailable');
    const id = environment.subarray(0, 16).toString('hex');
    if (/^0+$/.test(id)) throw Error('startup_worktree_boot_identity_unavailable');
    return id;
  } finally {
    native.close();
  }
}

function fenceWindows(
  gate: StartupWorktreeGate,
  workerPath: string,
  receiptPath: string,
): { state: 'busy' } | { state: 'fenced'; journal?: WorktreeMutationJournal } {
  const launcherPath = join(gate.directory, 'launcher.lock');
  if (!exists(launcherPath) || !exists(workerPath)) {
    if (exists(receiptPath)) throw Error('startup_worktree_gate_unavailable');
    return { state: 'fenced' }; // The incomplete scaffold could not admit a guardian.
  }
  let launcher: FileLock | undefined;
  let worker: FileLock | undefined;
  try {
    launcher = acquireExistingWindowsProcessLock(launcherPath);
    worker = acquireExistingWindowsProcessLock(workerPath);
    if (!exists(receiptPath)) return { state: 'fenced' };
    const journal = read(gate);
    // Before the durable repository checkpoint the worker can only read Git.
    // With both locks held it cannot advance that original attempt to mutation.
    if (
      journal.windows &&
      !journal.windows.stopped &&
      (journal.repositoryLockStarted ||
        journal.repositoryLock ||
        journal.allocation ||
        journal.frame) &&
      journal.windows.bootId === windowsBootId()
    )
      return { state: 'busy' };
    return { state: 'fenced', journal: fenceJournal(gate, journal) };
  } catch (error) {
    if (error instanceof LockBusyError) return { state: 'busy' };
    throw error;
  } finally {
    try {
      worker?.release();
    } finally {
      launcher?.release();
    }
  }
}

/** The independent Windows guardian owns dispatch through the original Job's terminal proof. */
export function openWindowsStartupWorktreeGuardian(gate: StartupWorktreeGate) {
  if (process.platform !== 'win32') throw Error('startup_worktree_gate_unavailable');
  startupGateRoot(gate);
  check(gate);
  const lock = acquireExistingWindowsProcessLock(join(gate.directory, 'launcher.lock'));
  let started: string | undefined;
  let released = false;
  return {
    start() {
      if (released || started) throw Error('startup_worktree_gate_closed');
      const journal = read(gate);
      if (
        journal.fenced ||
        journal.windows ||
        journal.frame ||
        exists(join(gate.directory, 'stop'))
      )
        throw Error('startup_worktree_gate_closed');
      const bootId = windowsBootId();
      publish(gate, { ...journal, windows: { bootId } });
      started = bootId;
    },
    finish() {
      if (released || !started) throw Error('startup_worktree_gate_closed');
      const worker = acquireExistingWindowsProcessLock(join(gate.directory, 'process.lock'));
      try {
        const journal = read(gate);
        if (journal.fenced || journal.windows?.bootId !== started)
          throw Error('startup_worktree_gate_closed');
        publish(gate, { ...journal, windows: { bootId: started, stopped: true } });
      } finally {
        worker.release();
      }
    },
    release() {
      lock.release();
      released = true;
    },
  };
}

export function disposeStartupWorktreeGate(gate: StartupWorktreeGate): void {
  const outcome = fenceStartupWorktreeGate(gate);
  if (outcome.state === 'busy') throw Error('startup_worktree_gate_busy');
  if (!exists(gate.directory)) return;
  const names = readdirSync(gate.directory);
  const metadata = ['stop', 'git-progress.json', 'receipt.json', 'process.lock', 'launcher.lock'];
  const temporary = (name: string) => /^receipt-[a-f0-9-]{36}\.tmp$/.test(name);
  if (names.some((name) => name !== 'allocation' && !metadata.includes(name) && !temporary(name)))
    throw Error('startup_worktree_gate_unavailable');
  // Retire the receipt before its locks so a crash can resume disposal safely.
  for (const name of ['allocation', ...names.filter(temporary), ...metadata]) {
    if (!names.includes(name)) continue;
    const path = join(gate.directory, name);
    if (name === 'allocation') {
      secureDirectory(path);
      removeOwnedEmptyWorktreeDirectory(path, identity(path));
    } else {
      inspectPath(path, false);
      if (process.platform === 'win32') {
        defaultWindowsPathSecurity()!.verifyFile(path);
        const expected = identity(path);
        removeWindowsWorktreeEntry(path, false, () => sameIdentity(expected, identity(path)));
      } else unlinkSync(path);
    }
  }
  removeOwnedEmptyWorktreeDirectory(gate.directory, identity(gate.directory));
}

export function openWorkerStartupGate(request: WorktreeRequest, desktopStartup: boolean) {
  const directory = process.env[desktopStartupWorktreeGateEnvironment];
  if (!desktopStartup && directory === undefined) return;
  if (!desktopStartup || !directory || (request.phase !== 'create' && request.phase !== 'remove'))
    throw Error('startup_worktree_gate_unavailable');
  const gate = { directory, token: request.operationToken };
  const root = startupGateRoot(gate);
  if (!request.plan || !samePath(dirname(request.plan.targetPath), root))
    throw Error('startup_worktree_gate_unavailable');
  check(gate);
  const lockPath = join(directory, 'process.lock');
  const posix = process.platform === 'win32' ? undefined : acquireExistingProcessLock(lockPath);
  const lock = posix ?? acquireExistingWindowsProcessLock(lockPath);
  try {
    let journal = read(gate);
    if (
      journal.fenced ||
      journal.frame ||
      (!posix &&
        (!journal.windows || journal.windows.stopped || journal.windows.bootId !== windowsBootId()))
    )
      throw Error('startup_worktree_gate_closed');
    function record(update: Partial<WorktreeMutationJournal>) {
      journal = { ...journal, ...update, token: gate.token };
      publish(gate, journal);
    }
    let finishGitProgress: (() => void) | undefined;
    let gitProgressRevision = 0;
    function observeGitCommand(command: keyof StartupWorktreeGitResults) {
      let stdout = Buffer.alloc(0);
      let stderr = Buffer.alloc(0);
      let truncated = false;
      let started = false;
      let closed = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const limit = startupWorktreeGitOutputLimit;
      const save = (running: boolean, result?: GitResult) => {
        const stdoutBytes = result?.stdout ?? stdout;
        const stderrBytes = result?.stderr ?? stderr;
        const decode = (bytes: Buffer) =>
          new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes, { stream: running });
        const results: StartupWorktreeGitResults = {
          ...journal.gitResults,
          [command]: {
            exitCode: !result || result.exitCode === -1 ? null : result.exitCode,
            stdout: decode(stdoutBytes.subarray(0, limit)),
            stderr: decode(stderrBytes.subarray(-limit)),
            truncated: truncated || stdoutBytes.length > limit || stderrBytes.length > limit,
            ...(running && { running: true }),
          },
        };
        journal.gitResults = results;
        try {
          publish(
            gate,
            { token: gate.token, results, revision: ++gitProgressRevision },
            'git-progress.json',
          );
        } catch {
          // A missing display receipt must not change the original Git operation's outcome.
        }
      };
      const finish = (result?: GitResult) => {
        closed = true;
        clearTimeout(timer);
        finishGitProgress = undefined;
        if (started || result) save(false, result);
      };
      finishGitProgress = finish;
      return {
        progress: {
          started() {
            if (closed) return;
            started = true;
            save(true);
          },
          output(stream: 'stdout' | 'stderr', chunk: Buffer) {
            if (closed) return;
            started = true;
            if (stream === 'stdout') {
              if (stdout.length === limit && truncated) return;
              truncated ||= stdout.length + chunk.length > limit;
              stdout = Buffer.concat([stdout, chunk.subarray(0, limit - stdout.length)]);
            } else {
              truncated ||= stderr.length + chunk.length > limit;
              const tail = chunk.subarray(-limit);
              stderr = Buffer.concat([
                stderr.subarray(Math.max(0, stderr.length + tail.length - limit)),
                tail,
              ]);
            }
            if (!timer) {
              timer = setTimeout(() => {
                timer = undefined;
                save(true);
              }, 150);
              timer.unref();
            }
          },
        },
        observeResult: finish,
      };
    }
    return {
      fd: posix?.fd,
      allocate: (target: string) => allocate(gate, target, (allocation) => record({ allocation })),
      stopped: () => exists(join(directory, 'stop')),
      beforeRepositoryLock: () => {
        if (!posix) record({ repositoryLockStarted: true });
      },
      repositoryLock: (value: RepositoryLockIdentity) => record({ repositoryLock: value }),
      observeGitCommand,
      frame: (frame: WorktreeFrame) => {
        finishGitProgress?.();
        if (!validateFrame(frame, request)) throw Error('worktree_protocol_error');
        record({ frame });
      },
      release: () => {
        finishGitProgress?.();
        lock.release();
      },
    };
  } catch (error) {
    lock.release();
    throw error;
  }
}

/** Only the fixed startup host assigns this environment to a removal request. */
export function readStartupWorktreeCleanup(
  request: WorktreeRequest,
): StartupWorktreeCleanup | undefined {
  const value = process.env[desktopStartupWorktreeCleanupEnvironment];
  if (value === undefined) return;
  if (value.length > 1024 || (request.phase !== 'prepare_remove' && request.phase !== 'remove'))
    throw Error('worktree_protocol_error');
  const input = JSON.parse(value) as StartupWorktreeCleanup;
  if (
    !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(input.baseOid) ||
    typeof input.partial !== 'boolean' ||
    !input.allocation ||
    Object.keys(input.allocation).sort().join() !== 'birthtimeNs,ctimeNs,dev,ino' ||
    Object.values(input.allocation).some(
      (part) => typeof part !== 'string' || !/^-?[0-9]+$/.test(part),
    )
  )
    throw Error('worktree_protocol_error');
  return input;
}
