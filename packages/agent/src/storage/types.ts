import type { ReasoningEffort } from '@kite-ai/ai';

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type JsonSchema = Readonly<Record<string, Json>>;
export type RunStatus =
  | 'running'
  | 'waiting_interaction'
  | 'waiting_execution'
  | 'cancelling'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'interrupted';
export type ExecutionStatus =
  | 'planned'
  | 'dispatching'
  | 'running'
  | 'succeeded'
  | 'failed'
  | 'cancelled'
  | 'outcome_unknown';
export type CommandStatus = 'accepted' | 'applied' | 'rejected' | 'needs_review';

export interface StoreMetadata {
  storeId: string;
  formatMajor: number;
  replayFloor: string;
  lastChangeCursor: string;
  engine: { version: string; sourceId: string };
}
export interface WorkspaceRecord {
  id: string;
  rootUri: string;
  name: string;
}
/** A Session's execution directory, independent of its logical Workspace and relatives. */
export interface SessionExecutionRoot {
  sessionId: string;
  workspaceId: string;
  effectiveRootUri: string;
  epoch: string;
  /** Null only for the untouched implicit Workspace binding. */
  identity: { dev: string; ino: string } | null;
  activationExecutionId?: string;
}
export interface SessionExecutionRootPreparation {
  state: 'prepared' | 'committed';
  binding: SessionExecutionRoot;
}
export interface WorkspaceRemoval {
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
}
export type DesktopShellBackend = 'git-bash' | 'powershell' | 'unavailable';
/** Bind the current explicit preference, or request fresh automatic discovery before committing. */
export type DesktopShellSelection = DesktopShellBackend | 'use-preference';
/** Request automatic discovery of the active shell. */
export type DesktopShellPreference = 'auto' | Exclude<DesktopShellBackend, 'unavailable'>;

export interface SessionRecord {
  id: string;
  workspaceId: string;
  parentSessionId: string | null;
  rootSessionId: string;
  title: string;
  controlRevision: string;
  contextSelectionId: string;
  ownerInstanceId: string | null;
  ownerGeneration: string;
  nextSeq: string;
  deletedAt: number | null;
  /** Explicit offline collection removed history bodies; original safety facts remain. */
  historyPurgedAt?: number;
}
export interface OwnerRef {
  sessionId: string;
  instanceId: string;
  generation: string;
}
export interface ToolDispatchCheck {
  executionId: string;
  sessionId: string;
  runId: string | null;
  definitionId: string;
  definitionVersion: string;
  inputDigest: string;
}
export interface CompressionRecord {
  originSessionId: string;
  originCompressionId: string;
  id: string;
  sessionId: string;
  contextSelectionId: string;
  originStoreId: string;
  modelExecutionId: string;
  runId: string;
  coveredThroughSeq: string;
  /** Frozen input observation used for publication. Older checkpoints covered the full input. */
  inputHighWaterSeq?: string;
  /** Optional recent-history and covered-resource allowance selected for this bounded checkpoint. */
  recentHistoryTokens?: number;
  publishedSeq: string;
  previousCompressionId: string | null;
  compressor: { id: string; version: string; snapshot: Json };
  trigger: 'manual' | 'automatic';
  /** Original frozen input observation; adopted changes only in its publication transaction. */
  compression?: import('@kite-ai/trajectory').CompressionPresentation;
}
export interface ExtensionInput {
  extensionId: string;
  /** The registered Extension.version; this does not select a Tool or confer authority. */
  definitionVersion: string;
  input: Json;
}
export type CommandRequest =
  | {
      kind: 'context.compress';
      expectedContextSelectionId: string;
      focus?: string;
      modelId?: string;
      reasoningEffort?: ReasoningEffort;
    }
  | {
      kind: 'context.compression.reset';
      expectedContextSelectionId: string;
      expectedCompressionId: string | null;
    }
  | {
      kind: 'run.start';
      content: string;
      continuation?: { runId: string; contextSelectionId: string };
      images?: readonly InputImage[];
      files?: readonly InputFileReference[];
      modelId?: string;
      reasoningEffort?: ReasoningEffort;
      selectedSkills?: readonly string[];
      extensionInputs?: readonly ExtensionInput[];
      edit?: {
        messageId: string;
        seq: string;
        expectedContextSelectionId: string;
        expectedHighWaterSeq: string;
      };
    }
  | {
      kind: 'input.steer';
      queuedInputCommandId?: string;
      content: string;
      images?: readonly InputImage[];
      files?: readonly InputFileReference[];
      targetRunId: string;
      contextSelectionId: string;
      modelId?: string;
      reasoningEffort?: ReasoningEffort;
    }
  | {
      kind: 'input.follow_up';
      content: string;
      images?: readonly InputImage[];
      files?: readonly InputFileReference[];
      afterRunId: string | null;
      contextSelectionId: string;
      modelId?: string;
      reasoningEffort?: ReasoningEffort;
      selectedSkills?: readonly string[];
      extensionInputs?: readonly ExtensionInput[];
    }
  | {
      kind: 'extension.invoke';
      extensionId: string;
      actionId: string;
      definitionVersion: string;
      input: Json;
    };
export interface CommandRecord {
  id: string;
  sessionId: string;
  seq: string;
  originStoreId: string;
  rootWorkCommandId: string;
  rootWorkSeq: string;
  subjectId: string;
  request: Json;
  requestDigest: string;
  kind: string;
  status: CommandStatus;
  receipt: Json;
  cancelRequestedAt: number | null;
}
export interface RequirementRef {
  evaluationProvider?: 'extension';
  /** May be omitted at registration; Store seals it from the executable record. Gates require it. */
  originStoreId?: string;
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
}

export interface RunExecutionSafety {
  originStoreId: string;
  sessionId: string;
  runId: string;
  revision: string;
  unconfirmed: boolean;
  /** A Plan write/review/progress operation or a failed Tool/Job admission. */
  planningAttempted?: boolean;
  /** Live direct child carriers remain waitable even after a sibling fails. */
  pendingChildIds?: readonly string[];
  childCorrectionBlocked?: boolean;
  /** Successful direct child carriers only. */
  childReceiptIds?: readonly string[];
  /** Fixed by the host's actual Tool boundary, never selected by an extension argument. */
  excludedExecutionId: string | null;
  /** Exact bounded original closure; IDs confer no cancellation or recovery authority. */
  unconfirmedExecutionIds: string[];
}
/** Read-only whole-root observation; no cancellation or execution authority. */
export interface ExecutionGroupSafety {
  originStoreId: string;
  sessionId: string;
  rootSessionId: string;
  revision: string;
  /** Original selection and complete Message identities/revisions; excludes intake/Ask sequence. */
  contextRevision: string;
  excludedExecutionId: string | null;
  quiescent: boolean;
  activeRunIds: string[];
  pendingCommandIds: string[];
  unconfirmedExecutionIds: string[];
}
export interface ExecutionGroupGuard {
  kind: 'execution_group_quiescence';
  version: 1;
  rootSessionId: string;
  originCommandId: string;
}
export interface DispatchRecordRead {
  extensionId: string;
  sessionId: string;
  key: string;
  revision: string | null;
  originStoreId: string | null;
  digest: string;
}
export interface ForkReadonlySource {
  executionId: string;
  sessionId: string;
  originStoreId: string;
  kind: 'model' | 'tool' | 'job';
  runId: string | null;
  modelExecutionId: string | null;
  artifactRefs: readonly ArtifactReference[];
}
export interface ForkReadonlyProof {
  version: 1;
  sources: ForkReadonlySource[];
  stamps: {
    kind: 'execution' | 'run' | 'command' | 'message' | 'artifact';
    id: string;
    digest: string;
  }[];
  models: { executionId: string; inputHash: string; outputHash: string }[];
}
export interface ForkSourceObservation {
  binding: ForkRecordSourceBinding;
  proof: ForkReadonlyProof;
  aliases: {
    current: { sessionId: string; messageId: string; seq: string };
    aliases: { sessionId: string; messageId: string; seq: string }[];
  }[];
}
export interface ForkRecordSourceBinding {
  version: 1;
  localKey: string;
  digest: string;
}
export interface ForkRecordSources {
  binding: ForkRecordSourceBinding;
  /** Actual current records; never a reconstructed historical revision. */
  records: readonly ExtensionRecord[];
}
export interface DispatchReadSet {
  records: DispatchRecordRead[];
  forkBindings?: ForkRecordSourceBinding[];
  forkSourceBindings?: ForkRecordSourceBinding[];
  recordLists?: DispatchRecordListRead[];
  executionGroup?: {
    rootSessionId: string;
    executionId: string;
    revision: string;
    contextRevision?: string;
    quiescent: true;
  };
}
export interface DispatchRecordListRead {
  extensionId: string;
  sessionId: string;
  afterKey: string;
  limit: number;
  contentType: string | null;
  digest: string;
}
export interface RequirementExecutionSafetyRead {
  runId: string;
  excludedExecutionId: string | null;
  revision: string;
  unconfirmed: boolean;
}
export interface InformationPermissionStamp {
  revision: string;
  bindingDigest: string;
  controlReads?: readonly import('./port').PermissionControlRead[];
}
export interface RequirementEvaluation {
  requirement: RequirementRef;
  recordRevision: string;
  outcome: 'satisfied' | 'waived' | 'unsatisfied';
  evidence: Json;
  /** Related executable records read by this evaluator, in the requirement's namespace/scope. */
  recordReads?: RequirementRecordRead[];
  executionSafetyReads?: RequirementExecutionSafetyRead[];
  /** Completion advice; Core verifies each original Job and immutable obligation before waiting. */
  wait?: { executionIds: string[] };
}
export interface RequirementRecordRead {
  key: string;
  /** A missing record is also a checked read; it must remain missing at commit. */
  revision: string | null;
  originStoreId: string | null;
}
export interface RunRecord {
  /** The original protocol anchor can outlive its visible conversation turn. */
  transcriptExcluded?: true;
  /** A context maintenance command that does not create a conversation turn. */
  compressionReset?: true;
  /** Exact original child carrier, including verified report continuation ancestry. */
  carrierExecutionId?: string;
  /** Original dispatch Run for a verified Agent completion continuation. */
  agentContinuationOf?: string;
  continuedFromRunId?: string;
  /** User Turn that owns an automatic Agent summary. The summary retains its actual Run ID. */
  conversationTurnId?: string;
  /** Actual immutable selection captured by the original Run activation transaction. */
  contextSelectionId: string;

  id: string;
  sessionId: string;
  originCommandId: string;
  originStoreId: string;
  rootWorkCommandId: string;
  rootWorkSeq: string;
  status: RunStatus;
  isActive: boolean;
  configuration: Json;
  requirements: RequirementRef[];
  createdAt: number;
  /** Original deadline when one was sealed. Fresh independent Runs have no implicit deadline. */
  deadlineAt: number | null;
  finishedAt: number | null;
  reason: string | null;
}
/** Read-only saved authorization facts. These are never accepted by dispatch as a grant. */
export interface ExecutionAuthorizationObservation {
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
    status: ExecutionStatus;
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
    decision: 'approve' | 'deny' | null;
    optionId?: string;
    optionKind?: 'once' | 'scope';
    presentation?: { label: string; details: readonly string[] };
  };
}
export interface ExecutionRecord {
  /** Display only. The original spawn's first dispatch fixes its position among siblings. */
  agentSpawnDisplay?: { dispatchId: string; childSessionId: string; iconSlot: number };
  /** Read-only projection of the original Run. Never used for dispatch. */
  mcpDisplay?: { server: string; tool: string; appId?: string };
  /** Private Store fact for Model execution. Tool authorization has its own observation. */
  modelDispatched?: boolean;
  authorization?: ExecutionAuthorizationObservation;
  resultAcceptance: {
    runId: string | null;
    selectionId: string;
    sourceId: string;
    resultRevision: string;
  } | null;
  interactionBinding: { interactionId: string; decisionRevision: string | null } | null;
  childSessionId: string | null;
  childConfiguration: ChildConfiguration | null;
  afterTurn?: Json | null;
  id: string;
  sessionId: string;
  runId: string | null;
  originCommandId: string;
  originStoreId: string;
  rootWorkCommandId: string;
  rootWorkSeq: string;
  parentExecutionId: string | null;
  cancelWithParent: boolean;
  stepId: string;
  callId: string;
  attempt: number;
  kind: 'model' | 'tool' | 'job';
  definitionId: string;
  definitionVersion: string;
  status: ExecutionStatus;
  input: Json;
  decisionSource: Json;
  result: Json;
  ownerGeneration: string;
  cancelRequestedAt: number | null;
  resultRevision: string;
  reference: Json;
  delivery: 'pending' | 'consumed' | 'suppressed' | null;
  deliveryReason: string | null;
  deliveryTargetSessionId: string | null;
  contextSelectionId: string | null;
  requirements: RequirementRef[];
  recoveryManifest?: Json | null;
}
export const USER_STOPPED_UNDISPATCHED_TOOL = '用户停止了上一轮，此工具未执行';

export interface ToolCall {
  id: string;
  name: string;
  arguments: string;
  /** Exact Model presentation, never execution authority. Retained for current history replay. */
  model?: {
    name: string;
    parameters?: { path: string[]; name: string }[];
    /** Original public MCP request. Internal IDs and arguments remain the execution authority. */
    mcpEnvelope?: string;
    error?:
      | 'invalid_tool_arguments'
      | 'tool_not_available'
      | 'source_not_found'
      | 'ambiguous_source';
  };
}

export interface ModelInputIdentity {
  executionId: string;
  sessionId: string;
  rootSessionId: string;
  runId: string | null;
  originCommandId: string;
  rootWorkCommandId: string;
  rootWorkSeq: string;
  attempt: number;
  status: ExecutionStatus;
  confirmation: 'succeeded' | 'unconfirmed';
  modelId: string;
}
export interface ModelInputPage {
  storeId: string;
  sessionId: string;
  rootSessionId: string;
  items: (ModelInputIdentity & { seq: string })[];
  highWaterSeq: string;
  upperSeq: string;
  nextAfterSeq: string | null;
  snapshotCursor: string;
}
/** Internal sealed read; raw references and original subject are never public Inspector DTOs. */
export interface StoredModelOutput {
  storeId: string;
  originStoreId: string;
  identity: ModelInputIdentity;
  subjectId: string;
  snapshotCursor: string;
  output: import('../model-output').ModelOutputReference | null;
  content: string;
  reasoning: string;
  toolCalls: ToolCall[];
  complete: boolean;
}
export interface StoredModelInput {
  /** Permission-owned model call, authenticated under the same read snapshot. */
  authorizationCheck: { sourceIds: [string, string] } | null;
  storeId: string;
  originStoreId: string;
  identity: ModelInputIdentity;
  input: Json;
  receiptInputHash: string | null;
  metadata: Json | null;
  dispatchAuthorization: Json | null;
  subjectId: string;
  snapshotCursor: string;
}
export interface MessageContent {
  /** The first nonempty channel observed from this exact Model stream. */
  firstOutput?: 'content' | 'reasoning' | 'tool_calls';
  /** Exact sealed output; content is an explicitly incomplete preview when present. */
  modelOutput?: import('../model-output').ModelOutputReference;
  contextSelectionId?: string;
  originCommandId?: string;
  inputKind?: 'input.steer' | 'input.follow_up' | 'interaction.answer';
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  images?: InputImage[];
  files?: InputFileReference[];
  toolCalls?: ToolCall[];
  toolCallId?: string;
  sourceIds?: string[];
}
export interface MessageRecord extends MessageContent {
  /** Internal selected-context projection of a rolled-back model step, never ordinary conversation history. */
  modelStepProjection?: true;
  /** Display-only delivery proof for the original asynchronous answer. */
  answerDeliveryKind?: 'input.steer' | 'input.follow_up';
  /** UTF-8 length of the persisted inline thinking prefix while the Model is streaming. */
  inlineReasoningBytes?: string;
  /** Store-recorded first publication time in epoch milliseconds; absent for unverifiable history. */
  createdAt?: number;
  /** Read-only ordinary Agent mail presentation; never execution authority. */
  agentMessage?: {
    messageId: string;
    sourceSessionId: string;
    sourceExecutionId: string;
    name: string;
    contentComplete: boolean;
  };
  /** Deterministic transcript projection only, never a Model or tool input. */
  childBatchSummary?: {
    parentRunId: string;
    counts: { succeeded: number; failed: number; cancelled: number; outcome_unknown: number };
    members: {
      executionId: string;
      childSessionId: string;
      name: string;
      outcome: 'succeeded' | 'failed' | 'cancelled' | 'outcome_unknown';
      content?: string;
      contentTruncated?: true;
      reason?: string;
    }[];
  };
  /** Read-only provenance of one accepted child result; never execution authority. */
  agentResult?: {
    sourceId: string;
    executionId: string;
    resultRevision: string;
    childSessionId: string;
    childRunId: string | null;
    /** Verified original dispatch Run for an automatically delivered result. */
    parentRunId?: string;
    /** User Turn that owned the automatic summary at report admission. */
    conversationTurnId?: string;
    name: string;
    outcome: 'succeeded' | 'failed' | 'cancelled' | 'outcome_unknown';
    contentComplete: boolean;
    /** Distinct terminal children of the original dispatch Run, in dispatch order. */
    completionBatch?: {
      executionId: string;
      childSessionId: string;
      name: string;
      outcome: 'succeeded' | 'failed' | 'cancelled' | 'outcome_unknown';
      reason?: string;
    }[];
  };
  /** Read-only proof from the original compression attempt or terminal Run. */
  compression?: {
    id: string;
    trigger: 'manual' | 'automatic';
    status: 'running' | 'completed' | 'failed' | 'cancelled' | 'unpublished';
    reason?: string;
    /** Before and after estimates copied from the published compression point. */
    accounting?: import('@kite-ai/trajectory').CompressionAccounting;
  };
  id: string;
  sessionId: string;
  runId: string | null;
  seq: string;
  status: 'complete' | 'incomplete';
}
export interface ChangeEvent {
  cursor: string;
  sessionId: string | null;
  objectId: string;
  type: string;
  revision: string;
  payload: Json;
}
export interface ExtensionRecord {
  /** Sealed Fork history/derivation; cannot grant original executable-plan authority. */
  forkProvenance?: Json | null;
  extensionId: string;
  sessionId: string;
  key: string;
  revision: string;
  contentType: string;
  contentVersion: number;
  originStoreId: string | null;
  value: Json;
}
export interface ExtensionRecordWrite {
  key: string;
  expectedRevision: string | null;
  contentType: string;
  contentVersion: number;
  value: Json;
  executable?: true;
}
export type OperationRequest =
  | { kind: 'tool' | 'job'; definitionId: string; definitionVersion: string; input: Json }
  | { kind: 'agent'; configurationId: string; input: Json };
export interface ChildConfigurationRecordRead {
  extensionId: string;
  key: string;
  revision: string | null;
  originStoreId: string | null;
  digest: string;
}
export interface ChildConfiguration {
  id: string;
  version: string;
  snapshot: Json;
  /** Trusted Runtime observations, sealed with the original carrier; never extension input. */
  recordReads?: ChildConfigurationRecordRead[];
}
export interface ChildRunActivation {
  command: CommandRecord;
  session: SessionRecord;
  run: RunRecord;
}

export interface ExecutionOutputRecord {
  executionId: string;
  seq: string;
  throughSeq: string;
  stream: 'stdout' | 'stderr' | 'progress';
  content: string;
  /** null only when a coalesced gap was clipped and its exact byte count is unavailable. */
  droppedBytes: string | null;
}
export interface ExecutionOutputPage {
  items: ExecutionOutputRecord[];
  highWaterSeq: string;
}
export interface OperationRef {
  childSessionId?: string;
  commandId: string;
  sessionId: string;
  originStoreId: string;
  extensionId: string;
  key: string;
  executionId: string | null;
}
export interface RecoveryReport {
  sessionId: string;
  storeId: string;
  previousGeneration: string;
  generation: string;
  interruptedRunIds: string[];
  settledExecutionIds: string[];
  unknownExecutionIds: string[];
  cancelledExecutionIds: string[];
  partialMessageIds: string[];
  snapshotCursor: string;
}
export interface StartupRecoveryTarget {
  sessionId: string;
  ownerGeneration: string;
  /** Only a root Run is eligible for automatic resume. */
  runId: string | null;
  hasActiveChild?: true;
}
export interface SessionReconciliation {
  storeId: string;
  sessionId: string;
  outcome: 'owner_held' | 'unchanged' | 'reconciled';
  commandId: string | null;
  report: RecoveryReport | null;
}
export interface SessionView {
  session: SessionRecord;
  /** Actual terminal model receipt totals for this Store/session, independent of context forecasting. */
  sessionUsage?: import('../token-usage').RecordedTokenUsage;
  forkOrigin?: { sourceSessionId: string; sourceUpperSeq: string };
  forkModel?: { modelId: string; reasoningEffort?: import('@kite-ai/ai').ReasoningEffort };
  compressionContextUsage?: {
    modelId: string;
    contextSelectionId: string;
    totalInputTokens: number;
    contextWindowTokens?: number;
  };
  runs: RunRecord[];
  executions: ExecutionRecord[];
  messages: MessageRecord[];
  snapshotCursor: string;
  storeId: string;
}
export type SessionStateExecution = Pick<
  ExecutionRecord,
  | 'mcpDisplay'
  | 'id'
  | 'sessionId'
  | 'runId'
  | 'originStoreId'
  | 'rootWorkCommandId'
  | 'rootWorkSeq'
  | 'parentExecutionId'
  | 'childSessionId'
  | 'cancelWithParent'
  | 'callId'
  | 'kind'
  | 'definitionId'
  | 'definitionVersion'
  | 'status'
  | 'cancelRequestedAt'
  | 'resultRevision'
  | 'delivery'
  | 'deliveryReason'
  | 'decisionSource'
  | 'result'
> & {
  input?: Json;
  authorization?: Pick<ExecutionAuthorizationObservation, 'dispatched' | 'check'>;
};

export type SessionState = Omit<SessionView, 'runs' | 'executions'> & {
  runs: Omit<RunRecord, 'requirements'>[];
  executions: SessionStateExecution[];
};
export type SessionHistoryEntry = {
  id: string;
  runId: string | null;
  firstSeq: string;
  lastSeq: string;
  count: number;
};
export class AgentError extends Error {
  readonly code: string;
  readonly retryable: boolean;
  constructor(code: string, message: string = code, retryable = false, options?: ErrorOptions) {
    super(message, options);
    this.name = 'AgentError';
    this.code = code;
    this.retryable = retryable;
  }
}

/** Immutable bytes and an explicit original authorization scope. Hashes are not read capabilities. */
export type ArtifactScope = { kind: 'session' | 'execution' | 'message'; id: string };
export interface ArtifactReference {
  id: string;
  storeId: string;
  sessionId: string;
  subjectId: string;
  scope: ArtifactScope;
  hash: string;
  size: string;
  mediaType: string;
}

/** A selected image is data; its reference confers no tool or filesystem permission. */
export interface InputImage {
  name: string;
  reference: ArtifactReference & {
    scope: { kind: 'session'; id: string };
    mediaType: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif';
  };
}

export interface InputFileReference {
  name: string;
  uri: string;
  /** The URI is display data. Only imported files carry a stored reference. */
  reference?: ArtifactReference & { scope: { kind: 'session'; id: string } };
}

export interface HostControlState {
  revision: string;
  record: HostMutationRecord | null;
}
export type HostMutationKind =
  | 'permission.grants.clear'
  | 'permission.mode'
  | 'workspace.trust'
  | 'config.user.write'
  | 'config.workspace.write'
  | 'config.repair'
  | 'credential.put'
  | 'credential.revoke';
export interface HostMutationRecord {
  id: string;
  originStoreId: string;
  subjectId: string;
  kind: HostMutationKind;
  scope: string;
  requestDigest: string;
  safeRequest: Json;
  state: 'pending' | 'applied' | 'failed' | 'outcome_unknown';
  receipt: Json;
}
export interface PermissionGrant {
  /** Root inspecting a shared MCP grant. This directory marker cannot authorize a call. */
  familyRootSessionId?: string;
  ruleId: string;
  contractId: string;
  scope: Json;
  scopeDigest: string;
  bindings: readonly import('../permission-grants').CapabilityBinding[];
  presentation: import('../permission-grants').GrantCandidate['presentation'];
  id: string;
  originStoreId: string;
  sessionId: string;
  workspaceId: string;
  kind: string;
  definitionId: string;
  definitionVersion: string;
  inputDigest: string;
  interactionId: string;
  decisionRevision: string;
  executionId: string;
}
export interface PermissionGrantPage {
  storeId: string;
  sessionId: string;
  revision: string;
  items: { seq: string; grant: PermissionGrant }[];
  highWaterSeq: string;
  upperSeq: string;
  nextAfterSeq: string | null;
  snapshotCursor: string;
}

export type InteractionKind = 'approval' | 'question' | 'plan_review';
export type InteractionAnswer =
  | { kind: 'approval'; decision: 'approve'; optionId: string }
  | { kind: 'approval'; decision: 'deny' }
  | { kind: 'question'; answers: Json }
  | {
      kind: 'plan_review';
      decision: 'approve' | 'deny' | 'revise';
      feedback?: string;
      asUserMessage?: true;
    };
export interface InteractionRecord {
  /** Private permission observation; never a Tool grant or public answer field. */
  informationPermission?: InformationPermissionStamp;
  id: string;
  originStoreId: string;
  sessionId: string;
  runId: string | null;
  executionId: string;
  attempt: number;
  presentationSessionId: string;
  ancestry: string[];
  subjectId: string;
  kind: InteractionKind;
  definitionId: string;
  definitionVersion: string;
  inputDigest: string;
  policyRevision: string;
  requiredRefs: RequirementRef[];
  source: Json;
  request: Json;
  answer: InteractionAnswer | null;
  revision: string;
  acceptedDecisionRevision: string | null;
  state: 'pending' | 'answered' | 'cancelled';
}
export interface InteractionPage {
  interactions: InteractionRecord[];
  nextAfterId: string | null;
  snapshotCursor: string;
}

export interface InputApplication {
  command: CommandRecord;
  run: RunRecord;
  message: MessageRecord;
  supersededExecutionIds: string[];
}
export interface PendingInputQueuePage {
  commands: CommandRecord[];
  orders: string[];
  nextAfterOrder: string | null;
  revision: string;
  snapshotCursor: string;
}
export interface PendingInputPage {
  commands: CommandRecord[];
  nextAfterSeq: string | null;
  snapshotCursor: string;
}

/** Private immutable queue identity. Body access still requires the original Artifact scope. */
export interface AfterTurnAuthorization {
  revision: string;
  controlReads?: readonly import('./port').PermissionControlRead[];
  reuseForDelivery?: true;
}
interface AgentMessageIdentity {
  id: string;
  seq: string;
  originStoreId: string;
  sourceSessionId: string;
  sourceExecutionId: string;
  targetSessionId: string;
  targetRunId: string | null;
  contextSelectionId: string;
  state: 'pending_sender' | 'accepted' | 'received' | 'rejected' | 'outcome_unknown';
  receivedMessageId: string | null;
  receivedSourceId: string | null;
  receivedRunId: string | null;
  receivedContextSelectionId: string | null;
}
export type AgentMessageSender =
  | { name: string; relation: 'parent' }
  | { name: string; relation: 'child'; ordinal: number };
export type AgentMessage = AgentMessageIdentity &
  (
    | { kind: 'message'; body: ArtifactReference; result: null; sender?: AgentMessageSender }
    | {
        kind: 'result';
        body: null;
        result: { executionId: string; resultRevision: string };
      }
  );
export interface AgentMessagePage {
  storeId: string;
  sessionId: string;
  items: AgentMessage[];
  upperSeq: string;
  highWaterSeq: string;
  nextAfterSeq: string | null;
  snapshotCursor: string;
  /** Observation of committed inbox messages, not Model-prepared acknowledgment. */
  receivedSeq: string;
}

export interface ContextSelection {
  id: string;
  sessionId: string;
  previousSelectionId: string | null;
  boundaryMessageId: string | null;
  boundarySeq: string;
  tailFromSeq: string;
  ranges: { afterSeq: string; throughSeq: string }[];
}
export type AgentCompletionProgress = { dispatchRunId: string; remaining: number };
export type AgentSummaryScope = {
  dispatchRunId: string;
  pending: boolean;
  assignment?: string;
  request?: string;
  adjustment?: string;
};

export interface ResultContextSource {
  id: string;
  seq: string;
  sessionId: string;
  createdSelectionId: string;
  executionId: string;
  resultRevision: string;
  originStoreId: string;
  inclusion: 'automatic' | 'explicit';
  result: Json;
  /** Outstanding reports in the dispatch or its verified batch at admission. */
  agentCompletion?: AgentCompletionProgress;
  /** Frozen scope of the collaboration at this Source's admission. */
  agentSummaryScope?: AgentSummaryScope;
}
export interface SelectedContextPage {
  compression?: CompressionRecord;
  selection: ContextSelection;
  highWaterSeq: string;
  messages: MessageRecord[];
  resultSources: ResultContextSource[];
  nextAfterSeq: string | null;
  nextAfterSourceId: string | null;
  snapshotCursor: string;
}

export interface PendingRunIntake {
  inputs: PendingInputQueuePage;
  jobResults: { contextSelectionId: string; page: PendingJobResultPage };
}

export interface PendingJobResultPage {
  jobs: {
    executionId: string;
    resultRevision: string;
    originStoreId: string;
    contextSelectionId: string;
    completedCursor: string;
  }[];
  nextAfterCursor: string | null;
  highWaterCursor: string;
  snapshotCursor: string;
}

/** Immutable causal mutation facts, not a second execution outcome authority. */
export interface MutationFact {
  supersededBy?: { executionId: string; seq: string; hash: string };
  executionId: string;
  seq: string;
  descriptor: Json;
  status: ExecutionStatus;
  resultRevision: string;
  result: Json;
  check: {
    outcome: 'passed' | 'failed' | 'inconclusive' | 'superseded';
    executionId: string;
    evidence: Json;
  } | null;
}
export interface MutationFactPage {
  facts: MutationFact[];
  headRevision: string | null;
  nextAfterSeq: string | null;
  highWaterSeq: string;
}

export interface AgentSummary {
  waitingInteractionId: string | null;
  ref: OperationRef;
  seq: string;
  executionId: string;
  status: ExecutionStatus;
  attempt: number;
  originCommandId: string;
  parentExecutionId: string | null;
  rootSessionId: string;
  rootWorkCommandId: string;
  rootWorkSeq: string;
  childSessionId: string;
  contextSelectionId: string;
  run: { id: string; status: RunStatus; isActive: boolean; deadlineAt: number | null } | null;
}
export interface AgentSummaryPage {
  storeId: string;
  sessionId: string;
  rootSessionId: string;
  extensionId: string;
  items: AgentSummary[];
  upperSeq: string;
  highWaterSeq: string;
  nextAfterSeq: string | null;
  snapshotCursor: string;
}

export type BackgroundRun = Pick<
  RunRecord,
  | 'id'
  | 'carrierExecutionId'
  | 'sessionId'
  | 'originCommandId'
  | 'originStoreId'
  | 'rootWorkCommandId'
  | 'rootWorkSeq'
  | 'contextSelectionId'
  | 'status'
  | 'isActive'
  | 'createdAt'
  | 'deadlineAt'
  | 'finishedAt'
  | 'reason'
>;
export type BackgroundExecution = Omit<
  ExecutionRecord,
  | 'input'
  | 'decisionSource'
  | 'result'
  | 'reference'
  | 'childConfiguration'
  | 'afterTurn'
  | 'requirements'
  | 'recoveryManifest'
  | 'resultAcceptance'
  | 'interactionBinding'
> & { rootSessionId: string; cancelRequested: boolean };
export interface BackgroundExecutionItem {
  seq: string;
  /** Read-only identity of the directly owning Tool, verified in the original execution scope. */
  sourceTool?: {
    id: string;
    definitionId: string;
    definitionVersion: string;
    background?: boolean;
    /** Stable collaborator target from the original builtin spawn command. */
    agentTarget?: string;
    /** The original Shell Tool returned its session while the exact Job was still active. */
    continued?: true;
  };
  execution: BackgroundExecution;
  session: SessionRecord;
  rootSession: SessionRecord;
  run: BackgroundRun | null;
  childRun: BackgroundRun | null;
  childSession: SessionRecord | null;
}
export interface BackgroundExecutionPage {
  storeId: string;
  items: BackgroundExecutionItem[];
  highWaterSeq: string;
  upperSeq: string;
  nextAfterSeq: string | null;
  snapshotCursor: string;
}

/** Read-only activity facts captured with the directory page, never execution authority. */
export interface SessionDirectoryActivity {
  /** Last persisted message update time; control changes and observation do not advance it. */
  updatedAt: number | null;
  /** This Session has a persisted successful create receipt; the path may no longer exist. */
  hasCreatedWorktree?: boolean;
  /** Current root lock observation for an unfinished Run; neither liveness nor cleanup proof. */
  executionOwner?: 'held' | 'unheld' | 'unknown';
  run: {
    id: string;
    status: RunRecord['status'];
    isActive: boolean;
    /** Latest local user message or fork time, independent of Run completion. */
    sortAt?: number;
  } | null;
  queued: boolean;
  pendingInteractions: number;
}
export interface SessionDirectoryPage {
  storeId: string;
  items: {
    seq: string;
    session: SessionRecord;
    activity: SessionDirectoryActivity;
    /** Unique visible successful create provenance for this project's root; navigation only. */
    worktreeSource?: { sessionId: string; workspaceId: string };
  }[];
  highWaterSeq: string;
  upperSeq: string;
  nextAfterSeq: string | null;
  snapshotCursor: string;
}
export interface WorkspaceDirectoryPage {
  storeId: string;
  items: { seq: string; workspace: WorkspaceRecord }[];
  highWaterSeq: string;
  upperSeq: string;
  nextAfterSeq: string | null;
  snapshotCursor: string;
}

export type SessionExportSection =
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
export interface SessionExportManifest {
  version: 1;
  storeId: string;
  rootSessionId: string;
  readInstanceId: string;
  snapshotCursor: string;
  dataVersion: string;
  sections: { section: SessionExportSection; highWaterSeq: string; count: string }[];
  excluded: string[];
  contentMedia: 'sqlite-records-and-original-scope-artifact-references';
}
export interface SessionExportPage {
  storeId: string;
  rootSessionId: string;
  section: SessionExportSection;
  snapshotCursor: string;
  upperSeq: string;
  records: {
    section: SessionExportSection;
    seq: string;
    sessionId: string;
    id: string;
    record: Json;
  }[];
  nextAfterSeq: string | null;
}
export interface SessionExportCompletion {
  manifest: SessionExportManifest;
  verified: true;
  contentMedia: SessionExportManifest['contentMedia'];
}

export interface SessionExportTextPage {
  storeId: string;
  rootSessionId: string;
  section: SessionExportSection;
  seq: string;
  field: string;
  afterByte: string;
  byteLength: string;
  contentBase64: string;
  nextAfterByte: string | null;
}

export interface ForkNamespaceReport {
  extensionId: string;
  contentType: string;
  contentVersion: number;
  mode: 'copy' | 'rebuild' | 'omit';
  ruleVersion: string | null;
  copied: number;
  rebuilt: number;
  omitted: number;
}
export interface ForkNamespacePage {
  snapshotCursor: string;
  dataVersion: string;
  sourceUpperSeq: string;
  selectedMessages: { id: string; seq: string; sourceIds: string[] }[];
  records: {
    seq: string;
    extensionId: string;
    key: string;
    revision: string;
    contentType: string;
    contentVersion: number;
    originStoreId: string | null;
    rawDigest: string;
    rawText: string | null;
    forkProvenance: Json | null;
  }[];
  nextAfterSeq: string | null;
}
export interface ForkNamespacePlan {
  sourceUpperSeq: string;
  selectedMessagesDigest: string;
  sources: Omit<ForkNamespacePage['records'][number], 'rawText'>[];
  writes: {
    extensionId: string;
    key: string;
    contentType: string;
    contentVersion: number;
    rawText: string;
    mode: 'copy' | 'rebuild';
    ruleVersion: string;
    extensionVersion: string;
    sourceKeys: string[];
    schema: JsonSchema;
    readonlyProof?: ForkReadonlyProof;
  }[];
  report: ForkNamespaceReport[];
}

export interface JobRecoveryLease {
  kind: 'job_reconciliation';
  id: string;
  sessionId: string;
  instanceId: string;
  generation: string;
  commandId: string;
  executionId: string;
  resultRevision: string;
}
export interface JobReconciliationInput {
  expectedStoreId: string;
  commandId: string;
  subjectId: string;
  sessionId: string;
  executionId: string;
  expectedResultRevision: string;
}
export interface JobReconciliationReceipt {
  executionId: string;
  resultRevision: string;
  outcome: 'verified' | 'unresolved';
  supervision: 'ended' | 'running' | 'unknown';
  result: Json | null;
  evidence: Json;
  reason: string | null;
  evidenceSource: 'adapter_reconcile';
}

export interface RunResumeInput {
  expectedStoreId: string;
  commandId: string;
  subjectId: string;
  sessionId: string;
  runId: string;
  expectedOwnerGeneration: string;
  modelSelection?: { modelId: string; reasoningEffort?: ReasoningEffort };
}
export interface RunResumeCheckpoint {
  boundary: 'before_model_dispatch' | 'tool_calls' | 'completion';
  bindingDigest: string;
  contextSelectionId: string;
  initializationState: 'unstarted' | 'started' | 'completed';
  /** Atomic closure of the selected Run and its original child carriers. */
  groupDigest?: string;
}
/** Private bounded identity directory; it never grants recovery or dispatch authority. */
export interface RunResumeExecutionPageInput {
  expectedStoreId: string;
  subjectId: string;
  sessionId: string;
  runId: string;
  modelExecutionId: string;
  kind: 'prior_models' | 'model_tools';
  afterRowid?: string;
}
export interface RunResumeExecutionPage {
  /** A private lookup hint. The caller still verifies the Command and Tool receipts. */
  items: { executionId: string; cursor: string; cancellationCommandId?: string }[];
  nextCursor: string | null;
}
export interface RunResumeState {
  command: CommandRecord | null;
  run: RunRecord;
  originalCommand: CommandRecord;
  session: SessionRecord;
  /** Latest Model plus all validated zero-dispatch planned executions, in original row order. */
  executions: ExecutionRecord[];
  /** Unconsumed interactions from the same verified frontier as the executions. */
  interactions?: InteractionRecord[];
  checkpoint: RunResumeCheckpoint | null;
  requirementsInitialized: boolean;
  /** Parent before child; terminal ancestors supply bindings but never execute again. */
  children?: RunResumeChild[];
}
export interface RunResumeChild {
  parentRunId: string;
  carrier: ExecutionRecord;
  session: SessionRecord;
  command: CommandRecord;
  state: RunResumeState | null;
}
export interface RunResumeLease {
  kind: 'run_resume';
  id: string;
  sessionId: string;
  instanceId: string;
  generation: string;
  commandId: string;
  runId: string;
  originalOwnerGeneration: string;
}

/** Metadata-only diagnostics. These records never authorize execution or carry event payloads. */
export type SessionLogCategory =
  | 'command'
  | 'run'
  | 'execution'
  | 'interaction'
  | 'message'
  | 'context'
  | 'extension'
  | 'session'
  | 'other';
export interface SessionLogDetails {
  kind?: 'model' | 'tool' | 'job';
  definitionId?: string;
  definitionVersion?: string;
  commandId?: string;
  runId?: string;
  executionId?: string;
  interactionId?: string;
  attempt?: number;
  /** Append-time policy facts only; a policy source id is not an Execution id. */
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
}
export interface SessionLogEntry {
  cursor: string;
  sessionId: string;
  objectId: string;
  type: string;
  revision: string;
  occurredAt: number | null;
  category: SessionLogCategory;
  recordedStatus: string | null;
  summary: string;
  details: SessionLogDetails;
  modelExecutionId: string | null;
}
export interface SessionLogPage {
  storeId: string;
  sessionId: string;
  upperCursor: string;
  nextAfterCursor: string | null;
  replayFloor: string;
  snapshotCursor: string;
  entries: SessionLogEntry[];
  complete: boolean;
}

/** Only exact selected Fork aliases; original identities and complete persisted parts. */
export interface ForkSourceMessage extends MessageRecord {
  /** Model attachment references projected from the exact original bindings when requested by Files. */
  modelInputFiles?: readonly InputFileReference[];
  parts: readonly {
    ordinal: number;
    kind: string;
    contentVersion: number;
    revision: string;
    value: Json;
  }[];
}
