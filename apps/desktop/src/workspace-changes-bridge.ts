export type NativeWorkspaceChangeScope = {
  generation: number;
  viewSelection: number;
  storeId: string;
  sessionId: string;
  workspaceId: string;
};
export type NativeWorkspaceChange = {
  changeId: string;
  path: string;
  oldPath?: string;
  indexStatus: string;
  worktreeStatus: string;
  untracked: boolean;
  comparisonStatus?: string;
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
export type NativeWorkspaceGitStatus = {
  executionRootUri: string;
  executionRootRevision?: string;
  filesRevision?: number;
  repository: boolean;
  branch?: string;
  detached?: true;
  count?: number;
  truncated: boolean;
  stale?: true;
};
export type NativeWorkspaceChangePage = {
  kind: 'workspaceChanges.page';
  readId: string;
  scope: NativeWorkspaceChangeScope;
  repository: boolean;
  repositoryIdentity?: string;
  executionRootUri?: string;
  executionRootRevision?: string;
  branch?: string;
  detached?: true;
  entries: NativeWorkspaceChange[];
  truncated: boolean;
  review?: NativeWorkspaceReview;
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
      review?: NativeWorkspaceReviewRequest;
    }
  | { method: 'workspaceChanges.detail'; generation: number; readId: string; changeId: string }
  | { method: 'workspaceChanges.close'; generation: number; readId: string };

export type NativeWorkspaceChangeEvent = {
  kind: 'workspaceChanges.changed';
  generation: number;
  readId: string;
  scope: NativeWorkspaceChangeScope;
  reset?: true;
};
