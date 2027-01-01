import type { PermissionControlRead } from '../storage/port';
import { AgentError, type ChangeEvent, type OwnerRef } from '../storage/types';

/** Owner-only invalidation of an unconsumed approval; never a synthetic answer. */
export interface RefreshApprovalInput {
  expectedStoreId: string;
  owner: OwnerRef;
  executionId: string;
  interactionId: string;
  policyRevision: string;
  controlReads?: readonly PermissionControlRead[];
}

export interface InvalidateAuthorizationCheckInput {
  expectedStoreId: string;
  owner: OwnerRef;
  executionId: string;
  /** Exact check, or the exact original policy when its in-flight reference is not returned yet. */
  checkExecutionId?: string;
  previousPolicyRevision: string;
  /** Only the original review owner can retire an unconsumed reservation on a mode change. */
  reviewControlReads?: readonly PermissionControlRead[];
  policyRevision: string;
  controlReads?: readonly PermissionControlRead[];
}

/** Only pre-dispatch authorization boundaries may restart on this error. */
export class AuthorizationRefreshRequired extends AgentError {
  constructor() {
    super('authorization_refresh_required');
  }
}

export class FileEditBatchRequiresIndependentReview extends AgentError {
  constructor() {
    super('file_edit_batch_requires_independent_policy_review');
  }
}

export type AuthorizationChangeWait = (
  cursor: string,
  signal: AbortSignal,
  timeoutMs: number,
) => Promise<readonly ChangeEvent[]>;

export function modeControlsChanged(
  previous: readonly PermissionControlRead[] | undefined,
  current: readonly PermissionControlRead[] | undefined,
): boolean {
  return (
    !!previous?.some(
      (read) =>
        read.kind === 'permission.mode' &&
        current?.some(
          (next) =>
            next.kind === read.kind && next.scope === read.scope && next.revision !== read.revision,
        ),
    ) &&
    !previous.some(
      (read) =>
        read.kind === 'workspace.trust' &&
        !current?.some(
          (next) =>
            next.kind === read.kind && next.scope === read.scope && next.revision === read.revision,
        ),
    )
  );
}

export class InstructionRefresh extends AgentError {
  constructor() {
    super('context_refresh_required');
  }
}
