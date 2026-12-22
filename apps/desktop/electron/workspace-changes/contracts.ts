import { constants, type watch } from 'node:fs';
import { lstat, open, realpath, rm } from 'node:fs/promises';
import { availableParallelism } from 'node:os';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import type {
  NativeWorkspaceChange,
  NativeWorkspaceChangeLineStats,
  NativeWorkspaceChangePage,
  NativeWorkspaceChangeScope,
  NativeWorkspaceGitStatus,
  NativeWorkspaceLineCounts,
  NativeWorkspaceReviewRequest,
} from '../../src/workspace-changes-bridge';
import type { ExecutionRoot } from '../git-thread-protocol';

export const STATUS_BYTES = 512 * 1024;
export const FILE_BYTES = 1024 * 1024;
export const PATCH_BYTES = 64 * 1024;
const WINDOWS_DIFF_PATH_BUDGET = 28_000;
const POSIX_DIFF_PATH_BUDGET = 128 * 1024;
export const LINE_STAT_PREFLIGHT_BATCH = 128;
const LINE_STAT_GIT_BATCH_SIZE = 512;
const LINE_STAT_GIT_CONCURRENCY = Math.min(6, Math.max(1, availableParallelism() - 1));
export const DEFER_LINE_STATS_AT = 100;
export const PROJECT_WATCH_HANDOFF_MS = 2500;
export const objectId = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
export const managedWorktreeName = /^worktree-[a-f0-9]{64}$/;
export const inside = (root: string, path: string) => {
  const part = relative(root, path);
  return part === '' || (!isAbsolute(part) && part !== '..' && !part.startsWith(`..${sep}`));
};
export const validChangePath = (root: string, path: string) =>
  path && !isAbsolute(path) && inside(root, join(root, path)) && !path.split('/').includes('.git');

export async function readGitPointer(path: string): Promise<string> {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > 4096) throw Error('workspace_changes_unsafe_root');
    const data = Buffer.alloc(4097);
    const { bytesRead } = await handle.read(data, 0, data.length, 0);
    if (bytesRead > 4096) throw Error('workspace_changes_unsafe_root');
    return new TextDecoder('utf-8', { fatal: true })
      .decode(data.subarray(0, bytesRead))
      .replace(/\r?\n$/, '');
  } finally {
    await handle.close();
  }
}

async function workspaceDirectoryMatches(parent: string): Promise<boolean | undefined> {
  try {
    return (await realpath(parent)) === parent;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return undefined;
  }
}

export async function workspaceFile(
  root: string,
  path: string,
  directoryChecks?: Map<string, Promise<boolean | undefined>>,
) {
  const target = join(root, path);
  for (let parent = dirname(target); inside(root, parent); parent = dirname(parent)) {
    let checked = directoryChecks?.get(parent);
    if (!checked) {
      checked = workspaceDirectoryMatches(parent);
      directoryChecks?.set(parent, checked);
    }
    const matches = await checked;
    if (matches === undefined) directoryChecks?.delete(parent);
    else if (!matches) return { kind: 'unsupported' } as const;
    if (parent === root) break;
  }
  try {
    const stat = await lstat(target);
    return stat.isFile()
      ? ({ kind: 'file', size: stat.size } as const)
      : ({ kind: 'unsupported' } as const);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return { kind: 'missing' } as const;
  }
}

function parseLineStats(text: string, rowsByPath: ReadonlyMap<string, string>) {
  const fields = text.split('\0');
  if (fields.pop() !== '') return;
  const counts = new Map<string, NativeWorkspaceLineCounts & { binary?: true }>();
  for (const path of new Set(rowsByPath.values())) counts.set(path, { added: 0, removed: 0 });
  const ambiguous = new Set<string>();
  let added = 0;
  let removed = 0;
  for (let index = 0; index < fields.length; index++) {
    const field = fields[index]!;
    const header = /^(\d+|-)\t(\d+|-)\t/.exec(field);
    if (!header) return;
    const path = field.slice(header[0].length);
    const oldPath = path || fields[++index];
    const newPath = path || fields[++index];
    const oldRow = oldPath && rowsByPath.get(oldPath);
    const newRow = newPath && rowsByPath.get(newPath);
    if (!oldRow || !newRow) return;
    if (oldRow !== newRow) {
      ambiguous.add(oldRow);
      ambiguous.add(newRow);
    }
    const oldCounts = counts.get(oldRow)!;
    const newCounts = counts.get(newRow)!;
    if (header[1] === '-' && header[2] === '-') {
      oldCounts.binary = true;
      newCounts.binary = true;
      continue;
    }
    const insertions = Number(header[1]);
    const deletions = Number(header[2]);
    added += insertions;
    removed += deletions;
    if (!Number.isSafeInteger(added) || !Number.isSafeInteger(removed)) return;
    oldCounts.removed += deletions;
    newCounts.added += insertions;
  }
  return { counts, ambiguous };
}

export async function collectLineStats(
  entries: readonly NativeWorkspaceChange[],
  read: (
    options: string[],
    paths: string[],
  ) => Promise<{
    code: number | null;
    truncated: boolean;
    text: string;
  }>,
) {
  const collect = async (group: readonly NativeWorkspaceChange[]) => {
    const rowsByPath = new Map(group.map(({ path }) => [path, path]));
    for (const { path, oldPath } of group) {
      if (oldPath && !rowsByPath.has(oldPath)) rowsByPath.set(oldPath, path);
    }
    if (!rowsByPath.size) return parseLineStats('', rowsByPath);
    const diff = await read(
      [
        '--numstat',
        '-z',
        ...(group.some(({ oldPath }) => oldPath) ? ['--find-renames', '-l1000'] : ['--no-renames']),
      ],
      [...rowsByPath.keys()],
    );
    return diff.code === 0 && !diff.truncated ? parseLineStats(diff.text, rowsByPath) : undefined;
  };
  const collectVerified = async (batch: readonly NativeWorkspaceChange[]) => {
    const result = await collect(batch);
    if (!result) return;
    if (!result.ambiguous.size) return result.counts;
    // Git can pair two identical sources differently in status and numstat. Read those
    // rows again with each reported rename isolated from the other candidates.
    const affected = batch.filter(({ path }) => result.ambiguous.has(path));
    const groups = [
      affected.filter(({ oldPath }) => !oldPath),
      ...affected.filter(({ oldPath }) => oldPath).map((entry) => [entry]),
    ];
    for (const group of groups) {
      const verified = await collect(group);
      for (const { path } of group) {
        const counts = verified?.counts.get(path);
        if (counts && !verified?.ambiguous.has(path)) result.counts.set(path, counts);
        else result.counts.delete(path);
      }
    }
    return result.counts;
  };
  const windows = process.platform === 'win32';
  const pathBudget = windows ? WINDOWS_DIFF_PATH_BUDGET : POSIX_DIFF_PATH_BUDGET;
  // Windows limits the quoted command line, while POSIX counts argument bytes.
  const pathUnits = (path: string) =>
    windows ? path.length + 3 + (path.match(/[\\"]/g)?.length ?? 0) : Buffer.byteLength(path) + 1;
  const entryUnits = ({ path, oldPath }: NativeWorkspaceChange) =>
    pathUnits(path) + (oldPath ? pathUnits(oldPath) : 0);
  const fits = (batch: readonly NativeWorkspaceChange[]) =>
    batch.reduce((total, entry) => total + entryUnits(entry), 0) <= pathBudget;
  if (entries.length <= LINE_STAT_GIT_BATCH_SIZE && fits(entries)) return collectVerified(entries);

  // Split independent paths only. Keep interacting paths together for rename detection.
  const oldPaths = new Set(entries.flatMap(({ oldPath }) => (oldPath ? [oldPath] : [])));
  const batches: NativeWorkspaceChange[][] = [];
  const renames: NativeWorkspaceChange[] = [];
  let batch: NativeWorkspaceChange[] = [];
  let units = 0;
  for (const entry of entries) {
    if (entry.oldPath || oldPaths.has(entry.path)) {
      renames.push(entry);
      continue;
    }
    const size = entryUnits(entry);
    if (size > pathBudget) continue;
    if (batch.length === LINE_STAT_GIT_BATCH_SIZE || units + size > pathBudget) {
      batches.push(batch);
      batch = [];
      units = 0;
    }
    batch.push(entry);
    units += size;
  }
  if (batch.length) batches.push(batch);
  if (renames.length && (!windows || fits(renames))) batches.push(renames);
  const counts = new Map<string, NativeWorkspaceLineCounts & { binary?: true }>();
  let nextBatch = 0;
  let stopped = false;
  const readBatches = async () => {
    try {
      while (!stopped && nextBatch < batches.length) {
        const result = await collectVerified(batches[nextBatch++]!);
        for (const [path, lines] of result ?? []) counts.set(path, lines);
      }
    } catch (error) {
      stopped = true;
      throw error;
    }
  };
  // Refill available slots immediately, and wait for active reads before releasing the snapshot.
  const readers = Math.min(LINE_STAT_GIT_CONCURRENCY, batches.length);
  const results = await Promise.allSettled(Array.from({ length: readers }, readBatches));
  for (const result of results) if (result.status === 'rejected') throw result.reason;
  return counts;
}

export type GitSnapshot = { path: string; objects: string; active: number; retired: boolean };
export type FileLineCounts = NativeWorkspaceLineCounts & { binary?: true };
export type LineStatistics = {
  raw: Map<string, FileLineCounts>;
  lineCounts: Map<string, NativeWorkspaceLineCounts>;
  lineTotals?: NativeWorkspaceLineCounts;
};
export type ProjectCoverage = { revision: number; reliable: boolean };
export function retireSnapshot(snapshot: GitSnapshot) {
  snapshot.retired = true;
  if (snapshot.active === 0)
    void rm(snapshot.path, { recursive: true, force: true }).catch(() => {});
}
export type RepositoryRead = {
  checkScope?: () => void;
  stopWatching?: () => void;
  observationReady?: () => void;
  snapshot?: GitSnapshot;
  abort: AbortController;
  root?: string;
  index?: string;
  privateObjects?: true;
  head?: string;
  rootUri?: string;
  rootRevision?: string;
  boundWorktreeSource?: string;
  checkout?: ExecutionRoot['checkout'];
  comparedRef?: { ref: string; head: string };
  identity?: string;
  entries: Map<string, NativeWorkspaceChange>;
  comparison?: { base: string; commit?: string } | { base?: string; commit: string };
};
export type Lease = RepositoryRead & {
  scope: NativeWorkspaceChangeScope;
  project?: ProjectGit;
  projectStatusReady?: boolean;
  requestedReview?: NativeWorkspaceReviewRequest;
  coverage?: ProjectCoverage;
  revision?: number;
  publishedPage?: NativeWorkspaceChangePage;
  reusedFileIds?: boolean;
  deferredLineStats?: {
    view: RepositoryStatus;
    publishWorkspace: boolean;
    result?: Promise<NativeWorkspaceChangeLineStats>;
  };
};
export type ProjectGit = {
  workspaceId: string;
  rootUri: string;
  boundWorktreeSource?: string;
  branchReady: ReturnType<typeof Promise.withResolvers<void>>;
  status?: NativeWorkspaceGitStatus;
  read?: RepositoryRead;
  readingLineStats?: boolean;
  watchedPaths?: [root: string, gitDir: string, common: string];
  filesRevision?: number;
  lastRead?: number;
  completedAt?: number;
  refreshDeferred?: boolean;
  coverage?: ProjectCoverage;
};
export type CachedReview = {
  lease: Lease;
  page: NativeWorkspaceChangePage;
  entries: readonly NativeWorkspaceChange[];
  stats: LineStatistics;
  changed: Set<string> | undefined;
};
export type OverviewSelection = {
  scope: NativeWorkspaceChangeScope;
  abort: AbortController;
  bound: Promise<void>;
  project?: ProjectGit;
  rootRevision?: string;
  rootEpoch?: string;
  failedAt?: number;
};
export type RepositoryStatus = Pick<
  NativeWorkspaceChangePage,
  'repository' | 'repositoryIdentity' | 'branch' | 'detached' | 'headUnavailable' | 'entries'
> & { metadataTruncated: boolean };
export type RepositoryBranch = Pick<RepositoryStatus, 'branch' | 'detached' | 'headUnavailable'>;

export type WatchOptions = {
  watch?: typeof watch;
  recursive?: boolean;
  debounceMs?: number;
  maxWaitMs?: number;
  fallbackMs?: number;
};
export function sameChangeScope(
  left: NativeWorkspaceChangeScope,
  right: NativeWorkspaceChangeScope,
) {
  return (
    left.generation === right.generation &&
    left.viewSelection === right.viewSelection &&
    left.storeId === right.storeId &&
    left.sessionId === right.sessionId &&
    left.workspaceId === right.workspaceId
  );
}

export type ExecutionRootReader = (
  scope: NativeWorkspaceChangeScope,
  signal: AbortSignal,
) => Promise<ExecutionRoot>;

export function checkoutIdentity(stat: { dev: bigint; ino: bigint; birthtimeNs: bigint }) {
  return `${stat.dev}:${stat.ino}:${stat.birthtimeNs}`;
}
