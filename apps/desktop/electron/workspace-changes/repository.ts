import { createHash, randomUUID } from 'node:crypto';
import { lstat, realpath } from 'node:fs/promises';
import { basename, dirname, join, normalize, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  type NativeWorkspaceChange,
  type NativeWorkspaceChangeLineStats,
  type NativeWorkspaceChangePage,
  type NativeWorkspaceChangeTarget,
  type NativeWorkspaceReviewRequest,
  WORKSPACE_CHANGE_LIMIT,
} from '../../src/workspace-changes-bridge';
import {
  checkoutIdentity,
  DEFER_LINE_STATS_AT,
  inside,
  type Lease,
  managedWorktreeName,
  type RepositoryBranch,
  type RepositoryRead,
  type RepositoryStatus,
  readGitPointer,
  sameChangeScope,
  validChangePath,
} from './contracts';
import type { NativeWorkspaceChanges } from './core';

export async function list(
  this: NativeWorkspaceChanges,
  input: {
    generation: number;
    viewSelection: number;
    readId: string;
    knownReadId?: string;
    review?: NativeWorkspaceReviewRequest;
    side?: NativeWorkspaceChangeTarget;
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

export function watchList(
  this: NativeWorkspaceChanges,
  lease: Lease,
  readId: string,
  root: string,
  gitDir: string,
  common: string,
) {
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

export function lineStats(
  this: NativeWorkspaceChanges,
  readId: string,
): Promise<NativeWorkspaceChangeLineStats> {
  const observation = this.lease;
  const lease = observation?.value;
  const pending = lease?.deferredLineStats;
  if (!lease || observation.readId !== readId || !pending) throw Error('workspace_changes_stale');
  this.check(lease);
  pending.result ??= this.readDeferredLineStats(lease, readId, pending);
  return pending.result;
}

export async function readDeferredLineStats(
  this: NativeWorkspaceChanges,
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

export async function readGitCommonDirectory(
  this: NativeWorkspaceChanges,
  read: RepositoryRead,
  path: string,
) {
  const result = await this.git(read, path, [
    'rev-parse',
    '--path-format=absolute',
    '--git-common-dir',
  ]);
  if (result.code !== 0 || result.truncated) throw Error('workspace_changes_unavailable');
  return realpath(result.text.replace(/\r?\n$/, ''));
}

export async function readRepository(
  this: NativeWorkspaceChanges,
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
      if (relative(metadata, declaredMetadata) !== '') throw Error('workspace_changes_unsafe_root');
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
    managedCommon ? { gitDirectory: worktreeMetadata, commonDirectory: managedCommon } : undefined,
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
