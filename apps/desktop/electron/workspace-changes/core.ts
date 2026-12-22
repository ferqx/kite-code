import { watch } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { Workspace } from '@kite-ai/client';
import {
  type NativeWorkspaceChange,
  type NativeWorkspaceChangeEvent,
  type NativeWorkspaceChangePage,
  type NativeWorkspaceChangeScope,
  type NativeWorkspaceGitStatus,
  type NativeWorkspaceLineCounts,
  WORKSPACE_CHANGE_LIMIT,
} from '../../src/workspace-changes-bridge';
import { NativeProcessOwner } from '../native-processes';
import { canonicalProtectedPath } from '../protected-path';
import {
  type CachedReview,
  type ExecutionRootReader,
  type FileLineCounts,
  type Lease,
  type LineStatistics,
  type OverviewSelection,
  PROJECT_WATCH_HANDOFF_MS,
  type ProjectCoverage,
  type ProjectGit,
  type RepositoryBranch,
  type RepositoryRead,
  type RepositoryStatus,
  retireSnapshot,
  sameChangeScope,
  type WatchOptions,
} from './contracts';
import * as gitOps from './git';
import * as repositoryOps from './repository';
import * as reviewOps from './review';

/** Read-only, main-owned repository observations. No renderer supplied paths. */
export class NativeWorkspaceChanges {
  lease?: { readId: string; value: Lease };
  cachedReview?: CachedReview;
  readonly projects = new Map<string, ProjectGit>();
  readonly projectQueue = new Set<ProjectGit>();
  readingProject?: ProjectGit;
  linkedProject?: ProjectGit;
  overviewSelection?: OverviewSelection;
  activeProject?: ProjectGit;
  stopProjectWatch?: () => void;
  projectRefresh?: ReturnType<typeof setTimeout>;
  projectWatchHandoff?: ReturnType<typeof setTimeout>;
  observedExecutionRoot?: {
    scope: NativeWorkspaceChangeScope;
    rootUri: string;
    revision: string;
  };
  readonly protectedRoots: string[];
  readonly privateDataDirectory = canonicalProtectedPath(join(homedir(), '.kite-code'));
  readonly managedWorktreeDirectory = join(this.privateDataDirectory, 'worktrees');
  readonly details = new Map<string, Lease>();
  readonly current: () => NativeWorkspaceChangeScope | undefined;
  readonly workspace: (id: string) => Pick<Workspace, 'rootUri'> | undefined;
  readonly processes: NativeProcessOwner;
  readonly changed?: (event: NativeWorkspaceChangeEvent) => void;
  readonly watchOptions: WatchOptions;
  readonly executionRoot?: ExecutionRootReader;
  readonly overviewChanged?: () => void;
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
        executionRootEpoch: overview.rootEpoch,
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
  observeSelectedOverview(): OverviewSelection | undefined {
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
      : Promise.resolve({ rootUri: registered.rootUri, revision: undefined, epoch: undefined });
    const bound = resolved.then(
      ({ rootUri, revision, epoch }) => {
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
        selection.rootEpoch = epoch;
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
  resetOverviewSelection() {
    this.overviewSelection?.abort.abort();
    this.overviewSelection = undefined;
    this.stopWatchingProject();
  }
  stopWatchingProject() {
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
  discardProject(project: ProjectGit) {
    if (this.activeProject === project) this.stopWatchingProject();
    this.projectQueue.delete(project);
    project.read?.abort.abort();
    project.branchReady.resolve();
  }
  watchProject(project: ProjectGit) {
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
  queueProjectRead(project: ProjectGit) {
    if (this.lease?.value.project === project) {
      project.refreshDeferred = true;
      return;
    }
    project.refreshDeferred = false;
    this.projectQueue.add(project);
    if (!this.readingProject) void this.readProjects();
  }
  projectFor(workspaceId: string, rootUri: string) {
    const registered = this.projects.get(workspaceId);
    if (registered?.rootUri === rootUri) return registered;
    const linked = this.linkedProject;
    return linked?.workspaceId === workspaceId && linked.rootUri === rootUri ? linked : undefined;
  }
  publishProjectStatus(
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
  publishProjectBranch(project: ProjectGit, branch: RepositoryBranch) {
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
  publishProjectList(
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
  async readProjects() {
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
  resumeProjectRead(lease?: Lease) {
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
    this.observedExecutionRoot = undefined;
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
  observe(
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
  check(read: RepositoryRead) {
    if (read.abort.signal.aborted) throw Error('workspace_changes_stale');
    read.checkScope?.();
  }
  dropCachedReview() {
    const snapshot = this.cachedReview?.lease.snapshot;
    this.cachedReview = undefined;
    if (!snapshot) return;
    snapshot.active--;
    if (snapshot.retired) retireSnapshot(snapshot);
  }
  comparableCache(lease: Lease) {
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
  retainLineCounts(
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
  rememberReview(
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
  checkSessionScope(lease: Lease) {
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
  rememberExecutionRoot(lease: Lease) {
    if (lease.rootUri && lease.rootRevision)
      this.observedExecutionRoot = {
        scope: { ...lease.scope },
        rootUri: lease.rootUri,
        revision: lease.rootRevision,
      };
  }
  async checkExecutionRoot(lease: Lease) {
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
  invalidateRelatedRead(lease: Lease) {
    const observed = this.lease?.value;
    if (
      lease.checkout &&
      observed?.publishedPage &&
      (observed === lease || [...this.details.values()].includes(lease))
    )
      this.invalidateExecutionRoot();
  }
  git(...args: Parameters<typeof gitOps.git>) {
    return gitOps.git.call(this, ...args);
  }

  checkFilters(...args: Parameters<typeof gitOps.checkFilters>) {
    return gitOps.checkFilters.call(this, ...args);
  }

  checkSystemLfs(...args: Parameters<typeof gitOps.checkSystemLfs>) {
    return gitOps.checkSystemLfs.call(this, ...args);
  }

  checkAttributes(...args: Parameters<typeof gitOps.checkAttributes>) {
    return gitOps.checkAttributes.call(this, ...args);
  }

  readExclude(...args: Parameters<typeof gitOps.readExclude>) {
    return gitOps.readExclude.call(this, ...args);
  }

  snapshotGit(...args: Parameters<typeof gitOps.snapshotGit>) {
    return gitOps.snapshotGit.call(this, ...args);
  }

  list(...args: Parameters<typeof repositoryOps.list>) {
    return repositoryOps.list.call(this, ...args);
  }

  watchList(...args: Parameters<typeof repositoryOps.watchList>) {
    return repositoryOps.watchList.call(this, ...args);
  }

  lineStats(...args: Parameters<typeof repositoryOps.lineStats>) {
    return repositoryOps.lineStats.call(this, ...args);
  }

  readDeferredLineStats(...args: Parameters<typeof repositoryOps.readDeferredLineStats>) {
    return repositoryOps.readDeferredLineStats.call(this, ...args);
  }

  readGitCommonDirectory(...args: Parameters<typeof repositoryOps.readGitCommonDirectory>) {
    return repositoryOps.readGitCommonDirectory.call(this, ...args);
  }

  readRepository(...args: Parameters<typeof repositoryOps.readRepository>) {
    return repositoryOps.readRepository.call(this, ...args);
  }

  readCommitHistory(...args: Parameters<typeof reviewOps.readCommitHistory>) {
    return reviewOps.readCommitHistory.call(this, ...args);
  }

  readReview(...args: Parameters<typeof reviewOps.readReview>) {
    return reviewOps.readReview.call(this, ...args);
  }

  readLineStats(...args: Parameters<typeof reviewOps.readLineStats>) {
    return reviewOps.readLineStats.call(this, ...args);
  }

  reviewDiff(...args: Parameters<typeof reviewOps.reviewDiff>) {
    return reviewOps.reviewDiff.call(this, ...args);
  }

  detail(...args: Parameters<typeof reviewOps.detail>) {
    return reviewOps.detail.call(this, ...args);
  }

  readDetail(...args: Parameters<typeof reviewOps.readDetail>) {
    return reviewOps.readDetail.call(this, ...args);
  }
}
