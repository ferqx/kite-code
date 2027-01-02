import type { ContextSource, SourceRequest } from '../context';
import type { PermissionControlRead } from '../storage/port';
import type {
  ArtifactScope,
  ExecutionOutputPage,
  ExecutionStatus,
  ExtensionRecord,
  ExtensionRecordWrite,
  InteractionAnswer,
  InteractionKind,
  Json,
  JsonSchema,
  OperationRef,
  OperationRequest,
  RequirementEvaluation,
  RequirementRef,
  RunStatus,
} from '../storage/types';
import type { AgentOperationView } from './task/port';

export type { PermissionControlRead } from '../storage/port';
export type {
  ExecutionOutputPage,
  ExtensionRecord,
  ExtensionRecordWrite,
  Json,
  JsonSchema,
  OperationRef,
  OperationRequest,
} from '../storage/types';
export type { AgentOperationView } from './task/port';

export interface ArtifactRef {
  id: string;
  mediaType: string;
  size: string;
  scope?: ArtifactScope;
}
export interface ArtifactReader {
  read(ref: ArtifactRef): Promise<Uint8Array>;
}
export interface ArtifactWriter extends ArtifactReader {
  publish(input: { key: string; content: Uint8Array; mediaType: string }): Promise<ArtifactRef>;
}
export interface ToolResult {
  outcome: 'succeeded' | 'failed' | 'cancelled' | 'outcome_unknown';
  content: string;
  details?: Json;
  /** Only a succeeded Tool's top-level result can stop its original work and
   * attached descendants. Job/standalone Action results and nested data do not
   * control another Run. Existing effects are retained; new user work is independent. */
  control?: { kind: 'stop_work' };
  artifactRefs?: ArtifactRef[];
  /** Complete UTF-8 Model body; Core must verify original scope and read to successful EOF. */
  modelContent?: { kind: 'artifact'; reference: ArtifactRef; encoding: 'utf-8' };
  /** Immutable visual results from this exact Tool Execution, never human input. */
  modelImages?: ArtifactRef[];
}
export interface ToolContext extends ActionContext {
  /** Recheck this execution's authority immediately before a queued remote call. */
  verifyDispatch?(input: Json): Promise<void>;
  /** Opaque identity shared only by calls issued in one model response. */
  readonly decisionBatch?: object;
  /** Trusted step snapshot for the source directory only. */
  readonly mcpDirectorySnapshot?: Json;
  /** Sealed local discovery intent. Never authorizes a connection or a remote invocation. */
  readonly mcpSearch?: import('../runtime/tool-discovery').ToolFilter & { type?: string };
  readonly discovery?: import('../runtime/tool-discovery').DiscoveryCatalogue;
  /** Private by construction: the host derives this from the sealed Model response, not Tool input. */
  readonly fileEditBatch?: import('../file-edit-batch-plan').FileEditBatchPlan;
  readonly runId: string | null;
  /** Frozen input budget of the model that uses this Tool result, when known. */
  readonly modelInputTokenLimit?: number;
  /** Frozen total host capacities, not free slots or dispatch permission. */
  readonly resourceCapacity: ResourceCapacity;
  /** Final Store-accepted dispatch evidence; this metadata never grants permission itself. */
  readonly dispatchAuthorization?: NonNullable<JobContext['dispatchAuthorization']> & {
    /** Only the current Tool's single-use action review was verified in dispatch. */
    readonly actionReviewed?: true;
    /** Scope of the reusable grant validated in the final Store dispatch transaction; null means no grant used. */
    readonly acceptedGrant?: { readonly contractId: string; readonly scope: Json } | null;
  };
  reportProgress(update: Json): void;
  /** Persist a question for this exact live attempt and return its accepted information. */
  requestInput(request: Json): Promise<Json>;
  /** Present only for the trusted root question leaf; returns a persisted question ID. */
  postQuestion?(request: Json): Promise<string>;
  postQuestions?(requests: readonly Json[]): Promise<string[]>;
  /** Information from the exact live attempt; plan review is not a Tool permission grant. */
  requestInteraction(input: { kind: 'question' | 'plan_review'; request: Json }): Promise<Json>;
}
export interface ResourceCapacity {
  /** Host-configured total permits for the shared model slot; absent if not limited. */
  readonly model?: number;
  readonly process: number;
}
export interface ResourceRequest {
  /** Legacy snapshot field. No longer schedules an exclusive lock. */
  serial?: { scope: 'runtime' | 'workspace' | 'session'; key: string };
  slot?: 'model' | 'process';
}
export interface ToolDefinition {
  readonly id: string;
  readonly version: string;
  readonly description: string;
  readonly inputSchema: JsonSchema;
  /** Pure Model presentation. Internal identity, input and permission contracts stay unchanged. */
  readonly model?: {
    readonly name: string;
    readonly snakeCase?: boolean;
    /** Internal property paths to public names; array items use `*`. Opaque JSON is untouched. */
    readonly parameterNames?: Readonly<Record<string, string>>;
    readonly hidden?: boolean;
    /** Restrict a public entry without removing the original internal control contract. */
    readonly omitParameters?: readonly string[];
    readonly requiredParameters?: readonly string[];
    /** Explicit public input surface in internal field names. Core still validates inputSchema. */
    readonly inputSchema?: JsonSchema;
    /** Version of the owner's pure result presentation; original results remain durable. */
    readonly resultVersion?: string;
  };
  /** Model history only. Receives a frozen copy and, when present, the verified complete
   * artifact body. Return undefined for unsupported results; never infer new facts. */
  formatModelResult?(input: {
    readonly result: ToolResult;
    readonly body?: string;
  }): string | undefined;
  readonly resources?: ResourceRequest;
  /** Trusted I/O factory opt-in: an observation may discover new host project instructions.
   * Existing decision sources and all permissions still require fresh verification. */
  readonly contextDiscovery?: 'read_only';
  /** Trusted durable continuation contract. resume must reuse original operation keys;
   * it must not repeat external effects. Captured before the original dispatch. */
  readonly recovery?: { readonly version: string };
  resume?(input: Json, context: ToolContext): Promise<ToolResult>;
  execute(input: Json, context: ToolContext): Promise<ToolResult>;
}
export interface JobHandle {
  readonly reference: Json;
}
/** Failed admission: an original handle must be observed and disposed without
 * recording running. An absent handle certifies no external dispatch occurred. */
export class JobStartError extends Error {
  readonly handle: JobHandle | undefined;
  constructor(handle: JobHandle | undefined, code = 'job_start_failed', options?: ErrorOptions) {
    super(/^[a-z][a-z0-9_]{1,80}$/.test(code) ? code : 'job_start_failed', options);
    this.name = 'JobStartError';
    this.handle = handle;
  }
}
export interface JobContext {
  readonly rootWorkCommandId?: string;
  /** Scoped write-only result publication for opted-in adapters. */
  readonly resultArtifacts?: Pick<ArtifactWriter, 'publish'>;
  readonly sessionId: string;
  readonly executionId: string;
  readonly signal: AbortSignal;
  /** Actual final dispatch metadata, after the owned Store transaction accepted it.
   * It explains the trusted host's decision; it never independently grants execution. */
  readonly dispatchAuthorization?: {
    readonly revision: string;
    /** Accepted evidence reviewed the prepared risk material; never set for timeout continuation. */
    readonly materialReviewed?: true;
    /** The Store accepted this Job's own human interaction or material review for dispatch. */
    readonly directApproval?: 'human';
    readonly acceptedGrant?: { readonly contractId: string; readonly scope: Json } | null;
    readonly snapshot?: { namespace: string; version: string; data: Json };
  };
}
/** Cold verification has no execution, interaction, or operation-start capabilities. */
export interface JobReconcileContext {
  readonly sessionId: string;
  readonly executionId: string;
  readonly originalStoreId: string;
  readonly originalResultRevision: string;
  readonly originalInput: Json;
  readonly originalCommandId: string;
  readonly operationKey: string;
  readonly definitionId: string;
  readonly definitionVersion: string;
  readonly signal: AbortSignal;
}
export type JobReconcileResult =
  | { status: 'unavailable'; reason: string }
  | {
      status: 'observed';
      result: ToolResult | null;
      supervision: 'ended' | 'running' | 'unknown';
      evidence: Json;
    };
export interface StopConfirmation {
  status: 'stopped' | 'already_finished' | 'requested' | 'failed' | 'unknown';
  details?: Json;
}
export type JobEvent =
  | { type: 'output'; stream: 'stdout' | 'stderr'; content: string }
  | { type: 'output_dropped'; stream: 'stdout' | 'stderr'; bytes: string }
  | { type: 'progress'; value: Json }
  | { type: 'terminal'; result: ToolResult; supervision: 'ended' | 'unknown' };
/** A leaf adapter owns the external mechanism. The host is the only observer and fact writer. */
export interface JobDefinition {
  readonly resultArtifacts?: true;
  readonly id: string;
  readonly version: string;
  readonly description: string;
  readonly inputSchema: JsonSchema;
  readonly resources?: ResourceRequest;
  start(input: Json, context: JobContext): Promise<JobHandle>;
  observe(handle: JobHandle): AsyncIterable<JobEvent>;
  cancel(handle: JobHandle): Promise<StopConfirmation>;
  dispose(handle: JobHandle): Promise<void>;
  /** Explicit, non-secret identity of the implementation that can verify this operation. */
  readonly recovery?: { readonly version: string; readonly configuration: Json };
  reconcile?(reference: Json, context: JobReconcileContext): Promise<JobReconcileResult>;
}
export type { CompletionDirective, CompletionGovernance, MutationGovernance } from './governance';
export type {
  LifecycleAction,
  LifecycleHooks,
  LifecycleObserver,
  ModelSettledEvent,
  ModelStartedEvent,
  RunBoundaryEvent,
  RunSettledEvent,
  RunStartedEvent,
} from './lifecycle';
export interface Extension {
  readonly lifecycle?: import('./lifecycle').LifecycleHooks;
  readonly compression?: import('../context').ContextCompressor;
  readonly mutationGovernance?: import('./governance').MutationGovernance;
  readonly completionGovernance?: import('./governance').CompletionGovernance;
  readonly id: string;
  readonly version: string;
  readonly apiMajor: 1;
  readonly tools?: readonly ToolDefinition[];
  readonly jobs?: readonly JobDefinition[];
  readonly actions?: readonly ActionDefinition[];
  readonly queries?: readonly QueryDefinition[];
  readonly records?: readonly RecordDefinition[];
  /** Pure scoped business contribution. Core inserts returned content as user data. */
  /** Pure evaluator confined to this selected extension namespace. */
  readonly conditions?: NecessaryConditions;
  readonly context?: {
    capture(request: Readonly<SourceRequest>, context: ReadContext): Promise<ContextSource[]>;
    /** Complete requests for one checkpoint and Session; never a cross-checkpoint cache. */
    captureBatch?(
      requests: readonly Readonly<SourceRequest>[],
      context: ReadContext,
    ): Promise<ContextSource[]>;
  };
}
export interface PublicRun {
  /** Actual immutable requirement identities registered on this Run; records alone confer no obligation. */
  readonly requirements: readonly RequirementRef[];
  /** Read-only persisted provenance. Older external readers may omit it. */
  readonly originStoreId?: string;

  id: string;
  sessionId: string;
  status: RunStatus;
  isActive: boolean;
  createdAt: number;
  finishedAt: number | null;
}
export interface PublicExecution {
  /** Actual Tool owner from the original Run's captured registration, never result data. */
  extensionId?: string;
  /** Exact existing controlled child operation, resolved from its original Command/Store record. */
  operationRef?: OperationRef;
  /** Core projects saved dispatch and human-decision facts; adapter results cannot supply them. */
  authorization?: {
    dispatched: boolean;
    human?: { state: 'pending' | 'answered' | 'cancelled'; decision: 'approve' | 'deny' | null };
  };
  resultAcceptance?: import('../storage/types').ExecutionRecord['resultAcceptance'];
  id: string;
  sessionId: string;
  runId: string | null;
  kind: 'model' | 'tool' | 'job';
  status: ExecutionStatus;
  result: Json;
  resultRevision: string;
  /** Core fills these identities from the stored execution, never from the caller's result. */
  originStoreId?: string;
  originCommandId?: string;
  rootWorkCommandId?: string;
  rootWorkSeq?: string;
  parentExecutionId?: string | null;
  definitionId?: string;
  definitionVersion?: string;
  attempt?: number;
  inputDigest?: string;
  /** Exact desensitized source identities captured for this execution's decision. */
  sources?: readonly { id: string; digest: string }[];
  delivery?: 'pending' | 'consumed' | 'suppressed' | null;
  deliveryReason?: string | null;
}
export interface PublicInteraction {
  id: string;
  originStoreId: string;
  sessionId: string;
  runId: string | null;
  executionId: string;
  attempt: number;
  kind: InteractionKind;
  definitionId: string;
  definitionVersion: string;
  inputDigest: string;
  request: Json;
  answer: InteractionAnswer | null;
  revision: string;
  acceptedDecisionRevision: string | null;
  state: 'pending' | 'answered' | 'cancelled';
}
export interface AcceptedInformation {
  interactionId: string;
  originStoreId: string;
  sessionId: string;
  runId: string | null;
  executionId: string;
  attempt: number;
  decisionRevision: string;
  request: Json;
  answer: Exclude<InteractionAnswer, { kind: 'approval' }>;
}
export interface ForkMessageAlias {
  readonly sessionId: string;
  readonly messageId: string;
  readonly seq: string;
}
export interface ForkSourceProjection {
  readonly storeId: string;
  readonly sessionId: string;
  readonly aliases: readonly {
    readonly current: ForkMessageAlias;
    readonly aliases: readonly ForkMessageAlias[];
  }[];
  /** The Files owner can request historical model attachment references for an exact sealed Model. */
  getMessage(
    messageId: string,
    modelExecutionId?: string,
  ): Promise<import('../storage/types').ForkSourceMessage>;
  readonly sources: readonly import('../storage/types').ForkReadonlySource[];
  getExecution(id: string): Promise<PublicExecution | null>;
  getRun(id: string): Promise<PublicRun | null>;
  readModelInput(id: string): Promise<import('../runtime').ModelInputSnapshot>;
  readModelOutput(id: string): Promise<import('../runtime').ModelOutputSnapshot>;
  readonly artifacts: ArtifactReader;
}
export interface ReadContext {
  readonly sessionId: string;
  /** Current caller identity for the built-in visual history reader. Never a source selector. */
  readonly visualHistoryScope?: Readonly<{ storeId: string; subjectId: string }>;
  openForkSourceProjection?(localKey: string): Promise<ForkSourceProjection>;
  readExecutionGroupSafety?(): Promise<import('../storage/types').ExecutionGroupSafety>;
  /** Registers a current dispatch predicate only in an actual Host preparation boundary. */
  requireExecutionGroupQuiescent?(): Promise<import('../storage/types').ExecutionGroupSafety>;
  readRunExecutionSafety?(runId: string): Promise<import('../storage/types').RunExecutionSafety>;
  /** Observes only original keys sealed into this current namespace record at Fork. */
  readForkRecordSources?(localKey: string): Promise<import('../storage/types').ForkRecordSources>;
  getRun(id: string): Promise<PublicRun | null>;
  getExecution(id: string): Promise<PublicExecution | null>;
  /** Pure actual same-Session fact projection; an unaccepted answer is not business approval. */
  getInteraction?(id: string): Promise<PublicInteraction | null>;
  readonly artifacts?: ArtifactReader;
  readonly records: {
    get(key: string): Promise<ExtensionRecord | null>;
    list(options?: {
      afterKey?: string;
      limit?: number;
      contentType?: string;
    }): Promise<ExtensionRecord[]>;
  };
}
export interface OperationOptions {
  /** Agent result is consumed by this caller instead of automatically entering Session context. */
  resultDelivery?: 'caller';
  /** Request only; the trusted Run policy must independently authorize this. */
  continuation?: { kind: 'agent_completion' };

  key: string;
  request: OperationRequest;
  planRecordKey?: string;
  cancellation?: 'attached' | 'detached';
  /** Ordinary Agent delegation may fail before any durable child identity is created. */
  admission?: 'fail_if_full';
}
export interface Operations {
  /** Stable collaborator APIs. Target choice and mutation are sealed in one owned transaction. */
  sendStableAgentMessage?(
    target: string,
    content: string,
  ): Promise<{ name: string; seq: string; duplicateName: boolean } | void>;
  applyAgentCommand?(input: {
    agentId: string;
    kind: 'follow_up' | 'interrupt';
    content?: string;
    expectedWork?: OperationRef;
  }): Promise<import('../storage/agent-collaboration').AgentCommandReceipt>;
  listStableAgents?(options?: {
    agentIds?: string[];
    afterSeq?: string;
    upperSeq?: string;
    limit?: number;
  }): Promise<import('../storage/agent-collaboration').StableAgentPage>;
  readAgentTargets?(
    options: { agentIds: string[] } | { anchor: string },
  ): Promise<readonly { agentId: string; seq: string }[]>;
  waitAgentEvents?(options?: {
    afterSeq?: string;
    waitMs?: number | null;
    workRefs?: OperationRef[];
    /** Built-in wait for exact refs, or the original Run's dispatches when refs are omitted. */
    waitForAll?: true;
  }): Promise<{
    reason: 'events' | 'input' | 'timeout' | 'completed' | 'message';
    events: import('../storage/agent-collaboration').AgentMailboxEvent[];
    dispatches?: { ref: OperationRef; status: PublicExecution['status'] }[];
    nextSeq: string;
    observation?: import('../storage/agent-collaboration').AgentEventObservation;
    historyGap?: true;
  }>;

  readAgentMessageTarget?(
    target: OperationRef | 'parent',
  ): Promise<{ sessionId: string; contextSelectionId: string; targetRunId: string | null }>;
  sendAgentMessage?(
    target: OperationRef | 'parent',
    input: {
      key: string;
      content: string;
      contextSelectionId: string;
      targetRunId?: string;
    },
  ): Promise<{ commandId: string; status: string; receipt: Json }>;
  listAgentMessages?(options?: { afterSeq?: string; upperSeq?: string; limit?: number }): Promise<{
    items: Omit<import('../storage/types').AgentMessage, 'body'>[];
    upperSeq: string;
    highWaterSeq: string;
    nextAfterSeq: string | null;
    snapshotCursor: string;
  }>;
  waitAgentMessages?(options?: {
    afterSeq?: string;
    timeoutMs?: number;
    signal?: AbortSignal;
  }): Promise<{
    reason: 'mail' | 'input' | 'interaction' | 'timeout';
    messageIds: string[];
    highWaterSeq: string;
  }>;
  ensure(options: OperationOptions): Promise<OperationRef>;
  get(ref: OperationRef): Promise<PublicExecution | null>;
  /** Positive evidence that this exact child command was cancelled before an execution existed. */
  cancelledBeforeApply?(ref: OperationRef): Promise<boolean>;
  readAgent(ref: OperationRef): Promise<AgentOperationView>;
  getAgentRef?(key: string): Promise<OperationRef | null>;
  listAgents?(options?: {
    afterSeq?: string;
    upperSeq?: string;
    limit?: number;
  }): Promise<import('../storage/types').AgentSummaryPage>;
  interruptAgent?(
    ref: OperationRef,
    input: { commandId: string; targetRunId: string },
  ): Promise<{ commandId: string; status: string; receipt: Json }>;
  sendAgentInput(
    ref: OperationRef,
    input: import('./task/port').AgentInput,
  ): Promise<{ commandId: string; status: string; receipt: Json }>;
  readOutput(
    ref: OperationRef,
    options?: {
      afterSeq?: string;
      upperSeq?: string;
      limit?: number;
    },
  ): Promise<ExecutionOutputPage>;
  /** Observe persisted output without taking ownership. Only builtin Shell reads may omit the timeout. */
  waitForOutput?(
    ref: OperationRef,
    options: {
      afterSeq: string;
      limit: number;
      timeoutMs?: number;
      listening?: () => Promise<boolean>;
    },
  ): Promise<{ execution: PublicExecution; page: ExecutionOutputPage }>;
  waitAny(
    refs: readonly OperationRef[],
    options?: { signal?: AbortSignal; timeoutMs?: number },
  ): Promise<{
    reason: 'terminal' | 'timeout' | 'input' | 'interaction';
    executions: PublicExecution[];
  }>;
  wait(
    ref: OperationRef,
    options?: { signal?: AbortSignal; timeoutMs?: number },
  ): Promise<PublicExecution>;
  cancel?(ref: OperationRef, options?: { commandId?: string }): Promise<void>;
}
export interface ActionContext extends ReadContext {
  readonly executionId: string;
  readonly signal: AbortSignal;
  /** Opaque identity for overlapping captures in the same Files batch. */
  readonly fileCaptureGroup?: object;
  /** Same-owner receipts from the sealed request, newest first, up to and including an optional match. */
  readDecisionToolResults?(
    stopAfter?: (execution: PublicExecution) => boolean,
  ): Promise<readonly { execution: PublicExecution; content: string }[]>;
  /** Host-only recovery of an observed output cursor, never the job's produced watermark. */
  readCoveredShellPosition?(
    operationId: string,
  ): Promise<{ afterSeq: string; offset: number; backlog: boolean } | undefined>;
  /** Trusted Skill source actually present in the same sealed request. */
  hasDecisionSkillSource?(sourceId: string, content: string): Promise<boolean>;
  readonly artifacts?: ArtifactWriter;
  readonly records: ReadContext['records'] & {
    write(value: ExtensionRecordWrite): Promise<ExtensionRecord>;
  };
  readonly mutationFacts?: {
    list(
      requirementId: string,
      options?: { afterSeq?: string; limit?: number },
    ): Promise<import('../storage/types').MutationFactPage>;
    commit(input: {
      requirementId: string;
      mutationExecutionId: string;
      headRevision: string;
      outcome: 'passed' | 'failed' | 'inconclusive' | 'superseded';
      evidence: Json;
    }): Promise<void>;
  };
  readonly operations: Operations;
  readonly requestInput?: (request: Json) => Promise<Json>;
  readonly requestInteraction?: (input: {
    kind: 'question' | 'plan_review';
    request: Json;
  }) => Promise<Json>;
  /** Same informational request, with the original accepted fact identity for business evidence. */
  readonly requestInteractionWithReceipt?: (input: {
    kind: 'question' | 'plan_review';
    request: Json;
  }) => Promise<AcceptedInformation>;
  /** Append obligations in this extension's namespace to the actual Model Run. */
  readonly requirements?: {
    register(
      references: readonly Omit<
        RequirementRef,
        'extensionId' | 'sessionId' | 'runId' | 'originStoreId'
      >[],
    ): Promise<readonly RequirementRef[]>;
  };
}
export interface ActionDefinition {
  readonly id: string;
  readonly version: string;
  readonly description: string;
  readonly inputSchema: JsonSchema;
  readonly resources?: ResourceRequest;
  /** Trusted definition of a finite response controlling existing work. Intake
   * may serialize it under the live Session owner while a Run waits. Normal
   * Action authorization remains; starting new operations is forbidden. */
  readonly runControl?: true;
  /** Preparation has only read projections. The prepared description is bound to this attempt. */
  prepare(input: Json, context: ReadContext): Promise<Json>;
  execute(prepared: Json, context: ActionContext): Promise<ToolResult>;
}
export interface PublicAction {
  actionId: string;
  definitionVersion: string;
  label: string;
  input: Json;
}
export interface PublicView {
  extensionId: string;
  contentType: string;
  contentVersion: number;
  summary: string;
  payload: Json;
  artifactRefs: ArtifactRef[];
  actions: PublicAction[];
}
export interface QueryDefinition {
  readonly id: string;
  readonly version: string;
  readonly description: string;
  readonly inputSchema: JsonSchema;
  readonly outputSchema: JsonSchema;
  execute(input: Json, context: ReadContext): Promise<PublicView[]>;
}
export type { ForkRecordInput, ForkRecordOutput, RecordForkRule } from './fork';
export interface RecordDefinition {
  readonly fork?: import('./fork').RecordForkRule;
  contentType: string;
  contentVersion: number;
  schema: JsonSchema;
}
export function defineExtension<T extends Extension>(extension: T): T {
  return extension;
}
export interface AuthorizationRequest {
  /** Durable root work identity supplied only by Core, never parsed from tool input. */
  readonly rootWorkSeq?: string;
  readonly rootWorkCommandId?: string;
  kind: 'model' | 'tool' | 'job';
  sessionId: string;
  runId: string | null;
  executionId: string;
  definitionId: string;
  definitionVersion: string;
  input: Json;
  signal: AbortSignal;
}
export interface PermissionDecision {
  actionRisk?: import('../permissions/action-risk').ActionRisk;
  shellRisk?: import('../permissions/shell-risk-types').ShellRisk;
  /** Worktree-only integrity of trusted policy composition; never itself an authorization. */
  worktreeDecisionSeal?: import('../permissions/worktree-authorization').WorktreeDecisionSeal;
  /** Optional trusted non-secret explanation. Not an authority or permission mode in Core. */
  snapshot?: { namespace: string; version: string; data: Json };
  /** Trusted host reads rechecked atomically against original dispatch scope. */
  controlReads?: readonly PermissionControlRead[];
  allowed: boolean;
  revision: string;
  reason?: string;
  /** The current host policy allows a human to decide this exact otherwise-unapproved call. */
  grantOffers?: readonly import('../permission-grants').GrantOffer[];
  approval?: {
    request: Json;
    options?: readonly import('../permission-grants').ApprovalOption[];
  };
  /** Trusted host classification asks the finite durable authorization check; never itself grants execution. */
  check?: {
    /** Exact trusted interpreter selected by this policy, preserved only by unanimous composition. */
    behavior?: import('../tool-behavior').ToolBehaviorBinding;
    /** Exact owner bindings agreeing on a separately versioned review-only identity. */
    reviewOwnerBindings?: readonly import('../tool-behavior').ToolBehaviorBinding[];
    request: Json;
    requireApproval?: boolean;
    /** Only an explicit check approval can authorize this call. */
    modelOnly?: true;
    /** Host-derived equivalent operation, independent of logical call IDs. */
    operationKey?: string;
    /** An expired or unavailable check cannot authorize or become a human fallback. */
    stopOnTimeout?: true;
    /** Existing execution mechanism can enforce this Auto timeout ceiling. */
    timeoutScope?:
      | { filesystem: 'workspace_write' | 'full_access'; network: 'none' | 'internet' }
      | 'governed';
  };
}
export interface Permissions {
  readonly shellReviewer?: {
    /** Include public session history only for the selected non-Shell review. */
    actionHistory?: boolean;
    /** Additional non-Shell evidence domains. MCP and delegation always use evidence. */
    evidenceDomains?: readonly import('../permissions/action-risk').ActionRisk['domain'][];
    /** Sealed local effect observations. Unavailable except on explicitly bound non-Shell hosts. */
    actionObservations?: ReadonlyMap<string, import('../execution/action-proof').ReviewImpact>;
    /** Trusted host registration by the full action fingerprint. Never read from a model or a tool description. */
    actionImpacts?: ReadonlyMap<string, import('../execution/action-proof').ReviewImpact>;
    model: import('@kite-ai/ai').ModelAdapter;
    modelId: string;
    binding: string;
  };
  /** Host opt-in: unchallenged Shell reads can commit immediately against the Store's control revisions. */
  readonly immediateShellReads?: true;
  /** Trusted owner policy; model/configuration data cannot select this scheduling contract. */
  readonly toolDispatchOrder?: 'model';
  authorize(request: AuthorizationRequest): Promise<PermissionDecision>;
  /** Explicit trusted policy support for replacing only its own ordinary challenge. */
  consumesExecutionConfirmation?(
    request: AuthorizationRequest,
    decision: PermissionDecision,
    owner: import('../tool-behavior').ToolBehaviorBinding,
  ): Promise<boolean>;
  reuseRevision?(
    request: AuthorizationRequest,
    capability: import('../permission-grants').CapabilityBinding,
    candidate: import('../permission-grants').GrantCandidate,
    decision: PermissionDecision,
  ): Promise<{ reuseRevision: string; satisfiesCheck?: true; requireApproval?: boolean } | null>;
}
export interface NecessaryConditions {
  evaluate(
    requirements: readonly RequirementRef[],
    phase: 'dispatch' | 'completion',
    context?: NecessaryConditionContext,
  ): Promise<RequirementEvaluation[]>;
}
export interface NecessaryConditionContext {
  readonly boundary: {
    sessionId: string;
    runId: string | null;
    executionId: string | null;
    kind: 'model' | 'tool' | 'job' | null;
    definitionId: string | null;
    definitionVersion: string | null;
    attempt: number | null;
  };
  /** Only a ref in this evaluation's exact immutable collection can obtain a read scope. */
  forRequirement(reference: RequirementRef): Promise<ConditionReadContext>;
}
export type ConditionReadContext = Pick<
  ReadContext,
  'sessionId' | 'getRun' | 'getExecution' | 'getInteraction' | 'readRunExecutionSafety'
> & {
  readonly records: Pick<ReadContext['records'], 'get'>;
  /** Planning-only evidence for the exact same-Run Model decision using an adopted checkpoint. */
  readonly readCompactedDecisionEvidence?: () => Promise<{
    toolResults: readonly PublicExecution[];
    restoredProgress?: { id: string; digest: string };
  } | null>;
  readonly readMutationFacts?: (options?: {
    afterSeq?: string;
    limit?: number;
  }) => Promise<import('../storage/types').MutationFactPage>;
};
export type RunInitializationContext = Omit<ConditionReadContext, 'records'> & {
  readonly records: Pick<ReadContext['records'], 'get'> & {
    /** New immutable executable metadata in run/<actual Run ID>/; no Tool or external effect. */
    create(
      value: Omit<ExtensionRecordWrite, 'expectedRevision' | 'executable'>,
    ): Promise<ExtensionRecord>;
  };
};
