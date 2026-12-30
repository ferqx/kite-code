import type { CommandRequest, Json } from './types';

export const startupWorktreeContinuingLocally = 'worktree_continuing_locally';
export const startupWorktreeContinuedLocally = 'worktree_continued_locally';

export type StartupRunRequest = Extract<CommandRequest, { kind: 'run.start' }>;
export type StartupWorktreeState =
  | 'reserved'
  | 'queued'
  | 'creating'
  | 'ready'
  | 'cleaning'
  | 'accepted'
  | 'failed'
  | 'cancelled';

export interface StartupWorktreeIdentity {
  dev: string;
  ino: string;
}

export interface StartupWorktreeRoot {
  rootUri: string;
  identity: StartupWorktreeIdentity;
}

export interface StartupWorktreeScope {
  expectedStoreId: string;
  subjectId: string;
  /** The original first-input Command ID is also the attempt ID. */
  commandId: string;
}

/** Private Service read model. Publish only the scoped presentation fields to clients. */
export interface StartupWorktreeAttempt {
  storeId: string;
  subjectId: string;
  workspaceId: string;
  sessionId: string;
  creationCommandId: string;
  commandId: string;
  startBranch: string | null;
  state: StartupWorktreeState;
  seq: string;
  revision: string;
  ownerId: string | null;
  request: StartupRunRequest | null;
  source: StartupWorktreeRoot | null;
  targetUri: string | null;
  baseOid: string | null;
  trustRevision: string | null;
  identity: StartupWorktreeIdentity | null;
  evidence: Json | null;
  cancellationCommandId: string | null;
  code: string | null;
}

export interface ReserveStartupWorktree extends StartupWorktreeScope {
  workspaceId: string;
  sessionId: string;
  creationCommandId: string;
  title: string;
  startBranch?: string;
  /** Older paired clients may reserve without supplying the authored text. */
  content?: string;
}

export interface AdmitStartupWorktree extends StartupWorktreeScope {
  request: StartupRunRequest;
  source: StartupWorktreeRoot;
  targetUri: string;
  baseOid: string;
  trustRevision: string;
  evidence?: Json;
}

export interface AdvanceStartupWorktree extends StartupWorktreeScope {
  expectedRevision: string;
  change: { ownerId: string; evidence?: Json } & (
    | {
        kind: 'reserveRemoval';
        token: string;
        sessionSnapshot?: { revision: string; nextSeq: string };
      }
    | { kind: 'finishRemoval'; token: string; removed: boolean; unknown: boolean }
    | { kind: 'creating' }
    | { kind: 'claimCleanup' }
    | { kind: 'reclaim'; priorOwnerId: string }
    | { kind: 'record'; evidence: Json }
    | { kind: 'ready'; identity: StartupWorktreeIdentity }
    // The exact submit request can carry saved attachment references when Git preflight fails.
    | { kind: 'cleaning'; reason?: string; preparedInput?: StartupRunRequest }
    | { kind: 'settled' }
  );
}

export type CommitStartupWorktree = StartupWorktreeScope &
  (
    | { expectedRevision: string; ownerId: string }
    | {
        local: {
          commandId: string;
          input?: { request: StartupRunRequest; trustRevision: string };
        };
      }
  );

export interface CancelStartupWorktree extends StartupWorktreeScope {
  cancellationCommandId: string;
  continueInWorkspace?: true;
}

export interface ListStartupWorktrees extends Omit<StartupWorktreeScope, 'commandId'> {
  sessionId?: string;
  pendingOnly?: boolean;
  afterSeq?: string;
  limit?: number;
}
