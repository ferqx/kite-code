import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { copyFile, lstat, mkdir, open, realpath, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  type NativeWorkspaceChange,
  type NativeWorkspaceChangeDetail,
  type NativeWorkspaceChangePage,
  type NativeWorkspaceLineCounts,
  type NativeWorkspaceReview,
  type NativeWorkspaceReviewRequest,
  WORKSPACE_HISTORY_LIMIT,
} from '../../src/workspace-changes-bridge';
import {
  collectLineStats,
  FILE_BYTES,
  type FileLineCounts,
  type Lease,
  LINE_STAT_PREFLIGHT_BATCH,
  type LineStatistics,
  objectId,
  PATCH_BYTES,
  type RepositoryRead,
  type RepositoryStatus,
  retireSnapshot,
  STATUS_BYTES,
  validChangePath,
  workspaceFile,
} from './contracts';
import type { NativeWorkspaceChanges } from './core';

export async function readCommitHistory(
  this: NativeWorkspaceChanges,
  lease: RepositoryRead,
  historyLimit: number,
  skip = 0,
) {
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
  if (log && log.code !== 0 && !log.truncated) throw Error('workspace_changes_history_unavailable');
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

export async function readReview(
  this: NativeWorkspaceChanges,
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

export async function readLineStats(
  this: NativeWorkspaceChanges,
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
            if (file.kind === 'unsupported' || (entry.untracked && file.kind === 'missing')) return;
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
        if (!counts.binary) lineCounts.set(path, { added: counts.added, removed: counts.removed });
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

export function reviewDiff(
  this: NativeWorkspaceChanges,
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

export async function detail(
  this: NativeWorkspaceChanges,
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

export async function readDetail(
  this: NativeWorkspaceChanges,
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
      const item = await this.git(lease, lease.root, ['ls-tree', '-z', revision, '--', path], 8192);
      if (item.code !== 0 || item.truncated) return omit('unavailable');
      const blob = /^100(?:644|755) blob ([a-f0-9]+)\t/.exec(item.text)?.[1];
      if (!blob || !objectId.test(blob)) return omit('unsupported');
      const size = await this.git(lease, lease.root, ['cat-file', '-s', blob], 128);
      if (size.code !== 0 || !/^\d+\r?\n$/.test(size.text)) return omit('unavailable');
      if (size.truncated || Number(size.text) > FILE_BYTES) return omit('too_large');
    }
    const paths = entry.oldPath ? [entry.path, entry.oldPath] : [entry.path];
    const diff = await this.reviewDiff(lease, ['--no-renames', '--unified=3'], paths, PATCH_BYTES);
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
