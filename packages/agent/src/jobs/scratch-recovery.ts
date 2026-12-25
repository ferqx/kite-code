import { randomUUID } from 'node:crypto';
import {
  closeSync,
  existsSync,
  fstatSync,
  fsyncSync,
  openSync,
  readFileSync,
  realpathSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import {
  closePrivate,
  movePrivateEntry,
  openPrivate,
  privateDirectory,
  syncDirectory,
} from '../maintenance/files';
import { defaultWindowsPathSecurity } from '../platform/windows-path-security';
import { type LaunchIdentity, removeRuntimeTempAsync } from './launch-identity';
import { measureScratch, scratchDiskLow, scratchLimits } from './scratch-capacity';
export interface ScratchOwner {
  readJob?: (id: string) => Promise<Producer | null>;
  coordinationPath: string;
  store: string;
  task: string;
}
interface RecordData {
  session: string;
  workspace: string;
  store: string;
  task: string;
  pid: number;
  root: LaunchIdentity;
  active: string[];
  created: number;
  updated: number;
  released: boolean;
  bytes: number;
}
const day = 86400000;
const owners = (base: string) => join(base, 'shell-scratch-owners');
const directory = (base: string) =>
  process.platform === 'win32' ? base : join(base, 'shell-staging');

/** Keep the proof outside the writable subtree. Persist each user before permitting spawn. */
export function trackScratch(
  owner: ScratchOwner,
  session: string,
  workspace: string,
  root: LaunchIdentity,
) {
  const parent = privateDirectory(owners(owner.coordinationPath), true);
  const id = basename(root.canonical);
  if (
    join(privateDirectory(directory(owner.coordinationPath)), id) !== root.canonical &&
    join(realpathSync.native(tmpdir()), id) !== root.canonical
  )
    throw Error('shell_scratch_location_invalid');
  const path = join(parent, `${id}.json`);
  const data: RecordData = {
    session,
    workspace,
    store: owner.store,
    task: owner.task,
    pid: process.pid,
    root,
    active: [],
    bytes: 0,
    created: Date.now(),
    updated: Date.now(),
    released: false,
  };
  function save() {
    const tmp = join(parent, `${randomUUID()}.pending`);
    data.updated = Date.now();
    const windows = defaultWindowsPathSecurity();
    if (windows) {
      const pending = windows.writePrivateRecordFile(tmp, Buffer.from(JSON.stringify(data)));
      try {
        windows.movePrivateEntry(tmp, path, true);
      } catch (error) {
        pending.remove();
        throw error;
      }
      return;
    }
    const fd = openSync(tmp, 'wx', 0o600);
    try {
      try {
        writeFileSync(fd, JSON.stringify(data));
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      movePrivateEntry(tmp, path, true);
      syncDirectory(parent);
    } catch (error) {
      try {
        unlinkSync(tmp);
      } catch {}
      throw error;
    }
  }
  save();
  return {
    async check(signal: AbortSignal, additional = 0) {
      data.bytes = await measureScratch(root, signal);
      const check = async () => {
        let task = data.bytes + additional,
          sessionBytes = task,
          profile = task;
        for (const name of await readdir(parent)) {
          signal.throwIfAborted();
          if (name === `${id}.json` || !recordName.test(name)) continue;
          const other = readRecord(join(parent, name));
          if (!other || !Number.isSafeInteger(other.bytes) || other.bytes < 0) continue;
          profile += other.bytes;
          if (other.store === owner.store && other.session === session) sessionBytes += other.bytes;
          if (other.store === owner.store && other.task === owner.task) task += other.bytes;
        }
        return (
          task >= scratchLimits.task ||
          sessionBytes >= scratchLimits.session ||
          profile >= scratchLimits.profile ||
          (await scratchDiskLow(root.canonical))
        );
      };
      if (await check()) {
        if (owner.readJob)
          await recoverShellScratch(owner.coordinationPath, owner.readJob, Date.now(), signal);
        if (await check()) throw Error('shell_scratch_capacity_exceeded');
      }
    },
    start(job: string) {
      if (!job || data.active.includes(job)) throw Error('shell_scratch_job_invalid');
      data.active.push(job);
      try {
        save();
      } catch (error) {
        data.active.pop();
        throw error;
      }
    },
    stop(job: string) {
      data.active = data.active.filter((id) => id !== job);
      // An older, more conservative proof can still be checked against SQLite.
      try {
        save();
      } catch {}
    },
    release() {
      data.released = true;
      save();
    },
    forget() {
      unlinkSync(path);
    },
  };
}

type Producer = {
  rootWorkCommandId: string;
  sessionId: string;
  originStoreId: string;
  definitionId: string;
  status: string;
  result: unknown;
};
function dead(pid: number) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ESRCH';
  }
}
async function stopped(data: RecordData, read: (id: string) => Promise<Producer | null>) {
  for (const id of data.active) {
    const job = await read(id);
    if (
      !job ||
      job.rootWorkCommandId !== data.task ||
      job.sessionId !== data.session ||
      job.originStoreId !== data.store ||
      job.definitionId !== 'shell.command' ||
      !['succeeded', 'failed', 'cancelled'].includes(job.status)
    )
      return false;
    const result = job.result as { details?: { processTreeStopped?: boolean } };
    if (result?.details?.processTreeStopped !== true) return false;
  }
  return true;
}

const recordName = /^kite-scratch-[a-zA-Z0-9_-]{6}\.json$/;
function readRecord(path: string): RecordData | undefined {
  try {
    const fd = openPrivate(path);
    try {
      if (fstatSync(fd).size > 1024 * 1024) return;
      return JSON.parse(readFileSync(fd, 'utf8'));
    } finally {
      closePrivate(fd);
    }
  } catch {
    return;
  }
}

/** Age never substitutes for proof of process termination. No directory-name-only sweep. */
export async function recoverShellScratch(
  base: string,
  read: (id: string) => Promise<Producer | null>,
  now = Date.now(),
  signal?: AbortSignal,
) {
  const result = { removed: 0, retained: 0 };
  if (!existsSync(owners(base))) return result;
  const parent = privateDirectory(owners(base));
  for (const name of await readdir(parent)) {
    signal?.throwIfAborted();
    if (!recordName.test(name)) continue;
    const path = join(parent, name);
    try {
      const data = readRecord(path);
      if (!data) {
        result.retained++;
        continue;
      }
      const leaf = name.slice(0, -5);
      const fallback = join(realpathSync.native(tmpdir()), leaf);
      const expected =
        data.root.path === fallback ? fallback : join(privateDirectory(directory(base)), leaf);
      if (
        data.root.path !== expected ||
        data.root.canonical !== expected ||
        !data.session ||
        !data.task ||
        !data.store ||
        !Array.isArray(data.active) ||
        !Number.isSafeInteger(data.updated) ||
        typeof data.released !== 'boolean' ||
        (data.released
          ? now - data.updated < 60000 && !dead(data.pid)
          : !dead(data.pid) || now - data.updated < day) ||
        !(await stopped(data, read))
      ) {
        result.retained++;
        continue;
      }
      await removeRuntimeTempAsync(data.root);
      unlinkSync(path);
      result.removed++;
    } catch {
      result.retained++;
    }
  }
  return result;
}
