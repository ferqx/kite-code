import {
  boundModelHistory,
  ModelAccessError,
  type ModelAdapter,
  ModelAttemptError,
  ModelContextOverflowError,
  type ModelRequest,
  ModelRequestLimitError,
} from '@kite-ai/ai';
import type { ArtifactContentStore } from '../artifact-port';
import type { ContextSource, ContextSources } from '../context';
import { frozenModelInputLimit } from '../context-estimate';
import type {
  ActionContext,
  ActionDefinition,
  ArtifactRef,
  AuthorizationRequest,
  ConditionReadContext,
  Extension,
  ExtensionRecord,
  JobDefinition,
  JobHandle,
  NecessaryConditions,
  Permissions,
  ResourceRequest,
  StopConfirmation,
  ToolContext,
  ToolDefinition,
  ToolResult,
} from '../extensions';
import { JobStartError } from '../extensions';
import { type FileEditBatchPlan, fileEditBatchPlans } from '../file-edit-batch-plan';
import { canonicalJson, semanticDigest } from '../json';
import { canRetryRejectedImageRequest } from '../model-attempt';
import { bodyReference } from '../model-body';
import { type ModelOutputReference, ModelOutputWriter } from '../model-output';
import { captureModelRequestMetadata, modelMetadataJson } from '../model-snapshot';
import { createModelToolSurface, modelToolArgumentError } from '../model-tools';
import { grantDigest } from '../permission-grants';
import type { AuthorizationCheckBinding } from '../runtime';
import { InputSchemaCompiler } from '../schema-cache';
import { type FileEditBatchSeal, fileEditBatchSeal } from '../storage/file-edit-batch';
import type {
  AutoAuthorizationEvidence,
  ReadAuthorizationCheckInput,
  Store,
} from '../storage/port';
import {
  AgentError,
  type CommandRecord,
  type ExecutionRecord,
  type Json,
  type OwnerRef,
  type RequirementEvaluation,
  type RequirementRecordRead,
  type RequirementRef,
  type RunRecord,
  type ToolCall,
} from '../storage/types';
import {
  type PreparedToolExecution,
  type TrustedToolBehavior,
  toolInputValidator,
} from '../tool-behavior';
import { toolImages } from '../tool-images';
import { runInternalModelCall } from './authorization-check';
import { AuthorizationCheckUnavailableError } from './authorization-check-feedback';
import {
  type AuthorizationChangeWait,
  AuthorizationRefreshRequired,
  FileEditBatchRequiresIndependentReview,
  modeControlsChanged,
} from './authorization-refresh';
import { hostRevocationAuthorization } from './host-control';
import { type ImageWindowScope, imageWindowScope } from './image-window';
import {
  type AcceptedAuthorization,
  AuthorizationCheckRejectedError,
  InteractionGate,
  isPublicAuthorizationDeniedError,
} from './interactions';
import {
  NativeSearchActivity,
  type NativeWebSearchBinding,
  nativeSearchMessages,
} from './native-web-search';
import { createProgressWriter } from './progress';
import type { ExecutionResources } from './resources';
import { type ToolDispatchAdmission, ToolDispatchCancelledError } from './tool-dispatch-admission';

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
}
/** Local stop takes effect immediately. Only the Store receipt identifies a durable user stop. */
export class PendingUserCancellation extends AgentError {
  readonly persisted: Promise<void>;
  constructor(code: 'cancel_requested' | 'execution_cancel_requested', persisted: Promise<void>) {
    super(code);
    this.persisted = persisted;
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
function authorizationDeniedContent(
  kind: 'tool' | 'job' | 'action',
  reason: string,
  fileToolScopeUnavailable = false,
) {
  const fact = `Permission denied; this ${kind} was not executed. Reason: ${reason}`;
  if (fileToolScopeUnavailable)
    return `${fact}\nThis Files entry supports external writes only under effective Full access. This is a limitation of this tool entry, not a user rejection of the business task and not approval for another tool. Do not repeat this unsupported invocation. Only if the original task still authorizes the effect, no prior refusal or unknown outcome prohibits it, and another permitted tool supports the target, may a separate request use that tool under its existing approval rules. Preserve the original delivery target and once-only limits; protected resources and inherited restrictions still apply.`;
  return `${fact}\nContinue only work allowed by the current task and policy. Do not repeat the rejected invocation or expand permissions to bypass the restriction.`;
}
/** Detach adapter-owned values before validation or persistence can inspect them. */
function toolResultSnapshot(value: unknown): ToolResult {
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
interface RequirementObservation {
  phase: 'dispatch' | 'completion';
  references: RequirementRef[];
  records: { extensionId: string; sessionId: string; read: RequirementRecordRead }[];
  safety: {
    requirement: RequirementRef;
    read: import('../storage/types').RequirementExecutionSafetyRead;
  }[];
}
/** Only Core's own inconsistent read-set observation qualifies for a fresh read. */
/** Only the model Store dispatch gate can issue this internal completion proof. */
class InputProcessingDecidedAdmission extends AgentError {
  constructor() {
    super('input_processing_decided');
  }
}

class ConditionSnapshotChangedError extends AgentError {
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
  imageWindow?: ImageWindowScope;
  imageAvailabilityProjection?: true;
  imageAvailabilityRoute?: string;
  /** Durable bounded hint only: the selected archive remains discoverable after compaction. */
  imageArchiveDirectory?: true;
  /** Core-owned interpretation of one durable human input, never a business grant. */
  humanInputInterpretation?: { inputCommandId: string; inputDigest: string };
  toolAdmission?: ToolDispatchAdmission;
  fileEditBatch?: FileEditBatchPlan;
  releaseFileEditBatch?: (executions: ReadonlyMap<string, ExecutionRecord>) => void;
  checkIndependentFileEditFreshness?: () => Promise<void>;
  /** Size of the actual complete Model tool batch, supplied by Core rather than Tool input. */
  toolBatchSize?: number;
  /** Original version for a verified, undispatched sibling omitted by cold workspace recovery. */
  unavailableRecoveryVersion?: string;
  modelRetry?: import('../model-attempt').ModelRetrySource;
  contextRefreshOf?: string;
  overflowRecovery?: import('../compression-window').ContextOverflowRecovery;
  compressionId?: string;
  /** Core-owned state at the boundary before this replaceable Model attempt. */
  continuation?: Json;
  run: RunRecord;
  owner: OwnerRef;
  workspaceId: string;
  signal: AbortSignal;
  decisionSources?: readonly ContextSource[];
  checkFreshness?: (toolExecutionId?: string) => Promise<void>;
  /** Applies after a child carrier is durably accepted and is waiting for dispatch. */
  checkAcceptedChildFreshness?: () => Promise<void>;
  onRequirementsRegistered?: (transition: RequirementRegistrationTransition) => Promise<void>;
  checkpoint?: () => Promise<void>;
  bindings?: ScopedBindings;
}
export interface ScopedBindings {
  readonly nativeWebSearch?: NativeWebSearchBinding;
  readonly authorizationCheck?: AuthorizationCheckBinding;
  readonly toolBehaviors?: readonly import('../tool-behavior').TrustedToolBehavior[];
  readonly extensions: readonly Extension[];
  readonly tools: ReadonlyMap<string, ToolDefinition>;
  readonly jobs: ReadonlyMap<string, JobDefinition>;
  readonly sources?: ContextSources;
  readonly permissions?: Permissions;
  readonly conditions?: NecessaryConditions;
  readonly capabilitySnapshot?: Json;
  readonly executionRoot?: import('../storage/types').SessionExecutionRoot;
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
  ) => Promise<import('../storage/types').DispatchReadSet>;
}
export type ToolScope = ExecutionScope | StandaloneScope;
function identity(scope: ToolScope) {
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
export interface ExecutionOptions {
  artifacts?: ArtifactContentStore;
  toolBehaviors?: readonly TrustedToolBehavior[];
  prepareExecutionConfirmation?: (
    scope: ToolScope,
    request: AuthorizationRequest,
    execution: ExecutionRecord,
  ) => Promise<import('../execution-confirmation').PreparedExecutionConfirmation | null>;
  waitForChange?: AuthorizationChangeWait;
  /** Internal observation after dispatch acknowledgement, before entering the adapter. */
  onModelStart?: (scope: ExecutionScope, execution: ExecutionRecord) => void;
  /** Internal post-commit observation; never a gate or an extension execution context. */
  onModelSettled?: (scope: ExecutionScope, execution: ExecutionRecord) => void;
  /** Host-owned transport for a dispatched ordinary Model. Tool and terminal semantics remain here. */
  openModelStream?: (
    model: ModelAdapter,
    request: ModelRequest,
    lane: import('../storage/port').ModelPartialLane,
    signal: AbortSignal,
  ) => Promise<null | {
    events: AsyncIterable<import('@kite-ai/ai').ModelEvent>;
    writesInline(): boolean;
  }>;
  authorizeParent?: (
    scope: ToolScope,
    request: AuthorizationRequest,
    decision: import('../extensions').PermissionDecision,
  ) => Promise<AutoAuthorizationEvidence | null>;
  checkAuthorization?: (
    scope: ToolScope,
    request: AuthorizationRequest,
    source: Json,
    decision: import('../extensions').PermissionDecision,
    verifyFreshReview: (signal: AbortSignal) => Promise<void>,
  ) => Promise<ReadAuthorizationCheckInput | AutoAuthorizationEvidence | null>;
  openModelInput?: (scope: ExecutionScope, input: Json) => Promise<ModelRequest>;
  sealModelInput?: (scope: ExecutionScope, request: ModelRequest) => Promise<Json>;
  publishModelOutput?: (
    scope: ExecutionScope,
    executionId: string,
    value: Json,
  ) => Promise<import('../storage/types').ArtifactReference>;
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
  onLiveExecution?: (
    executionId: string,
    scope: ToolScope,
    controller: AbortController,
  ) => () => void;
  /** Core-owned local child admission. Leaf Job adapters cannot supply this authority. */
  admitJob?: (
    definition: JobDefinition,
    scope: StandaloneScope,
  ) => Promise<(() => void) | undefined>;
  validateArtifacts?: (scope: ToolScope, references: readonly ArtifactRef[]) => Promise<void>;
}

export class UnifiedExecution {
  private readonly validator = new InputSchemaCompiler();
  private readonly options: ExecutionOptions;
  private readonly interactions: InteractionGate;
  private readonly authorizationChecks = new Map<string, ReadAuthorizationCheckInput>();
  private readonly authorizationDecisions = new Map<string, AcceptedAuthorization>();
  private readonly unconfirmedJobs = new Map<
    string,
    { definition: JobDefinition; handle?: JobHandle; release: () => void | Promise<void> }
  >();
  constructor(options: ExecutionOptions) {
    this.options = options;
    this.interactions = new InteractionGate(
      options.store,
      options.permissions,
      options.waitForChange,
    );
  }
  private interactionScope(scope: ToolScope, executionId: string) {
    return {
      expectedStoreId: identity(scope).originStoreId,
      owner: scope.owner,
      executionId,
      signal: scope.signal,
      resourcesHeldByAncestor:
        'resourcesHeldByAncestor' in scope && scope.resourcesHeldByAncestor === true,
      requiredRefs: 'run' in scope ? scope.run.requirements : (scope.requirements ?? []),
      requirements: () => this.requirements(scope, 'dispatch', executionId),
      checkFreshness: scope.checkFreshness,
      checkpoint: scope.checkpoint,
      ...('run' in scope && scope.fileEditBatch ? { fileEditBatch: scope.fileEditBatch } : {}),
      ...(this.options.authorizeParent
        ? {
            authorizeParent: (
              request: AuthorizationRequest,
              decision: import('../extensions').PermissionDecision,
            ) => this.options.authorizeParent!(scope, request, decision),
          }
        : {}),
      ...(this.options.sealApprovalRequest
        ? {
            sealApprovalRequest: (request: Json) =>
              this.options.sealApprovalRequest!(scope, executionId, request),
          }
        : {}),
      ...(this.options.verifyApprovalRequest
        ? {
            verifyApprovalRequest: (saved: Json, actual: Json) =>
              this.options.verifyApprovalRequest!(scope, executionId, saved, actual),
          }
        : {}),
    };
  }
  interactionRequesterWithReceipt(
    scope: ToolScope,
    executionId: string,
    resources?: ResourceRequest,
  ) {
    const gate = scope.bindings?.permissions
      ? new InteractionGate(
          this.options.store,
          scope.bindings.permissions,
          this.options.waitForChange,
        )
      : this.interactions;
    return gate.informationRequester({
      ...this.interactionScope(scope, executionId),
      informationResourcesHeld: !!(
        resources?.slot ||
        resources?.serial ||
        ('resourcesHeldByAncestor' in scope && scope.resourcesHeldByAncestor)
      ),
    });
  }
  private async authorize(
    scope: ToolScope,
    request: AuthorizationRequest,
    source: Json,
    final = false,
  ): Promise<AcceptedAuthorization> {
    const gate = scope.bindings?.permissions
      ? new InteractionGate(
          this.options.store,
          scope.bindings.permissions,
          this.options.waitForChange,
        )
      : this.interactions;
    const previousPolicy = this.authorizationDecisions.get(request.executionId);
    const executionConfirmation = previousPolicy?.executionConfirmation;
    return gate
      .authorize(
        {
          ...this.interactionScope(scope, request.executionId),
          final,
          ...(executionConfirmation
            ? { executionConfirmation: { proof: executionConfirmation } }
            : this.options.prepareExecutionConfirmation
              ? {
                  prepareExecutionConfirmation: (execution: ExecutionRecord) =>
                    this.options.prepareExecutionConfirmation!(scope, request, execution),
                }
              : {}),
          previousCheck: this.authorizationChecks.get(request.executionId),
          previousPolicy: previousPolicy?.executionConfirmation ? undefined : previousPolicy,
          ...(!final && this.options.checkAuthorization
            ? {
                check: async (
                  decision: import('../extensions').PermissionDecision,
                  signal: AbortSignal,
                  verifyFreshReview: (signal: AbortSignal) => Promise<void>,
                ) => {
                  const reference = await this.options.checkAuthorization!(
                    { ...scope, signal },
                    { ...request, signal },
                    source,
                    decision,
                    verifyFreshReview,
                  );
                  if (reference && !('policyEvidenceId' in reference) && !signal.aborted)
                    this.authorizationChecks.set(request.executionId, reference);
                  return reference;
                },
              }
            : {}),
        },
        request,
        source,
      )
      .then((decision) => {
        this.authorizationDecisions.set(request.executionId, decision);
        const check = this.authorizationChecks.get(request.executionId);
        // An ask-user check is not an authorization grant. Keep its exact reference
        // after human acceptance so final dispatch can still verify the check
        // request and policy without starting another resource-bound check.
        if (
          !decision.checkExecutionId &&
          (!decision.interactionId || check?.policyRevision !== decision.revision)
        )
          this.authorizationChecks.delete(request.executionId);
        return decision;
      });
  }
  private resetAuthorizationForRefresh(executionId: string): void {
    this.authorizationChecks.delete(executionId);
    // A mode refresh discards permission authority, not the original human fact.
    // authorize passes only this proof onward and always observes current policy.
    if (!this.authorizationDecisions.get(executionId)?.executionConfirmation)
      this.authorizationDecisions.delete(executionId);
  }
  private async liveScope<T extends ToolScope, R>(
    scope: T,
    executionId: string,
    work: (scope: T) => Promise<R>,
  ): Promise<R> {
    const controller = new AbortController();
    const abort = () => controller.abort(scope.signal.reason);
    scope.signal.addEventListener('abort', abort, { once: true });
    if (scope.signal.aborted) abort();
    const bound = { ...scope, signal: controller.signal } as T;
    const release = this.options.onLiveExecution?.(executionId, bound, controller);
    try {
      return await work(bound);
    } finally {
      this.authorizationChecks.delete(executionId);
      this.authorizationDecisions.delete(executionId);
      release?.();
      scope.signal.removeEventListener('abort', abort);
    }
  }
  async requirements(
    scope: ToolScope,
    phase: 'dispatch' | 'completion',
    executionId?: string,
    allowUnsatisfied = false,
  ): Promise<RequirementEvaluation[]> {
    return (await this.requirementEvaluation(scope, phase, executionId, allowUnsatisfied))
      .evaluations;
  }
  async requirementEvaluation(
    scope: ToolScope,
    phase: 'dispatch' | 'completion',
    executionId?: string,
    allowUnsatisfied = false,
  ): Promise<{ evaluations: RequirementEvaluation[]; observation: RequirementObservation }> {
    for (;;) {
      scope.signal.throwIfAborted();
      try {
        return await this.evaluateRequirements(scope, phase, executionId, allowUnsatisfied);
      } catch (error) {
        if (!(error instanceof ConditionSnapshotChangedError)) throw error;
        // A concurrent writer invalidated this read-only evaluation. Yield and re-read
        // current facts; never replay a Model, Tool, approval or external effect.
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
      }
    }
  }
  private async evaluateRequirements(
    scope: ToolScope,
    phase: 'dispatch' | 'completion',
    executionId?: string,
    allowUnsatisfied = false,
  ) {
    if ('run' in scope) {
      const current = await this.options.store.getRun(scope.run.id);
      if (!current) throw new AgentError('run_not_found');
      // New obligations strengthen future boundaries; a stale in-memory Run cannot omit them.
      scope.run.requirements = current.requirements;
    }
    const references = (
      'run' in scope ? scope.run.requirements : (scope.requirements ?? [])
    ).filter((ref) => ref.phase === phase || ref.phase === 'both');
    const observedRecords = new Map<string, RequirementObservation['records'][number]>();
    const observeRecord = (reference: RequirementRef, read: RequirementRecordRead) => {
      const key = JSON.stringify([reference.extensionId, reference.sessionId, read.key]);
      const previous = observedRecords.get(key)?.read;
      if (
        previous &&
        (previous.revision !== read.revision || previous.originStoreId !== read.originStoreId)
      )
        // Different requirements can depend on the same record. Preserve every
        // dependency by restarting this pure evaluation when their snapshots differ.
        throw new ConditionSnapshotChangedError();
      observedRecords.set(key, {
        extensionId: reference.extensionId,
        sessionId: reference.sessionId,
        read: structuredClone(read),
      });
    };
    for (const reference of references) {
      scope.signal.throwIfAborted();
      const record = await this.options.store.getExtensionRecord({
        extensionId: reference.extensionId,
        sessionId: reference.sessionId,
        key: reference.recordKey,
      });
      observeRecord(reference, {
        key: reference.recordKey,
        revision: record?.revision ?? null,
        originStoreId: record?.originStoreId ?? null,
      });
    }
    if (!references.length)
      return {
        evaluations: [],
        observation: { phase, references: [], records: [], safety: [] },
      };
    const fallback = scope.bindings?.conditions ?? this.options.conditions;
    const providers = new Map(
      (scope.bindings?.extensions ?? [])
        .filter((extension) => extension.conditions)
        .map((extension) => [extension.id, extension.conditions!]),
    );
    const conditions: import('../extensions').NecessaryConditions = {
      evaluate: async (refs, stage, context) => {
        const evaluations: RequirementEvaluation[] = [];
        const remaining: RequirementRef[] = [];
        for (const namespace of new Set(
          refs
            .filter((ref) => ref.evaluationProvider === 'extension')
            .map((ref) => ref.extensionId),
        )) {
          const group = refs.filter(
            (ref) => ref.evaluationProvider === 'extension' && ref.extensionId === namespace,
          );
          const provider = providers.get(namespace);
          if (!provider) throw new AgentError('necessary_condition_implementation_missing');
          const scoped = context
            ? {
                ...context,
                forRequirement: (reference: RequirementRef) => {
                  if (
                    !group.some(
                      (ref) =>
                        canonicalJson(ref as unknown as Json) ===
                        canonicalJson(reference as unknown as Json),
                    )
                  )
                    throw new AgentError('requirement_scope_mismatch');
                  return context.forRequirement(reference);
                },
              }
            : undefined;
          evaluations.push(...(await provider.evaluate(group, stage, scoped)));
        }
        remaining.push(...refs.filter((ref) => ref.evaluationProvider !== 'extension'));
        if (remaining.length) {
          if (!fallback) throw new AgentError('necessary_condition_implementation_missing');
          evaluations.push(...(await fallback.evaluate(remaining, stage, context)));
        }
        return evaluations;
      },
    };
    if (!conditions) throw new AgentError('necessary_condition_implementation_missing');
    const referenceKey = (ref: RequirementRef) => canonicalJson(ref as unknown as Json);
    const readSets = new Map<string, Map<string, RequirementRecordRead>>();
    const safetySets = new Map<
      string,
      import('../storage/types').RequirementExecutionSafetyRead[]
    >();
    const execution = executionId ? await this.options.store.getExecution(executionId) : null;
    const work = identity(scope);
    if (executionId && (!execution || execution.sessionId !== work.sessionId))
      throw new AgentError('requirement_scope_mismatch');
    const evaluations = await conditions.evaluate(
      references,
      phase,
      this.options.conditionContext
        ? {
            boundary: Object.freeze({
              sessionId: work.sessionId,
              runId: work.runId,
              executionId: execution?.id ?? null,
              kind: execution?.kind ?? null,
              definitionId: execution?.definitionId ?? null,
              definitionVersion: execution?.definitionVersion ?? null,
              attempt: execution?.attempt ?? null,
            }),
            forRequirement: async (reference) => {
              const key = referenceKey(reference);
              if (!references.some((candidate) => referenceKey(candidate) === key))
                throw new AgentError('requirement_scope_mismatch');
              let reads = readSets.get(key);
              if (!reads) {
                reads = new Map();
                readSets.set(key, reads);
              }
              const boundary =
                execution?.kind === 'tool' && execution.runId === reference.runId
                  ? execution.id
                  : undefined;
              const prepared = await this.options.conditionContext!(
                scope,
                reference,
                (record, recordKey) => {
                  if (!reads!.has(recordKey) && reads!.size >= 64)
                    throw new AgentError('requirement_read_set_invalid');
                  const read = {
                    key: recordKey,
                    revision: record?.revision ?? null,
                    originStoreId: record?.originStoreId ?? null,
                  };
                  const previous = reads!.get(recordKey);
                  if (
                    previous &&
                    canonicalJson(previous as unknown as Json) !==
                      canonicalJson(read as unknown as Json)
                  )
                    throw new ConditionSnapshotChangedError();
                  reads!.set(recordKey, read);
                  observeRecord(reference, read);
                },
                boundary,
              );
              if (!prepared.readRunExecutionSafety) return prepared;
              return {
                ...prepared,
                readRunExecutionSafety: async (runId: string) => {
                  if (runId !== reference.runId)
                    throw new AgentError('execution_safety_scope_denied');
                  const fact = await prepared.readRunExecutionSafety!(runId);
                  const observed = {
                    runId,
                    excludedExecutionId: fact.excludedExecutionId,
                    revision: fact.revision,
                    unconfirmed: fact.unconfirmed,
                  };
                  const prior = safetySets.get(key)?.[0];
                  if (
                    prior &&
                    canonicalJson(prior as unknown as Json) !==
                      canonicalJson(observed as unknown as Json)
                  )
                    throw new ConditionSnapshotChangedError();
                  safetySets.set(key, [observed]);
                  return fact;
                },
              };
            },
          }
        : undefined,
    );
    if (
      evaluations.length !== references.length ||
      evaluations.some(
        (item) =>
          !(
            allowUnsatisfied && phase === 'completion'
              ? ['satisfied', 'waived', 'unsatisfied']
              : ['satisfied', 'waived']
          ).includes(item.outcome),
      )
    )
      throw new AgentError('necessary_condition_unsatisfied');
    const prepared = evaluations.map((original) => {
      const safety = safetySets.get(referenceKey(original.requirement));
      if (
        original.executionSafetyReads !== undefined &&
        canonicalJson(original.executionSafetyReads as unknown as Json) !==
          canonicalJson((safety ?? []) as unknown as Json)
      )
        throw new AgentError('requirement_read_set_invalid');
      const evaluation = safety ? { ...original, executionSafetyReads: safety } : original;
      const reads = readSets.get(referenceKey(evaluation.requirement));
      if (!reads?.size) return evaluation;
      const merged = new Map(reads);
      for (const read of evaluation.recordReads ?? []) {
        const actual = merged.get(read.key);
        if (
          actual &&
          canonicalJson(actual as unknown as Json) !== canonicalJson(read as unknown as Json)
        )
          throw new AgentError('necessary_condition_snapshot_changed');
        merged.set(read.key, read);
      }
      return { ...evaluation, recordReads: [...merged.values()] };
    });
    return {
      evaluations: prepared,
      observation: {
        phase,
        references: structuredClone(references),
        records: [...observedRecords.values()],
        safety: references.flatMap((requirement) =>
          (safetySets.get(referenceKey(requirement)) ?? []).map((read) => ({
            requirement: structuredClone(requirement),
            read: structuredClone(read),
          })),
        ),
      },
    };
  }
  async requirementsChanged(
    scope: ToolScope,
    observation: RequirementObservation,
  ): Promise<boolean> {
    const work = identity(scope);
    if ('run' in scope) {
      const current = await this.options.store.getRun(scope.run.id);
      const refs = (current?.requirements ?? []).filter(
        (ref) => ref.phase === observation.phase || ref.phase === 'both',
      );
      const keys = (values: RequirementRef[]) =>
        values.map((value) => canonicalJson(value as unknown as Json)).sort();
      if (canonicalJson(keys(refs)) !== canonicalJson(keys(observation.references))) return true;
    }
    for (const { extensionId, sessionId, read } of observation.records) {
      scope.signal.throwIfAborted();
      const current = await this.options.store.getExtensionRecord({
        extensionId,
        sessionId,
        key: read.key,
      });
      if (
        (current?.revision ?? null) !== read.revision ||
        (current?.originStoreId ?? null) !== read.originStoreId
      )
        return true;
    }
    const command = observation.safety.length
      ? await this.options.store.getCommand(work.originCommandId)
      : null;
    for (const { requirement, read } of observation.safety) {
      scope.signal.throwIfAborted();
      if (!command) throw new AgentError('command_not_found');
      const current = await this.options.store.readRunExecutionSafety({
        expectedStoreId: work.originStoreId,
        sessionId: requirement.sessionId,
        subjectId: command.subjectId,
        runId: requirement.runId,
        ...(read.excludedExecutionId ? { excludeExecutionId: read.excludedExecutionId } : {}),
      });
      if (current.revision !== read.revision || current.unconfirmed !== read.unconfirmed)
        return true;
    }
    return false;
  }
  private async prepare(
    scope: ToolScope,
    input: {
      executionId: string;
      stepId: string;
      callId: string;
      kind: 'model' | 'tool' | 'job';
      definitionId: string;
      definitionVersion: string;
      input: Json;
      decisionSource: Json;
      modelMetadata?: Json;
      cancelWithParent?: boolean;
    },
  ) {
    const work = identity(scope);
    return this.options.store.planExecution({
      ...input,
      expectedStoreId: work.originStoreId,
      owner: scope.owner,
      sessionId: work.sessionId,
      runId: work.runId,
      originCommandId: work.originCommandId,
      ...(!('run' in scope) && scope.parentExecutionId
        ? { parentExecutionId: scope.parentExecutionId }
        : {}),
      ...(!('run' in scope) && scope.cancelWithParent !== undefined
        ? { cancelWithParent: scope.cancelWithParent }
        : {}),
    });
  }
  /** Reacquire only before dispatch; completed/unknown effects never enter this loop. */
  private async acquireDispatch<Prepared = undefined>(
    scope: ToolScope,
    executionId: string,
    definitionId: string,
    definitionVersion: string,
    input: Json,
    source: Json,
    resources: Parameters<ExecutionResources['acquire']>[0],
    options: {
      kind?: AuthorizationRequest['kind'];
      onStoreCancellation?: () => void;
      admit?: (signal: AbortSignal) => Promise<(() => void) | undefined>;
      shellSessionId?: string;
      hostAuthorization?: AcceptedAuthorization;
      prepare?: () => Promise<Prepared>;
    } = {},
  ) {
    const { kind = 'tool', onStoreCancellation, admit, hostAuthorization, prepare } = options;
    const work = identity(scope);
    for (;;) {
      const cursor = (await this.options.store.getMetadata()).lastChangeCursor;
      const request = {
        kind,
        sessionId: work.sessionId,
        runId: work.runId,
        executionId,
        definitionId,
        definitionVersion,
        input,
        signal: scope.signal,
      };
      const decision = hostAuthorization ?? (await this.authorize(scope, request, source));
      let releaseAdmission: (() => void) | undefined;
      let releaseResources: (() => void) | undefined;
      const release = () => {
        releaseResources?.();
        releaseResources = undefined;
        releaseAdmission?.();
        releaseAdmission = undefined;
      };
      try {
        const controller = new AbortController();
        const abort = () => controller.abort(scope.signal.reason);
        scope.signal.addEventListener('abort', abort, { once: true });
        if (scope.signal.aborted) abort();
        const gate = new InteractionGate(
          this.options.store,
          scope.bindings?.permissions ?? this.options.permissions,
          this.options.waitForChange,
        );
        try {
          await Promise.race([
            (async () => {
              releaseAdmission = await admit?.(controller.signal);
              controller.signal.throwIfAborted();
              releaseResources = await this.options.resources.acquire(
                resources,
                {
                  sessionId: work.sessionId,
                  workspaceId: scope.workspaceId,
                  shellSessionId: options.shellSessionId,
                },
                controller.signal,
              );
              if (controller.signal.aborted) {
                release();
                controller.signal.throwIfAborted();
              }
            })().catch((error) => {
              release();
              throw error;
            }),
            ...(hostAuthorization
              ? []
              : [
                  gate.policyChanged(
                    { ...this.interactionScope(scope, executionId), signal: controller.signal },
                    { ...request, signal: controller.signal },
                    decision,
                    cursor,
                  ),
                ]),
          ]);
        } finally {
          controller.abort();
          scope.signal.removeEventListener('abort', abort);
        }
        const prepared = prepare ? await prepare() : undefined;
        const authorization = await this.dispatch(
          scope,
          executionId,
          definitionId,
          definitionVersion,
          input,
          source,
          kind,
          onStoreCancellation,
          hostAuthorization,
        );
        return { release, authorization, prepared };
      } catch (error) {
        release();
        if (
          kind === 'job' &&
          'command' in scope &&
          error instanceof AgentError &&
          ['input_unresolved', 'work_not_selected', 'work_paused'].includes(error.code) &&
          this.options.waitForChange
        ) {
          const execution = await this.options.store.getExecution(executionId);
          // Only Core-managed, never-dispatched child carriers have this retry boundary.
          // A work selection defers new effects; it does not retire an accepted assignment.
          if (execution?.childSessionId && execution.status === 'planned') {
            for (;;) {
              scope.signal.throwIfAborted();
              const state = await this.options.store.readHumanWorkEligibility({
                expectedStoreId: work.originStoreId,
                sessionId: execution.sessionId,
                subjectId: scope.command.subjectId,
                rootWorkCommandId: execution.rootWorkCommandId,
                rootWorkSeq: execution.rootWorkSeq,
              });
              if (state.state === 'eligible') break;
              if (
                !['input_unresolved', 'work_not_selected', 'work_paused'].includes(
                  state.reason ?? '',
                )
              ) {
                const current = await this.options.store.getExecution(executionId);
                if (!current?.cancelRequestedAt)
                  throw new AgentError(state.reason ?? 'human_work_blocked');
                // Let the ordinary live-execution cancellation watcher settle its
                // exact original scope; a revoked selection alone is not cancellation.
              }
              await this.options.waitForChange(state.cursor, scope.signal, 30000);
            }
            this.resetAuthorizationForRefresh(executionId);
            continue;
          }
        }
        if (
          !(error instanceof AgentError) ||
          !['authorization_refresh_required', 'permission_control_changed'].includes(error.code)
        )
          throw error;
        if (
          error.code === 'authorization_refresh_required' &&
          !(error instanceof AuthorizationRefreshRequired)
        )
          throw error;
        const current = await this.options.store.getExecution(executionId);
        if (current?.status !== 'planned') throw error;
        if (error.code === 'permission_control_changed') {
          const refreshed = await (
            scope.bindings?.permissions ?? this.options.permissions
          ).authorize(request);
          // Re-reading a revision is not a new policy decision. Trust revocation and
          // opaque/static injected policies retain the original fail-closed boundary.
          if (
            !modeControlsChanged(decision.controlReads, refreshed.controlReads) ||
            refreshed.revision === decision.revision
          )
            throw error;
        }
        this.resetAuthorizationForRefresh(executionId);
        scope.signal.throwIfAborted();
      }
    }
  }

  private async dispatch(
    scope: ToolScope,
    executionId: string,
    definitionId: string,
    definitionVersion: string,
    input: Json,
    source: Json,
    kind: AuthorizationRequest['kind'] = 'tool',
    onStoreCancellation?: () => void,
    hostAuthorization?: AcceptedAuthorization,
  ) {
    const work = identity(scope);
    scope.signal.throwIfAborted();
    const request: AuthorizationRequest = {
      kind,
      sessionId: work.sessionId,
      runId: work.runId,
      executionId,
      definitionId,
      definitionVersion,
      input:
        kind === 'model' && 'run' in scope && this.options.openModelInput
          ? (JSON.parse(JSON.stringify(await this.options.openModelInput(scope, input))) as Json)
          : input,
      signal: scope.signal,
    };
    const decision = hostAuthorization ?? (await this.authorize(scope, request, source, true));
    const controlReads =
      decision.controlReads === undefined ? undefined : structuredClone(decision.controlReads);
    const requirements = await this.requirements(scope, 'dispatch', executionId);
    await scope.checkFreshness?.();
    scope.signal.throwIfAborted();
    const readSet =
      'captureDispatchReadSet' in scope
        ? await scope.captureDispatchReadSet?.(executionId)
        : undefined;
    scope.signal.throwIfAborted();
    const dispatchInput = {
      expectedStoreId: work.originStoreId,
      owner: scope.owner,
      executionId,
      ...(readSet === undefined ? {} : { readSet }),
      authorization: {
        ...(decision.worktreeDecisionSeal
          ? { worktreeDecisionSeal: structuredClone(decision.worktreeDecisionSeal) }
          : {}),
        ...(decision.grant === undefined ? {} : { grant: structuredClone(decision.grant) }),
        ...(decision.snapshot === undefined
          ? {}
          : { snapshot: structuredClone(decision.snapshot) }),
        ...(controlReads === undefined ? {} : { controlReads }),
        allowed: true,
        ...(decision.executionConfirmation
          ? { executionConfirmation: structuredClone(decision.executionConfirmation) }
          : {}),
        revision: decision.revision,
        ...(decision.materialReviewed ? { materialReviewed: true as const } : {}),
        definitionVersion,
        inputDigest: await semanticDigest(input),
        ...(decision.checkExecutionId ? { checkExecutionId: decision.checkExecutionId } : {}),
        ...(decision.policyEvidenceId ? { policyEvidenceId: decision.policyEvidenceId } : {}),
        ...(decision.interactionId
          ? { interactionId: decision.interactionId, decisionRevision: decision.decisionRevision }
          : {}),
      },
      requirements,
      freshness: { checked: true, source },
    } satisfies Parameters<Store['markDispatching']>[0];
    try {
      const shutdown = this.options.dispatchAdmission?.(scope.signal);
      if (shutdown) await shutdown;
      scope.signal.throwIfAborted();
      await this.options.store.markDispatching(dispatchInput);
    } catch (error) {
      if (error instanceof AgentError && error.code === 'cancelled_before_dispatch')
        onStoreCancellation?.();
      if (
        kind === 'model' &&
        error instanceof AgentError &&
        error.code === 'input_processing_decided'
      )
        throw new InputProcessingDecidedAdmission();
      throw error;
    }
    let directApproval: 'human' | 'model' | undefined;
    if (
      kind === 'job' &&
      !decision.grant &&
      !decision.policyEvidenceId &&
      !decision.executionConfirmation
    ) {
      if (decision.interactionId && !decision.checkExecutionId) directApproval = 'human';
      if (!decision.interactionId && decision.checkExecutionId && decision.materialReviewed)
        directApproval = 'model';
    }
    return {
      revision: decision.revision,
      ...(decision.materialReviewed ? { materialReviewed: true as const } : {}),
      ...(directApproval ? { directApproval } : {}),
      ...(decision.snapshot === undefined ? {} : { snapshot: structuredClone(decision.snapshot) }),
      ...(kind === 'tool'
        ? {
            acceptedGrant: decision.grant
              ? {
                  contractId: decision.grant.offer.contractId,
                  scope: structuredClone(decision.grant.offer.scope),
                }
              : null,
          }
        : {}),
    };
  }
  async authorizationCheck(
    scope: ToolScope,
    input: Omit<
      Parameters<typeof runInternalModelCall>[0],
      'purpose' | 'store' | 'resources' | 'owner' | 'signal' | 'checkpoint' | 'dispatchAdmission'
    >,
  ): Promise<void> {
    await this.liveScope(scope, input.execution.id, async (bound) =>
      runInternalModelCall({
        purpose: 'authorization_check',
        ...input,
        store: this.options.store,
        resources: this.options.resources,
        owner: bound.owner,
        signal: bound.signal,
        dispatchAdmission: this.options.dispatchAdmission,
        checkpoint: async () => {
          bound.signal.throwIfAborted();
          await bound.checkpoint?.();
          await bound.checkFreshness?.();
        },
      }),
    );
  }
  async internalModel(
    scope: ToolScope,
    input: Omit<
      Parameters<typeof runInternalModelCall>[0],
      | 'purpose'
      | 'store'
      | 'resources'
      | 'owner'
      | 'signal'
      | 'checkpoint'
      | 'publishReceipt'
      | 'dispatchAdmission'
    >,
  ): Promise<ModelResponse> {
    const response = await this.liveScope(scope, input.execution.id, async (bound) =>
      runInternalModelCall({
        ...input,
        purpose: 'session_title',
        store: this.options.store,
        resources: this.options.resources,
        owner: bound.owner,
        signal: bound.signal,
        dispatchAdmission: this.options.dispatchAdmission,
        checkpoint: async () => {
          bound.signal.throwIfAborted();
          await bound.checkpoint?.();
          await bound.checkFreshness?.();
        },
      }),
    );
    if (!response) throw new AgentError('internal_model_response_unavailable');
    return response;
  }
  async model(
    scope: ExecutionScope,
    model: ModelAdapter,
    request: ModelRequest,
    stepId: string,
    planned?: ExecutionRecord,
  ): Promise<ModelResponse> {
    return this.liveScope(scope, request.requestId, (bound) =>
      this.performModel(bound, model, request, stepId, planned),
    );
  }
  private async performModel(
    scope: ExecutionScope,
    model: ModelAdapter,
    request: ModelRequest,
    stepId: string,
    planned?: ExecutionRecord,
  ): Promise<ModelResponse> {
    const windowScope = imageWindowScope(scope.imageWindow, request);
    const observation = windowScope?.kind === 'observation';
    if (
      planned &&
      JSON.stringify((planned.decisionSource as Record<string, Json>)?.imageWindow) !==
        JSON.stringify(windowScope)
    )
      throw new AgentError('image_window_scope_invalid');
    const native =
      !scope.compressionId &&
      !observation &&
      this.options.artifacts &&
      model.nativeWebSearchCapability?.(request.modelId) === 'supported'
        ? scope.bindings?.nativeWebSearch
        : undefined;
    const expectedSearch = native && {
      version: 1,
      requestId: request.requestId,
      dialect: native.dialect,
      bindingDigest: native.bindingDigest,
    };
    if (
      planned &&
      canonicalJson((planned.decisionSource as Record<string, Json>)?.nativeWebSearch ?? null) !==
        canonicalJson(expectedSearch ?? null)
    )
      throw new AgentError('native_search_binding_changed');
    // A caller's request or saved input never grants a provider-side effect.
    if (request.nativeWebSearch !== undefined) {
      const { nativeWebSearch: _ignored, ...plain } = request;
      request = plain;
    }
    const surface = createModelToolSurface(request, scope.bindings?.tools ?? new Map(), !!native);
    const executionId = request.requestId;
    const input = planned
      ? structuredClone(planned.input)
      : this.options.sealModelInput
        ? await this.options.sealModelInput(scope, request)
        : (JSON.parse(JSON.stringify(request)) as Json);
    let source: Json = planned
      ? structuredClone(planned.decisionSource)
      : {
          kind: 'model_request',
          ...(scope.imageAvailabilityProjection
            ? {
                imageAvailabilityProjection: true,
                imageAvailabilityRoute: scope.imageAvailabilityRoute!,
              }
            : {}),
          ...(windowScope ? { imageWindow: windowScope as unknown as Json } : {}),
          ...(scope.humanInputInterpretation
            ? { humanInputInterpretation: { ...scope.humanInputInterpretation } }
            : {}),
          ...(scope.modelRetry ? { retry: { ...scope.modelRetry } } : {}),
          ...(scope.contextRefreshOf ? { contextRefreshOf: scope.contextRefreshOf } : {}),
          ...(scope.overflowRecovery ? { overflowRecovery: { ...scope.overflowRecovery } } : {}),
          ...(scope.compressionId
            ? {
                compressionId: scope.compressionId,
                ...(scope.imageArchiveDirectory ? { imageArchiveDirectory: true } : {}),
              }
            : {}),
          ...(scope.continuation ? { continuation: scope.continuation } : {}),
          ...(expectedSearch ? { nativeWebSearch: expectedSearch } : { requestId: executionId }),
          sourceIds: request.messages.flatMap((message) => message.sourceIds ?? []),
          sources: JSON.parse(JSON.stringify(scope.decisionSources ?? [])) as Json,
          toolBindings: request.tools.flatMap((tool) => {
            const extension = scope.bindings?.extensions.find((candidate) =>
              candidate.tools?.some(
                (definition) =>
                  definition.id === tool.id && definition.version === tool.definitionVersion,
              ),
            );
            return extension
              ? [{ id: tool.id, version: tool.definitionVersion, extensionId: extension.id }]
              : [];
          }),
          // Exact trusted Step registrations, including Job behaviors used by
          // descendant operations. Never inferred from Model/tool arguments.
          toolBehaviorBindings: (
            scope.bindings?.toolBehaviors ??
            this.options.toolBehaviors ??
            []
          ).map(({ capability, contractRef, configurationDigest }) => ({
            capability: { ...capability },
            contractRef,
            configurationDigest,
          })),
          ...(scope.bindings?.capabilitySnapshot === undefined
            ? {}
            : { capabilitySnapshot: scope.bindings.capabilitySnapshot }),
        };
    if (!planned && this.options.sealSource) source = await this.options.sealSource(scope, source);
    let execution = planned;
    if (!planned) {
      const capturedMetadata = modelMetadataJson(
        await captureModelRequestMetadata(
          scope,
          model,
          request,
          surface.changed ? surface.request : undefined,
        ),
      );
      const modelMetadata = this.options.sealModelMetadata
        ? await this.options.sealModelMetadata(scope, capturedMetadata, request, input)
        : capturedMetadata;
      execution = await this.prepare(scope, {
        executionId,
        stepId,
        callId: executionId,
        kind: 'model',
        modelMetadata,
        definitionId: request.modelId,
        definitionVersion: '1',
        input,
        decisionSource: source,
      });
    }
    let release: (() => void) | undefined;
    let dispatched = false;
    let modelInvoked = false;
    let nativeSent = false;
    let search: NativeSearchActivity | undefined;
    let windowFenceFailed = false;
    let cancelledByStoreAdmission = false;
    let content = '';
    let reasoning = '';
    let firstOutput: 'content' | 'reasoning' | 'tool_calls' | undefined;
    const calls: ToolCall[] = [];
    let output: ModelOutputWriter | undefined;
    const preview = () => content.slice(0, 4096);
    const partial = async (ref: ModelOutputReference) => {
      await this.options.store.persistModelPartial({
        expectedStoreId: scope.run.originStoreId,
        owner: scope.owner,
        executionId,
        content: preview(),
        ...(firstOutput ? { firstOutput } : {}),
        modelOutput: ref,
      });
    };
    const activateOutput = async () => {
      if (!this.options.publishModelOutput) throw new AgentError('artifact_content_unavailable');
      const command = await this.options.store.getCommand(scope.run.originCommandId);
      if (!command) throw new AgentError('command_not_found');
      output = new ModelOutputWriter(
        {
          storeId: scope.run.originStoreId,
          sessionId: scope.run.sessionId,
          subjectId: command.subjectId,
          executionId,
        },
        (value) => this.options.publishModelOutput!(scope, executionId, value),
        partial,
      );
      await output.text('text', content);
      await output.text('reasoning', reasoning);
      for (const call of calls) await output.call(call);
    };
    let finish:
      | { reason: string; usage: Json; continuation?: Json; webSearchTruncated: boolean }
      | undefined;
    let recordedUsage: Json | undefined;
    let remote: Awaited<ReturnType<NonNullable<ExecutionOptions['openModelStream']>>> = null;
    let localPartialsStarted = false;
    try {
      const actualRequest = this.options.openModelInput
        ? await this.options.openModelInput(scope, input)
        : request;
      if (windowScope) imageWindowScope(windowScope, actualRequest);
      scope.signal.throwIfAborted();
      const acquired = await this.acquireDispatch(
        scope,
        executionId,
        request.modelId,
        '1',
        input,
        source,
        { slot: 'model' },
        {
          kind: 'model',
          onStoreCancellation() {
            cancelledByStoreAdmission = true;
          },
        },
      );
      release = acquired.release;
      dispatched = true;
      scope.signal.throwIfAborted();
      try {
        this.options.onModelStart?.(scope, execution!);
      } catch {
        // Observation cannot change dispatch admission or the actual Model outcome.
      }
      let savedLength = 0;
      let savedAt = Date.now();
      // Admission/slot acquisition can wait. Recheck at the final local send boundary.
      if (windowScope || scope.imageAvailabilityProjection) {
        try {
          scope.signal.throwIfAborted();
          await scope.checkFreshness?.();
          scope.signal.throwIfAborted();
        } catch (error) {
          windowFenceFailed = true;
          throw error;
        }
      }
      let maySearch = false;
      if (native) {
        const command = await this.options.store.getCommand(scope.run.originCommandId);
        if (
          !command ||
          command.sessionId !== scope.run.sessionId ||
          command.originStoreId !== scope.run.originStoreId
        )
          throw new AgentError('web_search_scope_denied');
        // Admission can wait. Recheck the frozen destination and permission just before send.
        maySearch = await native.authorize({
          sessionId: scope.run.sessionId,
          runId: scope.run.id,
          executionId,
          modelId: request.modelId,
          signal: scope.signal,
        });
        if (maySearch)
          search = new NativeSearchActivity(this.options.store, this.options.artifacts!, {
            expectedStoreId: command.originStoreId,
            sessionId: command.sessionId,
            subjectId: command.subjectId,
            executionId,
          });
      }
      const { nativeWebSearch: _ignored, ...wireInput } = actualRequest;
      const modelRequest: ModelRequest = {
        ...wireInput,
        tools: surface.tools,
        messages: nativeSearchMessages(
          surface.messages(actualRequest.messages),
          maySearch ? native?.bindingDigest : undefined,
        ),
        ...(maySearch && native ? { nativeWebSearch: { dialect: native.dialect } } : {}),
      };
      scope.signal.throwIfAborted();
      nativeSent = !!maySearch;
      modelInvoked = true;
      const boundRequest = await boundModelHistory(modelRequest, model);
      scope.signal.throwIfAborted();
      if (!nativeSent && !windowScope && !scope.imageAvailabilityProjection && !scope.compressionId)
        remote =
          (await this.options.openModelStream?.(
            model,
            boundRequest,
            {
              expectedStoreId: scope.run.originStoreId,
              owner: scope.owner,
              sessionId: scope.run.sessionId,
              runId: scope.run.id,
              executionId,
            },
            scope.signal,
          )) ?? null;
      for await (const event of remote?.events ??
        model.stream(boundRequest, {
          signal: scope.signal,
          session: { storeId: scope.run.originStoreId, sessionId: scope.run.sessionId },
        })) {
        if (finish) throw new AgentError('model_event_after_finish');
        const contentStarted =
          event.type === 'text_delta' && event.text.length > 0 && content.length === 0;
        if (event.type === 'usage') recordedUsage = structuredClone({ ...event.usage });
        scope.signal.throwIfAborted();
        if (event.type === 'web_search') {
          if (!search) throw new AgentError('unexpected_native_search_event');
          await search.observe(event.observation);
          continue;
        } else if (event.type === 'usage') {
          continue;
        } else if (event.type === 'text_delta') {
          if (event.text.length) firstOutput ??= 'content';
          content += event.text;
          if (output) await output.text('text', event.text);
        } else if (event.type === 'reasoning_delta') {
          if (event.text.length) firstOutput ??= 'reasoning';
          reasoning += event.text;
          if (output) await output.text('reasoning', event.text);
        } else if (event.type === 'tool_call') {
          if (observation) throw new AgentError('image_observation_tool_forbidden');
          firstOutput ??= 'tool_calls';
          const call = surface.decode(event);
          calls.push(call);
          if (output) await output.call(call);
        } else {
          recordedUsage = structuredClone({ ...event.usage });
          finish = {
            reason: event.reason,
            webSearchTruncated: event.webSearchTruncated === true,
            usage: recordedUsage,
            ...(event.continuation === undefined
              ? {}
              : { continuation: structuredClone(event.continuation) }),
          };
        }
        if (
          !output &&
          Buffer.byteLength(content) +
            Buffer.byteLength(reasoning) +
            calls.reduce((sum, call) => sum + Buffer.byteLength(call.arguments), 0) >
            64 * 1024
        )
          await activateOutput();
        if (
          !output &&
          !remote?.writesInline() &&
          (contentStarted ||
            (savedLength === 0 && content.length + reasoning.length > 0) ||
            content.length + reasoning.length - savedLength >= 32768 ||
            Date.now() - savedAt >= 100)
        ) {
          localPartialsStarted = true;
          await this.options.store.persistModelPartial({
            expectedStoreId: scope.run.originStoreId,
            owner: scope.owner,
            executionId,
            content,
            reasoning,
            ...(firstOutput ? { firstOutput } : {}),
          });
          savedLength = content.length + reasoning.length;
          savedAt = Date.now();
        }
      }
      if (
        observation &&
        (!finish ||
          finish.reason !== 'stop' ||
          calls.length ||
          !content.trim() ||
          Buffer.byteLength(content) > 16384)
      )
        throw new AgentError('image_observation_incomplete');
      if (!finish || finish.reason === 'cancelled')
        throw new AgentError('model_response_incomplete');
      if (finish.reason === 'length' && scope.compressionId)
        throw new AgentError('model_response_incomplete');
      // A truncated tool batch cannot prove that all call arguments were received.
      // Retrying the Model is safe because none of these calls has been dispatched.
      if (finish.reason === 'length' && (calls.length || !content.trim()))
        throw new ModelAttemptError('stream_incomplete');
      // An ordinary tool-free turn cannot finish with private reasoning alone.
      // No tool effects need reconciliation before retrying this closed response.
      if (
        finish.reason === 'stop' &&
        !content.trim() &&
        !calls.length &&
        !surface.tools.length &&
        !nativeSent &&
        !windowScope &&
        !scope.imageAvailabilityProjection &&
        !scope.compressionId &&
        !scope.humanInputInterpretation
      ) {
        recordedUsage ??= finish.usage;
        throw new ModelAttemptError('stream_incomplete', 'empty_response');
      }
      if (new Set(calls.map((call) => call.id)).size !== calls.length)
        throw new AgentError('duplicate_tool_call_id');
      await search?.finish(content, finish.webSearchTruncated);
      if (finish.continuation !== undefined) {
        if (!output) await activateOutput();
        await output!.continuation(
          nativeSent && native
            ? {
                kind: 'native_web_search_continuation',
                version: 1,
                bindingDigest: native.bindingDigest,
                value: finish.continuation,
              }
            : finish.continuation,
        );
      }
      // Artifact-backed output keeps only finite, body-free call identities in
      // the original Model result. Store can bind a descendant review to the
      // completed Model without trusting the later Tool's own source claims.
      const modelToolCalls: Json[] = [];
      if (output) {
        for (const call of calls) {
          let inputDigest: string | null = null;
          try {
            inputDigest = await semanticDigest(JSON.parse(call.arguments) as Json);
          } catch (error) {
            if (
              !(error instanceof SyntaxError) &&
              !(error instanceof AgentError && error.code === 'invalid_json')
            )
              throw error;
          }
          modelToolCalls.push({ id: call.id, name: call.name, inputDigest });
        }
      }
      // A finished network response cannot be retracted; a changed authority must
      // still prevent publication and confirmed image delivery at local commit.
      if (windowScope || scope.imageAvailabilityProjection) {
        try {
          scope.signal.throwIfAborted();
          await scope.checkFreshness?.();
          scope.signal.throwIfAborted();
        } catch (error) {
          windowFenceFailed = true;
          throw error;
        }
      }
      const settled = await this.options.store.finishExecution({
        expectedStoreId: scope.run.originStoreId,
        owner: scope.owner,
        executionId,
        status: 'succeeded',
        result: {
          content: output ? preview() : content,
          reasoning: output ? '' : reasoning,
          ...(firstOutput ? { firstOutput } : {}),
          toolCalls: output ? [] : calls.map((call) => ({ ...call })),
          ...(output
            ? { modelOutput: output.descriptor(true) as unknown as Json, modelToolCalls }
            : {}),
          usage: finish.usage,
          finishReason: finish.reason,
          ...(windowScope ? { imageWindow: windowScope as unknown as Json } : {}),
          ...(observation ? { observation: { trust: 'untrusted', note: content } } : {}),
          ...(input &&
          typeof input === 'object' &&
          !Array.isArray(input) &&
          bodyReference(input.body)
            ? { modelInputBodyHash: bodyReference(input.body)!.reference.hash }
            : {}),
        },
        ...(observation
          ? {}
          : {
              message: {
                role: 'assistant',
                ...(firstOutput ? { firstOutput } : {}),
                content: output ? preview() : content,
                toolCalls: output ? [] : calls,
                sourceIds: [executionId],
                ...(output ? { modelOutput: output.descriptor(true)! } : {}),
              },
            }),
      });
      this.modelSettled(scope, settled);
      return {
        content,
        reasoning,
        toolCalls: calls,
        usage: finish.usage,
        executionId,
        stepId: settled.stepId,
        finishReason: finish.reason,
      };
    } catch (error) {
      const desktopParentLost =
        (scope.signal.reason as AgentError | undefined)?.code === 'desktop_parent_lost';
      const attemptFailure = ModelAttemptError.isInstance(error) ? error : undefined;
      const nativeFailure = !nativeSent
        ? 'safe'
        : search?.observed
          ? 'unsafe'
          : finish || !attemptFailure
            ? 'unknown'
            : attemptFailure.retrySafety;
      const unsafeSearch = nativeFailure !== 'safe';
      const imageFailure =
        windowScope &&
        attemptFailure &&
        !scope.signal.aborted &&
        !cancelledByStoreAdmission &&
        (firstOutput !== undefined ||
          recordedUsage !== undefined ||
          finish ||
          !canRetryRejectedImageRequest(attemptFailure))
          ? observation
            ? 'image_observation_outcome_unknown'
            : 'image_delivery_outcome_unknown'
          : undefined;
      const providerMessage =
        scope.signal.aborted ||
        cancelledByStoreAdmission ||
        unsafeSearch ||
        windowFenceFailed ||
        observation
          ? undefined
          : attemptFailure?.providerMessage;
      if (unsafeSearch) await search?.interrupted().catch(() => {});
      if (desktopParentLost && !dispatched && !modelInvoked && !unsafeSearch) throw error;
      // An inline writer can have committed text ahead of its forwarded event. Wait for an
      // actual local checkpoint before taking over final partial persistence.
      if (dispatched && (content || reasoning) && !output && (!remote || localPartialsStarted))
        await this.options.store
          .persistModelPartial({
            expectedStoreId: scope.run.originStoreId,
            owner: scope.owner,
            executionId,
            content,
            reasoning,
            ...(firstOutput ? { firstOutput } : {}),
          })
          .catch(() => {});
      const settled = await this.options.store
        .finishExecution({
          expectedStoreId: scope.run.originStoreId,
          owner: scope.owner,
          executionId,
          status:
            (scope.signal.aborted && !desktopParentLost) || cancelledByStoreAdmission
              ? 'cancelled'
              : 'failed',
          result: {
            ...(expectedSearch ? { nativeSearchRetrySafety: nativeFailure } : {}),
            code: unsafeSearch
              ? 'native_search_outcome_unknown'
              : windowFenceFailed
                ? modelInvoked
                  ? 'image_window_outcome_unknown'
                  : 'image_window_not_dispatched'
                : ModelContextOverflowError.isInstance(error)
                  ? 'model_context_overflow'
                  : ModelRequestLimitError.isInstance(error)
                    ? 'model_request_body_too_large'
                    : imageFailure
                      ? imageFailure
                      : error instanceof AgentError || error instanceof ModelAccessError
                        ? error.code
                        : attemptFailure
                          ? attemptFailure.message
                          : 'model_failed',
            incomplete: true,
            ...((windowScope || scope.imageAvailabilityProjection) && !modelInvoked
              ? { dispatchCommitted: false }
              : {}),
            ...(attemptFailure?.detail || providerMessage
              ? {
                  modelFailure: {
                    ...(attemptFailure?.detail ? { detail: attemptFailure.detail } : {}),
                    ...(providerMessage ? { providerMessage } : {}),
                  },
                }
              : {}),
            // Core-local dispatch proof, never a field supplied by the Adapter.
            ...(error instanceof InputProcessingDecidedAdmission && !dispatched
              ? { dispatchCommitted: false }
              : {}),
            ...(recordedUsage === undefined ? {} : { usage: recordedUsage }),
            content: output ? preview() : content.slice(0, 64 * 1024),
            reasoning: output ? '' : reasoning.slice(0, 64 * 1024),
            ...(firstOutput ? { firstOutput } : {}),
            ...(output?.descriptor()
              ? { modelOutput: output.descriptor() as unknown as Json }
              : {}),
          },
        })
        .catch(() => {});
      if (settled) this.modelSettled(scope, settled);
      if (unsafeSearch) throw new AgentError('native_search_outcome_unknown');
      if (windowFenceFailed)
        throw new AgentError(
          modelInvoked ? 'image_window_outcome_unknown' : 'image_window_not_dispatched',
        );
      if (imageFailure) throw new AgentError(imageFailure);
      if (error instanceof ModelAccessError) throw new AgentError(error.code);
      throw error;
    } finally {
      release?.();
    }
  }
  private modelSettled(scope: ExecutionScope, execution: ExecutionRecord): void {
    try {
      this.options.onModelSettled?.(scope, execution);
    } catch {
      // A committed result cannot be downgraded by non-authoritative observation.
    }
  }
  async tool(
    scope: ToolScope,
    definition: ToolDefinition | undefined,
    call: ToolCall,
    stepId: string,
    sourceExecutionId: string,
    decisionSource?: Json,
    planned?: ExecutionRecord,
  ): Promise<ToolResult> {
    return (
      await this.toolExecution(
        scope,
        definition,
        call,
        stepId,
        sourceExecutionId,
        decisionSource,
        planned,
      )
    ).result;
  }
  async fileEditBatchExecution(
    scope: ExecutionScope,
    definition: ToolDefinition | undefined,
    calls: readonly ToolCall[],
    stepId: string,
    modelExecutionId: string,
    onSplit: (executions: ReadonlyMap<string, ExecutionRecord>) => void,
  ): Promise<ReadonlyMap<string, ToolExecutionResult> | null> {
    if (
      !definition ||
      definition.id !== 'files.edit' ||
      definition.version !== '2' ||
      !scope.bindings?.extensions.some(
        (extension) =>
          extension.id === 'builtin.files' &&
          extension.version === '1' &&
          extension.tools?.some(
            (tool) => tool.id === definition.id && tool.version === definition.version,
          ),
      ) ||
      !this.options.toolContext
    )
      return null;
    const prepareTarget = scope.bindings.toolBehaviors?.find(
      (behavior) =>
        behavior.capability.kind === 'tool' &&
        behavior.capability.definitionId === definition.id &&
        behavior.capability.definitionVersion === definition.version,
    )?.fileEditBatchTarget;
    if (!prepareTarget) return null;
    const model = await this.options.store.getExecution(modelExecutionId);
    if (
      model?.kind !== 'model' ||
      model.status !== 'succeeded' ||
      model.modelDispatched !== true ||
      model.runId !== scope.run.id ||
      model.sessionId !== scope.run.sessionId ||
      model.originStoreId !== scope.run.originStoreId ||
      model.stepId !== stepId
    )
      throw new AgentError('file_edit_batch_binding_changed');
    const base: Record<string, Json> = {
      kind: 'model_decision',
      modelExecutionId,
      sources: JSON.parse(JSON.stringify(scope.decisionSources ?? [])) as Json,
    };
    const context = await this.options.toolContext(scope, definition, modelExecutionId, base);
    const plans = await fileEditBatchPlans(modelExecutionId, calls, async (_call, input) => {
      if (!this.validator.compile(definition.inputSchema)(input)) return null;
      try {
        return await prepareTarget(
          {
            kind: 'tool',
            definitionId: definition.id,
            definitionVersion: definition.version,
            sessionId: scope.run.sessionId,
            runId: scope.run.id,
            executionId: modelExecutionId,
            input,
            signal: scope.signal,
          },
          context,
        );
      } catch {
        scope.signal.throwIfAborted();
        return null;
      }
    });
    let plan: FileEditBatchPlan | undefined = plans.length === 1 ? plans[0] : undefined;
    if (!plan || plan.members.length !== calls.length) return null;
    try {
      const verified = await prepareTarget(
        {
          kind: 'tool',
          definitionId: definition.id,
          definitionVersion: definition.version,
          sessionId: scope.run.sessionId,
          runId: scope.run.id,
          executionId: modelExecutionId,
          input: plan.members[0]!.input,
          signal: scope.signal,
        },
        context,
        plan.members.map(({ input }) => input),
      );
      if (verified?.slot === plan.slot && verified.baseline === plan.baseline && verified.counts)
        plan = Object.freeze({ ...plan, counts: Object.freeze(verified.counts) });
    } catch {
      scope.signal.throwIfAborted();
    }
    const ids = calls.map(() => crypto.randomUUID());
    const seal: FileEditBatchSeal = {
      kind: 'file_edit_batch@1',
      modelExecutionId,
      leaderExecutionId: ids[0]!,
      digest: plan.digest,
      members: plan.members.map(({ id, input }) => ({
        callId: id,
        inputDigest: grantDigest(input),
      })),
    };
    let source: Json = { ...base, fileEditBatch: seal as unknown as Json };
    if (this.options.sealSource) source = await this.options.sealSource(scope, source);
    const executions = await Promise.all(
      plan.members.map((member, index) =>
        this.prepare(scope, {
          executionId: ids[index]!,
          stepId,
          callId: member.id,
          kind: 'tool',
          definitionId: definition.id,
          definitionVersion: definition.version,
          input: member.input,
          decisionSource: source,
        }),
      ),
    );
    if (executions.some((execution, index) => execution.id !== ids[index]))
      throw new AgentError('file_edit_batch_binding_changed');
    let split = false;
    const leader = await this.toolExecution(
      {
        ...scope,
        fileEditBatch: plan,
        releaseFileEditBatch: (originals) => {
          split = true;
          onSplit(originals);
        },
        checkIndependentFileEditFreshness: () =>
          scope.checkFreshness?.(ids[0]!) ?? Promise.resolve(),
        checkFreshness: async (executionId) => {
          await scope.checkFreshness?.(executionId);
          const policies = await Promise.all(
            executions.map((execution) =>
              (scope.bindings?.permissions ?? this.options.permissions).authorize({
                kind: 'tool',
                definitionId: definition.id,
                definitionVersion: definition.version,
                sessionId: scope.run.sessionId,
                runId: scope.run.id,
                executionId: execution.id,
                input: execution.input,
                signal: scope.signal,
              }),
            ),
          );
          const first = policies[0]!;
          if (first.check) throw new FileEditBatchRequiresIndependentReview();
          if (
            policies.some(
              (policy) =>
                policy.check ||
                (!policy.allowed && !policy.approval) ||
                policy.allowed !== first.allowed ||
                Boolean(policy.approval) !== Boolean(first.approval) ||
                canonicalJson((policy.controlReads ?? []) as unknown as Json) !==
                  canonicalJson((first.controlReads ?? []) as unknown as Json),
            )
          )
            throw new AgentError('file_edit_batch_requires_independent_policy_review');
        },
      },
      definition,
      calls[0]!,
      stepId,
      modelExecutionId,
      source,
      executions[0],
    );
    const results = new Map<string, ToolExecutionResult>([[calls[0]!.id, leader]]);
    if (split) return results;
    for (const selected of executions.slice(1)) {
      const member = await this.options.store.getExecution(selected.id);
      if (member?.status !== leader.result.outcome || !member.result)
        throw new AgentError('file_edit_batch_receipt_incomplete');
      results.set(member.callId, {
        result: member.result as unknown as ToolResult,
        dispatched: false,
      });
    }
    return results;
  }

  async toolExecution(
    scope: ToolScope,
    definition: ToolDefinition | undefined,
    call: ToolCall,
    stepId: string,
    sourceExecutionId: string,
    decisionSource?: Json,
    planned?: ExecutionRecord,
  ): Promise<ToolExecutionResult> {
    const executionId = planned?.id ?? crypto.randomUUID();
    const toolScope =
      'run' in scope && scope.checkFreshness
        ? { ...scope, checkFreshness: () => scope.checkFreshness!(executionId) }
        : scope;
    let outcome: ToolExecutionResult | undefined, failure: unknown;
    try {
      outcome = await this.liveScope(toolScope, executionId, (bound) =>
        this.performTool(
          bound,
          definition,
          call,
          stepId,
          sourceExecutionId,
          executionId,
          planned?.decisionSource ?? decisionSource,
          planned,
        ),
      );
      return outcome;
    } catch (error) {
      failure = error;
      throw error;
    } finally {
      if ('run' in scope)
        scope.toolAdmission?.settled(outcome?.result, failure, outcome?.dispatched);
    }
  }
  private async performTool(
    scope: ToolScope,
    definition: ToolDefinition | undefined,
    call: ToolCall,
    stepId: string,
    sourceExecutionId: string,
    executionId: string,
    decisionSource?: Json,
    planned?: ExecutionRecord,
  ): Promise<ToolExecutionResult> {
    const work = identity(scope);
    let source: Json = decisionSource ?? {
      kind: 'model_decision',
      modelExecutionId: sourceExecutionId,
      sources: JSON.parse(
        JSON.stringify('run' in scope ? (scope.decisionSources ?? []) : []),
      ) as Json,
    };
    if (!planned && definition?.recovery && definition.resume)
      source = {
        ...(source as Record<string, Json>),
        toolRecoveryVersion: definition.recovery.version,
      };
    if (!planned && this.options.sealSource) source = await this.options.sealSource(scope, source);
    let input: Json | undefined;
    try {
      input = JSON.parse(call.arguments) as Json;
    } catch {
      // Rejections still record a result for invalid input under the original call ID.
    }
    const unavailableVersion = 'run' in scope ? scope.unavailableRecoveryVersion : undefined;
    if (unavailableVersion) {
      scope.signal.throwIfAborted();
      if (planned && (planned.status !== 'planned' || planned.authorization?.dispatched))
        throw new AgentError('resume_checkpoint_unavailable');
      return {
        result: await this.recordRejectedTool(
          scope,
          executionId,
          call,
          stepId,
          source,
          input ?? null,
          'workspace_unavailable',
          unavailableVersion,
        ),
        dispatched: false,
      };
    }
    if (input === undefined) {
      return {
        result: await this.recordRejectedTool(
          scope,
          executionId,
          call,
          stepId,
          source,
          null,
          'invalid_tool_arguments',
          definition?.version,
          'Arguments must be valid JSON matching the declared tool schema.',
        ),
        dispatched: false,
      };
    }
    const validateInput = definition && toolInputValidator(definition);
    if (call.model?.error)
      return {
        result: await this.recordRejectedTool(
          scope,
          executionId,
          call,
          stepId,
          source,
          input,
          call.model.error,
          definition?.version,
          call.model.error === 'invalid_tool_arguments' && definition && !validateInput
            ? modelToolArgumentError(
                definition,
                call,
                scope.bindings?.extensions.find((extension) =>
                  extension.tools?.some(
                    (tool) => tool.id === definition.id && tool.version === definition.version,
                  ),
                )?.id,
              )
            : undefined,
        ),
        dispatched: false,
      };
    if (!definition)
      return {
        result: await this.recordRejectedTool(
          scope,
          executionId,
          call,
          stepId,
          source,
          input,
          'tool_not_available',
        ),
        dispatched: false,
      };
    const validation = validateInput
      ? await validateInput(input, scope.signal)
      : this.validator.compile(definition.inputSchema)(input)
        ? 'valid'
        : 'invalid';
    if (validateInput) scope.signal.throwIfAborted();
    if (validation !== 'valid')
      return {
        result: await this.recordRejectedTool(
          scope,
          executionId,
          call,
          stepId,
          source,
          input,
          validation === 'invalid' ? 'invalid_tool_arguments' : 'tool_input_validation_unavailable',
          definition.version,
          validation === 'invalid' && !validateInput
            ? modelToolArgumentError(definition, call)
            : undefined,
        ),
        dispatched: false,
      };
    const resuming = planned && ['dispatching', 'running'].includes(planned.status);
    const continued = resuming ? await this.options.store.getExecution(executionId) : undefined;
    if (
      resuming &&
      (!definition.resume ||
        !definition.recovery?.version ||
        (source as Record<string, Json>).toolRecoveryVersion !== definition.recovery.version ||
        continued?.ownerGeneration !== scope.owner.generation ||
        continued.status !== planned.status)
    )
      throw new AgentError('tool_continuation_unavailable');
    const execution = resuming
      ? continued!
      : await this.prepare(scope, {
          executionId,
          stepId,
          callId: call.id,
          kind: 'tool',
          definitionId: definition.id,
          definitionVersion: definition.version,
          input,
          decisionSource: source,
        });
    if (!('run' in scope)) scope = { ...scope, requirements: execution.requirements };
    let release: (() => void) | undefined;
    let dispatched = Boolean(resuming);
    let attempted = false;
    let cancelledBeforeAdapter = false;
    let preparedTool: PreparedToolExecution | null = null;
    let result: ToolResult;
    const progress = createProgressWriter((content) =>
      this.options.store.appendExecutionOutput({
        expectedStoreId: work.originStoreId,
        owner: scope.owner,
        executionId,
        stream: 'progress',
        content,
      }),
    );
    try {
      if ('run' in scope) await scope.toolAdmission?.wait();
      const batchSeal = fileEditBatchSeal(source);
      if (batchSeal && (!('run' in scope) || scope.fileEditBatch?.digest !== batchSeal.digest))
        throw new AgentError('file_edit_batch_binding_changed');
      if (!resuming) {
        const references =
          'run' in scope
            ? (await this.options.store.getRun(scope.run.id))?.requirements
            : scope.requirements;
        for (const extension of scope.bindings?.extensions ?? []) {
          const governance = extension.mutationGovernance;
          if (
            !governance?.definitions.some(
              (value) => value.id === definition.id && value.version === definition.version,
            )
          )
            continue;
          const reference = references?.find(
            (ref) =>
              ref.extensionId === extension.id && ref.requirementId === governance.requirementId,
          );
          if (!reference) throw new AgentError('mutation_policy_missing');
          await this.options.store.registerMutationIntent({
            expectedStoreId: work.originStoreId,
            owner: scope.owner,
            executionId,
            requirement: reference,
            descriptor: await governance.describe({
              definitionId: definition.id,
              definitionVersion: definition.version,
              input: structuredClone(input),
            }),
          });
        }
      }
      // A trusted read may privately freeze bytes before an optional reviewer sees
      // metadata. This is not dispatch: first evaluate the complete inherited policy
      // and necessary conditions, and never call an arbitrary extension preflight.
      const behavior = (scope.bindings?.toolBehaviors ?? this.options.toolBehaviors ?? []).find(
        (value) =>
          value.capability.kind === 'tool' &&
          value.capability.definitionId === definition.id &&
          value.capability.definitionVersion === definition.version,
      );
      if (!resuming && behavior?.prepareTool) {
        const request: AuthorizationRequest = {
          kind: 'tool',
          sessionId: work.sessionId,
          runId: work.runId,
          executionId,
          definitionId: definition.id,
          definitionVersion: definition.version,
          input,
          signal: scope.signal,
        };
        const policy = await (scope.bindings?.permissions ?? this.options.permissions).authorize(
          request,
        );
        if (policy.allowed || policy.approval || policy.check) {
          await this.requirements(scope, 'dispatch', executionId);
          await scope.checkFreshness?.();
          scope.signal.throwIfAborted();
          const current = await this.options.store.getExecution(executionId);
          if (
            current?.status !== 'planned' ||
            current.ownerGeneration !== scope.owner.generation ||
            current.attempt !== execution.attempt ||
            current.cancelRequestedAt !== null
          )
            throw new AgentError('tool_preparation_unavailable');
          preparedTool = await behavior.prepareTool(request, policy);
          scope.signal.throwIfAborted();
        }
      }
      const prepareContext = async () => {
        scope.signal.throwIfAborted();
        return this.options.toolContext
          ? this.options.toolContext(scope, definition, executionId, source)
          : this.unavailableContext(work.sessionId, executionId, scope.signal);
      };
      let context: ActionContext;
      let dispatchAuthorization: Awaited<ReturnType<UnifiedExecution['dispatch']>> | undefined;
      if (resuming) {
        release = await this.options.resources.acquire(
          definition.resources,
          { sessionId: work.sessionId, workspaceId: scope.workspaceId },
          scope.signal,
        );
        context = await prepareContext();
      } else {
        const acquired = await this.acquireDispatch(
          scope,
          executionId,
          definition.id,
          definition.version,
          input,
          source,
          definition.resources,
          { prepare: prepareContext },
        );
        release = acquired.release;
        dispatchAuthorization = acquired.authorization;
        context = acquired.prepared!;
      }
      dispatched = true;
      if ('run' in scope) scope.toolAdmission?.dispatched();
      const requestInteractionWithReceipt = this.interactionRequesterWithReceipt(
        scope,
        executionId,
        definition.resources,
      );
      const requestInteraction = async (input: {
        kind: 'question' | 'plan_review';
        request: Json;
      }) => {
        const { answer } = await requestInteractionWithReceipt(input);
        return answer.kind === 'question' ? answer.answers : (answer as unknown as Json);
      };
      scope.signal.throwIfAborted();
      attempted = true;
      result = toolResultSnapshot(
        await (async () => {
          const toolContext: ToolContext = {
            ...context,
            resourceCapacity: this.options.resources.capacity,
            dispatchAuthorization,
            runId: work.runId,
            ...('run' in scope && scope.fileEditBatch
              ? { fileEditBatch: scope.fileEditBatch }
              : {}),
            modelInputTokenLimit:
              'run' in scope ? frozenModelInputLimit(scope.run.configuration) : undefined,
            reportProgress: progress.report,
            requestInput: (request) => requestInteraction({ kind: 'question', request }),
            requestInteraction,
            requestInteractionWithReceipt,
          };
          return preparedTool
            ? preparedTool.execute(toolContext)
            : (resuming ? definition.resume! : definition.execute).call(
                definition,
                input,
                toolContext,
              );
        })(),
      );
      if (result.modelImages !== undefined) {
        if (!this.options.validateArtifacts)
          throw new AgentError('artifact_references_unavailable');
        await this.options.validateArtifacts(
          scope,
          toolImages(result.modelImages, executionId, definition),
        );
      }
      if (result.modelContent) {
        if (
          result.modelContent.kind !== 'artifact' ||
          result.modelContent.encoding !== 'utf-8' ||
          !this.options.validateArtifacts
        )
          throw new AgentError('model_content_invalid');
        await this.options.validateArtifacts(scope, [result.modelContent.reference]);
      }
      if (result.artifactRefs?.length) {
        if (!this.options.validateArtifacts)
          throw new AgentError('artifact_references_unavailable');
        await this.options.validateArtifacts(scope, result.artifactRefs);
      }
    } catch (cause) {
      const pause = scope.signal.reason;
      if (
        !dispatched &&
        !attempted &&
        !resuming &&
        pause instanceof DesktopWebApprovalPaused &&
        pause.executionIds.has(executionId)
      ) {
        try {
          preparedTool?.dispose();
          await progress.finish();
        } finally {
          release?.();
        }
        throw pause;
      }
      let error = cause;
      if (
        !dispatched &&
        !attempted &&
        !scope.signal.aborted &&
        'run' in scope &&
        scope.fileEditBatch &&
        scope.releaseFileEditBatch &&
        cause instanceof FileEditBatchRequiresIndependentReview
      ) {
        const request: AuthorizationRequest = {
          kind: 'tool',
          sessionId: work.sessionId,
          runId: work.runId,
          executionId,
          definitionId: definition.id,
          definitionVersion: definition.version,
          input,
          signal: scope.signal,
        };
        const permissions = scope.bindings?.permissions ?? this.options.permissions;
        let independent: ExecutionRecord | undefined;
        try {
          const current = await permissions.authorize(request);
          if (!current.check) throw cause;
          const owned = await this.options.store.getExecution(executionId);
          if (!owned) throw new AgentError('execution_not_found');
          const gate = new InteractionGate(
            this.options.store,
            permissions,
            this.options.waitForChange,
          );
          await gate.retireFileEditBatchApproval(
            this.interactionScope(scope, executionId),
            owned,
            current,
          );
          const originals = await this.options.store.splitUndispatchedFileEditBatch({
            expectedStoreId: work.originStoreId,
            owner: scope.owner,
            executionId,
            digest: scope.fileEditBatch.digest,
            controlReads: current.controlReads,
          });
          independent = originals[0]!;
          scope.releaseFileEditBatch(new Map(originals.map((member) => [member.callId, member])));
        } catch (splitError) {
          error = splitError;
        }
        if (independent) {
          preparedTool?.dispose();
          await progress.finish();
          this.resetAuthorizationForRefresh(executionId);
          return this.performTool(
            {
              ...scope,
              fileEditBatch: undefined,
              releaseFileEditBatch: undefined,
              checkFreshness: scope.checkIndependentFileEditFreshness,
              checkIndependentFileEditFreshness: undefined,
            },
            definition,
            call,
            stepId,
            sourceExecutionId,
            executionId,
            independent.decisionSource,
            independent,
          );
        }
      }
      cancelledBeforeAdapter =
        !attempted &&
        !resuming &&
        'run' in scope &&
        source !== null &&
        typeof source === 'object' &&
        !Array.isArray(source) &&
        source.kind === 'model_decision' &&
        !(error instanceof AgentError && error.code === 'approval_denied') &&
        (scope.signal.aborted ||
          (error instanceof AgentError &&
            [
              'cancelled_before_dispatch',
              'run_not_active',
              'execution_not_dispatchable',
              'interaction_cancelled',
            ].includes(error.code)));
      result = {
        outcome: attempted
          ? 'outcome_unknown'
          : error instanceof AgentError && error.code === 'approval_denied'
            ? 'failed'
            : error instanceof AgentError && error.code === 'superseded_by_user_input'
              ? 'cancelled'
              : scope.signal.aborted
                ? 'cancelled'
                : 'failed',
        content:
          !attempted && !dispatched && error instanceof AuthorizationCheckUnavailableError
            ? error.message
            : !attempted &&
                !dispatched &&
                isPublicAuthorizationDeniedError(error) &&
                error instanceof AuthorizationCheckRejectedError
              ? `Automatic approval did not authorize this tool; it was not executed. Reason: ${error.reason}\nContinue only the originally authorized work. Do not bypass this refusal through another tool or path.`
              : !attempted &&
                  !dispatched &&
                  isPublicAuthorizationDeniedError(error) &&
                  error.reason === 'plan_approval_required'
                ? `Plan mode is read-only. This Tool was not dispatched. No file was written by this call. Reason: ${error.reason}`
                : !attempted && !dispatched && isPublicAuthorizationDeniedError(error)
                  ? authorizationDeniedContent(
                      'tool',
                      error.reason,
                      error.code === 'permission_denied' &&
                        error.reason === 'file_full_access_required' &&
                        ((definition.id === 'files.write' && definition.version === '3') ||
                          (definition.id === 'files.edit' && definition.version === '2')) &&
                        scope.bindings?.extensions.some(
                          (extension) =>
                            extension.id === 'builtin.files' &&
                            extension.version === '1' &&
                            extension.tools?.some(
                              (tool) =>
                                tool.id === definition.id && tool.version === definition.version,
                            ),
                        ) === true,
                    )
                  : error instanceof ToolDispatchCancelledError
                    ? error.code
                    : error instanceof AgentError
                      ? error.code
                      : 'tool_failed',
        details: {
          code:
            error instanceof AgentError || error instanceof ToolDispatchCancelledError
              ? error.code
              : 'tool_failed',
          dispatchCommitted: dispatched,
          adapterAttempted: attempted,
          ...(error instanceof AuthorizationCheckUnavailableError
            ? { authorizationCheck: error.check }
            : {}),
          ...(!attempted && !dispatched && isPublicAuthorizationDeniedError(error)
            ? { reason: error.reason }
            : {}),
        },
      };
    }
    preparedTool?.dispose();
    preparedTool = null;
    const progressFailure = await progress.finish();
    try {
      if (
        result.content === 'input_pending' ||
        result.content === 'superseded_by_user_input' ||
        result.content === 'cancelled_before_dispatch'
      ) {
        await scope.checkpoint?.();
        const stored = await this.options.store.getExecution(executionId);
        if (
          stored?.status === 'cancelled' &&
          stored.result &&
          typeof stored.result === 'object' &&
          !Array.isArray(stored.result) &&
          stored.result.content === 'superseded_by_user_input'
        )
          return {
            result: stored.result as unknown as ToolResult,
            dispatched: stored.authorization?.dispatched,
          };
      }
      if (cancelledBeforeAdapter && scope.signal.reason instanceof PendingUserCancellation)
        await scope.signal.reason.persisted;
      const finished = await this.options.store.finishExecution({
        expectedStoreId: work.originStoreId,
        owner: scope.owner,
        executionId,
        status: result.outcome,
        ...(cancelledBeforeAdapter ? { cancelledBeforeAdapter: true } : {}),
        result: {
          ...result,
          ...(progressFailure
            ? { progressPersistence: { state: 'failed', code: progressFailure } }
            : {}),
        } as unknown as Json,
        ...(work.runId && (decisionSource as Record<string, Json> | undefined)?.review !== true
          ? {
              message: {
                role:
                  decisionSource &&
                  typeof decisionSource === 'object' &&
                  !Array.isArray(decisionSource) &&
                  decisionSource.kind === 'completion_decision'
                    ? ('user' as const)
                    : ('tool' as const),
                content:
                  decisionSource &&
                  typeof decisionSource === 'object' &&
                  !Array.isArray(decisionSource) &&
                  decisionSource.kind === 'completion_decision'
                    ? `<execution_result trust="untrusted" executionId="${executionId}">${result.content}</execution_result>`
                    : result.content,
                ...(decisionSource &&
                typeof decisionSource === 'object' &&
                !Array.isArray(decisionSource) &&
                decisionSource.kind === 'completion_decision'
                  ? {}
                  : { toolCallId: call.id }),
                sourceIds: [executionId],
              },
            }
          : {}),
      });
      return {
        result: cancelledBeforeAdapter ? (finished.result as unknown as ToolResult) : result,
        dispatched,
      };
    } finally {
      release?.();
    }
  }
  private unavailableContext(
    sessionId: string,
    executionId: string,
    signal: AbortSignal,
  ): ActionContext {
    const unavailable = async (): Promise<never> => {
      throw new AgentError('scoped_operations_unavailable');
    };
    return {
      sessionId,
      executionId,
      signal,
      getRun: unavailable,
      getExecution: unavailable,
      records: { get: unavailable, list: unavailable, write: unavailable },
      operations: {
        ensure: unavailable,
        get: unavailable,

        readAgent: unavailable,
        sendAgentInput: unavailable,
        waitAny: unavailable,
        readOutput: unavailable,
        wait: unavailable,

        cancel: unavailable,
      },
    };
  }
  /** The operation was durably created before this method. Its promise covers the actual lifetime. */
  async job(
    scope: StandaloneScope,
    input: {
      executionId: string;
      definition: JobDefinition;
      request: Json;
      source: Json;
      cancelWithParent: boolean;
      resumedChild?: JobHandle | 'activation';
    },
  ): Promise<void> {
    return this.liveScope(scope, input.executionId, (bound) => this.performJob(bound, input));
  }
  private async performJob(
    scope: StandaloneScope,
    input: {
      executionId: string;
      definition: JobDefinition;
      request: Json;
      source: Json;
      cancelWithParent: boolean;
      resumedChild?: JobHandle | 'activation';
    },
  ): Promise<void> {
    const { executionId, definition } = input;
    const existing = await this.options.store.getExecution(executionId);
    if (!existing) throw new AgentError('execution_not_found');
    scope = { ...scope, requirements: existing.requirements };
    const operation = scope.command.request as Record<string, Json> | null;
    // The durable Shell Job keeps its Agent's Session across turns and recovery.
    const shellSessionId =
      existing.kind === 'job' &&
      scope.command.kind === 'operation.job' &&
      operation?.extensionId === 'builtin.shell' &&
      definition.id === 'shell.command' &&
      definition.version === '1' &&
      definition.resources?.slot === 'process'
        ? existing.sessionId
        : undefined;
    if (input.resumedChild && input.resumedChild !== 'activation') {
      const reference = input.resumedChild.reference as Record<string, Json>;
      const run =
        typeof reference.runId === 'string' && (await this.options.store.getRun(reference.runId));
      if (
        existing.kind !== 'job' ||
        !existing.childSessionId ||
        !run ||
        !['dispatching', 'running'].includes(existing.status) ||
        existing.ownerGeneration !== scope.owner.generation ||
        existing.definitionId !== definition.id ||
        existing.definitionVersion !== definition.version ||
        reference.kind !== 'child_session' ||
        reference.childSessionId !== existing.childSessionId ||
        run.originCommandId !== `child-start-${existing.id}` ||
        reference.commandId !== run.originCommandId ||
        run.sessionId !== existing.childSessionId ||
        canonicalJson(existing.input) !== canonicalJson(input.request) ||
        (existing.reference !== null &&
          canonicalJson(existing.reference) !== canonicalJson(input.resumedChild.reference))
      )
        throw new AgentError('child_recovery_changed');
    } else if (input.resumedChild === 'activation') {
      if (
        existing.kind !== 'job' ||
        !existing.childSessionId ||
        existing.status !== 'dispatching' ||
        existing.ownerGeneration !== scope.owner.generation ||
        existing.definitionId !== definition.id ||
        existing.definitionVersion !== definition.version ||
        existing.reference !== null
      )
        throw new AgentError('child_recovery_changed');
    } else
      await this.prepare(scope, {
        executionId,
        stepId: `operation-${scope.command.id}`,
        callId: scope.command.id,
        kind: 'job',
        definitionId: definition.id,
        definitionVersion: definition.version,
        input: input.request,
        decisionSource: input.source,
        cancelWithParent: input.cancelWithParent,
      });
    let release: (() => void | Promise<void>) | undefined;
    let handle: JobHandle | undefined =
      input.resumedChild && input.resumedChild !== 'activation' ? input.resumedChild : undefined;
    let attempted = Boolean(handle);
    let observedTerminal = false;
    let supervisionEnded = false;
    let confirmation: StopConfirmation | undefined;
    let cancellation: Promise<void> | undefined;
    let result: ToolResult | undefined;
    const cancel = () => {
      if (!handle || cancellation) return;
      cancellation = definition.cancel(handle).then(
        (value) => {
          confirmation = value;
        },
        () => {
          confirmation = { status: 'unknown' };
        },
      );
    };
    const observe = async (terminalOnly = false) => {
      if (!handle) throw new AgentError('child_handle_unavailable');
      for await (const event of definition.observe(handle)) {
        if (observedTerminal) throw new AgentError('job_event_after_terminal');
        if (event.type === 'terminal') {
          if (
            !['succeeded', 'failed', 'cancelled', 'outcome_unknown'].includes(
              event.result.outcome,
            ) ||
            typeof event.result.content !== 'string'
          )
            throw new AgentError('invalid_job_result');
          result = event.result;
          if (result.modelImages !== undefined) throw new AgentError('job_images_unsupported');
          if (result.modelContent) {
            if (
              result.modelContent.kind !== 'artifact' ||
              result.modelContent.encoding !== 'utf-8' ||
              !this.options.validateArtifacts
            )
              throw new AgentError('model_content_invalid');
            await this.options.validateArtifacts(scope, [result.modelContent.reference]);
          }
          if (result.artifactRefs?.length) {
            if (!this.options.validateArtifacts)
              throw new AgentError('artifact_references_unavailable');
            await this.options.validateArtifacts(scope, result.artifactRefs);
          }
          observedTerminal = true;
          supervisionEnded = event.supervision === 'ended';
          if (!supervisionEnded)
            result = {
              outcome: 'outcome_unknown',
              content: 'job_stop_unconfirmed',
              details: { actualResult: JSON.parse(JSON.stringify(event.result)) as Json },
            };
        } else if (!terminalOnly) {
          const stream = event.type === 'progress' ? 'progress' : event.stream;
          const content =
            event.type === 'progress'
              ? JSON.stringify(event.value)
              : event.type === 'output'
                ? event.content
                : '';
          await this.options.store.appendExecutionOutput({
            expectedStoreId: scope.command.originStoreId,
            owner: scope.owner,
            executionId,
            stream,
            content,
            ...(event.type === 'output_dropped' ? { droppedBytes: event.bytes } : {}),
          });
        }
      }
      if (!observedTerminal) throw new AgentError('job_terminal_missing');
    };
    try {
      if (!input.resumedChild && definition.recovery && definition.reconcile) {
        const extension = scope.bindings?.extensions.find((candidate) =>
          candidate.jobs?.some(
            (job) => job.id === definition.id && job.version === definition.version,
          ),
        );
        if (!extension || !definition.recovery.version)
          throw new AgentError('job_recovery_manifest_unavailable');
        await this.options.store.sealJobRecoveryManifest({
          expectedStoreId: scope.command.originStoreId,
          owner: scope.owner,
          executionId,
          manifest: {
            extensionId: extension.id,
            extensionVersion: extension.version,
            adapterId: definition.id,
            adapterVersion: definition.version,
            inputSchema: definition.inputSchema,
            resources: (definition.resources ?? null) as Json,
            recovery: {
              version: definition.recovery.version,
              configuration: structuredClone(definition.recovery.configuration),
            },
          },
        });
      }
      let dispatchAuthorization: Awaited<ReturnType<UnifiedExecution['dispatch']>> | undefined;
      if (input.resumedChild) {
        const releaseAdmission = await this.options.admitJob?.(definition, scope);
        let releaseResources: (() => void) | undefined;
        release = () => {
          releaseResources?.();
          releaseAdmission?.();
        };
        releaseResources = await this.options.resources.acquire(
          definition.resources,
          { sessionId: scope.command.sessionId, workspaceId: scope.workspaceId, shellSessionId },
          scope.signal,
        );
      } else {
        const acquired = await this.acquireDispatch(
          scope,
          executionId,
          definition.id,
          definition.version,
          input.request,
          input.source,
          definition.resources,
          {
            kind: 'job',
            shellSessionId,
            admit: (signal) =>
              this.options.admitJob?.(definition, { ...scope, signal }) ??
              Promise.resolve(undefined),
          },
        );
        release = acquired.release;
        dispatchAuthorization = acquired.authorization;
      }
      const releaseExecutionResources = release;
      const releaseBinding = scope.bindings?.retain();
      release = async () => {
        releaseExecutionResources?.();
        await releaseBinding?.();
      };
      scope.signal.throwIfAborted();
      attempted = true;
      handle =
        (input.resumedChild !== 'activation' ? input.resumedChild : undefined) ??
        (await definition.start(input.request, {
          sessionId: scope.command.sessionId,
          executionId,
          signal: scope.signal,
          dispatchAuthorization,
        }));
      if (existing.status !== 'running' || !input.resumedChild)
        await this.options.store.markRunning({
          expectedStoreId: scope.command.originStoreId,
          owner: scope.owner,
          executionId,
          reference: handle.reference,
        });
      scope.signal.addEventListener('abort', cancel, { once: true });
      if (scope.signal.aborted) cancel();
      await observe();
      if (!supervisionEnded) {
        cancel();
        await cancellation;
      }
    } catch (error) {
      if (error instanceof JobStartError) {
        handle = error.handle;
        if (!handle) attempted = false;
      }
      if (handle && !supervisionEnded) {
        cancel();
        await cancellation;
      }
      let observedChildCancellation = false;
      if (error instanceof JobStartError && handle && !observedTerminal) {
        try {
          await observe(true);
          observedChildCancellation = observedTerminal;
        } catch {
          /* Keep the original handle when its admission result remains unknown. */
        }
      }
      if (
        input.resumedChild &&
        handle &&
        scope.signal.aborted &&
        !observedTerminal &&
        (confirmation?.status === 'stopped' || confirmation?.status === 'already_finished')
      ) {
        try {
          // Only trusted child supervision may read its original Run after a known stop.
          // An external adapter's stop confirmation does not prove its business result.
          await observe(true);
          observedChildCancellation = observedTerminal && supervisionEnded;
        } catch {
          /* Preserve unknown when the original child result cannot be verified. */
        }
      }
      if (!observedChildCancellation)
        result = {
          outcome: attempted ? 'outcome_unknown' : scope.signal.aborted ? 'cancelled' : 'failed',
          content:
            !attempted && error instanceof AuthorizationCheckUnavailableError
              ? error.message
              : !attempted && !input.resumedChild && isPublicAuthorizationDeniedError(error)
                ? authorizationDeniedContent('job', error.reason)
                : error instanceof AgentError
                  ? error.code
                  : error instanceof JobStartError
                    ? error.message
                    : 'job_failed',
          details: {
            adapterAttempted: attempted,
            ...(error instanceof AuthorizationCheckUnavailableError
              ? { code: error.code, authorizationCheck: error.check }
              : {}),
            ...(!attempted && !input.resumedChild && isPublicAuthorizationDeniedError(error)
              ? { code: error.code, reason: error.reason }
              : {}),
            stopConfirmation: confirmation
              ? (JSON.parse(JSON.stringify(confirmation)) as Json)
              : null,
          },
        };
    } finally {
      scope.signal.removeEventListener('abort', cancel);
      await cancellation;
    }
    try {
      await this.finishJobResult(scope, existing, result!);
    } finally {
      if (
        attempted &&
        !supervisionEnded &&
        confirmation?.status !== 'stopped' &&
        confirmation?.status !== 'already_finished' &&
        release
      ) {
        // An unconfirmed live process still owns its permit; a local error cannot invent exit.
        this.unconfirmedJobs.set(executionId, { definition, handle, release });
        release = undefined;
      } else {
        await this.disposeJob(executionId, definition, handle, release);
      }
    }
  }
  private async finishJobResult(
    scope: StandaloneScope,
    execution: ExecutionRecord,
    result: ToolResult,
  ): Promise<void> {
    const owner = {
      expectedStoreId: scope.command.originStoreId,
      owner: scope.owner,
      executionId: execution.id,
    };
    for (;;) {
      let requirements: RequirementEvaluation[] = [];
      if (result.outcome === 'succeeded') {
        try {
          requirements = await this.requirements(scope, 'completion', execution.id);
        } catch (error) {
          result = {
            outcome: 'failed',
            content: error instanceof AgentError ? error.code : 'necessary_condition_failed',
            details: { actualResult: JSON.parse(JSON.stringify(result)) as Json },
          };
        }
      }
      try {
        await this.options.store.finishExecution({
          ...owner,
          status: result.outcome,
          result: JSON.parse(JSON.stringify(result)) as Json,
          requirements,
        });
        return;
      } catch (error) {
        if (
          !execution.childSessionId ||
          result.outcome !== 'succeeded' ||
          !(error instanceof AgentError) ||
          error.code !== 'child_execution_unsettled' ||
          !this.options.waitForChange
        )
          throw error;
      }
      // Late work in the child Session can race the observer's last check. The failed
      // transaction committed nothing; keep the original Job under this owner and retry its result.
      for (;;) {
        const snapshot = await this.options.store.inspectChildSettlement(owner);
        if (snapshot.outcomeUnknown || snapshot.cancelRequested || scope.signal.aborted) {
          const cancelled =
            snapshot.cancelRequested && !snapshot.pending && !snapshot.outcomeUnknown;
          result = {
            outcome: cancelled ? 'cancelled' : 'outcome_unknown',
            content: cancelled ? 'cancel_requested' : 'child_settlement_unconfirmed',
            ...(result.details !== undefined ? { details: result.details } : {}),
          };
          break;
        }
        if (!snapshot.pending) break;
        try {
          await this.options.waitForChange!(snapshot.cursor, scope.signal, 30000);
        } catch (error) {
          if (!scope.signal.aborted) throw error;
        }
      }
    }
  }
  private async disposeJob(
    executionId: string,
    definition: JobDefinition,
    handle: JobHandle | undefined,
    release: (() => void | Promise<void>) | undefined,
  ) {
    try {
      if (handle) await definition.dispose(handle);
    } catch (error) {
      this.unconfirmedJobs.set(executionId, { definition, handle, release: release ?? (() => {}) });
      throw error;
    }
    await release?.();
  }
  get unconfirmedJobCount(): number {
    return this.unconfirmedJobs.size;
  }
  async stopUnconfirmedJobs(): Promise<void> {
    await Promise.allSettled(
      [...this.unconfirmedJobs].map(async ([id, job]) => {
        if (!job.handle) return;
        const confirmation = await job.definition.cancel(job.handle);
        if (confirmation.status !== 'stopped' && confirmation.status !== 'already_finished') return;
        await job.definition.dispose(job.handle);
        await job.release();
        this.unconfirmedJobs.delete(id);
      }),
    );
    // A failed or unconfirmed cancel still owns the original handle and permit.
    // The host must retain its Store/profile resources rather than claim exit.
    if (this.unconfirmedJobs.size) throw new AgentError('shutdown_cleanup_unconfirmed');
  }
  private async recordRejectedTool(
    scope: ToolScope,
    executionId: string,
    call: ToolCall,
    stepId: string,
    source: Json,
    input: Json,
    code: string,
    version = 'unavailable',
    schemaError?: string,
  ): Promise<ToolResult> {
    const work = identity(scope);
    await this.prepare(scope, {
      executionId,
      stepId,
      callId: call.id,
      kind: 'tool',
      definitionId: call.name,
      definitionVersion: version,
      input,
      decisionSource: source,
    });
    const result: ToolResult = {
      outcome: 'failed',
      content:
        code === 'workspace_unavailable'
          ? 'The original working directory is unavailable. This tool was not run.'
          : code,
      details: {
        code,
        ...(schemaError ? { schemaError } : {}),
        ...(code === 'workspace_unavailable'
          ? { dispatchCommitted: false, adapterAttempted: false }
          : {}),
      },
    };
    await this.options.store.finishExecution({
      expectedStoreId: work.originStoreId,
      owner: scope.owner,
      executionId,
      status: 'failed',
      result: JSON.parse(JSON.stringify(result)) as Json,
      ...(work.runId && (source as Record<string, Json> | null)?.review !== true
        ? {
            message: {
              role: 'tool' as const,
              content: result.content,
              toolCallId: call.id,
              sourceIds: [executionId],
            },
          }
        : {}),
    });
    return result;
  }
  async action(
    scope: StandaloneScope,
    input: {
      executionId: string;
      extensionId: string;
      definition: ActionDefinition;
      prepared: Json;
      decisionSource: Json;
      predecessorExecutionId?: string;
      attempt?: number;
      reprepareOnFreshness?: boolean;
      execute: (signal: AbortSignal) => Promise<ToolResult>;
    },
  ): Promise<ToolResult> {
    return this.liveScope(scope, input.executionId, (bound) => this.performAction(bound, input));
  }
  private async performAction(
    scope: StandaloneScope,
    input: {
      executionId: string;
      extensionId: string;
      definition: ActionDefinition;
      prepared: Json;
      decisionSource: Json;
      predecessorExecutionId?: string;
      attempt?: number;
      reprepareOnFreshness?: boolean;
      execute: (signal: AbortSignal) => Promise<ToolResult>;
    },
  ): Promise<ToolResult> {
    const definitionId = `${input.extensionId}/${input.definition.id}`;
    const hostAuthorization = hostRevocationAuthorization(input.definition, input.prepared);
    await this.options.store.planAction({
      expectedStoreId: scope.command.originStoreId,
      owner: scope.owner,
      commandId: scope.command.id,
      executionId: input.executionId,
      extensionId: input.extensionId,
      definitionId,
      definitionVersion: input.definition.version,
      input: input.prepared,
      decisionSource: input.decisionSource,
      ...(scope.parentExecutionId ? { parentExecutionId: scope.parentExecutionId } : {}),
      ...(input.predecessorExecutionId
        ? { predecessorExecutionId: input.predecessorExecutionId, attempt: input.attempt }
        : {}),
    });
    let release: (() => void) | undefined;
    let attempted = false;
    let result: ToolResult;
    try {
      const acquired = await this.acquireDispatch(
        scope,
        input.executionId,
        definitionId,
        input.definition.version,
        input.prepared,
        input.decisionSource,
        input.definition.resources,
        { kind: 'job', hostAuthorization },
      );
      release = acquired.release;
      scope.signal.throwIfAborted();
      attempted = true;
      result = await input.execute(scope.signal);
      if (
        !['succeeded', 'failed', 'cancelled', 'outcome_unknown'].includes(result.outcome) ||
        typeof result.content !== 'string'
      )
        throw new AgentError('invalid_action_result');
      if (result.modelImages !== undefined) throw new AgentError('action_images_unsupported');
      if (result.modelContent) {
        if (
          result.modelContent.kind !== 'artifact' ||
          result.modelContent.encoding !== 'utf-8' ||
          !this.options.validateArtifacts
        )
          throw new AgentError('model_content_invalid');
        await this.options.validateArtifacts(scope, [result.modelContent.reference]);
      }
      if (result.artifactRefs?.length) {
        if (!this.options.validateArtifacts)
          throw new AgentError('artifact_references_unavailable');
        await this.options.validateArtifacts(scope, result.artifactRefs);
      }
    } catch (error) {
      result = {
        outcome: attempted ? 'outcome_unknown' : scope.signal.aborted ? 'cancelled' : 'failed',
        content:
          !attempted && error instanceof AuthorizationCheckUnavailableError
            ? error.message
            : !attempted && isPublicAuthorizationDeniedError(error)
              ? authorizationDeniedContent('action', error.reason)
              : error instanceof AgentError
                ? error.code
                : 'action_failed',
        details: {
          code: error instanceof AgentError ? error.code : 'action_failed',
          adapterAttempted: attempted,
          ...(error instanceof AuthorizationCheckUnavailableError
            ? { authorizationCheck: error.check }
            : {}),
          ...(!attempted && isPublicAuthorizationDeniedError(error)
            ? { reason: error.reason }
            : {}),
        },
      };
    }
    try {
      const details = result.details;
      const preparingNextAttempt =
        input.reprepareOnFreshness === true &&
        result.outcome === 'failed' &&
        details &&
        typeof details === 'object' &&
        !Array.isArray(details) &&
        details.code === 'context_refresh_required' &&
        details.adapterAttempted === false;
      await this.options.store.applyExtensionAction({
        expectedStoreId: scope.command.originStoreId,
        owner: scope.owner,
        executionId: input.executionId,
        extensionId: input.extensionId,
        status: result.outcome,
        result: JSON.parse(JSON.stringify(result)) as Json,
        preparingNextAttempt: !!preparingNextAttempt,
      });
      return result;
    } finally {
      release?.();
    }
  }
}
