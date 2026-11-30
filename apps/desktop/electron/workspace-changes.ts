import { createHash, randomUUID } from 'node:crypto';
import { constants, watch } from 'node:fs';
import { copyFile, lstat, mkdir, mkdtemp, open, realpath, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { dirname, isAbsolute, join, normalize, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Workspace } from '@kite-ai/client';
import {
  type NativeWorkspaceChange,
  type NativeWorkspaceChangeDetail,
  type NativeWorkspaceChangeEvent,
  type NativeWorkspaceChangePage,
  type NativeWorkspaceChangeScope,
  type NativeWorkspaceGitStatus,
  type NativeWorkspaceReview,
  type NativeWorkspaceReviewRequest,
  WORKSPACE_HISTORY_LIMIT,
} from '../src/workspace-changes-bridge';
import { NativeProcessOwner } from './native-processes';
import { canonicalProtectedPath } from './protected-path';

const STATUS_BYTES = 512 * 1024;
const FILE_BYTES = 1024 * 1024;
const PATCH_BYTES = 64 * 1024;
const objectId = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const inside = (root: string, path: string) => {
  const part = relative(root, path);
  return part === '' || (!isAbsolute(part) && part !== '..' && !part.startsWith(`..${sep}`));
};
const validChangePath = (root: string, path: string) =>
  path && !isAbsolute(path) && inside(root, join(root, path)) && !path.split('/').includes('.git');
type GitSnapshot = { path: string; objects: string; active: number; retired: boolean };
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
  head?: string;
  rootUri?: string;
  rootRevision?: string;
  identity?: string;
  entries: Map<string, NativeWorkspaceChange>;
};
type Lease = RepositoryRead & {
  scope: NativeWorkspaceChangeScope;
  project?: ProjectGit;
  projectStatusReady?: boolean;
  comparison?: { base: string; commit?: string } | { base?: string; commit: string };
};
type ProjectGit = {
  workspaceId: string;
  rootUri: string;
  branchReady: ReturnType<typeof Promise.withResolvers<void>>;
  status?: NativeWorkspaceGitStatus;
  read?: RepositoryRead;
  watchedPaths?: [root: string, gitDir: string, common: string];
  filesRevision?: number;
  lastRead?: number;
  completedAt?: number;
  refreshDeferred?: boolean;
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
  'repository' | 'repositoryIdentity' | 'branch' | 'detached' | 'entries' | 'truncated'
>;
type RepositoryBranch = Pick<RepositoryStatus, 'branch' | 'detached'>;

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
) => Promise<{ rootUri: string; revision: string }>;

/** Read-only, main-owned repository observations. No renderer supplied paths. */
export class NativeWorkspaceChanges {
  private lease?: { readId: string; value: Lease };
  private readonly projects = new Map<string, ProjectGit>();
  private readonly projectQueue = new Set<ProjectGit>();
  private readingProject?: ProjectGit;
  private linkedProject?: ProjectGit;
  private overviewSelection?: OverviewSelection;
  private activeProject?: ProjectGit;
  private stopProjectWatch?: () => void;
  private projectRefresh?: ReturnType<typeof setTimeout>;
  private observedExecutionRoot?: {
    scope: NativeWorkspaceChangeScope;
    rootUri: string;
    revision: string;
  };
  private readonly protectedRoots: string[];
  private readonly details = new Map<string, Lease>();
  private readonly current: () => NativeWorkspaceChangeScope | undefined;
  private readonly workspace: (id: string) => Workspace | undefined;
  private readonly processes: NativeProcessOwner;
  private readonly changed?: (event: NativeWorkspaceChangeEvent) => void;
  private readonly watchOptions: WatchOptions;
  private readonly executionRoot?: ExecutionRootReader;
  private readonly overviewChanged?: () => void;
  constructor(
    current: () => NativeWorkspaceChangeScope | undefined,
    workspace: (id: string) => Workspace | undefined,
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
    const status = overview?.project?.status;
    return (
      status && {
        ...status,
        executionRootRevision: overview?.rootRevision,
        filesRevision: overview?.project?.filesRevision,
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
              branchReady: Promise.withResolvers<void>(),
            };
          }
          project = this.linkedProject;
        }
        selection.project = project;
        selection.rootRevision = revision;
        if (this.activeProject !== project) {
          this.stopWatchingProject();
          this.activeProject = project;
          this.watchProject(project);
          const warming = this.readingProject;
          if (!project.status && warming && warming !== project && warming.read) {
            if (this.projects.get(warming.workspaceId) === warming) this.projectQueue.add(warming);
            warming.read.abort.abort();
          }
          if (!project.read && (!project.completedAt || Date.now() - project.completedAt >= 1000))
            this.queueProjectRead(project);
        }
        if (project.status) this.overviewChanged?.();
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
    this.activeProject = undefined;
    this.stopProjectWatch?.();
    this.stopProjectWatch = undefined;
    clearTimeout(this.projectRefresh);
    this.projectRefresh = undefined;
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
    this.observe(observation, ...project.watchedPaths, (filesChanged) => {
      if (filesChanged) {
        project.filesRevision = (project.filesRevision ?? 0) + 1;
        this.overviewChanged?.();
      }
      this.projectRefresh ??= setTimeout(
        () => {
          this.projectRefresh = undefined;
          this.queueProjectRead(project);
        },
        Math.max(0, (project.lastRead ?? 0) + 1000 - Date.now()),
      );
      this.projectRefresh.unref?.();
    });
    this.stopProjectWatch = observation.stopWatching;
    observation.observationReady?.();
  }
  private queueProjectRead(project: ProjectGit) {
    if (this.lease?.value.project === project) {
      project.refreshDeferred = true;
      return;
    }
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
      previous.detached === branch.detached
    )
      return;
    this.publishProjectStatus(project, { repository: true, ...branch, truncated: false });
  }
  private publishProjectList(project: ProjectGit, status: RepositoryStatus) {
    project.completedAt = Date.now();
    this.publishProjectStatus(project, {
      repository: status.repository,
      branch: status.branch,
      detached: status.detached,
      count: status.entries.length,
      truncated: status.truncated,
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
        const read: RepositoryRead = { abort: new AbortController(), entries: new Map() };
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
          this.check(read);
          this.publishProjectList(project, status);
        } catch {
          if (!read.abort.signal.aborted) {
            if (project.status?.count !== undefined)
              this.publishProjectStatus(project, { ...project.status, stale: true });
            project.branchReady.resolve();
          }
        } finally {
          if (read.snapshot) retireSnapshot(read.snapshot);
          project.read = undefined;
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
    this.resetOverviewSelection();
    const previous = this.lease;
    if (previous) this.observedExecutionRoot = undefined;
    this.release();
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
    const root = await this.executionRoot(lease.scope, lease.abort.signal);
    this.check(lease);
    if (root.rootUri !== lease.rootUri || root.revision !== lease.rootRevision) {
      if (this.lease?.value === lease || [...this.details.values()].includes(lease))
        this.invalidateExecutionRoot();
      throw Error('workspace_changes_stale');
    }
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
                GIT_OBJECT_DIRECTORY: snapshot.objects,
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
    const info = await this.git(
      lease,
      root,
      ['rev-parse', '--path-format=absolute', '--git-path', 'info/attributes'],
      4096,
      true,
    );
    const configured = await this.git(
      lease,
      root,
      ['config', '--path', '--get', 'core.attributesfile'],
      4096,
      true,
    );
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
  private async snapshotGit(lease: RepositoryRead, root: string) {
    const discover = async (args: string[]) => {
      const value = await this.git(lease, root, ['rev-parse', ...args], 4096);
      if (value.code !== 0 || value.truncated)
        throw Error('workspace_changes_metadata_unavailable');
      return value.text.replace(/\r?\n$/, '');
    };
    const systemLfs = await this.checkFilters(lease, root);
    await this.checkAttributes(lease, root);
    let scalarConfig = '';
    const scalarKeys: Record<string, readonly string[]> = {
      filemode: ['true', 'false'],
      ignorecase: ['true', 'false'],
      symlinks: ['true', 'false'],
      autocrlf: ['true', 'false', 'input'],
      eol: ['lf', 'crlf', 'native'],
    };
    for (const [key, allowed] of Object.entries(scalarKeys)) {
      const value = await this.git(lease, root, ['config', '--get', `core.${key}`], 128, true);
      if (value.code === 1) continue;
      const scalar = value.text.trim().toLowerCase();
      if (value.code !== 0 || value.truncated || !allowed.includes(scalar))
        throw Error('workspace_changes_config_unsupported');
      scalarConfig += `${key} = ${scalar}\n`;
    }
    const format = await discover(['--show-object-format']);
    if (!['sha1', 'sha256'].includes(format))
      throw Error('workspace_changes_unsupported_repository');
    const shared = await discover(['--shared-index-path']);
    if (shared) throw Error('workspace_changes_split_index_unsupported');
    const infoExclude = await this.readExclude(
      await discover(['--path-format=absolute', '--git-path', 'info/exclude']),
    );
    const excludes = await this.git(
      lease,
      root,
      ['config', '--path', '--get', 'core.excludesfile'],
      4096,
      true,
    );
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
    const index = await discover(['--path-format=absolute', '--git-path', 'index']);
    const objects = await realpath(
      await discover(['--path-format=absolute', '--git-path', 'objects']),
    );
    if (this.protectedRoots.some((p) => inside(p, objects) || inside(p, index)))
      throw Error('workspace_changes_protected_root');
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
  async list(input: {
    generation: number;
    viewSelection: number;
    readId: string;
    review?: NativeWorkspaceReviewRequest;
  }): Promise<NativeWorkspaceChangePage> {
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
    };
    lease.checkScope = () => this.checkSessionScope(lease);
    this.lease = { readId: input.readId, value: lease };
    try {
      const workspace = this.workspace(scope.workspaceId);
      if (!workspace) throw Error('workspace_changes_unavailable');
      const selected = this.executionRoot
        ? await this.executionRoot(scope, lease.abort.signal)
        : workspace;
      this.check(lease);
      lease.rootUri = selected.rootUri;
      if ('revision' in selected) {
        lease.rootRevision = selected.revision;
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
      const status = await this.readRepository(
        lease,
        selected.rootUri,
        (root, gitDir, common) => {
          if (project) {
            project.watchedPaths = [root, gitDir, common];
            this.watchProject(project);
          }
          if (this.changed)
            this.observe(lease, root, gitDir, common, () =>
              this.changed?.({
                kind: 'workspaceChanges.changed',
                generation: scope.generation,
                readId: input.readId,
                scope: lease.scope,
              }),
            );
        },
        project && ((branch) => this.publishProjectBranch(project, branch)),
      );
      await this.checkExecutionRoot(lease);
      this.rememberExecutionRoot(lease);
      if (project) {
        lease.projectStatusReady = true;
        this.publishProjectList(project, status);
      }
      const comparison =
        input.review && status.repository
          ? await this.readReview(lease, status, input.review)
          : undefined;
      if (comparison) await this.checkExecutionRoot(lease);
      lease.observationReady?.();
      return {
        ...status,
        ...comparison,
        kind: 'workspaceChanges.page',
        readId: input.readId,
        scope: lease.scope,
        executionRootUri: selected.rootUri,
        executionRootRevision: lease.rootRevision,
      };
    } catch (error) {
      if (this.lease?.value === lease) this.release();
      throw error;
    } finally {
      if (previousLease?.project !== lease.project) this.resumeProjectRead(previousLease);
    }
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
    const page: RepositoryStatus = { repository: false, entries: [], truncated: false };
    this.check(lease);
    if (!marker) return page;
    // Refuse broad roots containing private data, even when a selected project is a subdirectory.
    if (this.protectedRoots.some((p) => inside(marker!, p) || inside(p, marker!)))
      throw Error('workspace_changes_protected_root');
    const markerPath = await realpath(join(marker, '.git'));
    if (this.protectedRoots.some((p) => inside(p, markerPath)))
      throw Error('workspace_changes_protected_root');
    let worktreeMetadata = markerPath;
    const markerStat = await lstat(markerPath);
    if (markerStat.isFile()) {
      if (markerStat.size > 4096) throw Error('workspace_changes_unsafe_root');
      const handle = await open(markerPath, constants.O_RDONLY | constants.O_NOFOLLOW);
      let pointer: string;
      try {
        const data = Buffer.alloc(4097);
        const { bytesRead } = await handle.read(data, 0, data.length, 0);
        if (bytesRead > 4096) throw Error('workspace_changes_unsafe_root');
        pointer = new TextDecoder('utf-8', { fatal: true }).decode(data.subarray(0, bytesRead));
      } finally {
        await handle.close();
      }
      if (!pointer.startsWith('gitdir: ')) throw Error('workspace_changes_unsafe_root');
      const metadata = await realpath(resolve(marker, pointer.slice(8).replace(/\r?\n$/, '')));
      worktreeMetadata = metadata;
      if (this.protectedRoots.some((p) => inside(p, metadata)))
        throw Error('workspace_changes_protected_root');
    } else if (!markerStat.isDirectory()) throw Error('workspace_changes_unsafe_root');
    const rootResult = await this.git(lease, path, ['rev-parse', '--show-toplevel']);
    if (rootResult.code !== 0 || rootResult.truncated) throw Error('workspace_changes_unavailable');
    const root = normalize(rootResult.text.replace(/\r?\n$/, ''));
    if (root !== marker || (await realpath(root)) !== root || !inside(root, path))
      throw Error('workspace_changes_unsafe_root');
    const gitDir = await this.git(lease, root, [
      'rev-parse',
      '--path-format=absolute',
      '--git-common-dir',
    ]);
    if (gitDir.code !== 0 || gitDir.truncated) throw Error('workspace_changes_unavailable');
    const metadataRoot = await realpath(gitDir.text.replace(/\r?\n$/, ''));
    if (this.protectedRoots.some((p) => inside(p, metadataRoot)))
      throw Error('workspace_changes_protected_root');
    lease.root = root;
    watchRepository?.(root, worktreeMetadata, metadataRoot);
    const identity = await lstat(root, { bigint: true });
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
    showBranch?.({ branch: page.branch, detached: page.detached });
    await this.snapshotGit(lease, root);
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
    for (let i = 0; i < records.length && page.entries.length < 1000; i++) {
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
          page.truncated = true;
          break;
        }
      }
      if (
        ![entry.path, ...(entry.oldPath ? [entry.oldPath] : [])].every((p) =>
          validChangePath(root, p),
        )
      )
        throw Error('workspace_changes_invalid_path');
      const removed = entry.untracked
        ? page.entries.find(
            (previous) => previous.path === entry.path && previous.indexStatus === 'D',
          )
        : undefined;
      if (removed) {
        removed.untracked = true;
        removed.worktreeStatus = '?';
        continue;
      }
      lease.entries.set(entry.changeId, entry);
      page.entries.push(entry);
    }
    if (await this.checkFilters(lease, root)) await this.checkSystemLfs(lease, root);
    await this.checkAttributes(lease, root);
    page.repository = true;
    page.repositoryIdentity = createHash('sha256')
      .update(JSON.stringify([lease.rootUri, lease.rootRevision, root, lease.identity]))
      .digest('hex');
    page.truncated ||= status.truncated || records.length > 1000;
    return page;
  }

  private async readReview(
    lease: Lease,
    workspace: RepositoryStatus,
    { comparison, historyLimit }: NativeWorkspaceReviewRequest,
  ): Promise<Pick<NativeWorkspaceChangePage, 'review' | 'entries' | 'truncated'>> {
    const root = lease.root!;
    const [refs, log] = await Promise.all([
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
      lease.head
        ? this.git(
            lease,
            root,
            [
              'log',
              '--no-decorate',
              '--no-notes',
              '--no-show-signature',
              '--no-color',
              '--encoding=UTF-8',
              `--max-count=${historyLimit + 1}`,
              '-z',
              '--format=%H%x00%ct%x00%an%x00%s',
              lease.head,
              '--',
            ],
            STATUS_BYTES,
            true,
          )
        : undefined,
    ]);
    if ((refs.code !== 0 && !refs.truncated) || (log && log.code !== 0 && !log.truncated))
      throw Error('workspace_changes_history_unavailable');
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
    const records = log ? log.text.split('\0') : [];
    records.pop();
    const commits: NativeWorkspaceReview['commits'] = [];
    for (let i = 0; i + 3 < records.length && commits.length < historyLimit; i += 4) {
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
    const hasMore = records.length > historyLimit * 4;
    const review: NativeWorkspaceReview = {
      comparison,
      branches: [...refsByName.keys()].map((ref) => ({
        ref,
        name: ref.replace(/^refs\/(heads|remotes)\//, ''),
      })),
      commits,
      historyHasMore: hasMore && !log?.truncated && historyLimit < WORKSPACE_HISTORY_LIMIT,
      historyTruncated:
        !!log && (log.truncated || (hasMore && historyLimit >= WORKSPACE_HISTORY_LIMIT)),
      branchesTruncated,
    };
    const failure = (error: NonNullable<NativeWorkspaceReview['error']>) => ({
      review: { ...review, error },
      entries: [],
      truncated: false,
    });
    if (comparison.kind === 'worktree')
      return { review, entries: workspace.entries, truncated: workspace.truncated };
    lease.entries.clear();
    if (comparison.kind === 'branch') {
      const target = refsByName.get(comparison.ref);
      if (!target) return failure('branch_unavailable');
      if (!lease.head) return failure('no_common_base');
      const base = await this.git(lease, root, ['merge-base', lease.head, target], 128, true);
      if (base.code === 1) return failure('no_common_base');
      if (base.code !== 0 || base.truncated || !objectId.test(base.text.trim()))
        return failure('comparison_unavailable');
      lease.comparison = { base: base.text.trim() };
    } else {
      if (!commits.some(({ id }) => id === comparison.id)) return failure('commit_unavailable');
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
    let truncated = diff.truncated || (comparison.kind === 'branch' && workspace.truncated);
    for (let i = 0; i < fields.length; ) {
      const status = fields[i++] ?? '';
      const renamed = /^[RC]/.test(status);
      const oldPath = renamed ? fields[i++] : undefined;
      const path = fields[i++];
      if (entries.length >= 1000 || (!path && diff.truncated)) {
        truncated = true;
        break;
      }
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
        if (entries.length >= 1000) {
          truncated = true;
          break;
        }
        // The merge base may predate a staged deletion. In that case the current file is an addition.
        entries.push({ ...entry, indexStatus: '?', comparisonStatus: 'A' });
      }
    }
    for (const entry of entries) lease.entries.set(entry.changeId, entry);
    return { review, entries, truncated };
  }

  private reviewDiff(lease: Lease, options: string[], paths: string[] = [], limit = STATUS_BYTES) {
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
  async detail(readId: string, changeId: string): Promise<NativeWorkspaceChangeDetail> {
    const source = this.lease?.value;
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
      const target = join(lease.root, name);
      for (let parent = dirname(target); inside(lease.root, parent); parent = dirname(parent)) {
        try {
          if ((await realpath(parent)) !== parent) return omit('unsupported');
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        }
        if (parent === lease.root) break;
      }
      try {
        const stat = await lstat(target);
        if (!stat.isFile()) return omit('unsupported');
        if (stat.size > FILE_BYTES) return omit('too_large');
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        if (name === entry.path) exists = false;
      }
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
