import type {
  TrajectoryEvent,
  TrajectoryEvidenceOpen,
  TrajectoryEvidenceRef,
  TrajectoryPage,
  TrajectoryReadRequest,
  TrajectoryScope,
  TrajectorySnapshot,
} from '@kite-ai/trajectory';
import type { ContextTokenProjection, estimateContextBreakdown } from '../context-estimate';
import type {
  AdmitStartupWorktree,
  AdvanceStartupWorktree,
  CancelStartupWorktree,
  CommitStartupWorktree,
  ListStartupWorktrees,
  ReserveStartupWorktree,
  StartupWorktreeAttempt,
  StartupWorktreeScope,
} from './startup-worktree';
import type {
  ArtifactReference,
  ArtifactScope,
  ChangeEvent,
  ChildConfiguration,
  ChildRunActivation,
  CommandRecord,
  CommandRequest,
  ContextSelection,
  ExecutionOutputPage,
  ExecutionOutputRecord,
  ExecutionRecord,
  ExecutionStatus,
  ExtensionRecord,
  ExtensionRecordWrite,
  ForkNamespacePage,
  ForkNamespacePlan,
  ForkNamespaceReport,
  HostMutationKind,
  HostMutationRecord,
  InformationPermissionStamp,
  InputApplication,
  InteractionAnswer,
  InteractionKind,
  InteractionPage,
  InteractionRecord,
  Json,
  MessageContent,
  MessageRecord,
  ModelInputPage,
  OperationRef,
  OperationRequest,
  OwnerRef,
  PendingInputPage,
  PendingInputQueuePage,
  PendingJobResultPage,
  PendingRunIntake,
  RecoveryReport,
  RequirementEvaluation,
  RequirementRef,
  ResultContextSource,
  RunExecutionSafety,
  RunRecord,
  RunStatus,
  SelectedContextPage,
  SessionDirectoryPage,
  SessionExportCompletion,
  SessionExportManifest,
  SessionExportPage,
  SessionExportSection,
  SessionExportTextPage,
  SessionHistoryEntry,
  SessionLogPage,
  SessionRecord,
  SessionState,
  SessionStateExecution,
  SessionView,
  StoredModelInput,
  StoreMetadata,
  WorkspaceDirectoryPage,
  WorkspaceRecord,
  WorkspaceRemoval,
} from './types';

export interface WriteContext {
  expectedStoreId: string;
}
export interface TurnContextProjection extends ContextTokenProjection {
  /** Version of the current derived estimate. */
  accountingVersion?: number;
  storeId: string;
  sessionId: string;
  runId: string;
  modelId: string;
  modelInputExecutionId: string;
  contextSelectionId: string;
  highWaterSeq: string;
  snapshotCursor: string;
  breakdown?: ReturnType<typeof estimateContextBreakdown>;
  modelBindingDigest?: string;
  contextWindowTokens?: number;
  usableInputTokens?: number;
  utilization?: number;
  /** Exact provider receipt in this active scope, independent of any forecast. */
  lastActualInput?: { executionId: string; inputTokens: number };
  /** Incompatible rebuilt context: totalInputTokens is the last actual receipt, not a future budget. */
  forecastUnavailable?: true;
}
export interface TurnContextEstimate extends TurnContextProjection {
  cumulativeUsage: import('../token-usage').RecordedTokenUsage;
  /** Present when a Fork projects a read-only original turn instead of its own saved turn. */
  origin?: {
    storeId: string;
    sessionId: string;
    runId: string;
    executionId: string;
    cutSeq: string;
  };
}

/** Private replay boundary written by the same transaction as the Run outcome. */
export interface PendingTurnContext {
  expectedStoreId: string;
  sessionId: string;
  subjectId: string;
  runId: string;
  executionId: string;
  contextSelectionId: string;
  initialSelection: boolean;
  highWaterSeq: string;
  snapshotCursor: string;
}
interface SelectedContextScope {
  expectedStoreId: string;
  sessionId: string;
  subjectId: string;
  selectionId: string;
}

export interface ContextObservationCut {
  revision: string;
  highWaterSeq: string;
  snapshotCursor: string;
}

export interface ForkContextSource {
  originStoreId: string;
  originSessionId: string;
  originRunId: string;
  contextSelectionId: string;
  upperSeq: string;
  cutSeq: string;
}
export interface OwnedWrite extends WriteContext {
  owner: OwnerRef;
}

/** Private continuation of one already dispatched Model, owned by the Store writer. */
export interface ModelPartialLane extends OwnedWrite {
  executionId: string;
  sessionId: string;
  runId: string;
}
export interface AcceptCommandInput extends WriteContext {
  commandId: string;
  sessionId: string;
  subjectId: string;
  request: CommandRequest;
  /** Private full-output observations; excluded from the public request digest. */
  reconciliationAdmission?: {
    expectedOwnerGeneration: string;
    toolHistoryProofs: import('./recovery-history').RecoveryToolHistoryProof[];
    stoppedModelProofs?: import('./recovery-history').StoppedModelProof[];
  };
}
/** Dispatch authority of a trusted Runtime hook, supplied outside the caller's request. */
export interface BeforeRunActionOrigin {
  commandId: string;
  owner: OwnerRef;
}
export type ApplyInputInput = OwnedWrite & { commandId: string } & (
    | {
        kind: 'steer';
        runId: string;
        modelConfiguration?: { expected: Json; resolved: Json };
      }
    | { kind: 'result_include'; runId: string }
    | { kind: 'follow_up'; configuration: Json; requirements?: RequirementRef[] }
  );
export interface PlanExecutionInput extends OwnedWrite {
  executionId: string;
  sessionId: string;
  runId: string | null;
  originCommandId: string;
  stepId: string;
  callId: string;
  kind: 'model' | 'tool' | 'job';
  parentExecutionId?: string;
  cancelWithParent?: boolean;
  definitionId: string;
  definitionVersion: string;
  input: Json;
  decisionSource: Json;
  /** Immutable non-secret facts for this Model request, or a verified body descriptor. */
  modelMetadata?: Json;
}
export interface PermissionControlRead {
  readonly kind: 'permission.mode' | 'workspace.trust' | 'session.execution_root';
  readonly scope: string;
  readonly revision: string;
}
export interface ShellReviewInput extends OwnedWrite {
  /** Only a trusted bounded MCP query can propose reusing successful evidence. */
  queryEvidence?: Json;
  queryReviewerDigest?: string;
  mcpEffectProof?: string;
  actionHistory?: boolean;
  decisionContext?: boolean;
  restoreEvidence?: boolean;
  queryObservation?: boolean;
  action?: import('../permissions/action-risk').ActionBinding;
  /** The original Job remains running while its first, stopped launch is reviewed. */
  recovery?: {
    proposal: import('../execution-runtime/diagnosis').RecoveryProposal;
    original: Json;
    startedReference?: Json;
  };
  lookupOnly?: boolean;
  executionId: string;
  attempt: number;
  revision: string;
  binding: string;
  inputDigest: string;
  controlReads?: readonly PermissionControlRead[];
  result?: {
    decision: 'approve_once' | 'reject' | 'failed';
    assessment?: Omit<import('../execution/shell-assessment').ShellAssessment, 'consent'>;
    reason: string;
    usage?: Json;
  };
}
export type ActionEffectCounts = {
  dispatched: number;
  succeeded: number;
  failed: number;
  unresolved: number;
  otherSessions: number;
};
export type ReviewSkill = {
  skillId: string;
  version: string;
  resource?: string;
  source: 'selected_skill_receipt' | 'verified_skill_source';
  guidance?: string;
  guidanceExcerpt?: { startLine: number; endLine: number };
};

export type ShellReviewRecord = {
  proposedBy?: 'root_agent' | 'child_agent';
  loadedSkills?: ReviewSkill[];
  issuing?: import('../execution/review-decision').IssuingRequest;
  taskEffects?: ActionEffectCounts;
  precedingEffects?: ActionEffectCounts;
  history?: import('../execution/review-history').ReviewHistoryItem[];
  /** A completed sibling write observed after the issuing Model, outside its history. */
  precedingFileCreation?: import('../execution/review-history').ReviewFileReceipt;
  /** Digests of bounded native static labels; raw page text never leaves the Store. */
  browserMarkerDigests?: string[];
  state: 'reserved' | 'pending' | 'approve_once' | 'reject' | 'ask_user' | 'failed';
  description?: string;
  recommendation?: string;
  reason?: string;
  context?: Json;
  earlierTurns?: Json[][];
};

export interface DispatchInput extends OwnedWrite {
  executionId: string;
  /** Captured by the trusted Host, not extension result or caller input. */
  readSet?: import('./types').DispatchReadSet;
  authorization: {
    executionConfirmation?: import('../execution-confirmation').ExecutionConfirmationProof;
    worktreeDecisionSeal?: import('../permissions/worktree-authorization').WorktreeDecisionSeal;
    grant?: import('../permission-grants').GrantUse;
    snapshot?: { namespace: string; version: string; data: Json };
    controlReads?: readonly PermissionControlRead[];
    checkExecutionId?: string;
    actionReviewBinding?: string;
    shellReviewBinding?: string;
    policyEvidenceId?: string;
    materialReviewed?: true;
    interactionId?: string;
    decisionRevision?: string;
    allowed: boolean;
    revision: string;
    definitionVersion: string;
    inputDigest: string;
  };
  requirements: RequirementEvaluation[];
  freshness: { checked: boolean; source: Json };
}
export interface FinishExecutionInput extends OwnedWrite {
  /** Close the race between the last stream poll and a tool-free Model publication. */
  yieldToSteer?: true;
  calibrationSample?: import('../context-calibration/estimate').CalibrationSample;
  executionId: string;
  status: Extract<ExecutionStatus, 'succeeded' | 'failed' | 'cancelled' | 'outcome_unknown'>;
  result: Json;
  message?: MessageContent;
  requirements?: RequirementEvaluation[];
  /** Core observed a cancellation before entering a new Tool adapter. */
  cancelledBeforeAdapter?: true;
}
export interface CancelCommandInput extends WriteContext {
  commandId: string;
  sessionId: string;
  targetCommandId: string;
  subjectId: string;
  /** Set by the authenticated Runtime control path. */
  userInitiated?: true;
}
export interface CancelWorkBase extends WriteContext {
  commandId: string;
  sessionId: string;
  subjectId: string;
  userInitiated?: true;
}
export type CancelWorkInput = CancelWorkBase &
  (
    | { kind: 'run.cancel'; runId: string }
    | { kind: 'execution.cancel'; executionId: string }
    | { kind: 'session.cancel'; includeBackground: boolean }
  );
export interface RecordScope {
  extensionId: string;
  sessionId: string;
}
export interface EnsureOperationInput extends OwnedWrite, RecordScope {
  /** Ordinary collaboration always registers a finite completion, even without idle wake authority. */
  collaborationCompletion?: true;
  resultDelivery?: 'caller';
  originCommandId: string;
  parentExecutionId: string;
  operationKey: string;
  request: OperationRequest;

  cancellation?: 'attached' | 'detached';
  childConfiguration?: ChildConfiguration;
  /** Trusted owner authorization; ordinary OperationOptions contain only intent. */
  afterTurnAuthorization?: import('./types').AfterTurnAuthorization;
  /** The host reads this executable record's immutable origin; payload origins are never trusted. */
  planRecordKey?: string;
}
export interface AcceptAgentInput extends OwnedWrite, RecordScope {
  commandId: string;
  originCommandId: string;
  parentExecutionId: string;
  ref: OperationRef;
  key: string;
  targetRunId: string;
  contextSelectionId: string;
  content: string;
}
export type InterruptAgentInput = Omit<AcceptAgentInput, 'key' | 'contextSelectionId' | 'content'>;
export interface EnsureAgentFollowUpInput extends EnsureOperationInput {
  previous: OperationRef;
  afterRunId: string;
  contextSelectionId: string;
}
export interface PlanActionInput extends OwnedWrite {
  parentExecutionId?: string;
  commandId: string;
  executionId: string;
  extensionId: string;
  definitionId: string;
  definitionVersion: string;
  input: Json;
  decisionSource: Json;
  predecessorExecutionId?: string;
  attempt?: number;
}

export interface AuthorizationCheckIdentity {
  id: string;
  version: string;
  modelId: string;
}
export interface EnsureAuthorizationCheckInput extends OwnedWrite {
  /** Negative deduplication only. Never used as permission or a dispatch key. */
  mcpRefusalScope?: string;
  targetExecutionId: string;
  policyRevision: string;
  request: Json;
  requestBody?: import('../model-body').ModelBodyReference;
  originCommandRequestBody?: import('../model-body').ModelBodyReference;
  rootWorkRequestBody?: import('../model-body').ModelBodyReference;
  targetInputBody?: import('../model-body').ModelBodyReference;
  targetSourceBody?: import('../model-body').ModelBodyReference;
  requireApproval?: boolean;
  checker: AuthorizationCheckIdentity;
  operationKey?: string;
  behavior: import('../tool-behavior').ToolBehaviorBinding;
  review?: import('../tool-behavior').ReviewPreparation | null;
  parentProof?: Json;
  stopOnTimeout?: true;
  timeout?: { startedAt: number; deadlineAt: number };
}
export interface ResolveAutoAuthorizationInput extends OwnedWrite {
  /** A generic checker fallback cannot discard a registered material contract to enable reuse. */
  reuseApproval?: false;
  targetExecutionId: string;
  decision: import('../extensions').PermissionDecision;
  checker: AuthorizationCheckIdentity;
  operationKey: string;
  behavior: import('../tool-behavior').ToolBehaviorBinding;
  review?: import('../tool-behavior').ReviewPreparation | null;
  parentProof?: Json;
  timedOutCheckId?: string;
}
export interface ExecutionEvidenceStoreInput {
  expectedStoreId: string;
  sessionId: string;
  runId: string;
  callerExecutionId: string;
  executionId?: string;
  cursor?: string;
  limit: number;
}
export interface AutoAuthorizationEvidence {
  policyEvidenceId: string;
  reason: 'reused_approval' | 'parent_review' | 'timeout_continue';
  snapshot?: import('../extensions').PermissionDecision['snapshot'];
  materialReviewed?: true;
}
export interface AuthorizationCheckFact {
  execution: ExecutionRecord;
  commandId: string;
  input: Json;
  source: Json;
  created: boolean;
}
export interface ReadAuthorizationCheckInput extends WriteContext {
  targetExecutionId: string;
  checkExecutionId: string;
  policyRevision: string;
  request: Json;
  requestBody?: import('../model-body').ModelBodyReference;
  requireApproval?: boolean;
  checker: AuthorizationCheckIdentity;
}
export interface AuthorizationCheckResult {
  handoffReason?: string;
  decision: 'approve_once' | 'reject' | 'ask_user' | 'unavailable';
  reason: string;
  checkExecutionId: string;
  materialReviewed?: true;
}
export interface PrepareAuthorizationCheckInput extends OwnedWrite {
  executionId: string;
  input: Json;
  modelMetadata?: Json;
}
export interface DispatchAuthorizationCheckInput extends OwnedWrite {
  readSessionReviewer?: boolean;
  executionId: string;
  controlReads?: readonly PermissionControlRead[];
}
export interface PersistAuthorizationCheckPartialInput extends OwnedWrite {
  /** Sanitized approval-model attempt audit, not authorization evidence. */
  reviewAttempts?: Json;
  executionId: string;
  content: string;
  reasoning?: string;
  firstOutput?: 'reasoning' | 'content';
  usage?: Json;
  modelOutput?: import('../model-output').ModelOutputReference;
}

export type ConversationMessageOrigin = { id: string } & (
  | { unsupported: true }
  | {
      storeId: string;
      message: Pick<MessageRecord, 'id' | 'sessionId' | 'runId' | 'createdAt' | 'compression'>;
      completedReply?: true;
      turnTiming?: { startedAtMs: number; finishedAtMs: number };
    }
);

/** Host/adapter boundary. Ordinary extensions never receive this port. */
/** Per-desktop-profile conversation readers on separate read-only connections. */
export interface ConversationReadLanes {
  forSession(sessionId: string): Promise<Store>;
  readConversationWindow: Store['readConversationWindow'];
  children(): Promise<Store>;
  readChildExecution?: Store['listBackgroundExecutions'];
  events(): Promise<Store>;
  modelHistory(sessionId: string): Promise<Store>;
  estimates(): Promise<Store>;
  close(): Promise<void>;
}

/** Facts needed by the permission gate; no intent, output, or model configuration. */
export type ExecutionAdmission = Pick<
  ExecutionRecord,
  | 'id'
  | 'attempt'
  | 'callId'
  | 'kind'
  | 'definitionId'
  | 'definitionVersion'
  | 'sessionId'
  | 'runId'
  | 'originStoreId'
  | 'originCommandId'
  | 'rootWorkCommandId'
  | 'rootWorkSeq'
  | 'interactionBinding'
  | 'parentExecutionId'
  | 'cancelWithParent'
> & { parentHasInteraction: boolean };

export interface Store {
  readControlEvents(input: { after: string; limit: number }): Promise<{
    metadata: StoreMetadata;
    events: { type: string }[];
  }>;
  readCancellationRequests(input: {
    commands: string[];
    executions: string[];
    steerableRuns?: string[];
  }): Promise<{
    commands: string[];
    executions: string[];
    steeredRuns?: string[];
  }>;
  readRunRequirements(id: string): Promise<RequirementRef[] | null>;
  readExecutionAdmission(id: string): Promise<ExecutionAdmission | null>;
  readHumanWorkState(
    input: import('./human-work-control').HumanWorkScope,
  ): Promise<import('./human-work-control').HumanWorkState>;
  readHumanWorkEligibility(
    input: import('./human-work-control').ReadHumanWorkEligibility,
  ): Promise<import('./human-work-control').HumanWorkEligibility & { cursor: string }>;
  refreshApproval(
    input: import('../execution/authorization-refresh').RefreshApprovalInput,
  ): Promise<InteractionRecord>;
  applyAgentCommand(
    input: import('./agent-collaboration').ApplyAgentCommandInput,
  ): Promise<import('./agent-collaboration').CollaborationCommandResult>;
  listStableAgents(
    input: import('./agent-collaboration').ListStableAgentsInput,
  ): Promise<import('./agent-collaboration').StableAgentPage>;
  readAgentTargets(
    input: import('./agent-collaboration').ReadAgentTargetsInput,
  ): Promise<{ agentId: string; seq: string }[]>;
  listAgentEvents(
    input: import('./agent-collaboration').ListAgentEventsInput,
  ): Promise<import('./agent-collaboration').AgentEventPage>;
  readForkNamespacePage(
    input: Omit<Parameters<Store['forkSession']>[0], 'namespacePlan'> & {
      afterSeq?: string;
      expectedSnapshotCursor?: string;
      expectedDataVersion?: string;
    },
  ): Promise<ForkNamespacePage>;

  readSessionExportText(
    input: WriteContext & {
      sessionId: string;
      subjectId: string;
      manifest: SessionExportManifest;
      section: SessionExportSection;
      seq: string;
      field: string;
      afterByte?: string;
      limitBytes?: number;
    },
  ): Promise<SessionExportTextPage>;

  beginSessionExport(
    input: WriteContext & { sessionId: string; subjectId: string },
  ): Promise<SessionExportManifest>;
  readSessionExportPage(
    input: WriteContext & {
      sessionId: string;
      subjectId: string;
      manifest: SessionExportManifest;
      section: SessionExportSection;
      afterSeq?: string;
      limit?: number;
      byteLimit?: number;
    },
  ): Promise<SessionExportPage>;
  verifySessionExport(
    input: WriteContext & { sessionId: string; subjectId: string; manifest: SessionExportManifest },
  ): Promise<SessionExportCompletion>;

  verifyJobReportRecovery(
    input: WriteContext & {
      sessionId: string;
      reportCommandId: string;
      recovery: { commandId: string; subjectId: string; expectedConfiguration: Json };
    },
  ): Promise<void>;
  readRunResumeExecutionPage(
    input: import('./types').RunResumeExecutionPageInput,
  ): Promise<import('./types').RunResumeExecutionPage>;
  verifyRunResume(
    input: import('./types').RunResumeInput,
  ): Promise<import('./types').RunResumeState>;
  beginRunResume(
    input: import('./types').RunResumeInput & {
      instanceId: string;
      checkpoint: import('./types').RunResumeCheckpoint;
    },
  ): Promise<{
    command: CommandRecord;
    lease: import('./types').RunResumeLease | null;
    state: import('./types').RunResumeState;
    started: false;
  }>;
  commitRunResume(input: {
    expectedStoreId: string;
    lease: import('./types').RunResumeLease;
    expectedConfiguration: Json;
    childConfigurations?: { executionId: string; configuration: Json }[];
    checkpoint: import('./types').RunResumeCheckpoint;
  }): Promise<{
    command: CommandRecord;
    owner: OwnerRef;
    run: RunRecord;
    originalCommand: CommandRecord;
    executions: ExecutionRecord[];
    checkpoint: import('./types').RunResumeCheckpoint;
    started: true;
  }>;
  releaseRunResumeLease(lease: import('./types').RunResumeLease): Promise<void>;
  retireUnsentModelForContextRefresh(
    input: OwnedWrite & {
      resumeCommandId: string;
      runId: string;
      executionId: string;
      expectedConfiguration: Json;
      expectedInput: Json;
      expectedDecisionSource: Json;
    },
  ): Promise<'retired' | 'steered'>;
  beginRunRequirementsInitialization(input: OwnedWrite & { runId: string }): Promise<RunRecord>;
  sealJobRecoveryManifest(
    input: OwnedWrite & { executionId: string; manifest: Json },
  ): Promise<ExecutionRecord>;
  getJobReconciliationReceipt(
    input: import('./types').JobReconciliationInput,
  ): Promise<CommandRecord | null>;
  beginJobReconciliation(
    input: import('./types').JobReconciliationInput & { instanceId: string },
  ): Promise<{
    command: CommandRecord;
    lease: import('./types').JobRecoveryLease | null;
    execution: ExecutionRecord;
  }>;
  markJobReconciliationDispatch(
    input: WriteContext & {
      lease: import('./types').JobRecoveryLease;
      authorization: import('./types').AfterTurnAuthorization;
      expectedRecoveryManifest: Json;
    },
  ): Promise<CommandRecord>;
  finishJobReconciliation(
    input: WriteContext & {
      lease: import('./types').JobRecoveryLease;
      authorization: import('./types').AfterTurnAuthorization;
      receipt: import('./types').JobReconciliationReceipt;
    },
  ): Promise<CommandRecord>;
  releaseJobRecoveryLease(lease: import('./types').JobRecoveryLease): Promise<void>;

  applyJobReport(
    input: OwnedWrite & {
      commandId: string;
      authorization: import('./types').AfterTurnAuthorization | null;
      activeOnly?: boolean;
      /** Complete confirmed questions proved to be present in this exact result body. */
      carriedMessageIds?: string[];
      recovery?: {
        commandId: string;
        subjectId: string;
        expectedConfiguration: Json;
      };
    },
  ): Promise<{ command: CommandRecord; run: RunRecord | null; started: boolean }>;
  listPendingJobReports(
    input: WriteContext & {
      sessionId: string;
      afterSeq?: string;
      upperSeq?: string;
      limit?: number;
    },
  ): Promise<{
    commands: CommandRecord[];
    upperSeq: string;
    highWaterSeq: string;
    nextAfterSeq: string | null;
  }>;

  readAgentMessageTarget(
    input: WriteContext & {
      sourceExecutionId: string;
      extensionId: string;
      subjectId: string;
      target: import('./types').OperationRef | 'parent';
      recipientDisplay?: true;
    },
  ): Promise<{
    sessionId: string;
    contextSelectionId: string;
    targetRunId: string | null;
    recipient?: { name: string; duplicateName: boolean };
  }>;
  queueAgentMessage(
    input: OwnedWrite & {
      stableTarget?: string;
      commandId: string;
      originCommandId: string;
      sourceExecutionId: string;
      extensionId: string;
      key: string;
      targetSessionId: string;
      targetCarrierExecutionId?: string;
      targetRunId?: string;
      contextSelectionId: string;
      body: ArtifactReference;
    },
  ): Promise<CommandRecord>;
  receiveAgentMessages(
    input: OwnedWrite & {
      runId?: string;
      messageIds: string[];
      /** Only trusted result mail may request conditional idle continuation. */
      resultOptions?: {
        authorization: import('./types').AfterTurnAuthorization | null;
        activeOnly?: boolean;
        carriedMessageIds?: string[];
        recovery?: {
          commandId: string;
          subjectId: string;
          expectedConfiguration: Json;
        };
      };
    },
  ): Promise<string[]>;
  getAgentMessage(
    input: WriteContext & {
      sessionId: string;
      subjectId: string;
      messageId: string;
      includeSender?: true;
    },
  ): Promise<import('./types').AgentMessage | null>;
  listAgentMessages(
    input: WriteContext & {
      sessionId: string;
      subjectId: string;
      runId?: string;
      pendingOnly?: boolean;
      confirmedOnly?: boolean;
      afterSeq?: string;
      upperSeq?: string;
      limit?: number;
    },
  ): Promise<import('./types').AgentMessagePage>;
  readHostControl(
    input: WriteContext & {
      subjectId: string;
      kind: 'permission.mode' | 'workspace.trust';
      scope: string;
    },
  ): Promise<import('./types').HostControlState>;
  getPermissionGrant(
    input: WriteContext & {
      executionId: string;
      offers: readonly import('../permission-grants').GrantOffer[];
    },
  ): Promise<import('../permission-grants').GrantUse | null>;
  listPermissionGrants(
    input: WriteContext & {
      subjectId: string;
      sessionId: string;
      afterSeq?: string;
      upperSeq?: string;
      limit?: number;
    },
  ): Promise<import('./types').PermissionGrantPage>;
  clearPermissionGrants(
    input: WriteContext & {
      subjectId: string;
      sessionId: string;
      commandId: string;
      ifRevision: string;
    },
  ): Promise<HostMutationRecord>;
  registerMutationIntent(
    input: OwnedWrite & { executionId: string; requirement: RequirementRef; descriptor: Json },
  ): Promise<void>;
  listMutationFacts(
    input: WriteContext & { requirement: RequirementRef; afterSeq?: string; limit?: number },
  ): Promise<import('./types').MutationFactPage>;
  commitMutationCheck(
    input: OwnedWrite & {
      requirement: RequirementRef;
      executionId: string;
      mutationExecutionId: string;
      headRevision: string;
      outcome: 'passed' | 'failed' | 'inconclusive' | 'superseded';
      evidence: Json;
    },
  ): Promise<void>;

  getModelOutputSnapshot(input: {
    expectedStoreId: string;
    sessionId: string;
    subjectId: string;
    executionId: string;
  }): Promise<import('./types').StoredModelOutput>;
  readModelOutputIndex(
    input: Parameters<Store['getModelOutputSnapshot']>[0] & {
      headId: string;
    },
  ): Promise<import('./types').ArtifactReference[] | null>;
  getModelInputSnapshot(
    input: WriteContext & { sessionId: string; executionId: string; subjectId: string },
  ): Promise<StoredModelInput>;
  listModelInputs(
    input: WriteContext & {
      sessionId: string;
      subjectId: string;
      afterSeq?: string;
      upperSeq?: string;
      limit?: number;
    },
  ): Promise<ModelInputPage>;
  getMetadata(signal?: AbortSignal): Promise<StoreMetadata>;
  readExecutionGroupSafety(
    input: WriteContext & {
      subjectId: string;
      sessionId: string;
      boundaryCommandId?: string;
      excludeExecutionId?: string;
    },
  ): Promise<import('./types').ExecutionGroupSafety>;
  readRunExecutionSafety(
    input: WriteContext & {
      subjectId: string;
      sessionId: string;
      runId: string;
      excludeExecutionId?: string;
    },
  ): Promise<RunExecutionSafety>;
  createWorkspace(
    input: WriteContext & { id: string; rootUri: string; name: string; reuseRoot?: true },
  ): Promise<WorkspaceRecord>;
  getWorkspace(id: string): Promise<WorkspaceRecord | null>;
  getSessionExecutionRoot(input: {
    sessionId: string;
    epoch?: string;
  }): Promise<import('./types').SessionExecutionRoot>;
  /** A removal asks only for the first overlapping location. */
  listSessionExecutionRoots(
    input: WriteContext & {
      target?: string;
      storageRemoval?: true;
      removalOwner?: { commandId: string; sessionId: string; revision: string; nextSeq: string };
      startupReservation?: { sessionId: string; targetUri: string };
    },
  ): Promise<{
    occupiedPath?: string;
    roots: import('./types').SessionExecutionRoot[];
    snapshotCursor: string;
  }>;
  getSessionExecutionRootPreparation(input: {
    sessionId: string;
    executionId: string;
  }): Promise<import('./types').SessionExecutionRootPreparation | null>;
  /** Host-verified candidate only. The successful Tool terminal transaction publishes it. */
  prepareSessionExecutionRoot(
    input: OwnedWrite & {
      sessionId: string;
      executionId: string;
      expectedEpoch: string;
      action: 'use' | 'exit' | 'create';
      source: { rootUri: string; identity: { dev: string; ino: string } };
      target: {
        rootUri: string;
        identity: { dev: string; ino: string };
        requestedPath?: string;
      };
    },
  ): Promise<import('./types').SessionExecutionRoot>;
  removeWorkspace(
    input: WriteContext & {
      workspaceId: string;
      commandId: string;
      subjectId: string;
    },
  ): Promise<WorkspaceRemoval>;
  getWorkspaceRemoval(
    input: WriteContext & {
      workspaceId: string;
      commandId: string;
      subjectId: string;
    },
  ): Promise<WorkspaceRemoval | null>;
  listBackgroundExecutions(input: {
    includeSourceTool?: boolean;
    projection?: 'children' | 'environment';
    expectedStoreId: string;
    subjectId: string;
    workspaceId?: string;
    rootSessionId?: string;
    executionId?: string;
    afterSeq?: string;
    upperSeq?: string;
    snapshotCursor?: string;
    limit?: number;
  }): Promise<import('./types').BackgroundExecutionPage>;
  listWorkspaceDirectory(input: {
    expectedStoreId: string;
    afterSeq?: string;
    upperSeq?: string;
    limit?: number;
  }): Promise<WorkspaceDirectoryPage>;
  listSessionDirectory(input: {
    expectedStoreId: string;
    subjectId: string;
    workspaceId?: string;
    order?: 'recent';
    sessionIds?: string;
    afterSeq?: string;
    upperSeq?: string;
    snapshotCursor?: string;
    limit?: number;
  }): Promise<SessionDirectoryPage>;
  listWorkspaces(options?: { limit?: number; afterId?: string }): Promise<WorkspaceRecord[]>;
  createSession(
    input: WriteContext & {
      commandId: string;
      sessionId: string;
      workspaceId: string;
      title: string;
      firstInputCommandId?: string;
      subjectId: string;
    },
    desktopShell?: import('./types').DesktopShellSelection,
  ): Promise<SessionRecord>;
  readSessionModelAnchors(
    input: WriteContext & {
      sessionId: string;
      workspaceId: string;
      /** A fresh child assignment has its own tool catalogue; exact resume
       * restores the first dispatched workspace model of that same Run. */
      toolRunId?: string;
    },
  ): Promise<{
    system: import('../context').ContextSource[] | null;
    firstId: string;
    firstWorkspaceModelId?: string | null;
    nativeSearch?: boolean;
    latestId?: string;
  } | null>;
  sessionProjectInstructions(
    input: WriteContext & import('../context').InstructionSnapshotInput,
  ): Promise<import('../context').ContextSource[] | null>;
  reserveStartupWorktree(
    input: ReserveStartupWorktree,
    desktopShell?: import('./types').DesktopShellSelection,
  ): Promise<StartupWorktreeAttempt>;
  getStartupWorktree(input: StartupWorktreeScope): Promise<StartupWorktreeAttempt | null>;
  listStartupWorktrees(input: ListStartupWorktrees): Promise<StartupWorktreeAttempt[]>;
  hasWorktreeCreation(
    input: { sessionId: string; path: string } & (
      | { identity: { dev: string; ino: string; birthtimeNs?: string }; managedOnly: boolean }
      | { shellInspection: { rootWorkCommandId: string; repositoryRevision: string } }
    ),
  ): Promise<boolean>;
  admitStartupWorktree(input: AdmitStartupWorktree): Promise<StartupWorktreeAttempt>;
  advanceStartupWorktree(input: AdvanceStartupWorktree): Promise<StartupWorktreeAttempt>;
  commitStartupWorktree(input: CommitStartupWorktree): Promise<StartupWorktreeAttempt>;
  cancelStartupWorktree(input: CancelStartupWorktree): Promise<StartupWorktreeAttempt>;
  getStartupWorktreeWorkingInputs(
    input: StartupWorktreeScope & { ownerId: string },
  ): Promise<import('../input-working-files').StartupWorkingInput[]>;
  readDesktopWorktreeDirectory(expectedStoreId: string): Promise<string | null>;
  saveDesktopWorktreeDirectory(expectedStoreId: string, directory: string | null): Promise<void>;
  readDesktopShellPreference(
    expectedStoreId: string,
  ): Promise<import('./types').DesktopShellPreference>;
  saveDesktopShellPreference(
    expectedStoreId: string,
    preference: import('./types').DesktopShellPreference,
  ): Promise<void>;
  readSessionDesktopShell(
    rootSessionId: string,
  ): Promise<import('./types').DesktopShellBackend | null>;
  getSession(id: string, signal?: AbortSignal): Promise<SessionRecord | null>;
  listSessions(options?: { limit?: number; afterId?: string }): Promise<SessionRecord[]>;
  listStartupRecoveryTargets(input: {
    expectedStoreId: string;
    subjectId: string;
    afterId: string;
    limit: number;
  }): Promise<import('./types').StartupRecoveryTarget[]>;
  /** Pure admission observation before automatic lifecycle reconciliation.
   * Acceptance independently rechecks the same constraints in its write transaction. */
  prepareMessageEditAttachments(
    input: AcceptCommandInput,
  ): Promise<import('./types').InputFileReference[] | null>;
  validateCommandAdmission(input: AcceptCommandInput): Promise<void>;
  acceptCommand(
    input: AcceptCommandInput,
    beforeRun?: BeforeRunActionOrigin,
  ): Promise<CommandRecord>;
  /** Private current-owner admission; a model or HTTP caller cannot supply a parent binding. */
  acceptNestedAction(
    input: AcceptCommandInput & { owner: OwnerRef; parentExecutionId: string },
  ): Promise<CommandRecord>;
  getCommand(id: string, mode?: 'wait'): Promise<CommandRecord | null>;
  /** Held root owners may also discover proven internal child output collectors. */
  listAcceptedCommands(
    sessionId: string,
    limit?: number,
    outputCollectionOwner?: OwnerRef,
    selection?: true | 'owner-inputs' | 'output-collections',
  ): Promise<CommandRecord[]>;
  rejectCommand(
    input: OwnedWrite & {
      commandId: string;
      reason: string;
      needsReview?: boolean;
      hostRevocation?: true;
    },
  ): Promise<CommandRecord>;
  acquireSessionOwner(
    sessionId: string,
    instanceId: string,
    dispatchCommandId?: string,
  ): Promise<OwnerRef | null>;
  releaseSessionOwner(owner: OwnerRef, outputCollectionsOnly?: true): Promise<boolean>;
  /** Original-owner idle handoff observation; never acquires/rebinds owner or authorizes recovery. */
  inspectOwnerDispatch(
    input: OwnedWrite & { sessionId: string; actionCommandId?: string },
  ): Promise<{
    actionBlocked: boolean;
    hasPendingCommands: boolean;
    hasUnsettledWork: boolean;
    hasUncommittedAction: boolean;
  }>;
  startRun(
    input: OwnedWrite & { commandId: string; configuration: Json; requirements?: RequirementRef[] },
  ): Promise<RunRecord>;
  registerRunRequirements(
    input: OwnedWrite & { runId: string; requirements: RequirementRef[]; initialize?: true },
  ): Promise<RunRecord>;
  initializeRunRecord(
    input: OwnedWrite & {
      runId: string;
      extensionId: string;
      write: Omit<ExtensionRecordWrite, 'expectedRevision' | 'executable'>;
    },
  ): Promise<ExtensionRecord>;
  getRun(id: string): Promise<RunRecord | null>;
  getRunAtSettledExecution(runId: string, executionId: string): Promise<RunRecord>;
  readPendingResumeModelSelection(runId: string): Promise<CommandRecord | null>;
  applyResumeModelConfiguration(
    input: OwnedWrite & {
      runId: string;
      commandId: string;
      expected: Json;
      resolved: Json;
    },
  ): Promise<RunRecord>;
  readLatestBusinessModelPreference(
    input: WriteContext & { sessionId: string; subjectId: string; includeUnsuccessful?: true },
  ): Promise<{ modelId: string; runId: string; executionId: string } | null>;
  readFirstSessionRun(input: WriteContext & { sessionId: string }): Promise<{
    storeId: string;
    session: SessionRecord;
    snapshotCursor: string;
    run: RunRecord | null;
  }>;
  planExecution(input: PlanExecutionInput): Promise<ExecutionRecord>;
  splitUndispatchedFileEditBatch(
    input: OwnedWrite & {
      executionId: string;
      digest: string;
      controlReads?: readonly PermissionControlRead[];
    },
  ): Promise<ExecutionRecord[]>;
  /** Original-owner observation only; detached Jobs do not hold Task settlement. */
  inspectChildSettlement(input: OwnedWrite & { executionId: string }): Promise<{
    pending: boolean;
    outcomeUnknown: boolean;
    cancelRequested: boolean;
    cursor: string;
  }>;
  /** Read the final Model identity of an exact completed child Run; this grants no execution authority. */
  readCompletedChildReply(
    input: OwnedWrite & { executionId: string; runId: string; subjectId: string },
  ): Promise<{ modelExecutionId: string; hasTools: boolean }>;
  activateChildRun(
    input: OwnedWrite & {
      executionId: string;
      configuration: Json;
      requirements?: RequirementRef[];
      requirementEvaluations: RequirementEvaluation[];
      freshness: { checked: boolean; source: Json };
    },
  ): Promise<ChildRunActivation>;
  acceptAgentInput(input: AcceptAgentInput): Promise<CommandRecord>;
  interruptAgent(input: InterruptAgentInput): Promise<CommandRecord>;
  getAgentSummary(
    input: WriteContext & { ref: OperationRef; subjectId: string },
  ): Promise<import('./types').AgentSummary>;
  /** Verify that an admitted builtin spawn was stopped before its exact first activation. */
  confirmCancelledAgentStart(
    input: WriteContext & { ref: OperationRef; subjectId: string; toolExecutionId: string },
  ): Promise<boolean>;
  listAgentSummaries(
    input: WriteContext &
      RecordScope & { subjectId: string; afterSeq?: string; upperSeq?: string; limit?: number },
  ): Promise<import('./types').AgentSummaryPage>;
  /** Direct child work admitted by earlier Tool decisions in the original Run of an active no-arg wait. */
  listRunAgentWaitRefs(input: {
    expectedStoreId: string;
    sessionId: string;
    subjectId: string;
    executionId: string;
  }): Promise<OperationRef[]>;
  ensureAgentFollowUp(input: EnsureAgentFollowUpInput): Promise<OperationRef>;
  markDispatching(input: DispatchInput): Promise<ExecutionRecord>;
  verifyDispatchedTool(input: OwnedWrite & import('./types').ToolDispatchCheck): Promise<void>;
  /** Persists an actual started handle even if cancellation won while start was in flight. */
  markRunning(
    input: OwnedWrite & { executionId: string; reference: Json },
  ): Promise<ExecutionRecord>;
  /** Bounded output facts are separate from the terminal result and may report a dropped interval. */
  appendExecutionOutput(
    input: OwnedWrite & {
      executionId: string;
      stream: ExecutionOutputRecord['stream'];
      content: string;
      droppedBytes?: string;
    },
  ): Promise<ExecutionOutputRecord>;
  listExecutionOutput(input: {
    executionId: string;
    afterSeq?: string;
    upperSeq?: string;
    limit?: number;
  }): Promise<ExecutionOutputPage>;
  finishExecution(input: FinishExecutionInput): Promise<ExecutionRecord>;
  getExecution(id: string): Promise<ExecutionRecord | null>;
  /** Historical compression qualification only; never current route delivery or authorization. */
  readHistoricallyConfirmedImageMembers(
    input: SelectedContextScope & {
      runId: string;
      executionIds: readonly string[];
    },
  ): Promise<{ executionId: string; ordinal: number; hash: string; size: number }[]>;
  readImageWindowFacts(
    input: SelectedContextScope & {
      route: string;
      executionIds: readonly string[];
      runId: string;
    },
  ): Promise<{
    confirmed: {
      executionId: string;
      ordinal: number;
      hash: string;
      size: number;
      note?: string;
      noteSources?: readonly string[];
    }[];
    rejected: {
      attemptId: string;
      kind: 'observation' | 'business';
      members: readonly { executionId: string; ordinal: number; hash: string; size: number }[];
    }[];
  }>;
  listExecutions(sessionId: string, limit?: number): Promise<ExecutionRecord[]>;
  readContextCalibration(input: {
    expectedStoreId: string;
    key: string;
  }): Promise<import('../context-calibration/estimate').CalibrationState | undefined>;
  getSessionTokenUsage(input: {
    expectedStoreId: string;
    sessionId: string;
  }): Promise<import('../token-usage').RecordedTokenUsage>;
  getTurnContextModel(input: { expectedStoreId: string; runId: string }): Promise<string | null>;
  listPendingTurnContexts(input: {
    expectedStoreId: string;
    afterCursor: string;
  }): Promise<(PendingTurnContext & { historyAvailable: boolean })[]>;
  readPendingTurnContext(
    input: Omit<Parameters<Store['readSavedTurnContext']>[0], 'atTurnEnd'>,
  ): Promise<PendingTurnContext | null>;
  settlePendingTurnContext(input: {
    seed: PendingTurnContext;
    projection?: TurnContextProjection;
  }): Promise<void>;
  getContextObservationRevision(input: {
    expectedStoreId: string;
    sessionId: string;
    subjectId: string;
  }): Promise<ContextObservationCut>;
  readSavedTurnContext(input: {
    expectedStoreId: string;
    sessionId: string;
    subjectId: string;
    executionId: string;
    atTurnEnd?: boolean;
  }): Promise<TurnContextEstimate | null>;
  readForkContextSource(
    input: Omit<Parameters<Store['readSavedTurnContext']>[0], 'atTurnEnd'>,
  ): Promise<ForkContextSource | null>;
  persistModelPartial(
    input: OwnedWrite & {
      executionId: string;
      admittedLane?: Pick<ModelPartialLane, 'sessionId' | 'runId'>;
      content: string;
      /** Optional small prefix; unfinished Tool arguments are never published here. */
      reasoning?: string;
      firstOutput?: 'content' | 'reasoning' | 'tool_calls';
      modelOutput?: import('../model-output').ModelOutputReference;
    },
  ): Promise<void>;
  listMessages(
    sessionId: string,
    options?: { limit?: number; afterSeq?: string; upperSeq?: string; newestFirst?: boolean },
  ): Promise<MessageRecord[]>;
  readConversationWindow(
    input: {
      expectedStoreId: string;
      sessionId: string;
      contextSelectionId: string;
      upperSeq?: string;
      beforeSeq?: string;
      anchor?: 'turn';
      limit: number;
      childDispatchId?: string;
      parentSessionId?: string;
      outputSubjectId?: string;
      includeReplyKeys?: boolean;
      messageSubjectId?: string;
    },
    signal?: AbortSignal,
  ): Promise<{
    storeId: string;
    snapshotCursor: string;
    highWaterSeq: string;
    session: SessionRecord;
    hasEarlier: boolean;
    messages: MessageRecord[];
    openingInputs: MessageRecord[];
    origins?: ConversationMessageOrigin[];
    runs: RunRecord[];
    tools: ExecutionRecord[];
    deferredTools: ExecutionRecord[];
    models: SessionStateExecution[];
    reviews: InteractionRecord[];
    outputs?: import('../output-files').ConversationOutputPage[];
  }>;
  /** Durable change cursor, independent of Message.seq (which does not advance for partials). */
  listMessageChanges(
    input: {
      expectedStoreId: string;
      sessionId: string;
      afterCursor: string;
      upperCursor: string;
      upperSeq?: string;
      afterSeq?: string;
      limit?: number;
    },
    signal?: AbortSignal,
  ): Promise<{
    storeId: string;
    sessionId: string;
    afterCursor: string;
    upperCursor: string;
    highWaterSeq: string;
    nextCursor: string;
    nextAfterSeq: string | null;
    messages: MessageRecord[];
    removedIds: string[];
  }>;
  getView(sessionId: string, options?: { includeMessages?: false }): Promise<SessionView>;
  getSessionState(sessionId: string, signal?: AbortSignal): Promise<SessionState>;
  listSessionHistoryEntries(
    sessionId: string,
    upperSeq: string,
    afterSeq: string,
  ): Promise<SessionHistoryEntry[]>;
  getExtensionRecord(input: RecordScope & { key: string }): Promise<ExtensionRecord | null>;
  listExtensionRecords(
    input: RecordScope & { afterKey?: string; limit?: number; contentType?: string },
  ): Promise<ExtensionRecord[]>;
  writeExtensionRecord(
    input: OwnedWrite &
      RecordScope & {
        originCommandId: string;
        originExecutionId?: string;
        write: ExtensionRecordWrite;
      },
  ): Promise<ExtensionRecord>;
  ensureInternalModel(
    input: OwnedWrite & { parentExecutionId: string; request: Json; modelMetadata?: Json },
  ): Promise<{ execution: ExecutionRecord; created: boolean }>;
  dispatchInternalModel(
    input: OwnedWrite & { executionId: string; authorization: DispatchInput['authorization'] },
  ): Promise<ExecutionRecord>;
  persistInternalModelPartial(input: PersistAuthorizationCheckPartialInput): Promise<void>;
  finishInternalModel(input: Omit<FinishExecutionInput, 'message'>): Promise<ExecutionRecord>;
  shellReview(input: ShellReviewInput): Promise<ShellReviewRecord>;
  ensureAuthorizationCheck(input: EnsureAuthorizationCheckInput): Promise<AuthorizationCheckFact>;
  resolveAutoAuthorization(
    input: ResolveAutoAuthorizationInput,
  ): Promise<AutoAuthorizationEvidence | null>;
  resolveWorktreeAuthorization(
    input: OwnedWrite & {
      targetExecutionId: string;
      decision: import('../extensions').PermissionDecision;
    },
  ): Promise<AutoAuthorizationEvidence | null>;
  resolveShellAuthorization(
    input: OwnedWrite & {
      targetExecutionId: string;
      decision: import('../extensions').PermissionDecision;
      proof: Json;
    },
  ): Promise<AutoAuthorizationEvidence | null>;
  resolveMcpConnectionAuthorization(
    input: Parameters<Store['resolveShellAuthorization']>[0],
  ): Promise<AutoAuthorizationEvidence | null>;
  readExecutionEvidence(
    input: ExecutionEvidenceStoreInput,
  ): Promise<import('../business/execution-evidence').ExecutionEvidencePage>;
  prepareAuthorizationCheck(input: PrepareAuthorizationCheckInput): Promise<ExecutionRecord>;
  dispatchAuthorizationCheck(input: DispatchAuthorizationCheckInput): Promise<
    ExecutionRecord & {
      /** Route selection only. Never an authorization decision. */
      sessionReviewerActive?: boolean;
    }
  >;
  persistAuthorizationCheckPartial(input: PersistAuthorizationCheckPartialInput): Promise<void>;
  finishAuthorizationCheck(input: Omit<FinishExecutionInput, 'message'>): Promise<ExecutionRecord>;
  getAuthorizationCheck(input: ReadAuthorizationCheckInput): Promise<AuthorizationCheckResult>;
  invalidateAuthorizationCheck(
    input: import('../execution/authorization-refresh').InvalidateAuthorizationCheckInput,
  ): Promise<void>;
  ensureOperation(input: EnsureOperationInput): Promise<OperationRef>;
  getOperation(
    input: RecordScope & { key: string; subjectId: string; originStoreId: string },
  ): Promise<OperationRef | null>;
  planAction(input: PlanActionInput): Promise<ExecutionRecord>;
  applyExtensionAction(
    input: FinishExecutionInput & {
      writes?: ExtensionRecordWrite[];
      extensionId: string;
      preparingNextAttempt?: boolean;
    },
  ): Promise<ExecutionRecord>;
  stopActionPreparation(
    input: OwnedWrite & {
      commandId: string;
      predecessorExecutionId: string;
      reason: string;
      cancelled: boolean;
    },
  ): Promise<CommandRecord>;
  readRecoveryHistory?(
    input: Parameters<Store['readRecoveryToolHistory']>[0],
  ): Promise<import('./recovery-history').RecoveryHistory>;
  readRecoveryToolHistory(
    input: WriteContext & {
      sessionId: string;
      subjectId: string;
      expectedOwnerGeneration: string;
      reconciledOnly?: boolean;
    },
  ): Promise<import('./recovery-history').RecoveryToolHistory[]>;
  readStoppedModelHistory(
    input: WriteContext & { sessionId: string; subjectId: string } & (
        | { runId: string }
        | { expectedOwnerGeneration: string; reconciledOnly?: boolean }
      ),
  ): Promise<import('./recovery-history').StoppedModelHistory[]>;
  reconcileSession(
    input: WriteContext & {
      commandId: string;
      sessionId: string;
      subjectId: string;
      expectedOwnerGeneration: string;
    },
  ): Promise<import('./types').SessionReconciliation>;
  recoverSession(
    input: WriteContext & {
      commandId: string;
      sessionId: string;
      subjectId: string;
      expectedOwnerGeneration: string;
      decision: 'interrupt';
      toolHistoryProofs?: import('./recovery-history').RecoveryToolHistoryProof[];
      stoppedModelProofs?: import('./recovery-history').StoppedModelProof[];
    },
  ): Promise<RecoveryReport>;

  setRunResultWait(
    input: OwnedWrite & { runId: string; executionIds: string[] },
  ): Promise<RunRecord>;
  finishRun(
    input: OwnedWrite & {
      runId: string;
      status: Extract<RunStatus, 'completed' | 'failed' | 'cancelled' | 'interrupted'>;
      reason?: string;
      finalFiles?: import('../output-files').FinalFileBatch;
      stoppedModelOutput?: import('./recovery-history').StoppedModelProof;
      turnContext?: TurnContextProjection;
      deferTurnContext?: boolean;
      requirements: RequirementEvaluation[];
    },
  ): Promise<RunRecord>;
  /** The local callback runs only during admission of a new cancellation ID. */
  cancelCommand(
    input: CancelCommandInput,
    beforeWrite?: () => Promise<void>,
  ): Promise<CommandRecord>;
  cancelWork(input: CancelWorkInput, beforeWrite?: () => Promise<void>): Promise<CommandRecord>;
  getSessionLogs(input: {
    expectedStoreId: string;
    sessionId: string;
    /** Trusted observer actor, never supplied by public log query. */
    subjectId: string;
    afterCursor: string;
    upperCursor?: string;
    limit?: number;
  }): Promise<SessionLogPage>;
  /** Pure descriptors; each page independently checks the current observer and original scope. */
  openTrajectory(input: TrajectoryScope & { subjectId: string }): Promise<TrajectorySnapshot>;
  readTrajectoryEvents(
    input: TrajectoryReadRequest & { subjectId: string },
  ): Promise<TrajectoryPage>;
  /** Private checkpoint, delivered only to the corresponding typed Evidence owner. */
  readTrajectoryBinding(input: TrajectoryEvidenceOpen & { subjectId: string }): Promise<{
    event: TrajectoryEvent;
    binding: {
      evidenceId: string;
      contentVersion: string;
      kind: TrajectoryEvidenceRef['kind'];
      value: Json;
    };
  }>;
  getChanges(
    input: { after: string; limit?: number; sessionIds?: string[] },
    signal?: AbortSignal,
  ): Promise<{ metadata: StoreMetadata; events: ChangeEvent[] }>;
  registerArtifact(
    input: WriteContext & {
      refId: string;
      sessionId: string;
      subjectId: string;
      scope: ArtifactScope;
      hash: string;
      size: string;
      mediaType: string;
      parts?: readonly import('../model-body/parts').ModelBodyPart[];
    },
  ): Promise<ArtifactReference>;
  getModelBodyParts(
    input: Parameters<Store['getArtifactReference']>[0] & { hash: string },
  ): Promise<import('../model-body/parts').ModelBodyPart[]>;
  registerInputFileImport(
    input: import('./input-file-imports').InputFileImportScope & {
      name: string;
      reference: ArtifactReference;
    },
  ): Promise<import('./input-file-imports').InputFileImport>;
  getInputFileImport(
    input: import('./input-file-imports').InputFileImportScope,
  ): Promise<import('./input-file-imports').InputFileImport | null>;
  releaseInputFileImport(
    input: import('./input-file-imports').InputFileImportScope,
  ): Promise<import('./input-file-imports').InputFileImport>;
  getWorkingInput(
    input: import('../input-working-files').WorkingInputScope,
  ): Promise<import('../input-working-files').WorkingInputRecord | null>;
  getWorkingInputRoot(
    input: Omit<import('../input-working-files').WorkingInputScope, 'importId'>,
  ): Promise<import('../input-working-files').WorkingInputRoot>;
  registerWorkingInput(
    input: import('../input-working-files').WorkingInputScope & {
      record: import('../input-working-files').WorkingInputRecord;
      executionRootIdentity?: import('../input-working-files').WorkingInputRecord['rootIdentity'];
    },
  ): Promise<import('../input-working-files').WorkingInputRecord>;
  allocateOutputCollection(
    input: OwnedWrite & {
      sessionId: string;
      subjectId: string;
      producerExecutionId: string;
      identity: import('../output-files').OutputDirectoryIdentity;
      outputIdentity: import('../output-files').OutputDirectoryIdentity;
    },
  ): Promise<import('../output-files').OutputCollection>;
  mutateOutputCollection(
    input: OwnedWrite & {
      sessionId: string;
      subjectId: string;
      collectorExecutionId: string;
      mutation: import('../output-files').OutputCollectionMutation;
    },
  ): Promise<import('../output-files').OutputCollection>;
  getOutputCollection(
    input: import('../output-files').OutputScope & { collectionId: string },
  ): Promise<import('../output-files').OutputCollection | null>;
  requiredProjectRevision(
    input: import('../output-files').OutputScope & { producerExecutionId: string; source: string },
  ): Promise<string | null>;
  /** Host-only, read-only proof of the current collector's durable origin chain. */
  getOutputCollectorAuthorization(
    input: import('../output-files').OutputScope & { executionId: string; input: Json },
  ): Promise<{ revision: string } | null>;
  queryOutputFiles(
    input: import('../output-files').OutputFilesQuery,
  ): Promise<import('../output-files').OutputFilesPage>;
  listOutputLibrary(
    input: import('../output-files').OutputLibraryQuery,
  ): Promise<import('../output-files').OutputLibraryPage>;
  removeOutputLibraryFile(
    input: Parameters<Store['resolveOutputFile']>[0],
  ): Promise<import('../output-files').OutputFileTarget>;
  resolveOutputFile(
    input: import('../output-files').OutputScope & {
      target: import('../output-files').OutputFileTarget;
    },
  ): Promise<import('../output-files').OutputFileRecord>;
  retryOutputCollection(
    input: import('../output-files').OutputScope & {
      collectionId: string;
      expectedRevision: string;
    },
  ): Promise<import('../output-files').OutputCollection>;
  getArtifactReference(
    input: WriteContext & {
      refId: string;
      sessionId: string;
      subjectId: string;
      scope: ArtifactScope;
    },
  ): Promise<ArtifactReference | null>;
  listWebSearchEvidenceReferences(
    input: WriteContext & { sessionId: string; subjectId: string; executionId: string },
  ): Promise<ArtifactReference[]>;
  beginHostMutation(
    input: WriteContext & {
      commandId: string;
      subjectId: string;
      kind: HostMutationKind;
      scope: string;
      requestDigest: string;
      safeRequest: Json;
    },
  ): Promise<{ created: boolean; record: HostMutationRecord }>;
  finishHostMutation(
    input: WriteContext & {
      commandId: string;
      subjectId: string;
      requestDigest: string;
      state: Exclude<HostMutationRecord['state'], 'pending'>;
      receipt: Json;
    },
  ): Promise<HostMutationRecord>;
  readUserMcpDecisions(input: WriteContext & { subjectId: string }): Promise<HostMutationRecord[]>;
  getHostMutation(
    input: WriteContext & { commandId: string; subjectId: string },
  ): Promise<HostMutationRecord | null>;
  /** Drain durable root question answers at a safe Model boundary, optionally parking for pending cards. */
  receiveAsyncQuestions(
    input: OwnedWrite & { runId: string; park?: true },
  ): Promise<{ received: number; pending: boolean }>;
  requestInteraction(
    input: OwnedWrite & {
      interactionId: string;
      informationPermission?: InformationPermissionStamp;
      executionId: string;
      attempt: number;
      kind: InteractionKind;
      definitionId: string;
      definitionVersion: string;
      inputDigest: string;
      policyRevision: string;
      requiredRefs: RequirementRef[];
      source: Json;
      request: Json;
    },
  ): Promise<InteractionRecord>;
  requestQuestionBatch(
    requests: readonly Parameters<Store['requestInteraction']>[0][],
  ): Promise<InteractionRecord[]>;
  answerInteraction(
    input: WriteContext & {
      commandId: string;
      presentationSessionId: string;
      interactionId: string;
      expectedRevision: string;
      subjectId: string;
      answer: InteractionAnswer;
    },
  ): Promise<CommandRecord>;
  acceptInteractionDecision(
    input: OwnedWrite & {
      interactionId: string;
      /** Immutable observation sealed with the original information request. */
      informationPermission?: InformationPermissionStamp;
      /** Fresh admission observation; its reads alone participate in the acceptance CAS. */
      currentInformationPermission?: InformationPermissionStamp;
      executionId: string;
      attempt: number;
      decisionRevision: string;
      definitionId: string;
      definitionVersion: string;
      inputDigest: string;
      policyRevision: string;
      requirements: RequirementEvaluation[];
      freshness: { checked: boolean; source: Json };
    },
  ): Promise<InteractionRecord>;
  getInteraction(
    input: WriteContext & {
      interactionId: string;
      sessionId: string;
      /** Read-only restored records retain their original Store identity. */
      origin?: 'current' | 'all';
    },
  ): Promise<InteractionRecord | null>;
  listInteractions(
    input: WriteContext & {
      sessionId: string;
      afterId?: string;
      limit?: number;
      state?: InteractionRecord['state'];
      kind?: InteractionKind;
      /** Require the interaction's settled Tool result in this exact current selection. */
      toolResultInSelection?: string;
      origin?: 'current' | 'all';
    },
  ): Promise<InteractionPage>;
  applyInput(input: ApplyInputInput): Promise<InputApplication>;
  listPendingInputs(
    input: WriteContext & {
      publicOnly?: true;
      sessionId: string;
      kind?: 'input.steer' | 'input.follow_up';
      targetRunId?: string;
      afterSeq?: string;
      limit?: number;
    },
  ): Promise<PendingInputPage>;
  getPendingInputQueue(
    input: WriteContext & {
      sessionId: string;
      owner?: OwnerRef;
      afterOrder?: string;
      limit?: number;
      expectedRevision?: string;
      kind?: 'input.steer' | 'input.follow_up';
      targetRunId?: string;
    },
  ): Promise<PendingInputQueuePage>;
  /** Initial input and Job-result pages from the same read-only owner checkpoint. */
  readPendingRunIntake(
    input: WriteContext & { sessionId: string; runId: string; owner: OwnerRef },
  ): Promise<PendingRunIntake>;
  /** Reuse the prefetched first Job page only if it still matches the current snapshot. */
  refreshPendingRunJobResults(
    input: WriteContext & { sessionId: string; prefetchCursor: string },
  ): Promise<PendingRunIntake['jobResults'] | null>;
  withdrawPendingInput(
    input: WriteContext & {
      sessionId: string;
      subjectId: string;
      commandId: string;
      kind: 'input.withdraw';
      targetCommandId: string;
      expectedRevision: string;
    },
  ): Promise<CommandRecord>;
  reorderPendingInputs(
    input: WriteContext & {
      sessionId: string;
      subjectId: string;
      commandId: string;
      kind: 'input.reorder';
      commandIds: string[];
      expectedRevision: string;
    },
  ): Promise<CommandRecord>;
  selectContext(
    input: WriteContext & {
      commandId: string;
      sessionId: string;
      subjectId: string;
      expectedContextSelectionId: string;
      boundary: { messageId: string; seq: string } | null;
    },
  ): Promise<{ command: CommandRecord; selection: ContextSelection }>;
  getCompressionOrigin(
    input: WriteContext & { sessionId: string; subjectId: string; compressionId: string },
  ): Promise<import('./types').CompressionRecord>;
  beginCompression(
    input: OwnedWrite & {
      runId: string;
      executionId: string;
      expectedContextSelectionId: string;
      window?: {
        coveredThroughSeq: string;
        inputHighWaterSeq: string;
        recentHistoryTokens?: number;
      };
      compressor: { id: string; version: string; snapshot: Json };
      trigger: 'manual' | 'automatic';
      measurement?: Omit<
        import('@kite-ai/trajectory').CompressionPresentation,
        'adopted' | 'accounting'
      >;
    },
  ): Promise<import('./types').CompressionRecord>;
  commitCompression(
    input: OwnedWrite & {
      runId: string;
      compressionId: string;
      accounting?: import('@kite-ai/trajectory').CompressionAccounting;
      requirements?: RequirementEvaluation[];
    },
  ): Promise<import('./types').CompressionRecord>;
  resetCompression(
    input: OwnedWrite & {
      runId: string;
      expectedContextSelectionId: string;
      expectedCompressionId: string | null;
      expectedHighWaterSeq?: string;
      requirements?: RequirementEvaluation[];
    },
  ): Promise<{ reset: boolean }>;
  getModelContext(
    input: Parameters<Store['getSelectedContext']>[0] & {
      retainedInputRunIds?: readonly string[];
      /** Host-only, narrow a selected-context read to this Run's user inputs. */
      workingInputsOnly?: boolean;
      boundRetainedInputs?: true;
      includeExecutionFacts?: true;
      replayTurnContext?: PendingTurnContext;
    },
  ): Promise<
    SelectedContextPage & {
      verifiedInputMessageIds: string[];
      retainedInputMessageIds: string[];
      executionFacts?: ExecutionRecord[];
    }
  >;
  /** Only confirmed, selected Shell receipts hidden by the current compression. */
  readCoveredShellReceipts(
    input: SelectedContextScope & {
      compressionId: string;
      operationId: string;
    },
  ): Promise<{ execution: ExecutionRecord; seq: string }[]>;
  /** Original selected Tool messages for dispatched, successful Skill reads in one Run. */
  readRunSkillReceipts(
    input: SelectedContextScope & {
      runId: string;
      afterSeq?: string;
      upperSeq?: string;
    },
  ): Promise<
    {
      messageId: string;
      seq: string;
      executionId: string;
      executionRoot: Json;
      skillId: string;
      path?: string;
      version: string;
      recordedSourceId: string;
      catalogueDigest?: string;
      alreadyLoaded: boolean;
      verifiedModelContentDigest?: string;
    }[]
  >;
  /** Selected complete Tool message identities only. No prompt, configuration, or model/image body is read. */
  readSelectedToolLocators(
    input: SelectedContextScope & {
      lo: string;
      hi: string;
    },
  ): Promise<{ id: string; seq: string }[]>;
  getExpandedContext(
    input: Parameters<Store['getSelectedContext']>[0],
  ): Promise<SelectedContextPage & { retainedInputMessageIds: string[] }>;
  renameSession(input: {
    expectedStoreId: string;
    subjectId: string;
    commandId: string;
    sessionId: string;
    ifRevision: string;
    title: string;
  }): Promise<{ command: CommandRecord; session: SessionRecord }>;
  /** Trusted automatic first-input metadata only. Does not advance execution controlRevision. */
  claimAutomaticSessionTitle(
    input: WriteContext & {
      sessionId: string;
      subjectId: string;
      sourceCommandId: string;
    },
  ): Promise<{ record: ExtensionRecord; command: CommandRecord; session: SessionRecord } | null>;
  /** Exact registered default naming Job; sourceRun can be bound only once after activation. */
  bindAutomaticSessionTitle(
    input: OwnedWrite & {
      sessionId: string;
      jobExecutionId: string;
      expectedRevision: string;
      sourceRunId?: string;
    },
  ): Promise<ExtensionRecord>;
  publishAutomaticSessionTitle(
    input: OwnedWrite & {
      sessionId: string;
      jobExecutionId: string;
      expectedRevision: string;
      modelExecutionId: string;
      title: string;
    },
  ): Promise<{ record: ExtensionRecord; command: CommandRecord | null; session: SessionRecord }>;
  /** Exact original publication proof only; never starts or retries a metadata write. */
  readAutomaticSessionTitlePublication(
    input: WriteContext & {
      sessionId: string;
      jobExecutionId: string;
      modelExecutionId: string;
      title: string;
    },
  ): Promise<{ record: ExtensionRecord; command: CommandRecord | null; session: SessionRecord }>;
  closeAutomaticSessionTitle(
    input: OwnedWrite & {
      sessionId: string;
      jobExecutionId: string;
      expectedRevision: string;
      reason: string;
    },
  ): Promise<ExtensionRecord>;
  deleteSession(input: {
    expectedStoreId: string;
    subjectId: string;
    commandId: string;
    sessionId: string;
    ifRevision: string;
  }): Promise<{ command: CommandRecord; session: SessionRecord }>;
  forkSession(
    input: WriteContext & {
      /** Host-prepared only; Runtime public Fork input never accepts this plan. */
      namespacePlan?: ForkNamespacePlan;
      commandId: string;
      subjectId: string;
      sourceSessionId: string;
      expectedContextSelectionId: string;
      boundary?: { messageId: string; seq: string; before?: true } | null;
      desktop?: {
        model?: { modelId: string; reasoningEffort?: import('@kite-ai/ai').ReasoningEffort };
      };
      newSessionId: string;
      title: string;
    },
    desktopShell?: import('./types').DesktopShellSelection,
  ): Promise<{
    command: CommandRecord;
    session: SessionRecord;
    selection: ContextSelection;
    omittedExtensionState: boolean;
    namespaceReport?: ForkNamespaceReport[];
  }>;
  /** Trusted, current-namespace observer. Foreign identities are derived only from sealed Fork provenance. */
  prepareForkReadonlySources(
    input: WriteContext & {
      sessionId: string;
      subjectId: string;
      extensionId: string;
      declarations: readonly import('../extensions/fork').ForkReadSourceDeclaration[];
    },
  ): Promise<import('./types').ForkReadonlyProof>;
  readForkSourceMessage(
    input: WriteContext & {
      sessionId: string;
      subjectId: string;
      extensionId: string;
      localKey: string;
      messageId: string;
      modelExecutionId?: string;
    },
  ): Promise<import('./types').ForkSourceMessage>;
  readForkSourceProjection(
    input: WriteContext & {
      sessionId: string;
      subjectId: string;
      extensionId: string;
      localKey: string;
    },
  ): Promise<import('./types').ForkSourceObservation>;
  readForkRecordSources(
    input: WriteContext & {
      sessionId: string;
      subjectId: string;
      extensionId: string;
      localKey: string;
    },
  ): Promise<import('./types').ForkRecordSources>;
  getMessageOrigin(
    input: WriteContext & {
      sessionId: string;
      subjectId: string;
      messageId: string;
      /** Observe bound attachment metadata only for the active selection of a copied input. */
      forkInputSelectionId?: string;
    },
  ): Promise<{
    message: MessageRecord;
    subjectId: string;
    /** Immutable original Command/Run provenance, never the current admission Store. */
    originStoreId?: string;
    /** The copied message itself is the final Model reply of a completed source Run. */
    completedReply?: true;
    /** The original completed Run's fixed elapsed interval, for a sealed desktop Fork. */
    turnTiming?: { startedAtMs: number; finishedAtMs: number };
    boundInputFiles?: readonly (import('../input-working-files').BoundInputFile | null)[];
  }>;
  consumeJobResult(
    input: OwnedWrite & {
      commandId: string;
      sessionId: string;
      executionId: string;
      resultRevision: string;
      contextSelectionId: string;
      targetRunId?: string;
    },
  ): Promise<{ command: CommandRecord; source: ResultContextSource }>;
  includeResult(
    input: WriteContext & {
      commandId: string;
      sessionId: string;
      subjectId: string;
      expectedContextSelectionId: string;
      executionId: string;
      resultRevision: string;
      targetRunId?: string;
    },
  ): Promise<{ command: CommandRecord; source: ResultContextSource }>;
  listPendingJobResults(
    input: WriteContext & {
      sessionId: string;
      afterCursor?: string;
      upperCursor?: string;
      limit?: number;
    },
  ): Promise<PendingJobResultPage>;
  readOriginalRunSelection(input: {
    expectedStoreId: string;
    sessionId: string;
    subjectId: string;
    runId: string;
  }): Promise<{ selection: ContextSelection; highWaterSeq: string }>;
  /** Evidence for the original accepted source of a report Run. Never a continuation grant. */
  readOriginalAgentReport(input: {
    expectedStoreId: string;
    originStoreId: string;
    sessionId: string;
    subjectId: string;
    runId: string;
  }): Promise<{ parentRunId: string; sourceId: string } | null>;
  getSelectedContext(
    input: WriteContext & {
      sessionId: string;
      contextSelectionId?: string;
      afterSeq?: string;
      upperSeq?: string;
      messageLimit?: number;
      afterSourceId?: string;
      sourceLimit?: number;
      byteLimit?: number;
    },
  ): Promise<SelectedContextPage>;
  close(): Promise<void>;
}
