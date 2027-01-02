import type { ModelAdapter, ModelRequest } from '@kite-ai/ai';
import type { ArtifactContentStore } from '../../artifact-port';
import type { ContextSource, ContextSources } from '../../context';
import type {
  ActionContext,
  ArtifactRef,
  AuthorizationRequest,
  ConditionReadContext,
  Extension,
  ExtensionRecord,
  JobDefinition,
  NecessaryConditions,
  Permissions,
  ToolDefinition,
  ToolResult,
} from '../../extensions';
import type { FileEditBatchPlan } from '../../file-edit-batch-plan';
import type { AutoAuthorizationEvidence, ExecutionAdmission, Store } from '../../storage/port';
import {
  AgentError,
  type ArtifactReference,
  type CommandRecord,
  type ExecutionRecord,
  type Json,
  type OwnerRef,
  type RequirementRecordRead,
  type RequirementRef,
  type RunRecord,
  type ToolCall,
} from '../../storage/types';
import type { TrustedToolBehavior } from '../../tool-behavior';
import { denialExplanations } from '../../tool-failure-causes';
import type { AuthorizationChangeWait } from '../authorization-refresh';
import type { ImageWindowScope } from '../image-window';
import type { NativeWebSearchBinding } from '../native-web-search';
import type { ExecutionResources } from '../resources';
import type { ToolDispatchAdmission } from '../tool-dispatch-admission';

export interface ModelResponse {
  content: string;
  reasoning: string;
  toolCalls: ToolCall[];
  usage: Json;
  executionId: string;
  /** Step of the committed response, including after a retry or refresh. */
  stepId: string;
  finishReason?: string;
}
/** Core dispatch facts are separate from the extension-controlled ToolResult payload. */
export interface ToolExecutionResult {
  result: ToolResult;
  dispatched?: boolean;
  /** Proven, exact user cancellation of this undispatched execution. Host-only. */
  exactUndispatchedRetirement?: true;
}
/** Local stop takes effect immediately. Only the Store receipt identifies a durable user stop. */
export class PendingUserCancellation extends AgentError {
  readonly persisted: Promise<void>;
  readonly exact?: { executionId: string; commandId: string; subjectId: string };
  constructor(
    code: 'cancel_requested' | 'execution_cancel_requested',
    persisted: Promise<void>,
    exact?: { executionId: string; commandId: string; subjectId: string },
  ) {
    super(code);
    this.persisted = persisted;
    this.exact = exact;
  }
}
/** A paired Desktop quit preserves the verified, undispatched frontier of a Web approval. */
export class DesktopWebApprovalPaused extends AgentError {
  readonly executionIds: ReadonlySet<string>;
  constructor(executionIds: ReadonlySet<string>) {
    super('desktop_web_approval_paused');
    this.executionIds = executionIds;
  }
}
/** Policy reasons are public; arbitrary adapter error messages are not. */
export function authorizationDeniedContent(
  kind: 'tool' | 'job' | 'action',
  reason: string,
  fileToolScopeUnavailable = false,
) {
  const fact = `Permission denied; this ${kind} was not executed. Reason: ${reason}`;
  if (reason === 'shell_command_hard_denied')
    return (
      fact +
      '\nA mandatory Shell rule blocks this operation. Preview the affected resources using a read-only check. Do not retry or bypass the restriction. Continue independent authorized steps.'
    );
  if (reason === 'readonly_scope_unavailable')
    return (
      fact +
      '\n' +
      denialExplanations[reason] +
      ' Do not repeat the rejected command or expand permissions.'
    );
  if (fileToolScopeUnavailable)
    return `${fact}\nThis Files entry supports external writes only under effective Full access. This is a limitation of this tool entry, not a user rejection of the business task and not approval for another tool. Do not repeat this unsupported invocation. Only if the original task still authorizes the effect, no prior refusal or unknown outcome prohibits it, and another permitted tool supports the target, may a separate request use that tool under its existing approval rules. Preserve the original delivery target and once-only limits; protected resources and inherited restrictions still apply.`;
  return `${fact}\nContinue only work allowed by the current task and policy. Do not repeat the rejected invocation or expand permissions to bypass the restriction.`;
}
/** Detach adapter-owned values before validation or persistence can inspect them. */
export function toolResultSnapshot(value: unknown): ToolResult {
  const ancestors = new WeakSet<object>();
  const copy = (value: unknown): Json => {
    if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    if (!value || typeof value !== 'object' || ancestors.has(value)) throw Error();
    const array = Array.isArray(value);
    if (!array && ![Object.prototype, null].includes(Object.getPrototypeOf(value))) throw Error();
    const descriptors = Object.getOwnPropertyDescriptors(value);
    // Never run adapter getters or toJSON, including nonenumerable hooks.
    if (
      Object.values(descriptors).some((entry) => !('value' in entry)) ||
      typeof descriptors.toJSON?.value === 'function'
    )
      throw Error();
    ancestors.add(value);
    let result: Json;
    if (array) {
      const entries: Json[] = [];
      for (let index = 0; index < descriptors.length!.value; index++) {
        const entry = descriptors[index];
        if (!entry) throw Error();
        entries.push(copy(entry.value));
      }
      result = entries;
    } else {
      const entries: Record<string, Json> = Object.create(null);
      for (const [key, entry] of Object.entries(descriptors))
        if (entry.enumerable && entry.value !== undefined) entries[key] = copy(entry.value);
      result = entries;
    }
    ancestors.delete(value);
    return result;
  };
  try {
    // Serialize only detached data. Every later read uses this one pure JSON snapshot.
    const result = JSON.parse(JSON.stringify(copy(value))) as ToolResult | null;
    if (
      !result ||
      Array.isArray(result) ||
      !['succeeded', 'failed', 'cancelled', 'outcome_unknown'].includes(result.outcome) ||
      typeof result.content !== 'string'
    )
      throw Error();
    return result;
  } catch {
    throw new AgentError('invalid_tool_result');
  }
}
/** Core-observed metadata, kept separate from an evaluator's claimed proof. */
export interface RequirementObservation {
  phase: 'dispatch' | 'completion';
  references: RequirementRef[];
  records: { extensionId: string; sessionId: string; read: RequirementRecordRead }[];
  safety: {
    requirement: RequirementRef;
    read: import('../../storage/types').RequirementExecutionSafetyRead;
  }[];
}
/** Only Core's own inconsistent read-set observation qualifies for a fresh read. */
/** Only the model Store dispatch gate can issue this internal completion proof. */
export class InputProcessingDecidedAdmission extends AgentError {
  constructor() {
    super('input_processing_decided');
  }
}

export class ConditionSnapshotChangedError extends AgentError {
  constructor() {
    super('necessary_condition_snapshot_changed');
  }
}
export interface RequirementRegistrationTransition {
  readonly extensionId: string;
  readonly executionId: string;
  readonly attempt: number;
  readonly runId: string;
  readonly before: readonly RequirementRef[];
  readonly after: readonly RequirementRef[];
}
export interface ExecutionScope {
  sessionPrefix?: import('../../runtime/session-prefix').SessionPrefix;
  imageWindow?: ImageWindowScope;
  imageAvailabilityProjection?: true;
  imageAvailabilityRoute?: string;
  /** Durable bounded hint only: the selected archive remains discoverable after compaction. */
  imageArchiveDirectory?: true;
  /** Core-owned interpretation of one durable human input, never a business grant. */
  toolAdmission?: ToolDispatchAdmission;
  decisionBatch?: object;
  fileCaptureGroup?: object;
  fileDependencyCancelled?: true;
  fileEditBatch?: FileEditBatchPlan;
  releaseFileEditBatch?: (executions: ReadonlyMap<string, ExecutionRecord>) => void;
  checkIndependentFileEditFreshness?: () => Promise<void>;
  /** Size of the actual complete Model tool batch, supplied by Core rather than Tool input. */
  toolBatchSize?: number;
  /** Original version for a verified, undispatched sibling omitted by cold workspace recovery. */
  unavailableRecoveryVersion?: string;
  modelRetry?: import('../../model-attempt').ModelRetrySource;
  contextRefreshOf?: string;
  overflowRecovery?: import('../../compression-window').ContextOverflowRecovery;
  /** Exact host input budget applies to all model dispatch phases. */
  contextInputLimit?: number;
  /** Core-verified prepared business projection and settled provider receipt; transient, never supplied by a Tool. */
  preparedContextBudget?: import('../../context-estimate').PreparedContextBudget;
  /** Verified retained output usage for a non-business model request in this Run. */
  contextCalibration?: import('../../context-calibration/estimate').Calibration;
  contextMeasuredOutputs?: ReadonlyMap<string, number>;
  compressionId?: string;
  /** Wire-only schemas from a verified prior input, never registered for dispatch. */
  disabledSummaryTools?: ModelRequest['tools'];
  /** Original receipt to recheck when the summary replaces its history. */
  workspaceActivityId?: string;
  coveredToolProgress?: string;
  /** Bounded original results covered by this compression checkpoint. */
  worktreeActivityRefs?: readonly import('../../working-environment').WorktreeActivityReference[];
  /** Core-owned state at the boundary before this replaceable Model attempt. */
  continuation?: Json;
  run: RunRecord;
  owner: OwnerRef;
  workspaceId: string;
  signal: AbortSignal;
  decisionSources?: readonly ContextSource[];
  /** Only the current business Model request may yield to an accepted steer. */
  watchSteer?: (interrupt: () => void) => () => void;
  steering?: { lifetime: AbortSignal; applied: ReadonlySet<string>; trailingNotice?: string };
  checkFreshness?: (toolExecutionId?: string) => Promise<void>;
  /** Applies after a child carrier is durably accepted and is waiting for dispatch. */
  checkAcceptedChildFreshness?: () => Promise<void>;
  onRequirementsRegistered?: (transition: RequirementRegistrationTransition) => Promise<void>;
  checkpoint?: () => Promise<void>;
  bindings?: ScopedBindings;
}
export interface ScopedBindings {
  readonly nativeWebSearch?: NativeWebSearchBinding;
  readonly toolBehaviors?: readonly import('../../tool-behavior').TrustedToolBehavior[];
  readonly extensions: readonly Extension[];
  readonly tools: ReadonlyMap<string, ToolDefinition>;
  readonly jobs: ReadonlyMap<string, JobDefinition>;
  readonly sources?: ContextSources;
  readonly permissions?: Permissions;
  readonly conditions?: NecessaryConditions;
  readonly capabilitySnapshot?: Json;
  readonly executionRoot?: import('../../storage/types').SessionExecutionRoot;
  retain(): () => Promise<void>;
}
export interface StandaloneScope {
  resourcesHeldByAncestor?: boolean;
  /** Trusted host dispatch class, never supplied in an Action input. */
  controlOnly?: true;
  command: CommandRecord;
  owner: OwnerRef;
  workspaceId: string;
  signal: AbortSignal;
  parentExecutionId?: string;
  /** Actual cancellation edge sealed by the original operation Command. */
  cancelWithParent?: boolean;
  requirements?: readonly RequirementRef[];
  checkFreshness?: () => Promise<void>;
  checkAcceptedChildFreshness?: () => Promise<void>;
  onRequirementsRegistered?: (transition: RequirementRegistrationTransition) => Promise<void>;
  checkpoint?: () => Promise<void>;
  bindings?: ScopedBindings;
  /** Host-sealed preparation reads and a freshly observed current dispatch predicate. */
  captureDispatchReadSet?: (
    executionId: string,
  ) => Promise<import('../../storage/types').DispatchReadSet>;
}
export type ToolScope = ExecutionScope | StandaloneScope;
export function identity(scope: ToolScope) {
  return 'run' in scope
    ? {
        sessionId: scope.run.sessionId,
        runId: scope.run.id,
        originStoreId: scope.run.originStoreId,
        originCommandId: scope.run.originCommandId,
      }
    : {
        sessionId: scope.command.sessionId,
        runId: null,
        originStoreId: scope.command.originStoreId,
        originCommandId: scope.command.id,
      };
}
export interface ResultArtifactValidation {
  origin?: { expectedStoreId: string; sessionId: string; subjectId: string };
  verified: Map<string, ArtifactReference>;
}

export interface ExecutionOptions {
  reviewDefinition?: (
    scope: ToolScope,
    request: AuthorizationRequest,
  ) => ToolDefinition | JobDefinition | undefined;
  artifacts?: ArtifactContentStore;
  toolBehaviors?: readonly TrustedToolBehavior[];
  prepareExecutionConfirmation?: (
    scope: ToolScope,
    request: AuthorizationRequest,
    execution: ExecutionAdmission,
  ) => Promise<import('../../execution-confirmation').PreparedExecutionConfirmation | null>;
  waitForChange?: AuthorizationChangeWait;
  /** Internal observation after dispatch acknowledgement, before entering the adapter. */
  onModelStart?: (scope: ExecutionScope, execution: ExecutionRecord) => void;
  /** Internal post-commit observation; never a gate or an extension execution context. */
  onModelSettled?: (scope: ExecutionScope, execution: ExecutionRecord) => void;
  /** Optional, display-only observation of ordinary public assistant text. */
  openReplyPreview?: (
    scope: { expectedStoreId: string; sessionId: string; runId: string; executionId: string },
    signal: AbortSignal,
  ) => { update(text: string): void; close(): void };
  /** Host-owned transport for a dispatched ordinary Model. Tool and terminal semantics remain here. */
  openModelStream?: (
    model: ModelAdapter,
    request: ModelRequest,
    lane: import('../../storage/port').ModelPartialLane,
    signal: AbortSignal,
  ) => Promise<null | {
    events: AsyncIterable<import('@kite-ai/ai').ModelEvent>;
    writesInline(): boolean;
  }>;
  authorizeParent?: (
    scope: ToolScope,
    request: AuthorizationRequest,
    decision: import('../../extensions').PermissionDecision,
    parentExecutionId: string | null,
  ) => Promise<AutoAuthorizationEvidence | null>;
  openModelInput?: (scope: ExecutionScope, input: Json) => Promise<ModelRequest>;
  sealModelInput?: (scope: ExecutionScope, request: ModelRequest) => Promise<Json>;
  publishModelOutput?: (
    scope: ExecutionScope,
    executionId: string,
    value: Json,
  ) => Promise<import('../../storage/types').ArtifactReference>;
  sealModelMetadata?: (
    scope: ExecutionScope,
    metadata: Json,
    request: ModelRequest,
    sealedInput: Json,
  ) => Promise<Json>;
  sealSource?: (scope: ToolScope, source: Json) => Promise<Json>;
  sealApprovalRequest?: (scope: ToolScope, executionId: string, request: Json) => Promise<Json>;
  verifyApprovalRequest?: (
    scope: ToolScope,
    executionId: string,
    saved: Json,
    actual: Json,
  ) => Promise<void>;
  store: Store;
  /** Owner admission is checked immediately before submitting a dispatch transaction. */
  dispatchAdmission?: (signal: AbortSignal) => Promise<never> | undefined;
  permissions: Permissions;
  conditions?: NecessaryConditions;
  conditionContext?: (
    scope: ToolScope,
    reference: RequirementRef,
    onRecord: (record: ExtensionRecord | null, key: string) => void,
    boundaryExecutionId?: string,
  ) => Promise<ConditionReadContext>;
  resources: ExecutionResources;
  toolContext?: (
    scope: ToolScope,
    definition: ToolDefinition,
    executionId: string,
    source: Json,
  ) => Promise<ActionContext>;
  onConfirmedMail?: (scope: ExecutionScope, sender: ExecutionRecord) => Promise<void>;
  onLiveExecution?: (
    executionId: string,
    scope: ToolScope,
    controller: AbortController,
  ) => () => void;
  /** Core-owned local child admission. Leaf Job adapters cannot supply this authority. */
  jobAdmission?: (
    definition: JobDefinition,
  ) => ((scope: StandaloneScope) => Promise<() => void>) | undefined;
  validateArtifacts?: (
    scope: ToolScope,
    references: readonly ArtifactRef[],
    validation: ResultArtifactValidation,
  ) => Promise<void>;
}
