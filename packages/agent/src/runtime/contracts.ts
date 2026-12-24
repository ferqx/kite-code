import type { ModelAdapter, ModelMessage, ModelRequest } from '@kite-ai/ai';
import type { ArtifactContentStore } from '../artifact-port';
import type { CompressionHistory, ContextOverflowRecovery } from '../compression-window';
import {
  type ContextCompressor,
  type ContextSource,
  type ContextSources,
  type SourceRequest,
  sealCompressor,
} from '../context';
import type { readSkillReceipts, SkillReceiptCursor } from '../context-skill-receipts';
import type { ScopedBindings } from '../execution';
import {
  defaultAuthorizationCheckTimeoutMs,
  maximumAuthorizationCheckTimeoutMs,
} from '../execution/authorization-timing';
import { inheritHostRevocation } from '../execution/host-control';
import type { WorkspaceSerialLocks } from '../execution/resource-port';
import type {
  Extension,
  JobDefinition,
  NecessaryConditions,
  PermissionDecision,
  Permissions,
  RunInitializationContext,
  ToolDefinition,
} from '../extensions';
import { sealForkRule } from '../extensions/fork';
import type { WorkingInputFilesPort } from '../input-working-files';
import { canonicalJson } from '../json';
import type { LoopContext, ToolFailureStreak } from '../loop';
import type { ModelRetrySource } from '../model-attempt';
import type { DecodedModelOutput } from '../model-output';
import type { ModelInputMetadata } from '../model-snapshot';
import type { RunFileExecutor } from '../run-file-effects';
import type { AuthorizationCheckIdentity, Store } from '../storage/port';
import {
  AgentError,
  type ChildConfiguration,
  type CommandRecord,
  type DesktopShellBackend,
  type DesktopShellSelection,
  type ExecutionRecord,
  type Json,
  type JsonSchema,
  type ModelInputIdentity,
  type RequirementRef,
  type RunRecord,
  type SessionRecord,
  type WorkspaceRecord,
} from '../storage/types';
import { inheritToolBehaviorDefinition, type TrustedToolBehavior } from '../tool-behavior';

/** A trusted configuration producer could not confirm cleanup of its actual preparation resources. */
export class ConfigurationPreparationCleanupError extends AgentError {
  declare readonly cause: {
    readonly originalError: unknown;
    readonly cleanupError: unknown;
    readonly resources: object;
  };
  constructor(input: {
    originalError: unknown;
    cleanupError: unknown;
    resources: object;
  }) {
    super('configuration_cleanup_unconfirmed');
    this.name = 'ConfigurationPreparationCleanupError';
    Object.defineProperty(this, 'cause', { value: Object.freeze({ ...input }), enumerable: false });
  }
}

export type SessionShell = DesktopShellBackend | (() => Promise<DesktopShellBackend>);

export async function writeWithSessionShell<T>(
  shell: SessionShell | undefined,
  write: (selection?: DesktopShellSelection) => Promise<T>,
): Promise<T> {
  if (typeof shell !== 'function') return write(shell);
  try {
    return await write('use-preference');
  } catch (error) {
    // Only the rolled-back, undispatched automatic binding requests discovery.
    if (!(error instanceof AgentError) || error.code !== 'desktop_shell_selection_required')
      throw error;
  }
  return write(await shell());
}
export interface ModelInputSnapshot extends Omit<ModelInputIdentity, 'modelId'> {
  storeId: string;
  bodyHash: string;
  bodyBytes: string;
  snapshotCursor: string;
  request: ModelRequest;
  metadata: ModelInputMetadata;
}
export interface ModelOutputSnapshot extends Omit<ModelInputIdentity, 'modelId' | 'confirmation'> {
  storeId: string;
  snapshotCursor: string;
  bodyHash: string;
  bodyBytes: string;
  contentBytes: string;
  reasoningBytes: string;
  output: {
    content: string;
    reasoning: string;
    toolCalls: import('../storage/types').ToolCall[];
    complete: boolean;
  };
}

export function freeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}
export function sealExtension(extension: Extension): Extension {
  const recordKeys = new Map<string, boolean>();
  for (const definition of extension.records ?? []) {
    const key = `${definition.contentType}/${definition.contentVersion}`;
    if (recordKeys.has(key) && (definition.fork || recordKeys.get(key)))
      throw new AgentError('fork_rule_conflict');
    recordKeys.set(key, !!definition.fork);
  }
  const definitions = <T extends { inputSchema: JsonSchema; resources?: unknown }>(
    values: readonly T[] | undefined,
  ) =>
    values?.map((definition) => {
      const sealed = Object.freeze({
        ...definition,
        inputSchema: freeze(structuredClone(definition.inputSchema)),
        ...('model' in definition && definition.model !== undefined
          ? { model: freeze(structuredClone(definition.model)) }
          : {}),
        ...(definition.resources === undefined
          ? {}
          : { resources: freeze(structuredClone(definition.resources)) }),
        ...('recovery' in definition && definition.recovery !== undefined
          ? { recovery: freeze(structuredClone(definition.recovery)) }
          : {}),
      }) as T;
      inheritHostRevocation(definition, sealed);
      inheritToolBehaviorDefinition(
        definition as unknown as ToolDefinition,
        sealed as unknown as ToolDefinition,
      );
      return sealed;
    });
  return Object.freeze({
    ...extension,
    ...(extension.compression ? { compression: sealCompressor(extension.compression) } : {}),
    ...(extension.mutationGovernance
      ? {
          mutationGovernance: Object.freeze({
            ...extension.mutationGovernance,
            definitions: freeze(structuredClone(extension.mutationGovernance.definitions)),
          }),
        }
      : {}),
    ...(extension.completionGovernance
      ? { completionGovernance: Object.freeze({ ...extension.completionGovernance }) }
      : {}),
    ...(extension.conditions ? { conditions: Object.freeze({ ...extension.conditions }) } : {}),
    ...(extension.context ? { context: Object.freeze({ ...extension.context }) } : {}),
    ...(extension.lifecycle ? { lifecycle: Object.freeze({ ...extension.lifecycle }) } : {}),
    tools: Object.freeze(definitions(extension.tools) ?? []),
    jobs: Object.freeze(definitions(extension.jobs) ?? []),
    actions: Object.freeze(definitions(extension.actions) ?? []),
    queries: Object.freeze(
      (definitions(extension.queries) ?? []).map((query) =>
        Object.freeze({ ...query, outputSchema: freeze(structuredClone(query.outputSchema)) }),
      ),
    ),
    records: Object.freeze(
      (extension.records ?? []).map((record) =>
        Object.freeze({
          ...record,
          schema: freeze(structuredClone(record.schema)),
          fork: sealForkRule(record.fork),
        }),
      ),
    ),
  });
}

export type RunRequirementInitializer = (input: {
  readonly command: Readonly<CommandRecord>;
  readonly run: Readonly<RunRecord>;
  readonly session: Readonly<SessionRecord>;
  forExtension(extensionId: string): Promise<RunInitializationContext>;
}) => Promise<readonly RequirementRef[]>;

export interface StepCapabilities {
  /** Additional registrations, excluding the Runtime's global extensions. */
  readonly extensions?: readonly Extension[];
  readonly toolIds?: readonly string[];
  /** Trusted callbacks selected with this exact scope. Their lifetime belongs to the Run lease. */
  readonly sources?: ContextSources;
  readonly permissions?: Permissions;
  readonly conditions?: NecessaryConditions;
  readonly toolBehaviors?: readonly TrustedToolBehavior[];
  /** Host-owned directory identity, also sealed as snapshot.executionRoot. Never tool input. */
  readonly executionRoot?: import('../storage/types').SessionExecutionRoot;
  /** Bounded, non-secret facts about the complete scope that produced these definitions. */
  readonly snapshot: Json;
}

export type StepCapabilitiesReader = (input: {
  /** Recheck an existing decision without starting new app connections. */
  readonly revalidateOnly?: true;
  readonly command: Readonly<CommandRecord>;
  readonly run: Readonly<RunRecord>;
  readonly session: Readonly<SessionRecord>;
  readonly signal: AbortSignal;
  /** Only Core supplies a verified original Model snapshot while restoring its exact scope. */
  readonly originalSnapshot?: Json;
}) => Promise<StepCapabilities>;

export interface AuthorizationCheckBinding extends AuthorizationCheckIdentity {
  /** Built-in reviewer only. Frozen with the Run and included in the checker version. */
  readonly sessionFallback?: {
    readonly modelId: string;
    readonly model: ModelAdapter;
    readonly reasoningEffort?: string;
  };
  readonly model: ModelAdapter;
  readonly timeoutMs?: number;
  /** Explicit capability of the actual review destination, with a known window. */
  readonly visualEvidence?: {
    readonly contextWindowTokens: number;
    readonly maxOutputTokens?: number;
  };
}
export function sealAuthorizationCheck(
  binding: AuthorizationCheckBinding | undefined,
): AuthorizationCheckBinding | undefined {
  if (!binding) return undefined;
  if (
    !/^[A-Za-z0-9_.-]{1,64}$/.test(binding.id) ||
    !binding.version ||
    binding.version.length > 128 ||
    !binding.modelId ||
    binding.modelId.length > 256 ||
    !binding.model?.stream ||
    (binding.sessionFallback &&
      (binding.id !== 'builtin.auto' ||
        !binding.sessionFallback.model?.stream ||
        !binding.sessionFallback.modelId ||
        (binding.sessionFallback.modelId === binding.modelId &&
          binding.sessionFallback.model !== binding.model) ||
        binding.sessionFallback.modelId.length > 256))
  )
    throw new AgentError('authorization_check_binding_invalid');
  if (
    binding.timeoutMs !== undefined &&
    (!Number.isSafeInteger(binding.timeoutMs) ||
      binding.timeoutMs <= 0 ||
      binding.timeoutMs > maximumAuthorizationCheckTimeoutMs)
  )
    throw new AgentError('invalid_authorization_check_timeout');
  return Object.freeze({
    id: binding.id,
    version: binding.version,
    modelId: binding.modelId,
    model: binding.model,
    ...(binding.sessionFallback
      ? { sessionFallback: Object.freeze({ ...binding.sessionFallback }) }
      : {}),
    ...(!binding.sessionFallback &&
    binding.visualEvidence &&
    Number.isSafeInteger(binding.visualEvidence.contextWindowTokens) &&
    binding.visualEvidence.contextWindowTokens > 0 &&
    (binding.visualEvidence.maxOutputTokens === undefined ||
      (Number.isSafeInteger(binding.visualEvidence.maxOutputTokens) &&
        binding.visualEvidence.maxOutputTokens > 0))
      ? { visualEvidence: Object.freeze({ ...binding.visualEvidence }) }
      : {}),
    timeoutMs: binding.timeoutMs ?? defaultAuthorizationCheckTimeoutMs,
  });
}
export interface AfterTurnPolicy {
  /** A grant checked at dispatch may also authorize delivery of its own report. */
  readonly reuseDispatchAuthorization?: true;
  authorize(input: {
    readonly phase: 'request' | 'apply';
    readonly command: Readonly<CommandRecord>;
    readonly run: Readonly<RunRecord>;
    readonly session: Readonly<SessionRecord>;
    readonly execution: Readonly<ExecutionRecord>;
    readonly configuration: Readonly<ChildConfiguration>;
    readonly signal: AbortSignal;
  }): Promise<{
    allowed: boolean;
    revision: string;
    controlReads?: readonly import('../storage/port').PermissionControlRead[];
  }>;
}
export interface RunConfiguration {
  readonly nativeWebSearch?: ScopedBindings['nativeWebSearch'];
  /** Host verified current destination against the selected ordinary Run; never a permission or receipt. */
  readonly verifiedSessionCompressionTarget?: true;
  readonly compressor?: ContextCompressor;
  readonly afterTurn?: AfterTurnPolicy;
  readonly authorizationCheck?: AuthorizationCheckBinding;
  readonly toolBehaviors?: readonly TrustedToolBehavior[];
  readonly model?: ModelAdapter;
  readonly modelId: string;
  readonly toolIds?: readonly string[];
  /** Trusted per-Run presentation only. Selected hidden tools remain available to internal Operations. */
  readonly modelHiddenToolIds?: readonly string[];
  readonly maxConcurrentSubagents?: number;
  /** Trusted host registrations selected for this Run; never accepted from a public command. */
  readonly extensions?: readonly Extension[];
  readonly sources?: ContextSources;
  readonly permissions?: Permissions;
  readonly conditions?: NecessaryConditions;
  readonly initializeRequirements?: RunRequirementInitializer;
  /** Pure cached selection at safe Steps and final freshness checks; never connects or executes. */
  readonly readStepCapabilities?: StepCapabilitiesReader;
  /** Only the verified pending Web frontier of a Run whose directory disappeared. */
  readonly recoverWebApprovalsWithoutWorkspace?: true;
  readonly dispose?: () => Promise<void>;
  /** The host supplies a desensitized immutable projection of the actual resolved configuration. */
  readonly snapshot: Json;
}

export interface ChildAgentConfiguration extends RunConfiguration {
  readonly id: string;
  readonly version: string;
  readonly model: ModelAdapter;
  readonly inputSchema?: JsonSchema;
}

export type SessionChildCapacity = number | 'invalid_child_capacity' | 'child_capacity_unavailable';

export function matchesRecoveryConfiguration(current: Json, saved: Json): boolean {
  return canonicalJson(current) === canonicalJson(saved);
}

export function sealSources(sources: ContextSources | undefined): ContextSources | undefined {
  if (!sources) return undefined;
  const capture = sources.capture.bind(sources);
  return Object.freeze({
    ...(sources.freezeSessionSystem ? { freezeSessionSystem: true as const } : {}),
    capture,
    ...(sources.verifyWorktreeActivity && {
      verifyWorktreeActivity: sources.verifyWorktreeActivity.bind(sources),
    }),
    ...(sources.modelEnvironment
      ? { modelEnvironment: sources.modelEnvironment.bind(sources) }
      : {}),
    ...(sources.captureBatch ? { captureBatch: sources.captureBatch.bind(sources) } : {}),
  });
}

export interface RunHistorySnapshot extends CompressionHistory {
  toolProgress?: import('./run-tool-progress').RunToolProgress;
  optimizationTools?: Map<string, import('./tool-history-optimization').OptimizationTool>;
  workspaceActivity?: ExecutionRecord;
  /** Bounded original results from the selected transcript of this Session. */
  taskWorktreeActivity?: import('./worktree-history').WorktreeActivityReceipt[];
  coveredTaskWorktreeActivity?: import('./worktree-history').WorktreeActivityReceipt[];
  resolveTaskWorktree?: import('./environment-context').TaskWorktreeResolver;
  archiveImages?: true;
  currentRunCompacted?: true;
  skillReads?: Awaited<ReturnType<typeof readSkillReceipts>>;
  skillProjection?: readonly { sourceId: string; executionId: string }[];
  skillReceiptCursor?: SkillReceiptCursor;
  executionRoot?: Json;
  agentInterrupts?: Map<string, ExecutionRecord>;
  decodedOutputs?: ModelHistoryCache<DecodedModelOutput>;
  toolBodies?: ModelHistoryCache<string>;
  mcpVisualReceipt?: import('./mcp-visual-receipt').McpVisualReceiptState;
}

export class ModelHistoryCache<T> {
  private readonly values = new Map<string, { body: T; bytes: number }>();
  private bytes = 0;

  get(key: string) {
    const cached = this.values.get(key);
    if (cached) {
      this.values.delete(key);
      this.values.set(key, cached);
    }
    return cached?.body;
  }

  remember(key: string, body: T, bytes: number) {
    if (bytes > 1024 * 1024 || this.values.has(key)) return;
    while (this.bytes + bytes > 8 * 1024 * 1024 || this.values.size >= 1024) {
      const [oldest, entry] = this.values.entries().next().value!;
      this.values.delete(oldest);
      this.bytes -= entry.bytes;
    }
    this.values.set(key, { body, bytes });
    this.bytes += bytes;
  }
}

export type RunBinding = {
  assertStepScope?: (
    tools: ReadonlyMap<string, ToolDefinition>,
    jobs: ReadonlyMap<string, JobDefinition>,
    extensions: readonly Extension[],
  ) => void;
  nativeWebSearch?: ScopedBindings['nativeWebSearch'];
  verifiedSessionCompressionTarget?: true;
  compressor?: ContextCompressor;
  afterTurn?: AfterTurnPolicy;
  authorizationCheck?: AuthorizationCheckBinding;
  toolBehaviors?: readonly TrustedToolBehavior[];
  model: ModelAdapter;
  modelId: string;
  definitions: ReadonlyMap<string, ToolDefinition>;
  modelHiddenToolIds?: readonly string[];
  jobs?: ReadonlyMap<string, JobDefinition>;
  extensions?: readonly Extension[];
  sources?: ContextSources;
  permissions?: Permissions;
  conditions?: NecessaryConditions;
  initializeRequirements?: RunRequirementInitializer;
  readStepCapabilities?: StepCapabilitiesReader;
  dispose?: () => Promise<void>;
};
export function rejectedContextOverflow(
  execution: ExecutionRecord | null | undefined,
): execution is ExecutionRecord {
  const result = execution?.result as Record<string, Json> | null | undefined;
  return (
    execution?.kind === 'model' &&
    execution.status === 'failed' &&
    result?.code === 'model_context_overflow' &&
    !result.firstOutput &&
    !result.content &&
    !result.reasoning &&
    !result.modelOutput
  );
}

export type RunExecutionCheckpoint = {
  resumeCommandId?: string;
  contextRefreshOf?: string;
  modelRetry?: ModelRetrySource;
  overflow?: {
    recovery: ContextOverflowRecovery;
    stage: 'compress' | 'dispatch' | 'finished';
  };
  interruptedCompression?: { unsentSummaryExecutionId?: string };
  loop?: LoopContext['checkpoint'];
  toolFailureStreak?: ToolFailureStreak;
  plannedModel?: ExecutionRecord;
  plannedTools: ReadonlyMap<string, ExecutionRecord>;
  modelRequest?: ModelRequest;
  modelSource?: Record<string, Json>;
  allowProjectSkillContentChange?: true;
  sealedSkillSources?: readonly ContextSource[];
  webApprovalRecovery?: {
    approvals: ReadonlyMap<string, import('../storage/types').InteractionRecord>;
    unavailableCalls: ReadonlyMap<string, string>;
  };
  sourceHistoryUpperSeq?: string;
  sourceRequests: readonly SourceRequest[];
  sourceRequestJournal?: import('../model-body').ModelBodyReference | null;
  completionGuidance?: {
    delivered: { extensionId: string; key: string }[];
    pending: { extensionId: string; key: string; sourceDigest: string } | null;
  };
  continuationSource?: ContextSource;
  initializationState: 'unstarted' | 'completed';
};

export interface RuntimeOptions {
  /** Host-owned filesystem preparation; the Runtime only carries identity and Store authority. */
  readonly outputCollections?: {
    prepare(
      context: import('../extensions').JobContext,
      identity: import('../output-files').OutputDirectoryIdentity,
    ): Promise<import('../output-files').PreparedShellOutputDirectory>;
  };
  /** Trusted Host metadata for an accepted public input, before interpretation starts.
   * It cannot select work, dispatch Tools/Jobs/Models, or confer business permission. */
  sessionInputMetadata?: {
    preserve(command: Readonly<CommandRecord>): Promise<void>;
  };
  compressor?: ContextCompressor;
  afterTurn?: AfterTurnPolicy;
  authorizationCheck?: AuthorizationCheckBinding;
  toolBehaviors?: readonly TrustedToolBehavior[];
  store: Store;
  /** Paired Desktop owns these isolated readers and keeps the original Store for effects. */
  conversationReads?: import('../storage/port').ConversationReadLanes;
  /** Paired desktop can recover optional projections after committing Run outcomes. */
  deferTurnContext?: boolean;
  /** Overlap an idle estimator's cold start with a verified projection's storage reads. */
  warmContextProjection?(): void;
  openReplyPreview?: import('../execution').ExecutionOptions['openReplyPreview'];
  openModelStream?: import('../execution').ExecutionOptions['openModelStream'];
  openRunLoop?(identity: { sessionId: string; runId: string }): {
    run(context: LoopContext): Promise<void>;
    fileWork?: RunFileExecutor;
    close(): Promise<void>;
  };
  model?: ModelAdapter;
  modelId?: string;
  permissions: Permissions;
  conditions?: NecessaryConditions;
  initializeRunRequirements?: RunRequirementInitializer;
  extensions?: readonly Extension[];
  /** Read surfaces of run-scoped extensions. They never add a tool, hook or
   * permission to a different Run's frozen registration. */
  queryExtensions?: readonly Pick<Extension, 'id' | 'version' | 'apiMajor' | 'queries'>[];
  instanceId?: string;
  /** Optional host-only limit on shared model requests; titles retain a separate bounded pool
   * when set. Omitted means no local permit cap for either path. */
  modelConcurrency?: number;
  processConcurrency?: number;
  /** Maximum simultaneous context preparations per main or child Worker lane. */
  modelPreparationConcurrency?: number;
  workspaceSerialLocks?: WorkspaceSerialLocks;
  sources?: ContextSources;
  artifacts?: ArtifactContentStore;
  workingInputFiles?: WorkingInputFilesPort;
  /** Only these host bindings may be named by an extension's kind:agent request. */
  childConfigurations?: readonly ChildAgentConfiguration[];
  maxConcurrentSubagents?: number;
  /** Read the limit for a new Run using Runtime-wide child slots. */
  readMaxConcurrentSubagents?: () => number | undefined;
  resolveChildRunConfiguration?: (input: {
    readonly configurationId: string;
    /** Original carrier, read and relationship-checked by Runtime for recovery or follow-up only. */
    readonly originalConfiguration?: Readonly<ChildConfiguration>;
    readonly originalConfigurationPurpose?: 'restore' | 'follow_up';
    /** Existing child session verified against the original carrier. */
    readonly followUpSessionId?: string;
    /** The already admitted child Run being restored, never a new follow-up. */
    readonly originalRun?: Readonly<RunRecord>;
    readonly parentExecution: Readonly<ExecutionRecord>;
    readonly parentRun: Readonly<RunRecord> | null;
    readonly parentTools: readonly Readonly<{
      id: string;
      version: string;
      extensionId: string | null;
    }>[];
    readonly parentSession: Readonly<SessionRecord>;
    readonly workspace: Readonly<WorkspaceRecord>;
    readonly command: CommandRecord;
    readonly signal: AbortSignal;
    readonly records: {
      forExtension(extensionId: string): {
        get(key: string): Promise<import('../storage/types').ExtensionRecord | null>;
      };
    };
  }) => Promise<RunConfiguration>;
  resolveRecoveryRunConfiguration?: (input: {
    readonly command: Readonly<CommandRecord>;
    readonly run: Readonly<RunRecord>;
    readonly session: Readonly<SessionRecord>;
    readonly workspace: Readonly<WorkspaceRecord>;
    readonly signal: AbortSignal;
    /** The verified root checkpoint is an ordinary, never-dispatched Model or its audited cancellation. */
    readonly allowProjectSkillContentChange?: true;
    /** Trusted Skill sources from the last dispatched Model's sealed decision. */
    readonly sealedSkillSources?: readonly ContextSource[];
    /** Core-verified planned Web calls with their original, unconsumed approvals. */
    readonly pendingWebApprovalTools?: readonly string[];
  }) => Promise<RunConfiguration>;
  /** Restores only an explicitly registered Job query implementation, never a Model binding. */
  resolveRecoveryJobConfiguration?: (input: {
    readonly execution: Readonly<ExecutionRecord>;
    readonly session: Readonly<SessionRecord>;
    readonly workspace: Readonly<WorkspaceRecord>;
    readonly signal: AbortSignal;
  }) => Promise<{ extension: Extension; dispose?: () => Promise<void> }>;
  /** A distinct read authority; it cannot approve the original Job's dispatch. */
  authorizeJobReconcile?: (input: {
    readonly command: {
      expectedStoreId: string;
      commandId: string;
      subjectId: string;
      sessionId: string;
      executionId: string;
      expectedResultRevision: string;
    };
    readonly execution: Readonly<ExecutionRecord>;
    readonly manifest: Json;
    readonly signal: AbortSignal;
  }) => Promise<Pick<PermissionDecision, 'allowed' | 'revision' | 'controlReads'>>;
  supportsSelectedSkills?: boolean;
  /** Trusted host opt-in; its resolver validates every registered extension and version. */
  supportsExtensionInputs?: boolean;
  resolveRunConfiguration?: (input: {
    readonly command: CommandRecord;
    readonly session: SessionRecord;
    readonly workspace: WorkspaceRecord;
    /** An explicit user selection applied at an in-band checkpoint. */
    readonly activeRun?: RunRecord;
    readonly modelSelection?: {
      modelId: string;
      reasoningEffort?: import('@kite-ai/ai').ReasoningEffort;
    };
  }) => Promise<RunConfiguration>;
}

export type RuntimeBusyReason = 'admission' | 'dispatch' | 'execution' | 'background' | 'cleanup';
export interface RuntimeLifecycleState {
  readonly state: 'accepting' | 'draining' | 'closed' | 'drain_failed';
  readonly busy: boolean;
  readonly reasons: readonly RuntimeBusyReason[];
}
export interface RuntimeShutdownOptions {
  /** Trusted host seals its remaining read/control admission and drains resource users here. */
  readonly beforeResourceClose?: () => Promise<void>;
  /** Unexpected loss of the paired Desktop parent preserves cold-resumable work. */
  readonly desktopParentLost?: boolean;
  /** Paired Desktop can park verified pending web approvals if the original directory is unavailable. */
  readonly workspaceUnavailable?: (session: SessionRecord) => Promise<boolean>;
}
export type RuntimeShutdownResult =
  | { readonly accepted: false; readonly state: RuntimeLifecycleState }
  | {
      readonly accepted: true;
      readonly state: RuntimeLifecycleState;
      readonly completion: Promise<void>;
    };

export type ImageObservationGuidance = { latest?: { commandId: string; content: string } };

/** Preserve raw history while presenting each complete tool batch before later inbox data. */
export function orderModelToolResults(messages: ModelMessage[]): ModelMessage[] {
  const ordered: ModelMessage[] = [];
  for (let index = 0; index < messages.length; index++) {
    const assistant = messages[index]!;
    ordered.push(assistant);
    if (assistant.role !== 'assistant' || !assistant.toolCalls?.length) continue;
    const calls = new Map(assistant.toolCalls.map((call, position) => [call.id, position]));
    let end = index + 1;
    const results: ModelMessage[] = [],
      remaining: ModelMessage[] = [];
    while (end < messages.length && messages[end]!.role !== 'assistant') {
      const message = messages[end++]!;
      if (message.role === 'tool' && message.toolCallId && calls.has(message.toolCallId))
        results.push(message);
      else remaining.push(message);
    }
    results.sort((a, b) => calls.get(a.toolCallId!)! - calls.get(b.toolCallId!)!);
    for (const message of results) ordered.push(message);
    for (const message of remaining) ordered.push(message);
    index = end - 1;
  }
  return ordered;
}

export type SealedModelSources = {
  sources: readonly ContextSource[];
  request: ModelRequest;
  upperSeq?: string;
};

export type FileBatch = {
  calls: readonly import('../storage/types').ToolCall[];
  independent?: ReadonlyMap<string, ExecutionRecord>;
  result: Promise<ReadonlyMap<string, import('../execution').ToolExecutionResult> | null>;
  resolve: (value: ReadonlyMap<string, import('../execution').ToolExecutionResult> | null) => void;
  reject: (error: unknown) => void;
};
