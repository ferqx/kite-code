import { createHash, randomUUID } from 'node:crypto';
import { constants, watch } from 'node:fs';
import { copyFile, lstat, mkdir, mkdtemp, open, realpath, rm, writeFile } from 'node:fs/promises';
import { availableParallelism, homedir, tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, normalize, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Workspace } from '@kite-ai/client';
import {
  type NativeWorkspaceChange,
  type NativeWorkspaceChangeDetail,
  type NativeWorkspaceChangeEvent,
  type NativeWorkspaceChangeLineStats,
  type NativeWorkspaceChangePage,
  type NativeWorkspaceChangeScope,
  type NativeWorkspaceChangeSide,
  type NativeWorkspaceGitStatus,
  type NativeWorkspaceLineCounts,
  type NativeWorkspaceReview,
  type NativeWorkspaceReviewRequest,
  WORKSPACE_CHANGE_LIMIT,
  WORKSPACE_HISTORY_LIMIT,
} from '../src/workspace-changes-bridge';
import type { ExecutionRoot } from './git-thread-protocol';
import { NativeProcessOwner } from './native-processes';
import { canonicalProtectedPath } from './protected-path';

const STATUS_BYTES = 512 * 1024;
const FILE_BYTES = 1024 * 1024;
const PATCH_BYTES = 64 * 1024;
const WINDOWS_DIFF_PATH_BUDGET = 28_000;
const POSIX_DIFF_PATH_BUDGET = 128 * 1024;
const LINE_STAT_PREFLIGHT_BATCH = 128;
const LINE_STAT_GIT_BATCH_SIZE = 512;
const LINE_STAT_GIT_CONCURRENCY = Math.min(6, Math.max(1, availableParallelism() - 1));
const DEFER_LINE_STATS_AT = 100;
const PROJECT_WATCH_HANDOFF_MS = 2500;
const objectId = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const managedWorktreeName = /^worktree-[a-f0-9]{64}$/;
const inside = (root: string, path: string) => {
  const part = relative(root, path);
  return part === '' || (!isAbsolute(part) && part !== '..' && !part.startsWith(`..${sep}`));
};
const validChangePath = (root: string, path: string) =>
  path && !isAbsolute(path) && inside(root, join(root, path)) && !path.split('/').includes('.git');

async function readGitPointer(path: string): Promise<string> {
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

async function workspaceFile(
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

async function collectLineStats(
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

type GitSnapshot = { path: string; objects: string; active: number; retired: boolean };
type FileLineCounts = NativeWorkspaceLineCounts & { binary?: true };
type LineStatistics = {
  raw: Map<string, FileLineCounts>;
  lineCounts: Map<string, NativeWorkspaceLineCounts>;
  lineTotals?: NativeWorkspaceLineCounts;
};
type ProjectCoverage = { revision: number; reliable: boolean };
function retireSnapshot(snapshot: GitSnapshot) {
  snapshot.retired = true;
  if (snapshot.active === 0)
    void rm(snapshot.path, { recursive: true, force: true }).catch(() => {});
}
type RepositoryRead = {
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
type Lease = RepositoryRead & {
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
type ProjectGit = {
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
type CachedReview = {
  lease: Lease;
  page: NativeWorkspaceChangePage;
  entries: readonly NativeWorkspaceChange[];
  stats: LineStatistics;
  changed: Set<string> | undefined;
};
type OverviewSelection = {
  scope: NativeWorkspaceChangeScope;
  abort: AbortController;
  bound: Promise<void>;
  project?: ProjectGit;
  rootRevision?: string;
  failedAt?: number;
};
type RepositoryStatus = Pick<
  NativeWorkspaceChangePage,
  'repository' | 'repositoryIdentity' | 'branch' | 'detached' | 'headUnavailable' | 'entries'
> & { metadataTruncated: boolean };
type RepositoryBranch = Pick<RepositoryStatus, 'branch' | 'detached' | 'headUnavailable'>;

type WatchOptions = {
  watch?: typeof watch;
  recursive?: boolean;
  debounceMs?: number;
  maxWaitMs?: number;
  fallbackMs?: number;
};
function sameChangeScope(left: NativeWorkspaceChangeScope, right: NativeWorkspaceChangeScope) {
  return (
    left.generation === right.generation &&
    left.viewSelection === right.viewSelection &&
    left.storeId === right.storeId &&
    left.sessionId === right.sessionId &&
    left.workspaceId === right.workspaceId
  );
}

type ExecutionRootReader = (
  scope: NativeWorkspaceChangeScope,
  signal: AbortSignal,
) => Promise<ExecutionRoot>;

function checkoutIdentity(stat: { dev: bigint; ino: bigint; birthtimeNs: bigint }) {
  return `${stat.dev}:${stat.ino}:${stat.birthtimeNs}`;
}

/** Read-only, main-owned repository observations. No renderer supplied paths. */
export class NativeWorkspaceChanges {
  private lease?: { readId: string; value: Lease };
  private cachedReview?: CachedReview;
  private readonly projects = new Map<string, ProjectGit>();
  private readonly projectQueue = new Set<ProjectGit>();
  private readingProject?: ProjectGit;
  private linkedProject?: ProjectGit;
  private overviewSelection?: OverviewSelection;
  private activeProject?: ProjectGit;
  private stopProjectWatch?: () => void;
  private projectRefresh?: ReturnType<typeof setTimeout>;
  private projectWatchHandoff?: ReturnType<typeof setTimeout>;
  private observedExecutionRoot?: {
    scope: NativeWorkspaceChangeScope;
    rootUri: string;
    revision: string;
  };
  private readonly protectedRoots: string[];
  private readonly privateDataDirectory = canonicalProtectedPath(join(homedir(), '.kite-code'));
  private readonly managedWorktreeDirectory = join(this.privateDataDirectory, 'worktrees');
  private readonly details = new Map<string, Lease>();
  private readonly current: () => NativeWorkspaceChangeScope | undefined;
  private readonly workspace: (id: string) => Pick<Workspace, 'rootUri'> | undefined;
  private readonly processes: NativeProcessOwner;
  private readonly changed?: (event: NativeWorkspaceChangeEvent) => void;
  private readonly watchOptions: WatchOptions;
  private readonly executionRoot?: ExecutionRootReader;
  private readonly overviewChanged?: () => void;
  constructor(
    current: () => NativeWorkspaceChangeScope | undefined,
    workspace: (id: string) => Pick<Workspace, 'rootUri'> | undefined,
    protectedRoots: readonly string[],
    processes = new NativeProcessOwner(),
    changed?: (event: NativeWorkspaceChangeEvent) => void,
    watchOptions: WatchOptions = {},
    executionRoot?: ExecutionRootReader,
    overviewChanged?: () => void,
  ) {
    this.changed = changed;
    this.watchOptions = watchOptions;
    this.executionRoot = executionRoot;
    this.overviewChanged = overviewChanged;
    this.current = current;
    this.workspace = workspace;
    this.processes = processes;
    this.protectedRoots = protectedRoots.map(canonicalProtectedPath);
  }
  /** Warm registered projects without keeping a file-detail lease or blocking directory admission. */
  initializeProjects(workspaces: readonly Pick<Workspace, 'id' | 'rootUri'>[]) {
    const roots = new Map(workspaces.map(({ id, rootUri }) => [id, rootUri]));
    for (const [id, project] of this.projects) {
      if (roots.get(id) === project.rootUri) continue;
      this.projects.delete(id);
      this.discardProject(project);
      if (this.linkedProject?.workspaceId === id) {
        this.discardProject(this.linkedProject);
        this.linkedProject = undefined;
      }
      if (this.overviewSelection?.scope.workspaceId === id) this.resetOverviewSelection();
    }
    for (const { id, rootUri } of workspaces) {
      if (this.projects.has(id)) continue;
      const project = { workspaceId: id, rootUri, branchReady: Promise.withResolvers<void>() };
      this.projects.set(id, project);
      this.queueProjectRead(project);
    }
  }
  releaseProjects() {
    this.resetOverviewSelection();
    this.initializeProjects([]);
  }
  /** Only the execution-root lookup depends on session identity. Git data is keyed by directory. */
  selectedOverview(): NativeWorkspaceGitStatus | undefined {
    const overview = this.observeSelectedOverview();
    const project = overview?.project;
    return (
      project && {
        ...(project.status ?? { repository: false, truncated: false, branchPending: true }),
        executionRootUri: project.rootUri,
        executionRootRevision: overview.rootRevision,
        filesRevision: project.filesRevision,
      }
    );
  }
  /** Await branch metadata only. Repository status and file contents are prepared separately. */
  async prepareSelectedBranch(): Promise<void> {
    const scope = this.current();
    if (!scope) return;
    for (
      let current = this.current();
      current && sameChangeScope(scope, current);
      current = this.current()
    ) {
      const observation = this.observeSelectedOverview();
      if (!observation || observation.project?.status) return;
      const cancelled = Promise.withResolvers<void>();
      const cancel = () => cancelled.resolve();
      observation.abort.signal.addEventListener('abort', cancel, { once: true });
      try {
        await Promise.race([
          observation.bound.then(() => observation.project?.branchReady.promise),
          cancelled.promise,
        ]);
      } finally {
        observation.abort.signal.removeEventListener('abort', cancel);
      }
      if (this.overviewSelection === observation) return;
    }
  }
  private observeSelectedOverview(): OverviewSelection | undefined {
    const scope = this.current();
    const registered = scope && this.projects.get(scope.workspaceId);
    if (
      !scope ||
      !registered ||
      this.workspace(scope.workspaceId)?.rootUri !== registered.rootUri
    ) {
      if (this.overviewSelection) this.resetOverviewSelection();
      return undefined;
    }
    const previous = this.overviewSelection;
    if (
      previous &&
      sameChangeScope(previous.scope, scope) &&
      (!previous.failedAt || Date.now() - previous.failedAt < 1000)
    )
      return previous;
    previous?.abort.abort();
    const abort = new AbortController();
    const resolved = this.executionRoot
      ? this.executionRoot(scope, abort.signal)
      : Promise.resolve({ rootUri: registered.rootUri, revision: undefined });
    const bound = resolved.then(
      ({ rootUri, revision }) => {
        const selection = this.overviewSelection;
        const current = this.current();
        if (selection?.abort !== abort || !current || !sameChangeScope(scope, current)) return;
        let project = registered;
        if (rootUri !== registered.rootUri) {
          if (
            this.linkedProject?.rootUri !== rootUri ||
            this.linkedProject.workspaceId !== scope.workspaceId
          ) {
            if (this.linkedProject) this.discardProject(this.linkedProject);
            this.linkedProject = {
              workspaceId: scope.workspaceId,
              rootUri,
              boundWorktreeSource: registered.rootUri,
              branchReady: Promise.withResolvers<void>(),
            };
          }
          project = this.linkedProject;
        }
        selection.project = project;
        selection.rootRevision = revision;
        clearTimeout(this.projectWatchHandoff);
        this.projectWatchHandoff = undefined;
        if (this.activeProject !== project) {
          this.stopWatchingProject();
          this.activeProject = project;
          this.watchProject(project);
          const warming = this.readingProject;
          if (
            !project.status &&
            warming?.read &&
            warming !== project &&
            !warming.read.abort.signal.aborted
          ) {
            if (this.projects.get(warming.workspaceId) === warming) this.projectQueue.add(warming);
            warming.read.abort.abort();
          }
          if (
            (!project.read || project.read.abort.signal.aborted) &&
            (project.refreshDeferred ||
              !project.completedAt ||
              Date.now() - project.completedAt >= 1000 ||
              (project.status?.repository && !project.status.lineTotals))
          )
            this.queueProjectRead(project);
        } else if (
          project.refreshDeferred &&
          (!project.read || project.read.abort.signal.aborted)
        ) {
          this.queueProjectRead(project);
        }
        this.overviewChanged?.();
      },
      () => {
        const selection = this.overviewSelection;
        if (selection?.abort === abort) {
          selection.failedAt = Date.now();
          this.stopWatchingProject();
        }
      },
    );
    const observation = { scope, abort, bound };
    this.overviewSelection = observation;
    return observation;
  }
  private resetOverviewSelection() {
    this.overviewSelection?.abort.abort();
    this.overviewSelection = undefined;
    this.stopWatchingProject();
  }
  private stopWatchingProject() {
    if (this.cachedReview?.lease.project === this.activeProject) this.dropCachedReview();
    if (this.activeProject) this.activeProject.coverage = undefined;
    this.activeProject = undefined;
    this.stopProjectWatch?.();
    this.stopProjectWatch = undefined;
    clearTimeout(this.projectRefresh);
    this.projectRefresh = undefined;
    clearTimeout(this.projectWatchHandoff);
    this.projectWatchHandoff = undefined;
  }
  private discardProject(project: ProjectGit) {
    if (this.activeProject === project) this.stopWatchingProject();
    this.projectQueue.delete(project);
    project.read?.abort.abort();
    project.branchReady.resolve();
  }
  private watchProject(project: ProjectGit) {
    if (this.activeProject !== project || !project.watchedPaths || this.stopProjectWatch) return;
    const observation: RepositoryRead = { abort: new AbortController(), entries: new Map() };
    const coverage: ProjectCoverage = { revision: 0, reliable: true };
    project.coverage = coverage;
    this.observe(
      observation,
      ...project.watchedPaths,
      (filesChanged) => {
        if (filesChanged) {
          project.filesRevision = (project.filesRevision ?? 0) + 1;
          if (this.overviewSelection?.project === project) this.overviewChanged?.();
        }
        if (this.projectWatchHandoff !== undefined) {
          project.refreshDeferred = true;
          return;
        }
        this.projectRefresh ??= setTimeout(
          () => {
            this.projectRefresh = undefined;
            this.queueProjectRead(project);
          },
          Math.max(0, (project.lastRead ?? 0) + 1000 - Date.now()),
        );
        this.projectRefresh.unref?.();
      },
      (path, unreliable) => {
        coverage.revision++;
        if (unreliable) coverage.reliable = false;
        const cached = this.cachedReview;
        if (cached?.lease.coverage !== coverage || !cached.changed) return;
        if (
          !path ||
          cached.changed.size >= WORKSPACE_CHANGE_LIMIT ||
          /(?:^|\/)(?:\.git|\.gitattributes|\.gitignore|\.gitmodules)(?:\/|$)/.test(path)
        ) {
          cached.changed = undefined;
        } else cached.changed.add(path);
      },
    );
    this.stopProjectWatch = observation.stopWatching;
    observation.observationReady?.();
  }
  private queueProjectRead(project: ProjectGit) {
    if (this.lease?.value.project === project) {
      project.refreshDeferred = true;
      return;
    }
    project.refreshDeferred = false;
    this.projectQueue.add(project);
    if (!this.readingProject) void this.readProjects();
  }
  private projectFor(workspaceId: string, rootUri: string) {
    const registered = this.projects.get(workspaceId);
    if (registered?.rootUri === rootUri) return registered;
    const linked = this.linkedProject;
    return linked?.workspaceId === workspaceId && linked.rootUri === rootUri ? linked : undefined;
  }
  private publishProjectStatus(
    project: ProjectGit,
    status: Omit<NativeWorkspaceGitStatus, 'executionRootUri' | 'executionRootRevision'>,
  ) {
    const previous = project.status;
    project.status = { executionRootUri: project.rootUri, ...status };
    project.branchReady.resolve();
    if (
      this.overviewSelection?.project === project &&
      JSON.stringify(previous) !== JSON.stringify(project.status)
    )
      this.overviewChanged?.();
  }
  private publishProjectBranch(project: ProjectGit, branch: RepositoryBranch) {
    const previous = project.status;
    if (
      previous?.repository &&
      previous.branch === branch.branch &&
      previous.detached === branch.detached &&
      previous.headUnavailable === branch.headUnavailable
    )
      return;
    this.publishProjectStatus(project, { repository: true, ...branch, truncated: false });
  }
  private publishProjectList(
    project: ProjectGit,
    status: RepositoryStatus,
    lineTotals?: NativeWorkspaceLineCounts,
  ) {
    project.completedAt = Date.now();
    this.publishProjectStatus(project, {
      repository: status.repository,
      branch: status.branch,
      detached: status.detached,
      headUnavailable: status.repository ? project.status?.headUnavailable : undefined,
      count: Math.min(status.entries.length, WORKSPACE_CHANGE_LIMIT),
      totalCount: status.metadataTruncated ? undefined : status.entries.length,
      truncated: status.metadataTruncated || status.entries.length > WORKSPACE_CHANGE_LIMIT,
      ...(lineTotals && { lineTotals }),
    });
  }
  private async readProjects() {
    try {
      while (this.projectQueue.size) {
        const active = this.activeProject;
        const project =
          active && this.projectQueue.has(active)
            ? active
            : this.projectQueue.values().next().value!;
        this.projectQueue.delete(project);
        this.readingProject = project;
        const read: RepositoryRead = {
          abort: new AbortController(),
          entries: new Map(),
          boundWorktreeSource: project.boundWorktreeSource,
        };
        project.read = read;
        project.lastRead = Date.now();
        try {
          const status = await this.readRepository(
            read,
            project.rootUri,
            (root, gitDir, common) => {
              project.watchedPaths = [root, gitDir, common];
              this.watchProject(project);
            },
            (branch) => this.publishProjectBranch(project, branch),
          );
          if (this.projectWatchHandoff !== undefined && this.activeProject === project) {
            project.refreshDeferred = true;
            continue;
          }
          project.readingLineStats =
            this.activeProject === project && status.repository && !status.metadataTruncated;
          const cached = this.cachedReview;
          const retained =
            cached &&
            cached.lease.project === project &&
            cached.lease.coverage === project.coverage &&
            project.coverage?.reliable &&
            (!cached.lease.requestedReview ||
              cached.lease.requestedReview.comparison.kind === 'worktree')
              ? this.retainLineCounts(read, status.entries, cached)
              : undefined;
          const stats = project.readingLineStats
            ? await this.readLineStats(read, status.entries, retained)
            : undefined;
          this.check(read);
          this.publishProjectList(project, status, stats?.lineTotals);
        } catch {
          if (!read.abort.signal.aborted) {
            if (!project.status || project.status.count !== undefined)
              this.publishProjectStatus(project, {
                ...(project.status ?? { repository: false, truncated: false }),
                stale: true,
              });
          }
        } finally {
          if (read.snapshot) retireSnapshot(read.snapshot);
          project.read = undefined;
          project.readingLineStats = false;
        }
      }
    } finally {
      this.readingProject = undefined;
    }
  }
  release(resumeProject = true) {
    const lease = this.lease?.value;
    lease?.stopWatching?.();
    lease?.abort.abort();
    if (lease?.snapshot) retireSnapshot(lease.snapshot);
    this.lease = undefined;
    for (const detail of this.details.values()) detail.abort.abort();
    this.details.clear();
    if (resumeProject) this.resumeProjectRead(lease);
  }
  releaseSelection(keepProjectWatch = false) {
    const project = this.activeProject;
    const lease = this.lease?.value;
    if (
      project &&
      (project.readingLineStats ||
        (lease?.project === project &&
          (lease.projectStatusReady === false || !project.status?.lineTotals)))
    ) {
      project.refreshDeferred = true;
      if (project.readingLineStats) project.read?.abort.abort();
    }
    this.release(false);
    if (!keepProjectWatch || !project || !this.stopProjectWatch) {
      this.resetOverviewSelection();
      return;
    }
    // Keep listening for changes while the next selection verifies its directory.
    this.overviewSelection?.abort.abort();
    this.overviewSelection = undefined;
    if (this.projectRefresh !== undefined) {
      clearTimeout(this.projectRefresh);
      this.projectRefresh = undefined;
      project.refreshDeferred = true;
    }
    clearTimeout(this.projectWatchHandoff);
    this.projectWatchHandoff = setTimeout(
      () => this.stopWatchingProject(),
      PROJECT_WATCH_HANDOFF_MS,
    );
    this.projectWatchHandoff.unref?.();
  }
  private resumeProjectRead(lease?: Lease) {
    const project = lease?.project;
    if (
      project &&
      project === this.activeProject &&
      (project.refreshDeferred || !lease?.projectStatusReady)
    )
      this.queueProjectRead(project);
  }
  /** A durable session root change retires bytes and IDs from the preceding root. */
  invalidateExecutionRoot() {
    const previous = this.lease;
    if (previous) this.observedExecutionRoot = undefined;
    this.releaseSelection();
    if (previous)
      this.changed?.({
        kind: 'workspaceChanges.changed',
        generation: previous.value.scope.generation,
        readId: previous.readId,
        scope: { ...previous.value.scope },
        reset: true,
      });
  }
  close(readId: string) {
    if (this.lease?.readId === readId) this.release();
    else {
      this.details.get(readId)?.abort.abort();
      this.details.delete(readId);
    }
  }
  /** Notifications contain no paths or bytes and never run Git themselves. */
  private observe(
    lease: RepositoryRead,
    root: string,
    gitDir: string,
    common: string,
    invalidated: (filesChanged: boolean) => void,
    onDirty?: (path?: string, unreliable?: boolean) => void,
  ) {
    const watchers: ReturnType<typeof watch>[] = [];
    let quiet: ReturnType<typeof setTimeout> | undefined;
    let maximum: ReturnType<typeof setTimeout> | undefined;
    let fallback: ReturnType<typeof setInterval> | undefined;
    let stopped = false,
      ready = false,
      dirty = false,
      filesChanged = false;
    const clearPending = () => {
      clearTimeout(quiet);
      clearTimeout(maximum);
      quiet = maximum = undefined;
    };
    const stop = () => {
      stopped = true;
      clearPending();
      clearInterval(fallback);
      for (const watcher of watchers) watcher.close();
    };
    lease.stopWatching = stop;
    const emit = () => {
      clearPending();
      if (stopped || !ready || !dirty) return;
      try {
        this.check(lease);
      } catch {
        stop();
        return;
      }
      dirty = false;
      const observedChange = filesChanged;
      filesChanged = false;
      invalidated(observedChange);
    };
    const invalidate = () => {
      if (stopped) return;
      dirty = true;
      if (!ready) return;
      clearTimeout(quiet);
      quiet = setTimeout(emit, this.watchOptions.debounceMs ?? 500);
      maximum ??= setTimeout(emit, this.watchOptions.maxWaitMs ?? 1000);
    };
    const degraded = () => {
      if (stopped || fallback) return;
      onDirty?.(undefined, true);
      fallback = setInterval(invalidate, this.watchOptions.fallbackMs ?? 10000);
      fallback.unref?.();
    };
    const add = (path: string, recursive: boolean, worktree = false) => {
      try {
        const watcher = (this.watchOptions.watch ?? watch)(
          path,
          { recursive, persistent: false },
          (_event, filename) => {
            const name = filename?.toString().replaceAll('\\', '/');
            // Git metadata has dedicated watches; object/log writes are not workspace edits.
            if (worktree && name?.startsWith('.git/')) return;
            if (!worktree && name && /^(objects|logs)(\/|$)/.test(name)) return;
            if (worktree) filesChanged = true;
            // Metadata and incomplete notifications can affect the whole comparison.
            onDirty?.(worktree ? name : undefined);
            invalidate();
          },
        );
        watcher.on('error', () => {
          watcher.close();
          degraded();
          invalidate();
        });
        watchers.push(watcher);
      } catch {
        degraded();
      }
    };
    // Linux recursive fs.watch walks every directory, including huge ignored dependency trees.
    // Keep its resource cost bounded; a visible lease alone owns the fallback refresh timer.
    const recursive = this.watchOptions.recursive ?? process.platform !== 'linux';
    add(root, recursive, true);
    if (!recursive) degraded();
    for (const metadata of new Set([gitDir, common])) add(metadata, false);
    add(join(common, 'refs'), true);
    lease.observationReady = () => {
      ready = true;
      if (dirty) invalidate();
    };
  }
  private check(read: RepositoryRead) {
    if (read.abort.signal.aborted) throw Error('workspace_changes_stale');
    read.checkScope?.();
  }
  private dropCachedReview() {
    const snapshot = this.cachedReview?.lease.snapshot;
    this.cachedReview = undefined;
    if (!snapshot) return;
    snapshot.active--;
    if (snapshot.retired) retireSnapshot(snapshot);
  }
  private comparableCache(lease: Lease) {
    const cached = this.cachedReview;
    if (
      !cached?.changed ||
      !lease.coverage?.reliable ||
      cached.lease.coverage !== lease.coverage ||
      !sameChangeScope(cached.lease.scope, lease.scope) ||
      cached.lease.rootUri !== lease.rootUri ||
      cached.lease.rootRevision !== lease.rootRevision ||
      JSON.stringify(cached.lease.requestedReview?.comparison) !==
        JSON.stringify(lease.requestedReview?.comparison)
    )
      return;
    return cached;
  }
  private retainLineCounts(
    lease: RepositoryRead,
    entries: readonly NativeWorkspaceChange[],
    cached?: CachedReview,
  ) {
    if (
      !cached?.changed ||
      cached.lease.identity !== lease.identity ||
      cached.lease.head !== lease.head ||
      JSON.stringify(cached.lease.comparison) !== JSON.stringify(lease.comparison)
    )
      return;
    const touched = cached.changed;
    const renameSources = new Set(entries.flatMap(({ oldPath }) => (oldPath ? [oldPath] : [])));
    const oldEntries = new Map(cached.entries.map((entry) => [entry.path, entry]));
    const retained = new Map<string, FileLineCounts>();
    const affected = (path: string) => {
      // An event can identify either the file or an ancestor directory.
      let parent = path;
      for (;;) {
        if (touched.has(parent)) return true;
        const slash = parent.lastIndexOf('/');
        if (slash === -1) return false;
        parent = parent.slice(0, slash);
      }
    };
    for (const entry of entries) {
      const old = oldEntries.get(entry.path);
      const counts = cached.stats.raw.get(entry.path);
      if (
        !old ||
        !counts ||
        old.oldPath !== entry.oldPath ||
        old.indexStatus !== entry.indexStatus ||
        old.worktreeStatus !== entry.worktreeStatus ||
        old.untracked !== entry.untracked ||
        old.comparisonStatus !== entry.comparisonStatus ||
        affected(entry.path) ||
        (touched.size > 0 && (entry.oldPath || renameSources.has(entry.path)))
      )
        continue;
      retained.set(entry.path, counts);
    }
    return retained;
  }
  private rememberReview(
    lease: Lease,
    page: NativeWorkspaceChangePage,
    view: RepositoryStatus,
    stats?: LineStatistics,
  ) {
    if (
      !lease.snapshot ||
      !lease.coverage?.reliable ||
      lease.coverage !== lease.project?.coverage ||
      lease.coverage.revision !== lease.revision ||
      view.metadataTruncated ||
      page.review?.error ||
      !stats?.lineTotals
    )
      return;
    lease.snapshot.active++;
    this.dropCachedReview();
    this.cachedReview = { lease, page, entries: view.entries, stats, changed: new Set() };
  }
  private checkSessionScope(lease: Lease) {
    const now = this.current();
    if (
      !now ||
      (!this.executionRoot &&
        lease.rootUri !== undefined &&
        this.workspace(lease.scope.workspaceId)?.rootUri !== lease.rootUri) ||
      !sameChangeScope(lease.scope, now)
    )
      throw Error('workspace_changes_stale');
  }
  private rememberExecutionRoot(lease: Lease) {
    if (lease.rootUri && lease.rootRevision)
      this.observedExecutionRoot = {
        scope: { ...lease.scope },
        rootUri: lease.rootUri,
        revision: lease.rootRevision,
      };
  }
  private async checkExecutionRoot(lease: Lease) {
    this.check(lease);
    if (!this.executionRoot) return;
    const root = await this.executionRoot(lease.scope, lease.abort.signal).catch(
      (error: unknown) => {
        this.invalidateRelatedRead(lease);
        throw error;
      },
    );
    this.check(lease);
    if (
      root.rootUri !== lease.rootUri ||
      root.revision !== lease.rootRevision ||
      root.checkout?.identity !== lease.checkout?.identity
    ) {
      if (this.lease?.value === lease || [...this.details.values()].includes(lease))
        this.invalidateExecutionRoot();
      throw Error('workspace_changes_stale');
    }
    if (lease.checkout && lease.root) {
      const head = await this.git(
        lease,
        lease.root,
        ['rev-parse', '--verify', '--quiet', 'HEAD'],
        128,
        true,
      );
      if (head.code !== (lease.head ? 0 : 1) || (lease.head && head.text.trim() !== lease.head)) {
        this.invalidateRelatedRead(lease);
        throw Error('workspace_changes_stale');
      }
      if (lease.comparedRef) {
        const { ref, head } = lease.comparedRef;
        const current = await this.git(
          lease,
          lease.root,
          ['rev-parse', '--verify', '--quiet', ref],
          128,
          true,
        );
        if (current.code !== 0 || current.text.trim() !== head) {
          this.invalidateRelatedRead(lease);
          throw Error('workspace_changes_stale');
        }
      }
    }
  }
  private invalidateRelatedRead(lease: Lease) {
    const observed = this.lease?.value;
    if (
      lease.checkout &&
      observed?.publishedPage &&
      (observed === lease || [...this.details.values()].includes(lease))
    )
      this.invalidateExecutionRoot();
  }
  private async git(
    lease: RepositoryRead,
    cwd: string,
    args: string[],
    limit = STATUS_BYTES,
    original = false,
  ) {
    this.check(lease);
    const snapshot = original ? undefined : lease.snapshot;
    const sourceConfig = original && args[0] === 'config';
    const running = this.processes.start(
      'git',
      [
        '--no-pager',
        '-c',
        'core.hooksPath=/dev/null',
        '-c',
        'core.fsmonitor=false',
        ...(sourceConfig ? [] : ['-c', 'core.attributesFile=/dev/null']),
        ...args,
      ],
      {
        cwd,
        env: {
          PATH: process.env.PATH ?? '/usr/bin:/bin',
          SystemRoot: process.env.SystemRoot,
          GIT_TERMINAL_PROMPT: '0',
          GIT_OPTIONAL_LOCKS: '0',
          GIT_NO_LAZY_FETCH: '1',
          GIT_NO_REPLACE_OBJECTS: '1',
          HOME: sourceConfig ? process.env.HOME : undefined,
          USERPROFILE: sourceConfig ? process.env.USERPROFILE : undefined,
          XDG_CONFIG_HOME: sourceConfig ? process.env.XDG_CONFIG_HOME : undefined,
          GIT_CONFIG_NOSYSTEM: sourceConfig ? undefined : '1',
          GIT_CONFIG_GLOBAL: sourceConfig ? undefined : '/dev/null',
          GIT_LITERAL_PATHSPECS: '1',
          GIT_ATTR_NOSYSTEM: '1',
          ...(snapshot
            ? {
                GIT_DIR: snapshot.path,
                GIT_COMMON_DIR: snapshot.path,
                GIT_WORK_TREE: cwd,
                GIT_INDEX_FILE: lease.index ?? join(snapshot.path, 'index'),
                GIT_OBJECT_DIRECTORY: lease.privateObjects
                  ? join(snapshot.path, 'objects')
                  : snapshot.objects,
              }
            : {}),
        },
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      },
      {
        timeoutMs: 10000,
        timeoutError: 'workspace_changes_timeout',
        launchError: 'workspace_changes_git_unavailable',
      },
    );
    if (snapshot) snapshot.active++;
    const chunks: Buffer[] = [];
    let bytes = 0,
      errors = 0,
      truncated = false;
    const cancel = () => running.stop(Error('workspace_changes_stale'));
    lease.abort.signal.addEventListener('abort', cancel, { once: true });
    running.child.stdout!.on('data', (chunk: Buffer) => {
      const remaining = limit - bytes;
      if (remaining > 0) chunks.push(chunk.subarray(0, remaining));
      bytes += chunk.length;
      if (bytes > limit) {
        truncated = true;
        running.stop(Error('workspace_changes_limit'));
      }
    });
    running.child.stderr!.on('data', (chunk: Buffer) => {
      errors += chunk.length;
      if (errors > PATCH_BYTES) running.stop(Error('workspace_changes_error_limit'));
    });
    let code: number | null;
    try {
      code = await running.result;
    } catch (error) {
      if (!truncated) throw error;
      code = null;
    } finally {
      lease.abort.signal.removeEventListener('abort', cancel);
      if (snapshot) {
        snapshot.active--;
        if (snapshot.retired) retireSnapshot(snapshot);
      }
    }
    this.check(lease);
    return {
      code,
      // Streaming decode retains an incomplete trailing code point instead of replacing it.
      text: new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks), {
        stream: truncated,
      }),
      truncated,
    };
  }
  private async checkFilters(lease: RepositoryRead, root: string) {
    const filters = await this.git(
      lease,
      root,
      [
        'config',
        '--show-scope',
        '--name-only',
        '--null',
        '--get-regexp',
        '^filter\\..*\\.(clean|process)$',
      ],
      65536,
      true,
    );
    if (filters.truncated) throw Error('workspace_changes_filters_unsupported');
    if (filters.code === 1) return false;
    if (filters.code !== 0) throw Error('workspace_changes_metadata_unavailable');
    const records = filters.text.split('\0');
    if (
      process.platform !== 'win32' ||
      records.pop() !== '' ||
      records.length === 0 ||
      records.length % 2 !== 0 ||
      !records.every((record, index) =>
        index % 2 === 0 ? record === 'system' : /^filter\.lfs\.(clean|process)$/.test(record),
      )
    )
      throw Error('workspace_changes_filters_unsupported');
    return true;
  }

  /** Git for Windows registers LFS system-wide. Check usage with the isolated Git config. */
  private async checkSystemLfs(lease: RepositoryRead, root: string, paths?: string[]) {
    const result = paths
      ? await this.git(lease, root, ['check-attr', '-z', 'filter', '--', ...paths])
      : await this.git(
          lease,
          root,
          [
            '--no-literal-pathspecs',
            'ls-files',
            '-z',
            '--cached',
            '--others',
            '--exclude-standard',
            '--',
            ':(attr:filter=lfs)',
          ],
          1,
        );
    if (
      result.truncated ||
      (paths
        ? result.text.split('\0').some((value, index) => index % 3 === 2 && value === 'lfs')
        : result.text)
    )
      throw Error('workspace_changes_filters_unsupported');
    if (result.code !== 0) throw Error('workspace_changes_metadata_unavailable');
  }
  private async checkAttributes(lease: RepositoryRead, root: string) {
    const [info, configured] = await Promise.all([
      this.git(
        lease,
        root,
        ['rev-parse', '--path-format=absolute', '--git-path', 'info/attributes'],
        4096,
        true,
      ),
      this.git(lease, root, ['config', '--path', '--get', 'core.attributesfile'], 4096, true),
    ]);
    if (
      info.code !== 0 ||
      info.truncated ||
      ![0, 1].includes(configured.code ?? -1) ||
      configured.truncated
    )
      throw Error('workspace_changes_metadata_unavailable');
    const globalPath =
      configured.code === 0
        ? resolve(root, configured.text.replace(/\r?\n$/, ''))
        : join(
            process.env.XDG_CONFIG_HOME ||
              join(process.env.HOME || process.env.USERPROFILE || homedir(), '.config'),
            'git',
            'attributes',
          );
    for (const path of [info.text.replace(/\r?\n$/, ''), globalPath]) {
      try {
        const stat = await lstat(path);
        if (!stat.isFile() || stat.size) throw Error('workspace_changes_attributes_unsupported');
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
    }
  }
  private async readExclude(path: string) {
    let canonical: string;
    try {
      canonical = await realpath(path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw error;
    }
    if (this.protectedRoots.some((p) => inside(p, canonical)))
      throw Error('workspace_changes_protected_root');
    const handle = await open(canonical, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.size > 1024 * 1024)
        throw Error('workspace_changes_excludes_unsupported');
      const buffer = Buffer.alloc(stat.size + 1);
      let offset = 0;
      while (offset < buffer.length) {
        const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, offset);
        if (!bytesRead) break;
        offset += bytesRead;
      }
      if (offset > stat.size) throw Error('workspace_changes_excludes_unsupported');
      return buffer.subarray(0, offset);
    } finally {
      await handle.close();
    }
  }
  /** Never load source config or info/attributes in a command that inspects worktree bytes. */
  private async snapshotGit(
    lease: RepositoryRead,
    root: string,
    managed?: { gitDirectory: string; commonDirectory: string },
  ) {
    const discover = async (args: string[]) => {
      const value = await this.git(lease, root, ['rev-parse', ...args], 4096);
      if (value.code !== 0 || value.truncated)
        throw Error('workspace_changes_metadata_unavailable');
      return value.text.replace(/\r?\n$/, '');
    };
    const scalarKeys: Record<string, readonly string[]> = {
      filemode: ['true', 'false'],
      ignorecase: ['true', 'false'],
      symlinks: ['true', 'false'],
      autocrlf: ['true', 'false', 'input'],
      eol: ['lf', 'crlf', 'native'],
    };
    const [systemLfs, , scalars, format, shared, infoExclude, excludes, index, objects] =
      await Promise.all([
        this.checkFilters(lease, root),
        this.checkAttributes(lease, root),
        Promise.all(
          Object.entries(scalarKeys).map(async ([key, allowed]) => {
            const value = await this.git(
              lease,
              root,
              ['config', '--get', `core.${key}`],
              128,
              true,
            );
            if (value.code === 1) return '';
            const scalar = value.text.trim().toLowerCase();
            if (value.code !== 0 || value.truncated || !allowed.includes(scalar))
              throw Error('workspace_changes_config_unsupported');
            return `${key} = ${scalar}\n`;
          }),
        ),
        discover(['--show-object-format']),
        discover(['--shared-index-path']),
        discover(['--path-format=absolute', '--git-path', 'info/exclude']).then((path) =>
          this.readExclude(path),
        ),
        this.git(lease, root, ['config', '--path', '--get', 'core.excludesfile'], 4096, true),
        discover(['--path-format=absolute', '--git-path', 'index']),
        discover(['--path-format=absolute', '--git-path', 'objects']).then((path) =>
          realpath(path),
        ),
      ]);
    const scalarConfig = scalars.join('');
    if (!['sha1', 'sha256'].includes(format))
      throw Error('workspace_changes_unsupported_repository');
    if (shared) throw Error('workspace_changes_split_index_unsupported');
    if (![0, 1].includes(excludes.code ?? -1) || excludes.truncated)
      throw Error('workspace_changes_excludes_unsupported');
    const globalExcludePath =
      excludes.code === 0
        ? resolve(root, excludes.text.replace(/\r?\n$/, ''))
        : join(
            process.env.XDG_CONFIG_HOME ||
              join(process.env.HOME || process.env.USERPROFILE || homedir(), '.config'),
            'git',
            'ignore',
          );
    const globalExclude = await this.readExclude(globalExcludePath);
    if (this.protectedRoots.some((p) => inside(p, objects) || inside(p, index)))
      throw Error('workspace_changes_protected_root');
    if (
      managed &&
      (relative(join(managed.gitDirectory, 'index'), index) !== '' ||
        relative(join(managed.commonDirectory, 'objects'), objects) !== '')
    )
      throw Error('workspace_changes_unsafe_root');
    let indexBytes: Buffer | undefined;
    try {
      const handle = await open(index, constants.O_RDONLY | constants.O_NOFOLLOW);
      try {
        const stat = await handle.stat();
        const limit = 16 * 1024 * 1024;
        if (!stat.isFile() || stat.size > limit) throw Error('workspace_changes_index_too_large');
        const buffer = Buffer.alloc(Math.min(stat.size + 1, limit + 1));
        let offset = 0;
        while (offset < buffer.length) {
          const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, offset);
          if (!bytesRead) break;
          offset += bytesRead;
        }
        if (offset > stat.size || offset > limit) throw Error('workspace_changes_index_too_large');
        indexBytes = buffer.subarray(0, offset);
      } finally {
        await handle.close();
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    this.check(lease);
    const path = await mkdtemp(join(tmpdir(), 'kite-git-observation-'));
    const snapshot: GitSnapshot = { path, objects, active: 1, retired: false };
    lease.snapshot = snapshot;
    try {
      this.check(lease);
      await mkdir(join(path, 'refs'));
      await mkdir(join(path, 'objects'));
      await mkdir(join(path, 'info'));
      if (infoExclude) await writeFile(join(path, 'info', 'exclude'), infoExclude, { mode: 0o600 });
      await writeFile(join(path, 'global-exclude'), globalExclude ?? Buffer.alloc(0), {
        mode: 0o600,
      });
      await writeFile(
        join(path, 'config'),
        `[core]\nrepositoryformatversion = ${format === 'sha256' ? 1 : 0}\nbare = false\nfilemode = ${process.platform !== 'win32'}\n${scalarConfig}excludesfile = ${JSON.stringify(join(path, 'global-exclude'))}\n${format === 'sha256' ? '[extensions]\nobjectformat = sha256\n' : ''}`,
        { mode: 0o600 },
      );
      await writeFile(
        join(path, 'HEAD'),
        lease.head ? `${lease.head}\n` : 'ref: refs/heads/unborn\n',
        { mode: 0o600 },
      );
      if (indexBytes) await writeFile(join(path, 'index'), indexBytes, { mode: 0o600 });
      if (systemLfs) await this.checkSystemLfs(lease, root);
      this.check(lease);
    } catch (error) {
      snapshot.retired = true;
      throw error;
    } finally {
      snapshot.active--;
      if (snapshot.retired) retireSnapshot(snapshot);
    }
  }
  async list(
    input: {
      generation: number;
      viewSelection: number;
      readId: string;
      knownReadId?: string;
      review?: NativeWorkspaceReviewRequest;
      side?: NativeWorkspaceChangeSide;
    },
    deferLargeStats = false,
  ): Promise<NativeWorkspaceChangePage> {
    const scope = this.current();
    if (
      !scope ||
      scope.generation !== input.generation ||
      scope.viewSelection !== input.viewSelection
    )
      throw Error('workspace_changes_stale');
    const previousLease = this.lease?.value;
    this.release(false);
    const lease: Lease = {
      scope: {
        generation: scope.generation,
        viewSelection: scope.viewSelection,
        storeId: scope.storeId,
        sessionId: scope.sessionId,
        workspaceId: scope.workspaceId,
      },
      abort: new AbortController(),
      entries: new Map(),
      requestedReview: input.review,
    };
    lease.checkScope = () => this.checkSessionScope(lease);
    this.lease = { readId: input.readId, value: lease };
    try {
      const workspace = this.workspace(scope.workspaceId);
      if (!workspace) throw Error('workspace_changes_unavailable');
      const selected = this.executionRoot
        ? await this.executionRoot(scope, lease.abort.signal)
        : { rootUri: workspace.rootUri, revision: undefined, checkout: undefined };
      this.check(lease);
      lease.rootUri = selected.rootUri;
      if (selected.revision !== undefined) {
        lease.rootRevision = selected.revision;
        lease.checkout = selected.checkout;
        if (selected.rootUri !== workspace.rootUri) lease.boundWorktreeSource = workspace.rootUri;
        const previous = this.observedExecutionRoot;
        if (
          previous &&
          sameChangeScope(previous.scope, scope) &&
          (previous.rootUri !== selected.rootUri || previous.revision !== selected.revision)
        ) {
          this.invalidateExecutionRoot();
          throw Error('workspace_changes_stale');
        }
      }
      const project = this.projectFor(scope.workspaceId, selected.rootUri);
      if (project) {
        lease.project = project;
        project.refreshDeferred = false;
        this.projectQueue.delete(project);
        project.read?.abort.abort();
      }
      lease.coverage = project?.coverage;
      lease.revision = lease.coverage?.revision;
      const cached = this.comparableCache(lease);
      const appendHistory =
        cached?.page.review?.historyHasMore &&
        !!input.review &&
        input.review.historyLimit > (cached.lease.requestedReview?.historyLimit ?? 0);
      if (
        cached?.changed?.size === 0 &&
        cached.lease.snapshot &&
        cached.lease.root &&
        (appendHistory || cached.lease.requestedReview?.historyLimit === input.review?.historyLimit)
      ) {
        const root = cached.lease.root;
        const stat = await lstat(root, { bigint: true });
        if (
          `${stat.dev}:${stat.ino}` === cached.lease.identity &&
          (await realpath(root)) === root &&
          lease.coverage?.reliable &&
          lease.coverage.revision === lease.revision
        ) {
          this.check(lease);
          Object.assign(lease, {
            root,
            snapshot: cached.lease.snapshot,
            identity: cached.lease.identity,
            head: cached.lease.head,
            comparison: cached.lease.comparison,
            projectStatusReady: true,
          });
          lease.snapshot!.retired = false;
          const previousId = cached.page.readId;
          const reuseIds = input.knownReadId === previousId;
          const entries = reuseIds
            ? cached.page.entries
            : cached.page.entries.map((entry) => ({ ...entry, changeId: randomUUID() }));
          lease.reusedFileIds = reuseIds;
          for (const entry of entries) lease.entries.set(entry.changeId, entry);
          if (project?.watchedPaths) this.watchList(lease, input.readId, ...project.watchedPaths);
          this.rememberExecutionRoot(lease);
          let review = cached.page.review;
          if (appendHistory && review && input.review) {
            const older = await this.readCommitHistory(
              lease,
              input.review.historyLimit,
              review.commits.length,
            );
            review = { ...review, ...older, commits: [...review.commits, ...older.commits] };
          }
          this.check(lease);
          lease.observationReady?.();
          const page = {
            ...cached.page,
            review,
            entries,
            readId: input.readId,
            scope: lease.scope,
          };
          cached.page = page;
          cached.lease = lease;
          return reuseIds ? { ...page, entries: [], reusedReadId: previousId } : page;
        }
      }
      const status = await this.readRepository(
        lease,
        selected.rootUri,
        (root, gitDir, common) => {
          if (project) {
            project.watchedPaths = [root, gitDir, common];
            this.watchProject(project);
          }
          if (lease.coverage !== project?.coverage) {
            lease.coverage = project?.coverage;
            lease.revision = lease.coverage?.revision;
          }
          this.watchList(lease, input.readId, root, gitDir, common);
        },
        project && ((branch) => this.publishProjectBranch(project, branch)),
      );
      const compareWorkspace = !input.review || input.review.comparison.kind === 'worktree';
      const publishWorkspace = compareWorkspace || !deferLargeStats || !status.repository;
      const workspaceStatsPending =
        deferLargeStats && compareWorkspace && status.entries.length >= DEFER_LINE_STATS_AT;
      const workspaceStats =
        !workspaceStatsPending &&
        status.repository &&
        !status.headUnavailable &&
        (compareWorkspace || (publishWorkspace && project && !status.metadataTruncated))
          ? await this.readLineStats(
              lease,
              status.entries,
              this.retainLineCounts(lease, status.entries, this.comparableCache(lease)),
            )
          : undefined;
      await this.checkExecutionRoot(lease);
      this.rememberExecutionRoot(lease);
      if (project && publishWorkspace) {
        lease.projectStatusReady = !workspaceStatsPending;
        if (!workspaceStatsPending || !project.status?.lineTotals) {
          this.publishProjectList(
            project,
            status,
            status.metadataTruncated ? undefined : workspaceStats?.lineTotals,
          );
        }
      }
      const comparison =
        input.review && status.repository
          ? await this.readReview(lease, status, input.review)
          : undefined;
      const view = { ...status, ...comparison };
      const { metadataTruncated, entries: allEntries, ...page } = view;
      const previous = this.comparableCache(lease);
      const retained = this.retainLineCounts(lease, allEntries, previous);
      const priorIds =
        previous && input.knownReadId === previous.page.readId && retained?.size
          ? new Map(previous.page.entries.map(({ path, changeId }) => [path, changeId]))
          : undefined;
      const entries = allEntries.slice(0, WORKSPACE_CHANGE_LIMIT).map((entry) => {
        const changeId = retained?.has(entry.path) ? priorIds?.get(entry.path) : undefined;
        return changeId ? { ...entry, changeId } : entry;
      });
      lease.reusedFileIds = !!priorIds;
      for (const entry of entries) lease.entries.set(entry.changeId, entry);
      const lineStatsPending =
        deferLargeStats &&
        view.repository &&
        !view.review?.error &&
        view.entries.length >= DEFER_LINE_STATS_AT;
      if (lineStatsPending) lease.deferredLineStats = { view, publishWorkspace: compareWorkspace };
      const stats = compareWorkspace
        ? workspaceStats
        : view.repository && !view.headUnavailable && !view.review?.error && !lineStatsPending
          ? await this.readLineStats(lease, view.entries, retained)
          : undefined;
      if (comparison) await this.checkExecutionRoot(lease);
      lease.observationReady?.();
      const published: NativeWorkspaceChangePage = {
        ...page,
        ...(!metadataTruncated && !page.review?.error && { totalCount: allEntries.length }),
        truncated: metadataTruncated || entries.length < allEntries.length,
        entries: stats
          ? entries.map((entry) => {
              const lineCounts = stats.lineCounts.get(entry.path);
              return lineCounts ? { ...entry, lineCounts } : entry;
            })
          : entries,
        ...(stats?.lineTotals && !metadataTruncated && { lineTotals: stats.lineTotals }),
        ...(lineStatsPending && { lineStatsPending: true }),
        ...(priorIds && previous && { retainedReadId: previous.page.readId }),
        kind: 'workspaceChanges.page',
        observationBinding: true,
        readId: input.readId,
        scope: lease.scope,
        ...(input.side && { side: input.side }),
        executionRootUri: selected.rootUri,
        executionRootRevision: lease.rootRevision,
      };
      lease.publishedPage = published;
      if (!lineStatsPending) this.rememberReview(lease, published, view, stats);
      return published;
    } catch (error) {
      if (this.lease?.value === lease) this.release();
      throw error;
    } finally {
      if (previousLease?.project !== lease.project) this.resumeProjectRead(previousLease);
    }
  }

  private watchList(lease: Lease, readId: string, root: string, gitDir: string, common: string) {
    if (!this.changed) return;
    this.observe(lease, root, gitDir, common, () =>
      this.changed?.({
        kind: 'workspaceChanges.changed',
        generation: lease.scope.generation,
        readId,
        scope: lease.scope,
      }),
    );
  }

  lineStats(readId: string): Promise<NativeWorkspaceChangeLineStats> {
    const observation = this.lease;
    const lease = observation?.value;
    const pending = lease?.deferredLineStats;
    if (!lease || observation.readId !== readId || !pending) throw Error('workspace_changes_stale');
    this.check(lease);
    pending.result ??= this.readDeferredLineStats(lease, readId, pending);
    return pending.result;
  }

  private async readDeferredLineStats(
    lease: Lease,
    readId: string,
    { view, publishWorkspace }: NonNullable<Lease['deferredLineStats']>,
  ): Promise<NativeWorkspaceChangeLineStats> {
    await this.checkExecutionRoot(lease);
    const stats = await this.readLineStats(
      lease,
      view.entries,
      this.retainLineCounts(lease, view.entries, this.comparableCache(lease)),
    );
    await this.checkExecutionRoot(lease);
    const lineTotals = view.metadataTruncated ? undefined : stats?.lineTotals;
    if (lease.publishedPage && stats) {
      const page = lease.publishedPage;
      this.rememberReview(
        lease,
        {
          ...page,
          lineStatsPending: undefined,
          lineTotals,
          entries: page.entries.map((entry) => {
            const lineCounts = stats.lineCounts.get(entry.path);
            return lineCounts ? { ...entry, lineCounts } : entry;
          }),
        },
        view,
        stats,
      );
    }
    if (publishWorkspace && lease.project) {
      lease.projectStatusReady = true;
      this.publishProjectList(lease.project, view, lineTotals);
    }
    return {
      kind: 'workspaceChanges.lineStats',
      readId,
      lineTotals,
      lineCounts: Object.fromEntries(
        [...lease.entries.values()].flatMap(({ changeId, path }) => {
          const counts = stats?.lineCounts.get(path);
          return counts ? [[changeId, counts]] : [];
        }),
      ),
    };
  }
  private async readGitCommonDirectory(read: RepositoryRead, path: string) {
    const result = await this.git(read, path, [
      'rev-parse',
      '--path-format=absolute',
      '--git-common-dir',
    ]);
    if (result.code !== 0 || result.truncated) throw Error('workspace_changes_unavailable');
    return realpath(result.text.replace(/\r?\n$/, ''));
  }

  private async readRepository(
    lease: RepositoryRead,
    rootUri: string,
    watchRepository?: (root: string, gitDir: string, common: string) => void,
    showBranch?: (branch: RepositoryBranch) => void,
  ): Promise<RepositoryStatus> {
    const uri = new URL(rootUri);
    if (uri.protocol !== 'file:' || (uri.hostname && uri.hostname !== 'localhost'))
      throw Error('workspace_changes_unavailable');
    const path = fileURLToPath(uri);
    if ((await realpath(path)) !== path) throw Error('workspace_changes_path_changed');
    let marker: string | undefined;
    for (let dir = path; ; dir = dirname(dir)) {
      try {
        await lstat(join(dir, '.git'));
        marker = dir;
        break;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
      if (dirname(dir) === dir) break;
    }
    const page: RepositoryStatus = { repository: false, entries: [], metadataTruncated: false };
    this.check(lease);
    if (!marker) {
      if (lease.checkout) throw Error('workspace_changes_related_changed');
      return page;
    }
    if (lease.checkout && marker !== path) throw Error('workspace_changes_related_changed');
    // A Service-bound checkout can live under the private home directory. Only
    // its exact checkout and ordinary .git pointer are part of this exception.
    const parent = dirname(marker);
    const managedSource =
      marker === path &&
      (relative(this.managedWorktreeDirectory, parent) === '' ||
        (process.platform === 'win32' &&
          relative(join(this.managedWorktreeDirectory, 'new-conversation'), parent) === '')) &&
      managedWorktreeName.test(basename(marker)) &&
      this.protectedRoots.includes(this.privateDataDirectory)
        ? lease.boundWorktreeSource
        : undefined;
    // Refuse broad roots containing private data, even when a selected project is a subdirectory.
    if (
      this.protectedRoots.some(
        (p) =>
          inside(marker!, p) ||
          (inside(p, marker!) && !(managedSource && p === this.privateDataDirectory)),
      )
    )
      throw Error('workspace_changes_protected_root');
    const markerPath = await realpath(join(marker, '.git'));
    if (managedSource && relative(join(marker, '.git'), markerPath) !== '')
      throw Error('workspace_changes_unsafe_root');
    if (
      this.protectedRoots.some(
        (p) => inside(p, markerPath) && !(managedSource && p === this.privateDataDirectory),
      )
    )
      throw Error('workspace_changes_protected_root');
    let worktreeMetadata = markerPath;
    let managedCommon: string | undefined;
    const markerStat = await lstat(markerPath);
    if (markerStat.isFile()) {
      const pointer = await readGitPointer(markerPath);
      if (!pointer.startsWith('gitdir: ')) throw Error('workspace_changes_unsafe_root');
      const declaredMetadata = resolve(marker, pointer.slice(8));
      const metadata = await realpath(declaredMetadata);
      worktreeMetadata = metadata;
      if (this.protectedRoots.some((p) => inside(p, metadata)))
        throw Error('workspace_changes_protected_root');
      if (managedSource) {
        if (relative(metadata, declaredMetadata) !== '')
          throw Error('workspace_changes_unsafe_root');
        const backlink = await readGitPointer(join(metadata, 'gitdir'));
        const common = await realpath(
          resolve(metadata, await readGitPointer(join(metadata, 'commondir'))),
        );
        if (this.protectedRoots.some((p) => inside(p, common)))
          throw Error('workspace_changes_protected_root');
        if (
          relative(resolve(metadata, backlink), markerPath) !== '' ||
          relative(dirname(metadata), join(common, 'worktrees')) !== ''
        )
          throw Error('workspace_changes_unsafe_root');
        const sourceCommon =
          lease.checkout?.commonDir ??
          (await this.readGitCommonDirectory(lease, fileURLToPath(managedSource)));
        if (relative(sourceCommon, common) !== '') throw Error('workspace_changes_unsafe_root');
        managedCommon = common;
      }
    } else if (managedSource || !markerStat.isDirectory())
      throw Error('workspace_changes_unsafe_root');
    const rootResult = await this.git(lease, path, ['rev-parse', '--show-toplevel']);
    if (rootResult.code !== 0 || rootResult.truncated) throw Error('workspace_changes_unavailable');
    const root = normalize(rootResult.text.replace(/\r?\n$/, ''));
    if (root !== marker || (await realpath(root)) !== root || !inside(root, path))
      throw Error('workspace_changes_unsafe_root');
    const metadataRoot = await this.readGitCommonDirectory(lease, root);
    if (managedCommon && relative(managedCommon, metadataRoot) !== '')
      throw Error('workspace_changes_unsafe_root');
    if (this.protectedRoots.some((p) => inside(p, metadataRoot)))
      throw Error('workspace_changes_protected_root');
    lease.root = root;
    watchRepository?.(root, worktreeMetadata, metadataRoot);
    const identity = await lstat(root, { bigint: true });
    if (
      lease.checkout &&
      (checkoutIdentity(identity) !== lease.checkout.identity ||
        relative(metadataRoot, lease.checkout.commonDir) !== '' ||
        checkoutIdentity(await lstat(metadataRoot, { bigint: true })) !==
          lease.checkout.commonIdentity)
    )
      throw Error('workspace_changes_related_changed');
    lease.identity = `${identity.dev}:${identity.ino}`;
    const [head, branch] = await Promise.all([
      this.git(lease, root, ['rev-parse', '--verify', '--quiet', 'HEAD']),
      this.git(lease, root, ['symbolic-ref', '--quiet', '--short', 'HEAD'], 4096),
    ]);
    if (head.code === 0 && /^[a-f0-9]{40,64}\n?$/.test(head.text)) lease.head = head.text.trim();
    else if (head.code !== 1) throw Error('workspace_changes_head_unavailable');
    if (branch.code === 0 && !branch.truncated && branch.text.trim())
      page.branch = branch.text.trim();
    else if (branch.code === 1 && lease.head) page.detached = true;
    this.check(lease);
    showBranch?.({
      branch: page.branch,
      detached: page.detached,
      headUnavailable: lease.head ? undefined : true,
    });
    page.repository = true;
    page.repositoryIdentity = createHash('sha256')
      .update(JSON.stringify([lease.rootUri, lease.rootRevision, root, lease.identity]))
      .digest('hex');
    if (lease.checkout && !lease.head) {
      page.headUnavailable = true;
      page.metadataTruncated = true;
      return page;
    }
    await this.snapshotGit(
      lease,
      root,
      managedCommon
        ? { gitDirectory: worktreeMetadata, commonDirectory: managedCommon }
        : undefined,
    );
    const status = await this.git(lease, root, [
      'status',
      '--porcelain=v1',
      '-z',
      '--untracked-files=all',
      '--ignore-submodules=all',
    ]);
    if (status.code !== 0 && !status.truncated) throw Error('workspace_changes_unavailable');
    const records = status.text.split('\0');
    records.pop();
    const stagedRemovals = new Map<string, NativeWorkspaceChange>();
    for (let i = 0; i < records.length; i++) {
      const record = records[i]!;
      if (record.length < 4 || record[2] !== ' ') throw Error('workspace_changes_invalid_status');
      const entry: NativeWorkspaceChange = {
        changeId: randomUUID(),
        path: record.slice(3),
        indexStatus: record[0]!,
        worktreeStatus: record[1]!,
        untracked: record.startsWith('??'),
      };
      if (/[RC]/.test(record.slice(0, 2))) {
        entry.oldPath = records[++i];
        if (!entry.oldPath) {
          page.metadataTruncated = true;
          break;
        }
      }
      if (
        ![entry.path, ...(entry.oldPath ? [entry.oldPath] : [])].every((p) =>
          validChangePath(root, p),
        )
      )
        throw Error('workspace_changes_invalid_path');
      const removed = entry.untracked ? stagedRemovals.get(entry.path) : undefined;
      if (removed) {
        removed.untracked = true;
        removed.worktreeStatus = '?';
        continue;
      }
      if (entry.indexStatus === 'D') stagedRemovals.set(entry.path, entry);
      page.entries.push(entry);
    }
    await Promise.all([
      this.checkFilters(lease, root).then((systemLfs) =>
        systemLfs ? this.checkSystemLfs(lease, root) : undefined,
      ),
      this.checkAttributes(lease, root),
    ]);
    page.metadataTruncated ||= status.truncated;
    return page;
  }

  private async readCommitHistory(lease: RepositoryRead, historyLimit: number, skip = 0) {
    const remaining = historyLimit - skip;
    const log = lease.head
      ? await this.git(
          lease,
          lease.root!,
          [
            'log',
            '--no-decorate',
            '--no-notes',
            '--no-show-signature',
            '--no-color',
            '--encoding=UTF-8',
            `--max-count=${remaining + 1}`,
            `--skip=${skip}`,
            '-z',
            '--format=%H%x00%ct%x00%an%x00%s',
            lease.head,
            '--',
          ],
          STATUS_BYTES,
          true,
        )
      : undefined;
    if (log && log.code !== 0 && !log.truncated)
      throw Error('workspace_changes_history_unavailable');
    const records = log ? log.text.split('\0') : [];
    records.pop();
    const commits: NativeWorkspaceReview['commits'] = [];
    for (let i = 0; i + 3 < records.length && commits.length < remaining; i += 4) {
      const [id, seconds, author, subject] = records.slice(i, i + 4) as [
        string,
        string,
        string,
        string,
      ];
      const timestamp = Number(seconds) * 1000;
      if (!objectId.test(id) || !Number.isSafeInteger(timestamp) || Math.abs(timestamp) > 8.64e15)
        throw Error('workspace_changes_history_unavailable');
      commits.push({ id, author: author.slice(0, 240), subject: subject.slice(0, 512), timestamp });
    }
    const hasMore = records.length > remaining * 4;
    return {
      commits,
      historyHasMore: hasMore && !log?.truncated && historyLimit < WORKSPACE_HISTORY_LIMIT,
      historyTruncated:
        !!log && (log.truncated || (hasMore && historyLimit >= WORKSPACE_HISTORY_LIMIT)),
    };
  }

  private async readReview(
    lease: Lease,
    workspace: RepositoryStatus,
    { comparison, historyLimit }: NativeWorkspaceReviewRequest,
  ): Promise<
    Pick<NativeWorkspaceChangePage, 'review'> &
      Pick<RepositoryStatus, 'entries' | 'metadataTruncated'>
  > {
    const root = lease.root!;
    const [refs, history] = await Promise.all([
      this.git(
        lease,
        root,
        [
          'for-each-ref',
          '--format=%(objectname)%09%(refname)%09%(symref)',
          'refs/heads',
          'refs/remotes',
        ],
        STATUS_BYTES,
        true,
      ),
      this.readCommitHistory(lease, historyLimit),
    ]);
    if (refs.code !== 0 && !refs.truncated) throw Error('workspace_changes_history_unavailable');
    const refsByName = new Map<string, string>();
    let branchesTruncated = refs.truncated;
    const refLines = refs.text.split('\n');
    refLines.pop();
    for (const line of refLines) {
      const [id, ref, symbolic] = line.replace(/\r$/, '').split('\t');
      if (id && ref && !symbolic && objectId.test(id) && ref.length <= 1024) {
        if (refsByName.size === 1000) {
          branchesTruncated = true;
          break;
        }
        refsByName.set(ref, id);
      }
    }
    const review: NativeWorkspaceReview = {
      comparison,
      branches: [...refsByName.keys()].map((ref) => ({
        ref,
        name: ref.replace(/^refs\/(heads|remotes)\//, ''),
      })),
      ...history,
      branchesTruncated,
    };
    const failure = (error: NonNullable<NativeWorkspaceReview['error']>) => ({
      review: { ...review, error },
      entries: [],
      metadataTruncated: false,
    });
    if (comparison.kind === 'worktree')
      return { review, entries: workspace.entries, metadataTruncated: workspace.metadataTruncated };
    if (comparison.kind === 'branch') {
      const target = refsByName.get(comparison.ref);
      if (!target) return failure('branch_unavailable');
      if (!lease.head) return failure('no_common_base');
      const base = await this.git(lease, root, ['merge-base', lease.head, target], 128, true);
      if (base.code === 1) return failure('no_common_base');
      if (base.code !== 0 || base.truncated || !objectId.test(base.text.trim()))
        return failure('comparison_unavailable');
      lease.comparison = { base: base.text.trim() };
      if (lease.checkout) lease.comparedRef = { ref: comparison.ref, head: target };
    } else {
      if (!review.commits.some(({ id }) => id === comparison.id))
        return failure('commit_unavailable');
      const parents = await this.git(
        lease,
        root,
        [
          'show',
          '--no-patch',
          '--no-notes',
          '--no-show-signature',
          '--format=%P',
          comparison.id,
          '--',
        ],
        STATUS_BYTES,
      );
      const base = parents.text.trim().split(' ')[0] || undefined;
      if (parents.code !== 0 || parents.truncated || (base && !objectId.test(base)))
        return failure('comparison_unavailable');
      lease.comparison = { base, commit: comparison.id };
    }
    const diff = await this.reviewDiff(lease, ['--name-status', '-z', '--find-renames', '-l1000']);
    if (diff.code !== 0 && !diff.truncated) return failure('comparison_unavailable');
    const fields = diff.text.split('\0');
    fields.pop();
    const untracked = new Map(
      workspace.entries.filter((entry) => entry.untracked).map((entry) => [entry.path, entry]),
    );
    const entries: NativeWorkspaceChange[] = [];
    const metadataTruncated =
      diff.truncated || (comparison.kind === 'branch' && workspace.metadataTruncated);
    for (let i = 0; i < fields.length; ) {
      const status = fields[i++] ?? '';
      const renamed = /^[RC]/.test(status);
      const oldPath = renamed ? fields[i++] : undefined;
      const path = fields[i++];
      if (!path && diff.truncated) break;
      if (
        !/^[ACDMRTUXB]\d*$/.test(status) ||
        !path ||
        !validChangePath(root, path) ||
        (renamed && (!oldPath || !validChangePath(root, oldPath)))
      )
        throw Error('workspace_changes_invalid_status');
      const replacement = comparison.kind === 'branch' && status === 'D' && untracked.has(path);
      entries.push({
        changeId: randomUUID(),
        path,
        oldPath,
        indexStatus: replacement ? 'D' : ' ',
        worktreeStatus: replacement ? '?' : ' ',
        untracked: replacement,
        comparisonStatus: replacement ? 'M' : status[0],
      });
      untracked.delete(path);
    }
    if (comparison.kind === 'branch') {
      for (const entry of untracked.values()) {
        // The merge base may predate a staged deletion. In that case the current file is an addition.
        entries.push({ ...entry, indexStatus: '?', comparisonStatus: 'A' });
      }
    }
    return { review, entries, metadataTruncated };
  }

  private async readLineStats(
    lease: RepositoryRead,
    entries: readonly NativeWorkspaceChange[],
    retained?: Map<string, FileLineCounts>,
  ): Promise<LineStatistics | undefined> {
    const { root, snapshot } = lease;
    if (!root || !snapshot) return;
    const temporaryFiles: string[] = [];
    snapshot.active++;
    try {
      let measured = retained ? entries.filter(({ path }) => !retained.has(path)) : entries;
      if (!lease.comparison?.commit) {
        const verified: NativeWorkspaceChange[] = [];
        // Reuse canonical parent checks only within this scan. Every file is still lstat'd.
        const directoryChecks = new Map<string, Promise<boolean | undefined>>();
        for (let index = 0; index < measured.length; index += LINE_STAT_PREFLIGHT_BATCH) {
          this.check(lease);
          const batch = measured.slice(index, index + LINE_STAT_PREFLIGHT_BATCH);
          const files = await Promise.all(
            batch.map(async (entry) => {
              if (/U|^AA$|^DD$/.test(entry.indexStatus + entry.worktreeStatus)) return;
              const file = await workspaceFile(root, entry.path, directoryChecks);
              if (file.kind === 'unsupported' || (entry.untracked && file.kind === 'missing'))
                return;
              if (
                entry.oldPath &&
                (await workspaceFile(root, entry.oldPath, directoryChecks)).kind === 'unsupported'
              )
                return;
              return entry;
            }),
          );
          for (const file of files) if (file) verified.push(file);
        }
        measured = verified;
      }
      const summarize = (stats: Awaited<ReturnType<typeof collectLineStats>>) => {
        if (!stats) return;
        const raw = retained ? new Map([...retained, ...stats]) : stats;
        const lineCounts = new Map<string, NativeWorkspaceLineCounts>();
        let added = 0;
        let removed = 0;
        for (const [path, counts] of raw) {
          added += counts.added;
          removed += counts.removed;
          if (!counts.binary)
            lineCounts.set(path, { added: counts.added, removed: counts.removed });
        }
        return {
          raw,
          lineCounts,
          lineTotals:
            raw.size === entries.length &&
            Number.isSafeInteger(added) &&
            Number.isSafeInteger(removed)
              ? { added, removed }
              : undefined,
        };
      };
      if (!measured.length) return summarize(new Map());
      if (lease.comparison?.commit) {
        return summarize(
          await collectLineStats(measured, (options, paths) =>
            this.reviewDiff(lease, options, paths),
          ),
        );
      }
      const untracked = measured.filter(({ untracked }) => untracked).map(({ path }) => path);
      const observation: RepositoryRead = { ...lease };
      if (untracked.length) {
        // Mark new paths in a disposable index so Git compares their actual content along
        // with tracked changes. Route any object writes to the private directory as well.
        if (/[\r\n]/.test(snapshot.objects)) return;
        await mkdir(join(snapshot.path, 'objects', 'info'), { recursive: true });
        await writeFile(
          join(snapshot.path, 'objects', 'info', 'alternates'),
          `${snapshot.objects}\n`,
        );
        observation.privateObjects = true;
        const statsId = randomUUID();
        observation.index = join(snapshot.path, `line-stats-index-${statsId}`);
        temporaryFiles.push(observation.index);
        try {
          await copyFile(join(snapshot.path, 'index'), observation.index);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        }
        const pathspec = join(snapshot.path, `line-stats-paths-${statsId}`);
        temporaryFiles.push(pathspec);
        await writeFile(pathspec, `${untracked.join('\0')}\0`);
        const marked = await this.git(observation, root, [
          'add',
          '--intent-to-add',
          `--pathspec-from-file=${pathspec}`,
          '--pathspec-file-nul',
        ]);
        if (marked.code !== 0 || marked.truncated) return;
      }
      let base = lease.comparison?.base ?? lease.head;
      if (!base) {
        const empty = await this.git(
          observation,
          root,
          ['hash-object', '-t', 'tree', '--stdin'],
          128,
        );
        if (empty.code !== 0 || empty.truncated || !objectId.test(empty.text.trim())) return;
        base = empty.text.trim();
      }
      const baseline = base;
      return summarize(
        await collectLineStats(measured, (options, paths) =>
          this.git(observation, root, [
            'diff',
            '--no-ext-diff',
            '--no-textconv',
            '--no-color',
            '--ignore-submodules=all',
            ...options,
            baseline,
            '--',
            ...paths,
          ]),
        ),
      );
    } catch {
      this.check(lease);
      return undefined;
    } finally {
      await Promise.all(temporaryFiles.map((path) => rm(path, { force: true }).catch(() => {})));
      snapshot.active--;
      if (snapshot.retired) retireSnapshot(snapshot);
    }
  }

  private reviewDiff(
    lease: RepositoryRead,
    options: string[],
    paths: string[] = [],
    limit = STATUS_BYTES,
  ) {
    const { base, commit } = lease.comparison!;
    return this.git(
      lease,
      lease.root!,
      [
        ...(base ? ['diff'] : ['diff-tree', '--root', '-r', '--no-commit-id']),
        '--no-ext-diff',
        '--no-textconv',
        '--no-color',
        '--ignore-submodules=all',
        ...options,
        ...(base ? [base] : []),
        ...(commit ? [commit] : []),
        '--',
        ...paths,
      ],
      limit,
    );
  }
  async detail(
    readId: string,
    changeId: string,
    observationId?: string,
  ): Promise<NativeWorkspaceChangeDetail> {
    const observation = this.lease;
    if (
      (observationId !== undefined || observation?.value.reusedFileIds) &&
      observation?.readId !== observationId
    )
      throw Error('workspace_changes_stale');
    const source = observation?.value;
    if (!source?.entries.has(changeId)) throw Error('workspace_changes_stale');
    this.check(source);
    // The panel displays one file at a time; switching aborts the former read, not the list.
    for (const previous of this.details.values()) previous.abort.abort();
    this.details.clear();
    const lease: Lease = { ...source, abort: new AbortController() };
    this.details.set(readId, lease);
    try {
      await this.checkExecutionRoot(lease);
      const result = await this.readDetail(lease, readId, changeId);
      await this.checkExecutionRoot(lease);
      return result;
    } finally {
      lease.abort.abort();
      if (this.details.get(readId) === lease) this.details.delete(readId);
      if (lease.index) await rm(lease.index, { force: true });
    }
  }
  private async readDetail(
    lease: Lease,
    readId: string,
    changeId: string,
  ): Promise<NativeWorkspaceChangeDetail> {
    const entry = lease?.entries.get(changeId);
    if (!lease?.root || !entry) throw Error('workspace_changes_stale');
    this.check(lease);
    const result: NativeWorkspaceChangeDetail = {
      kind: 'workspaceChanges.detail',
      readId,
      changeId,
      truncated: false,
    };
    const omit = (reason: NativeWorkspaceChangeDetail['reason']) => ({
      ...result,
      reason,
      truncated: reason === 'too_large',
    });
    if (
      entry.indexStatus === 'U' ||
      entry.worktreeStatus === 'U' ||
      entry.comparisonStatus === 'U' ||
      ['AA', 'DD'].includes(entry.indexStatus + entry.worktreeStatus)
    )
      return omit('unsupported');
    if ((await realpath(lease.root)) !== lease.root) throw Error('workspace_changes_path_changed');
    const identity = await lstat(lease.root, { bigint: true });
    if (`${identity.dev}:${identity.ino}` !== lease.identity)
      throw Error('workspace_changes_path_changed');
    const comparison = lease.comparison;
    if (comparison?.commit) {
      const status = entry.comparisonStatus;
      const revisions = [
        ...(comparison.base && status !== 'A'
          ? [[comparison.base, entry.oldPath ?? entry.path]]
          : []),
        ...(status !== 'D' ? [[comparison.commit, entry.path]] : []),
      ] as [string, string][];
      for (const [revision, path] of revisions) {
        const item = await this.git(
          lease,
          lease.root,
          ['ls-tree', '-z', revision, '--', path],
          8192,
        );
        if (item.code !== 0 || item.truncated) return omit('unavailable');
        const blob = /^100(?:644|755) blob ([a-f0-9]+)\t/.exec(item.text)?.[1];
        if (!blob || !objectId.test(blob)) return omit('unsupported');
        const size = await this.git(lease, lease.root, ['cat-file', '-s', blob], 128);
        if (size.code !== 0 || !/^\d+\r?\n$/.test(size.text)) return omit('unavailable');
        if (size.truncated || Number(size.text) > FILE_BYTES) return omit('too_large');
      }
      const paths = entry.oldPath ? [entry.path, entry.oldPath] : [entry.path];
      const diff = await this.reviewDiff(
        lease,
        ['--no-renames', '--unified=3'],
        paths,
        PATCH_BYTES,
      );
      if (diff.code !== 0 && !diff.truncated) return omit('unavailable');
      if (/^Binary files /m.test(diff.text)) return omit('binary');
      return { ...result, text: diff.text, truncated: diff.truncated };
    }
    const [systemLfs, , head] = await Promise.all([
      this.checkFilters(lease, lease.root),
      this.checkAttributes(lease, lease.root),
      this.git(lease, lease.root, ['rev-parse', '--verify', '--quiet', 'HEAD'], 128, true),
    ]);
    if (
      (lease.head && (head.code !== 0 || head.text.trim() !== lease.head)) ||
      (!lease.head && head.code !== 1)
    )
      throw Error('workspace_changes_stale');
    const path = join(lease.root, entry.path);
    const baseline = comparison?.base ?? lease.head;
    let exists = true;
    // Check both rename paths and every existing parent before Git reads worktree content.
    const paths = entry.oldPath ? [entry.path, entry.oldPath] : [entry.path];
    for (const name of paths) {
      const file = await workspaceFile(lease.root, name);
      if (file.kind === 'unsupported') return omit('unsupported');
      if (file.kind === 'file' && file.size > FILE_BYTES) return omit('too_large');
      if (file.kind === 'missing' && name === entry.path) exists = false;
      if (baseline) {
        const size = await this.git(
          lease,
          lease.root,
          ['cat-file', '-s', `${baseline}:${name}`],
          128,
        );
        if (size.truncated) return omit('too_large');
        if (size.code === 0 && (!/^\d+\n$/.test(size.text) || Number(size.text) > FILE_BYTES))
          return omit('too_large');
        // A missing HEAD path is expected for additions. Other failures are not clean results.
        if (
          size.code !== 0 &&
          !['A', '?', 'R', 'C'].includes(entry.indexStatus) &&
          !['A', 'R', 'C'].includes(entry.comparisonStatus ?? '') &&
          entry.worktreeStatus !== 'A'
        )
          throw Error('workspace_changes_baseline_unavailable');
      }
    }
    if (systemLfs) await this.checkSystemLfs(lease, lease.root, paths);
    if (!baseline || (entry.untracked && entry.indexStatus !== 'D')) {
      if (!exists) {
        this.check(lease);
        return { ...result, text: '' };
      }
      const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
      try {
        const stat = await handle.stat();
        if (!stat.isFile()) return omit('unsupported');
        const buffer = Buffer.alloc(FILE_BYTES + 1);
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
        if (bytesRead > FILE_BYTES) return omit('too_large');
        if (buffer.subarray(0, bytesRead).includes(0)) return omit('binary');
        let content: string;
        try {
          content = new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, bytesRead));
        } catch {
          return omit('binary');
        }
        const lines = content.length ? content.split('\n') : [];
        if (content.endsWith('\n')) lines.pop();
        const header = `--- /dev/null\n+++ ${JSON.stringify(`b/${entry.path}`)}\n`;
        const patch =
          header +
          (lines.length
            ? `@@ -0,0 +1,${lines.length} @@\n${lines.map((line) => `+${line}`).join('\n')}\n${content.endsWith('\n') ? '' : '\\ No newline at end of file\n'}`
            : '');
        const encoded = Buffer.from(patch);
        result.truncated = encoded.length > PATCH_BYTES;
        result.text = new TextDecoder('utf-8', { fatal: true }).decode(
          encoded.subarray(0, PATCH_BYTES),
          { stream: result.truncated },
        );
      } finally {
        await handle.close();
      }
    } else {
      if (entry.untracked && entry.indexStatus === 'D') {
        // `git rm --cached` leaves an index deletion and an untracked copy. A private
        // detail index restores HEAD membership so diff compares the actual remaining
        // bytes rather than reporting the file as deleted. Never modify the source index.
        const original = await this.git(
          lease,
          lease.root,
          ['ls-tree', '-z', baseline, '--', entry.path],
          8192,
        );
        const match = /^(100644|100755) blob ([a-f0-9]{40,64})\t/.exec(original.text);
        if (original.code !== 0 || original.truncated || !match || !lease.snapshot)
          return omit('unsupported');
        lease.index = join(lease.snapshot.path, `detail-index-${randomUUID()}`);
        await copyFile(join(lease.snapshot.path, 'index'), lease.index);
        const restored = await this.git(
          lease,
          lease.root,
          ['update-index', '--add', '--cacheinfo', `${match[1]},${match[2]},${entry.path}`],
          128,
        );
        if (restored.code !== 0) throw Error('workspace_changes_baseline_unavailable');
      }
      const diff = await this.git(
        lease,
        lease.root,
        [
          'diff',
          '--no-ext-diff',
          '--no-textconv',
          '--no-renames',
          '--no-color',
          '--ignore-submodules=all',
          '--unified=3',
          baseline,
          '--',
          entry.path,
          ...(entry.oldPath ? [entry.oldPath] : []),
        ],
        PATCH_BYTES,
      );
      if (diff.code !== 0 && !diff.truncated) throw Error('workspace_changes_diff_unavailable');
      if (/^Binary files /m.test(diff.text)) return omit('binary');
      result.text = diff.text;
      result.truncated = diff.truncated;
    }
    this.check(lease);
    return result;
  }
}
