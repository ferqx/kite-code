export type NativeWorkspaceChangeScope = {
  generation: number;
  viewSelection: number;
  storeId: string;
  sessionId: string;
  workspaceId: string;
};
export type NativeWorkspaceLineCounts = { added: number; removed: number };
export type ActivityCheckout = `activity-${string}`;
export type NativeWorkspaceChangeTarget = NativeWorkspaceChangeSide | ActivityCheckout;
export type NativeWorkspaceChangeSide = 'source' | 'worktree';
export type NativeWorkspaceChangeRoot = {
  executionRootUri: string;
  executionRootRevision?: string;
  state: 'ready' | 'missing' | 'changed' | 'unavailable';
};
export type NativeWorkspaceChangePair = {
  current: NativeWorkspaceChangeSide;
  source: NativeWorkspaceChangeRoot;
  worktree: NativeWorkspaceChangeRoot;
};
export type NativeWorkspaceChangeWorktrees = {
  kind: 'workspaceChanges.worktrees';
  pair?: NativeWorkspaceChangePair;
};
export type NativeWorkspaceChange = {
  changeId: string;
  path: string;
  oldPath?: string;
  indexStatus: string;
  worktreeStatus: string;
  untracked: boolean;
  comparisonStatus?: string;
  lineCounts?: NativeWorkspaceLineCounts;
};
export type NativeWorkspaceComparison =
  | { kind: 'worktree' }
  | { kind: 'branch'; ref: string }
  | { kind: 'commit'; id: string };
export type NativeWorkspaceReviewRequest = {
  comparison: NativeWorkspaceComparison;
  historyLimit: number;
};
export type NativeWorkspaceCommit = {
  id: string;
  subject: string;
  author: string;
  timestamp: number;
};
export type NativeWorkspaceReview = {
  comparison: NativeWorkspaceComparison;
  branches: { ref: string; name: string }[];
  commits: NativeWorkspaceCommit[];
  historyHasMore: boolean;
  historyTruncated: boolean;
  branchesTruncated: boolean;
  error?: 'branch_unavailable' | 'no_common_base' | 'commit_unavailable' | 'comparison_unavailable';
};
export const WORKSPACE_HISTORY_PAGE = 100;
export const WORKSPACE_HISTORY_LIMIT = 1_000;
export const WORKSPACE_CHANGE_LIMIT = 16_000;
export type NativeWorkspaceGitStatus = {
  executionRootUri: string;
  executionRootRevision?: string;
  executionRootEpoch?: string;
  filesRevision?: number;
  repository: boolean;
  branch?: string;
  detached?: true;
  /** The execution root is verified, while its Git branch is still being read. */
  branchPending?: true;
  headUnavailable?: true;
  /** Count used by callers that consume the bounded worktree status. */
  count?: number;
  totalCount?: number;
  lineTotals?: NativeWorkspaceLineCounts;
  truncated: boolean;
  stale?: true;
};
export type NativeWorkspaceChangePage = {
  kind: 'workspaceChanges.page';
  readId: string;
  scope: NativeWorkspaceChangeScope;
  side?: NativeWorkspaceChangeTarget;
  /** The host accepts list and detail requests bound to an earlier observation. */
  observationBinding?: true;
  /** The client can reuse entries from this earlier read in the same view. */
  reusedReadId?: string;
  /** IDs shared with this read identify files verified unchanged. */
  retainedReadId?: string;
  repository: boolean;
  repositoryIdentity?: string;
  executionRootUri?: string;
  executionRootRevision?: string;
  branch?: string;
  detached?: true;
  headUnavailable?: true;
  entries: NativeWorkspaceChange[];
  totalCount?: number;
  /** The file list is bounded independently of the totals for the full comparison. */
  truncated: boolean;
  lineTotals?: NativeWorkspaceLineCounts;
  lineStatsPending?: true;
  review?: NativeWorkspaceReview;
};
export type NativeWorkspaceChangeLineStats = {
  kind: 'workspaceChanges.lineStats';
  readId: string;
  lineCounts: Record<string, NativeWorkspaceLineCounts>;
  lineTotals?: NativeWorkspaceLineCounts;
};
export type NativeWorkspaceChangeDetail = {
  kind: 'workspaceChanges.detail';
  readId: string;
  changeId: string;
  text?: string;
  truncated: boolean;
  reason?: 'binary' | 'too_large' | 'unsupported' | 'unavailable';
};
export type NativeWorkspaceChangeRequest =
  | {
      method: 'workspaceChanges.list';
      generation: number;
      viewSelection: number;
      readId: string;
      knownReadId?: string;
      review?: NativeWorkspaceReviewRequest;
      side?: NativeWorkspaceChangeTarget;
    }
  | {
      method: 'workspaceChanges.detail';
      generation: number;
      readId: string;
      changeId: string;
      listReadId?: string;
      side?: NativeWorkspaceChangeTarget;
    }
  | {
      method: 'workspaceChanges.lineStats';
      generation: number;
      readId: string;
      side?: NativeWorkspaceChangeTarget;
    }
  | {
      method: 'workspaceChanges.close';
      generation: number;
      readId: string;
      side?: NativeWorkspaceChangeTarget;
    };

export type NativeWorkspaceChangeEvent = {
  kind: 'workspaceChanges.changed';
  generation: number;
  readId: string;
  scope: NativeWorkspaceChangeScope;
  reset?: true;
};
