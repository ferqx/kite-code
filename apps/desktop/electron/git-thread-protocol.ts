import type { Workspace } from '@kite-ai/client';
import type {
  NativeWorkspaceChangeDetail,
  NativeWorkspaceChangeEvent,
  NativeWorkspaceChangeLineStats,
  NativeWorkspaceChangePage,
  NativeWorkspaceChangeRequest,
  NativeWorkspaceChangeScope,
  NativeWorkspaceChangeTarget,
  NativeWorkspaceGitStatus,
} from '../src/workspace-changes-bridge';
import type { BranchListing, BranchSnapshot } from './git';

export type GitWorkspace = Pick<Workspace, 'id' | 'rootUri'>;
export type ExecutionRoot = {
  rootUri: string;
  revision: string;
  epoch?: string;
  checkout?: { identity: string; commonDir: string; commonIdentity: string };
};
export type GitCommand =
  | NativeWorkspaceChangeRequest
  | { method: 'projects'; workspaces: readonly GitWorkspace[]; warm: boolean }
  | { method: 'selection.release'; keepWatch: boolean }
  | { method: 'selection.invalidate' | 'selection.prepare' | 'selection.observe' | 'shutdown' }
  | { method: 'branch.list' | 'branch.query' | 'github.url'; path: string }
  | { method: 'branch.switch'; path: string; target: string; expected: BranchSnapshot };

export type GitResult =
  | NativeWorkspaceChangePage
  | NativeWorkspaceChangeLineStats
  | NativeWorkspaceChangeDetail
  | BranchListing
  | string
  | undefined;

export type GitWorkerInput =
  | {
      kind: 'command';
      rootObservation: number;
      id?: number;
      scope?: NativeWorkspaceChangeScope;
      relatedScope?: NativeWorkspaceChangeScope;
      command: GitCommand;
    }
  | { kind: 'executionRoot'; id: number; root?: ExecutionRoot; error?: string };

export type GitWorkerOutput =
  | { kind: 'result'; id: number; result?: GitResult; error?: string }
  | {
      kind: 'executionRoot';
      id: number;
      scope: NativeWorkspaceChangeScope;
      side?: NativeWorkspaceChangeTarget;
    }
  | { kind: 'cancelExecutionRoot'; id: number }
  | { kind: 'event'; event: NativeWorkspaceChangeEvent }
  | {
      kind: 'overview';
      rootObservation: number;
      scope?: NativeWorkspaceChangeScope;
      overview?: NativeWorkspaceGitStatus;
    };

export function gitScopeKey(scope?: NativeWorkspaceChangeScope) {
  return (
    scope &&
    JSON.stringify([
      scope.generation,
      scope.viewSelection,
      scope.storeId,
      scope.sessionId,
      scope.workspaceId,
    ])
  );
}
