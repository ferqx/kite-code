// Generated from apps/service/src/http/schema. Run bun run generate:unified-api.
export type TraceOtelInstallRequest = { endpoint: string; sampleRate?: number };
export type TraceRemoteDeliveryStatus =
  | { kind: 'third_party'; status: 'not_applicable' }
  | { kind: 'opentelemetry'; status: 'not_started'; inspection: null }
  | {
      kind: 'opentelemetry';
      status: 'unavailable';
      inspection: null;
      code: 'inspection_unavailable';
    }
  | {
      kind: 'opentelemetry';
      status: 'available';
      inspection: {
        grant: { revision: string; epoch: string; active: boolean };
        openSpans: number;
        acceptedEvents: number;
        unmappedEvents: {
          notSpan: number;
          identityUnavailable: number;
          timingUnavailable: number;
          incompletePrefix: number;
        };
        outgoingTotal: number;
        outgoingStates: Array<{
          status:
            | 'pending'
            | 'sending'
            | 'accepted'
            | 'retry_wait'
            | 'rejected'
            | 'partial_unknown'
            | 'unconfirmed'
            | 'sampled_out'
            | 'stopped';
          count: number;
        }>;
        outgoing: Array<{
          key: string;
          taskId: string;
          status:
            | 'pending'
            | 'sending'
            | 'accepted'
            | 'retry_wait'
            | 'rejected'
            | 'partial_unknown'
            | 'unconfirmed'
            | 'sampled_out'
            | 'stopped';
          code:
            | (
                | (
                    | 'partial_success'
                    | 'response_unavailable'
                    | 'response_invalid'
                    | 'transport_unconfirmed'
                    | 'send_not_authorized'
                    | 'permission_revoked'
                    | 'task_cancelled'
                    | 'retry_exhausted'
                    | 'ECONNRESET'
                    | 'ECONNREFUSED'
                    | 'EPIPE'
                    | 'ETIMEDOUT'
                    | 'EAI_AGAIN'
                    | 'ENOTFOUND'
                    | 'ENETUNREACH'
                    | 'EHOSTUNREACH'
                  )
                | string
              )
            | null;
          attempts: number;
          rejectedCount: number | null;
          possibleDuplicate: 0 | 1;
        }>;
      };
    };
export type TraceInstallRequest = {
  manifest: {
    apiVersion: 1;
    name: string;
    history: boolean;
    eventKinds: Array<
      | 'command'
      | 'run'
      | 'model'
      | 'tool'
      | 'job'
      | 'interaction'
      | 'child'
      | 'context'
      | 'recovery'
      | 'artifact'
      | 'verification'
      | 'message'
    >;
    evidenceKinds: Array<
      | 'model_input'
      | 'model_output'
      | 'tool_input'
      | 'tool_result'
      | 'job_output'
      | 'artifact'
      | 'file_change'
      | 'verification'
      | 'interaction'
      | 'context'
      | 'message'
    >;
    origins: Array<string>;
    settings: { [key: string]: 'string' | 'number' | 'boolean' };
  };
  bundle: { apiVersion: 1; source: string; sha256: string };
};
export type TraceBundleValidation = { valid: true; digest: string };
export type TraceInstallResult = { installationId: string };
export type TraceInstallationList = {
  installations: Array<{
    kind: 'third_party' | 'opentelemetry';
    installationId: string;
    name: string;
    digest: string;
    status: 'installed' | 'configured' | 'enabled' | 'disabled' | 'uninstalled';
  }>;
};
export type TraceInstallation = {
  kind: 'third_party' | 'opentelemetry';
  installationId: string;
  name: string;
  digest: string;
  status: 'installed' | 'configured' | 'enabled' | 'disabled' | 'uninstalled';
  manifest: {
    apiVersion: 1;
    name: string;
    history: boolean;
    eventKinds: Array<
      | 'command'
      | 'run'
      | 'model'
      | 'tool'
      | 'job'
      | 'interaction'
      | 'child'
      | 'context'
      | 'recovery'
      | 'artifact'
      | 'verification'
      | 'message'
    >;
    evidenceKinds: Array<
      | 'model_input'
      | 'model_output'
      | 'tool_input'
      | 'tool_result'
      | 'job_output'
      | 'artifact'
      | 'file_change'
      | 'verification'
      | 'interaction'
      | 'context'
      | 'message'
    >;
    origins: Array<string>;
    settings: { [key: string]: 'string' | 'number' | 'boolean' };
  };
  settings: { [key: string]: string | number | boolean };
  grant: {
    revision: string;
    epoch: string;
    active: boolean;
    grant: {
      scopes: Array<{ storeId: string; sessionId: string; runId?: string; executionId?: string }>;
      eventKinds: Array<
        | 'command'
        | 'run'
        | 'model'
        | 'tool'
        | 'job'
        | 'interaction'
        | 'child'
        | 'context'
        | 'recovery'
        | 'artifact'
        | 'verification'
        | 'message'
      >;
      metadata: Array<'timing' | 'usage' | 'output_checkpoint'>;
      evidenceKinds: Array<
        | 'model_input'
        | 'model_output'
        | 'tool_input'
        | 'tool_result'
        | 'job_output'
        | 'artifact'
        | 'file_change'
        | 'verification'
        | 'interaction'
        | 'context'
        | 'message'
      >;
      origins: Array<string>;
      originalIdentity: boolean;
      allowHistory: boolean;
      credentialHandles?: Array<string>;
      allowPrivateNetwork?: boolean;
      evidenceContent?: 'redacted' | 'full';
    };
  } | null;
  partitions: Array<{
    id: string;
    installationId: string;
    epoch: string;
    lane: 'live' | 'history';
    exportId?: string;
    scope: {
      storeId: string;
      sessionId: string;
      runId?: string;
      executionId?: string;
      eventKinds?: Array<
        | 'command'
        | 'run'
        | 'model'
        | 'tool'
        | 'job'
        | 'interaction'
        | 'child'
        | 'context'
        | 'recovery'
        | 'artifact'
        | 'verification'
        | 'message'
      >;
    };
    fromCursor: string;
    upperCursor: string;
    sourceScanPosition: string;
    contiguousAcknowledgedPosition: string;
    status: 'active' | 'paused' | 'cancelled' | 'revoked' | 'unavailable';
    integrity: {
      facts: 'complete' | 'partial' | 'unknown';
      identityConfidence: 'verified_origin' | 'legacy_local';
      reasons: Array<
        | 'legacy_format'
        | 'history_purged'
        | 'missing_fact'
        | 'corrupt_fact'
        | 'unknown_version'
        | 'unknown_event'
        | 'identity_unverified'
        | 'missing_material'
        | 'truncated_material'
        | 'incomplete_prefix'
        | 'source_unavailable'
      >;
    };
    pending: number;
    deadLetter: number;
    exhausted: boolean;
    deliveryComplete: boolean;
    contentMode: 'metadata' | 'authorized_evidence';
  }>;
  credentials: Array<{ handle: string; origin: string; active: boolean }>;
};
export type TraceAction = Record<string, never>;
export type TraceActionResult = { completed: true };
export type TraceConfigureRequest = { settings: { [key: string]: string | number | boolean } };
export type TraceGrantRequest = {
  scopes: Array<{ storeId: string; sessionId: string; runId?: string; executionId?: string }>;
  eventKinds: Array<
    | 'command'
    | 'run'
    | 'model'
    | 'tool'
    | 'job'
    | 'interaction'
    | 'child'
    | 'context'
    | 'recovery'
    | 'artifact'
    | 'verification'
    | 'message'
  >;
  metadata: Array<'timing' | 'usage' | 'output_checkpoint'>;
  evidenceKinds: Array<
    | 'model_input'
    | 'model_output'
    | 'tool_input'
    | 'tool_result'
    | 'job_output'
    | 'artifact'
    | 'file_change'
    | 'verification'
    | 'interaction'
    | 'context'
    | 'message'
  >;
  origins: Array<string>;
  originalIdentity: boolean;
  allowHistory: boolean;
  credentialHandles?: Array<string>;
  allowPrivateNetwork?: boolean;
  evidenceContent?: 'redacted' | 'full';
};
export type TraceHistoryRequest = {
  scope: { storeId: string; sessionId: string; runId?: string; executionId?: string };
  fromSequence?: string;
  toSequence?: string;
  eventKinds?: Array<
    | 'command'
    | 'run'
    | 'model'
    | 'tool'
    | 'job'
    | 'interaction'
    | 'child'
    | 'context'
    | 'recovery'
    | 'artifact'
    | 'verification'
    | 'message'
  >;
  contentMode: 'metadata' | 'authorized_evidence';
};
export type TraceHistoryResult = { partitionId: string };
export type TracePartitionStatus = {
  id: string;
  installationId: string;
  epoch: string;
  lane: 'live' | 'history';
  exportId?: string;
  scope: {
    storeId: string;
    sessionId: string;
    runId?: string;
    executionId?: string;
    eventKinds?: Array<
      | 'command'
      | 'run'
      | 'model'
      | 'tool'
      | 'job'
      | 'interaction'
      | 'child'
      | 'context'
      | 'recovery'
      | 'artifact'
      | 'verification'
      | 'message'
    >;
  };
  fromCursor: string;
  upperCursor: string;
  sourceScanPosition: string;
  contiguousAcknowledgedPosition: string;
  status: 'active' | 'paused' | 'cancelled' | 'revoked' | 'unavailable';
  integrity: {
    facts: 'complete' | 'partial' | 'unknown';
    identityConfidence: 'verified_origin' | 'legacy_local';
    reasons: Array<
      | 'legacy_format'
      | 'history_purged'
      | 'missing_fact'
      | 'corrupt_fact'
      | 'unknown_version'
      | 'unknown_event'
      | 'identity_unverified'
      | 'missing_material'
      | 'truncated_material'
      | 'incomplete_prefix'
      | 'source_unavailable'
    >;
  };
  pending: number;
  deadLetter: number;
  exhausted: boolean;
  deliveryComplete: boolean;
  contentMode: 'metadata' | 'authorized_evidence';
};
export type TraceDeadLetterList = {
  entries: Array<{
    eventId: string;
    sequence: string;
    attempts: number;
    reason:
      | 'retry'
      | 'invalid_event'
      | 'unsupported_kind'
      | 'capacity_exceeded'
      | 'delivery_failed';
  }>;
};
export type TraceCredentialBind = { origin: string; secret: string };
export type TraceCredentialResult = { handle: string; origin: string };
export type TraceCredentialRevoke = { handle: string };
export type FileCheckpointListQuery = { afterKey?: string; limit?: number };
export type FileCheckpointBaseline = { hash: string; size: number; device: string; inode: string };
export type FileCheckpointArtifact = {
  id: string;
  mediaType: 'application/octet-stream';
  size: string;
  scope: { kind: 'execution'; id: string };
};
export type FileCheckpointBoundary = {
  storeId: string;
  workspaceId: string;
  executionRoot?: { epoch: string; identity: { device: string; inode: string } };
  sessionId: string;
  runId: string;
  contextSelectionId: string;
  messageId: string | null;
  messageSeq: string;
  triggerMessageId: string;
  triggerSeq: string;
};
export type FileCheckpoint = {
  id: string;
  boundary: {
    storeId: string;
    workspaceId: string;
    executionRoot?: { epoch: string; identity: { device: string; inode: string } };
    sessionId: string;
    runId: string;
    contextSelectionId: string;
    messageId: string | null;
    messageSeq: string;
    triggerMessageId: string;
    triggerSeq: string;
  };
  workspace: { device: string; inode: string };
};
export type FileCheckpointRestoreJournal =
  | {
      id: string;
      checkpointId: string;
      phase: 'blocked';
      reason: 'checkpoint_restore_boundary_unavailable';
      headRevision: string;
      fileRevisions: Array<{ path: string; revision: string }>;
    }
  | {
      id: string;
      checkpointId: string;
      executionId: string;
      planDigest: string;
      phase: 'restoring' | 'restored' | 'failed' | 'outcome_unknown';
      files: Array<{
        path: string;
        operation: 'restore' | 'remove' | 'unchanged';
        state:
          | 'not_started'
          | 'pending'
          | 'restored'
          | 'removed'
          | 'unchanged'
          | 'failed'
          | 'outcome_unknown';
        expected: { hash: string; size: number; device: string; inode: string };
        original: { hash: string; size: number; device: string; inode: string } | null;
        preimage: {
          id: string;
          mediaType: 'application/octet-stream';
          size: string;
          scope: { kind: 'execution'; id: string };
        } | null;
        error: string | null;
      }>;
    }
  | {
      id: string;
      checkpointId: string;
      executionId: string;
      planDigest: string;
      phase: 'restoring' | 'restored' | 'failed' | 'outcome_unknown';
      files: Array<{
        path: string;
        operation: 'restore' | 'remove' | 'unchanged';
        state:
          | 'not_started'
          | 'pending'
          | 'restored'
          | 'removed'
          | 'unchanged'
          | 'failed'
          | 'outcome_unknown';
        expected: { hash: string; size: number; device: string; inode: string } | null;
        original: { hash: string; size: number; device: string; inode: string } | null;
        preimage: {
          id: string;
          mediaType: 'application/octet-stream';
          size: string;
          scope: { kind: 'execution'; id: string };
        } | null;
        error: string | null;
        confirmedPost: {
          baseline: { hash: string; size: number; device: string; inode: string } | null;
        } | null;
      }>;
      rootWorkSeq: string;
    };
export type FileCheckpointPage = {
  storeId: string;
  sessionId: string;
  workspaceId: string;
  payload: {
    items: Array<{
      checkpoint: {
        id: string;
        boundary: {
          storeId: string;
          workspaceId: string;
          executionRoot?: { epoch: string; identity: { device: string; inode: string } };
          sessionId: string;
          runId: string;
          contextSelectionId: string;
          messageId: string | null;
          messageSeq: string;
          triggerMessageId: string;
          triggerSeq: string;
        };
        workspace: { device: string; inode: string };
      };
      revision: string;
      recordedAt?: number;
    }>;
    nextAfterKey: string | null;
  };
};
export type FileCheckpointDetail = {
  storeId: string;
  sessionId: string;
  workspaceId: string;
  payload: {
    checkpoint: {
      id: string;
      boundary: {
        storeId: string;
        workspaceId: string;
        executionRoot?: { epoch: string; identity: { device: string; inode: string } };
        sessionId: string;
        runId: string;
        contextSelectionId: string;
        messageId: string | null;
        messageSeq: string;
        triggerMessageId: string;
        triggerSeq: string;
      };
      workspace: { device: string; inode: string };
    };
    files: Array<{
      path: string;
      recordRevision: string;
      status: 'restore' | 'remove' | 'unchanged' | 'conflict' | 'unavailable';
      reason: string | null;
      preimage: {
        id: string;
        mediaType: 'application/octet-stream';
        size: string;
        scope: { kind: 'execution'; id: string };
      } | null;
      original: { hash: string; size: number; device: string; inode: string } | null;
      expected: { hash: string; size: number; device: string; inode: string } | null;
      textChange?: {
        addedLines: number;
        removedLines: number;
        preview: string;
        truncated: boolean;
      } | null;
    }>;
  };
};
export type FileRestoreStatus = {
  storeId: string;
  sessionId: string;
  workspaceId: string;
  payload: {
    journal:
      | (
          | {
              id: string;
              checkpointId: string;
              phase: 'blocked';
              reason: 'checkpoint_restore_boundary_unavailable';
              headRevision: string;
              fileRevisions: Array<{ path: string; revision: string }>;
            }
          | {
              id: string;
              checkpointId: string;
              executionId: string;
              planDigest: string;
              phase: 'restoring' | 'restored' | 'failed' | 'outcome_unknown';
              files: Array<{
                path: string;
                operation: 'restore' | 'remove' | 'unchanged';
                state:
                  | 'not_started'
                  | 'pending'
                  | 'restored'
                  | 'removed'
                  | 'unchanged'
                  | 'failed'
                  | 'outcome_unknown';
                expected: { hash: string; size: number; device: string; inode: string };
                original: { hash: string; size: number; device: string; inode: string } | null;
                preimage: {
                  id: string;
                  mediaType: 'application/octet-stream';
                  size: string;
                  scope: { kind: 'execution'; id: string };
                } | null;
                error: string | null;
              }>;
            }
          | {
              id: string;
              checkpointId: string;
              executionId: string;
              planDigest: string;
              phase: 'restoring' | 'restored' | 'failed' | 'outcome_unknown';
              files: Array<{
                path: string;
                operation: 'restore' | 'remove' | 'unchanged';
                state:
                  | 'not_started'
                  | 'pending'
                  | 'restored'
                  | 'removed'
                  | 'unchanged'
                  | 'failed'
                  | 'outcome_unknown';
                expected: { hash: string; size: number; device: string; inode: string } | null;
                original: { hash: string; size: number; device: string; inode: string } | null;
                preimage: {
                  id: string;
                  mediaType: 'application/octet-stream';
                  size: string;
                  scope: { kind: 'execution'; id: string };
                } | null;
                error: string | null;
                confirmedPost: {
                  baseline: { hash: string; size: number; device: string; inode: string } | null;
                } | null;
              }>;
              rootWorkSeq: string;
            }
        )
      | null;
    execution: {
      id: string;
      status:
        | 'planned'
        | 'dispatching'
        | 'running'
        | 'succeeded'
        | 'failed'
        | 'cancelled'
        | 'outcome_unknown';
      resultRevision: string;
    } | null;
  };
};
export type FileCheckpointRecoveryBoundary = {
  storeId: string;
  sessionId: string;
  workspaceId: string;
  contextSelectionId: string;
  checkpoint: {
    id: string;
    boundary: {
      storeId: string;
      workspaceId: string;
      executionRoot?: { epoch: string; identity: { device: string; inode: string } };
      sessionId: string;
      runId: string;
      contextSelectionId: string;
      messageId: string | null;
      messageSeq: string;
      triggerMessageId: string;
      triggerSeq: string;
    };
    workspace: { device: string; inode: string };
  };
  boundary: { messageId: string; seq: string } | null;
  trigger: { messageId: string; seq: string };
};
export type SessionLogQuery = {
  afterCursor: string;
  upperCursor?: string;
  limit?: number;
  storeId: string;
};
export type BrowserSessionLogQuery = { afterCursor: string; upperCursor?: string; limit?: number };
export type SessionLogDetails = {
  kind?: 'model' | 'tool' | 'job';
  definitionId?: string;
  definitionVersion?: string;
  commandId?: string;
  runId?: string;
  executionId?: string;
  interactionId?: string;
  attempt?: number;
  policy?: {
    targetExecutionId: string;
    policyEvidenceId: string;
    reason: 'reused_approval' | 'parent_review' | 'timeout_continue';
    source: { kind: 'check' | 'policy'; id: string; targetExecutionId?: string };
    requestedScope: {
      filesystem: 'workspace_write' | 'full_access';
      network: 'none' | 'internet';
    } | null;
    effectiveScope: {
      filesystem: 'workspace_write' | 'full_access';
      network: 'none' | 'internet';
    } | null;
  };
};
export type SessionLogEntry = {
  cursor: string;
  sessionId: string;
  objectId: string | string;
  type: string;
  revision: string;
  occurredAt: number | null;
  category:
    | 'command'
    | 'run'
    | 'execution'
    | 'interaction'
    | 'message'
    | 'context'
    | 'extension'
    | 'session'
    | 'other';
  recordedStatus:
    | (
        | 'accepted'
        | 'applied'
        | 'rejected'
        | 'needs_review'
        | 'running'
        | 'waiting_interaction'
        | 'waiting_execution'
        | 'cancelling'
        | 'completed'
        | 'failed'
        | 'cancelled'
        | 'interrupted'
        | 'planned'
        | 'dispatching'
        | 'succeeded'
        | 'outcome_unknown'
        | 'pending'
        | 'answered'
        | 'complete'
        | 'incomplete'
      )
    | null;
  summary: string;
  details: {
    kind?: 'model' | 'tool' | 'job';
    definitionId?: string;
    definitionVersion?: string;
    commandId?: string;
    runId?: string;
    executionId?: string;
    interactionId?: string;
    attempt?: number;
    policy?: {
      targetExecutionId: string;
      policyEvidenceId: string;
      reason: 'reused_approval' | 'parent_review' | 'timeout_continue';
      source: { kind: 'check' | 'policy'; id: string; targetExecutionId?: string };
      requestedScope: {
        filesystem: 'workspace_write' | 'full_access';
        network: 'none' | 'internet';
      } | null;
      effectiveScope: {
        filesystem: 'workspace_write' | 'full_access';
        network: 'none' | 'internet';
      } | null;
    };
  };
  modelExecutionId: string | null;
};
export type SessionLogPage = {
  storeId: string;
  sessionId: string;
  upperCursor: string;
  nextAfterCursor: string | null;
  replayFloor: string;
  snapshotCursor: string;
  entries: Array<{
    cursor: string;
    sessionId: string;
    objectId: string | string;
    type: string;
    revision: string;
    occurredAt: number | null;
    category:
      | 'command'
      | 'run'
      | 'execution'
      | 'interaction'
      | 'message'
      | 'context'
      | 'extension'
      | 'session'
      | 'other';
    recordedStatus:
      | (
          | 'accepted'
          | 'applied'
          | 'rejected'
          | 'needs_review'
          | 'running'
          | 'waiting_interaction'
          | 'waiting_execution'
          | 'cancelling'
          | 'completed'
          | 'failed'
          | 'cancelled'
          | 'interrupted'
          | 'planned'
          | 'dispatching'
          | 'succeeded'
          | 'outcome_unknown'
          | 'pending'
          | 'answered'
          | 'complete'
          | 'incomplete'
        )
      | null;
    summary: string;
    details: {
      kind?: 'model' | 'tool' | 'job';
      definitionId?: string;
      definitionVersion?: string;
      commandId?: string;
      runId?: string;
      executionId?: string;
      interactionId?: string;
      attempt?: number;
      policy?: {
        targetExecutionId: string;
        policyEvidenceId: string;
        reason: 'reused_approval' | 'parent_review' | 'timeout_continue';
        source: { kind: 'check' | 'policy'; id: string; targetExecutionId?: string };
        requestedScope: {
          filesystem: 'workspace_write' | 'full_access';
          network: 'none' | 'internet';
        } | null;
        effectiveScope: {
          filesystem: 'workspace_write' | 'full_access';
          network: 'none' | 'internet';
        } | null;
      };
    };
    modelExecutionId: string | null;
  }>;
  complete: boolean;
};
type TrajectoryScope___schema0 = string;
type TrajectoryScope___schema1 =
  | 'command'
  | 'run'
  | 'model'
  | 'tool'
  | 'job'
  | 'interaction'
  | 'child'
  | 'context'
  | 'recovery'
  | 'artifact'
  | 'verification'
  | 'message';
export type TrajectoryScope = {
  storeId: TrajectoryScope___schema0;
  sessionId: TrajectoryScope___schema0;
  runId?: TrajectoryScope___schema0;
  executionId?: TrajectoryScope___schema0;
  eventKinds?: Array<TrajectoryScope___schema1>;
};
type TrajectorySnapshot___schema0 = string;
type TrajectorySnapshot___schema1 =
  | 'command'
  | 'run'
  | 'model'
  | 'tool'
  | 'job'
  | 'interaction'
  | 'child'
  | 'context'
  | 'recovery'
  | 'artifact'
  | 'verification'
  | 'message';
type TrajectorySnapshot___schema2 = string;
export type TrajectorySnapshot = {
  storeId: TrajectorySnapshot___schema0;
  sessionId: TrajectorySnapshot___schema0;
  runId?: TrajectorySnapshot___schema0;
  executionId?: TrajectorySnapshot___schema0;
  eventKinds?: Array<TrajectorySnapshot___schema1>;
  upperCursor: TrajectorySnapshot___schema2;
  historyCoverage: {
    enabledAfterCursor: TrajectorySnapshot___schema2;
    upperCursor: TrajectorySnapshot___schema2;
    status: 'retained' | 'legacy' | 'purged' | 'unknown';
    integrity: {
      facts: 'complete' | 'partial' | 'unknown';
      identityConfidence: 'verified_origin' | 'legacy_local';
      reasons: Array<
        | 'legacy_format'
        | 'history_purged'
        | 'missing_fact'
        | 'corrupt_fact'
        | 'unknown_version'
        | 'unknown_event'
        | 'identity_unverified'
        | 'missing_material'
        | 'truncated_material'
        | 'incomplete_prefix'
        | 'source_unavailable'
      >;
    };
  };
  formatVersion: 1;
};
type TrajectoryReadRequest___schema0 = string;
type TrajectoryReadRequest___schema1 =
  | 'command'
  | 'run'
  | 'model'
  | 'tool'
  | 'job'
  | 'interaction'
  | 'child'
  | 'context'
  | 'recovery'
  | 'artifact'
  | 'verification'
  | 'message';
type TrajectoryReadRequest___schema2 = string;
export type TrajectoryReadRequest = {
  storeId: TrajectoryReadRequest___schema0;
  sessionId: TrajectoryReadRequest___schema0;
  runId?: TrajectoryReadRequest___schema0;
  executionId?: TrajectoryReadRequest___schema0;
  eventKinds?: Array<TrajectoryReadRequest___schema1>;
  afterCursor: TrajectoryReadRequest___schema2;
  upperCursor: TrajectoryReadRequest___schema2;
  limit?: number;
};
type TrajectoryPage___schema0 = string;
type TrajectoryPage___schema1 =
  | 'command'
  | 'run'
  | 'model'
  | 'tool'
  | 'job'
  | 'interaction'
  | 'child'
  | 'context'
  | 'recovery'
  | 'artifact'
  | 'verification'
  | 'message';
type TrajectoryPage___schema2 = string;
type TrajectoryPage___schema3 =
  | {
      schema: TrajectoryPage___schema4;
      schemaVersion: TrajectoryPage___schema5;
      eventId: TrajectoryPage___schema6;
      sequence: TrajectoryPage___schema2;
      origin: TrajectoryPage___schema7;
      sessionId: TrajectoryPage___schema0;
      forkSource?: TrajectoryPage___schema8;
      workspaceId: TrajectoryPage___schema0;
      runId?: TrajectoryPage___schema9;
      executionId?: TrajectoryPage___schema10;
      parentExecutionId?: TrajectoryPage___schema11;
      executionOriginStoreId?: TrajectoryPage___schema12;
      runOriginStoreId?: TrajectoryPage___schema13;
      operationOriginStoreId?: TrajectoryPage___schema14;
      parentExecutionOriginStoreId?: TrajectoryPage___schema15;
      messageOriginStoreId?: TrajectoryPage___schema16;
      operationId?: TrajectoryPage___schema17;
      attempt?: TrajectoryPage___schema18;
      sourceEventType: TrajectoryPage___schema19;
      sourceRecordRevision: TrajectoryPage___schema2;
      phase: TrajectoryPage___schema20;
      recordedStatus: TrajectoryPage___schema21;
      occurredAt: TrajectoryPage___schema22;
      identityConfidence: TrajectoryPage___schema23;
      evidenceRefs: TrajectoryPage___schema24;
      kind: 'message';
      attributes: {
        display?: {
          title?: TrajectoryPage___schema25;
          kind: 'message';
          summary?: string;
          outputPresence?: TrajectoryPage___schema26;
        };
        messageId: TrajectoryPage___schema0;
        role: 'user' | 'assistant';
        messageSeq: TrajectoryPage___schema2;
        revision: TrajectoryPage___schema2;
        status: 'complete' | 'incomplete';
      };
    }
  | {
      schema: TrajectoryPage___schema4;
      schemaVersion: TrajectoryPage___schema5;
      eventId: TrajectoryPage___schema6;
      sequence: TrajectoryPage___schema2;
      origin: TrajectoryPage___schema7;
      sessionId: TrajectoryPage___schema0;
      forkSource?: TrajectoryPage___schema8;
      workspaceId: TrajectoryPage___schema0;
      runId?: TrajectoryPage___schema9;
      executionId?: TrajectoryPage___schema10;
      parentExecutionId?: TrajectoryPage___schema11;
      executionOriginStoreId?: TrajectoryPage___schema12;
      runOriginStoreId?: TrajectoryPage___schema13;
      operationOriginStoreId?: TrajectoryPage___schema14;
      parentExecutionOriginStoreId?: TrajectoryPage___schema15;
      messageOriginStoreId?: TrajectoryPage___schema16;
      operationId?: TrajectoryPage___schema17;
      attempt?: TrajectoryPage___schema18;
      sourceEventType: TrajectoryPage___schema19;
      sourceRecordRevision: TrajectoryPage___schema2;
      phase: TrajectoryPage___schema20;
      recordedStatus: TrajectoryPage___schema21;
      occurredAt: TrajectoryPage___schema22;
      identityConfidence: TrajectoryPage___schema23;
      evidenceRefs: TrajectoryPage___schema24;
      kind: 'command';
      attributes: {
        commandId: TrajectoryPage___schema0;
        commandType?: string;
        reasonCode?: string;
      };
    }
  | {
      schema: TrajectoryPage___schema4;
      schemaVersion: TrajectoryPage___schema5;
      eventId: TrajectoryPage___schema6;
      sequence: TrajectoryPage___schema2;
      origin: TrajectoryPage___schema7;
      sessionId: TrajectoryPage___schema0;
      forkSource?: TrajectoryPage___schema8;
      workspaceId: TrajectoryPage___schema0;
      runId?: TrajectoryPage___schema9;
      executionId?: TrajectoryPage___schema10;
      parentExecutionId?: TrajectoryPage___schema11;
      executionOriginStoreId?: TrajectoryPage___schema12;
      runOriginStoreId?: TrajectoryPage___schema13;
      operationOriginStoreId?: TrajectoryPage___schema14;
      parentExecutionOriginStoreId?: TrajectoryPage___schema15;
      messageOriginStoreId?: TrajectoryPage___schema16;
      operationId?: TrajectoryPage___schema17;
      attempt?: TrajectoryPage___schema18;
      sourceEventType: TrajectoryPage___schema19;
      sourceRecordRevision: TrajectoryPage___schema2;
      phase: TrajectoryPage___schema20;
      recordedStatus: TrajectoryPage___schema21;
      occurredAt: TrajectoryPage___schema22;
      identityConfidence: TrajectoryPage___schema23;
      evidenceRefs: TrajectoryPage___schema24;
      kind: 'run';
      attributes: {
        commandId?: TrajectoryPage___schema0;
        rootWorkCommandId?: TrajectoryPage___schema0;
        rootWorkSeq?: TrajectoryPage___schema2;
        reasonCode?: string;
        cancellationRequested?: boolean;
      };
    }
  | {
      schema: TrajectoryPage___schema4;
      schemaVersion: TrajectoryPage___schema5;
      eventId: TrajectoryPage___schema6;
      sequence: TrajectoryPage___schema2;
      origin: TrajectoryPage___schema7;
      sessionId: TrajectoryPage___schema0;
      forkSource?: TrajectoryPage___schema8;
      workspaceId: TrajectoryPage___schema0;
      runId?: TrajectoryPage___schema9;
      executionId?: TrajectoryPage___schema10;
      parentExecutionId?: TrajectoryPage___schema11;
      executionOriginStoreId?: TrajectoryPage___schema12;
      runOriginStoreId?: TrajectoryPage___schema13;
      operationOriginStoreId?: TrajectoryPage___schema14;
      parentExecutionOriginStoreId?: TrajectoryPage___schema15;
      messageOriginStoreId?: TrajectoryPage___schema16;
      operationId?: TrajectoryPage___schema17;
      attempt?: TrajectoryPage___schema18;
      sourceEventType: TrajectoryPage___schema19;
      sourceRecordRevision: TrajectoryPage___schema2;
      phase: TrajectoryPage___schema20;
      recordedStatus: TrajectoryPage___schema21;
      occurredAt: TrajectoryPage___schema22;
      identityConfidence: TrajectoryPage___schema23;
      evidenceRefs: TrajectoryPage___schema24;
      kind: 'model';
      attributes: {
        commandId?: TrajectoryPage___schema27;
        rootWorkCommandId?: TrajectoryPage___schema28;
        rootWorkSeq?: TrajectoryPage___schema29;
        definitionId?: TrajectoryPage___schema30;
        definitionVersion?: TrajectoryPage___schema31;
        display?: TrajectoryPage___schema32;
        compressionId?: TrajectoryPage___schema0;
        compressionTrigger?: 'automatic' | 'manual';
        compression?: TrajectoryPage___schema33;
        resultRevision?: TrajectoryPage___schema2;
        previousExecutionId?: TrajectoryPage___schema0;
        previousExecutionOriginStoreId?: TrajectoryPage___schema0;
        retryReason?: 'provider_unavailable' | 'connection_failed' | 'stream_incomplete';
        retryAttempt?: number;
        maxAttempts?: number | null;
        usage?: {
          inputTokens?: TrajectoryPage___schema2;
          outputTokens?: TrajectoryPage___schema2;
          totalTokens?: TrajectoryPage___schema2;
          cachedInputTokens?: TrajectoryPage___schema2;
        };
      };
    }
  | {
      schema: TrajectoryPage___schema4;
      schemaVersion: TrajectoryPage___schema5;
      eventId: TrajectoryPage___schema6;
      sequence: TrajectoryPage___schema2;
      origin: TrajectoryPage___schema7;
      sessionId: TrajectoryPage___schema0;
      forkSource?: TrajectoryPage___schema8;
      workspaceId: TrajectoryPage___schema0;
      runId?: TrajectoryPage___schema9;
      executionId?: TrajectoryPage___schema10;
      parentExecutionId?: TrajectoryPage___schema11;
      executionOriginStoreId?: TrajectoryPage___schema12;
      runOriginStoreId?: TrajectoryPage___schema13;
      operationOriginStoreId?: TrajectoryPage___schema14;
      parentExecutionOriginStoreId?: TrajectoryPage___schema15;
      messageOriginStoreId?: TrajectoryPage___schema16;
      operationId?: TrajectoryPage___schema17;
      attempt?: TrajectoryPage___schema18;
      sourceEventType: TrajectoryPage___schema19;
      sourceRecordRevision: TrajectoryPage___schema2;
      phase: TrajectoryPage___schema20;
      recordedStatus: TrajectoryPage___schema21;
      occurredAt: TrajectoryPage___schema22;
      identityConfidence: TrajectoryPage___schema23;
      evidenceRefs: TrajectoryPage___schema24;
      kind: 'tool';
      attributes: {
        commandId?: TrajectoryPage___schema27;
        rootWorkCommandId?: TrajectoryPage___schema28;
        rootWorkSeq?: TrajectoryPage___schema29;
        definitionId?: TrajectoryPage___schema30;
        definitionVersion?: TrajectoryPage___schema31;
        display?: TrajectoryPage___schema32;
        upperOutputSeq?: TrajectoryPage___schema35;
        stream?: TrajectoryPage___schema36;
        gaps?: TrajectoryPage___schema37;
        droppedBytes?: TrajectoryPage___schema38;
        truncated?: TrajectoryPage___schema39;
        callId?: TrajectoryPage___schema0;
        resultRevision?: TrajectoryPage___schema2;
      };
    }
  | {
      schema: TrajectoryPage___schema4;
      schemaVersion: TrajectoryPage___schema5;
      eventId: TrajectoryPage___schema6;
      sequence: TrajectoryPage___schema2;
      origin: TrajectoryPage___schema7;
      sessionId: TrajectoryPage___schema0;
      forkSource?: TrajectoryPage___schema8;
      workspaceId: TrajectoryPage___schema0;
      runId?: TrajectoryPage___schema9;
      executionId?: TrajectoryPage___schema10;
      parentExecutionId?: TrajectoryPage___schema11;
      executionOriginStoreId?: TrajectoryPage___schema12;
      runOriginStoreId?: TrajectoryPage___schema13;
      operationOriginStoreId?: TrajectoryPage___schema14;
      parentExecutionOriginStoreId?: TrajectoryPage___schema15;
      messageOriginStoreId?: TrajectoryPage___schema16;
      operationId?: TrajectoryPage___schema17;
      attempt?: TrajectoryPage___schema18;
      sourceEventType: TrajectoryPage___schema19;
      sourceRecordRevision: TrajectoryPage___schema2;
      phase: TrajectoryPage___schema20;
      recordedStatus: TrajectoryPage___schema21;
      occurredAt: TrajectoryPage___schema22;
      identityConfidence: TrajectoryPage___schema23;
      evidenceRefs: TrajectoryPage___schema24;
      kind: 'job';
      attributes: {
        commandId?: TrajectoryPage___schema27;
        rootWorkCommandId?: TrajectoryPage___schema28;
        rootWorkSeq?: TrajectoryPage___schema29;
        definitionId?: TrajectoryPage___schema30;
        definitionVersion?: TrajectoryPage___schema31;
        display?: TrajectoryPage___schema32;
        childSessionId?: TrajectoryPage___schema0;
        delivery?: 'pending' | 'consumed' | 'suppressed';
        deliveryReasonCode?: string;
        resultRevision?: TrajectoryPage___schema2;
        upperOutputSeq?: TrajectoryPage___schema35;
        stream?: TrajectoryPage___schema36;
        gaps?: TrajectoryPage___schema37;
        droppedBytes?: TrajectoryPage___schema38;
        truncated?: TrajectoryPage___schema39;
      };
    }
  | {
      schema: TrajectoryPage___schema4;
      schemaVersion: TrajectoryPage___schema5;
      eventId: TrajectoryPage___schema6;
      sequence: TrajectoryPage___schema2;
      origin: TrajectoryPage___schema7;
      sessionId: TrajectoryPage___schema0;
      forkSource?: TrajectoryPage___schema8;
      workspaceId: TrajectoryPage___schema0;
      runId?: TrajectoryPage___schema9;
      executionId?: TrajectoryPage___schema10;
      parentExecutionId?: TrajectoryPage___schema11;
      executionOriginStoreId?: TrajectoryPage___schema12;
      runOriginStoreId?: TrajectoryPage___schema13;
      operationOriginStoreId?: TrajectoryPage___schema14;
      parentExecutionOriginStoreId?: TrajectoryPage___schema15;
      messageOriginStoreId?: TrajectoryPage___schema16;
      operationId?: TrajectoryPage___schema17;
      attempt?: TrajectoryPage___schema18;
      sourceEventType: TrajectoryPage___schema19;
      sourceRecordRevision: TrajectoryPage___schema2;
      phase: TrajectoryPage___schema20;
      recordedStatus: TrajectoryPage___schema21;
      occurredAt: TrajectoryPage___schema22;
      identityConfidence: TrajectoryPage___schema23;
      evidenceRefs: TrajectoryPage___schema24;
      kind: 'interaction';
      attributes: {
        interactionId: TrajectoryPage___schema0;
        interactionKind?: 'approval' | 'question' | 'plan_review';
        revision: TrajectoryPage___schema2;
        decision?: 'requested' | 'projected' | 'answered' | 'accepted' | 'rejected' | 'cancelled';
      };
    }
  | {
      schema: TrajectoryPage___schema4;
      schemaVersion: TrajectoryPage___schema5;
      eventId: TrajectoryPage___schema6;
      sequence: TrajectoryPage___schema2;
      origin: TrajectoryPage___schema7;
      sessionId: TrajectoryPage___schema0;
      forkSource?: TrajectoryPage___schema8;
      workspaceId: TrajectoryPage___schema0;
      runId?: TrajectoryPage___schema9;
      executionId?: TrajectoryPage___schema10;
      parentExecutionId?: TrajectoryPage___schema11;
      executionOriginStoreId?: TrajectoryPage___schema12;
      runOriginStoreId?: TrajectoryPage___schema13;
      operationOriginStoreId?: TrajectoryPage___schema14;
      parentExecutionOriginStoreId?: TrajectoryPage___schema15;
      messageOriginStoreId?: TrajectoryPage___schema16;
      operationId?: TrajectoryPage___schema17;
      attempt?: TrajectoryPage___schema18;
      sourceEventType: TrajectoryPage___schema19;
      sourceRecordRevision: TrajectoryPage___schema2;
      phase: TrajectoryPage___schema20;
      recordedStatus: TrajectoryPage___schema21;
      occurredAt: TrajectoryPage___schema22;
      identityConfidence: TrajectoryPage___schema23;
      evidenceRefs: TrajectoryPage___schema24;
      kind: 'child';
      attributes: {
        childSessionId: TrajectoryPage___schema0;
        carrierExecutionId: TrajectoryPage___schema0;
        childRunId?: TrajectoryPage___schema0;
        delivery?: 'pending' | 'accepted' | 'delivered' | 'rejected';
      };
    }
  | {
      schema: TrajectoryPage___schema4;
      schemaVersion: TrajectoryPage___schema5;
      eventId: TrajectoryPage___schema6;
      sequence: TrajectoryPage___schema2;
      origin: TrajectoryPage___schema7;
      sessionId: TrajectoryPage___schema0;
      forkSource?: TrajectoryPage___schema8;
      workspaceId: TrajectoryPage___schema0;
      runId?: TrajectoryPage___schema9;
      executionId?: TrajectoryPage___schema10;
      parentExecutionId?: TrajectoryPage___schema11;
      executionOriginStoreId?: TrajectoryPage___schema12;
      runOriginStoreId?: TrajectoryPage___schema13;
      operationOriginStoreId?: TrajectoryPage___schema14;
      parentExecutionOriginStoreId?: TrajectoryPage___schema15;
      messageOriginStoreId?: TrajectoryPage___schema16;
      operationId?: TrajectoryPage___schema17;
      attempt?: TrajectoryPage___schema18;
      sourceEventType: TrajectoryPage___schema19;
      sourceRecordRevision: TrajectoryPage___schema2;
      phase: TrajectoryPage___schema20;
      recordedStatus: TrajectoryPage___schema21;
      occurredAt: TrajectoryPage___schema22;
      identityConfidence: TrajectoryPage___schema23;
      evidenceRefs: TrajectoryPage___schema24;
      kind: 'context';
      attributes: {
        selectionId?: TrajectoryPage___schema0;
        compressionId?: TrajectoryPage___schema0;
        compressionTrigger?: 'automatic' | 'manual';
        compression?: TrajectoryPage___schema33;
        revision?: TrajectoryPage___schema2;
        action?: 'selected' | 'compressed' | 'published';
      };
    }
  | {
      schema: TrajectoryPage___schema4;
      schemaVersion: TrajectoryPage___schema5;
      eventId: TrajectoryPage___schema6;
      sequence: TrajectoryPage___schema2;
      origin: TrajectoryPage___schema7;
      sessionId: TrajectoryPage___schema0;
      forkSource?: TrajectoryPage___schema8;
      workspaceId: TrajectoryPage___schema0;
      runId?: TrajectoryPage___schema9;
      executionId?: TrajectoryPage___schema10;
      parentExecutionId?: TrajectoryPage___schema11;
      executionOriginStoreId?: TrajectoryPage___schema12;
      runOriginStoreId?: TrajectoryPage___schema13;
      operationOriginStoreId?: TrajectoryPage___schema14;
      parentExecutionOriginStoreId?: TrajectoryPage___schema15;
      messageOriginStoreId?: TrajectoryPage___schema16;
      operationId?: TrajectoryPage___schema17;
      attempt?: TrajectoryPage___schema18;
      sourceEventType: TrajectoryPage___schema19;
      sourceRecordRevision: TrajectoryPage___schema2;
      phase: TrajectoryPage___schema20;
      recordedStatus: TrajectoryPage___schema21;
      occurredAt: TrajectoryPage___schema22;
      identityConfidence: TrajectoryPage___schema23;
      evidenceRefs: TrajectoryPage___schema24;
      kind: 'recovery';
      attributes: {
        reasonCode?: string;
        outcome?: 'interrupted' | 'unknown' | 'verified' | 'resumed' | 'failed';
      };
    }
  | {
      schema: TrajectoryPage___schema4;
      schemaVersion: TrajectoryPage___schema5;
      eventId: TrajectoryPage___schema6;
      sequence: TrajectoryPage___schema2;
      origin: TrajectoryPage___schema7;
      sessionId: TrajectoryPage___schema0;
      forkSource?: TrajectoryPage___schema8;
      workspaceId: TrajectoryPage___schema0;
      runId?: TrajectoryPage___schema9;
      executionId?: TrajectoryPage___schema10;
      parentExecutionId?: TrajectoryPage___schema11;
      executionOriginStoreId?: TrajectoryPage___schema12;
      runOriginStoreId?: TrajectoryPage___schema13;
      operationOriginStoreId?: TrajectoryPage___schema14;
      parentExecutionOriginStoreId?: TrajectoryPage___schema15;
      messageOriginStoreId?: TrajectoryPage___schema16;
      operationId?: TrajectoryPage___schema17;
      attempt?: TrajectoryPage___schema18;
      sourceEventType: TrajectoryPage___schema19;
      sourceRecordRevision: TrajectoryPage___schema2;
      phase: TrajectoryPage___schema20;
      recordedStatus: TrajectoryPage___schema21;
      occurredAt: TrajectoryPage___schema22;
      identityConfidence: TrajectoryPage___schema23;
      evidenceRefs: TrajectoryPage___schema24;
      kind: 'artifact';
      attributes: { artifactId: TrajectoryPage___schema0; mediaType?: string };
    }
  | {
      schema: TrajectoryPage___schema4;
      schemaVersion: TrajectoryPage___schema5;
      eventId: TrajectoryPage___schema6;
      sequence: TrajectoryPage___schema2;
      origin: TrajectoryPage___schema7;
      sessionId: TrajectoryPage___schema0;
      forkSource?: TrajectoryPage___schema8;
      workspaceId: TrajectoryPage___schema0;
      runId?: TrajectoryPage___schema9;
      executionId?: TrajectoryPage___schema10;
      parentExecutionId?: TrajectoryPage___schema11;
      executionOriginStoreId?: TrajectoryPage___schema12;
      runOriginStoreId?: TrajectoryPage___schema13;
      operationOriginStoreId?: TrajectoryPage___schema14;
      parentExecutionOriginStoreId?: TrajectoryPage___schema15;
      messageOriginStoreId?: TrajectoryPage___schema16;
      operationId?: TrajectoryPage___schema17;
      attempt?: TrajectoryPage___schema18;
      sourceEventType: TrajectoryPage___schema19;
      sourceRecordRevision: TrajectoryPage___schema2;
      phase: TrajectoryPage___schema20;
      recordedStatus: TrajectoryPage___schema21;
      occurredAt: TrajectoryPage___schema22;
      identityConfidence: TrajectoryPage___schema23;
      evidenceRefs: TrajectoryPage___schema24;
      kind: 'verification';
      attributes: {
        verificationId: TrajectoryPage___schema0;
        outcome: 'passed' | 'failed' | 'unknown';
        method: 'business_reconciliation' | 'required_check' | 'test_evidence';
      };
    }
  | {
      schema: TrajectoryPage___schema4;
      schemaVersion: TrajectoryPage___schema5;
      eventId: TrajectoryPage___schema6;
      sequence: TrajectoryPage___schema2;
      origin: TrajectoryPage___schema7;
      sessionId: TrajectoryPage___schema0;
      forkSource?: TrajectoryPage___schema8;
      workspaceId: TrajectoryPage___schema0;
      runId?: TrajectoryPage___schema9;
      executionId?: TrajectoryPage___schema10;
      parentExecutionId?: TrajectoryPage___schema11;
      executionOriginStoreId?: TrajectoryPage___schema12;
      runOriginStoreId?: TrajectoryPage___schema13;
      operationOriginStoreId?: TrajectoryPage___schema14;
      parentExecutionOriginStoreId?: TrajectoryPage___schema15;
      messageOriginStoreId?: TrajectoryPage___schema16;
      operationId?: TrajectoryPage___schema17;
      attempt?: TrajectoryPage___schema18;
      sourceEventType: TrajectoryPage___schema19;
      sourceRecordRevision: TrajectoryPage___schema2;
      phase: TrajectoryPage___schema20;
      recordedStatus: TrajectoryPage___schema21;
      occurredAt: TrajectoryPage___schema22;
      identityConfidence: TrajectoryPage___schema23;
      evidenceRefs: TrajectoryPage___schema24;
      kind: 'unknown';
      attributes: {
        reason: 'unrecognized_source_type' | 'legacy_fields_missing' | 'unsupported_version';
      };
    };
type TrajectoryPage___schema4 = 'kite.trajectory';
type TrajectoryPage___schema5 = 1;
type TrajectoryPage___schema6 = string;
type TrajectoryPage___schema7 = {
  storeId: TrajectoryPage___schema0;
  cursor: TrajectoryPage___schema2;
};
type TrajectoryPage___schema8 = {
  sessionId: TrajectoryPage___schema0;
  upperCursor: TrajectoryPage___schema2;
};
type TrajectoryPage___schema9 = TrajectoryPage___schema0;
type TrajectoryPage___schema10 = TrajectoryPage___schema0;
type TrajectoryPage___schema11 = TrajectoryPage___schema0;
type TrajectoryPage___schema12 = TrajectoryPage___schema0;
type TrajectoryPage___schema13 = TrajectoryPage___schema0;
type TrajectoryPage___schema14 = TrajectoryPage___schema0;
type TrajectoryPage___schema15 = TrajectoryPage___schema0;
type TrajectoryPage___schema16 = TrajectoryPage___schema0;
type TrajectoryPage___schema17 = TrajectoryPage___schema0;
type TrajectoryPage___schema18 = number;
type TrajectoryPage___schema19 = string;
type TrajectoryPage___schema20 =
  | 'planned'
  | 'dispatching'
  | 'running'
  | 'waiting_interaction'
  | 'waiting_execution'
  | 'cancelling'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'outcome_unknown'
  | 'observed';
type TrajectoryPage___schema21 = string | null;
type TrajectoryPage___schema22 = number | null;
type TrajectoryPage___schema23 = 'verified_origin' | 'legacy_local';
type TrajectoryPage___schema24 = Array<{
  evidenceId: TrajectoryPage___schema0;
  contentVersion: TrajectoryPage___schema0;
  kind:
    | 'model_input'
    | 'model_output'
    | 'tool_input'
    | 'tool_result'
    | 'job_output'
    | 'artifact'
    | 'file_change'
    | 'verification'
    | 'interaction'
    | 'context'
    | 'message';
  availability:
    | 'available'
    | 'partial'
    | 'truncated'
    | 'missing'
    | 'unavailable'
    | 'redacted'
    | 'empty';
  mediaType: string;
  visibleBytes?: TrajectoryPage___schema2;
}>;
type TrajectoryPage___schema25 = string;
type TrajectoryPage___schema26 = {
  hasText: boolean;
  toolCallCount: number;
  complete: boolean;
  evidenceId: TrajectoryPage___schema0;
  contentVersion: TrajectoryPage___schema0;
};
type TrajectoryPage___schema27 = TrajectoryPage___schema0;
type TrajectoryPage___schema28 = TrajectoryPage___schema0;
type TrajectoryPage___schema29 = TrajectoryPage___schema2;
type TrajectoryPage___schema30 = TrajectoryPage___schema0;
type TrajectoryPage___schema31 = string;
type TrajectoryPage___schema32 = {
  kind:
    | 'model'
    | 'file'
    | 'shell'
    | 'task'
    | 'web'
    | 'browser'
    | 'plan'
    | 'skill'
    | 'worktree'
    | 'question'
    | 'message';
  title?: TrajectoryPage___schema25;
  summary?: string;
  modelName?: string;
  outputPresence?: TrajectoryPage___schema26;
  operation?:
    | 'request'
    | 'read'
    | 'write'
    | 'edit'
    | 'execute'
    | 'launch'
    | 'wait'
    | 'stop'
    | 'spawn'
    | 'follow_up'
    | 'message'
    | 'events'
    | 'list'
    | 'interrupt'
    | 'fetch'
    | 'open'
    | 'snapshot'
    | 'click'
    | 'fill'
    | 'scroll'
    | 'press'
    | 'hover'
    | 'select'
    | 'back'
    | 'forward'
    | 'reload'
    | 'close'
    | 'capture'
    | 'image'
    | 'view'
    | 'request_human'
    | 'update'
    | 'review'
    | 'load'
    | 'resource'
    | 'create'
    | 'remove'
    | 'ask';
  targetExecutionId?: TrajectoryPage___schema0;
  targetExecutionOriginStoreId?: TrajectoryPage___schema0;
  targetSessionId?: TrajectoryPage___schema0;
  targetRunId?: TrajectoryPage___schema0;
  observedStatus?:
    | 'planned'
    | 'dispatching'
    | 'running'
    | 'succeeded'
    | 'failed'
    | 'cancelled'
    | 'outcome_unknown';
  accepted?: boolean;
  terminal?: boolean;
  cancelRequested?: boolean;
  timedOut?: boolean;
  exitCode?: number;
  requestContext?: { systemMessages: number; historyMessages: number; tools: number };
};
type TrajectoryPage___schema33 = {
  adopted: boolean;
  accounting?: {
    basis: 'local-context-estimate-v1';
    beforeTokens: TrajectoryPage___schema34;
    afterTokens: TrajectoryPage___schema34;
  };
  triggerTokens?: TrajectoryPage___schema34;
  triggerBasis?: 'reported_baseline' | 'local_estimate';
  measuredInputTokens?: TrajectoryPage___schema34;
  estimatedInputTokens?: TrajectoryPage___schema34;
  thresholdTokens?: TrajectoryPage___schema34;
};
type TrajectoryPage___schema34 = number;
type TrajectoryPage___schema35 = TrajectoryPage___schema2;
type TrajectoryPage___schema36 = 'stdout' | 'stderr' | 'progress' | 'gap';
type TrajectoryPage___schema37 = Array<{
  stream: 'stdout' | 'stderr' | 'progress';
  fromSeq: TrajectoryPage___schema2;
  throughSeq: TrajectoryPage___schema2;
  droppedBytes: TrajectoryPage___schema2;
}>;
type TrajectoryPage___schema38 = TrajectoryPage___schema2;
type TrajectoryPage___schema39 = boolean;
export type TrajectoryPage = {
  storeId: TrajectoryPage___schema0;
  sessionId: TrajectoryPage___schema0;
  runId?: TrajectoryPage___schema0;
  executionId?: TrajectoryPage___schema0;
  eventKinds?: Array<TrajectoryPage___schema1>;
  afterCursor: TrajectoryPage___schema2;
  upperCursor: TrajectoryPage___schema2;
  scannedThrough: TrajectoryPage___schema2;
  exhausted: boolean;
  events: Array<TrajectoryPage___schema3>;
  integrity: {
    facts: 'complete' | 'partial' | 'unknown';
    identityConfidence: 'verified_origin' | 'legacy_local';
    reasons: Array<
      | 'legacy_format'
      | 'history_purged'
      | 'missing_fact'
      | 'corrupt_fact'
      | 'unknown_version'
      | 'unknown_event'
      | 'identity_unverified'
      | 'missing_material'
      | 'truncated_material'
      | 'incomplete_prefix'
      | 'source_unavailable'
    >;
  };
};
type TrajectoryEvidenceOpen___schema0 = string;
type TrajectoryEvidenceOpen___schema1 = string;
export type TrajectoryEvidenceOpen = {
  storeId: TrajectoryEvidenceOpen___schema0;
  sessionId: TrajectoryEvidenceOpen___schema0;
  upperCursor: TrajectoryEvidenceOpen___schema1;
  atCursor: TrajectoryEvidenceOpen___schema1;
  eventId: TrajectoryEvidenceOpen___schema0;
  evidenceId: TrajectoryEvidenceOpen___schema0;
  contentVersion: TrajectoryEvidenceOpen___schema0;
};
type TrajectoryEvidenceReadRequest___schema0 = string;
export type TrajectoryEvidenceReadRequest = {
  storeId: TrajectoryEvidenceReadRequest___schema0;
  sessionId: TrajectoryEvidenceReadRequest___schema0;
  readId: TrajectoryEvidenceReadRequest___schema0;
  offset: string;
  limit?: number;
};
type TrajectoryEvidenceCloseRequest___schema0 = string;
export type TrajectoryEvidenceCloseRequest = {
  storeId: TrajectoryEvidenceCloseRequest___schema0;
  sessionId: TrajectoryEvidenceCloseRequest___schema0;
  readId: TrajectoryEvidenceCloseRequest___schema0;
};
type TrajectoryEvidenceDescriptor___schema0 = string;
type TrajectoryEvidenceDescriptor___schema1 = string;
export type TrajectoryEvidenceDescriptor = {
  readId: TrajectoryEvidenceDescriptor___schema0;
  eventId: TrajectoryEvidenceDescriptor___schema0;
  evidenceId: TrajectoryEvidenceDescriptor___schema0;
  contentVersion: TrajectoryEvidenceDescriptor___schema0;
  availability:
    | 'available'
    | 'partial'
    | 'truncated'
    | 'missing'
    | 'unavailable'
    | 'redacted'
    | 'empty';
  mediaType: string;
  viewBytes: TrajectoryEvidenceDescriptor___schema1;
  viewSha256: string;
  transformation: TrajectoryEvidenceDescriptor___schema0;
  policyRevision: TrajectoryEvidenceDescriptor___schema1;
  authorizationEpoch: TrajectoryEvidenceDescriptor___schema1;
};
type TrajectoryEvidenceChunk___schema0 = string;
export type TrajectoryEvidenceChunk = {
  readId: string;
  offset: TrajectoryEvidenceChunk___schema0;
  nextOffset: TrajectoryEvidenceChunk___schema0;
  data: string;
  eof: boolean;
  viewSha256: string;
  policyRevision: TrajectoryEvidenceChunk___schema0;
  authorizationEpoch: TrajectoryEvidenceChunk___schema0;
};
export type TrajectoryEvidenceClosed = { closed: true };
export type PluginReadinessQuery = { storeId: string };
export type PluginReadiness = {
  storeId: string;
  workspaceId: string;
  readyServerIds: Array<string>;
};
export type SkillCatalogueQuery = {
  storeId: string;
  afterId?: string;
  revision?: string;
  limit?: number;
  byteLimit?: number;
};
export type SkillCataloguePage = {
  version: 1;
  storeId: string;
  workspaceId: string;
  revision: string;
  availability: 'available' | 'unavailable';
  reason:
    | (
        | 'configuration_unavailable'
        | 'workspace_configuration_unavailable'
        | 'skill_catalogue_source_unavailable'
      )
    | null;
  entries: Array<{
    id: string;
    source?: {
      scope: 'project' | 'user';
      origin: '.agents' | '.kite-code' | 'profile' | 'configured';
    } | null;
    name: string | null;
    description: string | null;
    version: string | null;
    enabled: boolean;
    state: 'available' | 'disabled' | 'unavailable';
    reason:
      | (
          | 'invalid_skill_configuration'
          | 'skill_path_denied'
          | 'unsupported_skill_options'
          | 'skill_unavailable'
          | 'skill_version_changed'
          | 'duplicate_skill_location'
          | 'skill_capability_missing'
          | 'skill_metadata_limit'
          | 'skill_text_limit'
          | 'skill_text_invalid'
          | 'skill_path_changed'
        )
      | null;
    requiredCapabilities: Array<string>;
    missingCapabilities: Array<string>;
  }>;
  nextAfterId: string | null;
  complete: boolean;
};
export type UserSkillCatalogueQuery = {
  storeId: string;
  afterId?: string;
  revision?: string;
  limit?: number;
  byteLimit?: number;
};
export type UserSkillCataloguePage = {
  version: 1;
  storeId: string;
  revision: string;
  availability: 'available' | 'unavailable';
  reason: ('configuration_unavailable' | 'skill_catalogue_source_unavailable') | null;
  entries: Array<{
    id: string;
    name: string | null;
    description: string | null;
    version: string | null;
    enabled: boolean;
    state: 'available' | 'disabled' | 'unavailable';
    reason:
      | (
          | 'invalid_skill_configuration'
          | 'skill_path_denied'
          | 'unsupported_skill_options'
          | 'skill_unavailable'
          | 'skill_version_changed'
          | 'duplicate_skill_location'
          | 'skill_capability_missing'
          | 'skill_metadata_limit'
          | 'skill_text_limit'
          | 'skill_text_invalid'
          | 'skill_path_changed'
        )
      | null;
    requiredCapabilities: Array<string>;
    missingCapabilities: Array<string>;
    source?: { scope: 'user'; origin: '.agents' | '.kite-code' | 'profile' | 'configured' } | null;
  }>;
  nextAfterId: string | null;
  complete: boolean;
  scope: 'user';
};
export type UserSkillDocumentQuery = {
  storeId: string;
  skillId: string;
  skillVersion: string;
  revision: string;
};
export type UserSkillDocument = {
  storeId: string;
  skillId: string;
  skillVersion: string;
  revision: string;
  body: string;
};
export type UserMcpSettingsQuery = { storeId: string };
export type UserMcpSettingsRequest = {
  commandId: string;
  storeId: string;
  expectedReadSet: string;
  operation:
    | {
        kind: 'add';
        name: string;
        entry:
          | {
              type: 'http';
              url: string;
              bearerTokenEnv?: string;
              headers?: { [key: string]: string };
              headersFromEnv?: { [key: string]: string };
            }
          | {
              type: 'stdio';
              command: string;
              args?: Array<string>;
              env?: { [key: string]: string };
              envPassthrough?: Array<string>;
              cwd?: string;
            };
      }
    | { kind: 'remove'; serverId: string }
    | { kind: 'enabled'; serverId: string; enabled: boolean }
    | { kind: 'authStatus'; serverId: string }
    | { kind: 'login'; serverId: string }
    | { kind: 'authRefresh'; serverId: string }
    | { kind: 'clear'; serverId: string }
    | { kind: 'revoke'; serverId: string }
    | { kind: 'bind'; serverId: string; expiresAt: number }
    | { kind: 'connect'; serverId: string }
    | { kind: 'refresh'; serverId: string }
    | { kind: 'reconnect'; serverId: string }
    | { kind: 'disconnect'; serverId: string };
};
export type UserMcpSettingsView = {
  scope: 'user';
  storeId: string;
  readSet: string | null;
  sources: Array<{
    id: string;
    name: string;
    transport: ('http' | 'stdio') | null;
    address: string | null;
    enabled: boolean;
    configured: boolean;
    diagnostics: Array<string>;
    authentication: {
      policy: 'none' | 'credential' | 'oauth' | 'auto' | 'environment';
      status: 'none' | 'missing' | 'present' | 'locked' | 'unavailable' | 'unknown';
      loginAllowed: boolean;
    };
    connection: {
      state: 'disconnected' | 'connecting' | 'ready' | 'failed' | 'outcome_unknown';
      generation: number | null;
      toolCount: number | null;
    };
  }>;
  errors: Array<string>;
};
export type UserMcpOperationQuery = { storeId: string };
export type UserMcpOperationResult = {
  scope: 'user';
  storeId: string;
  commandId: string;
  expectedReadSet: string;
  operation:
    | {
        kind: 'add';
        name: string;
        entry:
          | {
              type: 'http';
              url: string;
              bearerTokenEnv?: string;
              headers?: { [key: string]: string };
              headersFromEnv?: { [key: string]: string };
            }
          | {
              type: 'stdio';
              command: string;
              args?: Array<string>;
              env?: { [key: string]: string };
              envPassthrough?: Array<string>;
              cwd?: string;
            };
      }
    | { kind: 'remove'; serverId: string }
    | { kind: 'enabled'; serverId: string; enabled: boolean }
    | { kind: 'authStatus'; serverId: string }
    | { kind: 'login'; serverId: string }
    | { kind: 'authRefresh'; serverId: string }
    | { kind: 'clear'; serverId: string }
    | { kind: 'revoke'; serverId: string }
    | { kind: 'bind'; serverId: string; expiresAt: number }
    | { kind: 'connect'; serverId: string }
    | { kind: 'refresh'; serverId: string }
    | { kind: 'reconnect'; serverId: string }
    | { kind: 'disconnect'; serverId: string };
  state: 'pending' | 'applied' | 'failed' | 'outcome_unknown';
  receipt: {
    code: string | null;
    cancelled: boolean;
    configuration: 'unchanged' | 'published' | 'outcome_unknown';
    authentication: {
      policy: 'none' | 'credential' | 'oauth' | 'auto' | 'environment';
      status: 'none' | 'missing' | 'present' | 'locked' | 'unavailable' | 'unknown';
      loginAllowed: boolean;
    } | null;
    connection: {
      state: 'disconnected' | 'connecting' | 'ready' | 'failed' | 'outcome_unknown';
      generation: number | null;
      toolCount: number | null;
    } | null;
    revocation: ('completed' | 'not_supported') | null;
  };
};
export type UserMcpToolsQuery = {
  storeId: string;
  serverId: string;
  generation: number;
  afterIndex?: number;
};
type UserMcpToolsPage___schema0 =
  | string
  | number
  | boolean
  | null
  | Array<UserMcpToolsPage___schema0>
  | { [key: string]: UserMcpToolsPage___schema0 };
export type UserMcpToolsPage = {
  scope: 'user';
  storeId: string;
  serverId: string;
  generation: number;
  entries: Array<{
    index: number;
    definitionId: string;
    definitionVersion: string;
    descriptor: UserMcpToolsPage___schema0;
  }>;
  nextAfterIndex: number | null;
  complete: boolean;
};
export type HostStatusQuery = { workspaceId?: string; sessionId?: string };
export type HostStatus = {
  version: 1;
  identity: {
    instanceId: string;
    buildId: string;
    apiMajor: 1;
    profileAccessKey: string;
    dataAvailability: 'available' | 'unavailable';
    storeId: string | null;
  };
  scope: { workspaceId: string | null; sessionId: string | null };
  execution: {
    state: 'available' | 'unavailable';
    reason: 'diagnostic_source_unavailable' | null;
    sandbox:
      | { backend: 'none'; available: false; qualification: 'unqualified' }
      | { backend: 'macos_seatbelt'; available: true; qualification: 'host_scope' }
      | { backend: 'linux_bubblewrap'; available: true; qualification: 'host_scope_unqualified' }
      | { backend: 'windows_restricted_token'; available: true; qualification: 'write_restricted' };
    shell: {
      configured: boolean;
      available: boolean;
      supervision:
        | 'none'
        | 'posix_group'
        | 'macos_coalition'
        | 'linux_pid_namespace'
        | 'windows_job';
      qualification:
        | 'not_configured'
        | 'darwin_supervision_only'
        | 'darwin_host_boundary'
        | 'linux_host_boundary_unqualified'
        | 'windows_unelevated'
        | 'unavailable';
      reason:
        | (
            | 'shell_not_configured'
            | 'shell_platform_unqualified'
            | 'shell_asset_unavailable'
            | 'invalid_shell_configuration'
            | 'diagnostic_source_unavailable'
          )
        | null;
    };
    permissions: {
      state: 'available' | 'unbound' | 'unavailable';
      scope: 'default' | 'session' | 'unbound';
      mode: ('accept_edits' | 'auto' | 'full') | null;
      defaultMode: ('accept_edits' | 'auto' | 'full') | null;
      workspaceTrust: 'trusted' | 'untrusted' | 'scope_changed' | 'unbound' | 'unavailable';
      reason: ('data_unavailable' | 'permission_source_unavailable') | null;
    };
  };
  release: {
    state: 'available' | 'unavailable';
    active: false;
    production: null;
    qualification: 'unverified';
    reason: 'release_manifest_not_bound' | 'diagnostic_source_unavailable';
  };
  telemetry: {
    state: 'available' | 'unavailable';
    enabled: false;
    exporterConfigured: false;
    diskSpool: false;
    reason: 'exporter_not_configured' | 'diagnostic_source_unavailable';
  };
};
export type OutputFileTarget = {
  storeId: string;
  sessionId: string;
  fileId: string;
  locator:
    | { kind: 'delivery'; key: string }
    | { kind: 'legacy-operation'; executionId: string }
    | { kind: 'legacy-inherited'; key: string };
};
export type OutputPdfPageRequest = {
  expectedStoreId: string;
  target: {
    storeId: string;
    sessionId: string;
    fileId: string;
    locator:
      | { kind: 'delivery'; key: string }
      | { kind: 'legacy-operation'; executionId: string }
      | { kind: 'legacy-inherited'; key: string };
  };
  page: number;
};
export type OutputPdfPage = {
  textLayer?: {
    status: 'available' | 'empty' | 'unavailable';
    width: number;
    height: number;
    items: Array<{
      text: string;
      transform: Array<number>;
      width: number;
      height: number;
      ascent: number | null;
      descent: number | null;
      vertical: boolean;
      dir: 'ltr' | 'rtl' | 'ttb';
      fontFamily: 'sans-serif' | 'serif' | 'monospace';
      hasEOL: boolean;
    }>;
  };
  page: number;
  totalPages: number;
  mediaType: 'image/png';
  data: string;
};
export type OutputFileSummary = {
  storeId: string;
  sessionId: string;
  fileId: string;
  locator:
    | { kind: 'delivery'; key: string }
    | { kind: 'legacy-operation'; executionId: string }
    | { kind: 'legacy-inherited'; key: string };
  ownerRunId: string;
  name: string;
  mediaType: string;
  size: string;
  publishedAt: string | '';
  pathKey?: string;
  contentHash?: string;
};
export type OutputFilesPage = {
  scope: { storeId: string; sessionId: string };
  revision: string;
  items: Array<{
    storeId: string;
    sessionId: string;
    fileId: string;
    locator:
      | { kind: 'delivery'; key: string }
      | { kind: 'legacy-operation'; executionId: string }
      | { kind: 'legacy-inherited'; key: string };
    ownerRunId: string;
    name: string;
    mediaType: string;
    size: string;
    publishedAt: string | '';
    pathKey?: string;
    contentHash?: string;
  }>;
  collections: Array<{
    collectionId: string;
    revision: string;
    ownerRunId: string;
    state: 'pending' | 'failed' | 'ready';
    expectedCount: number | null;
    publishedCount: number;
    errorCode?: string;
    retryUntil?: string;
  }>;
  nextCursor?: string;
  nextCollectionCursor?: string;
};
export type OutputFilesQuery = {
  storeId: string;
  includePathKey?: 'true' | 'false';
  includeContentHash?: 'true' | 'false';
  runId?: string;
  beforeKey?: string;
  collectionBeforeKey?: string;
  limit?: string;
};
export type OutputLibraryPage = {
  storeId: string;
  items: Array<{
    storeId: string;
    sessionId: string;
    fileId: string;
    locator:
      | { kind: 'delivery'; key: string }
      | { kind: 'legacy-operation'; executionId: string }
      | { kind: 'legacy-inherited'; key: string };
    ownerRunId: string;
    name: string;
    mediaType: string;
    size: string;
    publishedAt: string | '';
    pathKey?: string;
    contentHash?: string;
    rootSessionId: string;
    sessionTitle: string;
  }>;
  next?: Array<unknown>;
};
export type OutputLibraryQuery = {
  storeId: string;
  search?: string;
  category?: 'all' | 'documents' | 'spreadsheets' | 'presentations' | 'images' | 'other';
  before?: string;
};
export type OutputLibraryRemoval = {
  target: {
    storeId: string;
    sessionId: string;
    fileId: string;
    locator:
      | { kind: 'delivery'; key: string }
      | { kind: 'legacy-operation'; executionId: string }
      | { kind: 'legacy-inherited'; key: string };
  };
};
export type OutputFileResolveRequest = {
  expectedStoreId: string;
  target: {
    storeId: string;
    sessionId: string;
    fileId: string;
    locator:
      | { kind: 'delivery'; key: string }
      | { kind: 'legacy-operation'; executionId: string }
      | { kind: 'legacy-inherited'; key: string };
  };
};
export type OutputCollectionRetryRequest = {
  expectedStoreId: string;
  collectionId: string;
  expectedRevision: string;
};
export type OutputFileResolution = {
  summary: {
    storeId: string;
    sessionId: string;
    fileId: string;
    locator:
      | { kind: 'delivery'; key: string }
      | { kind: 'legacy-operation'; executionId: string }
      | { kind: 'legacy-inherited'; key: string };
    ownerRunId: string;
    name: string;
    mediaType: string;
    size: string;
    publishedAt: string | '';
    pathKey?: string;
    contentHash?: string;
  };
  reference: {
    id: string;
    storeId: string;
    sessionId: string;
    subjectId: string;
    scope: { kind: 'session' | 'execution' | 'message'; id: string };
    hash: string;
    size: string;
    mediaType: string;
  };
};
export type PrepareInputFromOutputRequest = {
  expectedStoreId: string;
  targetSessionId: string;
  importId: string;
  source: {
    storeId: string;
    sessionId: string;
    fileId: string;
    locator:
      | { kind: 'delivery'; key: string }
      | { kind: 'legacy-operation'; executionId: string }
      | { kind: 'legacy-inherited'; key: string };
  };
  preparationId: string;
};
export type PrepareWorkingInputsRequest = {
  expectedStoreId: string;
  targetSessionId: string;
  commandId: string;
  files: Array<{
    name: string;
    uri: string;
    reference?: {
      id: string;
      storeId: string;
      sessionId: string;
      subjectId: string;
      scope: { kind: 'session'; id: string };
      hash: string;
      size: string;
      mediaType: string;
    };
  }>;
};
export type WorkingInputsResponse = {
  files: Array<{
    name: string;
    uri: string;
    reference?: {
      id: string;
      storeId: string;
      sessionId: string;
      subjectId: string;
      scope: { kind: 'session'; id: string };
      hash: string;
      size: string;
      mediaType: string;
    };
  }>;
};
export type InputImage = {
  name: string;
  reference: {
    id: string;
    storeId: string;
    sessionId: string;
    subjectId: string;
    scope: { kind: 'session'; id: string };
    hash: string;
    size: string;
    mediaType: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif';
  };
};
export type InputFileReference = {
  name: string;
  uri: string;
  reference?: {
    id: string;
    storeId: string;
    sessionId: string;
    subjectId: string;
    scope: { kind: 'session'; id: string };
    hash: string;
    size: string;
    mediaType: string;
  };
};
export type InputFileUploadQuery = {
  expectedStoreId: string;
  id: string;
  name: string;
  mediaType: string;
  size: string;
  hash: string;
};
export type InputFileReleaseRequest = { expectedStoreId: string };
export type InputFileImport = {
  id: string;
  sessionId: string;
  subjectId: string;
  originStoreId: string;
  name: string;
  uri: string;
  reference: {
    id: string;
    storeId: string;
    sessionId: string;
    subjectId: string;
    scope: { kind: 'session'; id: string };
    hash: string;
    size: string;
    mediaType: string;
  };
  state: 'prepared' | 'bound' | 'released';
  boundCommandId: string | null;
  createdAt: number;
};
export type InputImageUploadRequest = {
  expectedStoreId: string;
  id: string;
  name: string;
  mediaType: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif';
  data: string;
};
type ModelInputMetadata___schema0 =
  | string
  | number
  | boolean
  | null
  | Array<ModelInputMetadata___schema0>
  | { [key: string]: ModelInputMetadata___schema0 };
export type ModelInputMetadata =
  | {
      version: 1;
      adapter:
        | {
            availability: 'available';
            adapterId: string;
            adapterVersion: string;
            provider:
              | { availability: 'available'; family: string; modelId: string }
              | { availability: 'unavailable'; reason: string };
            settings: {
              protocol?: 'chat-completions' | 'responses';
              temperature?: number;
              topP?: number;
              maxOutputTokens?: number;
              reasoningEffort?:
                | 'none'
                | 'minimal'
                | 'low'
                | 'medium'
                | 'high'
                | 'xhigh'
                | 'max'
                | 'ultar';
              maxRetries: number;
              maxSteps: number;
              allowSystemInMessages: boolean;
              includeUsage?: boolean;
            };
            transformation: { id: string; version: string };
          }
        | { availability: 'unavailable'; reason: 'adapter_opaque' };
      assembly: {
        extensions: Array<{ id: string; version: string }>;
        tools: Array<{ id: string; definitionVersion: string; extensionId: string }>;
        capabilitySnapshotDigest: string | null;
      };
      context: {
        transformationId: 'kite.model-request';
        transformationVersion: '1' | '2';
        messageOrder: 'request.messages';
        sourceOrder: 'request.messages[].sourceIds';
        sources: Array<{ id: string; digest: string }>;
      };
      authorization:
        | { availability: 'unavailable'; reason: 'not_dispatched' }
        | {
            availability: 'available';
            allowed: true;
            revision: string;
            definitionVersion: string;
            inputDigest: string;
            controlReads?: Array<{
              kind: 'permission.mode' | 'workspace.trust' | 'session.execution_root';
              scope: string;
              revision: string;
            }>;
            policy: {
              namespace: string;
              version: string;
              data: ModelInputMetadata___schema0;
            } | null;
          };
    }
  | {
      version: 1;
      adapter: { availability: 'unavailable'; reason: 'not_recorded' | 'unsupported_version' };
      assembly: null;
      context: null;
      authorization:
        | { availability: 'unavailable'; reason: 'not_dispatched' }
        | {
            availability: 'available';
            allowed: true;
            revision: string;
            definitionVersion: string;
            inputDigest: string;
            controlReads?: Array<{
              kind: 'permission.mode' | 'workspace.trust' | 'session.execution_root';
              scope: string;
              revision: string;
            }>;
            policy: {
              namespace: string;
              version: string;
              data: ModelInputMetadata___schema0;
            } | null;
          };
    };
export type PermissionControlQuery = { storeId: string };
export type PermissionModeState = {
  storeId: string;
  sessionId: string;
  scopeSessionId: string;
  mode: 'accept_edits' | 'auto' | 'full';
  revision: string;
  defaultMode: 'accept_edits' | 'auto' | 'full';
  defaultRevision: string;
};
export type WorkspaceTrustState = {
  storeId: string;
  workspaceId: string;
  status: 'trusted' | 'untrusted' | 'scope_changed';
  trusted: boolean;
  revision: string;
  canonicalIdentity: string;
  externalReadScopeDigest: string;
  readScopes: Array<{ kind: string; description: string }>;
};
export type SetPermissionModeRequest = {
  expectedStoreId: string;
  commandId: string;
  mode: 'accept_edits' | 'auto' | 'full';
  ifRevision: string;
  makeDefault: boolean;
  ifDefaultRevision: string;
};
export type SetWorkspaceTrustRequest = {
  expectedStoreId: string;
  commandId: string;
  canonicalIdentity: string;
  externalReadScopeDigest: string;
  trusted: boolean;
  ifRevision: string;
};
export type PermissionGrantQuery = {
  storeId: string;
  afterSeq?: string;
  upperSeq?: string;
  limit?: number;
};
type PermissionGrantPage___schema0 =
  | string
  | number
  | boolean
  | null
  | Array<PermissionGrantPage___schema0>
  | { [key: string]: PermissionGrantPage___schema0 };
export type PermissionGrantPage = {
  storeId: string;
  sessionId: string;
  revision: string;
  items: Array<{
    seq: string;
    grant: {
      id: string;
      originStoreId: string;
      sessionId: string;
      workspaceId: string;
      kind: 'tool' | 'job';
      definitionId: string;
      definitionVersion: string;
      inputDigest: string;
      ruleId: string;
      contractId: string;
      scope: PermissionGrantPage___schema0;
      scopeDigest: string;
      bindings: Array<{
        kind: 'model' | 'tool' | 'job';
        definitionId: string;
        definitionVersion: string;
      }>;
      presentation: { label: string; details: Array<string> };
      interactionId: string;
      decisionRevision: string;
      executionId: string;
    };
  }>;
  highWaterSeq: string;
  upperSeq: string;
  nextAfterSeq: string | null;
  snapshotCursor: string;
};
export type ClearPermissionGrantsRequest = {
  expectedStoreId: string;
  commandId: string;
  ifRevision: string;
};
export type PermissionMutation =
  | (
      | {
          commandId: string;
          kind: 'permission.mode';
          state: 'pending';
          receipt: Record<string, never>;
        }
      | {
          commandId: string;
          kind: 'permission.mode';
          state: 'applied';
          receipt: {
            status: 'applied';
            mode: 'accept_edits' | 'auto' | 'full';
            revision: string;
            makeDefault: boolean;
            defaultRevision: string;
          };
        }
      | {
          commandId: string;
          kind: 'permission.mode';
          state: 'failed';
          receipt: { status: 'failed'; code?: string };
        }
      | {
          commandId: string;
          kind: 'permission.mode';
          state: 'outcome_unknown';
          receipt: { status: 'outcome_unknown'; code?: string };
        }
    )
  | (
      | {
          commandId: string;
          kind: 'workspace.trust';
          state: 'pending';
          receipt: Record<string, never>;
        }
      | {
          commandId: string;
          kind: 'workspace.trust';
          state: 'applied';
          receipt: {
            status: 'applied';
            trusted: boolean;
            revision: string;
            canonicalIdentity: string;
            externalReadScopeDigest: string;
          };
        }
      | {
          commandId: string;
          kind: 'workspace.trust';
          state: 'failed';
          receipt: { status: 'failed'; code?: string };
        }
      | {
          commandId: string;
          kind: 'workspace.trust';
          state: 'outcome_unknown';
          receipt: { status: 'outcome_unknown'; code?: string };
        }
    )
  | (
      | {
          commandId: string;
          kind: 'permission.grants.clear';
          state: 'pending';
          receipt: Record<string, never>;
        }
      | {
          commandId: string;
          kind: 'permission.grants.clear';
          state: 'applied';
          receipt: { status: 'applied'; sessionId: string; revision: string };
        }
      | {
          commandId: string;
          kind: 'permission.grants.clear';
          state: 'failed';
          receipt: { status: 'failed'; code?: string };
        }
      | {
          commandId: string;
          kind: 'permission.grants.clear';
          state: 'outcome_unknown';
          receipt: { status: 'outcome_unknown'; code?: string };
        }
    );
export type ModelInputQuery = {
  storeId: string;
  afterSeq?: string;
  upperSeq?: string;
  limit?: number;
};
export type ModelInputPage = {
  storeId: string;
  sessionId: string;
  rootSessionId: string;
  items: Array<{
    seq: string;
    executionId: string;
    sessionId: string;
    runId: string | null;
    originCommandId: string;
    rootWorkCommandId: string;
    rootWorkSeq: string;
    attempt: number;
    status:
      | 'planned'
      | 'dispatching'
      | 'running'
      | 'succeeded'
      | 'failed'
      | 'cancelled'
      | 'outcome_unknown';
    confirmation: 'succeeded' | 'unconfirmed';
    modelId: string;
  }>;
  highWaterSeq: string;
  upperSeq: string;
  nextAfterSeq: string | null;
  snapshotCursor: string;
};
type ModelInputSnapshot___schema0 =
  | string
  | number
  | boolean
  | null
  | Array<ModelInputSnapshot___schema0>
  | { [key: string]: ModelInputSnapshot___schema0 };
export type ModelInputSnapshot = {
  storeId: string;
  sessionId: string;
  rootSessionId: string;
  runId: string | null;
  executionId: string;
  originCommandId: string;
  rootWorkCommandId: string;
  rootWorkSeq: string;
  attempt: number;
  status:
    | 'planned'
    | 'dispatching'
    | 'running'
    | 'succeeded'
    | 'failed'
    | 'cancelled'
    | 'outcome_unknown';
  confirmation: 'succeeded' | 'unconfirmed';
  bodyHash: string;
  bodyBytes: string;
  snapshotCursor: string;
  request: {
    modelId: string;
    requestId: string;
    messages: Array<{
      role: 'system' | 'user' | 'assistant' | 'tool';
      content: string;
      images?: Array<{
        mediaType: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif';
        data: string;
      }>;
      toolCalls?: Array<{ id: string; name: string; arguments: string }>;
      toolCallId?: string;
      sourceIds?: Array<string>;
    }>;
    tools: Array<{
      id: string;
      definitionVersion: string;
      description?: string;
      inputSchema: { [key: string]: ModelInputSnapshot___schema0 };
    }>;
  };
  metadata:
    | {
        version: 1;
        adapter:
          | {
              availability: 'available';
              adapterId: string;
              adapterVersion: string;
              provider:
                | { availability: 'available'; family: string; modelId: string }
                | { availability: 'unavailable'; reason: string };
              settings: {
                protocol?: 'chat-completions' | 'responses';
                temperature?: number;
                topP?: number;
                maxOutputTokens?: number;
                reasoningEffort?:
                  | 'none'
                  | 'minimal'
                  | 'low'
                  | 'medium'
                  | 'high'
                  | 'xhigh'
                  | 'max'
                  | 'ultar';
                maxRetries: number;
                maxSteps: number;
                allowSystemInMessages: boolean;
                includeUsage?: boolean;
              };
              transformation: { id: string; version: string };
            }
          | { availability: 'unavailable'; reason: 'adapter_opaque' };
        assembly: {
          extensions: Array<{ id: string; version: string }>;
          tools: Array<{ id: string; definitionVersion: string; extensionId: string }>;
          capabilitySnapshotDigest: string | null;
        };
        context: {
          transformationId: 'kite.model-request';
          transformationVersion: '1' | '2';
          messageOrder: 'request.messages';
          sourceOrder: 'request.messages[].sourceIds';
          sources: Array<{ id: string; digest: string }>;
        };
        authorization:
          | { availability: 'unavailable'; reason: 'not_dispatched' }
          | {
              availability: 'available';
              allowed: true;
              revision: string;
              definitionVersion: string;
              inputDigest: string;
              controlReads?: Array<{
                kind: 'permission.mode' | 'workspace.trust' | 'session.execution_root';
                scope: string;
                revision: string;
              }>;
              policy: {
                namespace: string;
                version: string;
                data: ModelInputSnapshot___schema0;
              } | null;
            };
      }
    | {
        version: 1;
        adapter: { availability: 'unavailable'; reason: 'not_recorded' | 'unsupported_version' };
        assembly: null;
        context: null;
        authorization:
          | { availability: 'unavailable'; reason: 'not_dispatched' }
          | {
              availability: 'available';
              allowed: true;
              revision: string;
              definitionVersion: string;
              inputDigest: string;
              controlReads?: Array<{
                kind: 'permission.mode' | 'workspace.trust' | 'session.execution_root';
                scope: string;
                revision: string;
              }>;
              policy: {
                namespace: string;
                version: string;
                data: ModelInputSnapshot___schema0;
              } | null;
            };
      };
};
export type ModelOutputQuery = { storeId: string };
export type ModelOutputSnapshot = {
  storeId: string;
  sessionId: string;
  rootSessionId: string;
  runId: string | null;
  executionId: string;
  originCommandId: string;
  rootWorkCommandId: string;
  rootWorkSeq: string;
  attempt: number;
  status:
    | 'planned'
    | 'dispatching'
    | 'running'
    | 'succeeded'
    | 'failed'
    | 'cancelled'
    | 'outcome_unknown';
  bodyHash: string;
  bodyBytes: string;
  contentBytes: string;
  reasoningBytes: string;
  snapshotCursor: string;
  output: {
    content: string;
    reasoning: string;
    toolCalls: Array<{ id: string; name: string; arguments: string }>;
    complete: boolean;
  };
};
export type ContextSelection = {
  id: string;
  sessionId: string;
  previousSelectionId: string | null;
  boundaryMessageId: string | null;
  boundarySeq: string;
  tailFromSeq: string;
  ranges: Array<{ afterSeq: string; throughSeq: string }>;
};
type ResultContextSource___schema0 =
  | string
  | number
  | boolean
  | null
  | Array<ResultContextSource___schema0>
  | { [key: string]: ResultContextSource___schema0 };
export type ResultContextSource = {
  id: string;
  seq: string;
  sessionId: string;
  createdSelectionId: string;
  executionId: string;
  resultRevision: string;
  originStoreId: string;
  inclusion: 'automatic' | 'explicit';
  agentCompletion?: { dispatchRunId: string; remaining: number };
  result: ResultContextSource___schema0;
};
export type ContextEstimateQuery = {
  storeId: string;
  executionId: string;
  atTurnEnd?: 'true';
  includeBreakdown?: 'true';
  includeModelBinding?: 'true';
};
export type ContextQuery = {
  storeId: string;
  contextSelectionId?: string;
  afterSeq?: string;
  upperSeq?: string;
  messageLimit?: number;
  afterSourceId?: string;
  sourceLimit?: number;
  byteLimit?: number;
};
export type SelectContextRequest = {
  expectedStoreId: string;
  commandId: string;
  expectedContextSelectionId: string;
  boundary: { messageId: string; seq: string } | null;
};
export type ForkSessionRequest = {
  expectedStoreId: string;
  commandId: string;
  expectedContextSelectionId: string;
  boundary?: { messageId: string; seq: string; before?: true } | null;
  desktop?: {
    model?: {
      modelId: string;
      reasoningEffort?: 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max' | 'ultar';
    };
  };
  newSessionId: string;
  title: string;
};
export type RenameSessionRequest = {
  expectedStoreId: string;
  commandId: string;
  ifRevision: string;
  title: string;
};
export type DeleteSessionRequest = {
  expectedStoreId: string;
  commandId: string;
  ifRevision: string;
};
export type CompressContextRequest = {
  expectedStoreId: string;
  commandId: string;
  expectedContextSelectionId: string;
  focus?: string;
  modelId?: string;
  reasoningEffort?: 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max' | 'ultar';
};
export type ResetCompressionRequest = {
  expectedStoreId: string;
  commandId: string;
  expectedContextSelectionId: string;
  expectedCompressionId: string | null;
};
type CompressionRecord___schema0 =
  | string
  | number
  | boolean
  | null
  | Array<CompressionRecord___schema0>
  | { [key: string]: CompressionRecord___schema0 };
export type CompressionRecord = {
  id: string;
  originSessionId: string;
  originCompressionId: string;
  sessionId: string;
  contextSelectionId: string;
  originStoreId: string;
  modelExecutionId: string;
  runId: string;
  coveredThroughSeq: string;
  publishedSeq: string;
  previousCompressionId: string | null;
  compressor: { id: string; version: string; snapshot: CompressionRecord___schema0 };
  trigger: 'manual' | 'automatic';
  compression?: {
    adopted: boolean;
    accounting?: { basis: 'local-context-estimate-v1'; beforeTokens: number; afterTokens: number };
    triggerTokens?: number;
    triggerBasis?: 'reported_baseline' | 'local_estimate';
    measuredInputTokens?: number;
    estimatedInputTokens?: number;
    thresholdTokens?: number;
  };
};
export type IncludeResultRequest = {
  expectedStoreId: string;
  commandId: string;
  expectedContextSelectionId: string;
  resultRevision: string;
  targetRunId?: string;
};
export type SteerCommandRequest = {
  kind: 'input.steer';
  queuedInputCommandId?: string;
  content: string;
  images?: Array<{
    name: string;
    reference: {
      id: string;
      storeId: string;
      sessionId: string;
      subjectId: string;
      scope: { kind: 'session'; id: string };
      hash: string;
      size: string;
      mediaType: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif';
    };
  }>;
  files?: Array<{
    name: string;
    uri: string;
    reference?: {
      id: string;
      storeId: string;
      sessionId: string;
      subjectId: string;
      scope: { kind: 'session'; id: string };
      hash: string;
      size: string;
      mediaType: string;
    };
  }>;
  targetRunId: string;
  contextSelectionId: string;
  modelId?: string;
  reasoningEffort?: 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max' | 'ultar';
  expectedStoreId: string;
  commandId: string;
};
type FollowUpCommandRequest___schema0 =
  | string
  | number
  | boolean
  | null
  | Array<FollowUpCommandRequest___schema0>
  | { [key: string]: FollowUpCommandRequest___schema0 };
export type FollowUpCommandRequest = {
  kind: 'input.follow_up';
  content: string;
  images?: Array<{
    name: string;
    reference: {
      id: string;
      storeId: string;
      sessionId: string;
      subjectId: string;
      scope: { kind: 'session'; id: string };
      hash: string;
      size: string;
      mediaType: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif';
    };
  }>;
  files?: Array<{
    name: string;
    uri: string;
    reference?: {
      id: string;
      storeId: string;
      sessionId: string;
      subjectId: string;
      scope: { kind: 'session'; id: string };
      hash: string;
      size: string;
      mediaType: string;
    };
  }>;
  afterRunId: string | null;
  contextSelectionId: string;
  modelId?: string;
  reasoningEffort?: 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max' | 'ultar';
  selectedSkills?: Array<string>;
  extensionInputs?: Array<{
    extensionId: string;
    definitionVersion: string;
    input: FollowUpCommandRequest___schema0;
  }>;
  expectedStoreId: string;
  commandId: string;
};
export type InputListQuery = {
  storeId: string;
  kind?: 'input.steer' | 'input.follow_up';
  targetRunId?: string;
  afterSeq?: string;
  limit?: number;
};
export type PendingInputQueueQuery = {
  storeId: string;
  afterOrder?: string;
  limit?: number;
  expectedRevision?: string;
};
export type WithdrawPendingInputRequest = {
  kind: 'input.withdraw';
  expectedStoreId: string;
  commandId: string;
  targetCommandId: string;
  expectedRevision: string;
};
export type ReorderPendingInputsRequest = {
  kind: 'input.reorder';
  expectedStoreId: string;
  commandId: string;
  expectedRevision: string;
  commandIds: Array<string>;
};
type Interaction___schema0 =
  | string
  | number
  | boolean
  | null
  | Array<Interaction___schema0>
  | { [key: string]: Interaction___schema0 };
export type Interaction = {
  id: string;
  originStoreId: string;
  sessionId: string;
  runId: string | null;
  executionId: string;
  attempt: number;
  presentationSessionId: string;
  ancestry: Array<string>;
  kind: 'approval' | 'question' | 'plan_review';
  definitionId: string;
  definitionVersion: string;
  inputDigest: string;
  policyRevision: string;
  requiredRefs: Array<{
    extensionId: string;
    definitionVersion: string;
    requirementId: string;
    revision: string;
    phase: 'dispatch' | 'completion' | 'both';
    sessionId: string;
    runId: string;
    executionId?: string;
    attempt?: number;
    recordKey: string;
  }>;
  request: Interaction___schema0;
  answer:
    | (
        | (
            | { kind: 'approval'; decision: 'approve'; optionId: string }
            | { kind: 'approval'; decision: 'deny' }
          )
        | { kind: 'question'; answers: Interaction___schema0 }
        | {
            kind: 'plan_review';
            decision: 'approve' | 'deny' | 'revise';
            feedback?: string;
            asUserMessage?: true;
          }
      )
    | null;
  revision: string;
  acceptedDecisionRevision: string | null;
  state: 'pending' | 'answered' | 'cancelled';
};
type InteractionPage___schema0 =
  | string
  | number
  | boolean
  | null
  | Array<InteractionPage___schema0>
  | { [key: string]: InteractionPage___schema0 };
export type InteractionPage = {
  interactions: Array<{
    id: string;
    originStoreId: string;
    sessionId: string;
    runId: string | null;
    executionId: string;
    attempt: number;
    presentationSessionId: string;
    ancestry: Array<string>;
    kind: 'approval' | 'question' | 'plan_review';
    definitionId: string;
    definitionVersion: string;
    inputDigest: string;
    policyRevision: string;
    requiredRefs: Array<{
      extensionId: string;
      definitionVersion: string;
      requirementId: string;
      revision: string;
      phase: 'dispatch' | 'completion' | 'both';
      sessionId: string;
      runId: string;
      executionId?: string;
      attempt?: number;
      recordKey: string;
    }>;
    request: InteractionPage___schema0;
    answer:
      | (
          | (
              | { kind: 'approval'; decision: 'approve'; optionId: string }
              | { kind: 'approval'; decision: 'deny' }
            )
          | { kind: 'question'; answers: InteractionPage___schema0 }
          | {
              kind: 'plan_review';
              decision: 'approve' | 'deny' | 'revise';
              feedback?: string;
              asUserMessage?: true;
            }
        )
      | null;
    revision: string;
    acceptedDecisionRevision: string | null;
    state: 'pending' | 'answered' | 'cancelled';
  }>;
  nextAfterId: string | null;
  snapshotCursor: string;
};
type AnswerInteractionRequest___schema0 =
  | string
  | number
  | boolean
  | null
  | Array<AnswerInteractionRequest___schema0>
  | { [key: string]: AnswerInteractionRequest___schema0 };
export type AnswerInteractionRequest = {
  expectedStoreId: string;
  commandId: string;
  expectedRevision: string;
  answer:
    | (
        | { kind: 'approval'; decision: 'approve'; optionId: string }
        | { kind: 'approval'; decision: 'deny' }
      )
    | { kind: 'question'; answers: AnswerInteractionRequest___schema0 }
    | {
        kind: 'plan_review';
        decision: 'approve' | 'deny' | 'revise';
        feedback?: string;
        asUserMessage?: true;
      };
};
export type InteractionListQuery = {
  storeId: string;
  origin?: 'current' | 'all';
  afterId?: string;
  limit?: number;
  state?: 'pending' | 'answered' | 'cancelled';
};
export type ModelSettingsView = {
  storeId: string;
  scope: 'user' | 'workspace';
  workspaceId?: string;
  readSet: {
    userEtag: string;
    workspaceEtag: string | null;
    explicitDigest: string;
    effectiveDigest: string;
  } | null;
  defaultModelId: string | null;
  models: Array<{
    id: string;
    enabled: boolean;
    configured: boolean;
    provider?: string;
    protocol?: 'chat-completions' | 'responses';
    model?: string;
    connectionId?: string;
    modelBindingDigest?: string;
    contextWindowTokens?: number;
    usableInputTokens?: number;
    reasoningEffort?:
      | ('none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max' | 'ultar')
      | null;
    reasoningEffortChoices?: Array<
      'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max' | 'ultar'
    >;
    reasoningEffortSupport?: 'compatible_wire' | 'unsupported';
    reasoningEffortReadonlyReason?:
      | ('model_settings_override' | 'model_reasoning_effort_unsupported')
      | null;
    diagnostics: Array<string>;
  }>;
  errors: Array<string>;
};
export type ModelSettingsRequest = {
  expectedStoreId: string;
  commandId: string;
  workspaceId?: string;
  expectedReadSet: {
    userEtag: string;
    workspaceEtag: string | null;
    explicitDigest: string;
    effectiveDigest: string;
  };
  operation:
    | { kind: 'enabled'; modelId: string; enabled: boolean }
    | { kind: 'default'; modelId: string }
    | {
        kind: 'effort';
        modelId: string;
        reasoningEffort:
          | ('none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max' | 'ultar')
          | null;
      };
};
export type ProviderSettingsView = {
  storeId: string;
  readSet: {
    userEtag: string;
    workspaceEtag: string | null;
    explicitDigest: string;
    effectiveDigest: string;
  } | null;
  providers: Array<{
    id: 'openai' | 'deepseek' | 'compatible' | 'ollama' | 'codex';
    label: string;
    defaultBaseURL: string;
    requiresCredential: boolean;
    connections: Array<{
      id: string;
      name?: string;
      modelIds?: Array<string>;
      defaultModelIds?: Array<string>;
      baseURL: string;
      hasCredential: boolean;
      protocol: 'chat-completions' | 'responses';
      modelNames: Array<string>;
      canWrite: boolean;
    }>;
  }>;
  errors: Array<string>;
};
export type ProviderDiscoveryRequest = {
  expectedStoreId: string;
  expectedReadSet: {
    userEtag: string;
    workspaceEtag: string | null;
    explicitDigest: string;
    effectiveDigest: string;
  };
  operation: {
    name?: string;
    provider: 'openai' | 'deepseek' | 'compatible' | 'ollama' | 'codex';
    protocol?: 'chat-completions' | 'responses';
    connectionId: string | null;
    baseURL: string;
    credential: 'keep' | 'replace' | 'none';
  };
  secret?: string;
};
export type ProviderDiscoveryView = {
  storeId: string;
  readSet: {
    userEtag: string;
    workspaceEtag: string | null;
    explicitDigest: string;
    effectiveDigest: string;
  };
  operation: {
    name?: string;
    provider: 'openai' | 'deepseek' | 'compatible' | 'ollama' | 'codex';
    protocol?: 'chat-completions' | 'responses';
    connectionId: string | null;
    baseURL: string;
    credential: 'keep' | 'replace' | 'none';
  };
  modelNames: Array<string>;
};
export type ProviderSettingsRequest = {
  expectedStoreId: string;
  commandId: string;
  expectedReadSet: {
    userEtag: string;
    workspaceEtag: string | null;
    explicitDigest: string;
    effectiveDigest: string;
  };
  operation: {
    kind?: 'upsert' | 'remove';
    name?: string;
    provider: 'openai' | 'deepseek' | 'compatible' | 'ollama' | 'codex';
    protocol?: 'chat-completions' | 'responses';
    connectionId: string | null;
    baseURL: string;
    modelNames: Array<string>;
    credential: 'keep' | 'replace' | 'none';
  };
  secret?: string;
};
export type ConfigurationReadQuery = { storeId?: string; workspaceId?: string };
export type ModelSettingsReadQuery = {
  storeId: string;
  workspaceId?: string;
  includeModelBinding?: 'true';
};
export type HostMutationQuery = { storeId: string };
type ConfigurationView___schema0 =
  | string
  | number
  | boolean
  | null
  | Array<ConfigurationView___schema0>
  | { [key: string]: ConfigurationView___schema0 };
export type ConfigurationView = {
  storeId?: string;
  scope: 'user' | 'workspace';
  workspaceId?: string;
  etag: string;
  raw: ConfigurationView___schema0 | null;
  effective: ConfigurationView___schema0 | null;
  snapshot: ConfigurationView___schema0 | null;
  errors: Array<string>;
};
type ConfigurationPatchRequest___schema0 =
  | string
  | number
  | boolean
  | null
  | Array<ConfigurationPatchRequest___schema0>
  | { [key: string]: ConfigurationPatchRequest___schema0 };
export type ConfigurationPatchRequest = {
  commandId: string;
  expectedStoreId: string;
  ifMatch: string;
  workspaceId?: string;
  operations: Array<
    | { kind: 'set'; path: Array<string | number>; value: ConfigurationPatchRequest___schema0 }
    | { kind: 'remove'; path: Array<string | number> }
  >;
};
type ConfigurationRepairRequest___schema0 =
  | string
  | number
  | boolean
  | null
  | Array<ConfigurationRepairRequest___schema0>
  | { [key: string]: ConfigurationRepairRequest___schema0 };
export type ConfigurationRepairRequest = {
  commandId: string;
  expectedStoreId: string;
  ifMatch: string;
  workspaceId?: string;
  value: { [key: string]: ConfigurationRepairRequest___schema0 };
};
export type CredentialPutRequest = { commandId: string; expectedStoreId: string; secret: string };
export type CredentialRevokeRequest = { commandId: string; expectedStoreId: string };
export type HostMutation =
  | {
      commandId: string;
      originStoreId: string;
      scope: 'user' | 'workspace';
      workspaceId?: string;
      ifMatch?: string;
      kind:
        | 'config.patch'
        | 'config.repair'
        | 'credential.put'
        | 'credential.revoke'
        | 'model_settings.update'
        | 'provider_settings.update';
      modelSettings?: {
        expectedReadSet: {
          userEtag: string;
          workspaceEtag: string | null;
          explicitDigest: string;
          effectiveDigest: string;
        };
        operation:
          | { kind: 'enabled'; modelId: string; enabled: boolean }
          | { kind: 'default'; modelId: string }
          | {
              kind: 'effort';
              modelId: string;
              reasoningEffort:
                | ('none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max' | 'ultar')
                | null;
            };
      };
      providerSettings?: {
        expectedReadSet: {
          userEtag: string;
          workspaceEtag: string | null;
          explicitDigest: string;
          effectiveDigest: string;
        };
        operation: {
          kind?: 'upsert' | 'remove';
          name?: string;
          provider: 'openai' | 'deepseek' | 'compatible' | 'ollama' | 'codex';
          protocol?: 'chat-completions' | 'responses';
          connectionId: string | null;
          baseURL: string;
          modelNames: Array<string>;
          credential: 'keep' | 'replace' | 'none';
        };
      };
      state: 'pending' | 'applied' | 'failed' | 'outcome_unknown';
      receipt:
        | Record<string, never>
        | { status: 'applied'; etag: string }
        | {
            status: 'applied';
            etag: string;
            credentialState: 'unchanged' | 'stored';
            configurationState: 'published';
            opaqueRef?: string;
          }
        | { status: 'applied'; opaqueRef: string; persistence: 'os' | 'temporary' }
        | { status: 'failed' | 'outcome_unknown'; code: string }
        | {
            status: 'failed' | 'outcome_unknown';
            code: string;
            credentialState: 'unchanged' | 'stored' | 'outcome_unknown';
            configurationState: 'not_attempted' | 'outcome_unknown';
            opaqueRef?: string;
          };
    }
  | {
      commandId: string;
      originStoreId: string;
      scope: 'user' | 'workspace';
      workspaceId?: string;
      ifMatch?: string;
      kind: 'model_settings.update';
      modelSettings: {
        expectedReadSet: {
          userEtag: string;
          workspaceEtag: string | null;
          explicitDigest: string;
          effectiveDigest: string;
        };
        operation:
          | { kind: 'enabled'; modelId: string; enabled: boolean }
          | { kind: 'default'; modelId: string }
          | {
              kind: 'effort';
              modelId: string;
              reasoningEffort:
                | ('none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max' | 'ultar')
                | null;
            };
      };
      providerSettings?: never;
      state: 'applied';
      receipt: {
        status: 'applied';
        etag: string;
        postReadSet: {
          userEtag: string;
          workspaceEtag: string | null;
          explicitDigest: string;
          effectiveDigest: string;
        };
      };
    };
export type ServiceLifecycle = {
  lifecycleVersion: 1;
  profile: { dataRoot: string; name: string; accessKey: string };
  instanceId: string;
  buildId: string;
  apiMajor: number;
  capabilities: Array<string>;
  dataAvailability: 'available' | 'unavailable';
  state: 'accepting' | 'draining' | 'closed' | 'drain_failed';
  busy: boolean;
  reasons: Array<'admission' | 'dispatch' | 'execution' | 'background' | 'cleanup'>;
};
export type ShutdownServiceRequest = {
  lifecycleVersion: 1;
  expectedProfile: { dataRoot: string; name: string; accessKey: string };
  expectedInstanceId: string;
  mode: 'if_idle' | 'cancel';
};
export type ShutdownServiceResponse = {
  lifecycleVersion: 1;
  accepted: true;
  lifecycle: {
    lifecycleVersion: 1;
    profile: { dataRoot: string; name: string; accessKey: string };
    instanceId: string;
    buildId: string;
    apiMajor: number;
    capabilities: Array<string>;
    dataAvailability: 'available' | 'unavailable';
    state: 'accepting' | 'draining' | 'closed' | 'drain_failed';
    busy: boolean;
    reasons: Array<'admission' | 'dispatch' | 'execution' | 'background' | 'cleanup'>;
  };
};
export type ServerInfo =
  | {
      subjectId?: string;
      instanceId: string;
      buildId: string;
      apiMajor: number;
      capabilities: Array<string>;
      profile: { dataRoot: string; name: string; accessKey: string };
      dataAvailability: 'available';
      storeId: string;
    }
  | {
      subjectId?: string;
      instanceId: string;
      buildId: string;
      apiMajor: number;
      capabilities: Array<string>;
      profile: { dataRoot: string; name: string; accessKey: string };
      dataAvailability: 'unavailable';
      storeId?: string;
    };
export type Problem = {
  code: string;
  message: string;
  scope: string;
  resourceId?: string;
  requestId: string;
  retryable: boolean;
  outcome?: string;
};
export type Workspace = { id: string; rootUri: string; name: string };
export type WorkspaceRemoval = {
  commandId: string;
  originStoreId: string;
  subjectId: string;
  workspaceId: string;
  requestDigest: string;
  removedAt: number;
  deletedRoots: number;
  deletedSessions: number;
  outcome: 'workspace_removed';
  stopConfirmed: false;
};
export type RemoveWorkspaceRequest = { expectedStoreId: string; commandId: string };
export type Session = {
  id: string;
  workspaceId: string;
  parentSessionId: string | null;
  rootSessionId?: string;
  title: string;
  controlRevision: string;
  contextSelectionId: string;
  nextSeq: string;
  deletedAt: number | null;
  historyPurgedAt?: number;
};
type Command___schema0 =
  | string
  | number
  | boolean
  | null
  | Array<Command___schema0>
  | { [key: string]: Command___schema0 };
export type Command = {
  id: string;
  sessionId: string;
  kind: string;
  status: 'accepted' | 'applied' | 'rejected' | 'needs_review';
  receipt: Command___schema0;
  dispatchFailure?: { code: string; instanceId: string };
  originStoreId: string;
  subjectId?: string;
  requestDigest?: string;
  cancelRequestedAt: number | null;
};
type Run___schema0 =
  | string
  | number
  | boolean
  | null
  | Array<Run___schema0>
  | { [key: string]: Run___schema0 };
export type Run = {
  id: string;
  sessionId: string;
  originCommandId: string;
  originStoreId: string;
  compressionReset?: true;
  transcriptExcluded?: true;
  carrierExecutionId?: string;
  agentContinuationOf?: string;
  conversationTurnId?: string;
  rootWorkCommandId?: string;
  rootWorkSeq?: string;
  status:
    | 'running'
    | 'waiting_interaction'
    | 'waiting_execution'
    | 'cancelling'
    | 'completed'
    | 'failed'
    | 'cancelled'
    | 'interrupted';
  isActive: boolean;
  configuration?: Run___schema0;
  createdAt: number;
  finishedAt: number | null;
  reason: string | null;
};
type Execution___schema0 =
  | string
  | number
  | boolean
  | null
  | Array<Execution___schema0>
  | { [key: string]: Execution___schema0 };
export type Execution = {
  id: string;
  authorization?: {
    dispatched: boolean;
    policy?: {
      evidenceId: string;
      reason: 'reused_approval' | 'parent_review' | 'timeout_continue';
      sourceExecutionId?: string;
      checkExecutionId?: string;
      requestedScope?: {
        filesystem: 'workspace_write' | 'full_access';
        network: 'none' | 'internet';
      };
      effectiveScope?: {
        filesystem: 'workspace_write' | 'full_access';
        network: 'none' | 'internet';
      };
    };
    check?: {
      executionId: string;
      status:
        | 'planned'
        | 'dispatching'
        | 'running'
        | 'succeeded'
        | 'failed'
        | 'cancelled'
        | 'outcome_unknown';
      decision: 'approve_once' | 'reject' | 'ask_user' | 'unavailable';
      reason: string;
      requireApproval: boolean;
    };
    human?: {
      interactionId: string;
      state: 'pending' | 'answered' | 'cancelled';
      revision: string;
      acceptedDecisionRevision: string | null;
      accepted: boolean;
      decision: ('approve' | 'deny') | null;
      optionId?: string;
      optionKind?: 'once' | 'scope';
      presentation?: { label: string; details: Array<string> };
    };
  };
  originStoreId?: string;
  rootWorkCommandId?: string;
  rootWorkSeq?: string;
  modelRetry?: {
    previousExecutionId: string;
    attempt: number;
    maxAttempts: number | null;
    reason: 'provider_unavailable' | 'connection_failed' | 'stream_incomplete';
  };
  childSessionId?: string | null;
  parentExecutionId?: string | null;
  cancelWithParent?: boolean;
  toolCallId?: string;
  toolInput?: Execution___schema0;
  sessionId: string;
  runId: string | null;
  kind: 'model' | 'tool' | 'job';
  definitionId: string;
  definitionVersion: string;
  status:
    | 'planned'
    | 'dispatching'
    | 'running'
    | 'succeeded'
    | 'failed'
    | 'cancelled'
    | 'outcome_unknown';
  result: Execution___schema0;
  resultRevision: string;
  cancelRequestedAt: number | null;
  delivery?: ('pending' | 'consumed' | 'suppressed') | null;
  deliveryReason?: string | null;
};
export type ExecutionOutputRecord = {
  executionId: string;
  seq: string;
  throughSeq: string;
  stream: 'stdout' | 'stderr' | 'progress';
  content: string;
  droppedBytes: string | null;
};
export type ExecutionOutputPage = {
  items: Array<{
    executionId: string;
    seq: string;
    throughSeq: string;
    stream: 'stdout' | 'stderr' | 'progress';
    content: string;
    droppedBytes: string | null;
  }>;
  highWaterSeq: string;
};
export type Message = {
  id: string;
  createdAt?: number;
  sessionId: string;
  runId: string | null;
  seq: string;
  status: 'complete' | 'incomplete';
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  firstOutput?: 'content' | 'reasoning' | 'tool_calls';
  inlineReasoningBytes?: string;
  images?: Array<{
    name: string;
    reference: {
      id: string;
      storeId: string;
      sessionId: string;
      subjectId: string;
      scope: { kind: 'session'; id: string };
      hash: string;
      size: string;
      mediaType: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif';
    };
  }>;
  files?: Array<{
    name: string;
    uri: string;
    reference?: {
      id: string;
      storeId: string;
      sessionId: string;
      subjectId: string;
      scope: { kind: 'session'; id: string };
      hash: string;
      size: string;
      mediaType: string;
    };
  }>;
  humanInput?: { inputCommandId: string; publicCommandId?: string; duplicateOfMessageId?: string };
  compression?: {
    id: string;
    trigger: 'manual' | 'automatic';
    status: 'running' | 'completed' | 'failed' | 'cancelled' | 'unpublished';
    reason?: string;
    accounting?: { basis: 'local-context-estimate-v1'; beforeTokens: number; afterTokens: number };
  };
  agentMessage?: {
    messageId: string;
    sourceSessionId: string;
    sourceExecutionId: string;
    name: string;
    contentComplete: boolean;
  };
  agentResult?: {
    sourceId: string;
    executionId: string;
    resultRevision: string;
    childSessionId: string;
    childRunId: string | null;
    parentRunId?: string;
    conversationTurnId?: string;
    name: string;
    outcome: 'succeeded' | 'failed' | 'cancelled' | 'outcome_unknown';
    contentComplete: boolean;
    completionBatch?: Array<{
      executionId: string;
      childSessionId: string;
      name: string;
      outcome: 'succeeded' | 'failed' | 'cancelled' | 'outcome_unknown';
    }>;
  };
  originMessage?: {
    storeId: string;
    sessionId: string;
    messageId: string;
    runId: string | null;
    completedReply?: true;
    turnTiming?: { startedAtMs: number; finishedAtMs: number };
  };
  contentFormat?: 'unsupported';
  deferredText?: { bytes: string; sha256: string };
  outputBody?: {
    kind: 'model_output';
    executionId: string;
    complete: boolean;
    contentBytes: string;
    reasoningBytes: string;
    toolCallCount: number;
    readAvailability?: 'unsupported';
  };
  toolCalls?: Array<{ id: string; name: string; arguments: string }>;
  toolCallId?: string;
  sourceIds?: Array<string>;
  originCommandId?: string;
  contextSelectionId?: string;
  inputKind?: 'input.steer' | 'input.follow_up' | 'result.include' | 'interaction.answer';
};
type Change___schema0 =
  | string
  | number
  | boolean
  | null
  | Array<Change___schema0>
  | { [key: string]: Change___schema0 };
export type Change = {
  cursor: string;
  sessionId: string | null;
  objectId: string;
  type: string;
  revision: string;
  payload: Change___schema0;
};
export type StreamReady = { storeId: string; replayFloor: string; highWaterCursor: string };
export type StreamCheckpoint = { storeId: string; cursor: string };
type PublicAction___schema0 =
  | string
  | number
  | boolean
  | null
  | Array<PublicAction___schema0>
  | { [key: string]: PublicAction___schema0 };
export type PublicAction = {
  actionId: string;
  definitionVersion: string;
  label: string;
  input: PublicAction___schema0;
};
export type ArtifactRef = {
  id: string;
  storeId?: string;
  mediaType: string;
  size: string;
  scope?: { kind: 'session' | 'execution' | 'message'; id: string };
};
export type ArtifactContent = string;
export type CreateWorkspaceRequest = {
  expectedStoreId: string;
  id: string;
  rootUri: string;
  name: string;
};
export type CreateSessionRequest = {
  expectedStoreId: string;
  commandId: string;
  sessionId: string;
  workspaceId: string;
  title: string;
  firstInputCommandId?: string;
};
export type ResumeRunRequest = {
  kind: 'run.resume';
  expectedStoreId: string;
  commandId: string;
  runId: string;
  modelSelection?: {
    modelId: string;
    reasoningEffort?: 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max' | 'ultar';
  };
};
export type ResumeRunTarget = { sessionId: string };
export type RecoverSessionRequest = {
  kind: 'session.recover';
  expectedStoreId: string;
  commandId: string;
  decision: 'interrupt';
};
export type RecoverSessionTarget = { sessionId: string };
export type ReconcileSessionRequest = {
  expectedStoreId: string;
  commandId: string;
  expectedOwnerGeneration: string;
};
export type ReconcileSessionTarget = { sessionId: string };
export type ReconcileJobRequest = {
  kind: 'job.reconcile';
  expectedStoreId: string;
  commandId: string;
  executionId: string;
  expectedResultRevision: string;
};
export type ReconcileJobTarget = { sessionId: string };
export type ResumeJobReportRequest = { expectedStoreId: string; commandId: string };
export type ResumeJobReportTarget = { sessionId: string; reportCommandId: string };
type StartCommandRequest___schema0 =
  | string
  | number
  | boolean
  | null
  | Array<StartCommandRequest___schema0>
  | { [key: string]: StartCommandRequest___schema0 };
export type StartCommandRequest = {
  expectedStoreId: string;
  commandId: string;
  kind: 'run.start';
  content: string;
  images?: Array<{
    name: string;
    reference: {
      id: string;
      storeId: string;
      sessionId: string;
      subjectId: string;
      scope: { kind: 'session'; id: string };
      hash: string;
      size: string;
      mediaType: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif';
    };
  }>;
  files?: Array<{
    name: string;
    uri: string;
    reference?: {
      id: string;
      storeId: string;
      sessionId: string;
      subjectId: string;
      scope: { kind: 'session'; id: string };
      hash: string;
      size: string;
      mediaType: string;
    };
  }>;
  modelId?: string;
  reasoningEffort?: 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max' | 'ultar';
  selectedSkills?: Array<string>;
  extensionInputs?: Array<{
    extensionId: string;
    definitionVersion: string;
    input: StartCommandRequest___schema0;
  }>;
  edit?: {
    messageId: string;
    seq: string;
    expectedContextSelectionId: string;
    expectedHighWaterSeq: string;
  };
};
export type CancelCommandRequest = {
  expectedStoreId: string;
  commandId: string;
  kind: 'command.cancel';
  targetCommandId: string;
};
export type CancelRunRequest = {
  expectedStoreId: string;
  commandId: string;
  kind: 'run.cancel';
  runId: string;
};
export type CancelExecutionRequest = {
  expectedStoreId: string;
  commandId: string;
  kind: 'execution.cancel';
  executionId: string;
};
export type CancelSessionRequest = {
  expectedStoreId: string;
  commandId: string;
  kind: 'session.cancel';
  includeBackground: boolean;
};
type ExtensionCommandRequest___schema0 =
  | string
  | number
  | boolean
  | null
  | Array<ExtensionCommandRequest___schema0>
  | { [key: string]: ExtensionCommandRequest___schema0 };
export type ExtensionCommandRequest = {
  expectedStoreId: string;
  commandId: string;
  kind: 'extension.invoke';
  extensionId: string;
  actionId: string;
  definitionVersion: string;
  input: ExtensionCommandRequest___schema0;
};
export type SessionExecutionRootQuery = { storeId: string; workspaceId: string };
export type SessionViewQuery = { includeMessages?: 'false' };
export type SessionExecutionRoot = {
  storeId: string;
  sessionId: string;
  workspaceId: string;
  rootUri: string;
  revision: string;
};
export type BackgroundExecutionQuery = {
  storeId: string;
  afterSeq?: string;
  upperSeq?: string;
  limit?: number;
  workspaceId?: string;
  snapshotCursor?: string;
  includeSourceTool?: boolean;
  rootSessionId?: string;
  executionId?: string;
  projection?: 'children' | 'environment';
};
export type BackgroundExecutionItem = {
  seq: string;
  sourceTool?: {
    id: string;
    definitionId: string;
    definitionVersion: string;
    background?: boolean;
    agentTarget?: string;
    continued?: true;
  };
  execution: {
    id: string;
    sessionId: string;
    rootSessionId: string;
    runId: string | null;
    originCommandId: string;
    originStoreId: string;
    rootWorkCommandId: string;
    rootWorkSeq: string;
    parentExecutionId: string | null;
    childSessionId: string | null;
    cancelWithParent: boolean;
    stepId: string;
    callId: string;
    attempt: number;
    kind: 'job';
    definitionId: string;
    definitionVersion: string;
    status:
      | 'planned'
      | 'dispatching'
      | 'running'
      | 'succeeded'
      | 'failed'
      | 'cancelled'
      | 'outcome_unknown';
    ownerGeneration: string;
    cancelRequested: boolean;
    cancelRequestedAt: number | null;
    resultRevision: string;
    delivery: ('pending' | 'consumed' | 'suppressed') | null;
    deliveryReason: string | null;
    deliveryTargetSessionId: string | null;
    contextSelectionId: string | null;
  };
  session: {
    id: string;
    workspaceId: string;
    parentSessionId: string | null;
    rootSessionId: string;
    title: string;
    controlRevision: string;
    contextSelectionId: string;
    nextSeq: string;
    deletedAt: number | null;
    historyPurgedAt?: number;
    ownerInstanceId: string | null;
    ownerGeneration: string;
  };
  rootSession: {
    id: string;
    workspaceId: string;
    parentSessionId: string | null;
    rootSessionId: string;
    title: string;
    controlRevision: string;
    contextSelectionId: string;
    nextSeq: string;
    deletedAt: number | null;
    historyPurgedAt?: number;
    ownerInstanceId: string | null;
    ownerGeneration: string;
  };
  run: {
    id: string;
    carrierExecutionId?: string;
    sessionId: string;
    originCommandId: string;
    originStoreId: string;
    rootWorkCommandId: string;
    rootWorkSeq: string;
    contextSelectionId: string;
    status:
      | 'running'
      | 'waiting_interaction'
      | 'waiting_execution'
      | 'cancelling'
      | 'completed'
      | 'failed'
      | 'cancelled'
      | 'interrupted';
    isActive: boolean;
    createdAt: number;
    deadlineAt: number | null;
    finishedAt: number | null;
    reason: string | null;
  } | null;
  childRun: {
    id: string;
    carrierExecutionId?: string;
    sessionId: string;
    originCommandId: string;
    originStoreId: string;
    rootWorkCommandId: string;
    rootWorkSeq: string;
    contextSelectionId: string;
    status:
      | 'running'
      | 'waiting_interaction'
      | 'waiting_execution'
      | 'cancelling'
      | 'completed'
      | 'failed'
      | 'cancelled'
      | 'interrupted';
    isActive: boolean;
    createdAt: number;
    deadlineAt: number | null;
    finishedAt: number | null;
    reason: string | null;
  } | null;
  childSession: {
    id: string;
    workspaceId: string;
    parentSessionId: string | null;
    rootSessionId: string;
    title: string;
    controlRevision: string;
    contextSelectionId: string;
    nextSeq: string;
    deletedAt: number | null;
    historyPurgedAt?: number;
    ownerInstanceId: string | null;
    ownerGeneration: string;
  } | null;
};
export type BackgroundExecutionPage = {
  storeId: string;
  highWaterSeq: string;
  upperSeq: string;
  nextAfterSeq: string | null;
  snapshotCursor: string;
  items: Array<{
    seq: string;
    sourceTool?: {
      id: string;
      definitionId: string;
      definitionVersion: string;
      background?: boolean;
      agentTarget?: string;
      continued?: true;
    };
    execution: {
      id: string;
      sessionId: string;
      rootSessionId: string;
      runId: string | null;
      originCommandId: string;
      originStoreId: string;
      rootWorkCommandId: string;
      rootWorkSeq: string;
      parentExecutionId: string | null;
      childSessionId: string | null;
      cancelWithParent: boolean;
      stepId: string;
      callId: string;
      attempt: number;
      kind: 'job';
      definitionId: string;
      definitionVersion: string;
      status:
        | 'planned'
        | 'dispatching'
        | 'running'
        | 'succeeded'
        | 'failed'
        | 'cancelled'
        | 'outcome_unknown';
      ownerGeneration: string;
      cancelRequested: boolean;
      cancelRequestedAt: number | null;
      resultRevision: string;
      delivery: ('pending' | 'consumed' | 'suppressed') | null;
      deliveryReason: string | null;
      deliveryTargetSessionId: string | null;
      contextSelectionId: string | null;
    };
    session: {
      id: string;
      workspaceId: string;
      parentSessionId: string | null;
      rootSessionId: string;
      title: string;
      controlRevision: string;
      contextSelectionId: string;
      nextSeq: string;
      deletedAt: number | null;
      historyPurgedAt?: number;
      ownerInstanceId: string | null;
      ownerGeneration: string;
    };
    rootSession: {
      id: string;
      workspaceId: string;
      parentSessionId: string | null;
      rootSessionId: string;
      title: string;
      controlRevision: string;
      contextSelectionId: string;
      nextSeq: string;
      deletedAt: number | null;
      historyPurgedAt?: number;
      ownerInstanceId: string | null;
      ownerGeneration: string;
    };
    run: {
      id: string;
      carrierExecutionId?: string;
      sessionId: string;
      originCommandId: string;
      originStoreId: string;
      rootWorkCommandId: string;
      rootWorkSeq: string;
      contextSelectionId: string;
      status:
        | 'running'
        | 'waiting_interaction'
        | 'waiting_execution'
        | 'cancelling'
        | 'completed'
        | 'failed'
        | 'cancelled'
        | 'interrupted';
      isActive: boolean;
      createdAt: number;
      deadlineAt: number | null;
      finishedAt: number | null;
      reason: string | null;
    } | null;
    childRun: {
      id: string;
      carrierExecutionId?: string;
      sessionId: string;
      originCommandId: string;
      originStoreId: string;
      rootWorkCommandId: string;
      rootWorkSeq: string;
      contextSelectionId: string;
      status:
        | 'running'
        | 'waiting_interaction'
        | 'waiting_execution'
        | 'cancelling'
        | 'completed'
        | 'failed'
        | 'cancelled'
        | 'interrupted';
      isActive: boolean;
      createdAt: number;
      deadlineAt: number | null;
      finishedAt: number | null;
      reason: string | null;
    } | null;
    childSession: {
      id: string;
      workspaceId: string;
      parentSessionId: string | null;
      rootSessionId: string;
      title: string;
      controlRevision: string;
      contextSelectionId: string;
      nextSeq: string;
      deletedAt: number | null;
      historyPurgedAt?: number;
      ownerInstanceId: string | null;
      ownerGeneration: string;
    } | null;
  }>;
};
export type WorkspaceDirectoryQuery = {
  storeId: string;
  afterSeq?: string;
  upperSeq?: string;
  limit?: number;
};
export type SessionDirectoryQuery = {
  storeId: string;
  afterSeq?: string;
  upperSeq?: string;
  limit?: number;
  workspaceId?: string;
  snapshotCursor?: string;
};
export type BrowserWorkspaceDirectoryQuery = {
  afterSeq?: string;
  upperSeq?: string;
  limit?: number;
};
export type BrowserSessionDirectoryQuery = {
  afterSeq?: string;
  upperSeq?: string;
  limit?: number;
  workspaceId?: string;
  snapshotCursor?: string;
};
export type WorkspaceDirectoryPage = {
  storeId: string;
  highWaterSeq: string;
  upperSeq: string;
  nextAfterSeq: string | null;
  snapshotCursor: string;
  items: Array<{ seq: string; workspace: { id: string; rootUri: string; name: string } }>;
};
export type SessionDirectoryPage = {
  storeId: string;
  highWaterSeq: string;
  upperSeq: string;
  nextAfterSeq: string | null;
  snapshotCursor: string;
  items: Array<{
    seq: string;
    session: {
      id: string;
      workspaceId: string;
      parentSessionId: string | null;
      rootSessionId?: string;
      title: string;
      controlRevision: string;
      contextSelectionId: string;
      nextSeq: string;
      deletedAt: number | null;
      historyPurgedAt?: number;
    };
    activity?: {
      updatedAt: number | null;
      hasCreatedWorktree?: boolean;
      executionOwner?: 'held' | 'unheld' | 'unknown';
      run: {
        id: string;
        status:
          | 'running'
          | 'waiting_interaction'
          | 'waiting_execution'
          | 'cancelling'
          | 'completed'
          | 'failed'
          | 'cancelled'
          | 'interrupted';
        isActive: boolean;
        sortAt?: number;
      } | null;
      queued: boolean;
      pendingInteractions: number;
    };
    worktreeSource?: { sessionId: string; workspaceId: string };
  }>;
};
export type SessionDirectoryActivity = {
  updatedAt: number | null;
  hasCreatedWorktree?: boolean;
  executionOwner?: 'held' | 'unheld' | 'unknown';
  run: {
    id: string;
    status:
      | 'running'
      | 'waiting_interaction'
      | 'waiting_execution'
      | 'cancelling'
      | 'completed'
      | 'failed'
      | 'cancelled'
      | 'interrupted';
    isActive: boolean;
    sortAt?: number;
  } | null;
  queued: boolean;
  pendingInteractions: number;
};
export type BrowserWorkspaceDirectoryPage = {
  storeId: string;
  highWaterSeq: string;
  upperSeq: string;
  nextAfterSeq: string | null;
  snapshotCursor: string;
  items: Array<{ seq: string; workspace: { id: string; name: string } }>;
};
export type BrowserInfo = {
  instanceId: string;
  buildId: string;
  pageIdentity: string;
  storeId: string | null;
  dataAvailability: 'available' | 'unavailable';
  capabilities: Array<
    | 'workspaces'
    | 'sessions'
    | 'runs'
    | 'session_directory_activity'
    | 'history'
    | 'message_changes'
    | 'conversation_window'
    | 'context'
    | 'execution_output'
    | 'model_inputs'
    | 'model_outputs'
    | 'session_exports'
    | 'session_logs'
    | 'trajectory'
    | 'trajectory_evidence'
    | 'trace_extensions'
    | 'file_checkpoints'
  >;
};
export type BrowserContextQuery = {
  contextSelectionId?: string;
  afterSeq?: string;
  upperSeq?: string;
  messageLimit?: number;
  afterSourceId?: string;
  sourceLimit?: number;
  byteLimit?: number;
};
export type BrowserModelInputQuery = { afterSeq?: string; upperSeq?: string; limit?: number };
export type BrowserWorkspaceList = Array<{ id: string; name: string }>;
export type BrowserSessionList = Array<{
  id: string;
  workspaceId: string;
  parentSessionId: string | null;
  rootSessionId?: string;
  title: string;
  controlRevision: string;
  contextSelectionId: string;
  nextSeq: string;
  deletedAt: number | null;
  historyPurgedAt?: number;
}>;
type BrowserView___schema0 =
  | string
  | number
  | boolean
  | null
  | Array<BrowserView___schema0>
  | { [key: string]: BrowserView___schema0 };
export type BrowserView = {
  session: {
    id: string;
    workspaceId: string;
    parentSessionId: string | null;
    rootSessionId?: string;
    title: string;
    controlRevision: string;
    contextSelectionId: string;
    nextSeq: string;
    deletedAt: number | null;
    historyPurgedAt?: number;
  };
  runs: Array<{
    id: string;
    sessionId: string;
    originCommandId: string;
    originStoreId: string;
    compressionReset?: true;
    transcriptExcluded?: true;
    carrierExecutionId?: string;
    agentContinuationOf?: string;
    conversationTurnId?: string;
    rootWorkCommandId?: string;
    rootWorkSeq?: string;
    status:
      | 'running'
      | 'waiting_interaction'
      | 'waiting_execution'
      | 'cancelling'
      | 'completed'
      | 'failed'
      | 'cancelled'
      | 'interrupted';
    isActive: boolean;
    createdAt: number;
    finishedAt: number | null;
    reason: string | null;
  }>;
  executions: Array<{
    id: string;
    authorization?: {
      dispatched: boolean;
      policy?: {
        evidenceId: string;
        reason: 'reused_approval' | 'parent_review' | 'timeout_continue';
        sourceExecutionId?: string;
        checkExecutionId?: string;
        requestedScope?: {
          filesystem: 'workspace_write' | 'full_access';
          network: 'none' | 'internet';
        };
        effectiveScope?: {
          filesystem: 'workspace_write' | 'full_access';
          network: 'none' | 'internet';
        };
      };
      check?: {
        executionId: string;
        status:
          | 'planned'
          | 'dispatching'
          | 'running'
          | 'succeeded'
          | 'failed'
          | 'cancelled'
          | 'outcome_unknown';
        decision: 'approve_once' | 'reject' | 'ask_user' | 'unavailable';
        reason: string;
        requireApproval: boolean;
      };
      human?: {
        interactionId: string;
        state: 'pending' | 'answered' | 'cancelled';
        revision: string;
        acceptedDecisionRevision: string | null;
        accepted: boolean;
        decision: ('approve' | 'deny') | null;
        optionId?: string;
        optionKind?: 'once' | 'scope';
        presentation?: { label: string; details: Array<string> };
      };
    };
    originStoreId?: string;
    rootWorkCommandId?: string;
    rootWorkSeq?: string;
    modelRetry?: {
      previousExecutionId: string;
      attempt: number;
      maxAttempts: number | null;
      reason: 'provider_unavailable' | 'connection_failed' | 'stream_incomplete';
    };
    childSessionId?: string | null;
    parentExecutionId?: string | null;
    cancelWithParent?: boolean;
    toolCallId?: string;
    toolInput?: BrowserView___schema0;
    sessionId: string;
    runId: string | null;
    kind: 'model' | 'tool' | 'job';
    definitionId: string;
    definitionVersion: string;
    status:
      | 'planned'
      | 'dispatching'
      | 'running'
      | 'succeeded'
      | 'failed'
      | 'cancelled'
      | 'outcome_unknown';
    resultRevision: string;
    cancelRequestedAt: number | null;
    delivery?: ('pending' | 'consumed' | 'suppressed') | null;
    deliveryReason?: string | null;
  }>;
  snapshotCursor: string;
  storeId: string;
};
export type BrowserRunFacts = {
  storeId: string;
  run: {
    id: string;
    sessionId: string;
    originCommandId: string;
    originStoreId: string;
    compressionReset?: true;
    transcriptExcluded?: true;
    carrierExecutionId?: string;
    agentContinuationOf?: string;
    conversationTurnId?: string;
    rootWorkCommandId?: string;
    rootWorkSeq?: string;
    status:
      | 'running'
      | 'waiting_interaction'
      | 'waiting_execution'
      | 'cancelling'
      | 'completed'
      | 'failed'
      | 'cancelled'
      | 'interrupted';
    isActive: boolean;
    createdAt: number;
    finishedAt: number | null;
    reason: string | null;
  };
};
type SelectedContextPage___schema0 =
  | string
  | number
  | boolean
  | null
  | Array<SelectedContextPage___schema0>
  | { [key: string]: SelectedContextPage___schema0 };
export type SelectedContextPage = {
  selection: {
    id: string;
    sessionId: string;
    previousSelectionId: string | null;
    boundaryMessageId: string | null;
    boundarySeq: string;
    tailFromSeq: string;
    ranges: Array<{ afterSeq: string; throughSeq: string }>;
  };
  highWaterSeq: string;
  messages: Array<{
    id: string;
    createdAt?: number;
    sessionId: string;
    runId: string | null;
    seq: string;
    status: 'complete' | 'incomplete';
    role: 'system' | 'user' | 'assistant' | 'tool';
    content: string;
    firstOutput?: 'content' | 'reasoning' | 'tool_calls';
    inlineReasoningBytes?: string;
    images?: Array<{
      name: string;
      reference: {
        id: string;
        storeId: string;
        sessionId: string;
        subjectId: string;
        scope: { kind: 'session'; id: string };
        hash: string;
        size: string;
        mediaType: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif';
      };
    }>;
    files?: Array<{
      name: string;
      uri: string;
      reference?: {
        id: string;
        storeId: string;
        sessionId: string;
        subjectId: string;
        scope: { kind: 'session'; id: string };
        hash: string;
        size: string;
        mediaType: string;
      };
    }>;
    humanInput?: {
      inputCommandId: string;
      publicCommandId?: string;
      duplicateOfMessageId?: string;
    };
    compression?: {
      id: string;
      trigger: 'manual' | 'automatic';
      status: 'running' | 'completed' | 'failed' | 'cancelled' | 'unpublished';
      reason?: string;
      accounting?: {
        basis: 'local-context-estimate-v1';
        beforeTokens: number;
        afterTokens: number;
      };
    };
    agentMessage?: {
      messageId: string;
      sourceSessionId: string;
      sourceExecutionId: string;
      name: string;
      contentComplete: boolean;
    };
    agentResult?: {
      sourceId: string;
      executionId: string;
      resultRevision: string;
      childSessionId: string;
      childRunId: string | null;
      parentRunId?: string;
      conversationTurnId?: string;
      name: string;
      outcome: 'succeeded' | 'failed' | 'cancelled' | 'outcome_unknown';
      contentComplete: boolean;
      completionBatch?: Array<{
        executionId: string;
        childSessionId: string;
        name: string;
        outcome: 'succeeded' | 'failed' | 'cancelled' | 'outcome_unknown';
      }>;
    };
    originMessage?: {
      storeId: string;
      sessionId: string;
      messageId: string;
      runId: string | null;
      completedReply?: true;
      turnTiming?: { startedAtMs: number; finishedAtMs: number };
    };
    contentFormat?: 'unsupported';
    deferredText?: { bytes: string; sha256: string };
    outputBody?: {
      kind: 'model_output';
      executionId: string;
      complete: boolean;
      contentBytes: string;
      reasoningBytes: string;
      toolCallCount: number;
      readAvailability?: 'unsupported';
    };
    toolCalls?: Array<{ id: string; name: string; arguments: string }>;
    toolCallId?: string;
    sourceIds?: Array<string>;
    originCommandId?: string;
    contextSelectionId?: string;
    inputKind?: 'input.steer' | 'input.follow_up' | 'result.include' | 'interaction.answer';
  }>;
  resultSources: Array<{
    id: string;
    seq: string;
    sessionId: string;
    createdSelectionId: string;
    executionId: string;
    resultRevision: string;
    originStoreId: string;
    inclusion: 'automatic' | 'explicit';
    agentCompletion?: { dispatchRunId: string; remaining: number };
    result: SelectedContextPage___schema0;
  }>;
  nextAfterSeq: string | null;
  nextAfterSourceId: string | null;
  snapshotCursor: string;
  compression?: {
    id: string;
    originSessionId: string;
    originCompressionId: string;
    sessionId: string;
    contextSelectionId: string;
    originStoreId: string;
    modelExecutionId: string;
    runId: string;
    coveredThroughSeq: string;
    publishedSeq: string;
    previousCompressionId: string | null;
    compressor: { id: string; version: string; snapshot: SelectedContextPage___schema0 };
    trigger: 'manual' | 'automatic';
    compression?: {
      adopted: boolean;
      accounting?: {
        basis: 'local-context-estimate-v1';
        beforeTokens: number;
        afterTokens: number;
      };
      triggerTokens?: number;
      triggerBasis?: 'reported_baseline' | 'local_estimate';
      measuredInputTokens?: number;
      estimatedInputTokens?: number;
      thresholdTokens?: number;
    };
  };
};
export type ContextEstimate = {
  cumulativeUsage: {
    executionCount: number;
    inputTokens?: number;
    outputTokens?: number;
    cachedInputTokens?: number;
    missingInputCount: number;
    missingOutputCount: number;
  };
  storeId: string;
  sessionId: string;
  runId: string;
  modelId: string;
  modelInputExecutionId: string;
  contextSelectionId: string;
  highWaterSeq: string;
  snapshotCursor: string;
  source: 'reported_baseline' | 'local_estimate';
  measuredInputTokens: number;
  estimatedInputTokens: number;
  totalInputTokens: number;
  breakdown?: {
    mcpTools: number;
    systemTools: number;
    systemPrompt: number;
    skills: number;
    messages: number;
    projectFiles: number;
    other: number;
    mcpToolCount: number;
    mcpToolNames: Array<string>;
    projectFileCount: number;
    projectFileNames: Array<string>;
  };
  baselineExecutionId?: string;
  modelBindingDigest?: string;
  contextWindowTokens?: number;
  usableInputTokens?: number;
  utilization?: number;
  origin?: {
    storeId: string;
    sessionId: string;
    runId: string;
    executionId: string;
    cutSeq: string;
  };
};
type SelectContextResponse___schema0 =
  | string
  | number
  | boolean
  | null
  | Array<SelectContextResponse___schema0>
  | { [key: string]: SelectContextResponse___schema0 };
export type SelectContextResponse = {
  command: {
    id: string;
    sessionId: string;
    kind: string;
    status: 'accepted' | 'applied' | 'rejected' | 'needs_review';
    receipt: SelectContextResponse___schema0;
    dispatchFailure?: { code: string; instanceId: string };
    originStoreId: string;
    subjectId?: string;
    requestDigest?: string;
    cancelRequestedAt: number | null;
  };
  selection: {
    id: string;
    sessionId: string;
    previousSelectionId: string | null;
    boundaryMessageId: string | null;
    boundarySeq: string;
    tailFromSeq: string;
    ranges: Array<{ afterSeq: string; throughSeq: string }>;
  };
};
type ForkSessionResponse___schema0 =
  | string
  | number
  | boolean
  | null
  | Array<ForkSessionResponse___schema0>
  | { [key: string]: ForkSessionResponse___schema0 };
export type ForkSessionResponse = {
  command: {
    id: string;
    sessionId: string;
    kind: string;
    status: 'accepted' | 'applied' | 'rejected' | 'needs_review';
    receipt: ForkSessionResponse___schema0;
    dispatchFailure?: { code: string; instanceId: string };
    originStoreId: string;
    subjectId?: string;
    requestDigest?: string;
    cancelRequestedAt: number | null;
  };
  session: {
    id: string;
    workspaceId: string;
    parentSessionId: string | null;
    rootSessionId?: string;
    title: string;
    controlRevision: string;
    contextSelectionId: string;
    nextSeq: string;
    deletedAt: number | null;
    historyPurgedAt?: number;
  };
  selection: {
    id: string;
    sessionId: string;
    previousSelectionId: string | null;
    boundaryMessageId: string | null;
    boundarySeq: string;
    tailFromSeq: string;
    ranges: Array<{ afterSeq: string; throughSeq: string }>;
  };
  omittedExtensionState: boolean;
  namespaceReport?: Array<{
    extensionId: string;
    contentType: string;
    contentVersion: number;
    mode: 'copy' | 'rebuild' | 'omit';
    ruleVersion: string | null;
    copied: number;
    rebuilt: number;
    omitted: number;
  }>;
};
type SessionMutationResponse___schema0 =
  | string
  | number
  | boolean
  | null
  | Array<SessionMutationResponse___schema0>
  | { [key: string]: SessionMutationResponse___schema0 };
export type SessionMutationResponse = {
  command: {
    id: string;
    sessionId: string;
    kind: string;
    status: 'accepted' | 'applied' | 'rejected' | 'needs_review';
    receipt: SessionMutationResponse___schema0;
    dispatchFailure?: { code: string; instanceId: string };
    originStoreId: string;
    subjectId?: string;
    requestDigest?: string;
    cancelRequestedAt: number | null;
  };
  session: {
    id: string;
    workspaceId: string;
    parentSessionId: string | null;
    rootSessionId?: string;
    title: string;
    controlRevision: string;
    contextSelectionId: string;
    nextSeq: string;
    deletedAt: number | null;
    historyPurgedAt?: number;
  };
};
type IncludeResultResponse___schema0 =
  | string
  | number
  | boolean
  | null
  | Array<IncludeResultResponse___schema0>
  | { [key: string]: IncludeResultResponse___schema0 };
export type IncludeResultResponse = {
  command: {
    id: string;
    sessionId: string;
    kind: string;
    status: 'accepted' | 'applied' | 'rejected' | 'needs_review';
    receipt: IncludeResultResponse___schema0;
    dispatchFailure?: { code: string; instanceId: string };
    originStoreId: string;
    subjectId?: string;
    requestDigest?: string;
    cancelRequestedAt: number | null;
  };
  source: {
    id: string;
    seq: string;
    sessionId: string;
    createdSelectionId: string;
    executionId: string;
    resultRevision: string;
    originStoreId: string;
    inclusion: 'automatic' | 'explicit';
    agentCompletion?: { dispatchRunId: string; remaining: number };
    result: IncludeResultResponse___schema0;
  };
};
type PublicView___schema0 =
  | string
  | number
  | boolean
  | null
  | Array<PublicView___schema0>
  | { [key: string]: PublicView___schema0 };
export type PublicView = {
  extensionId: string;
  contentType: string;
  contentVersion: number;
  summary: string;
  payload: PublicView___schema0;
  artifactRefs: Array<{
    id: string;
    storeId?: string;
    mediaType: string;
    size: string;
    scope?: { kind: 'session' | 'execution' | 'message'; id: string };
  }>;
  actions: Array<{
    actionId: string;
    definitionVersion: string;
    label: string;
    input: PublicView___schema0;
  }>;
};
type QueryResponse___schema0 =
  | string
  | number
  | boolean
  | null
  | Array<QueryResponse___schema0>
  | { [key: string]: QueryResponse___schema0 };
export type QueryResponse = Array<{
  extensionId: string;
  contentType: string;
  contentVersion: number;
  summary: string;
  payload: QueryResponse___schema0;
  artifactRefs: Array<{
    id: string;
    storeId?: string;
    mediaType: string;
    size: string;
    scope?: { kind: 'session' | 'execution' | 'message'; id: string };
  }>;
  actions: Array<{
    actionId: string;
    definitionVersion: string;
    label: string;
    input: QueryResponse___schema0;
  }>;
}>;
type ExtensionCatalogue___schema0 =
  | string
  | number
  | boolean
  | null
  | Array<ExtensionCatalogue___schema0>
  | { [key: string]: ExtensionCatalogue___schema0 };
export type ExtensionCatalogue = {
  extensionId: string;
  version: string;
  actions: Array<{
    id: string;
    version: string;
    description: string;
    inputSchema: { [key: string]: ExtensionCatalogue___schema0 };
  }>;
  queries: Array<{
    id: string;
    version: string;
    description: string;
    inputSchema: { [key: string]: ExtensionCatalogue___schema0 };
  }>;
};
type ExtensionList___schema0 =
  | string
  | number
  | boolean
  | null
  | Array<ExtensionList___schema0>
  | { [key: string]: ExtensionList___schema0 };
export type ExtensionList = Array<{
  extensionId: string;
  version: string;
  actions: Array<{
    id: string;
    version: string;
    description: string;
    inputSchema: { [key: string]: ExtensionList___schema0 };
  }>;
  queries: Array<{
    id: string;
    version: string;
    description: string;
    inputSchema: { [key: string]: ExtensionList___schema0 };
  }>;
}>;
export type WorkspaceList = Array<{ id: string; rootUri: string; name: string }>;
export type SessionList = Array<{
  id: string;
  workspaceId: string;
  parentSessionId: string | null;
  rootSessionId?: string;
  title: string;
  controlRevision: string;
  contextSelectionId: string;
  nextSeq: string;
  deletedAt: number | null;
  historyPurgedAt?: number;
}>;
export type MessageList = Array<{
  id: string;
  createdAt?: number;
  sessionId: string;
  runId: string | null;
  seq: string;
  status: 'complete' | 'incomplete';
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  firstOutput?: 'content' | 'reasoning' | 'tool_calls';
  inlineReasoningBytes?: string;
  images?: Array<{
    name: string;
    reference: {
      id: string;
      storeId: string;
      sessionId: string;
      subjectId: string;
      scope: { kind: 'session'; id: string };
      hash: string;
      size: string;
      mediaType: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif';
    };
  }>;
  files?: Array<{
    name: string;
    uri: string;
    reference?: {
      id: string;
      storeId: string;
      sessionId: string;
      subjectId: string;
      scope: { kind: 'session'; id: string };
      hash: string;
      size: string;
      mediaType: string;
    };
  }>;
  humanInput?: { inputCommandId: string; publicCommandId?: string; duplicateOfMessageId?: string };
  compression?: {
    id: string;
    trigger: 'manual' | 'automatic';
    status: 'running' | 'completed' | 'failed' | 'cancelled' | 'unpublished';
    reason?: string;
    accounting?: { basis: 'local-context-estimate-v1'; beforeTokens: number; afterTokens: number };
  };
  agentMessage?: {
    messageId: string;
    sourceSessionId: string;
    sourceExecutionId: string;
    name: string;
    contentComplete: boolean;
  };
  agentResult?: {
    sourceId: string;
    executionId: string;
    resultRevision: string;
    childSessionId: string;
    childRunId: string | null;
    parentRunId?: string;
    conversationTurnId?: string;
    name: string;
    outcome: 'succeeded' | 'failed' | 'cancelled' | 'outcome_unknown';
    contentComplete: boolean;
    completionBatch?: Array<{
      executionId: string;
      childSessionId: string;
      name: string;
      outcome: 'succeeded' | 'failed' | 'cancelled' | 'outcome_unknown';
    }>;
  };
  originMessage?: {
    storeId: string;
    sessionId: string;
    messageId: string;
    runId: string | null;
    completedReply?: true;
    turnTiming?: { startedAtMs: number; finishedAtMs: number };
  };
  contentFormat?: 'unsupported';
  deferredText?: { bytes: string; sha256: string };
  outputBody?: {
    kind: 'model_output';
    executionId: string;
    complete: boolean;
    contentBytes: string;
    reasoningBytes: string;
    toolCallCount: number;
    readAvailability?: 'unsupported';
  };
  toolCalls?: Array<{ id: string; name: string; arguments: string }>;
  toolCallId?: string;
  sourceIds?: Array<string>;
  originCommandId?: string;
  contextSelectionId?: string;
  inputKind?: 'input.steer' | 'input.follow_up' | 'result.include' | 'interaction.answer';
}>;
export type MessageTextQuery = { storeId: string; seq: string; sha256: string; offset: string };
export type MessageTextChunk = {
  storeId: string;
  sessionId: string;
  messageId: string;
  seq: string;
  sha256: string;
  bytes: string;
  offset: string;
  nextOffset: string;
  data: string;
};
export type SessionHistoryEntriesQuery = { storeId: string; upperSeq: string; afterSeq: string };
export type SessionHistoryEntries = {
  storeId: string;
  sessionId: string;
  upperSeq: string;
  entries: Array<{
    id: string;
    runId: string | null;
    firstSeq: string;
    lastSeq: string;
    count: number;
  }>;
};
export type MessageListQuery = {
  limit?: number;
  afterSeq?: string;
  upperSeq?: string;
  direction?: 'older';
  previews?: 'true';
};
export type MessageChangesQuery = {
  previews?: 'true';
  storeId: string;
  afterCursor: string;
  upperCursor: string;
  upperSeq?: string;
  afterSeq?: string;
  limit?: number;
};
export type MessageChangesPage = {
  storeId: string;
  sessionId: string;
  afterCursor: string;
  upperCursor: string;
  highWaterSeq: string;
  nextCursor: string;
  nextAfterSeq: string | null;
  messages: Array<{
    id: string;
    createdAt?: number;
    sessionId: string;
    runId: string | null;
    seq: string;
    status: 'complete' | 'incomplete';
    role: 'system' | 'user' | 'assistant' | 'tool';
    content: string;
    firstOutput?: 'content' | 'reasoning' | 'tool_calls';
    inlineReasoningBytes?: string;
    images?: Array<{
      name: string;
      reference: {
        id: string;
        storeId: string;
        sessionId: string;
        subjectId: string;
        scope: { kind: 'session'; id: string };
        hash: string;
        size: string;
        mediaType: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif';
      };
    }>;
    files?: Array<{
      name: string;
      uri: string;
      reference?: {
        id: string;
        storeId: string;
        sessionId: string;
        subjectId: string;
        scope: { kind: 'session'; id: string };
        hash: string;
        size: string;
        mediaType: string;
      };
    }>;
    humanInput?: {
      inputCommandId: string;
      publicCommandId?: string;
      duplicateOfMessageId?: string;
    };
    compression?: {
      id: string;
      trigger: 'manual' | 'automatic';
      status: 'running' | 'completed' | 'failed' | 'cancelled' | 'unpublished';
      reason?: string;
      accounting?: {
        basis: 'local-context-estimate-v1';
        beforeTokens: number;
        afterTokens: number;
      };
    };
    agentMessage?: {
      messageId: string;
      sourceSessionId: string;
      sourceExecutionId: string;
      name: string;
      contentComplete: boolean;
    };
    agentResult?: {
      sourceId: string;
      executionId: string;
      resultRevision: string;
      childSessionId: string;
      childRunId: string | null;
      parentRunId?: string;
      conversationTurnId?: string;
      name: string;
      outcome: 'succeeded' | 'failed' | 'cancelled' | 'outcome_unknown';
      contentComplete: boolean;
      completionBatch?: Array<{
        executionId: string;
        childSessionId: string;
        name: string;
        outcome: 'succeeded' | 'failed' | 'cancelled' | 'outcome_unknown';
      }>;
    };
    originMessage?: {
      storeId: string;
      sessionId: string;
      messageId: string;
      runId: string | null;
      completedReply?: true;
      turnTiming?: { startedAtMs: number; finishedAtMs: number };
    };
    contentFormat?: 'unsupported';
    deferredText?: { bytes: string; sha256: string };
    outputBody?: {
      kind: 'model_output';
      executionId: string;
      complete: boolean;
      contentBytes: string;
      reasoningBytes: string;
      toolCallCount: number;
      readAvailability?: 'unsupported';
    };
    toolCalls?: Array<{ id: string; name: string; arguments: string }>;
    toolCallId?: string;
    sourceIds?: Array<string>;
    originCommandId?: string;
    contextSelectionId?: string;
    inputKind?: 'input.steer' | 'input.follow_up' | 'result.include' | 'interaction.answer';
  }>;
  removedIds: Array<string>;
};
export type ConversationWindowQuery = {
  storeId: string;
  contextSelectionId: string;
  upperSeq?: string;
  beforeSeq?: string;
  anchor?: 'turn';
  limit?: number;
  childDispatchId?: string;
  parentSessionId?: string;
};
type ConversationWindow___schema0 = string;
type ConversationWindow___schema1 = string;
type ConversationWindow___schema2 = {
  id: ConversationWindow___schema0;
  createdAt?: number;
  sessionId: ConversationWindow___schema0;
  runId: ConversationWindow___schema0 | null;
  seq: ConversationWindow___schema1;
  status: 'complete' | 'incomplete';
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  firstOutput?: 'content' | 'reasoning' | 'tool_calls';
  inlineReasoningBytes?: ConversationWindow___schema1;
  images?: Array<{
    name: string;
    reference: {
      id: ConversationWindow___schema0;
      storeId: ConversationWindow___schema0;
      sessionId: ConversationWindow___schema0;
      subjectId: string;
      scope: { kind: 'session'; id: ConversationWindow___schema0 };
      hash: string;
      size: ConversationWindow___schema1;
      mediaType: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif';
    };
  }>;
  files?: Array<ConversationWindow___schema3>;
  humanInput?: {
    inputCommandId: ConversationWindow___schema0;
    publicCommandId?: ConversationWindow___schema0;
    duplicateOfMessageId?: ConversationWindow___schema0;
  };
  compression?: {
    id: ConversationWindow___schema0;
    trigger: 'manual' | 'automatic';
    status: 'running' | 'completed' | 'failed' | 'cancelled' | 'unpublished';
    reason?: string;
    accounting?: {
      basis: 'local-context-estimate-v1';
      beforeTokens: ConversationWindow___schema4;
      afterTokens: ConversationWindow___schema4;
    };
  };
  agentMessage?: {
    messageId: ConversationWindow___schema0;
    sourceSessionId: ConversationWindow___schema0;
    sourceExecutionId: ConversationWindow___schema0;
    name: string;
    contentComplete: boolean;
  };
  agentResult?: {
    sourceId: ConversationWindow___schema0;
    executionId: ConversationWindow___schema0;
    resultRevision: ConversationWindow___schema1;
    childSessionId: ConversationWindow___schema0;
    childRunId: ConversationWindow___schema0 | null;
    parentRunId?: ConversationWindow___schema0;
    conversationTurnId?: ConversationWindow___schema0;
    name: string;
    outcome: 'succeeded' | 'failed' | 'cancelled' | 'outcome_unknown';
    contentComplete: boolean;
    completionBatch?: Array<{
      executionId: ConversationWindow___schema0;
      childSessionId: ConversationWindow___schema0;
      name: string;
      outcome: 'succeeded' | 'failed' | 'cancelled' | 'outcome_unknown';
    }>;
  };
  originMessage?: {
    storeId: ConversationWindow___schema0;
    sessionId: ConversationWindow___schema0;
    messageId: ConversationWindow___schema0;
    runId: ConversationWindow___schema0 | null;
    completedReply?: true;
    turnTiming?: { startedAtMs: number; finishedAtMs: number };
  };
  contentFormat?: 'unsupported';
  deferredText?: { bytes: ConversationWindow___schema1; sha256: string };
  outputBody?: {
    kind: 'model_output';
    executionId: ConversationWindow___schema0;
    complete: boolean;
    contentBytes: ConversationWindow___schema1;
    reasoningBytes: ConversationWindow___schema1;
    toolCallCount: number;
    readAvailability?: 'unsupported';
  };
  toolCalls?: Array<{ id: ConversationWindow___schema0; name: string; arguments: string }>;
  toolCallId?: string;
  sourceIds?: Array<string>;
  originCommandId?: ConversationWindow___schema0;
  contextSelectionId?: ConversationWindow___schema0;
  inputKind?: 'input.steer' | 'input.follow_up' | 'result.include' | 'interaction.answer';
};
type ConversationWindow___schema3 = {
  name: string;
  uri: string;
  reference?: {
    id: string;
    storeId: ConversationWindow___schema0;
    sessionId: ConversationWindow___schema0;
    subjectId: string;
    scope: { kind: 'session'; id: ConversationWindow___schema0 };
    hash: string;
    size: ConversationWindow___schema1;
    mediaType: string;
  };
};
type ConversationWindow___schema4 = number;
type ConversationWindow___schema5 =
  | string
  | number
  | boolean
  | null
  | Array<ConversationWindow___schema5>
  | { [key: string]: ConversationWindow___schema5 };
type ConversationWindow___schema6 = {
  id: ConversationWindow___schema0;
  authorization?: {
    dispatched: boolean;
    policy?: {
      evidenceId: ConversationWindow___schema0;
      reason: 'reused_approval' | 'parent_review' | 'timeout_continue';
      sourceExecutionId?: ConversationWindow___schema0;
      checkExecutionId?: ConversationWindow___schema0;
      requestedScope?: ConversationWindow___schema7;
      effectiveScope?: ConversationWindow___schema7;
    };
    check?: {
      executionId: ConversationWindow___schema0;
      status: ConversationWindow___schema8;
      decision: 'approve_once' | 'reject' | 'ask_user' | 'unavailable';
      reason: string;
      requireApproval: boolean;
    };
    human?: {
      interactionId: ConversationWindow___schema0;
      state: 'pending' | 'answered' | 'cancelled';
      revision: ConversationWindow___schema1;
      acceptedDecisionRevision: ConversationWindow___schema1 | null;
      accepted: boolean;
      decision: ('approve' | 'deny') | null;
      optionId?: ConversationWindow___schema0;
      optionKind?: 'once' | 'scope';
      presentation?: { label: string; details: Array<string> };
    };
  };
  originStoreId?: ConversationWindow___schema0;
  rootWorkCommandId?: ConversationWindow___schema0;
  rootWorkSeq?: ConversationWindow___schema1;
  modelRetry?: {
    previousExecutionId: ConversationWindow___schema0;
    attempt: number;
    maxAttempts: number | null;
    reason: 'provider_unavailable' | 'connection_failed' | 'stream_incomplete';
  };
  childSessionId?: ConversationWindow___schema0 | null;
  parentExecutionId?: ConversationWindow___schema0 | null;
  cancelWithParent?: boolean;
  toolCallId?: string;
  toolInput?: ConversationWindow___schema5;
  sessionId: ConversationWindow___schema0;
  runId: ConversationWindow___schema0 | null;
  kind: 'model' | 'tool' | 'job';
  definitionId: string;
  definitionVersion: string;
  status: ConversationWindow___schema8;
  result: ConversationWindow___schema5;
  resultRevision: ConversationWindow___schema1;
  cancelRequestedAt: number | null;
  delivery?: ('pending' | 'consumed' | 'suppressed') | null;
  deliveryReason?: string | null;
};
type ConversationWindow___schema7 = {
  filesystem: 'workspace_write' | 'full_access';
  network: 'none' | 'internet';
};
type ConversationWindow___schema8 =
  | 'planned'
  | 'dispatching'
  | 'running'
  | 'succeeded'
  | 'failed'
  | 'cancelled'
  | 'outcome_unknown';
type ConversationWindow___schema9 = {
  turnRunId: ConversationWindow___schema0;
  sessionId: ConversationWindow___schema0;
  runId: ConversationWindow___schema0;
  child?: { carrierExecutionId: ConversationWindow___schema0; name: string };
  items: Array<ConversationWindow___schema10>;
  nextCursor?: string;
};
type ConversationWindow___schema10 = {
  storeId: ConversationWindow___schema11;
  sessionId: ConversationWindow___schema11;
  fileId: string;
  locator:
    | { kind: 'delivery'; key: ConversationWindow___schema12 }
    | { kind: 'legacy-operation'; executionId: ConversationWindow___schema11 }
    | { kind: 'legacy-inherited'; key: ConversationWindow___schema12 };
  ownerRunId: ConversationWindow___schema11;
  name: string;
  mediaType: string;
  size: string;
  publishedAt: string | '';
  pathKey?: ConversationWindow___schema13;
  contentHash?: ConversationWindow___schema13;
};
type ConversationWindow___schema11 = string;
type ConversationWindow___schema12 = string;
type ConversationWindow___schema13 = string;
export type ConversationWindow = {
  storeId: ConversationWindow___schema0;
  session: {
    id: ConversationWindow___schema0;
    workspaceId: ConversationWindow___schema0;
    parentSessionId: ConversationWindow___schema0 | null;
    rootSessionId?: ConversationWindow___schema0;
    title: string;
    controlRevision: ConversationWindow___schema1;
    contextSelectionId: ConversationWindow___schema0;
    nextSeq: ConversationWindow___schema1;
    deletedAt: number | null;
    historyPurgedAt?: number;
  };
  snapshotCursor: ConversationWindow___schema1;
  highWaterSeq: ConversationWindow___schema1;
  nextBeforeSeq: ConversationWindow___schema1 | null;
  messages: Array<ConversationWindow___schema2>;
  openingInputs?: Array<ConversationWindow___schema2>;
  runs: Array<{
    id: ConversationWindow___schema0;
    sessionId: ConversationWindow___schema0;
    originCommandId: ConversationWindow___schema0;
    originStoreId: ConversationWindow___schema0;
    compressionReset?: true;
    transcriptExcluded?: true;
    carrierExecutionId?: ConversationWindow___schema0;
    agentContinuationOf?: ConversationWindow___schema0;
    conversationTurnId?: ConversationWindow___schema0;
    rootWorkCommandId?: ConversationWindow___schema0;
    rootWorkSeq?: ConversationWindow___schema1;
    status:
      | 'running'
      | 'waiting_interaction'
      | 'waiting_execution'
      | 'cancelling'
      | 'completed'
      | 'failed'
      | 'cancelled'
      | 'interrupted';
    isActive: boolean;
    configuration?: ConversationWindow___schema5;
    createdAt: number;
    finishedAt: number | null;
    reason: string | null;
  }>;
  models: Array<ConversationWindow___schema6>;
  reviews: Array<{
    id: ConversationWindow___schema0;
    originStoreId: ConversationWindow___schema0;
    sessionId: ConversationWindow___schema0;
    runId: ConversationWindow___schema0 | null;
    executionId: ConversationWindow___schema0;
    attempt: number;
    presentationSessionId: ConversationWindow___schema0;
    ancestry: Array<ConversationWindow___schema0>;
    kind: 'approval' | 'question' | 'plan_review';
    definitionId: string;
    definitionVersion: string;
    inputDigest: string;
    policyRevision: string;
    requiredRefs: Array<{
      extensionId: string;
      definitionVersion: string;
      requirementId: string;
      revision: ConversationWindow___schema1;
      phase: 'dispatch' | 'completion' | 'both';
      sessionId: ConversationWindow___schema0;
      runId: ConversationWindow___schema0;
      executionId?: ConversationWindow___schema0;
      attempt?: number;
      recordKey: string;
    }>;
    request: ConversationWindow___schema5;
    answer:
      | (
          | (
              | { kind: 'approval'; decision: 'approve'; optionId: ConversationWindow___schema0 }
              | { kind: 'approval'; decision: 'deny' }
            )
          | { kind: 'question'; answers: ConversationWindow___schema5 }
          | {
              kind: 'plan_review';
              decision: 'approve' | 'deny' | 'revise';
              feedback?: string;
              asUserMessage?: true;
            }
        )
      | null;
    revision: ConversationWindow___schema1;
    acceptedDecisionRevision: ConversationWindow___schema1 | null;
    state: 'pending' | 'answered' | 'cancelled';
  }>;
  outputs?: Array<ConversationWindow___schema9>;
  tools: Array<{
    messageId: ConversationWindow___schema0;
    execution: ConversationWindow___schema6;
    deferred?: true;
  }>;
};
type SessionView___schema0 =
  | string
  | number
  | boolean
  | null
  | Array<SessionView___schema0>
  | { [key: string]: SessionView___schema0 };
export type SessionView = {
  session: {
    id: string;
    workspaceId: string;
    parentSessionId: string | null;
    rootSessionId?: string;
    title: string;
    controlRevision: string;
    contextSelectionId: string;
    nextSeq: string;
    deletedAt: number | null;
    historyPurgedAt?: number;
    ownerInstanceId?: string | null;
    ownerGeneration?: string;
  };
  forkOrigin?: { sourceSessionId: string; sourceUpperSeq: string };
  forkModel?: {
    modelId: string;
    reasoningEffort?: 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max' | 'ultar';
  };
  runs: Array<{
    id: string;
    sessionId: string;
    originCommandId: string;
    originStoreId: string;
    compressionReset?: true;
    transcriptExcluded?: true;
    carrierExecutionId?: string;
    agentContinuationOf?: string;
    conversationTurnId?: string;
    rootWorkCommandId?: string;
    rootWorkSeq?: string;
    status:
      | 'running'
      | 'waiting_interaction'
      | 'waiting_execution'
      | 'cancelling'
      | 'completed'
      | 'failed'
      | 'cancelled'
      | 'interrupted';
    isActive: boolean;
    configuration?: SessionView___schema0;
    createdAt: number;
    finishedAt: number | null;
    reason: string | null;
  }>;
  executions: Array<{
    id: string;
    authorization?: {
      dispatched: boolean;
      policy?: {
        evidenceId: string;
        reason: 'reused_approval' | 'parent_review' | 'timeout_continue';
        sourceExecutionId?: string;
        checkExecutionId?: string;
        requestedScope?: {
          filesystem: 'workspace_write' | 'full_access';
          network: 'none' | 'internet';
        };
        effectiveScope?: {
          filesystem: 'workspace_write' | 'full_access';
          network: 'none' | 'internet';
        };
      };
      check?: {
        executionId: string;
        status:
          | 'planned'
          | 'dispatching'
          | 'running'
          | 'succeeded'
          | 'failed'
          | 'cancelled'
          | 'outcome_unknown';
        decision: 'approve_once' | 'reject' | 'ask_user' | 'unavailable';
        reason: string;
        requireApproval: boolean;
      };
      human?: {
        interactionId: string;
        state: 'pending' | 'answered' | 'cancelled';
        revision: string;
        acceptedDecisionRevision: string | null;
        accepted: boolean;
        decision: ('approve' | 'deny') | null;
        optionId?: string;
        optionKind?: 'once' | 'scope';
        presentation?: { label: string; details: Array<string> };
      };
    };
    originStoreId?: string;
    rootWorkCommandId?: string;
    rootWorkSeq?: string;
    modelRetry?: {
      previousExecutionId: string;
      attempt: number;
      maxAttempts: number | null;
      reason: 'provider_unavailable' | 'connection_failed' | 'stream_incomplete';
    };
    childSessionId?: string | null;
    parentExecutionId?: string | null;
    cancelWithParent?: boolean;
    toolCallId?: string;
    toolInput?: SessionView___schema0;
    sessionId: string;
    runId: string | null;
    kind: 'model' | 'tool' | 'job';
    definitionId: string;
    definitionVersion: string;
    status:
      | 'planned'
      | 'dispatching'
      | 'running'
      | 'succeeded'
      | 'failed'
      | 'cancelled'
      | 'outcome_unknown';
    result: SessionView___schema0;
    resultRevision: string;
    cancelRequestedAt: number | null;
    delivery?: ('pending' | 'consumed' | 'suppressed') | null;
    deliveryReason?: string | null;
  }>;
  messages: Array<{
    id: string;
    createdAt?: number;
    sessionId: string;
    runId: string | null;
    seq: string;
    status: 'complete' | 'incomplete';
    role: 'system' | 'user' | 'assistant' | 'tool';
    content: string;
    firstOutput?: 'content' | 'reasoning' | 'tool_calls';
    inlineReasoningBytes?: string;
    images?: Array<{
      name: string;
      reference: {
        id: string;
        storeId: string;
        sessionId: string;
        subjectId: string;
        scope: { kind: 'session'; id: string };
        hash: string;
        size: string;
        mediaType: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif';
      };
    }>;
    files?: Array<{
      name: string;
      uri: string;
      reference?: {
        id: string;
        storeId: string;
        sessionId: string;
        subjectId: string;
        scope: { kind: 'session'; id: string };
        hash: string;
        size: string;
        mediaType: string;
      };
    }>;
    humanInput?: {
      inputCommandId: string;
      publicCommandId?: string;
      duplicateOfMessageId?: string;
    };
    compression?: {
      id: string;
      trigger: 'manual' | 'automatic';
      status: 'running' | 'completed' | 'failed' | 'cancelled' | 'unpublished';
      reason?: string;
      accounting?: {
        basis: 'local-context-estimate-v1';
        beforeTokens: number;
        afterTokens: number;
      };
    };
    agentMessage?: {
      messageId: string;
      sourceSessionId: string;
      sourceExecutionId: string;
      name: string;
      contentComplete: boolean;
    };
    agentResult?: {
      sourceId: string;
      executionId: string;
      resultRevision: string;
      childSessionId: string;
      childRunId: string | null;
      parentRunId?: string;
      conversationTurnId?: string;
      name: string;
      outcome: 'succeeded' | 'failed' | 'cancelled' | 'outcome_unknown';
      contentComplete: boolean;
      completionBatch?: Array<{
        executionId: string;
        childSessionId: string;
        name: string;
        outcome: 'succeeded' | 'failed' | 'cancelled' | 'outcome_unknown';
      }>;
    };
    originMessage?: {
      storeId: string;
      sessionId: string;
      messageId: string;
      runId: string | null;
      completedReply?: true;
      turnTiming?: { startedAtMs: number; finishedAtMs: number };
    };
    contentFormat?: 'unsupported';
    deferredText?: { bytes: string; sha256: string };
    outputBody?: {
      kind: 'model_output';
      executionId: string;
      complete: boolean;
      contentBytes: string;
      reasoningBytes: string;
      toolCallCount: number;
      readAvailability?: 'unsupported';
    };
    toolCalls?: Array<{ id: string; name: string; arguments: string }>;
    toolCallId?: string;
    sourceIds?: Array<string>;
    originCommandId?: string;
    contextSelectionId?: string;
    inputKind?: 'input.steer' | 'input.follow_up' | 'result.include' | 'interaction.answer';
  }>;
  snapshotCursor: string;
  storeId: string;
  compressionContextUsage?: {
    modelId: string;
    contextSelectionId: string;
    totalInputTokens: number;
    contextWindowTokens?: number;
  };
  compressionProgress?: {
    runId: string;
    originStoreId: string;
    phase: 'preparing' | 'summarizing' | 'validating';
    executionId?: string;
  };
};
type CommandRequest___schema0 =
  | string
  | number
  | boolean
  | null
  | Array<CommandRequest___schema0>
  | { [key: string]: CommandRequest___schema0 };
export type CommandRequest =
  | {
      kind: 'input.steer';
      queuedInputCommandId?: string;
      content: string;
      images?: Array<{
        name: string;
        reference: {
          id: string;
          storeId: string;
          sessionId: string;
          subjectId: string;
          scope: { kind: 'session'; id: string };
          hash: string;
          size: string;
          mediaType: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif';
        };
      }>;
      files?: Array<{
        name: string;
        uri: string;
        reference?: {
          id: string;
          storeId: string;
          sessionId: string;
          subjectId: string;
          scope: { kind: 'session'; id: string };
          hash: string;
          size: string;
          mediaType: string;
        };
      }>;
      targetRunId: string;
      contextSelectionId: string;
      modelId?: string;
      reasoningEffort?: 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max' | 'ultar';
      expectedStoreId: string;
      commandId: string;
    }
  | {
      kind: 'input.follow_up';
      content: string;
      images?: Array<{
        name: string;
        reference: {
          id: string;
          storeId: string;
          sessionId: string;
          subjectId: string;
          scope: { kind: 'session'; id: string };
          hash: string;
          size: string;
          mediaType: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif';
        };
      }>;
      files?: Array<{
        name: string;
        uri: string;
        reference?: {
          id: string;
          storeId: string;
          sessionId: string;
          subjectId: string;
          scope: { kind: 'session'; id: string };
          hash: string;
          size: string;
          mediaType: string;
        };
      }>;
      afterRunId: string | null;
      contextSelectionId: string;
      modelId?: string;
      reasoningEffort?: 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max' | 'ultar';
      selectedSkills?: Array<string>;
      extensionInputs?: Array<{
        extensionId: string;
        definitionVersion: string;
        input: CommandRequest___schema0;
      }>;
      expectedStoreId: string;
      commandId: string;
    }
  | {
      expectedStoreId: string;
      commandId: string;
      kind: 'run.start';
      content: string;
      images?: Array<{
        name: string;
        reference: {
          id: string;
          storeId: string;
          sessionId: string;
          subjectId: string;
          scope: { kind: 'session'; id: string };
          hash: string;
          size: string;
          mediaType: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif';
        };
      }>;
      files?: Array<{
        name: string;
        uri: string;
        reference?: {
          id: string;
          storeId: string;
          sessionId: string;
          subjectId: string;
          scope: { kind: 'session'; id: string };
          hash: string;
          size: string;
          mediaType: string;
        };
      }>;
      modelId?: string;
      reasoningEffort?: 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max' | 'ultar';
      selectedSkills?: Array<string>;
      extensionInputs?: Array<{
        extensionId: string;
        definitionVersion: string;
        input: CommandRequest___schema0;
      }>;
      edit?: {
        messageId: string;
        seq: string;
        expectedContextSelectionId: string;
        expectedHighWaterSeq: string;
      };
    }
  | { expectedStoreId: string; commandId: string; kind: 'command.cancel'; targetCommandId: string }
  | { expectedStoreId: string; commandId: string; kind: 'run.cancel'; runId: string }
  | { expectedStoreId: string; commandId: string; kind: 'execution.cancel'; executionId: string }
  | {
      expectedStoreId: string;
      commandId: string;
      kind: 'session.cancel';
      includeBackground: boolean;
    }
  | {
      expectedStoreId: string;
      commandId: string;
      kind: 'extension.invoke';
      extensionId: string;
      actionId: string;
      definitionVersion: string;
      input: CommandRequest___schema0;
    }
  | {
      kind: 'job.reconcile';
      expectedStoreId: string;
      commandId: string;
      executionId: string;
      expectedResultRevision: string;
    }
  | {
      kind: 'run.resume';
      expectedStoreId: string;
      commandId: string;
      runId: string;
      modelSelection?: {
        modelId: string;
        reasoningEffort?:
          | 'none'
          | 'minimal'
          | 'low'
          | 'medium'
          | 'high'
          | 'xhigh'
          | 'max'
          | 'ultar';
      };
    }
  | { kind: 'session.recover'; expectedStoreId: string; commandId: string; decision: 'interrupt' };
export type ResumeJobReportResponse = {
  id: string;
  sessionId: string;
  kind: 'job.report.resume';
  status: 'applied';
  receipt:
    | { reportCommandId: string; runId: string; outcome: 'report_resumed' }
    | { reportCommandId: string; runId: null; outcome: 'report_deferred'; reason: string }
    | { reportCommandId: string; runId: null; outcome: 'report_suppressed'; reason?: string };
  dispatchFailure?: { code: string; instanceId: string };
  originStoreId: string;
  subjectId?: string;
  requestDigest?: string;
  cancelRequestedAt: number | null;
};
export type ResumeRunResponse =
  | {
      id: string;
      sessionId: string;
      kind: 'run.resume';
      status: 'accepted';
      receipt: null;
      dispatchFailure?: { code: string; instanceId: string };
      originStoreId: string;
      subjectId?: string;
      requestDigest?: string;
      cancelRequestedAt: number | null;
    }
  | {
      id: string;
      sessionId: string;
      kind: 'run.resume';
      status: 'applied';
      receipt: {
        outcome: 'run_resumed';
        runId: string;
        originalCommandId: string;
        boundary: 'before_model_dispatch' | 'tool_calls' | 'completion';
      };
      dispatchFailure?: { code: string; instanceId: string };
      originStoreId: string;
      subjectId?: string;
      requestDigest?: string;
      cancelRequestedAt: number | null;
    };
export type RecoverSessionResponse = {
  id: string;
  sessionId: string;
  kind: 'session.recover';
  status: 'applied';
  receipt: {
    kind: 'session_interrupted';
    sessionId: string;
    storeId: string;
    interruptedRunIds: Array<string>;
    settledExecutionIds: Array<string>;
    unknownExecutionIds: Array<string>;
    cancelledExecutionIds: Array<string>;
    partialMessageIds: Array<string>;
    snapshotCursor: string;
  };
  dispatchFailure?: { code: string; instanceId: string };
  originStoreId: string;
  subjectId?: string;
  requestDigest?: string;
  cancelRequestedAt: number | null;
};
export type SessionReconciliation =
  | {
      storeId: string;
      sessionId: string;
      outcome: 'reconciled';
      commandId: string;
      report: {
        sessionId: string;
        storeId: string;
        interruptedRunIds: Array<string>;
        settledExecutionIds: Array<string>;
        unknownExecutionIds: Array<string>;
        cancelledExecutionIds: Array<string>;
        partialMessageIds: Array<string>;
        snapshotCursor: string;
      };
    }
  | { storeId: string; sessionId: string; outcome: 'owner_held'; commandId: null; report: null }
  | { storeId: string; sessionId: string; outcome: 'unchanged'; commandId: null; report: null };
type JobReconcileCommand___schema0 =
  | string
  | number
  | boolean
  | null
  | Array<JobReconcileCommand___schema0>
  | { [key: string]: JobReconcileCommand___schema0 };
export type JobReconcileCommand =
  | {
      id: string;
      sessionId: string;
      kind: 'job.reconcile';
      status: 'accepted';
      receipt: null;
      dispatchFailure?: { code: string; instanceId: string };
      originStoreId: string;
      subjectId?: string;
      requestDigest?: string;
      cancelRequestedAt: number | null;
    }
  | {
      id: string;
      sessionId: string;
      kind: 'job.reconcile';
      status: 'applied';
      receipt:
        | {
            executionId: string;
            resultRevision: string;
            evidence: JobReconcileCommand___schema0;
            reason: string | null;
            evidenceSource: 'adapter_reconcile';
            outcome: 'verified';
            supervision: 'ended';
            result: {
              outcome: 'succeeded' | 'failed' | 'cancelled';
              content: string;
              details?: JobReconcileCommand___schema0;
              artifactRefs?: Array<{
                id: string;
                storeId?: string;
                mediaType: string;
                size: string;
                scope?: { kind: 'session' | 'execution' | 'message'; id: string };
              }>;
              modelContent?: {
                kind: 'artifact';
                reference: {
                  id: string;
                  storeId?: string;
                  mediaType: string;
                  size: string;
                  scope?: { kind: 'session' | 'execution' | 'message'; id: string };
                };
                encoding: 'utf-8';
              };
            };
          }
        | {
            executionId: string;
            resultRevision: string;
            evidence: JobReconcileCommand___schema0;
            reason: string | null;
            evidenceSource: 'adapter_reconcile';
            outcome: 'unresolved';
            supervision: 'ended' | 'running' | 'unknown';
            result: JobReconcileCommand___schema0;
          };
      dispatchFailure?: { code: string; instanceId: string };
      originStoreId: string;
      subjectId?: string;
      requestDigest?: string;
      cancelRequestedAt: number | null;
    };
type PendingInputPage___schema0 =
  | string
  | number
  | boolean
  | null
  | Array<PendingInputPage___schema0>
  | { [key: string]: PendingInputPage___schema0 };
export type PendingInputPage = {
  commands: Array<{
    id: string;
    sessionId: string;
    kind: string;
    status: 'accepted' | 'applied' | 'rejected' | 'needs_review';
    receipt: PendingInputPage___schema0;
    dispatchFailure?: { code: string; instanceId: string };
    originStoreId: string;
    subjectId?: string;
    requestDigest?: string;
    cancelRequestedAt: number | null;
    seq: string;
    request:
      | {
          kind: 'input.steer';
          queuedInputCommandId?: string;
          content: string;
          images?: Array<{
            name: string;
            reference: {
              id: string;
              storeId: string;
              sessionId: string;
              subjectId: string;
              scope: { kind: 'session'; id: string };
              hash: string;
              size: string;
              mediaType: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif';
            };
          }>;
          files?: Array<{
            name: string;
            uri: string;
            reference?: {
              id: string;
              storeId: string;
              sessionId: string;
              subjectId: string;
              scope: { kind: 'session'; id: string };
              hash: string;
              size: string;
              mediaType: string;
            };
          }>;
          targetRunId: string;
          contextSelectionId: string;
          modelId?: string;
          reasoningEffort?:
            | 'none'
            | 'minimal'
            | 'low'
            | 'medium'
            | 'high'
            | 'xhigh'
            | 'max'
            | 'ultar';
        }
      | {
          kind: 'input.follow_up';
          content: string;
          images?: Array<{
            name: string;
            reference: {
              id: string;
              storeId: string;
              sessionId: string;
              subjectId: string;
              scope: { kind: 'session'; id: string };
              hash: string;
              size: string;
              mediaType: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif';
            };
          }>;
          files?: Array<{
            name: string;
            uri: string;
            reference?: {
              id: string;
              storeId: string;
              sessionId: string;
              subjectId: string;
              scope: { kind: 'session'; id: string };
              hash: string;
              size: string;
              mediaType: string;
            };
          }>;
          afterRunId: string | null;
          contextSelectionId: string;
          modelId?: string;
          reasoningEffort?:
            | 'none'
            | 'minimal'
            | 'low'
            | 'medium'
            | 'high'
            | 'xhigh'
            | 'max'
            | 'ultar';
          selectedSkills?: Array<string>;
          extensionInputs?: Array<{
            extensionId: string;
            definitionVersion: string;
            input: PendingInputPage___schema0;
          }>;
        }
      | {
          kind: 'result.include';
          expectedContextSelectionId: string;
          executionId: string;
          resultRevision: string;
          targetRunId: string | null;
        };
  }>;
  nextAfterSeq: string | null;
  snapshotCursor: string;
};
type PendingInputQueue___schema0 =
  | string
  | number
  | boolean
  | null
  | Array<PendingInputQueue___schema0>
  | { [key: string]: PendingInputQueue___schema0 };
export type PendingInputQueue = {
  commands: Array<{
    id: string;
    sessionId: string;
    kind: string;
    status: 'accepted' | 'applied' | 'rejected' | 'needs_review';
    receipt: PendingInputQueue___schema0;
    dispatchFailure?: { code: string; instanceId: string };
    originStoreId: string;
    subjectId?: string;
    requestDigest?: string;
    cancelRequestedAt: number | null;
    seq: string;
    request:
      | {
          kind: 'input.steer';
          queuedInputCommandId?: string;
          content: string;
          images?: Array<{
            name: string;
            reference: {
              id: string;
              storeId: string;
              sessionId: string;
              subjectId: string;
              scope: { kind: 'session'; id: string };
              hash: string;
              size: string;
              mediaType: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif';
            };
          }>;
          files?: Array<{
            name: string;
            uri: string;
            reference?: {
              id: string;
              storeId: string;
              sessionId: string;
              subjectId: string;
              scope: { kind: 'session'; id: string };
              hash: string;
              size: string;
              mediaType: string;
            };
          }>;
          targetRunId: string;
          contextSelectionId: string;
          modelId?: string;
          reasoningEffort?:
            | 'none'
            | 'minimal'
            | 'low'
            | 'medium'
            | 'high'
            | 'xhigh'
            | 'max'
            | 'ultar';
        }
      | {
          kind: 'input.follow_up';
          content: string;
          images?: Array<{
            name: string;
            reference: {
              id: string;
              storeId: string;
              sessionId: string;
              subjectId: string;
              scope: { kind: 'session'; id: string };
              hash: string;
              size: string;
              mediaType: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif';
            };
          }>;
          files?: Array<{
            name: string;
            uri: string;
            reference?: {
              id: string;
              storeId: string;
              sessionId: string;
              subjectId: string;
              scope: { kind: 'session'; id: string };
              hash: string;
              size: string;
              mediaType: string;
            };
          }>;
          afterRunId: string | null;
          contextSelectionId: string;
          modelId?: string;
          reasoningEffort?:
            | 'none'
            | 'minimal'
            | 'low'
            | 'medium'
            | 'high'
            | 'xhigh'
            | 'max'
            | 'ultar';
          selectedSkills?: Array<string>;
          extensionInputs?: Array<{
            extensionId: string;
            definitionVersion: string;
            input: PendingInputQueue___schema0;
          }>;
        }
      | {
          kind: 'result.include';
          expectedContextSelectionId: string;
          executionId: string;
          resultRevision: string;
          targetRunId: string | null;
        };
  }>;
  orders: Array<string>;
  nextAfterOrder: string | null;
  revision: string;
  snapshotCursor: string;
};
export type BeginSessionExportQuery = { storeId: string };
export type SessionExportPageQuery = {
  storeId: string;
  manifest: {
    version: 1;
    storeId: string;
    rootSessionId: string;
    readInstanceId: string;
    snapshotCursor: string;
    dataVersion: string;
    sections: Array<{
      section:
        | 'sessions'
        | 'commands'
        | 'runs'
        | 'messages'
        | 'message_parts'
        | 'executions'
        | 'execution_output'
        | 'interactions'
        | 'context_snapshots'
        | 'extension_records'
        | 'artifact_refs';
      highWaterSeq: string;
      count: string;
    }>;
    excluded: Array<string>;
    contentMedia: 'sqlite-records-and-original-scope-artifact-references';
  };
  section:
    | 'sessions'
    | 'commands'
    | 'runs'
    | 'messages'
    | 'message_parts'
    | 'executions'
    | 'execution_output'
    | 'interactions'
    | 'context_snapshots'
    | 'extension_records'
    | 'artifact_refs';
  afterSeq?: string;
  limit?: number;
  byteLimit?: number;
};
export type SessionExportTextQuery = {
  storeId: string;
  manifest: {
    version: 1;
    storeId: string;
    rootSessionId: string;
    readInstanceId: string;
    snapshotCursor: string;
    dataVersion: string;
    sections: Array<{
      section:
        | 'sessions'
        | 'commands'
        | 'runs'
        | 'messages'
        | 'message_parts'
        | 'executions'
        | 'execution_output'
        | 'interactions'
        | 'context_snapshots'
        | 'extension_records'
        | 'artifact_refs';
      highWaterSeq: string;
      count: string;
    }>;
    excluded: Array<string>;
    contentMedia: 'sqlite-records-and-original-scope-artifact-references';
  };
  section:
    | 'sessions'
    | 'commands'
    | 'runs'
    | 'messages'
    | 'message_parts'
    | 'executions'
    | 'execution_output'
    | 'interactions'
    | 'context_snapshots'
    | 'extension_records'
    | 'artifact_refs';
  seq: string;
  field: string;
  afterByte?: string;
  limitBytes?: number;
};
export type VerifySessionExportQuery = {
  storeId: string;
  manifest: {
    version: 1;
    storeId: string;
    rootSessionId: string;
    readInstanceId: string;
    snapshotCursor: string;
    dataVersion: string;
    sections: Array<{
      section:
        | 'sessions'
        | 'commands'
        | 'runs'
        | 'messages'
        | 'message_parts'
        | 'executions'
        | 'execution_output'
        | 'interactions'
        | 'context_snapshots'
        | 'extension_records'
        | 'artifact_refs';
      highWaterSeq: string;
      count: string;
    }>;
    excluded: Array<string>;
    contentMedia: 'sqlite-records-and-original-scope-artifact-references';
  };
};
export type BrowserBeginSessionExportQuery = Record<string, never>;
export type BrowserSessionExportPageQuery = {
  manifest: {
    version: 1;
    storeId: string;
    rootSessionId: string;
    readInstanceId: string;
    snapshotCursor: string;
    dataVersion: string;
    sections: Array<{
      section:
        | 'sessions'
        | 'commands'
        | 'runs'
        | 'messages'
        | 'message_parts'
        | 'executions'
        | 'execution_output'
        | 'interactions'
        | 'context_snapshots'
        | 'extension_records'
        | 'artifact_refs';
      highWaterSeq: string;
      count: string;
    }>;
    excluded: Array<string>;
    contentMedia: 'sqlite-records-and-original-scope-artifact-references';
  };
  section:
    | 'sessions'
    | 'commands'
    | 'runs'
    | 'messages'
    | 'message_parts'
    | 'executions'
    | 'execution_output'
    | 'interactions'
    | 'context_snapshots'
    | 'extension_records'
    | 'artifact_refs';
  afterSeq?: string;
  limit?: number;
  byteLimit?: number;
};
export type BrowserSessionExportTextQuery = {
  manifest: {
    version: 1;
    storeId: string;
    rootSessionId: string;
    readInstanceId: string;
    snapshotCursor: string;
    dataVersion: string;
    sections: Array<{
      section:
        | 'sessions'
        | 'commands'
        | 'runs'
        | 'messages'
        | 'message_parts'
        | 'executions'
        | 'execution_output'
        | 'interactions'
        | 'context_snapshots'
        | 'extension_records'
        | 'artifact_refs';
      highWaterSeq: string;
      count: string;
    }>;
    excluded: Array<string>;
    contentMedia: 'sqlite-records-and-original-scope-artifact-references';
  };
  section:
    | 'sessions'
    | 'commands'
    | 'runs'
    | 'messages'
    | 'message_parts'
    | 'executions'
    | 'execution_output'
    | 'interactions'
    | 'context_snapshots'
    | 'extension_records'
    | 'artifact_refs';
  seq: string;
  field: string;
  afterByte?: string;
  limitBytes?: number;
};
export type BrowserVerifySessionExportQuery = {
  manifest: {
    version: 1;
    storeId: string;
    rootSessionId: string;
    readInstanceId: string;
    snapshotCursor: string;
    dataVersion: string;
    sections: Array<{
      section:
        | 'sessions'
        | 'commands'
        | 'runs'
        | 'messages'
        | 'message_parts'
        | 'executions'
        | 'execution_output'
        | 'interactions'
        | 'context_snapshots'
        | 'extension_records'
        | 'artifact_refs';
      highWaterSeq: string;
      count: string;
    }>;
    excluded: Array<string>;
    contentMedia: 'sqlite-records-and-original-scope-artifact-references';
  };
};
export type SessionExportManifest = {
  version: 1;
  storeId: string;
  rootSessionId: string;
  readInstanceId: string;
  snapshotCursor: string;
  dataVersion: string;
  sections: Array<{
    section:
      | 'sessions'
      | 'commands'
      | 'runs'
      | 'messages'
      | 'message_parts'
      | 'executions'
      | 'execution_output'
      | 'interactions'
      | 'context_snapshots'
      | 'extension_records'
      | 'artifact_refs';
    highWaterSeq: string;
    count: string;
  }>;
  excluded: Array<string>;
  contentMedia: 'sqlite-records-and-original-scope-artifact-references';
};
type SessionExportPage___schema0 =
  | string
  | number
  | boolean
  | null
  | Array<SessionExportPage___schema0>
  | { [key: string]: SessionExportPage___schema0 };
export type SessionExportPage = {
  storeId: string;
  rootSessionId: string;
  section:
    | 'sessions'
    | 'commands'
    | 'runs'
    | 'messages'
    | 'message_parts'
    | 'executions'
    | 'execution_output'
    | 'interactions'
    | 'context_snapshots'
    | 'extension_records'
    | 'artifact_refs';
  snapshotCursor: string;
  upperSeq: string;
  records: Array<{
    section:
      | 'sessions'
      | 'commands'
      | 'runs'
      | 'messages'
      | 'message_parts'
      | 'executions'
      | 'execution_output'
      | 'interactions'
      | 'context_snapshots'
      | 'extension_records'
      | 'artifact_refs';
    seq: string;
    sessionId: string;
    id: string;
    record: SessionExportPage___schema0;
  }>;
  nextAfterSeq: string | null;
};
export type SessionExportTextPage = {
  storeId: string;
  rootSessionId: string;
  section:
    | 'sessions'
    | 'commands'
    | 'runs'
    | 'messages'
    | 'message_parts'
    | 'executions'
    | 'execution_output'
    | 'interactions'
    | 'context_snapshots'
    | 'extension_records'
    | 'artifact_refs';
  seq: string;
  field: string;
  afterByte: string;
  byteLength: string;
  contentBase64: string;
  nextAfterByte: string | null;
};
export type SessionExportCompletion = {
  manifest: {
    version: 1;
    storeId: string;
    rootSessionId: string;
    readInstanceId: string;
    snapshotCursor: string;
    dataVersion: string;
    sections: Array<{
      section:
        | 'sessions'
        | 'commands'
        | 'runs'
        | 'messages'
        | 'message_parts'
        | 'executions'
        | 'execution_output'
        | 'interactions'
        | 'context_snapshots'
        | 'extension_records'
        | 'artifact_refs';
      highWaterSeq: string;
      count: string;
    }>;
    excluded: Array<string>;
    contentMedia: 'sqlite-records-and-original-scope-artifact-references';
  };
  verified: true;
  contentMedia: 'sqlite-records-and-original-scope-artifact-references';
};
export type WebSearchEvidence = {
  schema: 'kite.web-search';
  schemaVersion: 1;
  storeId: string;
  sessionId: string;
  executionId: string;
  revision: number;
  blocks: Array<{
    route: 'native' | 'provider';
    provider: string;
    callId: string;
    status: 'searching' | 'completed' | 'incomplete' | 'failed' | 'outcome_unknown';
    query?: string;
    sources: Array<{ url: string; title?: string; snippet?: string }>;
    citations: Array<{
      url: string;
      title?: string;
      anchor?: {
        executionId: string;
        blockIndex: number;
        textSha256: string;
        blockLengthUtf16: number;
        blockStartUtf16?: number;
        startUtf16: number;
        endUtf16: number;
      };
    }>;
    truncated: boolean;
    sourceScope?: 'response';
    errorCode?: string;
    usage?: {
      providerRequests?: number;
      searchModelInputTokens?: number;
      searchModelOutputTokens?: number;
      providerSearchCalls?: number;
    };
  }>;
};
export type WebSearchSettingsView = {
  storeId: string;
  readSet: {
    userEtag: string;
    workspaceEtag: string | null;
    explicitDigest: string;
    effectiveDigest: string;
  } | null;
  webSearch:
    | { mode: 'disabled' }
    | { mode: 'auto'; providerId?: string }
    | { mode: 'provider'; providerId: string };
  searchProviders: Array<
    | {
        id: string;
        name: string;
        connection:
          | { kind: 'provider'; providerAlias: string }
          | { kind: 'dedicated'; baseURL: string; credentialRef: string };
        adapter: 'perplexity-search' | 'deepseek-search';
        maxResults?: number;
      }
    | {
        id: string;
        name: string;
        connection:
          | { kind: 'provider'; providerAlias: string }
          | { kind: 'dedicated'; baseURL: string; credentialRef: string };
        adapter: 'openai-search';
        modelId: string;
      }
  >;
  derivedDeepSeek?: { status: 'configured' | 'unavailable' | 'ambiguous'; label?: string };
  eligibleConnections?: Array<{
    providerAlias: string;
    name: string;
    adapter: 'deepseek-search' | 'perplexity-search' | 'openai-search';
  }>;
  errors: Array<string>;
};
export type WebSearchSettingsRequest = {
  expectedStoreId: string;
  commandId: string;
  expectedReadSet: {
    userEtag: string;
    workspaceEtag: string | null;
    explicitDigest: string;
    effectiveDigest: string;
  };
  webSearch:
    | { mode: 'disabled' }
    | { mode: 'auto'; providerId?: string }
    | { mode: 'provider'; providerId: string };
  searchProviders: Array<
    | {
        id: string;
        name: string;
        connection:
          | { kind: 'provider'; providerAlias: string }
          | { kind: 'dedicated'; baseURL: string; credentialRef: string }
          | { kind: 'dedicated'; baseURL: string };
        adapter: 'perplexity-search' | 'deepseek-search';
        maxResults?: number;
      }
    | {
        id: string;
        name: string;
        connection:
          | { kind: 'provider'; providerAlias: string }
          | { kind: 'dedicated'; baseURL: string; credentialRef: string }
          | { kind: 'dedicated'; baseURL: string };
        adapter: 'openai-search';
        modelId: string;
      }
  >;
  credential?: { providerId: string; secret: string };
};
export type WebSearchTestRequest = {
  expectedStoreId: string;
  sessionId: string;
  commandId: string;
  expectedReadSet: {
    userEtag: string;
    workspaceEtag: string | null;
    explicitDigest: string;
    effectiveDigest: string;
  };
};
