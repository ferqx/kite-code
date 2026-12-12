import type { ModelSettingsRequest, ModelSettingsView } from '@kite-ai/client';
import {
  type AnswerInteractionRequest,
  type CancelCommandRequest,
  type Change,
  ClientError,
  type Command,
  decodeJobReportResumeCommand,
  decodeRunResumeCommand,
  decodeSessionRecoveryCommand,
  type ExecutionOutputPage,
  type FollowUpCommandRequest,
  type Interaction,
  interactionAttachment,
  type Message,
  type ModelOutputSnapshot,
  type PendingInputPage,
  readApprovalOptions,
  requiresInteractionAttachment,
  type SessionView,
  type StartCommandRequest,
  type SteerCommandRequest,
} from '@kite-ai/client';
import { canonicalFileRecoveryIntent } from '@kite-ai/client/file-recovery-intent';
import { describePlanReview } from '../plan-review-answer';
import {
  callerKey,
  type TuiCallerIntent,
  type TuiCallerOutcome,
  type TuiCallerPort,
  type TuiCallerRequest,
} from './caller';
import { interactionKey } from './cards';
import { parseTuiCommand } from './commands';
import type { TuiDraftPort, TuiDraftScope } from './drafts';
import {
  jobStopReceipt,
  originalJob,
  readChildLog,
  readJobOutput,
  type TuiChildLog,
  type TuiExecutionPort,
  type TuiJobStop,
  type TuiJobTarget,
} from './executions';
import type { TuiExportPort, TuiLoadedTextExport } from './export';
import type { FileToken, TuiFileCandidatesPort, TuiFileScope } from './file-candidates';
import type {
  TuiFileRecoveryPort,
  TuiManagementIntent,
  TuiManagementOutcome,
  TuiManagementPort,
  TuiSessionDeletion,
} from './management';
import type { TuiMcpIntent, TuiMcpOutcome, TuiMcpPort, TuiMcpSnapshot } from './mcp';
import {
  mcpAuthRequest,
  type TuiMcpAuthAction,
  type TuiMcpAuthOutcome,
  type TuiMcpAuthPort,
  type TuiMcpAuthStatus,
} from './mcp-auth';
import type { TuiMcpConnectionIntent, TuiMcpConnectionOutcome } from './mcp-connection';
import { buildTuiMcpPromptRegistry, type TuiMcpPromptCommand } from './mcp-prompts';
import type { TuiMcpReconnectionObservation, TuiMcpReconnectionOutcome } from './mcp-reconnection';
import {
  parseReconnectionIntent,
  reconnectionCarrier,
  sameReconnectionValue,
} from './mcp-reconnection-state';
import type {
  TuiMcpSourceSnapshot as MutationSnapshot,
  TuiMcpSourceApprovalIntent,
  TuiMcpSourceApprovalOutcome,
  TuiMcpSourceSnapshot,
} from './mcp-source';
import type {
  TuiMcpSourceEntryPreview,
  TuiMcpSourceMutationInput,
  TuiMcpSourceMutationIntent,
  TuiMcpSourceMutationOutcome,
} from './mcp-source-mutation';
import { reviewableMcpSource } from './mcp-source-question';
import { sameMcpToolsOrigin, type TuiMcpToolsState } from './mcp-tools';
import type { TuiModelIntent, TuiModelOutcome, TuiModelPort } from './models';
import {
  mergeTuiDomain,
  type TuiDomainState,
  type TuiDomainUpdate,
  type TuiReadDomain,
  tuiAdmissionTarget,
  tuiChangeDomains,
  tuiReadDomains,
} from './observation';
import {
  permissionChangeAffectsSession,
  type TuiPermissionIntent,
  type TuiPermissionOutcome,
  type TuiPermissionPort,
  type TuiPermissionSnapshot,
} from './permissions';
import {
  defaultTuiPreferences,
  type TuiPreferenceEdit,
  type TuiPreferencePort,
  type TuiPreferences,
  verifyTuiPreferences,
} from './preferences';
import {
  parseTuiRecoveryIntent,
  type TuiRecoveryIntent,
  type TuiRecoveryOutcome,
  type TuiRecoveryPort,
} from './recovery';
import type { TuiSkillsPort, TuiSkillsSnapshot } from './skills';
import type { TuiStatusPort, TuiStatusSnapshot } from './status';

export * from './caller';
export * from './commands';
export * from './drafts';
export * from './export';
export * from './file-candidates';
export * from './management';
export * from './mcp';
export * from './mcp-auth';
export * from './models';
export * from './observation';
export * from './permissions';
export * from './preferences';
export * from './recovery';
export * from './skills';
export * from './status';

export type TuiPendingInput = Omit<PendingInputPage['commands'][number], 'request'> & {
  request: Exclude<PendingInputPage['commands'][number]['request'], { kind: 'result.include' }>;
};
export interface TuiSnapshot {
  /** Completion status supplied by a split host's initial complete read. */
  readonly domains?: Readonly<Partial<Record<TuiReadDomain, TuiDomainState>>>;
  readonly storeId: string;
  /** Authenticated public ServerInfo instance for this exact connection. Observation only. */
  readonly connectionInstanceId?: string;
  /** Exact owner fact supplied by a qualified public reader, never inferred from Run status. */
  readonly activityOwner?: { readonly instanceId: string | null; readonly generation: string };
  readonly view: SessionView;
  /** Complete fixed-water history, not the first page from getView. */
  readonly messages: readonly Message[];
  readonly interactions: readonly Interaction[];
  /** Actual active Run origin, read and identity-checked by the admitted host. */
  readonly activeCommand?: Command;
  /** Current accepted inputs read from the public directory; a local receipt is not a queue. */
  readonly pendingInputs?: readonly TuiPendingInput[];
  readonly pendingInputsUnavailable?: boolean;
  readonly executionTimings?: Readonly<
    Record<
      string,
      {
        startedAt?: number;
        finishedAt?: number;
        availability: 'recorded_dispatch' | 'unavailable';
      }
    >
  >;
  /** Public child views bound to the exact original Job, never a cached name match. */
  readonly childViews?: readonly {
    executionId: string;
    view: SessionView;
    toolLabels?: TuiSnapshot['toolLabels'];
  }[];
  readonly toolLabels?: readonly {
    executionId: string;
    originStoreId: string;
    sessionId: string;
    runId: string | null;
    definitionId: string;
    definitionVersion: string;
    label: string;
  }[];
  readonly liveModelOutput?: ModelOutputSnapshot;
  readonly jobTails?: readonly {
    executionId: string;
    content: string;
    totalLines?: number;
    incomplete?: boolean;
  }[];
  readonly planProgress?: import('./ink/types').AgentPlan;
  readonly compactionPhase?: 'preparing' | 'summarizing' | 'validating';
  /** Optional display facts read through the admitted host's public Client. */
  readonly environment?: {
    observer?: 'workspace_missing';
    workspacePath: string;
    homeDirectory?: string;
    modelId?: string;
    modelName?: string;
    modelUsableInputTokens?: number;
    effort?: string;
    permissionMode?: import('@kite-ai/client').PermissionModeState['mode'];
    runtimeModel?: {
      runId: string;
      active: boolean;
      modelName?: string;
      effort?: string;
      source: 'model_input' | 'run_configuration' | 'unavailable';
    };
    /** Exact request usage when reported, with a separate local fallback estimate. */
    context?: {
      source: 'model_input';
      storeId: string;
      sessionId: string;
      runId: string;
      executionId: string;
      modelId: string;
      bodyHash: string;
      reportedInputTokens?: number;
      estimate: {
        systemTokens: number;
        transcriptTokens: number;
        toolSchemaTokens: number;
        framingTokens: number;
        totalInputTokens: number;
      };
      contextWindowTokens?: number;
      reservedOutputTokens?: number;
      providerSafetyMarginTokens: number;
      usableInputTokens?: number;
      utilization?: number;
    };
    /** Forecast of the next recorded-context request, distinct from the last request's input. */
    nextContext?: {
      storeId: string;
      sessionId: string;
      runId: string;
      modelId: string;
      modelInputExecutionId: string;
      contextSelectionId: string;
      highWaterSeq: string;
      source: 'reported_baseline' | 'local_estimate';
      measuredInputTokens: number;
      estimatedInputTokens: number;
      totalInputTokens: number;
      localInputTokens?: number;
      baselineExecutionId?: string;
      usableInputTokens?: number;
      utilization?: number;
    };
    usage?: {
      scope?: 'session' | 'observed';
      inputTokens?: number;
      outputTokens?: number;
      cachedInputTokens?: number;
      executionCount: number;
      missingInputCount?: number;
      missingOutputCount?: number;
    };
  };
}
function freezeIntent<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    for (const part of Object.values(value)) freezeIntent(part);
    Object.freeze(value);
  }
  return value;
}
export interface TuiPort {
  /** The terminal's original busy composer queues the next turn; other embeddings may steer. */
  activeInputKind?: 'input.follow_up';
  onboarding?: import('./onboarding').TuiOnboardingPort;
  preferences?: TuiPreferencePort;
  models?: TuiModelPort;
  mcp?: TuiMcpPort;
  mcpAuth?: TuiMcpAuthPort;
  drafts?: TuiDraftPort;
  fileCandidates?: TuiFileCandidatesPort;
  callers?: TuiCallerPort;
  exportLoadedText?: TuiExportPort;
  management?: TuiManagementPort;
  fileRecovery?: TuiFileRecoveryPort;
  recovery?: TuiRecoveryPort;
  executions?: TuiExecutionPort;
  permissions?: TuiPermissionPort;
  status?: TuiStatusPort;
  skills?: TuiSkillsPort;
  readonly storeId: string;
  nextCommandId(): string;
  listSessions(signal: AbortSignal): Promise<readonly TuiSessionEntry[]>;
  /** Explicit activation only; ordinary snapshot reads and observers remain read-only. */
  reconcileSession?(sessionId: string, signal: AbortSignal): Promise<void>;
  readSession(sessionId: string, signal: AbortSignal): Promise<TuiSnapshot>;
  readonly messageChanges?: boolean;
  /** Independent read-only domains. Older embeddings retain their full reader. */
  readSessionDomain?(
    domain: TuiReadDomain,
    source: TuiSnapshot,
    targetCursor: string | undefined,
    signal: AbortSignal,
  ): Promise<TuiDomainUpdate>;
  /** Public EOF/hash reader must prove the saved Model scope under the current admitted Store. */
  readModelOutput?(
    sessionId: string,
    executionId: string,
    signal: AbortSignal,
  ): Promise<ModelOutputSnapshot>;
  /** Host must use the public full attachment/hash/UTF-8 reader. */
  readAttachment?(interaction: Interaction, signal: AbortSignal): Promise<string>;
  submit(
    sessionId: string,
    intent: StartCommandRequest | SteerCommandRequest | FollowUpCommandRequest,
  ): Promise<Command>;
  answer(
    sessionId: string,
    interactionId: string,
    intent: AnswerInteractionRequest,
  ): Promise<Command>;
  cancel(sessionId: string, intent: CancelCommandRequest): Promise<Command>;
  getCommand(commandId: string, sessionId: string): Promise<Command>;
}
export interface TuiSessionEntry {
  id: string;
  title: string;
  updatedAt?: number;
  workspacePath?: string;
  activity?: 'running' | 'waiting' | 'queued';
}
export interface TuiIntent {
  readonly sessionId: string;
  readonly commandId: string;
  readonly kind: string;
  readonly phase: 'submitting' | 'accepted' | 'applied' | 'unknown' | 'rejected';
}
export interface TuiLocalMessage {
  /** Original visible message boundary at insertion; null precedes the first message. */
  readonly afterMessageId: string | null;
  readonly id: string;
  readonly sessionId: string;
  readonly role: 'user' | 'assistant';
  readonly content: string;
  readonly submissionFailure?: { readonly commandId: string; readonly reason?: string };
}

export const tuiModelOutputReadKey = (message: Message) =>
  JSON.stringify([message.sessionId, message.id, message.seq, message.outputBody]);

interface TuiStartSubmission {
  readonly scope: TuiDraftScope;
  readonly commandId: string;
  readonly content: string;
  readonly draftVersion: number;
  readonly displayGeneration: number;
}

export interface TuiState {
  /** Local UI commands and receipts; never public Runtime messages. */
  readonly localMessages: readonly TuiLocalMessage[];
  readonly startSubmission?: TuiStartSubmission;
  readonly callers: ReadonlyMap<string, TuiCallerOutcome>;
  readonly callerUnavailable?: string;
  readonly callerReading?: string;
  readonly fileCandidates?: {
    key: string;
    scope: TuiFileScope;
    phase: 'reading' | 'ready' | 'failed';
    paths: readonly string[];
    unavailable: readonly { path: string; reason: string }[];
    error?: string;
  };
  preferences: TuiPreferences;
  preferenceStatus: 'loading' | 'confirmed' | 'saving' | 'failed';
  preferenceError?: string;
  preferenceSaved?: boolean;
  management?: TuiManagementOutcome;
  managementRequests?: {
    saved: readonly TuiManagementOutcome[];
    selectedId?: string;
    phase: 'ready' | 'reading' | 'cancelled' | 'unknown';
    error?: string;
  };
  sessionDeletion?: TuiSessionDeletion;
  recovery?: TuiRecoveryOutcome;
  context?: import('@kite-ai/client').SelectedContextPage;
  fileRecovery?: {
    points?: import('@kite-ai/client').FileCheckpointPage;
    detail?: Awaited<ReturnType<TuiFileRecoveryPort['readPoint']>>;
    intent?: import('@kite-ai/client/file-recovery-intent').FileRecoveryIntent;
    phase: 'reading' | 'ready' | 'submitting' | 'failed';
    scopeChoice?: import('@kite-ai/client/file-recovery-intent').FileRecoveryIntent['scope'];
    saved?: import('@kite-ai/client/file-recovery-intent').FileRecoveryIntent[];
  };
  readonly mcpPromptCommands?: ReadonlyMap<string, TuiMcpPromptCommand>;
  readonly mcpPromptSelections?: readonly { id: number; command: string }[];
  panel?:
    | 'help'
    | 'context'
    | 'management_requests'
    | 'rewind'
    | 'permissions'
    | 'models'
    | 'mcp'
    | 'effort'
    | 'status'
    | 'skills'
    | 'theme'
    | 'language'
    | 'recovery'
    | 'executions';
  readonly jobStops: ReadonlyMap<string, TuiJobStop>;
  readonly executionReading?: {
    target: TuiJobTarget;
    phase: 'reading' | 'ready' | 'failed' | 'cancelled';
    output?: ExecutionOutputPage;
    child?: TuiChildLog;
    error?: string;
  };
  readonly executionSelectedId?: string;
  status?: TuiStatusSnapshot;
  skills?: TuiSkillsSnapshot;
  models?: ModelSettingsView;
  modelOutcome?: TuiModelOutcome;
  mcpDetailServerId?: string;
  mcpSourceEntry?: 'directory';
  mcp?: { facts?: TuiMcpSnapshot; read: 'reading' | 'ready' | 'failed' };
  mcpOutcome?: TuiMcpOutcome;
  mcpSaved?: readonly TuiMcpOutcome[];
  mcpUnavailable?: string;
  mcpTools?: TuiMcpToolsState;
  mcpConnection?: TuiMcpConnectionOutcome;
  mcpConnections?: readonly TuiMcpConnectionOutcome[];
  mcpConnectionUnavailable?: string;
  mcpConnectionReading?: boolean;
  mcpReconnectionOpen?: boolean;
  mcpReconnection?: TuiMcpReconnectionOutcome;
  mcpReconnections?: readonly TuiMcpReconnectionOutcome[];
  mcpReconnectionObservation?: TuiMcpReconnectionObservation;
  mcpReconnectionReading?: boolean;
  mcpReconnectionObserving?: boolean;
  mcpReconnectionUnavailable?: string;
  mcpMutationOpen?: boolean;
  mcpMutationFacts?: MutationSnapshot;
  mcpMutationSaved?: readonly TuiMcpSourceMutationOutcome[];
  mcpMutationOutcome?: TuiMcpSourceMutationOutcome;
  mcpMutationError?: string;
  mcpMutationFactsReading?: boolean;
  mcpMutationReading?: boolean;
  mcpDirectoryAuth?: Readonly<Record<string, TuiMcpAuthStatus>>;
  mcpAuthEntry?: 'directory' | 'source';
  mcpAuthOpen?: boolean;
  mcpAuthServerId?: string;
  mcpAuthStatus?: TuiMcpAuthStatus;
  mcpAuthOutcome?: TuiMcpAuthOutcome;
  mcpAuthReading?: boolean;
  mcpAuthError?: string;
  mcpSourceOpen?: boolean;
  mcpSource?: { facts?: TuiMcpSourceSnapshot; read: 'reading' | 'ready' | 'failed' };
  mcpSourceOutcome?: TuiMcpSourceApprovalOutcome;
  mcpSourceSaved?: readonly TuiMcpSourceApprovalOutcome[];
  mcpSourceUnavailable?: string;
  mcpSourceReading?: boolean;
  permissions?: TuiPermissionSnapshot;
  permissionOutcome?: TuiPermissionOutcome;
  chooserRequested?: boolean;
  notice?: string;
  noticeFragments?: readonly { text: string; label?: boolean }[];
  readonly sessionId?: string;
  readonly snapshot?: TuiSnapshot;
  readonly sessions: readonly TuiSessionEntry[];
  readonly sessionDirectoryLoading: boolean;
  readonly sessionDirectoryError?: string;
  readonly draft: string;
  readonly planning: boolean;
  readonly loading: boolean;
  readonly creatingSession?: boolean;
  readonly stale: boolean;
  readonly snapshotStale: boolean;
  readonly domains?: Readonly<Partial<Record<TuiReadDomain, TuiDomainState>>>;
  readonly errorSource?: 'snapshot' | 'observation' | 'input' | 'output';
  readonly observationError?: string;
  readonly observationState: 'connecting' | 'ready' | 'unknown';
  readonly error?: string;
  readonly intent?: TuiIntent;
  readonly fullOutputs: ReadonlyMap<string, string>;
  readonly loadedOutputBodies: ReadonlyMap<string, ModelOutputSnapshot['output']>;
  readonly outputReadFailures: ReadonlySet<string>;
  readonly attachment?: { interactionId: string; revision: string; content: string };
  readonly attachments: ReadonlyMap<string, string>;
}
/** Escape terminal protocols while retaining every original character as readable text. */
export function terminalText(value: string): string {
  return value.replace(
    // biome-ignore lint/suspicious/noControlCharactersInRegex: render protocol bytes as visible escapes.
    /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g,
    (character) => `\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`,
  );
}
function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
export function interactionAnswer(
  card: Interaction,
  text: string,
): NonNullable<Interaction['answer']> | undefined {
  if (card.state !== 'pending') return undefined;
  if (card.kind === 'approval') {
    if (text === 'deny') return { kind: 'approval', decision: 'deny' };
    const options = readApprovalOptions(card.request);
    const option =
      text === 'approve'
        ? options.find((candidate) => candidate.kind === 'once')
        : options.find((candidate) => text === `approve ${candidate.optionId}`);
    if (option) return { kind: 'approval', decision: 'approve', optionId: option.optionId };
    return undefined;
  }
  if (card.kind === 'question') {
    if (!record(card.request) || !record(card.request.schema)) return undefined;
    try {
      return { kind: 'question', answers: JSON.parse(text) };
    } catch {
      return undefined;
    }
  }
  if (describePlanReview(card.request).kind !== 'supported') return undefined;
  if (text === 'deny') return { kind: 'plan_review', decision: 'deny' };
  if (text === 'revise') return { kind: 'plan_review', decision: 'revise' };
  if (text.startsWith('revise ') && text.slice(7).length <= 8192)
    return { kind: 'plan_review', decision: 'revise', feedback: text.slice(7) };
  if (text === 'approve') return { kind: 'plan_review', decision: 'approve' };
  return undefined;
}
/** Legacy ports without connection identity retain their existing observation contract. */
export function currentActivityVerified(snapshot?: TuiSnapshot): boolean {
  if (!snapshot?.connectionInstanceId || !snapshot.activityOwner) return true;
  if (
    !snapshot.view.runs.some((run) => run.isActive) &&
    !snapshot.view.executions.some((execution) =>
      ['planned', 'dispatching', 'running'].includes(execution.status),
    )
  )
    return true;
  return snapshot.connectionInstanceId === snapshot.activityOwner.instanceId;
}
export function activity(snapshot?: TuiSnapshot): string {
  if (!snapshot) return 'Unavailable';
  if (!currentActivityVerified(snapshot)) return 'Unknown — verify original work';
  if (
    snapshot.view.executions.some((e) => e.status === 'outcome_unknown') ||
    snapshot.view.runs.some((r) => r.status === 'interrupted')
  )
    return 'Unknown — verify original work';
  const run = snapshot.view.runs.find((r) => r.isActive);
  if (
    run?.status === 'cancelling' ||
    snapshot.view.executions.some(
      (e) =>
        e.cancelRequestedAt !== null && ['planned', 'dispatching', 'running'].includes(e.status),
    )
  )
    return 'Cancelling';
  if (run?.status === 'waiting_interaction') return 'Waiting for answer';
  if (run?.status === 'waiting_execution') return 'Waiting for required result';
  return run ? 'Working' : 'Idle';
}

export class TuiController {
  private value: TuiState = {
    localMessages: [],
    preferences: defaultTuiPreferences,
    preferenceStatus: 'loading',
    sessions: [],
    sessionDirectoryLoading: false,
    draft: '',
    planning: false,
    loading: false,
    stale: false,
    snapshotStale: false,
    observationState: 'connecting',
    fullOutputs: new Map(),
    loadedOutputBodies: new Map(),
    outputReadFailures: new Set(),
    attachments: new Map(),
    jobStops: new Map(),
    callers: new Map(),
  };
  private listeners = new Set<() => void>();
  private observedStartCommandId?: string;
  private sessionCreation?: { sessionId: string | undefined; generation: number; draft: string };
  private displayClearGeneration = 0;
  private clearedDisplay?: {
    sessionId: string;
    localMessageIds: ReadonlySet<string>;
    messages: Map<
      string,
      {
        seq: string;
        role: Message['role'];
        status: Message['status'];
        content: string;
        contentFormat: Message['contentFormat'];
        outputBody: string | undefined;
        fullOutput: string | undefined;
      }
    >;
    executions: Map<string, { status: string; resultRevision: string | null }>;
  };
  private reads = new Set<AbortController>();
  private directoryRead?: AbortController;
  private fileRead?: AbortController;
  private generation = 0;
  private historyGeneration = 0;
  private historyRead?: AbortController;
  private domainEpoch = 0;
  private domainReads = new Map<
    TuiReadDomain,
    {
      revision: number;
      applied: number;
      cursor?: string;
      read?: AbortController;
      task?: Promise<void>;
    }
  >();
  private fullRefresh?: Promise<void>;
  private fullRefreshDirty = false;
  private sessionActivation?: { sessionId: string; done: Promise<boolean> };
  private activationFailure?: { sessionId: string; error: string };
  private contextRead?: AbortController;
  private sessionDeletionRead?: AbortController;
  private modelRead?: AbortController;
  private modelIntents = new Map<string, TuiModelOutcome>();
  private mcpRead?: AbortController;
  private mcpToolsRead?: AbortController;
  private mcpIntents = new Map<string, TuiMcpOutcome>();
  private mcpBusy = false;
  private mcpConnectionRead?: AbortController;
  private mcpConnectionIntents = new Map<string, TuiMcpConnectionOutcome>();
  private mcpConnectionBusy = false;
  private mcpReconnectionRead?: AbortController;
  private mcpReconnectionIntents = new Map<string, TuiMcpReconnectionOutcome>();
  private mcpReconnectionBusy = false;
  private mcpMutationRead?: AbortController;
  private mcpMutationFactsRead?: AbortController;
  private mcpMutationBusy = false;
  private mcpMutationIntents = new Map<string, TuiMcpSourceMutationOutcome>();
  private mcpAuthRead?: AbortController;
  private mcpAuthBusy = false;
  private mcpAuthView = 0;
  private mcpAuthOutcomes = new Map<string, TuiMcpAuthOutcome>();
  private mcpSourceRead?: AbortController;
  private mcpSourceLookupRead?: AbortController;
  private mcpSourceBusy = false;
  private mcpSourceIntents = new Map<string, TuiMcpSourceApprovalOutcome>();
  private permissionRead?: AbortController;
  private permissionRefreshRead?: AbortController;
  private permissionFactsGeneration = 0;
  private permissionFactsError?: { sessionId: string; error: string };
  private statusRead?: AbortController;
  private skillsRead?: AbortController;
  private mcpPromptRead?: AbortController;
  private selectingMcpPrompt = false;
  private permissionIntents = new Map<string, TuiPermissionOutcome>();
  private disposed = false;
  get statusHost() {
    return this.port.status
      ? {
          mode: this.port.status.mode,
          transport: this.port.status.transport,
          profile: this.port.status.profile,
        }
      : undefined;
  }
  private busy = false;
  private jobStopBusy = false;
  private callerRead?: AbortController;
  private callerRestoring = false;
  private executionRead?: AbortController;
  private answerIntent?: {
    readonly sessionId: string;
    readonly interactionId: string;
    readonly request: AnswerInteractionRequest;
    phase: TuiIntent['phase'];
  };
  private hasUnknownAnswer() {
    return this.answerIntent?.phase === 'unknown';
  }
  /** The exact original answer, including a receipt that outlives the displayed Session. */
  answerPhase(card: Interaction): TuiIntent['phase'] | undefined {
    const intent = this.answerIntent;
    return intent &&
      card.originStoreId === this.port.storeId &&
      intent.request.expectedStoreId === card.originStoreId &&
      intent.sessionId === card.presentationSessionId &&
      intent.interactionId === card.id &&
      intent.request.expectedRevision === card.revision
      ? intent.phase
      : undefined;
  }
  private answered = new Set<string>();
  private attachmentProofs = new Map<string, string>();
  private unknownIntents = new Map<string, TuiIntent>();
  private cancelled = new Set<string>();
  private managementIntents = new Map<string, TuiManagementOutcome>();
  private managementRead?: AbortController;
  private handledDeletions = new Set<string>();
  private recoveryRestoring = false;
  private recoveryRestoreFailed = false;
  private recoveryIntents = new Map<string, TuiRecoveryOutcome>();
  private recoveryRead?: AbortController;
  private drafts = new Map<string, string>();
  private draftVersions = new Map<string, number>();
  private planningDrafts = new Map<string, { enabled: boolean; version: number }>();
  private planningKey(scope: TuiDraftScope) {
    return JSON.stringify([scope.storeId, scope.workspaceId, scope.sessionId]);
  }
  togglePlanning() {
    const scope = this.draftScope();
    if (!scope || this.disposed) return;
    const key = this.planningKey(scope),
      old = this.planningDrafts.get(key);
    const next = { enabled: !old?.enabled, version: (old?.version ?? 0) + 1 };
    this.planningDrafts.set(key, next);
    this.publish({ planning: next.enabled });
  }
  private submittedDrafts = new Map<
    string,
    {
      scope: TuiDraftScope;
      localRevision: number;
      storedRevision?: number;
      request?: StartCommandRequest | FollowUpCommandRequest | SteerCommandRequest;
      planningVersion?: number;
    }
  >();
  private settleDraft(commandId: string) {
    const original = this.submittedDrafts.get(commandId);
    if (
      !original ||
      this.value.intent?.commandId !== commandId ||
      !['accepted', 'applied'].includes(this.value.intent.phase)
    )
      return;
    const sessionId = original.scope.sessionId;
    if (original.planningVersion !== undefined) {
      const key = this.planningKey(original.scope),
        current = this.planningDrafts.get(key);
      if ((current?.version ?? 0) === original.planningVersion) {
        this.planningDrafts.set(key, { enabled: false, version: original.planningVersion + 1 });
        const selected = this.draftScope();
        if (selected && this.planningKey(selected) === key) this.publish({ planning: false });
      }
    }
    if ((this.draftVersions.get(sessionId) ?? 0) !== original.localRevision) {
      this.submittedDrafts.delete(commandId);
      return;
    }
    if (this.port.drafts) {
      try {
        if (
          original.storedRevision === undefined ||
          !this.port.drafts.accepted(original.scope, original.storedRevision)
        )
          return;
      } catch {
        this.draftUnavailable('tui_draft_storage_unavailable');
        return;
      }
    }
    this.submittedDrafts.delete(commandId);
    this.drafts.set(sessionId, '');
    if (this.value.sessionId === sessionId) this.publish({ draft: '' });
  }
  private draftScope(snapshot = this.value.snapshot): TuiDraftScope | undefined {
    return snapshot && snapshot.view.session.id === this.value.sessionId
      ? {
          storeId: this.port.storeId,
          workspaceId: snapshot.view.session.workspaceId,
          sessionId: snapshot.view.session.id,
        }
      : undefined;
  }
  draftUnavailable(code: string) {
    this.publish({ error: code });
  }
  readonly port: TuiPort;
  constructor(port: TuiPort) {
    this.port = port;
    if (port.preferences) void this.refreshPreferences();
    else
      this.value = {
        ...this.value,
        preferenceStatus: 'failed',
        preferenceError: 'tui_preferences_unavailable',
      };
  }
  private preferenceGeneration = 0;
  private preferenceSaving = false;
  async refreshPreferences() {
    if (this.preferenceSaving || this.disposed) return;
    const generation = ++this.preferenceGeneration;
    this.publish({
      preferenceStatus: 'loading',
      preferenceError: undefined,
      preferenceSaved: false,
    });
    try {
      if (!this.port.preferences) throw Error('tui_preferences_unavailable');
      const preferences = verifyTuiPreferences(await this.port.preferences.read());
      if (generation === this.preferenceGeneration)
        this.publish({ preferences, preferenceStatus: 'confirmed', preferenceError: undefined });
    } catch (error) {
      if (generation === this.preferenceGeneration)
        this.publish({
          preferenceStatus: 'failed',
          preferenceError: error instanceof Error ? error.message : 'tui_preferences_read_failed',
        });
    }
  }
  openPreferences(panel: 'theme' | 'language') {
    this.closePanel();
    this.publish({ panel });
  }
  async savePreference(edit: TuiPreferenceEdit) {
    if (
      this.preferenceSaving ||
      this.disposed ||
      this.value.preferenceStatus !== 'confirmed' ||
      edit.expectedRevision !== this.value.preferences.revision ||
      edit.value === this.value.preferences[edit.key]
    )
      return;
    const originalSessionId = this.value.sessionId,
      originalGeneration = this.generation;
    this.preferenceSaving = true;
    ++this.preferenceGeneration;
    this.publish({
      preferenceStatus: 'saving',
      preferenceError: undefined,
      preferenceSaved: false,
    });
    try {
      if (!this.port.preferences) throw Error('tui_preferences_unavailable');
      const preferences = verifyTuiPreferences(await this.port.preferences.save(edit));
      if (preferences[edit.key] !== edit.value) throw Error('tui_preferences_identity_mismatch');
      this.publish({
        preferences,
        preferenceStatus: 'confirmed',
        preferenceError: undefined,
        preferenceSaved: true,
      });
      if (
        edit.key === 'colorPreset' &&
        originalSessionId === this.value.sessionId &&
        originalGeneration === this.generation &&
        !this.disposed &&
        originalSessionId
      ) {
        this.publish({
          localMessages: [
            ...this.value.localMessages,
            {
              id: crypto.randomUUID(),
              sessionId: originalSessionId,
              afterMessageId: this.visibleMessages.at(-1)?.id ?? null,
              role: 'user',
              content: `/theme ${edit.value}`,
            },
            {
              id: crypto.randomUUID(),
              sessionId: originalSessionId,
              afterMessageId: this.visibleMessages.at(-1)?.id ?? null,
              role: 'assistant',
              content: `  ⎿  Theme set to ${edit.value}`,
            },
          ],
        });
      }
    } catch (error) {
      this.publish({
        preferenceStatus: 'failed',
        preferenceError: error instanceof Error ? error.message : 'tui_preferences_save_failed',
      });
    } finally {
      this.preferenceSaving = false;
    }
  }
  get state() {
    return this.value;
  }
  get displayGeneration() {
    return this.displayClearGeneration;
  }
  /** Hide only the exact observed display; the complete history remains available to readers. */
  clearDisplay(): void {
    this.publish({ mcpPromptSelections: undefined });
    const snapshot = this.value.snapshot;
    if (this.disposed || !snapshot || snapshot.view.session.id !== this.value.sessionId) return;
    this.displayClearGeneration++;
    this.clearedDisplay = {
      sessionId: snapshot.view.session.id,
      localMessageIds: new Set(this.value.localMessages.map((message) => message.id)),
      messages: new Map(
        snapshot.messages.map((message) => [
          message.id,
          {
            seq: message.seq,
            role: message.role,
            status: message.status,
            content: message.content,
            contentFormat: message.contentFormat,
            outputBody: JSON.stringify(message.outputBody),
            fullOutput: this.value.fullOutputs.get(message.id),
          },
        ]),
      ),
      executions: new Map(
        snapshot.view.executions
          .filter((execution) => ['succeeded', 'failed', 'cancelled'].includes(execution.status))
          .map((execution) => [
            execution.id,
            { status: execution.status, resultRevision: execution.resultRevision },
          ]),
      ),
    };
    this.publish({});
  }
  get visibleMessages(): readonly Message[] {
    const snapshot = this.value.snapshot,
      cleared = this.clearedDisplay;
    if (!snapshot || cleared?.sessionId !== snapshot.view.session.id)
      return snapshot?.messages ?? [];
    return snapshot.messages.filter((message) => {
      const previous = cleared.messages.get(message.id);
      return (
        !previous ||
        previous.seq !== message.seq ||
        previous.role !== message.role ||
        previous.status !== message.status ||
        previous.content !== message.content ||
        previous.contentFormat !== message.contentFormat ||
        previous.outputBody !== JSON.stringify(message.outputBody) ||
        previous.fullOutput !== this.value.fullOutputs.get(message.id)
      );
    });
  }
  private get currentStartSubmission() {
    const start = this.value.startSubmission;
    const scope = this.draftScope();
    return start &&
      scope?.storeId === start.scope.storeId &&
      scope.sessionId === start.scope.sessionId &&
      scope.workspaceId === start.scope.workspaceId
      ? start
      : undefined;
  }
  private hasRecordedStart(start: TuiStartSubmission) {
    return this.value.snapshot?.messages.some(
      (message) =>
        message.role === 'user' &&
        message.status === 'complete' &&
        message.sessionId === start.scope.sessionId &&
        !message.originMessage &&
        (message.originCommandId === start.commandId ||
          message.humanInput?.publicCommandId === start.commandId),
    );
  }
  get pendingStartMessage() {
    const start = this.currentStartSubmission;
    return start &&
      start.displayGeneration === this.displayGeneration &&
      !this.hasRecordedStart(start)
      ? start
      : undefined;
  }
  get submittedRun() {
    const start = this.currentStartSubmission;
    return start && this.findSubmittedRun(start, this.value.snapshot);
  }
  private findSubmittedRun(start: TuiStartSubmission, snapshot?: TuiSnapshot) {
    return snapshot?.view.runs.find(
      (run) =>
        run.sessionId === start.scope.sessionId &&
        run.originStoreId === start.scope.storeId &&
        (run.originCommandId === start.commandId || run.rootWorkCommandId === start.commandId),
    );
  }
  get startingRun() {
    const start = this.currentStartSubmission;
    return (
      !!start &&
      this.observedStartCommandId !== start.commandId &&
      !this.startOutcomeUnknown &&
      !this.submittedRun
    );
  }
  get startOutcomeUnknown() {
    const start = this.currentStartSubmission;
    return !!start && this.unknownIntents.has(start.commandId);
  }
  get composerDraft() {
    const start = this.currentStartSubmission;
    return start && (this.draftVersions.get(start.scope.sessionId) ?? 0) === start.draftVersion
      ? ''
      : this.value.draft;
  }
  finishStartPresentation(runId: string) {
    const start = this.currentStartSubmission;
    const run = this.submittedRun;
    if (
      start &&
      run?.id === runId &&
      !run.isActive &&
      this.hasRecordedStart(start) &&
      !this.startOutcomeUnknown &&
      this.composerDraft === this.value.draft &&
      !(
        this.value.intent?.commandId === start.commandId && this.value.intent.phase === 'submitting'
      )
    )
      this.publish({ startSubmission: undefined });
  }
  /** Keep local-only UI receipts at their original position without inventing Runtime facts. */
  get visibleTranscript(): readonly (Message | TuiLocalMessage)[] {
    return this.transcript(this.visibleMessages);
  }
  private transcript(messages: readonly Message[], includeCleared = false) {
    const locals = this.value.localMessages.filter(
      (message) =>
        message.sessionId === this.value.sessionId &&
        (includeCleared || !this.clearedDisplay?.localMessageIds.has(message.id)),
    );
    const ids = new Set(messages.map((message) => message.id));
    const after = (id: string | null) => locals.filter((message) => message.afterMessageId === id);
    return [
      ...locals.filter(
        (message) => message.afterMessageId === null || !ids.has(message.afterMessageId),
      ),
      ...messages.flatMap((message) => [message, ...after(message.id)]),
    ];
  }
  get visibleExecutions(): readonly SessionView['executions'][number][] {
    const snapshot = this.value.snapshot,
      cleared = this.clearedDisplay;
    if (!snapshot || cleared?.sessionId !== snapshot.view.session.id)
      return snapshot?.view.executions ?? [];
    return snapshot.view.executions.filter((execution) => {
      const previous = cleared.executions.get(execution.id);
      return (
        !previous ||
        previous.status !== execution.status ||
        previous.resultRevision !== execution.resultRevision
      );
    });
  }
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  private recoveryTimer?: ReturnType<typeof setTimeout>;
  private recoveryAttempt = 0;
  private recoveryRunning = false;
  private automaticRecoveryIntents() {
    return [...this.recoveryIntents.values()].filter(
      (entry) =>
        entry.intent.sessionId === this.value.sessionId &&
        ['outcome_unknown', 'accepted'].includes(entry.status),
    );
  }
  private needsAutomaticRead() {
    return (
      !!this.value.sessionId &&
      !this.value.panel &&
      (this.value.snapshotStale ||
        this.value.snapshot?.pendingInputsUnavailable ||
        (this.value.intent?.sessionId === this.value.sessionId &&
          this.value.intent?.phase === 'unknown') ||
        (this.answerIntent?.sessionId === this.value.sessionId &&
          this.answerIntent?.phase === 'unknown') ||
        this.pendingCaller()?.phase === 'unknown' ||
        this.automaticRecoveryIntents().length > 0 ||
        (this.value.management?.intent.sessionId === this.value.sessionId &&
          ['outcome_unknown', 'accepted', 'queued'].includes(this.value.management.status)) ||
        [...this.value.jobStops.values()].some(
          (stop) => stop.phase === 'unknown' && stop.target.sessionId === this.value.sessionId,
        ))
    );
  }
  private scheduleAutomaticRead() {
    if (this.disposed || this.recoveryRunning || this.recoveryTimer) return;
    if (!this.needsAutomaticRead()) {
      this.recoveryAttempt = 0;
      return;
    }
    const sessionId = this.value.sessionId;
    this.recoveryTimer = setTimeout(
      async () => {
        this.recoveryTimer = undefined;
        if (this.disposed || sessionId !== this.value.sessionId) {
          this.scheduleAutomaticRead();
          return;
        }
        if (!this.needsAutomaticRead()) {
          this.recoveryAttempt = 0;
          return;
        }
        if (this.busy) {
          this.scheduleAutomaticRead();
          return;
        }
        this.recoveryRunning = true;
        try {
          // Read the frozen original receipt only. Never mint an ID or repeat a write.
          if (
            (this.value.intent?.sessionId === this.value.sessionId &&
              this.value.intent?.phase === 'unknown') ||
            (this.answerIntent?.sessionId === this.value.sessionId &&
              this.answerIntent?.phase === 'unknown') ||
            this.pendingCaller()?.phase === 'unknown'
          )
            await this.lookup();
          for (const saved of this.automaticRecoveryIntents()) {
            if (this.disposed || this.value.panel || sessionId !== this.value.sessionId) break;
            await this.lookupRecovery(saved.intent.request.commandId);
          }
          if (
            this.value.management &&
            this.value.management.intent.sessionId === sessionId &&
            ['outcome_unknown', 'accepted', 'queued'].includes(this.value.management.status)
          )
            await this.lookupManagement(undefined, true);
          if (
            [...this.value.jobStops.values()].some(
              (stop) => stop.phase === 'unknown' && stop.target.sessionId === sessionId,
            )
          )
            await this.lookupJobStop(sessionId);
          if (!this.disposed && !this.value.panel && sessionId === this.value.sessionId)
            await this.refresh();
        } catch {
          // Preserve original identities and fences until a later read succeeds.
        } finally {
          this.recoveryRunning = false;
          this.recoveryAttempt++;
          this.scheduleAutomaticRead();
        }
      },
      Math.min(10000, 500 * 2 ** Math.min(this.recoveryAttempt, 5)),
    );
    this.recoveryTimer.unref?.();
  }
  private publish(patch: Partial<TuiState>) {
    if (this.disposed) return;
    if (patch.panel && !this.value.panel) this.managementRead?.abort();
    const next = { ...this.value, ...patch };
    if ('error' in patch) next.errorSource = patch.errorSource;
    if ('notice' in patch && !('noticeFragments' in patch)) next.noticeFragments = undefined;
    this.value = {
      ...next,
      stale: next.snapshotStale || next.observationError !== undefined,
      error: next.error ?? next.observationError,
      errorSource:
        next.error === undefined && next.observationError ? 'observation' : next.errorSource,
    };
    for (const listener of this.listeners) listener();
    this.scheduleAutomaticRead();
  }
  private reading() {
    const read = new AbortController();
    this.reads.add(read);
    return read;
  }
  async list() {
    if (this.disposed) return;
    this.directoryRead?.abort();
    const read = this.reading();
    this.directoryRead = read;
    this.publish({ sessionDirectoryLoading: true, sessionDirectoryError: undefined });
    try {
      const sessions = await this.port.listSessions(read.signal);
      if (!read.signal.aborted && this.directoryRead === read)
        this.publish({ sessions, sessionDirectoryError: undefined });
    } catch (error) {
      if (!read.signal.aborted && this.directoryRead === read)
        this.publish({
          sessionDirectoryError: error instanceof Error ? error.message : 'directory_failed',
        });
    } finally {
      this.reads.delete(read);
      if (this.directoryRead === read) {
        this.directoryRead = undefined;
        this.publish({ sessionDirectoryLoading: false });
      }
    }
  }
  observationUnavailable(code: string) {
    const error = `observation_unavailable:${code}`;
    this.retireDomainReads();
    this.historyRead?.abort();
    this.permissionRefreshRead?.abort();
    this.permissionRead?.abort();
    this.mcpReconnectionRead?.abort();
    this.publish({
      observationState: 'unknown',
      observationError: error,
      snapshotStale: true,
      domains: Object.fromEntries(
        tuiReadDomains.map((domain) => [domain, { phase: 'unavailable' }]),
      ),
      errorSource: 'observation',
      mcpReconnectionObservation: undefined,
      mcpReconnectionReading: false,
      mcpReconnectionObserving: false,
      error,
      ...(this.value.status
        ? { status: { ...this.value.status, connection: 'unknown' as const } }
        : {}),
    });
  }
  /** Only the host's validated original-Store SSE ready establishes observation again. */
  observationReady(storeId: string) {
    if (storeId !== this.port.storeId) {
      this.observationUnavailable('store_changed');
      return;
    }
    const recovering = this.value.observationState === 'unknown';
    this.retireDomainReads();
    this.publish({
      observationState: 'ready',
      observationError: undefined,
      error: this.value.errorSource === 'observation' ? undefined : this.value.error,
      errorSource: this.value.errorSource === 'observation' ? undefined : this.value.errorSource,
    });
    if (recovering) this.checkUnobservedStart();
  }
  async readFileCandidates(token?: FileToken) {
    this.fileRead?.abort();
    this.fileRead = undefined;
    if (!token || !this.port.fileCandidates || this.value.loading || this.value.snapshotStale) {
      this.publish({ fileCandidates: undefined });
      return;
    }
    const scope = this.draftScope();
    if (!scope) return;
    const read = this.reading();
    this.fileRead = read;
    const generation = this.generation;
    const revision = this.draftVersions.get(scope.sessionId) ?? 0;
    const current = () =>
      !read.signal.aborted &&
      this.fileRead === read &&
      generation === this.generation &&
      revision === (this.draftVersions.get(scope.sessionId) ?? 0) &&
      this.value.sessionId === scope.sessionId;
    this.publish({
      fileCandidates: { key: token.key, scope, phase: 'reading', paths: [], unavailable: [] },
    });
    try {
      const paths: string[] = [],
        seen = new Set<string>(),
        cursors = new Set<string>();
      let cursor: string | undefined, snapshot: string | undefined;
      let unavailable: readonly { path: string; reason: string }[] = [];
      do {
        const page = await this.port.fileCandidates.read(
          scope,
          { query: token.query, ...(cursor ? { cursor } : {}) },
          read.signal,
        );
        if (!current()) return;
        if (
          page.scope.storeId !== scope.storeId ||
          page.scope.sessionId !== scope.sessionId ||
          page.scope.workspaceId !== scope.workspaceId ||
          page.query !== token.query ||
          !page.snapshotId ||
          (snapshot && snapshot !== page.snapshotId)
        )
          throw new Error('file_candidate_page_identity_mismatch');
        snapshot = page.snapshotId;
        for (const path of page.paths) {
          if (
            !path ||
            path.startsWith('/') ||
            path.split('/').some((part) => !part || part === '.' || part === '..') ||
            path.includes('\0') ||
            seen.has(path)
          )
            throw new Error('file_candidate_path_invalid');
          seen.add(path);
          paths.push(path);
        }
        unavailable = page.unavailable;
        cursor = page.nextCursor ?? undefined;
        if (cursor) {
          if (!page.paths.length || cursors.has(cursor))
            throw new Error('file_candidate_cursor_invalid');
          cursors.add(cursor);
        }
      } while (cursor);
      if (current())
        this.publish({
          fileCandidates: { key: token.key, scope, phase: 'ready', paths, unavailable },
        });
    } catch (error) {
      if (current())
        this.publish({
          fileCandidates: {
            key: token.key,
            scope,
            phase: 'failed',
            paths: [],
            unavailable: [],
            error: error instanceof Error ? error.message : 'file_candidates_unavailable',
          },
        });
    } finally {
      this.reads.delete(read);
    }
  }
  setDraft(draft: string) {
    if (draft !== this.value.draft) this.fileRecoveryRead?.abort();
    this.fileRead?.abort();
    if (this.value.sessionId) {
      this.drafts.set(this.value.sessionId, draft);
      this.draftVersions.set(
        this.value.sessionId,
        (this.draftVersions.get(this.value.sessionId) ?? 0) + 1,
      );
    }
    this.publish({ draft, fileCandidates: undefined });
    const scope = this.draftScope();
    if (scope)
      try {
        this.port.drafts?.edit(scope, draft);
      } catch {
        this.draftUnavailable('tui_draft_storage_unavailable');
      }
  }
  async createSession(create: () => Promise<string>) {
    if (this.disposed || this.sessionCreation) return;
    this.sessionCreation = {
      sessionId: this.value.sessionId,
      generation: this.generation,
      draft: this.value.draft,
    };
    this.publish({ creatingSession: true });
    try {
      return await create();
    } finally {
      this.sessionCreation = undefined;
      this.publish({ creatingSession: false });
    }
  }
  async selectCreatedSession(sessionId: string, sourceId = this.value.sessionId) {
    const creation = this.sessionCreation;
    if (
      this.value.sessionId !== sourceId ||
      (creation && (creation.sessionId !== sourceId || creation.generation !== this.generation))
    )
      return;
    const carriedDraft = creation?.draft === '' ? this.value.draft : '';
    const scope = carriedDraft ? this.draftScope() : undefined;
    const revision = scope && this.draftVersions.get(scope.sessionId);
    await this.select(sessionId, carriedDraft ? { initialDraft: carriedDraft } : undefined);
    if (
      scope &&
      this.value.sessionId === sessionId &&
      this.value.snapshot?.view.session.id === sessionId &&
      this.value.draft === carriedDraft &&
      this.draftVersions.get(scope.sessionId) === revision
    ) {
      try {
        if (this.port.drafts && !this.port.drafts.flush()) return;
        this.port.drafts?.edit(scope, '');
        this.drafts.set(scope.sessionId, '');
        this.draftVersions.set(scope.sessionId, (revision ?? 0) + 1);
      } catch {
        this.draftUnavailable('tui_draft_storage_unavailable');
      }
    }
  }
  async select(
    sessionId: string,
    options: {
      preserveReconnectionReview?: boolean;
      reconcile?: boolean;
      initialDraft?: string;
    } = {},
  ) {
    if (this.disposed) return;
    // An event refresh must not cancel the activation that is still reconciling
    // this Session. New explicit navigation keeps its normal cancellation path.
    const activationGeneration = this.generation;
    while (options.reconcile === false && this.sessionActivation?.sessionId === sessionId) {
      const completed = await this.sessionActivation.done;
      if (
        !completed ||
        this.disposed ||
        this.generation !== activationGeneration ||
        this.value.sessionId !== sessionId
      )
        return;
    }
    const same = this.value.sessionId === sessionId;
    this.retireDomainReads();
    if (!same) {
      this.fileRead?.abort();
      this.publish({ fileCandidates: undefined });
    }
    const selectingHistory = this.value.sessionId !== undefined && !same;
    const preserveReconnectionReview =
      same && options.preserveReconnectionReview && !this.value.stale;
    if (!preserveReconnectionReview) this.mcpReconnectionRead?.abort();
    if (!same) {
      this.permissionFactsError = undefined;
      this.activationFailure = undefined;
      this.closeSessionDeletion();
      this.clearedDisplay = undefined;
      this.fileRecoveryRead?.abort();
      this.port.drafts?.flush();
      for (const read of this.reads) read.abort();
      ++this.generation;
    }
    this.historyRead?.abort();
    const generation = this.generation;
    const historyGeneration = ++this.historyGeneration;
    this.publish({
      sessionId,
      localMessages: same ? this.value.localMessages : [],
      snapshot: same ? this.value.snapshot : undefined,
      fullOutputs: same ? this.value.fullOutputs : new Map(),
      loadedOutputBodies: same ? this.value.loadedOutputBodies : new Map(),
      outputReadFailures: same ? this.value.outputReadFailures : new Set(),
      attachment: same ? this.value.attachment : undefined,
      context: same ? this.value.context : undefined,
      managementRequests: same ? this.value.managementRequests : undefined,
      fileRecovery: same ? this.value.fileRecovery : undefined,
      models: same ? this.value.models : undefined,
      modelOutcome: same ? this.value.modelOutcome : undefined,
      mcp: same ? this.value.mcp : undefined,
      mcpTools: same ? this.value.mcpTools : undefined,
      mcpOutcome: same ? this.value.mcpOutcome : undefined,
      mcpConnection: same ? this.value.mcpConnection : undefined,
      mcpConnectionReading: false,
      mcpReconnectionOpen: same ? this.value.mcpReconnectionOpen : false,
      mcpReconnection: same ? this.value.mcpReconnection : undefined,
      // Same-scope event refresh must not withdraw a separate human confirmation.
      // Explicit selection and a changed Workspace still invalidate this observation.
      mcpReconnectionObservation: preserveReconnectionReview
        ? this.value.mcpReconnectionObservation
        : undefined,
      mcpReconnectionReading: preserveReconnectionReview
        ? this.value.mcpReconnectionReading
        : false,
      mcpReconnectionObserving: preserveReconnectionReview
        ? this.value.mcpReconnectionObserving
        : false,
      mcpMutationOpen: same ? this.value.mcpMutationOpen : false,
      mcpMutationFacts: same ? this.value.mcpMutationFacts : undefined,
      mcpMutationOutcome: same ? this.value.mcpMutationOutcome : undefined,
      mcpMutationFactsReading: same ? this.value.mcpMutationFactsReading : false,
      mcpMutationReading: same ? this.value.mcpMutationReading : false,
      mcpDetailServerId: same ? this.value.mcpDetailServerId : undefined,
      mcpDirectoryAuth: same ? this.value.mcpDirectoryAuth : undefined,
      mcpAuthOpen: same ? this.value.mcpAuthOpen : false,
      mcpAuthServerId: same ? this.value.mcpAuthServerId : undefined,
      mcpAuthStatus: same ? this.value.mcpAuthStatus : undefined,
      mcpAuthOutcome: same ? this.value.mcpAuthOutcome : undefined,
      mcpAuthReading: same ? this.value.mcpAuthReading : false,
      mcpAuthError: undefined,
      mcpSourceOpen: same ? this.value.mcpSourceOpen : false,
      mcpSource: same ? this.value.mcpSource : undefined,
      mcpSourceOutcome: same ? this.value.mcpSourceOutcome : undefined,
      mcpSourceReading: false,
      permissions: same ? this.value.permissions : undefined,
      permissionOutcome: same ? this.value.permissionOutcome : undefined,
      status: same ? this.value.status : undefined,
      skills: same ? this.value.skills : undefined,
      mcpPromptCommands: same ? this.value.mcpPromptCommands : undefined,
      mcpPromptSelections: same ? this.value.mcpPromptSelections : undefined,
      panel: same ? this.value.panel : undefined,
      executionReading: same ? this.value.executionReading : undefined,
      planning: same ? this.value.planning : false,
      chooserRequested: false,
      notice: same ? this.value.notice : undefined,
      draft: this.drafts.get(sessionId) ?? options.initialDraft ?? '',
      loading: !same || !this.value.snapshot,
      domains: undefined,
      error: undefined,
    });
    const read = this.reading();
    this.historyRead = read;
    let finishActivation: ((completed: boolean) => void) | undefined;
    const activation = {
      sessionId,
      done: new Promise<boolean>((resolve) => {
        finishActivation = resolve;
      }),
    };
    this.sessionActivation = activation;
    let activationCompleted = false;
    try {
      let reconciliationError: string | undefined;
      if (options.reconcile !== false && this.port.reconcileSession) {
        try {
          await this.port.reconcileSession(sessionId, read.signal);
        } catch (error) {
          reconciliationError =
            error instanceof Error ? error.message : 'session_reconciliation_failed';
        }
        if (
          read.signal.aborted ||
          generation !== this.generation ||
          historyGeneration !== this.historyGeneration
        )
          return;
      }
      const snapshot = await this.port.readSession(sessionId, read.signal);
      if (
        read.signal.aborted ||
        generation !== this.generation ||
        historyGeneration !== this.historyGeneration
      )
        return;
      if (options.reconcile !== false)
        this.activationFailure = reconciliationError
          ? { sessionId, error: reconciliationError }
          : undefined;
      const domains: Partial<Record<TuiReadDomain, TuiDomainState>> = {
        ...(snapshot.domains ??
          Object.fromEntries(
            tuiReadDomains.map((domain) => [
              domain,
              { phase: 'fresh', cursor: snapshot.view.snapshotCursor },
            ]),
          )),
      };
      for (const [domain, entry] of this.domainReads) {
        if (entry.applied < entry.revision)
          domains[domain] = { ...domains[domain], phase: 'refreshing' };
      }
      this.applySnapshot(snapshot, {
        same,
        restoreDraft: true,
        initialDraft: options.initialDraft,
        reconciliationError,
        domains,
        snapshotStale: domains.execution?.phase !== 'fresh' || domains.admission?.phase !== 'fresh',
      });
      // A root control can change before this newly selected child's View arrives.
      // Read its current controls once the actual root/Workspace scope is known.
      if (!same) void this.refreshPermissions();
      activationCompleted = !reconciliationError;
      if (selectingHistory) this.checkUnobservedStart();
      // An explicit history selection may carry accepted requests from the old
      // process. Resolve their original public IDs once; never submit them again.
      if (selectingHistory && this.port.callers) {
        const pending = [...this.value.callers.values()].filter(
          (row) =>
            row.intent.scope.storeId === this.port.storeId &&
            row.intent.scope.sessionId === sessionId &&
            ['unknown', 'submitting'].includes(row.phase),
        );
        for (const row of pending) {
          if (read.signal.aborted || generation !== this.generation || this.disposed) break;
          await this.lookupCaller(callerKey(row.intent));
        }
      }
    } catch (error) {
      if (
        !read.signal.aborted &&
        generation === this.generation &&
        historyGeneration === this.historyGeneration
      ) {
        this.mcpReconnectionRead?.abort();
        this.publish({
          loading: false,
          snapshotStale: true,
          errorSource: 'snapshot',
          mcpReconnectionObservation: undefined,
          mcpReconnectionReading: false,
          mcpReconnectionObserving: false,
          error: error instanceof Error ? error.message : 'read_failed',
        });
      }
    } finally {
      if (this.sessionActivation === activation) this.sessionActivation = undefined;
      finishActivation?.(activationCompleted);
      this.reads.delete(read);
    }
  }
  private retireDomainReads() {
    ++this.domainEpoch;
    for (const entry of this.domainReads.values()) entry.read?.abort();
    this.domainReads.clear();
    this.fullRefreshDirty = false;
    this.fullRefresh = undefined;
  }
  private domainState(domain: TuiReadDomain, state: TuiDomainState) {
    const domains = { ...this.value.domains, [domain]: state };
    this.publish({
      domains,
      snapshotStale:
        domains.execution?.phase !== 'fresh' ||
        domains.admission?.phase !== 'fresh' ||
        this.activationFailure?.sessionId === this.value.sessionId,
    });
  }
  /** Registration is synchronous; the wire cursor acknowledges invalidation only. */
  changed(change: Change) {
    const snapshot = this.value.snapshot;
    const domains = snapshot
      ? tuiChangeDomains(change, snapshot, this.port.messageChanges === true)
      : change.sessionId === this.value.sessionId
        ? tuiReadDomains
        : [];
    if (domains.length) void this.refresh(domains, change.cursor);
    const start = this.currentStartSubmission;
    if (
      start &&
      start.scope.sessionId === change.sessionId &&
      start.commandId === change.objectId &&
      ['command.rejected', 'command.needs_review'].includes(change.type)
    )
      void this.observeStartFailure(start);
    if (snapshot && permissionChangeAffectsSession(change, snapshot.view, this.port.storeId))
      void this.refreshPermissions(change);
  }
  private checkUnobservedStart() {
    const start = this.currentStartSubmission;
    if (start && !this.hasObservedStart(start)) void this.observeStartFailure(start);
  }
  private hasObservedStart(start: TuiStartSubmission) {
    return this.observedStartCommandId === start.commandId || this.hasRecordedStart(start);
  }
  private async observeStartFailure(start: TuiStartSubmission) {
    const generation = this.generation;
    try {
      const command = await this.port.getCommand(start.commandId, start.scope.sessionId);
      if (
        this.disposed ||
        this.generation !== generation ||
        this.currentStartSubmission !== start ||
        this.hasObservedStart(start) ||
        command.id !== start.commandId ||
        command.sessionId !== start.scope.sessionId ||
        command.originStoreId !== start.scope.storeId ||
        command.kind !== 'run.start' ||
        !['rejected', 'needs_review'].includes(command.status)
      )
        return;
      this.recordRejectedInput(command);
      if (
        command.status === 'rejected' &&
        !this.value.draft &&
        (this.draftVersions.get(start.scope.sessionId) ?? 0) === start.draftVersion
      )
        this.setDraft(start.content);
      const intent: TuiIntent = {
        sessionId: command.sessionId,
        commandId: command.id,
        kind: command.kind,
        phase: command.status === 'rejected' ? 'rejected' : 'unknown',
      };
      if (intent.phase === 'unknown') this.unknownIntents.set(command.id, intent);
      else this.unknownIntents.delete(command.id);
      this.publish({
        ...(intent.phase === 'rejected' ? { startSubmission: undefined } : {}),
        intent,
      });
    } catch {
      // The notification alone does not establish a new disposition.
    }
  }
  /** Automatic reads preserve selection, drafts, panels, and activation ownership. */
  refresh(domains: readonly TuiReadDomain[] = tuiReadDomains, cursor?: string): Promise<void> {
    if (this.disposed || !this.value.sessionId) return Promise.resolve();
    if (!this.port.readSessionDomain) return this.refreshFullSnapshot();
    const tasks: Promise<void>[] = [];
    for (const domain of domains) {
      let entry = this.domainReads.get(domain);
      if (!entry) {
        entry = { revision: 0, applied: 0 };
        this.domainReads.set(domain, entry);
      }
      ++entry.revision;
      if (cursor && (!entry.cursor || BigInt(cursor) > BigInt(entry.cursor))) entry.cursor = cursor;
      this.domainState(domain, {
        ...this.value.domains?.[domain],
        phase: 'refreshing',
        error: undefined,
      });
      if (!entry.task) {
        const owned = entry;
        owned.task = this.readDomain(domain, owned).finally(() => {
          owned.task = undefined;
          if (
            !this.disposed &&
            this.value.snapshot &&
            this.domainReads.get(domain) === owned &&
            owned.applied < owned.revision
          )
            return this.refresh([domain]);
          return undefined;
        });
      }
      tasks.push(entry.task!);
    }
    return Promise.all(tasks).then(() => {});
  }
  private async readDomain(
    domain: TuiReadDomain,
    entry: NonNullable<ReturnType<typeof this.domainReads.get>>,
  ) {
    const generation = this.generation,
      epoch = this.domainEpoch,
      sessionId = this.value.sessionId;
    const current = () =>
      !this.disposed &&
      generation === this.generation &&
      epoch === this.domainEpoch &&
      sessionId === this.value.sessionId &&
      this.domainReads.get(domain) === entry;
    // Let all invalidations in this callback batch register before beginning I/O.
    await Promise.resolve();
    while (current() && entry.applied < entry.revision) {
      const activation = this.sessionActivation;
      if (activation && activation.sessionId === sessionId) {
        if (!(await activation.done) || !current()) return;
      }
      if (domain !== 'execution' && domain !== 'history' && domain !== 'models')
        await this.domainReads.get('execution')?.task;
      if (!current()) return;
      const source = this.value.snapshot;
      if (!source) return;
      const revision = entry.revision;
      const read = this.reading();
      entry.read = read;
      try {
        if (domain === 'admission' && this.value.domains?.execution?.phase === 'unavailable')
          throw Error('execution_observation_unavailable');
        const update = await this.port.readSessionDomain!(
          domain,
          source,
          entry.cursor,
          read.signal,
        );
        if (!current() || read.signal.aborted) return;
        if (update.domain !== domain) throw Error('tui_read_domain_mismatch');
        if (update.domain === 'metadata' && update.sessionId !== sessionId)
          throw Error('tui_identity_mismatch');
        const latest = this.value.snapshot!;
        let observedCursor: string | undefined;
        if (update.domain === 'execution') {
          const view = update.facts.view;
          observedCursor = view.snapshotCursor;
          if (
            view.storeId !== this.port.storeId ||
            view.session.id !== sessionId ||
            view.session.workspaceId !== source.view.session.workspaceId
          )
            throw Error('tui_identity_mismatch');
          const oldCursor = this.value.domains?.execution?.cursor;
          if (oldCursor && BigInt(observedCursor) < BigInt(oldCursor))
            throw Error('tui_observation_cursor_regressed');
        } else if (update.domain === 'history') observedCursor = update.cursor;
        else {
          if (revision !== entry.revision) continue;
          if (
            update.domain === 'admission' &&
            (tuiAdmissionTarget(update.source) !== tuiAdmissionTarget(latest.view) ||
              update.source.session.workspaceId !== source.view.session.workspaceId)
          ) {
            ++entry.revision;
            continue;
          }
        }
        if (observedCursor && entry.cursor && BigInt(observedCursor) < BigInt(entry.cursor)) {
          if (revision !== entry.revision) continue;
          throw Error('tui_observation_target_not_covered');
        }
        const next = mergeTuiDomain(latest, update);
        const targetChanged =
          update.domain === 'execution' &&
          tuiAdmissionTarget(latest.view) !== tuiAdmissionTarget(next.view);
        const dependenciesChanged =
          update.domain === 'execution' &&
          JSON.stringify([
            latest.view.runs,
            latest.view.executions,
            latest.view.session.contextSelectionId,
          ]) !==
            JSON.stringify([
              next.view.runs,
              next.view.executions,
              next.view.session.contextSelectionId,
            ]);
        const domains: Partial<Record<TuiReadDomain, TuiDomainState>> = {
          ...this.value.domains,
          [domain]: { phase: 'fresh', ...(observedCursor ? { cursor: observedCursor } : {}) },
          ...(targetChanged ? { admission: { phase: 'refreshing' as const } } : {}),
        };
        this.applySnapshot(next, {
          domain,
          domains,
          snapshotStale:
            domains.execution?.phase !== 'fresh' || domains.admission?.phase !== 'fresh',
        });
        entry.applied = entry.revision;
        if (targetChanged) void this.refresh(['admission']);
        if (dependenciesChanged)
          void this.refresh(['display', 'progress', 'live', 'jobs', 'labels']);
        if (update.domain === 'history') void this.refresh(['display']);
      } catch (error) {
        if (!current() || read.signal.aborted) return;
        if (revision !== entry.revision) continue;
        entry.applied = revision;
        this.domainState(domain, {
          ...this.value.domains?.[domain],
          phase: 'unavailable',
          error: error instanceof Error ? error.message : 'read_failed',
        });
      } finally {
        this.reads.delete(read);
        if (entry.read === read) entry.read = undefined;
      }
    }
  }
  private refreshFullSnapshot(): Promise<void> {
    this.fullRefreshDirty = true;
    if (this.fullRefresh) return this.fullRefresh;
    const generation = this.generation,
      epoch = this.domainEpoch,
      sessionId = this.value.sessionId!;
    const current = () =>
      !this.disposed &&
      generation === this.generation &&
      epoch === this.domainEpoch &&
      sessionId === this.value.sessionId;
    const task = (async () => {
      await Promise.resolve();
      while (current() && this.fullRefreshDirty) {
        this.fullRefreshDirty = false;
        if (this.sessionActivation?.sessionId === sessionId && !(await this.sessionActivation.done))
          return;
        if (!current()) return;
        const read = this.reading();
        try {
          const snapshot = await this.port.readSession(sessionId, read.signal);
          if (current() && !read.signal.aborted) this.applySnapshot(snapshot);
        } catch (error) {
          if (current() && !read.signal.aborted)
            this.publish({
              snapshotStale: true,
              errorSource: 'snapshot',
              error: error instanceof Error ? error.message : 'read_failed',
            });
        } finally {
          this.reads.delete(read);
        }
      }
    })().finally(() => {
      if (this.fullRefresh === task) {
        this.fullRefresh = undefined;
        if (current() && this.fullRefreshDirty) return this.refreshFullSnapshot();
      }
      return undefined;
    });
    this.fullRefresh = task;
    return task;
  }
  private applySnapshot(
    snapshot: TuiSnapshot,
    options: {
      same?: boolean;
      restoreDraft?: boolean;
      initialDraft?: string;
      snapshotStale?: boolean;
      reconciliationError?: string;
      domains?: TuiState['domains'];
      domain?: TuiReadDomain;
    } = {},
  ) {
    const {
      same = true,
      restoreDraft = false,
      snapshotStale = false,
      reconciliationError,
    } = options;
    const sessionId = snapshot.view.session.id;
    if (
      snapshot.storeId !== this.port.storeId ||
      snapshot.view.storeId !== this.port.storeId ||
      snapshot.view.session.id !== this.value.sessionId ||
      ((!options.domain || options.domain === 'history') &&
        snapshot.messages.some((m) => m.sessionId !== sessionId)) ||
      ((!options.domain || options.domain === 'admission') &&
        (snapshot.pendingInputs?.some(
          (input) =>
            input.sessionId !== sessionId ||
            input.originStoreId !== this.port.storeId ||
            input.status !== 'accepted' ||
            input.cancelRequestedAt !== null ||
            !['input.steer', 'input.follow_up'].includes(input.kind) ||
            input.kind !== input.request.kind,
        ) ||
          snapshot.interactions.some(
            (i) => i.originStoreId !== this.port.storeId || i.presentationSessionId !== sessionId,
          )))
    )
      throw new Error('tui_identity_mismatch');
    if (
      same &&
      this.value.snapshot?.view.session.workspaceId !== snapshot.view.session.workspaceId
    ) {
      this.fileRead?.abort();
      this.publish({ fileCandidates: undefined });
      this.mcpToolsRead?.abort();
      this.mcpConnectionRead?.abort();
      this.mcpReconnectionRead?.abort();
      this.mcpMutationRead?.abort();
      this.mcpMutationFactsRead?.abort();
      this.mcpAuthRead?.abort();
      this.mcpSourceRead?.abort();
      this.mcpSourceLookupRead?.abort();
      this.publish({
        mcpReconnection: undefined,
        mcpReconnectionObservation: undefined,
        mcpReconnectionReading: false,
        mcpReconnectionObserving: false,
        mcpMutationOpen: false,
        mcpMutationFacts: undefined,
        mcpMutationOutcome: undefined,
        mcpMutationFactsReading: false,
        mcpMutationReading: false,
        mcpSource: undefined,
        mcpSourceOutcome: undefined,
        mcpSourceReading: false,
        mcpTools: undefined,
        mcpConnection: undefined,
        mcpConnectionReading: false,
      });
    }
    if (
      same &&
      this.value.snapshot?.view.session.contextSelectionId !==
        snapshot.view.session.contextSelectionId
    ) {
      this.fileRecoveryRead?.abort();
      if (!this.value.fileRecovery?.intent) this.publish({ fileRecovery: undefined });
    }
    let draft = this.value.draft;
    if (restoreDraft && (this.port.drafts || options.initialDraft !== undefined)) {
      const scope = {
        storeId: this.port.storeId,
        workspaceId: snapshot.view.session.workspaceId,
        sessionId,
      };
      try {
        if (!this.drafts.has(sessionId)) {
          const stored = this.port.drafts?.read(scope);
          draft = stored || options.initialDraft || '';
          if (!stored && options.initialDraft) this.port.drafts?.edit(scope, draft);
        } else this.port.drafts?.edit(scope, draft);
        this.drafts.set(sessionId, draft);
      } catch {
        this.draftUnavailable('tui_draft_storage_unavailable');
      }
    }
    const historyChanged = !options.domain || options.domain === 'history';
    const start = this.value.startSubmission;
    if (
      start?.scope.sessionId === sessionId &&
      start.scope.workspaceId === snapshot.view.session.workspaceId &&
      this.findSubmittedRun(start, snapshot)
    )
      this.observedStartCommandId = start.commandId;
    const fullOutputs = historyChanged
      ? new Map(
          [...this.value.fullOutputs].filter(([id]) => {
            const old = this.value.snapshot?.messages.find((m) => m.id === id);
            const next = snapshot.messages.find((m) => m.id === id);
            return (
              old && next && JSON.stringify(old.outputBody) === JSON.stringify(next.outputBody)
            );
          }),
        )
      : this.value.fullOutputs;
    this.publish({
      snapshot,
      ...(options.domains ? { domains: options.domains } : {}),
      ...(this.value.errorSource === 'snapshot' && !snapshotStale && !this.activationFailure
        ? { error: undefined }
        : {}),
      ...(reconciliationError
        ? {
            error: `会话执行状态核对失败：${reconciliationError}；已保留可读历史。`,
            errorSource: 'snapshot' as const,
          }
        : {}),
      planning: restoreDraft
        ? (this.planningDrafts.get(
            this.planningKey({
              storeId: this.port.storeId,
              workspaceId: snapshot.view.session.workspaceId,
              sessionId,
            }),
          )?.enabled ?? false)
        : this.value.planning,
      attachments:
        !options.domain || options.domain === 'admission'
          ? new Map(
              [...this.value.attachments].filter(([key]) => {
                const [store, source, presentation, id, revision] = JSON.parse(key);
                const current = snapshot.interactions.find(
                  (item) =>
                    item.originStoreId === store &&
                    item.sessionId === source &&
                    item.presentationSessionId === presentation &&
                    item.id === id,
                );
                if (!current) return presentation !== snapshot.view.session.id;
                if (current.revision !== revision || current.state !== 'pending') return false;
                try {
                  return this.attachmentProofs.get(key) === interactionAttachment(current)?.key;
                } catch {
                  return false;
                }
              }),
            )
          : this.value.attachments,
      draft,
      fullOutputs,
      loadedOutputBodies: historyChanged
        ? new Map([...this.value.loadedOutputBodies].filter(([id]) => fullOutputs.has(id)))
        : this.value.loadedOutputBodies,
      loading: false,
      snapshotStale: snapshotStale || this.activationFailure?.sessionId === this.value.sessionId,
      context:
        this.value.context?.selection.id === snapshot.view.session.contextSelectionId
          ? this.value.context
          : undefined,
    });
  }
  private fileRecoveryRead?: AbortController;
  async openFileRecovery() {
    if (!this.port.fileRecovery || !this.value.sessionId) {
      this.publish({ error: 'file_recovery_unavailable' });
      return;
    }
    this.closePanel();
    const sessionId = this.value.sessionId,
      generation = this.generation,
      read = new AbortController();
    this.fileRecoveryRead = read;
    this.publish({ panel: 'rewind', fileRecovery: { phase: 'reading' }, error: undefined });
    try {
      const points = await this.port.fileRecovery.listPoints(sessionId, read.signal);
      const saved = (await this.port.fileRecovery.listSaved()).filter(
        (intent) => intent.sessionId === sessionId,
      );
      if (
        !read.signal.aborted &&
        generation === this.generation &&
        sessionId === this.value.sessionId
      )
        this.publish({ fileRecovery: { points, saved, phase: 'ready' } });
    } catch (error) {
      if (!read.signal.aborted && generation === this.generation)
        this.publish({
          fileRecovery: { phase: 'failed' },
          error: error instanceof Error ? error.message : 'file_recovery_failed',
        });
    }
  }
  async readFileRecoveryPoint(pointId: string) {
    if (!this.port.fileRecovery || !this.value.sessionId) return;
    this.fileRecoveryRead?.abort();
    const sessionId = this.value.sessionId,
      generation = this.generation,
      read = new AbortController();
    this.fileRecoveryRead = read;
    const {
      scopeChoice: _scope,
      intent: _intent,
      detail: _detail,
      ...directory
    } = this.value.fileRecovery ?? { phase: 'reading' };
    this.publish({ fileRecovery: { ...directory, phase: 'reading' } });
    try {
      const detail = await this.port.fileRecovery.readPoint(sessionId, pointId, read.signal);
      if (
        !read.signal.aborted &&
        generation === this.generation &&
        sessionId === this.value.sessionId
      )
        this.publish({ fileRecovery: { ...this.value.fileRecovery, detail, phase: 'ready' } });
    } catch (error) {
      if (!read.signal.aborted && generation === this.generation)
        this.publish({ error: error instanceof Error ? error.message : 'file_recovery_failed' });
    }
  }
  chooseFileRecoveryScope(
    scope: import('@kite-ai/client/file-recovery-intent').FileRecoveryIntent['scope'],
  ) {
    if (
      this.value.fileRecovery?.detail &&
      !this.value.fileRecovery.intent &&
      this.value.fileRecovery.phase === 'ready'
    )
      this.publish({ fileRecovery: { ...this.value.fileRecovery, scopeChoice: scope } });
  }
  selectSavedFileRecovery(index: number) {
    const intent = this.value.fileRecovery?.saved?.[index];
    if (intent)
      this.publish({ fileRecovery: { ...this.value.fileRecovery, intent, phase: 'ready' } });
  }
  async startFileRecovery(
    scope: import('@kite-ai/client/file-recovery-intent').FileRecoveryIntent['scope'],
  ) {
    const detail = this.value.fileRecovery?.detail,
      sessionId = this.value.sessionId;
    if (
      !this.port.fileRecovery ||
      !detail ||
      !sessionId ||
      detail.boundary.sessionId !== sessionId ||
      this.value.fileRecovery?.intent ||
      this.value.fileRecovery?.phase !== 'ready'
    )
      return;
    this.fileRecoveryRead?.abort();
    const read = new AbortController(),
      generation = this.generation;
    this.fileRecoveryRead = read;
    this.publish({ fileRecovery: { ...this.value.fileRecovery, phase: 'submitting' } });
    try {
      const intent = await this.port.fileRecovery.begin(
        sessionId,
        detail.boundary.checkpoint.id,
        scope,
        read.signal,
      );
      if (
        read.signal.aborted ||
        generation !== this.generation ||
        sessionId !== this.value.sessionId
      )
        return;
      this.publish({ fileRecovery: { ...this.value.fileRecovery, intent, phase: 'submitting' } });
      const result = await this.port.fileRecovery.continue(intent, read.signal);
      if (
        !read.signal.aborted &&
        generation === this.generation &&
        sessionId === this.value.sessionId
      ) {
        this.publishFileRecoveryResult(result);
        await this.applyFileRecoverySession(result);
      }
    } catch (error) {
      if (!read.signal.aborted && generation === this.generation)
        this.publish({
          fileRecovery: { ...this.value.fileRecovery, phase: 'failed' },
          error: error instanceof Error ? error.message : 'file_recovery_failed',
        });
    }
  }
  private publishFileRecoveryResult(
    intent: import('@kite-ai/client/file-recovery-intent').FileRecoveryIntent,
  ) {
    const identity = canonicalFileRecoveryIntent(intent);
    this.publish({
      fileRecovery: {
        ...this.value.fileRecovery,
        intent,
        saved: this.value.fileRecovery?.saved?.map((saved) =>
          canonicalFileRecoveryIntent(saved) === identity ? intent : saved,
        ),
        phase: 'ready',
      },
    });
  }
  private async applyFileRecoverySession(
    intent: import('@kite-ai/client/file-recovery-intent').FileRecoveryIntent,
  ) {
    if (intent.fork?.phase !== 'succeeded' || this.value.sessionId !== intent.sessionId) return;
    const generation = this.generation,
      read = this.fileRecoveryRead;
    const original = this.value.snapshot?.view.session;
    const current = () =>
      !this.disposed &&
      !read?.signal.aborted &&
      generation === this.generation &&
      this.value.sessionId === intent.sessionId &&
      this.value.snapshot?.storeId === intent.storeId &&
      intent.storeId === this.port.storeId &&
      original?.workspaceId === intent.workspaceId &&
      this.value.snapshot?.view.session.workspaceId === intent.workspaceId &&
      this.value.fileRecovery?.intent !== undefined &&
      canonicalFileRecoveryIntent(this.value.fileRecovery.intent) ===
        canonicalFileRecoveryIntent(intent);
    if (!current()) return;
    this.publish({ fileRecovery: { ...this.value.fileRecovery, phase: 'submitting' } });
    let restoredFiles: number | undefined;
    if (intent.scope === 'both') {
      if (intent.code?.phase !== 'succeeded' || !this.port.fileRecovery?.readCompletion)
        throw Error('file_recovery_completion_unavailable');
      const completion = await this.port.fileRecovery.readCompletion(intent, read?.signal);
      if (!current()) return;
      if (
        canonicalFileRecoveryIntent(completion.intent) !== canonicalFileRecoveryIntent(intent) ||
        !Number.isSafeInteger(completion.restoredFiles) ||
        completion.restoredFiles < 0
      )
        throw Error('file_recovery_completion_mismatch');
      restoredFiles = completion.restoredFiles;
    }
    await this.list();
    if (!current()) return;
    const newSessionId = intent.fork.request.newSessionId;
    await this.select(newSessionId);
    if (
      this.disposed ||
      this.value.sessionId !== newSessionId ||
      this.value.snapshot?.storeId !== intent.storeId ||
      this.value.snapshot?.view.session.workspaceId !== intent.workspaceId
    )
      return;
    this.closePanel();
    if (restoredFiles !== undefined) {
      this.publish({
        localMessages: [
          ...this.value.localMessages,
          {
            id: `file-recovery-${intent.fork.request.commandId}`,
            sessionId: newSessionId,
            afterMessageId: this.visibleMessages.at(-1)?.id ?? null,
            role: 'assistant',
            content:
              this.value.preferences.resolvedLanguage === 'zh-CN'
                ? `已从检查点创建新会话，并恢复 ${restoredFiles} 个文件`
                : `Created a new Session from the checkpoint and restored ${restoredFiles} files.`,
          },
        ],
      });
    }
  }

  async observeFileRecovery(continueLeg = false) {
    const intent = this.value.fileRecovery?.intent;
    if (!intent || !this.port.fileRecovery || this.value.fileRecovery?.phase === 'submitting')
      return;
    this.fileRecoveryRead?.abort();
    const read = new AbortController(),
      generation = this.generation;
    this.fileRecoveryRead = read;
    this.publish({ fileRecovery: { ...this.value.fileRecovery, phase: 'submitting' } });
    try {
      const result = await (continueLeg
        ? this.port.fileRecovery.continue(intent, read.signal)
        : this.port.fileRecovery.lookup(intent, read.signal));
      if (!read.signal.aborted && generation === this.generation) {
        this.publishFileRecoveryResult(result);
        await this.applyFileRecoverySession(result);
      }
    } catch (error) {
      if (!read.signal.aborted && generation === this.generation)
        this.publish({
          fileRecovery: { ...this.value.fileRecovery, phase: 'ready' },
          error: error instanceof Error ? error.message : 'file_recovery_failed',
        });
    }
  }
  closePanel() {
    this.fileRecoveryRead?.abort();
    this.executionRead?.abort();
    if (this.value.executionReading?.phase === 'reading')
      this.publish({ executionReading: { ...this.value.executionReading, phase: 'cancelled' } });
    this.recoveryRead?.abort();
    this.skillsRead?.abort();
    this.statusRead?.abort();
    this.modelRead?.abort();
    this.mcpRead?.abort();
    this.mcpToolsRead?.abort();
    this.mcpConnectionRead?.abort();
    this.mcpReconnectionRead?.abort();
    this.mcpAuthRead?.abort();
    this.mcpSourceRead?.abort();
    this.mcpSourceLookupRead?.abort();
    this.permissionRead?.abort();
    this.contextRead?.abort();
    this.managementRead?.abort();
    this.publish({
      panel: undefined,
      managementRequests: undefined,
      chooserRequested: false,
      mcpReconnectionOpen: false,
      mcpReconnectionObservation: undefined,
      mcpReconnectionReading: false,
      mcpReconnectionObserving: false,
      mcpAuthOpen: false,
      mcpAuthReading: false,
      mcpSourceOpen: false,
      mcpSourceReading: false,
    });
  }
  async openSkills() {
    await this.readSkills(true);
  }
  /** Retained prompt metadata is read-only. Selection preserves the original UI-only injection. */
  async refreshMcpPromptCommands() {
    const session = this.value.snapshot?.view.session,
      port = this.port.mcp;
    if (!session || !port?.readDirectory || this.disposed) return undefined;
    this.mcpPromptRead?.abort();
    const read = this.reading(),
      generation = this.generation;
    this.mcpPromptRead = read;
    try {
      const facts = await port.read(session.id, read.signal);
      if (
        facts.storeId !== this.port.storeId ||
        facts.sessionId !== session.id ||
        facts.workspaceId !== session.workspaceId
      )
        throw Error('mcp_prompt_scope_mismatch');
      const pages: import('./mcp').TuiMcpReadDirectory[] = [],
        cursors = new Set<string>();
      let afterKey: string | undefined;
      do {
        const page = await port.readDirectory(
          session.id,
          'prompts',
          read.signal,
          afterKey ? { afterKey } : undefined,
        );
        pages.push(page);
        afterKey = page.nextAfterKey ?? undefined;
        if (afterKey && (cursors.has(afterKey) || pages.length >= 256))
          throw Error('mcp_prompt_directory_incomplete');
        if (afterKey) cursors.add(afterKey);
      } while (afterKey);
      if (
        read.signal.aborted ||
        generation !== this.generation ||
        this.value.sessionId !== session.id
      )
        return undefined;
      const registry = buildTuiMcpPromptRegistry(facts, pages);
      this.publish({ mcpPromptCommands: registry });
      return registry;
    } catch {
      if (!read.signal.aborted && generation === this.generation)
        this.publish({ mcpPromptCommands: undefined });
      return undefined;
    } finally {
      this.reads.delete(read);
    }
  }
  async refreshSkillCommands() {
    await this.readSkills(false, false);
  }
  private async readSkills(showPanel: boolean, reportError = true) {
    const port = this.port.skills,
      session = this.value.snapshot?.view.session;
    if (!port || !session || this.disposed) {
      if (reportError) this.publish({ error: 'skill_catalogue_unavailable' });
      return;
    }
    this.skillsRead?.abort();
    const read = this.reading(),
      generation = this.generation;
    this.skillsRead = read;
    this.publish({
      ...(showPanel ? { panel: 'skills' as const } : {}),
      skills: { facts: this.value.skills?.facts, read: 'reading' },
      error: undefined,
    });
    try {
      const facts = await port.read(session.id, session.workspaceId, read.signal);
      if (
        read.signal.aborted ||
        generation !== this.generation ||
        (showPanel && this.value.panel !== 'skills')
      )
        return;
      if (
        facts.storeId !== this.port.storeId ||
        facts.workspaceId !== session.workspaceId ||
        !facts.complete ||
        facts.nextAfterId !== null
      )
        throw Error('skill_catalogue_scope_mismatch');
      if (facts.availability === 'unavailable') {
        this.publish({
          ...(!showPanel && reportError
            ? { error: facts.reason ?? 'skill_catalogue_unavailable' }
            : {}),
          skills: {
            facts: this.value.skills?.facts ?? freezeIntent(structuredClone(facts)),
            read: 'unknown',
            error: facts.reason ?? 'skill_catalogue_unavailable',
          },
        });
        return;
      }
      this.publish({ skills: { facts: freezeIntent(structuredClone(facts)), read: 'verified' } });
      return facts;
    } catch {
      if (
        !read.signal.aborted &&
        generation === this.generation &&
        (!showPanel || this.value.panel === 'skills')
      )
        this.publish({
          ...(!showPanel && reportError ? { error: 'skill_catalogue_unavailable' } : {}),
          skills: {
            facts: this.value.skills?.facts,
            read: 'unknown',
            error: 'skill_catalogue_unavailable',
          },
        });
    } finally {
      this.reads.delete(read);
    }
    return undefined;
  }
  async restoreCallers() {
    if (!this.port.callers || this.callerRestoring || this.disposed) return;
    this.callerRestoring = true;
    try {
      const rows = await this.port.callers.list();
      if (rows.length > 128) throw Error('caller_intent_limit');
      const restored = new Map<string, TuiCallerOutcome>();
      for (const row of rows) {
        const key = callerKey(row.intent);
        if (restored.has(key)) throw Error('caller_restore_conflict');
        const known = this.value.callers.get(key);
        if (known && JSON.stringify(known.intent) !== JSON.stringify(row.intent))
          throw Error('caller_restore_conflict');
        restored.set(key, known ?? freezeIntent(structuredClone(row)));
      }
      if (!this.disposed) this.publish({ callers: restored, callerUnavailable: undefined });
    } catch (error) {
      if (!this.disposed)
        this.publish({
          callerUnavailable: error instanceof Error ? error.message : 'caller_journal_unavailable',
        });
    } finally {
      this.callerRestoring = false;
    }
  }
  private pendingCaller() {
    return [...this.value.callers.values()].find(
      (row) =>
        row.intent.scope.storeId === this.port.storeId &&
        row.intent.scope.sessionId === this.value.sessionId &&
        ['submitting', 'unknown'].includes(row.phase),
    );
  }
  private async submitCaller(
    scope: TuiDraftScope,
    request: TuiCallerRequest,
    question?: Pick<Interaction, 'id' | 'revision' | 'presentationSessionId'>,
  ): Promise<Command> {
    const port = this.port.callers;
    if (!port) throw Error('caller_port_unavailable');
    let intent: TuiCallerIntent;
    try {
      intent = await port.prepare(scope, request, question);
      if (
        intent.scope.storeId !== scope.storeId ||
        intent.scope.sessionId !== scope.sessionId ||
        intent.scope.workspaceId !== scope.workspaceId ||
        JSON.stringify(intent.request) !== JSON.stringify(request)
      )
        throw Error('caller_prepare_identity_mismatch');
    } catch (error) {
      throw Object.assign(error instanceof Error ? error : Error('caller_prepare_failed'), {
        notSubmitted: true,
      });
    }
    const key = callerKey(intent);
    this.publish({
      callers: new Map(this.value.callers).set(key, { intent, phase: 'submitting' }),
    });
    const result = await port.submit(intent);
    if (JSON.stringify(result.intent) !== JSON.stringify(intent))
      throw Error('caller_submit_identity_mismatch');
    this.publish({ callers: new Map(this.value.callers).set(key, result) });
    if (!result.command) {
      if (
        request.kind === 'input.steer' &&
        result.phase === 'rejected' &&
        result.error === 'input_target_stopped'
      ) {
        this.recordInputRejection(request.commandId, scope.sessionId, result.error);
        if (!this.disposed && this.value.sessionId === scope.sessionId) await this.refresh();
        throw Object.assign(Error(result.error), { notSubmitted: true });
      }
      throw Error('caller_outcome_unknown');
    }
    return result.command;
  }
  async lookupCaller(key?: string): Promise<boolean> {
    const original = key ? this.value.callers.get(key) : this.pendingCaller();
    if (!original || !this.port.callers || this.disposed) return false;
    this.callerRead?.abort();
    const read = this.reading();
    this.callerRead = read;
    this.publish({ callerReading: callerKey(original.intent) });
    try {
      const result = await this.port.callers.lookup(original.intent, read.signal);
      if (read.signal.aborted || this.disposed) return true;
      if (JSON.stringify(result.intent) !== JSON.stringify(original.intent))
        throw Error('caller_lookup_identity_mismatch');
      this.publish({
        callers: new Map(this.value.callers).set(callerKey(original.intent), result),
      });
      if (result.command) this.recordRejectedInput(result.command);
      const pending = this.unknownIntents.get(original.intent.request.commandId);
      if (pending && result.command && ['accepted', 'applied', 'rejected'].includes(result.phase)) {
        this.unknownIntents.delete(pending.commandId);
        this.publish({
          ...(result.phase === 'rejected' &&
          this.value.startSubmission?.commandId === pending.commandId
            ? { startSubmission: undefined }
            : {}),
          intent: { ...pending, phase: result.phase },
        });
        this.settleDraft(pending.commandId);
      }
      if (original.intent.request.kind === 'execution.cancel') {
        const intent = this.value.jobStops.get(original.intent.request.commandId);
        if (intent)
          this.publish({
            jobStops: new Map(this.value.jobStops).set(original.intent.request.commandId, {
              ...intent,
              phase: result.phase === 'accepted' ? 'unknown' : result.phase,
            }),
          });
      }
    } catch {
    } finally {
      this.reads.delete(read);
      if (this.callerRead === read) this.publish({ callerReading: undefined });
    }
    return true;
  }
  cancelCallerRead() {
    this.callerRead?.abort();
    this.publish({ callerReading: undefined });
  }
  async clearCaller(key: string) {
    const original = this.value.callers.get(key);
    if (!original || !this.port.callers || !['applied', 'rejected'].includes(original.phase))
      return;
    try {
      await this.port.callers.clear(original.intent);
      const callers = new Map(this.value.callers);
      callers.delete(key);
      this.publish({ callers });
    } catch (error) {
      this.publish({ error: error instanceof Error ? error.message : 'caller_clear_unavailable' });
    }
  }
  async openRecovery() {
    if ((!this.port.recovery && !this.port.callers) || !this.value.snapshot || this.disposed) {
      this.publish({ error: 'recovery_unavailable' });
      return;
    }
    await this.restoreCallers();
    this.recoveryRestoring = true;
    this.recoveryRestoreFailed = false;
    this.publish({ panel: 'recovery', error: undefined });
    try {
      const restored = ((await this.port.recovery?.restore?.()) ?? []).map((saved) => {
        if (saved.status !== 'outcome_unknown') throw Error('recovery_restore_invalid');
        return { intent: parseTuiRecoveryIntent(saved.intent), status: 'outcome_unknown' as const };
      });
      if (restored.length > 128) throw Error('recovery_intent_limit');
      if (
        new Set([
          ...this.recoveryIntents.keys(),
          ...restored.map((saved) => saved.intent.request.commandId),
        ]).size > 128
      )
        throw Error('recovery_intent_limit');
      for (const saved of restored) {
        if (saved.status !== 'outcome_unknown') throw Error('recovery_restore_invalid');
        const original = this.recoveryIntents.get(saved.intent.request.commandId);
        if (original && JSON.stringify(original.intent) !== JSON.stringify(saved.intent))
          throw Error('recovery_restore_conflict');
        if (!original)
          this.recoveryIntents.set(
            saved.intent.request.commandId,
            freezeIntent(structuredClone(saved)),
          );
      }
      const first = [...this.recoveryIntents.values()].find((entry) =>
        ['submitting', 'accepted', 'outcome_unknown'].includes(entry.status),
      );
      if (first) this.publish({ recovery: first });
    } catch (error) {
      this.recoveryRestoreFailed = true;
      this.publish({
        error: error instanceof Error ? error.message : 'recovery_journal_unavailable',
      });
    } finally {
      this.recoveryRestoring = false;
    }
  }
  async submitRecovery(kind: 'run' | 'report' | 'interrupt', targetId: string) {
    const port = this.port.recovery,
      snapshot = this.value.snapshot;
    if (
      !port ||
      !snapshot ||
      this.disposed ||
      this.recoveryRestoring ||
      this.recoveryRestoreFailed ||
      this.value.panel !== 'recovery' ||
      this.value.stale ||
      this.value.snapshotStale ||
      snapshot.view.session.rootSessionId !== snapshot.view.session.id ||
      snapshot.view.session.parentSessionId !== null ||
      (kind === 'interrupt' ? targetId !== 'confirm' : !/^[A-Za-z0-9_-]{1,128}$/.test(targetId))
    ) {
      this.publish({ error: 'recovery_scope_unavailable' });
      return;
    }
    if (this.recoveryRead && !this.recoveryRead.signal.aborted) return;
    if (
      [...this.recoveryIntents.values()].some(
        (entry) =>
          entry.intent.sessionId === snapshot.view.session.id &&
          ['submitting', 'accepted', 'outcome_unknown'].includes(entry.status),
      )
    ) {
      this.publish({ error: 'recovery_intent_pending' });
      return;
    }
    if (this.recoveryIntents.size >= 128) {
      this.publish({ error: 'recovery_intent_limit' });
      return;
    }
    const sessionId = snapshot.view.session.id,
      commandId = this.port.nextCommandId();
    const generation = this.generation;
    const read = this.reading();
    this.recoveryRead = read;
    let modelSelection: Awaited<ReturnType<TuiController['readCheckpointModel']>>;
    try {
      modelSelection =
        kind === 'run'
          ? await this.readCheckpointModel(snapshot.view.session.workspaceId, read.signal)
          : undefined;
    } catch (error) {
      this.reads.delete(read);
      if (this.recoveryRead === read) this.recoveryRead = undefined;
      if (!read.signal.aborted && generation === this.generation)
        this.publish({
          error: error instanceof Error ? error.message : 'model_settings_unavailable',
        });
      return;
    }
    if (read.signal.aborted || generation !== this.generation || this.value.panel !== 'recovery') {
      this.reads.delete(read);
      if (this.recoveryRead === read) this.recoveryRead = undefined;
      return;
    }
    const intent: TuiRecoveryIntent = freezeIntent(
      kind === 'interrupt'
        ? {
            kind,
            sessionId,
            request: {
              kind: 'session.recover',
              expectedStoreId: this.port.storeId,
              commandId,
              decision: 'interrupt',
            },
          }
        : kind === 'run'
          ? {
              kind,
              sessionId,
              request: {
                kind: 'run.resume',
                expectedStoreId: this.port.storeId,
                commandId,
                runId: targetId,
                ...(modelSelection ? { modelSelection } : {}),
              },
            }
          : {
              kind,
              sessionId,
              reportCommandId: targetId,
              request: { expectedStoreId: this.port.storeId, commandId },
            },
    );
    const pending: TuiRecoveryOutcome = { intent, status: 'submitting' };
    this.recoveryIntents.set(commandId, pending);
    this.publish({ recovery: pending, error: undefined });
    try {
      this.saveRecovery(intent, await port.submit(intent, read.signal));
    } catch {
      this.saveRecovery(intent, { intent, status: 'outcome_unknown' });
    } finally {
      this.reads.delete(read);
      if (this.recoveryRead === read) this.recoveryRead = undefined;
    }
  }
  private saveRecovery(intent: TuiRecoveryIntent, result: TuiRecoveryOutcome) {
    let safe: TuiRecoveryOutcome = { intent, status: 'outcome_unknown' };
    try {
      if (JSON.stringify(result.intent) !== JSON.stringify(intent))
        throw Error('recovery_scope_mismatch');
      if (result.status === 'failed' || result.status === 'outcome_unknown')
        safe = { ...result, intent };
      else {
        const command = result.command;
        if (
          !command ||
          command.id !== intent.request.commandId ||
          command.sessionId !== intent.sessionId ||
          command.originStoreId !== intent.request.expectedStoreId
        )
          throw Error('recovery_scope_mismatch');
        if (intent.kind === 'interrupt') {
          const checked = decodeSessionRecoveryCommand(command);
          if (
            result.status !== 'interrupted' ||
            checked.receipt.sessionId !== intent.sessionId ||
            checked.receipt.storeId !== intent.request.expectedStoreId
          )
            throw Error('recovery_scope_mismatch');
        } else if (intent.kind === 'run') {
          const checked = decodeRunResumeCommand(command);
          if (checked.status === 'accepted') {
            if (result.status !== 'accepted' || result.run) throw Error('recovery_scope_mismatch');
          } else if (
            result.status !== 'resumed' ||
            checked.receipt.runId !== intent.request.runId ||
            result.run?.id !== intent.request.runId ||
            result.run.originCommandId !== checked.receipt.originalCommandId
          )
            throw Error('recovery_scope_mismatch');
        } else {
          const checked = decodeJobReportResumeCommand(command);
          if (checked.receipt.reportCommandId !== intent.reportCommandId)
            throw Error('recovery_scope_mismatch');
          if (checked.receipt.outcome === 'report_suppressed') {
            if (result.status !== 'suppressed' || result.run)
              throw Error('recovery_scope_mismatch');
          } else if (checked.receipt.outcome === 'report_deferred') {
            if (result.status !== 'deferred' || result.run) throw Error('recovery_scope_mismatch');
          } else if (
            result.status !== 'resumed' ||
            result.run?.id !== checked.receipt.runId ||
            result.run.originCommandId !== intent.reportCommandId
          )
            throw Error('recovery_scope_mismatch');
        }
        if (
          result.run &&
          (result.run.sessionId !== intent.sessionId ||
            result.run.originStoreId !== intent.request.expectedStoreId)
        )
          throw Error('recovery_scope_mismatch');
        safe = { ...result, intent };
      }
    } catch {
      /* Preserve the original identity and keep the unverified receipt unknown. */
    }
    this.recoveryIntents.set(intent.request.commandId, safe);
    this.publish({ recovery: safe });
  }
  async lookupRecovery(commandId?: string) {
    const saved = commandId
      ? this.recoveryIntents.get(commandId)
      : ([...this.recoveryIntents.values()].find((entry) =>
          ['submitting', 'accepted', 'outcome_unknown'].includes(entry.status),
        ) ?? this.value.recovery);
    if (!saved || !this.port.recovery || (this.recoveryRead && !this.recoveryRead.signal.aborted))
      return;
    const read = this.reading();
    this.recoveryRead = read;
    try {
      const result = await this.port.recovery.lookup(saved.intent, read.signal);
      if (!read.signal.aborted) this.saveRecovery(saved.intent, result);
    } catch {
      if (!read.signal.aborted)
        this.saveRecovery(saved.intent, { intent: saved.intent, status: 'outcome_unknown' });
    } finally {
      this.reads.delete(read);
      if (this.recoveryRead === read) this.recoveryRead = undefined;
    }
  }
  cancelRecoveryRead() {
    this.recoveryRead?.abort();
  }
  private pendingRecovery(anySession = false) {
    return [...this.recoveryIntents.values()].some(
      (entry) =>
        (anySession || entry.intent.sessionId === this.value.sessionId) &&
        ['submitting', 'accepted', 'outcome_unknown'].includes(entry.status),
    );
  }
  async openStatus() {
    const port = this.port.status,
      session = this.value.snapshot?.view.session;
    if (!port || !session || this.disposed) {
      this.publish({ error: 'host_status_unavailable' });
      return;
    }
    this.statusRead?.abort();
    const read = this.reading(),
      generation = this.generation;
    this.statusRead = read;
    this.publish({
      panel: 'status',
      status: { facts: this.value.status?.facts, connection: 'checking' },
      error: undefined,
    });
    try {
      const facts = await port.read(session.id, session.workspaceId, read.signal);
      if (read.signal.aborted || generation !== this.generation || this.value.panel !== 'status')
        return;
      if (
        facts.identity.storeId !== this.port.storeId ||
        facts.scope.sessionId !== session.id ||
        facts.scope.workspaceId !== session.workspaceId
      )
        throw Error('host_status_scope_mismatch');
      this.publish({
        status: { facts: freezeIntent(structuredClone(facts)), connection: 'verified' },
      });
    } catch {
      if (!read.signal.aborted && generation === this.generation && this.value.panel === 'status')
        this.publish({
          status: {
            facts: this.value.status?.facts,
            connection: 'unknown',
            error: 'host_status_unavailable',
          },
        });
    } finally {
      this.reads.delete(read);
    }
  }
  async readContext(panel: 'context' | 'rewind' = 'context') {
    const snapshot = this.value.snapshot,
      port = this.port.management;
    if (!snapshot || !port || this.value.snapshotStale || this.disposed) {
      this.publish({ error: 'management_unavailable' });
      return;
    }
    this.contextRead?.abort();
    const generation = this.generation,
      read = this.reading(),
      session = snapshot.view.session;
    this.contextRead = read;
    this.publish({ panel, context: undefined, error: undefined });
    try {
      const page = await port.readContext(session.id, session.contextSelectionId, read.signal);
      if (read.signal.aborted || generation !== this.generation) return;
      if (
        page.selection.sessionId !== session.id ||
        page.selection.id !== session.contextSelectionId
      )
        throw new Error('context_identity_mismatch');
      this.publish({ context: page });
    } catch (error) {
      if (!read.signal.aborted && generation === this.generation)
        this.publish({ error: error instanceof Error ? error.message : 'context_read_failed' });
    } finally {
      this.reads.delete(read);
    }
  }
  async manage(intent: TuiManagementIntent) {
    if (this.disposed || !this.port.management) return;
    const saved = freezeIntent(structuredClone(intent)),
      prior = this.managementIntents.get(saved.request.commandId);
    if (prior) {
      if (JSON.stringify(prior.intent) !== JSON.stringify(saved)) {
        this.publish({ error: 'command_conflict' });
        return;
      }
      await this.lookupManagement(saved.request.commandId);
      return;
    }
    const snapshot = this.value.snapshot;
    if (
      !snapshot ||
      this.value.stale ||
      snapshot.view.session.id !== saved.sessionId ||
      saved.request.expectedStoreId !== this.port.storeId ||
      snapshot.view.session.parentSessionId !== null ||
      snapshot.view.session.rootSessionId !== saved.sessionId
    ) {
      this.publish({ error: 'management_scope_unavailable' });
      return;
    }
    await this.performManagement(saved, this.generation);
  }
  /** A Command/maintenance Run terminal cannot regress to a lost reply of the same original. */
  private saveManagement(result: TuiManagementOutcome) {
    const id = result.intent.request.commandId,
      prior = this.managementIntents.get(id),
      saved =
        prior && ['applied', 'failed', 'delete_requested'].includes(prior.status)
          ? prior
          : freezeIntent(structuredClone(result));
    this.managementIntents.set(id, saved);
    return saved;
  }
  private publishManagement(result: TuiManagementOutcome) {
    const saved = this.saveManagement(result),
      requests = this.value.managementRequests;
    this.publish({
      management: saved,
      ...(requests
        ? { managementRequests: { ...requests, saved: [...this.managementIntents.values()] } }
        : {}),
    });
  }
  openManagementRequests(commandId?: string) {
    if (!this.port.management || this.disposed) return;
    this.contextRead?.abort();
    this.managementRead?.abort();
    const saved = [...this.managementIntents.values()],
      selected =
        saved.find((row) => row.intent.request.commandId === commandId) ??
        saved.find((row) => ['outcome_unknown', 'accepted', 'queued'].includes(row.status)) ??
        saved[0];
    this.publish({
      panel: 'management_requests',
      managementRequests: {
        saved,
        selectedId: selected?.intent.request.commandId,
        phase: 'ready',
      },
    });
  }
  selectManagementRequest(commandId: string) {
    const requests = this.value.managementRequests;
    if (
      this.disposed ||
      this.value.panel !== 'management_requests' ||
      !requests ||
      !this.managementIntents.has(commandId) ||
      requests.selectedId === commandId
    )
      return;
    this.managementRead?.abort();
    this.publish({
      managementRequests: { ...requests, selectedId: commandId, phase: 'ready', error: undefined },
    });
  }
  cancelManagementRead() {
    this.managementRead?.abort();
    const requests = this.value.managementRequests;
    if (this.value.panel === 'management_requests' && requests?.phase === 'reading')
      this.publish({ managementRequests: { ...requests, phase: 'cancelled', error: undefined } });
  }
  /** Viewing an original result never selects/forks/deletes a Session or cancels work. */
  async lookupManagementRequest() {
    const requests = this.value.managementRequests,
      port = this.port.management,
      saved = requests?.selectedId && this.managementIntents.get(requests.selectedId);
    if (!saved || !port || this.disposed || this.value.panel !== 'management_requests') return;
    this.managementRead?.abort();
    const read = this.reading(),
      generation = this.generation,
      commandId = saved.intent.request.commandId;
    this.managementRead = read;
    const current = () =>
      !this.disposed &&
      !read.signal.aborted &&
      this.managementRead === read &&
      generation === this.generation &&
      this.value.panel === 'management_requests' &&
      this.value.managementRequests?.selectedId === commandId;
    this.publish({ managementRequests: { ...requests!, phase: 'reading', error: undefined } });
    try {
      const outcome = await port.lookup(structuredClone(saved.intent), read.signal);
      if (!current()) return;
      if (JSON.stringify(outcome.intent) !== JSON.stringify(saved.intent))
        throw new Error('management_identity_mismatch');
      const result = this.saveManagement(outcome);
      this.publish({
        management: result,
        managementRequests: {
          saved: [...this.managementIntents.values()],
          selectedId: commandId,
          phase: outcome.status === 'outcome_unknown' ? 'unknown' : 'ready',
        },
      });
    } catch (error) {
      if (current())
        this.publish({
          managementRequests: {
            ...this.value.managementRequests!,
            phase: 'ready',
            error: error instanceof Error ? error.message : 'management_query_failed',
          },
        });
    } finally {
      this.reads.delete(read);
    }
  }
  private async performManagement(saved: TuiManagementIntent, generation: number) {
    if (this.managementIntents.size >= 128) {
      this.publish({ error: 'management_intent_limit' });
      return;
    }
    const pending: TuiManagementOutcome = { intent: saved, status: 'outcome_unknown' };
    this.publishManagement(pending);
    let result: TuiManagementOutcome;
    try {
      result = await this.port.management!.manage(saved);
    } catch {
      result = pending;
    }
    if (JSON.stringify(result.intent) !== JSON.stringify(saved)) result = pending;
    this.publishManagement(result);
    await this.finishSessionDeletion(result, generation);
    if (
      !this.disposed &&
      generation === this.generation &&
      this.value.sessionId === saved.sessionId &&
      result.status === 'applied'
    ) {
      if (saved.kind === 'session.fork') {
        await this.list();
        if (generation === this.generation && this.value.sessionId === saved.sessionId)
          await this.select(saved.request.newSessionId);
      } else await this.select(saved.sessionId);
    }
  }
  private async finishSessionDeletion(result: TuiManagementOutcome, generation: number) {
    const saved = result.intent;
    if (
      this.disposed ||
      saved.kind !== 'session.delete' ||
      result.status !== 'delete_requested' ||
      this.handledDeletions.has(saved.request.commandId)
    )
      return;
    this.handledDeletions.add(saved.request.commandId);
    if (generation === this.generation && this.value.sessionId === saved.sessionId) {
      try {
        const id = await this.port.management!.newSession();
        if (
          !this.disposed &&
          generation === this.generation &&
          this.value.sessionId === saved.sessionId
        )
          await this.select(id);
      } catch {
        this.publish({ error: 'session_creation_unknown' });
      }
    }
    await this.list();
  }
  async lookupManagement(commandId?: string, automatic = false) {
    const saved = commandId ? this.managementIntents.get(commandId) : this.value.management;
    if (!saved || !this.port.management || this.disposed) return;
    const generation = this.generation;
    const read = automatic ? this.reading() : undefined;
    if (read) this.managementRead = read;
    let result: TuiManagementOutcome;
    try {
      result = await this.port.management.lookup(structuredClone(saved.intent), read?.signal);
    } catch {
      return;
    } finally {
      if (read) this.reads.delete(read);
    }
    if (
      read?.signal.aborted ||
      this.disposed ||
      (automatic &&
        (generation !== this.generation ||
          this.value.sessionId !== saved.intent.sessionId ||
          this.value.panel))
    )
      return;
    if (JSON.stringify(result.intent) !== JSON.stringify(saved.intent)) return;
    this.publishManagement(result);
    if (!automatic) await this.finishSessionDeletion(result, generation);
    if (
      !automatic &&
      generation === this.generation &&
      this.value.sessionId === saved.intent.sessionId &&
      result.status === 'applied'
    )
      await this.select(saved.intent.sessionId);
  }
  closeSessionDeletion() {
    this.sessionDeletionRead?.abort();
    this.publish({ sessionDeletion: undefined });
  }
  async requestSessionDeletion(sessionId: string) {
    this.closeSessionDeletion();
    const source = this.value.snapshot?.view.session,
      selected = this.value.sessions.find((item) => item.id === sessionId),
      reader = this.port.management?.readSessionControl;
    if (
      this.disposed ||
      !reader ||
      !source ||
      !selected ||
      this.value.stale ||
      source.parentSessionId !== null ||
      source.rootSessionId !== source.id
    ) {
      this.publish({ error: 'management_scope_unavailable' });
      return;
    }
    const prior = [...this.managementIntents.values()].find(
      (entry) =>
        entry.intent.kind === 'session.delete' &&
        entry.intent.sessionId === sessionId &&
        ['outcome_unknown', 'accepted', 'queued'].includes(entry.status),
    );
    const target: TuiSessionDeletion = {
      sessionId,
      title: selected.title,
      sourceSessionId: source.id,
      workspaceId: source.workspaceId,
      phase: prior ? 'outcome_unknown' : 'reading',
      ...(prior
        ? { intent: prior.intent as Extract<TuiManagementIntent, { kind: 'session.delete' }> }
        : {}),
    };
    this.publish({ sessionDeletion: target, error: undefined });
    if (prior) return;
    const read = this.reading(),
      generation = this.generation;
    this.sessionDeletionRead = read;
    try {
      const control = await reader(sessionId, read.signal);
      if (read.signal.aborted || generation !== this.generation) return;
      const session = control.session;
      if (
        control.storeId !== this.port.storeId ||
        session.id !== sessionId ||
        session.workspaceId !== target.workspaceId ||
        session.rootSessionId !== sessionId ||
        session.parentSessionId !== null ||
        session.deletedAt !== null
      )
        throw Error('management_scope_unavailable');
      this.publish({
        sessionDeletion: freezeIntent({ ...target, title: session.title, session, phase: 'ready' }),
      });
    } catch (error) {
      if (!read.signal.aborted && generation === this.generation)
        this.publish({
          sessionDeletion: {
            ...target,
            phase: 'failed',
            error: error instanceof Error ? error.message : 'session_control_unavailable',
          },
        });
    } finally {
      this.reads.delete(read);
    }
  }
  async confirmSessionDeletion() {
    const target = this.value.sessionDeletion,
      source = this.value.snapshot?.view.session;
    if (
      this.disposed ||
      target?.phase !== 'ready' ||
      !target.session ||
      !this.port.management ||
      this.value.stale ||
      source?.id !== target.sourceSessionId ||
      source.workspaceId !== target.workspaceId
    )
      return;
    if (this.managementIntents.size >= 128) {
      this.publish({
        sessionDeletion: { ...target, phase: 'failed', error: 'management_intent_limit' },
      });
      return;
    }
    const intent = freezeIntent({
      kind: 'session.delete' as const,
      sessionId: target.sessionId,
      request: {
        expectedStoreId: this.port.storeId,
        commandId: this.port.nextCommandId(),
        ifRevision: target.session.controlRevision,
      },
    });
    this.publish({ sessionDeletion: { ...target, phase: 'submitting', intent } });
    await this.performManagement(intent, this.generation);
    this.updateSessionDeletion(intent);
  }
  private updateSessionDeletion(intent: Extract<TuiManagementIntent, { kind: 'session.delete' }>) {
    const target = this.value.sessionDeletion,
      result = this.managementIntents.get(intent.request.commandId);
    if (target?.intent?.request.commandId !== intent.request.commandId || !result) return;
    this.publish({
      sessionDeletion: {
        ...target,
        phase:
          result.status === 'delete_requested'
            ? 'delete_requested'
            : result.status === 'failed'
              ? 'failed'
              : 'outcome_unknown',
      },
    });
  }
  async lookupSessionDeletion() {
    const intent = this.value.sessionDeletion?.intent;
    if (!intent || this.value.sessionDeletion?.phase !== 'outcome_unknown') return;
    await this.lookupManagement(intent.request.commandId);
    this.updateSessionDeletion(intent);
  }
  async rewindBoundary(boundary: { messageId: string; seq: string } | null) {
    const snapshot = this.value.snapshot,
      context = this.value.context;
    if (
      !snapshot ||
      !context ||
      snapshot.view.runs.some((r) => r.isActive) ||
      context.selection.id !== snapshot.view.session.contextSelectionId
    ) {
      this.publish({ error: 'rewind_requires_idle_current_selection' });
      return;
    }
    if (
      boundary &&
      !context.messages.some((m) => m.id === boundary.messageId && m.seq === boundary.seq)
    ) {
      this.publish({ error: 'boundary_unavailable' });
      return;
    }
    await this.manage({
      kind: 'session.fork',
      sessionId: snapshot.view.session.id,
      request: {
        expectedStoreId: this.port.storeId,
        commandId: this.port.nextCommandId(),
        expectedContextSelectionId: context.selection.id,
        boundary,
        newSessionId: this.port.nextCommandId(),
        title: 'Restored conversation',
      },
    });
  }
  async includeExecution(executionId: string) {
    const snapshot = this.value.snapshot;
    if (!snapshot || this.value.stale) return;
    const execution = snapshot.view.executions.find((e) => e.id === executionId),
      run = snapshot.view.runs.find((r) => r.isActive);
    if (
      !execution ||
      snapshot.storeId !== this.port.storeId ||
      snapshot.view.storeId !== this.port.storeId ||
      snapshot.view.session.id !== this.value.sessionId ||
      // Current admission and the restored result's original Store are separate identities.
      !execution.originStoreId ||
      execution.sessionId !== snapshot.view.session.id ||
      !execution.resultRevision ||
      !['succeeded', 'failed', 'cancelled', 'outcome_unknown'].includes(execution.status) ||
      (run && !['running', 'waiting_execution', 'waiting_interaction'].includes(run.status))
    ) {
      this.publish({ error: 'result_identity_unavailable' });
      return;
    }
    await this.manage({
      kind: 'result.include',
      sessionId: snapshot.view.session.id,
      executionId,
      request: {
        expectedStoreId: this.port.storeId,
        commandId: this.port.nextCommandId(),
        expectedContextSelectionId: snapshot.view.session.contextSelectionId,
        resultRevision: execution.resultRevision,
        ...(run ? { targetRunId: run.id } : {}),
      },
    });
  }
  private async restoreMcp(): Promise<boolean> {
    if (!this.port.mcp?.list) return true;
    try {
      const rows = await this.port.mcp.list();
      if (rows.length > 128) throw Error('mcp_intent_limit');
      const restored = new Map<string, TuiMcpOutcome>();
      for (const row of rows) {
        const key = row.intent.request.commandId;
        if (restored.has(key)) throw Error('mcp_restore_conflict');
        const known = this.mcpIntents.get(key);
        if (known && JSON.stringify(known.intent) !== JSON.stringify(row.intent))
          throw Error('mcp_restore_conflict');
        restored.set(key, known ?? freezeIntent(structuredClone(row)));
      }
      if (this.disposed) return false;
      this.mcpIntents = restored;
      this.publish({ mcpSaved: [...restored.values()], mcpUnavailable: undefined });
      return true;
    } catch (error) {
      if (!this.disposed)
        this.publish({
          mcpUnavailable:
            error instanceof Error ? error.message : 'mcp_selection_journal_unavailable',
        });
      return false;
    }
  }
  selectMcpOriginal(commandId: string) {
    const outcome = this.mcpIntents.get(commandId);
    if (outcome && outcome.intent.sessionId === this.value.sessionId && this.value.panel === 'mcp')
      this.publish({ mcpOutcome: outcome });
  }
  private async readMcpTools(
    pending: TuiMcpToolsState,
    work: (signal: AbortSignal) => Promise<TuiMcpToolsState>,
  ) {
    const session = this.value.snapshot?.view.session;
    if (!session || this.value.panel !== 'mcp' || this.disposed) return;
    this.mcpToolsRead?.abort();
    const read = this.reading(),
      generation = this.generation;
    this.mcpToolsRead = read;
    const current = () =>
      !read.signal.aborted &&
      !this.disposed &&
      this.mcpToolsRead === read &&
      this.generation === generation &&
      this.value.panel === 'mcp' &&
      this.value.sessionId === session.id &&
      this.value.snapshot?.view.session.workspaceId === session.workspaceId;
    this.publish({ mcpTools: { ...pending, phase: 'reading', error: undefined } });
    try {
      const result = await work(read.signal);
      if (current()) this.publish({ mcpTools: freezeIntent(structuredClone(result)) });
    } catch (error) {
      if (current())
        this.publish({
          mcpTools: {
            ...pending,
            phase: 'failed',
            error: error instanceof Error ? error.message : 'mcp_tools_unavailable',
          },
        });
    } finally {
      this.reads.delete(read);
    }
  }
  private async restoreMcpConnections(): Promise<boolean> {
    const port = this.port.mcp?.connection;
    if (!port) return false;
    try {
      const rows = await port.list();
      if (rows.length > 128) throw Error('mcp_connection_intent_limit');
      const restored = new Map(this.mcpConnectionIntents);
      const seen = new Set<string>();
      for (const row of rows) {
        const id = row.intent.request.commandId;
        if (seen.has(id)) throw Error('mcp_connection_restore_conflict');
        seen.add(id);
        const known = restored.get(id);
        if (known && JSON.stringify(known.intent) !== JSON.stringify(row.intent))
          throw Error('mcp_connection_restore_conflict');
        restored.set(
          id,
          known ??
            freezeIntent(
              this.port.mcp?.reconnection
                ? { intent: structuredClone(row.intent), phase: 'outcome_unknown' as const }
                : structuredClone(row),
            ),
        );
      }
      if (restored.size > 128) throw Error('mcp_connection_intent_limit');
      if (this.disposed) return false;
      this.mcpConnectionIntents = restored;
      this.publish({ mcpConnections: [...restored.values()], mcpConnectionUnavailable: undefined });
      return true;
    } catch (error) {
      if (!this.disposed)
        this.publish({
          mcpConnectionUnavailable:
            error instanceof Error ? error.message : 'mcp_connection_journal_unavailable',
        });
      return false;
    }
  }
  selectMcpConnection(commandId: string) {
    const outcome = this.mcpConnectionIntents.get(commandId);
    if (
      outcome &&
      outcome.intent.sessionId === this.value.sessionId &&
      this.value.panel === 'mcp'
    ) {
      this.mcpConnectionRead?.abort();
      this.publish({ mcpConnection: outcome, mcpConnectionReading: false });
    }
  }
  async requestMcpConnection(serverId: string, observed = this.value.mcp?.facts) {
    const session = this.value.snapshot?.view.session,
      port = this.port.mcp?.connection;
    if (
      !session ||
      !port ||
      this.disposed ||
      this.mcpConnectionBusy ||
      this.mcpReconnectionBusy ||
      this.value.stale ||
      this.value.panel !== 'mcp' ||
      this.value.mcp?.read !== 'ready' ||
      !observed ||
      observed !== this.value.mcp.facts ||
      observed.storeId !== this.port.storeId ||
      observed.sessionId !== session.id ||
      observed.workspaceId !== session.workspaceId
    )
      return;
    if (
      !(await this.restoreMcpConnections()) ||
      (this.port.mcp?.reconnection && !(await this.restoreMcpReconnections())) ||
      this.disposed ||
      this.mcpConnectionBusy ||
      this.mcpReconnectionBusy ||
      this.value.snapshot?.view.session.id !== session.id ||
      this.value.snapshot?.view.session.workspaceId !== session.workspaceId ||
      this.value.panel !== 'mcp' ||
      observed !== this.value.mcp?.facts ||
      this.value.mcp.read !== 'ready'
    )
      return;
    const server = observed.items.find((row) => row.id === serverId);
    if (!server?.admitted || !server.selected || !server.available) {
      this.publish({ error: 'mcp_connection_unavailable' });
      return;
    }
    if (
      [...this.mcpConnectionIntents.values(), ...this.mcpReconnectionIntents.values()].some(
        (row) =>
          row.intent.request.expectedStoreId === this.port.storeId &&
          row.intent.sessionId === session.id &&
          row.intent.request.input.serverId === serverId &&
          ['pending', 'outcome_unknown'].includes(row.phase),
      )
    ) {
      this.publish({ error: 'mcp_original_connection_required' });
      return;
    }
    if (this.mcpConnectionIntents.size >= 128) {
      this.publish({ error: 'mcp_connection_intent_limit' });
      return;
    }
    const generation = this.generation;
    const intent: TuiMcpConnectionIntent = freezeIntent({
      sessionId: session.id,
      workspaceId: session.workspaceId,
      workspaceIdentity: observed.workspaceIdentity,
      request: {
        expectedStoreId: this.port.storeId,
        commandId: this.port.nextCommandId(),
        kind: 'extension.invoke',
        extensionId: 'builtin.mcp',
        actionId: 'mcp.connect',
        definitionVersion: '1',
        input: { serverId, key: globalThis.crypto.randomUUID() },
      },
    });
    let outcome: TuiMcpConnectionOutcome = { intent, phase: 'outcome_unknown' };
    this.mcpConnectionBusy = true;
    this.mcpConnectionRead?.abort();
    this.mcpConnectionIntents.set(intent.request.commandId, outcome);
    this.publish({
      mcpConnection: outcome,
      mcpConnections: [...this.mcpConnectionIntents.values()],
      error: undefined,
    });
    try {
      const reply = await port.submit(intent, observed);
      if (JSON.stringify(reply.intent) === JSON.stringify(intent))
        outcome = freezeIntent(structuredClone(reply));
    } catch {
    } finally {
      this.mcpConnectionBusy = false;
    }
    this.mcpConnectionIntents.set(intent.request.commandId, outcome);
    this.publish({ mcpConnections: [...this.mcpConnectionIntents.values()] });
    if (
      this.disposed ||
      generation !== this.generation ||
      this.value.panel !== 'mcp' ||
      this.value.sessionId !== session.id ||
      this.value.snapshot?.view.session.workspaceId !== session.workspaceId ||
      this.value.mcpConnection?.intent.request.commandId !== intent.request.commandId
    )
      return;
    this.publish({
      mcpConnection: outcome,
      error: outcome.phase === 'failed' ? 'mcp_connection_failed' : undefined,
    });
  }
  async lookupMcpConnection() {
    const original = this.value.mcpConnection,
      port = this.port.mcp?.connection;
    if (
      !original ||
      !port ||
      this.disposed ||
      this.value.panel !== 'mcp' ||
      this.value.sessionId !== original.intent.sessionId
    )
      return;
    this.mcpConnectionRead?.abort();
    const read = this.reading(),
      generation = this.generation,
      workspaceId = this.value.snapshot?.view.session.workspaceId;
    this.mcpConnectionRead = read;
    this.publish({ mcpConnectionReading: true });
    let outcome: TuiMcpConnectionOutcome = {
      ...original,
      phase: 'outcome_unknown',
      fact: undefined,
    };
    try {
      const reply = await port.lookup(original.intent, read.signal);
      if (!read.signal.aborted && JSON.stringify(reply.intent) === JSON.stringify(original.intent))
        outcome = freezeIntent(structuredClone(reply));
    } catch {
    } finally {
      this.reads.delete(read);
    }
    if (read.signal.aborted) return;
    this.mcpConnectionIntents.set(original.intent.request.commandId, outcome);
    this.publish({ mcpConnections: [...this.mcpConnectionIntents.values()] });
    if (
      this.disposed ||
      this.mcpConnectionRead !== read ||
      generation !== this.generation ||
      this.value.panel !== 'mcp' ||
      this.value.sessionId !== original.intent.sessionId ||
      this.value.snapshot?.view.session.workspaceId !== workspaceId ||
      this.value.mcpConnection?.intent.request.commandId !== original.intent.request.commandId
    )
      return;
    this.publish({ mcpConnection: outcome, mcpConnectionReading: false });
  }
  private async restoreMcpReconnections(): Promise<boolean> {
    const port = this.port.mcp?.reconnection;
    if (!port) return false;
    try {
      const rows = await port.list();
      if (!Array.isArray(rows) || rows.length > 128) throw Error('mcp_reconnection_intent_limit');
      const restored = new Map(this.mcpReconnectionIntents),
        seen = new Set<string>();
      for (const row of rows) {
        if (
          !row ||
          typeof row !== 'object' ||
          Object.keys(row).some((k) => !['intent', 'phase', 'command', 'fact'].includes(k)) ||
          !['pending', 'ready', 'failed', 'cancelled', 'outcome_unknown'].includes(row.phase)
        )
          throw Error('mcp_reconnection_journal_invalid');
        const intent = freezeIntent(parseReconnectionIntent(row.intent)),
          id = intent.request.commandId;
        if (seen.has(id)) throw Error('mcp_reconnection_restore_conflict');
        seen.add(id);
        const known = restored.get(id);
        if (known && !sameReconnectionValue(known.intent, intent))
          throw Error('mcp_reconnection_restore_conflict');
        // Cold phases and cached facts never admit a new force operation before explicit Check.
        restored.set(id, known ?? freezeIntent({ intent, phase: 'outcome_unknown' as const }));
      }
      if (restored.size > 128) throw Error('mcp_reconnection_intent_limit');
      if (this.disposed) return false;
      this.mcpReconnectionIntents = restored;
      this.publish({
        mcpReconnections: [...restored.values()],
        mcpReconnectionUnavailable: undefined,
      });
      return true;
    } catch (error) {
      if (!this.disposed)
        this.publish({
          mcpReconnectionUnavailable:
            error instanceof Error ? error.message : 'mcp_reconnection_journal_unavailable',
        });
      return false;
    }
  }
  async openMcpReconnections() {
    if (!this.port.mcp?.reconnection || !this.value.snapshot?.view.session || this.disposed) return;
    this.closeMcpSources();
    this.mcpToolsRead?.abort();
    this.mcpReconnectionRead?.abort();
    this.publish({
      panel: 'mcp',
      mcpTools: undefined,
      mcpReconnectionOpen: true,
      mcpReconnectionObservation: undefined,
      mcpReconnectionReading: false,
      mcpReconnectionObserving: false,
    });
    await this.restoreMcpReconnections();
  }
  closeMcpReconnections() {
    this.mcpReconnectionRead?.abort();
    this.publish({
      mcpReconnectionOpen: false,
      mcpReconnectionObservation: undefined,
      mcpReconnectionReading: false,
      mcpReconnectionObserving: false,
    });
  }
  selectMcpReconnection(commandId: string) {
    const row = this.mcpReconnectionIntents.get(commandId);
    if (
      !row ||
      row.intent.workspaceId !== this.value.snapshot?.view.session.workspaceId ||
      this.value.panel !== 'mcp' ||
      !this.value.mcpReconnectionOpen
    )
      return;
    this.mcpReconnectionRead?.abort();
    this.publish({
      mcpReconnection: row,
      mcpReconnectionObservation: undefined,
      mcpReconnectionReading: false,
      mcpReconnectionObserving: false,
    });
  }
  canReviewMcpReconnection(kind: 'connection' | 'reconnection') {
    const session = this.value.snapshot?.view.session;
    return (
      !!session &&
      !!this.port.mcp?.reconnection &&
      !this.value.stale &&
      !this.value.snapshotStale &&
      !!reconnectionCarrier(
        kind === 'connection' ? this.value.mcpConnection : this.value.mcpReconnection,
        this.port.storeId,
        session.id,
        session.workspaceId,
      )
    );
  }
  async reviewMcpReconnection(kind: 'connection' | 'reconnection') {
    const port = this.port.mcp?.reconnection,
      session = this.value.snapshot?.view.session;
    if (
      !port ||
      !session ||
      this.disposed ||
      this.value.panel !== 'mcp' ||
      !this.canReviewMcpReconnection(kind)
    )
      return;
    const outcome = kind === 'connection' ? this.value.mcpConnection : this.value.mcpReconnection;
    const carrier = reconnectionCarrier(
      outcome,
      this.port.storeId,
      session.id,
      session.workspaceId,
    );
    if (!carrier || !outcome?.fact) return;
    const fact = outcome.fact;
    this.closeMcpSources();
    this.mcpToolsRead?.abort();
    this.mcpReconnectionRead?.abort();
    const read = this.reading(),
      generation = this.generation;
    this.mcpReconnectionRead = read;
    const current = () =>
      !this.disposed &&
      !read.signal.aborted &&
      this.mcpReconnectionRead === read &&
      generation === this.generation &&
      this.value.panel === 'mcp' &&
      this.value.mcpReconnectionOpen &&
      this.value.sessionId === session.id &&
      this.value.snapshot?.view.session.workspaceId === session.workspaceId;
    this.publish({
      mcpTools: undefined,
      mcpReconnectionOpen: true,
      mcpReconnectionObservation: undefined,
      mcpReconnectionObserving: true,
      error: undefined,
    });
    try {
      const observed = await port.observe(freezeIntent(carrier), read.signal);
      if (!current()) return;
      const ref = 'newOperationRef' in fact ? fact.newOperationRef : fact.operationRef;
      const connection = 'newConnection' in fact ? fact.newConnection : fact.connection;
      if (
        !sameReconnectionValue(observed.carrier, carrier) ||
        !ref ||
        !connection ||
        observed.target.carrierExecutionId !== fact.execution.id ||
        observed.target.carrierKey !== carrier.request.input.key ||
        !sameReconnectionValue(observed.target.operationRef, ref) ||
        observed.target.connectionExecutionId !== connection.id ||
        observed.target.configDigest !== fact.ready?.configDigest ||
        observed.target.currentGeneration !== fact.currentGeneration ||
        observed.management.storeId !== this.port.storeId ||
        observed.management.sessionId !== session.id ||
        observed.management.workspaceId !== session.workspaceId ||
        observed.management.workspaceIdentity !== carrier.workspaceIdentity
      )
        throw Error('mcp_reconnection_observation_mismatch');
      if (
        observed.replacement.kind === 'source' &&
        (!observed.source ||
          observed.source.storeId !== this.port.storeId ||
          observed.source.sessionId !== session.id ||
          observed.source.workspaceId !== session.workspaceId ||
          observed.source.workspaceIdentity !== carrier.workspaceIdentity ||
          !sameReconnectionValue(observed.replacement.expectedReadSet, observed.source.readSet))
      )
        throw Error('mcp_reconnection_source_mismatch');
      const validation = [
        'ui_review_validation_0',
        'ui_review_validation_1',
        'ui_review_validation_2',
        'ui_review_validation_3',
        'ui_review_validation_4',
      ].find(
        (value) =>
          value !== carrier.request.commandId &&
          value !== observed.target.operationRef.commandId &&
          value !== observed.target.carrierKey &&
          value !== observed.target.operationRef.key.split('/')[2],
      )!;
      // Validate both full requests before showing Confirm, without consuming a Command ID.
      parseReconnectionIntent({
        ...carrier,
        targetRequest: carrier.request,
        request: {
          expectedStoreId: this.port.storeId,
          commandId: validation,
          kind: 'extension.invoke',
          extensionId: 'builtin.mcp',
          actionId: 'mcp.reconnect',
          definitionVersion: '1',
          input: {
            serverId: carrier.request.input.serverId,
            key: validation,
            target: observed.target,
            replacement: observed.replacement,
          },
        },
      });
      this.publish({
        mcpReconnectionObservation: freezeIntent(structuredClone(observed)),
        mcpReconnectionObserving: false,
      });
    } catch (error) {
      if (current())
        this.publish({
          mcpReconnectionObserving: false,
          error: error instanceof Error ? error.message : 'mcp_reconnection_observation_failed',
        });
    } finally {
      this.reads.delete(read);
    }
  }
  private currentReconnectionObservation(observed: TuiMcpReconnectionObservation) {
    const session = this.value.snapshot?.view.session;
    if (!session) return false;
    const carrier = reconnectionCarrier(
      observed.carrier.request.actionId === 'mcp.connect'
        ? this.value.mcpConnection
        : this.value.mcpReconnection,
      this.port.storeId,
      session.id,
      session.workspaceId,
    );
    return !!carrier && sameReconnectionValue(carrier, observed.carrier);
  }
  async confirmMcpReconnection(observed = this.value.mcpReconnectionObservation) {
    const port = this.port.mcp?.reconnection,
      session = this.value.snapshot?.view.session;
    if (
      !port ||
      !session ||
      !observed ||
      observed !== this.value.mcpReconnectionObservation ||
      !this.currentReconnectionObservation(observed) ||
      this.disposed ||
      this.value.stale ||
      this.value.snapshotStale ||
      this.mcpConnectionBusy ||
      this.mcpReconnectionBusy ||
      !this.value.mcpReconnectionOpen ||
      this.value.panel !== 'mcp'
    )
      return;
    if (
      !(await this.restoreMcpReconnections()) ||
      (this.port.mcp?.connection && !(await this.restoreMcpConnections())) ||
      observed !== this.value.mcpReconnectionObservation ||
      !this.currentReconnectionObservation(observed) ||
      this.disposed ||
      this.value.stale ||
      this.value.snapshotStale ||
      this.mcpReconnectionBusy ||
      this.mcpConnectionBusy ||
      this.value.sessionId !== session.id ||
      this.value.snapshot?.view.session.workspaceId !== session.workspaceId ||
      !this.value.mcpReconnectionOpen ||
      this.value.panel !== 'mcp'
    )
      return;
    if (
      [...this.mcpConnectionIntents.values(), ...this.mcpReconnectionIntents.values()].some(
        (row) =>
          row.intent.request.expectedStoreId === this.port.storeId &&
          row.intent.sessionId === session.id &&
          row.intent.request.input.serverId === observed.carrier.request.input.serverId &&
          ['pending', 'outcome_unknown'].includes(row.phase),
      )
    ) {
      this.publish({ error: 'mcp_original_connection_required' });
      return;
    }
    if (this.mcpReconnectionIntents.size >= 128) {
      this.publish({ error: 'mcp_reconnection_intent_limit' });
      return;
    }
    const intent = freezeIntent(
      parseReconnectionIntent({
        sessionId: session.id,
        workspaceId: session.workspaceId,
        workspaceIdentity: observed.carrier.workspaceIdentity,
        targetRequest: observed.carrier.request,
        request: {
          expectedStoreId: this.port.storeId,
          commandId: this.port.nextCommandId(),
          kind: 'extension.invoke',
          extensionId: 'builtin.mcp',
          actionId: 'mcp.reconnect',
          definitionVersion: '1',
          input: {
            serverId: observed.carrier.request.input.serverId,
            key: globalThis.crypto.randomUUID(),
            target: observed.target,
            replacement: observed.replacement,
          },
        },
      }),
    );
    const generation = this.generation;
    let outcome: TuiMcpReconnectionOutcome = { intent, phase: 'outcome_unknown' };
    this.mcpReconnectionBusy = true;
    this.mcpReconnectionRead?.abort();
    this.mcpReconnectionIntents.set(intent.request.commandId, outcome);
    this.publish({
      mcpReconnection: outcome,
      mcpReconnections: [...this.mcpReconnectionIntents.values()],
      mcpReconnectionObservation: undefined,
      error: undefined,
    });
    try {
      const reply = await port.submit(intent, observed);
      if (
        sameReconnectionValue(reply.intent, intent) &&
        ['pending', 'ready', 'failed', 'cancelled', 'outcome_unknown'].includes(reply.phase)
      )
        outcome = freezeIntent(structuredClone(reply));
    } catch {
    } finally {
      this.mcpReconnectionBusy = false;
    }
    this.mcpReconnectionIntents.set(intent.request.commandId, outcome);
    this.publish({ mcpReconnections: [...this.mcpReconnectionIntents.values()] });
    if (
      !this.disposed &&
      generation === this.generation &&
      this.value.panel === 'mcp' &&
      this.value.mcpReconnectionOpen &&
      this.value.sessionId === session.id &&
      this.value.snapshot?.view.session.workspaceId === session.workspaceId &&
      this.value.mcpReconnection?.intent.request.commandId === intent.request.commandId
    )
      this.publish({ mcpReconnection: outcome });
  }
  async lookupMcpReconnection() {
    const original = this.value.mcpReconnection,
      port = this.port.mcp?.reconnection,
      session = this.value.snapshot?.view.session;
    if (
      !original ||
      !port ||
      !session ||
      this.disposed ||
      this.value.panel !== 'mcp' ||
      !this.value.mcpReconnectionOpen ||
      original.intent.request.expectedStoreId !== this.port.storeId ||
      original.intent.workspaceId !== session.workspaceId
    )
      return;
    this.mcpReconnectionRead?.abort();
    const read = this.reading(),
      generation = this.generation;
    this.mcpReconnectionRead = read;
    this.publish({ mcpReconnectionReading: true, mcpReconnectionObservation: undefined });
    let outcome: TuiMcpReconnectionOutcome = { intent: original.intent, phase: 'outcome_unknown' };
    try {
      const reply = await port.lookup(original.intent, read.signal);
      if (
        !read.signal.aborted &&
        sameReconnectionValue(reply.intent, original.intent) &&
        ['pending', 'ready', 'failed', 'cancelled', 'outcome_unknown'].includes(reply.phase)
      )
        outcome = freezeIntent(structuredClone(reply));
    } catch {
    } finally {
      this.reads.delete(read);
    }
    if (read.signal.aborted) return;
    this.mcpReconnectionIntents.set(original.intent.request.commandId, outcome);
    this.publish({ mcpReconnections: [...this.mcpReconnectionIntents.values()] });
    if (
      !this.disposed &&
      this.mcpReconnectionRead === read &&
      generation === this.generation &&
      this.value.panel === 'mcp' &&
      this.value.mcpReconnectionOpen &&
      this.value.sessionId === session.id &&
      this.value.snapshot?.view.session.workspaceId === session.workspaceId &&
      this.value.mcpReconnection?.intent.request.commandId === original.intent.request.commandId
    )
      this.publish({ mcpReconnection: outcome, mcpReconnectionReading: false });
  }
  async openMcpSourceMutations() {
    const port = this.port.mcp?.sourceMutation,
      sessionId = this.value.sessionId;
    if (!port || !sessionId || this.value.panel !== 'mcp') return;
    this.closeMcpSources();
    this.closeMcpReconnections();
    this.mcpMutationFactsRead?.abort();
    const read = this.reading(),
      generation = this.generation;
    this.mcpMutationFactsRead = read;
    this.publish({
      mcpMutationOpen: true,
      mcpMutationFacts: undefined,
      mcpMutationError: undefined,
      mcpMutationFactsReading: true,
    });
    try {
      const rows = await port.list();
      if (rows.length > 128) throw Error('mcp_source_mutation_intent_limit');
      const seen = new Set<string>();
      for (const row of rows) {
        const id = row.intent.request.commandId;
        if (seen.has(id)) throw Error('mcp_source_mutation_restore_conflict');
        seen.add(id);
        const prior = this.mcpMutationIntents.get(id);
        if (prior && JSON.stringify(prior.intent) !== JSON.stringify(row.intent))
          throw Error('mcp_source_mutation_restore_conflict');
        this.mcpMutationIntents.set(id, prior ?? freezeIntent(structuredClone(row)));
      }
      if (this.mcpMutationIntents.size > 128) throw Error('mcp_source_mutation_intent_limit');
      if (!read.signal.aborted && generation === this.generation && this.value.mcpMutationOpen)
        this.publish({ mcpMutationSaved: [...this.mcpMutationIntents.values()] });
      const facts = await port.read(sessionId, read.signal);
      if (
        !read.signal.aborted &&
        generation === this.generation &&
        sessionId === this.value.sessionId &&
        this.value.mcpMutationOpen
      )
        this.publish({
          mcpMutationFacts: freezeIntent(structuredClone(facts)),
          mcpMutationFactsReading: false,
        });
    } catch {
      if (!read.signal.aborted && generation === this.generation && this.value.mcpMutationOpen)
        this.publish({
          mcpMutationError: 'Source directory unavailable',
          mcpMutationFactsReading: false,
        });
    } finally {
      this.reads.delete(read);
    }
  }
  closeMcpSourceMutations() {
    this.mcpMutationRead?.abort();
    this.mcpMutationFactsRead?.abort();
    this.publish({
      mcpMutationOpen: false,
      mcpMutationFactsReading: false,
      mcpMutationReading: false,
    });
  }
  selectMcpSourceMutation(id: string) {
    const row = this.mcpMutationIntents.get(id);
    if (row && this.value.panel === 'mcp' && this.value.mcpMutationOpen) {
      this.mcpMutationRead?.abort();
      this.publish({ mcpMutationOutcome: row, mcpMutationReading: false });
    }
  }
  async previewMcpSourceRemoval(
    serverId: string,
    scope: 'user' | 'workspace',
    observed: MutationSnapshot,
  ): Promise<TuiMcpSourceEntryPreview | undefined> {
    const port = this.port.mcp?.sourceMutation;
    if (
      !port ||
      !observed.readSet ||
      this.value.mcpMutationFacts !== observed ||
      !this.value.mcpMutationOpen
    )
      return;
    this.mcpMutationRead?.abort();
    const read = this.reading(),
      generation = this.generation;
    this.mcpMutationRead = read;
    try {
      const preview = await port.preview(
        observed.sessionId,
        { serverId, scope, expectedReadSet: observed.readSet },
        read.signal,
      );
      if (
        !read.signal.aborted &&
        generation === this.generation &&
        this.value.mcpMutationOpen &&
        this.value.mcpMutationFacts === observed
      )
        return preview;
    } catch {
      if (!read.signal.aborted && generation === this.generation)
        this.publish({ mcpMutationError: 'Source removal preview unavailable' });
    } finally {
      this.reads.delete(read);
    }
    return undefined;
  }
  async submitMcpSourceMutation(
    actionId: 'mcp.source.add' | 'mcp.source.remove',
    input: TuiMcpSourceMutationInput,
    observed: MutationSnapshot,
  ) {
    const port = this.port.mcp?.sourceMutation,
      session = this.value.snapshot?.view.session;
    if (
      !port ||
      !session ||
      this.disposed ||
      this.mcpMutationBusy ||
      this.value.stale ||
      this.value.snapshotStale ||
      !this.value.mcpMutationOpen ||
      this.value.panel !== 'mcp' ||
      this.value.mcpMutationFacts !== observed ||
      session.id !== observed.sessionId ||
      session.workspaceId !== observed.workspaceId ||
      observed.storeId !== this.port.storeId ||
      !observed.readSet
    )
      return;
    if (this.mcpMutationIntents.size >= 128) {
      this.publish({ mcpMutationError: 'Source mutation intent capacity reached' });
      return;
    }
    const intent: TuiMcpSourceMutationIntent = freezeIntent({
      sessionId: session.id,
      workspaceId: session.workspaceId,
      workspaceIdentity: observed.workspaceIdentity,
      request: {
        expectedStoreId: this.port.storeId,
        commandId: this.port.nextCommandId(),
        kind: 'extension.invoke',
        extensionId: 'builtin.mcp.sources',
        actionId,
        definitionVersion: '1',
        input,
      },
    });
    this.mcpMutationBusy = true;
    const generation = this.generation;
    let outcome: TuiMcpSourceMutationOutcome = { intent, phase: 'outcome_unknown' };
    this.mcpMutationIntents.set(intent.request.commandId, outcome);
    this.publish({
      mcpMutationOutcome: outcome,
      mcpMutationSaved: [...this.mcpMutationIntents.values()],
      mcpMutationError: undefined,
    });
    try {
      const reply = await port.submit(intent, observed);
      if (JSON.stringify(reply.intent) !== JSON.stringify(intent))
        throw Error('mcp_source_mutation_reply_mismatch');
      outcome = freezeIntent(structuredClone(reply));
    } catch {
      if (generation === this.generation && this.value.mcpMutationOpen)
        this.publish({
          mcpMutationError: 'Source mutation unavailable; check original before retry',
        });
    } finally {
      this.mcpMutationBusy = false;
    }
    this.mcpMutationIntents.set(intent.request.commandId, outcome);
    if (!this.disposed) this.publish({ mcpMutationSaved: [...this.mcpMutationIntents.values()] });
    if (
      !this.disposed &&
      generation === this.generation &&
      this.value.mcpMutationOpen &&
      this.value.mcpMutationOutcome?.intent.request.commandId === intent.request.commandId
    )
      this.publish({ mcpMutationOutcome: outcome });
  }
  async lookupMcpSourceMutation() {
    const original = this.value.mcpMutationOutcome,
      port = this.port.mcp?.sourceMutation;
    if (
      !original ||
      !port ||
      this.disposed ||
      !this.value.mcpMutationOpen ||
      this.value.panel !== 'mcp'
    )
      return;
    this.mcpMutationRead?.abort();
    const read = this.reading(),
      generation = this.generation;
    this.mcpMutationRead = read;
    this.publish({ mcpMutationReading: true });
    try {
      const reply = await port.lookup(original.intent, read.signal);
      if (JSON.stringify(reply.intent) !== JSON.stringify(original.intent))
        throw Error('mcp_source_mutation_reply_mismatch');
      if (read.signal.aborted || this.disposed) return;
      const outcome = freezeIntent(structuredClone(reply));
      this.mcpMutationIntents.set(original.intent.request.commandId, outcome);
      this.publish({ mcpMutationSaved: [...this.mcpMutationIntents.values()] });
      if (
        generation === this.generation &&
        this.value.mcpMutationOpen &&
        this.value.mcpMutationOutcome?.intent.request.commandId ===
          original.intent.request.commandId
      )
        this.publish({ mcpMutationOutcome: outcome, mcpMutationReading: false });
    } catch {
      if (
        !read.signal.aborted &&
        generation === this.generation &&
        this.value.mcpMutationOpen &&
        this.value.mcpMutationOutcome?.intent.request.commandId ===
          original.intent.request.commandId
      )
        this.publish({
          mcpMutationError: 'Original source mutation unavailable',
          mcpMutationReading: false,
        });
    } finally {
      this.reads.delete(read);
    }
  }
  private async restoreMcpSources() {
    const port = this.port.mcp?.source;
    if (!port) return false;
    try {
      const rows = await port.list();
      if (rows.length > 128) throw Error('mcp_source_intent_limit');
      const restored = new Map(this.mcpSourceIntents),
        seen = new Set<string>();
      for (const row of rows) {
        const id = row.intent.request.commandId;
        if (seen.has(id)) throw Error('mcp_source_restore_conflict');
        seen.add(id);
        const known = restored.get(id);
        if (known && JSON.stringify(known.intent) !== JSON.stringify(row.intent))
          throw Error('mcp_source_restore_conflict');
        restored.set(id, known ?? freezeIntent(structuredClone(row)));
      }
      if (restored.size > 128) throw Error('mcp_source_intent_limit');
      if (this.disposed) return false;
      this.mcpSourceIntents = restored;
      this.publish({ mcpSourceSaved: [...restored.values()], mcpSourceUnavailable: undefined });
      return true;
    } catch (error) {
      if (!this.disposed)
        this.publish({
          mcpSourceUnavailable:
            error instanceof Error ? error.message : 'mcp_source_journal_unavailable',
        });
      return false;
    }
  }
  async openMcpSources() {
    this.closeMcpReconnections();
    const session = this.value.snapshot?.view.session,
      port = this.port.mcp?.source;
    if (!session || !port || this.disposed) return;
    this.mcpAuthRead?.abort();
    this.mcpSourceRead?.abort();
    this.mcpSourceLookupRead?.abort();
    const read = this.reading(),
      generation = this.generation;
    this.mcpSourceRead = read;
    const current = () =>
      !this.disposed &&
      !read.signal.aborted &&
      this.mcpSourceRead === read &&
      generation === this.generation &&
      this.value.panel === 'mcp' &&
      this.value.mcpSourceOpen &&
      this.value.sessionId === session.id &&
      this.value.snapshot?.view.session.workspaceId === session.workspaceId;
    this.publish({
      panel: 'mcp',
      mcpSourceOpen: true,
      mcpSourceReading: false,
      mcpSource: { read: 'reading' },
      error: undefined,
    });
    try {
      await this.restoreMcpSources();
      if (!current()) return;
      this.publish({
        mcpSourceOutcome: [...this.mcpSourceIntents.values()].find(
          (row) =>
            row.intent.workspaceId === session.workspaceId &&
            row.intent.request.expectedStoreId === this.port.storeId &&
            ['pending', 'outcome_unknown'].includes(row.phase),
        ),
      });
      const facts = await port.read(session.id, read.signal);
      if (!current()) return;
      if (
        facts.storeId !== this.port.storeId ||
        facts.sessionId !== session.id ||
        facts.workspaceId !== session.workspaceId ||
        facts.items.length > 8192
      )
        throw Error('mcp_source_scope_mismatch');
      this.publish({ mcpSource: { facts: freezeIntent(structuredClone(facts)), read: 'ready' } });
    } catch (error) {
      if (current())
        this.publish({
          mcpSource: { read: 'failed' },
          error: error instanceof Error ? error.message : 'mcp_source_unavailable',
        });
    } finally {
      this.reads.delete(read);
    }
  }
  get hasMcpAuth() {
    return Boolean(this.port.mcpAuth && this.port.callers);
  }
  async openMcpAuth(serverId?: string) {
    const session = this.value.snapshot?.view.session,
      port = this.port.mcpAuth,
      observed = this.value.mcpSource?.facts;
    if (!session || !port || this.value.panel !== 'mcp' || this.disposed) return;
    if (
      serverId &&
      (!observed ||
        this.value.mcpSource?.read !== 'ready' ||
        !observed.items.some((x) => x.id === serverId && x.transport === 'http'))
    )
      return;
    this.mcpAuthView++;
    this.mcpAuthRead?.abort();
    const read = this.reading(),
      generation = this.generation;
    this.mcpAuthRead = read;
    this.publish({
      mcpAuthEntry: this.value.mcpSourceOpen ? 'source' : 'directory',
      mcpAuthOpen: true,
      mcpAuthServerId: serverId,
      mcpAuthStatus: undefined,
      mcpAuthOutcome: undefined,
      mcpAuthReading: Boolean(serverId),
      mcpAuthError: undefined,
    });
    try {
      await this.restoreCallers();
      for (const key of this.mcpAuthOutcomes.keys())
        if (!this.value.callers.has(key)) this.mcpAuthOutcomes.delete(key);
      if (!serverId || !observed) return;
      const status = await port.read(observed, serverId, read.signal);
      if (
        this.disposed ||
        read.signal.aborted ||
        this.mcpAuthRead !== read ||
        generation !== this.generation ||
        !this.value.mcpAuthOpen ||
        this.value.sessionId !== session.id ||
        this.value.snapshot?.view.session.workspaceId !== session.workspaceId
      )
        return;
      if (
        status.serverId !== serverId ||
        status.workspaceId !== session.workspaceId ||
        !['oauth', 'auto'].includes(status.policy) ||
        !['available', 'locked', 'unavailable'].includes(status.status) ||
        typeof status.credentialPresent !== 'boolean' ||
        typeof status.loginAllowed !== 'boolean'
      )
        throw Error('mcp_auth_status_invalid');
      this.publish({ mcpAuthStatus: freezeIntent(structuredClone(status)), mcpAuthReading: false });
    } catch {
      if (!read.signal.aborted && this.mcpAuthRead === read && this.value.mcpAuthOpen)
        this.publish({ mcpAuthReading: false, mcpAuthError: 'mcp_auth_status_unavailable' });
    } finally {
      this.reads.delete(read);
    }
  }
  closeMcpAuth() {
    this.mcpAuthView++;
    this.mcpAuthRead?.abort();
    this.publish({ mcpAuthOpen: false, mcpAuthReading: false, mcpAuthError: undefined });
  }
  selectMcpAuthOriginal(key: string) {
    const row = this.value.callers.get(key);
    if (!row || !mcpAuthRequest(row.intent) || !this.value.mcpAuthOpen) return;
    this.mcpAuthRead?.abort();
    this.mcpAuthView++;
    this.publish({
      mcpAuthOutcome: this.mcpAuthOutcomes.get(key) ?? {
        intent: row.intent,
        phase: 'outcome_unknown',
      },
      mcpAuthReading: false,
      mcpAuthError: undefined,
    });
  }
  async requestMcpAuth(action: TuiMcpAuthAction, observed = this.value.mcpSource?.facts) {
    const session = this.value.snapshot?.view.session,
      status = this.value.mcpAuthStatus,
      port = this.port.mcpAuth;
    if (
      this.disposed ||
      this.mcpAuthBusy ||
      !session ||
      !port ||
      !this.port.callers ||
      !this.value.mcpAuthOpen ||
      !observed ||
      observed !== this.value.mcpSource?.facts ||
      observed.sessionId !== session.id ||
      observed.workspaceId !== session.workspaceId ||
      observed.storeId !== this.port.storeId ||
      !observed.readSet ||
      !status ||
      status.serverId !== this.value.mcpAuthServerId ||
      status.status !== 'available' ||
      (action === 'mcp.auth.login' && !status.loginAllowed) ||
      !['mcp.auth.login', 'mcp.auth.refresh', 'mcp.auth.clear', 'mcp.auth.revoke'].includes(action)
    )
      return;
    this.mcpAuthBusy = true;
    const request: TuiCallerRequest = {
      expectedStoreId: this.port.storeId,
      commandId: this.port.nextCommandId(),
      kind: 'extension.invoke',
      extensionId: 'builtin.mcp.sources',
      actionId: action,
      definitionVersion: '1',
      input: JSON.parse(
        JSON.stringify({ serverId: status.serverId, expectedReadSet: observed.readSet }),
      ),
    };
    const generation = this.generation,
      view = this.mcpAuthView;
    let intent: TuiCallerIntent | undefined;
    try {
      intent = freezeIntent(await port.prepare(request, observed));
      if (
        intent.scope.storeId !== observed.storeId ||
        intent.scope.sessionId !== observed.sessionId ||
        intent.scope.workspaceId !== observed.workspaceId ||
        JSON.stringify(intent.request) !== JSON.stringify(request)
      )
        throw Error('mcp_auth_intent_invalid');
      const key = callerKey(intent);
      this.publish({
        callers: new Map(this.value.callers).set(key, { intent, phase: 'submitting' }),
      });
      const result = await port.submit(intent);
      if (JSON.stringify(result.intent) !== JSON.stringify(intent))
        throw Error('mcp_auth_intent_invalid');
      const outcome: TuiMcpAuthOutcome = {
        intent,
        phase:
          result.phase === 'accepted' || result.phase === 'applied' ? 'pending' : 'outcome_unknown',
        caller: result,
      };
      this.mcpAuthOutcomes.set(key, outcome);
      if (this.disposed) return;
      this.publish({ callers: new Map(this.value.callers).set(key, result) });
      if (
        generation === this.generation &&
        view === this.mcpAuthView &&
        this.value.mcpAuthOpen &&
        this.value.sessionId === session.id &&
        this.value.snapshot?.view.session.workspaceId === session.workspaceId
      )
        this.publish({ mcpAuthOutcome: outcome, mcpAuthError: undefined });
    } catch {
      if (intent) {
        const key = callerKey(intent),
          outcome: TuiMcpAuthOutcome = { intent, phase: 'outcome_unknown' };
        this.mcpAuthOutcomes.set(key, outcome);
        if (!this.disposed)
          this.publish({
            callers: new Map(this.value.callers).set(key, { intent, phase: 'unknown' }),
          });
      }
      if (
        !this.disposed &&
        generation === this.generation &&
        view === this.mcpAuthView &&
        this.value.mcpAuthOpen
      )
        this.publish({ mcpAuthError: 'mcp_auth_request_unavailable' });
    } finally {
      this.mcpAuthBusy = false;
    }
  }
  async lookupMcpAuth() {
    const original = this.value.mcpAuthOutcome,
      port = this.port.mcpAuth;
    if (!original || !port || !this.value.mcpAuthOpen || this.disposed) return;
    this.mcpAuthRead?.abort();
    const read = this.reading(),
      generation = this.generation,
      key = callerKey(original.intent);
    this.mcpAuthRead = read;
    this.publish({ mcpAuthReading: true, mcpAuthError: undefined });
    try {
      const outcome = await port.lookup(original.intent, read.signal);
      if (JSON.stringify(outcome.intent) !== JSON.stringify(original.intent))
        throw Error('mcp_auth_intent_invalid');
      if (!read.signal.aborted)
        this.mcpAuthOutcomes.set(key, freezeIntent(structuredClone(outcome)));
      if (
        this.disposed ||
        read.signal.aborted ||
        generation !== this.generation ||
        this.mcpAuthRead !== read ||
        !this.value.mcpAuthOpen ||
        !this.value.mcpAuthOutcome ||
        callerKey(this.value.mcpAuthOutcome.intent) !== key
      )
        return;
      let refreshedAuth: TuiMcpAuthStatus | undefined;
      const source = this.value.mcpSource?.facts;
      const authRequest = mcpAuthRequest(original.intent);
      if (
        this.value.mcpAuthEntry === 'directory' &&
        source &&
        authRequest &&
        ['completed', 'failed', 'cancelled'].includes(outcome.phase)
      ) {
        try {
          const status = await port.read(source, String(authRequest.input.serverId), read.signal);
          if (
            status.serverId === authRequest.input.serverId &&
            status.workspaceId === source.workspaceId &&
            ['available', 'locked', 'unavailable'].includes(status.status) &&
            ['oauth', 'auto'].includes(status.policy) &&
            typeof status.loginAllowed === 'boolean' &&
            typeof status.credentialPresent === 'boolean'
          )
            refreshedAuth = freezeIntent(structuredClone(status));
        } catch {
          /* A changed source invalidates this cached status; refresh requires a new original read. */
        }
        if (
          this.disposed ||
          read.signal.aborted ||
          generation !== this.generation ||
          this.mcpAuthRead !== read ||
          !this.value.mcpAuthOpen ||
          this.value.mcpSource?.facts !== source ||
          !this.value.mcpAuthOutcome ||
          callerKey(this.value.mcpAuthOutcome.intent) !== key
        )
          return;
      }
      const directoryAuth = { ...this.value.mcpDirectoryAuth };
      if (this.value.mcpAuthEntry === 'directory' && authRequest && outcome.phase !== 'pending') {
        delete directoryAuth[String(authRequest.input.serverId)];
        if (refreshedAuth) directoryAuth[refreshedAuth.serverId] = refreshedAuth;
      }
      this.publish({
        mcpAuthOutcome: outcome,
        mcpAuthReading: false,
        ...(this.value.mcpAuthEntry === 'directory' && outcome.phase !== 'pending'
          ? { mcpDirectoryAuth: Object.freeze(directoryAuth), mcpAuthStatus: refreshedAuth }
          : {}),
        ...(outcome.caller
          ? { callers: new Map(this.value.callers).set(key, outcome.caller) }
          : {}),
      });
    } catch {
      if (!read.signal.aborted && this.mcpAuthRead === read && this.value.mcpAuthOpen)
        this.publish({ mcpAuthReading: false, mcpAuthError: 'mcp_auth_original_unavailable' });
    } finally {
      this.reads.delete(read);
    }
  }
  async cancelMcpAuth() {
    const original = this.value.mcpAuthOutcome,
      e = original?.fact?.execution;
    if (
      !original ||
      !e ||
      original.phase !== 'pending' ||
      !['planned', 'dispatching', 'running'].includes(e.status) ||
      original.intent.scope.storeId !== this.port.storeId ||
      original.intent.scope.sessionId !== this.value.sessionId ||
      e.originStoreId !== original.intent.scope.storeId ||
      e.sessionId !== original.intent.scope.sessionId ||
      e.originCommandId !== original.intent.request.commandId ||
      original.fact?.phase !== 'pending' ||
      original.fact?.binding?.executionId !== e.id ||
      original.fact.binding.originalStoreId !== original.intent.scope.storeId ||
      original.fact.binding.sessionId !== original.intent.scope.sessionId ||
      original.fact.command?.subjectId !== original.intent.subjectId ||
      original.fact.command?.id !== original.intent.request.commandId ||
      original.fact.command.requestDigest !== original.intent.requestDigest ||
      !this.port.callers
    )
      return;
    try {
      await this.submitCaller(original.intent.scope, {
        expectedStoreId: this.port.storeId,
        commandId: this.port.nextCommandId(),
        kind: 'execution.cancel',
        executionId: e.id,
      });
    } catch {
      if (this.value.mcpAuthOpen) this.publish({ mcpAuthError: 'mcp_auth_cancel_unknown' });
    }
  }
  closeMcpSources() {
    this.closeMcpAuth();
    this.closeMcpSourceMutations();
    this.mcpAuthRead?.abort();
    this.mcpSourceRead?.abort();
    this.mcpSourceLookupRead?.abort();
    this.publish({ mcpSourceOpen: false, mcpSourceReading: false, mcpSourceEntry: undefined });
  }
  selectMcpSourceOriginal(commandId: string) {
    const outcome = this.mcpSourceIntents.get(commandId);
    if (
      !outcome ||
      outcome.intent.workspaceId !== this.value.snapshot?.view.session.workspaceId ||
      this.value.panel !== 'mcp' ||
      !this.value.mcpSourceOpen
    )
      return;
    this.mcpSourceLookupRead?.abort();
    this.publish({ mcpSourceOutcome: outcome, mcpSourceReading: false });
  }
  async requestMcpSourceApprovalFromDirectory(serverId: string) {
    const observed = this.value.mcpSource?.facts;
    if (
      !observed ||
      this.value.mcpSource?.read !== 'ready' ||
      this.value.panel !== 'mcp' ||
      this.value.mcpDetailServerId !== serverId ||
      !reviewableMcpSource(
        observed.items.find((row) => row.id === serverId),
        observed,
      )
    )
      return;
    this.publish({ mcpSourceOpen: true, mcpSourceEntry: 'directory' });
    await this.requestMcpSourceApproval(serverId, observed);
  }
  async requestMcpSourceApproval(serverId: string, observed = this.value.mcpSource?.facts) {
    const session = this.value.snapshot?.view.session,
      port = this.port.mcp?.source;
    const valid = () =>
      !this.disposed &&
      !this.mcpSourceBusy &&
      !this.value.stale &&
      !this.value.snapshotStale &&
      this.value.panel === 'mcp' &&
      this.value.mcpSourceOpen &&
      this.value.mcpSource?.read === 'ready' &&
      observed === this.value.mcpSource.facts &&
      this.value.snapshot?.view.session.id === session?.id &&
      this.value.snapshot?.view.session.workspaceId === session?.workspaceId;
    if (
      !session ||
      !port ||
      !observed ||
      !valid() ||
      observed.storeId !== this.port.storeId ||
      observed.sessionId !== session.id ||
      observed.workspaceId !== session.workspaceId
    )
      return;
    if (!(await this.restoreMcpSources()) || !valid()) return;
    if (
      !reviewableMcpSource(
        observed.items.find((row) => row.id === serverId),
        observed,
      ) ||
      !observed.readSet
    ) {
      this.publish({ error: 'mcp_source_approval_unavailable' });
      return;
    }
    if (
      [...this.mcpSourceIntents.values()].some(
        (row) =>
          row.intent.request.expectedStoreId === this.port.storeId &&
          row.intent.workspaceId === session.workspaceId &&
          row.intent.request.input.serverId === serverId &&
          ['pending', 'outcome_unknown'].includes(row.phase),
      )
    ) {
      this.publish({ error: 'mcp_original_source_required' });
      return;
    }
    if (this.mcpSourceIntents.size >= 128) {
      this.publish({ error: 'mcp_source_intent_limit' });
      return;
    }
    const generation = this.generation;
    const intent: TuiMcpSourceApprovalIntent = freezeIntent({
      sessionId: session.id,
      workspaceId: session.workspaceId,
      workspaceIdentity: observed.workspaceIdentity,
      request: {
        expectedStoreId: this.port.storeId,
        commandId: this.port.nextCommandId(),
        kind: 'extension.invoke',
        extensionId: 'builtin.mcp.sources',
        actionId: 'mcp.source.approve',
        definitionVersion: '1',
        input: { serverId, expectedReadSet: observed.readSet },
      },
    });
    let outcome: TuiMcpSourceApprovalOutcome = { intent, phase: 'outcome_unknown' };
    this.mcpSourceBusy = true;
    this.mcpSourceLookupRead?.abort();
    this.mcpSourceIntents.set(intent.request.commandId, outcome);
    this.publish({
      mcpSourceOutcome: outcome,
      mcpSourceSaved: [...this.mcpSourceIntents.values()],
      mcpSourceReading: false,
      error: undefined,
    });
    try {
      const reply = await port.submit(intent, observed);
      if (JSON.stringify(reply.intent) === JSON.stringify(intent))
        outcome = freezeIntent(structuredClone(reply));
    } catch {
    } finally {
      this.mcpSourceBusy = false;
    }
    this.mcpSourceIntents.set(intent.request.commandId, outcome);
    if (this.disposed) return;
    this.publish({ mcpSourceSaved: [...this.mcpSourceIntents.values()] });
    if (
      generation !== this.generation ||
      this.value.panel !== 'mcp' ||
      !this.value.mcpSourceOpen ||
      this.value.sessionId !== session.id ||
      this.value.snapshot?.view.session.workspaceId !== session.workspaceId ||
      this.value.mcpSourceOutcome?.intent.request.commandId !== intent.request.commandId
    )
      return;
    this.publish({ mcpSourceOutcome: outcome });
    await this.finishMcpDirectorySource(outcome, generation, session.id, session.workspaceId);
  }
  async lookupMcpSourceApproval() {
    const original = this.value.mcpSourceOutcome,
      port = this.port.mcp?.source;
    if (
      !original ||
      !port ||
      this.disposed ||
      this.value.panel !== 'mcp' ||
      !this.value.mcpSourceOpen ||
      original.intent.workspaceId !== this.value.snapshot?.view.session.workspaceId
    )
      return;
    this.mcpSourceLookupRead?.abort();
    const read = this.reading(),
      generation = this.generation,
      sessionId = this.value.sessionId,
      workspaceId = this.value.snapshot?.view.session.workspaceId;
    this.mcpSourceLookupRead = read;
    this.publish({ mcpSourceReading: true });
    let outcome: TuiMcpSourceApprovalOutcome = {
      ...original,
      phase: 'outcome_unknown',
      fact: undefined,
    };
    try {
      const reply = await port.lookup(original.intent, read.signal);
      if (!read.signal.aborted && JSON.stringify(reply.intent) === JSON.stringify(original.intent))
        outcome = freezeIntent(structuredClone(reply));
    } catch {
    } finally {
      this.reads.delete(read);
    }
    if (read.signal.aborted || this.disposed) return;
    this.mcpSourceIntents.set(original.intent.request.commandId, outcome);
    this.publish({ mcpSourceSaved: [...this.mcpSourceIntents.values()] });
    if (
      this.mcpSourceLookupRead !== read ||
      generation !== this.generation ||
      this.value.panel !== 'mcp' ||
      !this.value.mcpSourceOpen ||
      this.value.sessionId !== sessionId ||
      this.value.snapshot?.view.session.workspaceId !== workspaceId ||
      this.value.mcpSourceOutcome?.intent.request.commandId !== original.intent.request.commandId
    )
      return;
    this.publish({ mcpSourceOutcome: outcome, mcpSourceReading: false });
    await this.finishMcpDirectorySource(outcome, generation, sessionId, workspaceId);
  }
  private async finishMcpDirectorySource(
    outcome: TuiMcpSourceApprovalOutcome,
    generation: number,
    sessionId: string | undefined,
    workspaceId: string | undefined,
  ) {
    if (
      this.value.mcpSourceEntry === 'directory' &&
      outcome.phase === 'saved' &&
      outcome.fact?.phase === 'saved' &&
      outcome.fact.decision === 'approved'
    ) {
      const serverId = outcome.intent.request.input.serverId;
      const name = this.value.mcpSource?.facts?.items.find((row) => row.id === serverId)?.name;
      await this.openMcp();
      if (
        generation === this.generation &&
        this.value.panel === 'mcp' &&
        this.value.sessionId === sessionId &&
        this.value.snapshot?.view.session.workspaceId === workspaceId
      ) {
        this.selectMcpServerDetail(serverId);
        this.publish({ notice: `Approved project MCP server ${terminalText(name ?? serverId)}.` });
      }
    }
  }
  async openMcpTools(afterKey?: string) {
    this.closeMcpReconnections();
    const port = this.port.mcp,
      sessionId = this.value.sessionId;
    if (!sessionId || !port?.readToolsSnapshots) {
      this.publish({ error: 'mcp_tools_unavailable' });
      return;
    }
    await this.readMcpTools({ screen: 'snapshots', phase: 'reading' }, async (signal) => {
      const snapshots = await port.readToolsSnapshots!(sessionId, signal, { afterKey });
      if (snapshots.sessionId !== sessionId) throw Error('mcp_tools_scope_mismatch');
      if (
        afterKey &&
        ((snapshots.nextAfterKey !== null && snapshots.nextAfterKey <= afterKey) ||
          snapshots.items.some((row) => row.recordKey <= afterKey))
      )
        throw Error('mcp_tools_cursor_stale');
      return { screen: 'snapshots', phase: 'ready', snapshots };
    });
  }
  async selectMcpToolsSnapshot(recordKey: string, afterIndex = 0) {
    const current = this.value.mcpTools,
      port = this.port.mcp,
      sessionId = this.value.sessionId;
    const snapshot = current?.snapshots?.items.find((row) => row.recordKey === recordKey);
    if (!sessionId || !current || !snapshot || !port?.readToolsPage) return;
    const starts = afterIndex === 0 ? [0] : [...(current.pageStarts ?? [0]), afterIndex];
    await this.readMcpTools(
      {
        ...current,
        screen: 'tools',
        phase: 'reading',
        snapshot,
        page: undefined,
        entry: undefined,
        metadata: undefined,
        pageStarts: starts,
      },
      async (signal) => {
        const page = await port.readToolsPage!(sessionId, snapshot, signal, {
          afterIndex,
          ...(snapshot.index ? { indexDigest: snapshot.index.hash } : {}),
        });
        if (
          page.recordKey !== snapshot.recordKey ||
          !sameMcpToolsOrigin(snapshot, page) ||
          page.binding.indexDigest !== (snapshot.index?.hash ?? null) ||
          page.startIndex !== afterIndex ||
          page.toolCount !== snapshot.toolCount
        )
          throw Error('mcp_tools_binding_mismatch');
        return {
          ...current,
          screen: 'tools',
          phase: 'ready',
          snapshot,
          page,
          pageStarts: starts,
          entry: undefined,
          metadata: undefined,
        };
      },
    );
  }
  async previousMcpToolsPage() {
    const current = this.value.mcpTools,
      starts = current?.pageStarts ?? [];
    if (!current?.snapshot || starts.length < 2) return;
    this.publish({ mcpTools: { ...current, pageStarts: starts.slice(0, -2) } });
    await this.selectMcpToolsSnapshot(current.snapshot.recordKey, starts[starts.length - 2]);
  }
  async selectMcpTool(index: number) {
    const current = this.value.mcpTools,
      page = current?.page,
      port = this.port.mcp,
      sessionId = this.value.sessionId;
    const entry = page?.entries.find((row) => row.index === index);
    if (
      !current ||
      !page ||
      !entry ||
      !sessionId ||
      !port?.readToolDescriptor ||
      page.availability !== 'available'
    )
      return;
    await this.readMcpTools(
      { ...current, screen: 'descriptor', phase: 'reading', entry, metadata: undefined },
      async (signal) => ({
        ...current,
        screen: 'descriptor',
        phase: 'ready',
        entry,
        metadata: await port.readToolDescriptor!(sessionId, page.binding, entry, signal),
      }),
    );
  }
  backMcpTools() {
    const current = this.value.mcpTools;
    this.mcpToolsRead?.abort();
    this.mcpToolsRead = undefined;
    if (current?.screen === 'descriptor')
      this.publish({
        mcpTools: {
          ...current,
          screen: 'tools',
          phase: 'ready',
          entry: undefined,
          metadata: undefined,
          error: undefined,
        },
      });
    else if (current?.screen === 'tools')
      this.publish({
        mcpTools: { screen: 'snapshots', phase: 'ready', snapshots: current.snapshots },
      });
    else this.publish({ mcpTools: undefined });
  }
  selectMcpServerDetail(serverId?: string) {
    const facts = this.value.mcp?.facts,
      session = this.value.snapshot?.view.session;
    if (
      serverId &&
      (!session ||
        !facts ||
        facts.storeId !== this.port.storeId ||
        facts.sessionId !== session.id ||
        facts.workspaceId !== session.workspaceId ||
        !facts.items.some((item) => item.id === serverId))
    )
      return;
    this.publish({ mcpDetailServerId: serverId });
  }
  async openMcp() {
    const session = this.value.snapshot?.view.session,
      port = this.port.mcp;
    if (!session || !port || this.disposed || this.value.snapshotStale) {
      this.publish({ error: 'mcp_directory_unavailable' });
      return;
    }
    this.mcpConnectionRead?.abort();
    this.closeMcpReconnections();
    this.closeMcpSources();
    this.mcpRead?.abort();
    this.mcpToolsRead?.abort();
    const read = this.reading(),
      generation = this.generation;
    this.mcpRead = read;
    this.publish({
      panel: 'mcp',
      mcpTools: undefined,
      mcpDetailServerId: undefined,
      mcpDirectoryAuth: undefined,
      mcp: { facts: this.value.mcp?.facts, read: 'reading' },
      mcpOutcome: [...this.mcpIntents.values()].find(
        (outcome) =>
          outcome.intent.sessionId === session.id &&
          ['pending', 'outcome_unknown'].includes(outcome.phase),
      ),
      error: undefined,
    });
    try {
      if (port.reconnection) {
        await this.restoreMcpReconnections();
        if (
          read.signal.aborted ||
          generation !== this.generation ||
          this.value.panel !== 'mcp' ||
          this.value.sessionId !== session.id
        )
          return;
      }
      if (port.connection) {
        await this.restoreMcpConnections();
        if (
          read.signal.aborted ||
          generation !== this.generation ||
          this.value.panel !== 'mcp' ||
          this.value.sessionId !== session.id
        )
          return;
        this.publish({
          mcpConnection: [...this.mcpConnectionIntents.values()].find(
            (row) =>
              row.intent.sessionId === session.id &&
              ['pending', 'outcome_unknown'].includes(row.phase),
          ),
          mcpConnectionReading: false,
        });
      }
      if (port.list) {
        await this.restoreMcp();
        if (
          read.signal.aborted ||
          generation !== this.generation ||
          this.value.panel !== 'mcp' ||
          this.value.sessionId !== session.id
        )
          return;
        this.publish({
          mcpOutcome: [...this.mcpIntents.values()].find(
            (row) =>
              row.intent.sessionId === session.id &&
              ['pending', 'outcome_unknown'].includes(row.phase),
          ),
        });
      }
      const facts = await port.read(session.id, read.signal);
      if (
        read.signal.aborted ||
        generation !== this.generation ||
        this.value.panel !== 'mcp' ||
        this.value.sessionId !== session.id
      )
        return;
      if (
        facts.storeId !== this.port.storeId ||
        facts.sessionId !== session.id ||
        facts.workspaceId !== session.workspaceId
      )
        throw Error('mcp_directory_scope_mismatch');
      this.publish({ mcp: { facts: freezeIntent(structuredClone(facts)), read: 'ready' } });
      const sourcePort = port.source,
        authPort = this.port.mcpAuth;
      if (sourcePort && authPort?.readDirectory) {
        // Only a genuinely login-eligible target can expose a directory credential fact.
        // Explicit authentication and original-request recovery use their independent reads.
        const source = await sourcePort.read(session.id, read.signal);
        if (
          read.signal.aborted ||
          generation !== this.generation ||
          this.value.panel !== 'mcp' ||
          this.value.sessionId !== session.id ||
          source.storeId !== this.port.storeId ||
          source.sessionId !== session.id ||
          source.workspaceId !== session.workspaceId
        )
          return;
        const auth: Record<string, TuiMcpAuthStatus> = {};
        await Promise.all(
          source.items
            .filter((item) => item.transport === 'http')
            .slice(0, 25)
            .map(async (item) => {
              try {
                const status = await authPort.readDirectory!(source, item.id, read.signal);
                if (!status) return;
                if (
                  status.serverId === item.id &&
                  status.workspaceId === session.workspaceId &&
                  ['oauth', 'auto'].includes(status.policy) &&
                  ['available', 'locked', 'unavailable'].includes(status.status) &&
                  typeof status.credentialPresent === 'boolean' &&
                  status.loginAllowed === true
                )
                  auth[item.id] = freezeIntent(structuredClone(status));
              } catch {
                /* Unknown stays unknown; it never promotes authentication or connection health. */
              }
            }),
        );
        if (
          !read.signal.aborted &&
          generation === this.generation &&
          this.value.panel === 'mcp' &&
          this.value.sessionId === session.id &&
          this.value.snapshot?.view.session.workspaceId === session.workspaceId
        )
          this.publish({
            mcpDirectoryAuth: Object.freeze(auth),
            // An open Source panel owns its independent complete read. A late
            // directory read must not replace that observation or dismiss Review.
            ...(!this.value.mcpSourceOpen
              ? {
                  mcpSource: {
                    facts: freezeIntent(structuredClone(source)),
                    read: 'ready' as const,
                  },
                }
              : {}),
          });
      }
    } catch (error) {
      if (!read.signal.aborted && generation === this.generation && this.value.panel === 'mcp')
        this.publish({
          mcp: { facts: this.value.mcp?.facts, read: 'failed' },
          error: error instanceof Error ? error.message : 'mcp_directory_unavailable',
        });
    } finally {
      this.reads.delete(read);
    }
  }
  async chooseMcp(
    serverId: string,
    enabled: boolean,
    scope: 'user' | 'workspace',
    observed = this.value.mcp?.facts,
  ) {
    const session = this.value.snapshot?.view.session,
      port = this.port.mcp;
    if (
      !session ||
      !port ||
      this.disposed ||
      this.mcpBusy ||
      this.value.stale ||
      this.value.panel !== 'mcp' ||
      this.value.mcp?.read !== 'ready' ||
      !observed ||
      observed !== this.value.mcp.facts ||
      observed.storeId !== this.port.storeId ||
      observed.sessionId !== session.id ||
      observed.workspaceId !== session.workspaceId
    )
      return;
    if (
      !(await this.restoreMcp()) ||
      this.disposed ||
      this.value.snapshot?.view.session.id !== session.id ||
      this.value.panel !== 'mcp' ||
      observed !== this.value.mcp?.facts
    )
      return;
    const server = observed.items.find((row) => row.id === serverId);
    if (!server?.admitted || (scope === 'workspace' && observed.readSet.workspaceEtag === null)) {
      this.publish({ error: 'mcp_selection_unavailable' });
      return;
    }
    if (
      [...this.mcpIntents.values()].some(
        (outcome) =>
          outcome.intent.request.expectedStoreId === this.port.storeId &&
          ['pending', 'outcome_unknown'].includes(outcome.phase) &&
          (scope === 'user' ||
            outcome.intent.request.input.scope === 'user' ||
            outcome.intent.workspaceId === session.workspaceId),
      )
    ) {
      this.publish({ error: 'mcp_original_outcome_required' });
      return;
    }
    if (this.mcpIntents.size >= 128) {
      this.publish({ error: 'mcp_intent_limit' });
      return;
    }
    const generation = this.generation,
      intent: TuiMcpIntent = freezeIntent({
        sessionId: session.id,
        workspaceId: session.workspaceId,
        workspaceIdentity: observed.workspaceIdentity,
        request: {
          expectedStoreId: this.port.storeId,
          commandId: this.port.nextCommandId(),
          kind: 'extension.invoke',
          extensionId: 'builtin.mcp.management',
          actionId: 'mcp.server.select',
          definitionVersion: '1',
          input: { serverId, enabled, scope, expectedReadSet: structuredClone(observed.readSet) },
        },
      });
    let outcome: TuiMcpOutcome = { intent, phase: 'outcome_unknown' };
    this.mcpBusy = true;
    this.mcpIntents.set(intent.request.commandId, outcome);
    this.publish({ mcpOutcome: outcome, error: undefined });
    try {
      const reply = await port.submit(intent);
      if (JSON.stringify(reply.intent) === JSON.stringify(intent)) outcome = reply;
    } catch {
    } finally {
      this.mcpBusy = false;
    }
    this.mcpIntents.set(intent.request.commandId, outcome);
    this.publish({ mcpSaved: [...this.mcpIntents.values()] });
    if (
      this.disposed ||
      generation !== this.generation ||
      this.value.sessionId !== session.id ||
      this.value.panel !== 'mcp'
    )
      return;
    this.publish({
      mcpOutcome: outcome,
      error: outcome.phase === 'failed' ? 'mcp_selection_failed' : undefined,
    });
    if (outcome.phase === 'applied') {
      await this.openMcp();
      if (generation === this.generation && this.value.panel === 'mcp')
        this.publish({ mcpOutcome: outcome });
    }
  }
  async lookupMcp() {
    const original = this.value.mcpOutcome,
      port = this.port.mcp,
      generation = this.generation;
    if (
      !original ||
      !port ||
      this.disposed ||
      this.mcpBusy ||
      this.value.panel !== 'mcp' ||
      this.value.sessionId !== original.intent.sessionId
    )
      return;
    this.mcpRead?.abort();
    const read = this.reading();
    this.mcpRead = read;
    let outcome: TuiMcpOutcome = { ...original, phase: 'outcome_unknown' };
    try {
      const reply = await port.lookup(original.intent, read.signal);
      if (!read.signal.aborted && JSON.stringify(reply.intent) === JSON.stringify(original.intent))
        outcome = reply;
    } catch {
    } finally {
      this.reads.delete(read);
    }
    if (read.signal.aborted) return;
    this.mcpIntents.set(original.intent.request.commandId, outcome);
    this.publish({ mcpSaved: [...this.mcpIntents.values()] });
    if (
      this.disposed ||
      generation !== this.generation ||
      this.value.sessionId !== original.intent.sessionId ||
      this.value.panel !== 'mcp'
    )
      return;
    this.publish({
      mcpOutcome: outcome,
      error: outcome.phase === 'failed' ? 'mcp_selection_failed' : undefined,
    });
    if (outcome.phase === 'applied') {
      await this.openMcp();
      if (generation === this.generation && this.value.panel === 'mcp')
        this.publish({ mcpOutcome: outcome });
    }
  }
  private savedSettingsOutcome<T extends TuiModelOutcome | TuiPermissionOutcome>(outcomes: T[]) {
    return (
      outcomes.find((outcome) => ['pending', 'outcome_unknown'].includes(outcome.status)) ??
      outcomes.at(-1)
    );
  }
  private modelMatches(intent: TuiModelIntent) {
    const session = this.value.snapshot?.view.session;
    return (
      session?.id === this.value.sessionId &&
      intent.scope === 'user' &&
      intent.request.expectedStoreId === this.port.storeId &&
      intent.request.workspaceId === undefined
    );
  }
  private modelOutcome() {
    return this.savedSettingsOutcome(
      [...this.modelIntents.values()].filter((outcome) => this.modelMatches(outcome.intent)),
    );
  }
  private ownsModelView(
    generation: number,
    read: AbortController | undefined,
    panel: 'models' | 'effort',
    intent: TuiModelIntent,
  ) {
    return (
      !this.disposed &&
      generation === this.generation &&
      !!read &&
      read === this.modelRead &&
      !read.signal.aborted &&
      this.value.panel === panel &&
      this.modelMatches(intent) &&
      this.value.modelOutcome?.intent.request.commandId === intent.request.commandId
    );
  }
  private async readCheckpointModel(workspaceId: string, signal: AbortSignal) {
    if (!this.port.models) return undefined;
    const facts = await this.port.models.read(workspaceId, signal);
    if (
      facts.storeId !== this.port.storeId ||
      facts.scope !== 'user' ||
      facts.workspaceId !== undefined
    )
      throw Error('model_settings_scope_mismatch');
    const selected = facts.models.find(({ id }) => id === facts.defaultModelId);
    if (!selected?.enabled || !selected.configured) return undefined;
    return {
      modelId: selected.id,
      ...(selected.reasoningEffort == null ? {} : { reasoningEffort: selected.reasoningEffort }),
    };
  }
  async openModels(panel: 'models' | 'effort' = 'models') {
    const session = this.value.snapshot?.view.session,
      port = this.port.models;
    if (!session || !port || this.disposed || this.value.snapshotStale) {
      this.publish({ error: 'model_settings_unavailable' });
      return;
    }
    const generation = this.generation;
    this.modelRead?.abort();
    const read = this.reading();
    this.modelRead = read;
    this.publish({
      panel,
      models: undefined,
      modelOutcome: this.modelOutcome(),
      error: undefined,
    });
    try {
      const facts = await port.read(session.workspaceId, read.signal);
      if (
        read.signal.aborted ||
        generation !== this.generation ||
        this.value.sessionId !== session.id ||
        this.value.panel !== panel
      )
        return;
      if (
        facts.storeId !== this.port.storeId ||
        facts.scope !== 'user' ||
        facts.workspaceId !== undefined
      )
        throw Error('model_settings_scope_mismatch');
      this.publish({
        models: freezeIntent(structuredClone(facts)),
        modelOutcome: this.modelOutcome(),
      });
    } catch (error) {
      if (!read.signal.aborted && generation === this.generation)
        this.publish({
          error: error instanceof Error ? error.message : 'model_settings_unavailable',
        });
    } finally {
      this.reads.delete(read);
    }
  }
  async chooseModel(operation: ModelSettingsRequest['operation'], observed = this.value.models) {
    const session = this.value.snapshot?.view.session,
      port = this.port.models;
    if (
      !session ||
      !port ||
      !observed?.readSet ||
      observed !== this.value.models ||
      this.disposed ||
      this.value.stale ||
      !['models', 'effort'].includes(this.value.panel ?? '') ||
      observed.storeId !== this.port.storeId ||
      observed.scope !== 'user' ||
      observed.workspaceId !== undefined
    )
      return;
    if (
      [...this.modelIntents.values()].some(
        (o) => this.modelMatches(o.intent) && ['pending', 'outcome_unknown'].includes(o.status),
      )
    ) {
      this.publish({ error: 'model_settings_original_outcome_required' });
      return;
    }
    const model = observed.models.find((m) => m.id === operation.modelId);
    if (
      !model ||
      (operation.kind === 'default' && (!model.enabled || !model.configured)) ||
      (operation.kind === 'enabled' &&
        !operation.enabled &&
        model.id === observed.defaultModelId) ||
      (operation.kind === 'effort' &&
        (model.reasoningEffortSupport !== 'compatible_wire' ||
          !!model.reasoningEffortReadonlyReason ||
          !model.configured ||
          (operation.reasoningEffort !== null &&
            !model.reasoningEffortChoices?.includes(operation.reasoningEffort))))
    ) {
      this.publish({ error: 'model_choice_unavailable' });
      return;
    }
    if (this.modelIntents.size >= 128) {
      this.publish({ error: 'model_settings_intent_limit' });
      return;
    }
    const generation = this.generation,
      read = this.modelRead,
      panel = this.value.panel === 'effort' ? 'effort' : 'models',
      saved: TuiModelIntent = freezeIntent({
        sessionId: session.id,
        scope: 'user',
        request: {
          expectedStoreId: this.port.storeId,
          commandId: this.port.nextCommandId(),
          expectedReadSet: structuredClone(observed.readSet),
          operation: structuredClone(operation),
        },
      });
    const pending: TuiModelOutcome = { intent: saved, status: 'outcome_unknown' };
    let result = pending;
    this.modelIntents.set(saved.request.commandId, pending);
    this.publish({ modelOutcome: pending });
    try {
      const reply = await port.submit(saved);
      if (JSON.stringify(reply.intent) === JSON.stringify(saved)) result = reply;
    } catch {}
    if (this.modelIntents.get(saved.request.commandId) !== pending) return;
    this.modelIntents.set(saved.request.commandId, result);
    if (!this.ownsModelView(generation, read, panel, saved)) return;
    this.publish({
      modelOutcome: result,
      error: result.status === 'failed' ? 'model_settings_save_failed' : undefined,
    });
    if (result.status === 'applied') await this.openModels(panel);
  }
  async lookupModel() {
    const displayed = this.value.modelOutcome,
      original = displayed && this.modelIntents.get(displayed.intent.request.commandId),
      port = this.port.models,
      generation = this.generation,
      read = this.modelRead,
      panel = this.value.panel === 'effort' ? 'effort' : 'models';
    if (
      !original ||
      !port ||
      this.disposed ||
      !['models', 'effort'].includes(this.value.panel ?? '') ||
      !this.modelMatches(original.intent) ||
      JSON.stringify(original.intent) !== JSON.stringify(displayed?.intent)
    )
      return;
    const pending = { ...original };
    this.modelIntents.set(original.intent.request.commandId, pending);
    let result = original;
    try {
      const reply = await port.lookup(original.intent);
      if (
        JSON.stringify(reply.intent) === JSON.stringify(original.intent) &&
        !['applied', 'failed'].includes(original.status)
      )
        result = reply;
    } catch {}
    if (this.modelIntents.get(original.intent.request.commandId) !== pending) return;
    this.modelIntents.set(original.intent.request.commandId, result);
    if (!this.ownsModelView(generation, read, panel, original.intent)) return;
    this.publish({
      modelOutcome: result,
      error: result.status === 'failed' ? 'model_settings_save_failed' : undefined,
    });
    if (result.status === 'applied') await this.openModels(panel);
  }
  private permissionMatches(intent: TuiPermissionIntent) {
    const session = this.value.snapshot?.view.session;
    return (
      session?.id === this.value.sessionId &&
      intent.request.expectedStoreId === this.port.storeId &&
      (intent.kind === 'workspace.trust'
        ? intent.workspaceId === session?.workspaceId
        : intent.sessionId === session?.id)
    );
  }
  private permissionOutcome() {
    return this.savedSettingsOutcome(
      [...this.permissionIntents.values()].filter((outcome) =>
        this.permissionMatches(outcome.intent),
      ),
    );
  }
  private ownsPermissionView(
    generation: number,
    read: AbortController | undefined,
    intent: TuiPermissionIntent,
  ) {
    return (
      !this.disposed &&
      generation === this.generation &&
      !!read &&
      read === this.permissionRead &&
      !read.signal.aborted &&
      this.value.panel === 'permissions' &&
      this.permissionMatches(intent) &&
      this.value.permissionOutcome?.intent.request.commandId === intent.request.commandId
    );
  }
  async openPermissions() {
    const snapshot = this.value.snapshot,
      port = this.port.permissions;
    if (!snapshot || !port || this.disposed || this.value.snapshotStale) {
      this.publish({ error: 'permission_controls_unavailable' });
      return;
    }
    this.permissionRefreshRead?.abort();
    this.permissionRead?.abort();
    const read = this.reading();
    this.permissionRead = read;
    this.publish({
      panel: 'permissions',
      permissionOutcome: this.permissionOutcome(),
    });
    await this.readPermissionFacts(read, true);
  }
  /** Background facts do not replace the open panel's ownership of an in-flight save. */
  async refreshPermissions(change?: Change) {
    if (
      change &&
      !permissionChangeAffectsSession(change, this.value.snapshot?.view, this.port.storeId)
    )
      return;
    if (!this.value.snapshot || !this.port.permissions || this.disposed) return;
    this.permissionRefreshRead?.abort();
    const read = this.reading();
    this.permissionRefreshRead = read;
    await this.readPermissionFacts(read, false);
  }
  private async readPermissionFacts(read: AbortController, panel: boolean) {
    const session = this.value.snapshot!.view.session,
      port = this.port.permissions!,
      generation = this.generation,
      factsGeneration = ++this.permissionFactsGeneration;
    const current = () =>
      !read.signal.aborted &&
      !this.disposed &&
      generation === this.generation &&
      factsGeneration === this.permissionFactsGeneration &&
      this.value.sessionId === session.id &&
      this.value.snapshot?.view.session.workspaceId === session.workspaceId &&
      (!panel || (this.permissionRead === read && this.value.panel === 'permissions'));
    if (panel) this.publish({ permissions: undefined });
    try {
      const value = await port.read(session.id, session.workspaceId, read.signal);
      if (!current()) return;
      if (
        value.mode.storeId !== this.port.storeId ||
        value.mode.sessionId !== session.id ||
        value.trust.storeId !== this.port.storeId ||
        value.trust.workspaceId !== session.workspaceId ||
        value.grants.storeId !== this.port.storeId ||
        value.grants.sessionId !== session.id ||
        value.grants.nextAfterSeq !== null ||
        value.grants.items.some(
          (i) =>
            i.grant.sessionId !== session.id ||
            i.grant.originStoreId !== this.port.storeId ||
            i.grant.workspaceId !== session.workspaceId,
        )
      )
        throw new Error('permission_scope_mismatch');
      const clearError =
        panel ||
        (this.permissionFactsError?.sessionId === session.id &&
          this.permissionFactsError.error === this.value.error);
      this.permissionFactsError = undefined;
      this.publish({
        permissions: freezeIntent(structuredClone(value)),
        permissionOutcome: this.permissionOutcome(),
        ...(clearError ? { error: undefined } : {}),
      });
    } catch (error) {
      if (current()) {
        const message = error instanceof Error ? error.message : 'permission_read_failed';
        const ownsError =
          panel ||
          this.value.error === undefined ||
          (this.permissionFactsError?.sessionId === session.id &&
            this.permissionFactsError.error === this.value.error);
        if (ownsError) this.permissionFactsError = { sessionId: session.id, error: message };
        this.publish({
          permissions: undefined,
          ...(ownsError ? { error: message } : {}),
        });
      }
    } finally {
      this.reads.delete(read);
      if (this.permissionRefreshRead === read) this.permissionRefreshRead = undefined;
    }
  }
  async choosePermission(
    choice:
      | {
          kind: 'mode';
          mode: import('@kite-ai/client').PermissionModeState['mode'];
          makeDefault: boolean;
        }
      | { kind: 'trust'; trusted: boolean }
      | { kind: 'clear' },
    observation = this.value.permissions,
  ) {
    const current = observation,
      session = this.value.snapshot?.view.session;
    if (
      !current ||
      !session ||
      this.value.stale ||
      this.disposed ||
      !this.port.permissions ||
      this.value.panel !== 'permissions' ||
      current.mode.sessionId !== session.id ||
      current.mode.storeId !== this.port.storeId ||
      current.trust.storeId !== this.port.storeId ||
      current.trust.workspaceId !== session.workspaceId ||
      current.grants.storeId !== this.port.storeId ||
      current.grants.sessionId !== session.id ||
      [...this.permissionIntents.values()].some(
        (outcome) =>
          this.permissionMatches(outcome.intent) &&
          ['pending', 'outcome_unknown'].includes(outcome.status),
      )
    )
      return;
    if (choice.kind === 'mode' && current.mode.scopeSessionId !== session.id) {
      this.publish({ error: 'child_mode_inherited' });
      return;
    }
    const request = { expectedStoreId: this.port.storeId, commandId: this.port.nextCommandId() };
    const intent: TuiPermissionIntent =
      choice.kind === 'mode'
        ? {
            kind: 'permission.mode',
            sessionId: session.id,
            request: {
              ...request,
              mode: choice.mode,
              makeDefault: choice.makeDefault,
              ifRevision: current.mode.revision,
              ifDefaultRevision: current.mode.defaultRevision,
            },
          }
        : choice.kind === 'trust'
          ? {
              kind: 'workspace.trust',
              workspaceId: session.workspaceId,
              request: {
                ...request,
                trusted: choice.trusted,
                ifRevision: current.trust.revision,
                canonicalIdentity: current.trust.canonicalIdentity,
                externalReadScopeDigest: current.trust.externalReadScopeDigest,
              },
            }
          : {
              kind: 'permission.grants.clear',
              sessionId: session.id,
              request: { ...request, ifRevision: current.grants.revision },
            };
    if (this.permissionIntents.size >= 128) {
      this.publish({ error: 'permission_intent_limit' });
      return;
    }
    const generation = this.generation,
      read = this.permissionRead,
      saved = freezeIntent(structuredClone(intent)),
      pending: TuiPermissionOutcome = { intent: saved, status: 'outcome_unknown' };
    this.permissionIntents.set(request.commandId, pending);
    this.publish({ permissionOutcome: pending });
    let result = pending;
    try {
      result = await this.port.permissions.submit(saved);
    } catch {}
    if (JSON.stringify(result.intent) !== JSON.stringify(saved)) result = pending;
    if (this.permissionIntents.get(request.commandId) !== pending) return;
    this.permissionIntents.set(request.commandId, result);
    if (!this.ownsPermissionView(generation, read, saved)) return;
    this.publish({ permissionOutcome: result });
    await this.openPermissions();
  }
  async lookupPermission() {
    const displayed = this.value.permissionOutcome,
      original = displayed && this.permissionIntents.get(displayed.intent.request.commandId),
      generation = this.generation,
      read = this.permissionRead;
    if (
      !original ||
      JSON.stringify(original.intent) !== JSON.stringify(displayed?.intent) ||
      !this.port.permissions ||
      this.disposed ||
      this.value.panel !== 'permissions' ||
      !this.permissionMatches(original.intent)
    )
      return;
    // Each original lookup owns its reply; an earlier save or GET cannot downgrade it.
    const pending = { ...original };
    this.permissionIntents.set(original.intent.request.commandId, pending);
    let result = original;
    try {
      result = await this.port.permissions.lookup(original.intent);
    } catch {}
    // A lookup failure cannot erase the immutable terminal receipt already verified for this ID.
    if (
      JSON.stringify(result.intent) !== JSON.stringify(original.intent) ||
      ['applied', 'failed'].includes(original.status)
    )
      result = original;
    if (this.permissionIntents.get(original.intent.request.commandId) !== pending) return;
    this.permissionIntents.set(original.intent.request.commandId, result);
    if (!this.ownsPermissionView(generation, read, original.intent)) return;
    this.publish({ permissionOutcome: result });
    await this.openPermissions();
  }
  async routeCommand(text: string) {
    const commandSession = this.value.sessionId;
    const commandDraftVersion = commandSession ? (this.draftVersions.get(commandSession) ?? 0) : 0;
    const commandScope = this.draftScope();
    let storedCommandVersion: number | undefined;
    try {
      if (commandScope) storedCommandVersion = this.port.drafts?.version(commandScope);
    } catch {
      this.draftUnavailable('tui_draft_storage_unavailable');
    }
    const consumeCommand = () => {
      if (
        !commandSession ||
        this.drafts.get(commandSession) !== text ||
        (this.draftVersions.get(commandSession) ?? 0) !== commandDraftVersion
      )
        return;
      if (this.port.drafts) {
        try {
          if (
            !commandScope ||
            storedCommandVersion === undefined ||
            !this.port.drafts.accepted(commandScope, storedCommandVersion)
          )
            return;
        } catch {
          this.draftUnavailable('tui_draft_storage_unavailable');
          return;
        }
      }
      this.drafts.set(commandSession, '');
      this.draftVersions.set(commandSession, commandDraftVersion + 1);
      if (this.value.sessionId === commandSession) this.publish({ draft: '' });
    };
    const promptToken = /^\/(mcp__[^\s]+)$/.exec(text.trim());
    if (promptToken && this.port.mcp?.readDirectory) {
      if (this.selectingMcpPrompt || this.busy || this.value.stale) return;
      this.selectingMcpPrompt = true;
      try {
        const registry = await this.refreshMcpPromptCommands(),
          candidate = registry?.get(promptToken[1]!);
        if (
          this.value.sessionId !== commandSession ||
          !commandSession ||
          (this.draftVersions.get(commandSession) ?? 0) !== commandDraftVersion
        )
          return;
        if (!candidate) {
          this.publish({ error: 'mcp_prompt_unavailable' });
          return;
        }
        const previous = this.value.mcpPromptSelections ?? [];
        this.publish({
          mcpPromptSelections: [
            ...previous,
            { id: (previous.at(-1)?.id ?? 0) + 1, command: candidate.command },
          ],
        });
        consumeCommand();
      } finally {
        this.selectingMcpPrompt = false;
      }
      return;
    }
    let command: ReturnType<typeof parseTuiCommand>;
    try {
      command = parseTuiCommand(text);
    } catch (error) {
      this.publish({ error: error instanceof Error ? error.message : 'invalid_tui_command' });
      return;
    }
    if (command.kind === 'plan') {
      if (command.task) await this.sendTask(command.task, true);
      else {
        this.togglePlanning();
        consumeCommand();
      }
      return;
    }
    if (command.kind === 'background') {
      consumeCommand();
      if (!this.port.executions) {
        this.publish({ error: 'tui_execution_reader_unavailable' });
        return;
      }
      this.publish({ panel: 'executions' });
      if (command.action === 'stop') await this.stopJob(command.id!);
      else if (command.action === 'output') await this.readExecution(command.id!, false);
      else if (command.action === 'child') await this.readExecution(command.id!, true);
      return;
    }
    if (command.kind === 'drafts' || command.kind === 'draft') {
      if (!this.port.drafts) {
        this.draftUnavailable('tui_draft_storage_unavailable');
        return;
      }
      try {
        const saved = this.port.drafts.flush();
        const fragments: { text: string; label?: boolean }[] = [];
        const label = (text: string) => fragments.push({ text, label: true });
        const raw = (text: string) => fragments.push({ text });
        if (!saved) {
          label('Local draft save failed; showing durable disk versions only');
          raw('\n');
        }
        if (command.kind === 'drafts') {
          const rows = this.port.drafts.list();
          if (!rows.length) label('No saved drafts');
          for (const [index, row] of rows.entries()) {
            if (index) raw('\n');
            raw(row.id);
            label(' · Store ');
            raw(row.storeId);
            label(' · Workspace ');
            raw(row.workspaceId);
            label(' · Session ');
            raw(row.sessionId);
            label(' · revision ');
            raw(String(row.revision));
          }
        } else {
          const row = await this.port.drafts.original(command.id);
          label('Original draft ');
          raw(row.id);
          label(' · association ');
          raw(row.association);
          raw('\n' + row.text);
        }
        this.publish({
          notice: fragments.map((part) => part.text).join(''),
          noticeFragments: fragments,
        });
      } catch {
        this.draftUnavailable('tui_draft_storage_unavailable');
      }
      return;
    }
    let snapshot = this.value.snapshot;
    const management = this.port.management;
    if (command.kind === 'clear') {
      this.clearDisplay();
      consumeCommand();
      return;
    }
    if (command.kind === 'recovery') {
      await this.openRecovery();
      consumeCommand();
      return;
    }
    if (command.kind === 'management_requests') {
      this.openManagementRequests();
      consumeCommand();
      return;
    }
    if (command.kind === 'theme' || command.kind === 'language') {
      this.openPreferences(command.kind);
      consumeCommand();
      return;
    }
    if (command.kind === 'permissions') {
      await this.openPermissions();
      consumeCommand();
      return;
    }
    if (command.kind === 'help') {
      this.publish({
        panel: 'help',
        notice:
          '/plan [task] /background [stop|output|child <Job ID>] /theme /language /model /effort /new /resume /drafts /draft <id> /permissions /status /skills /mcp /clear /export /context /context requests /rewind /compact [focus] /compact reset /session rename <title> /session delete confirm /session fork <title> /exit',
      });
      consumeCommand();
      return;
    }
    if (command.kind === 'effort') {
      await this.openModels('effort');
      consumeCommand();
      return;
    }
    if (command.kind === 'model') {
      await this.openModels();
      consumeCommand();
      return;
    }
    if (command.kind === 'mcp') {
      await this.openMcp();
      consumeCommand();
      return;
    }
    if (command.kind === 'resume') {
      this.publish({ chooserRequested: true });
      consumeCommand();
      return;
    }
    if (command.kind === 'export') {
      await this.exportLoadedText();
      return;
    }
    if (command.kind === 'status') {
      await this.openStatus();
      consumeCommand();
      return;
    }
    if (command.kind === 'skills') {
      await this.openSkills();
      consumeCommand();
      return;
    }
    if (command.kind === 'exit' && management) {
      const isTypedCommand =
        !!commandSession &&
        this.drafts.get(commandSession) === text &&
        (this.draftVersions.get(commandSession) ?? 0) === commandDraftVersion;
      // Consume this exact control command before the host flushes unsent text.
      // Otherwise '/exit' itself competes with another UI's saved empty draft.
      consumeCommand();
      const consumed =
        isTypedCommand &&
        this.drafts.get(commandSession!) === '' &&
        this.draftVersions.get(commandSession!) === commandDraftVersion + 1;
      if (isTypedCommand && !consumed) {
        this.draftUnavailable('tui_draft_save_failed_exit_blocked');
        return;
      }
      let exited = false;
      try {
        exited = management.quit() !== false;
      } finally {
        // A blocked exit retains its control command only if no newer edit or
        // scope switch occurred. Independent user text was never consumed.
        if (
          !exited &&
          consumed &&
          this.value.sessionId === commandSession &&
          this.drafts.get(commandSession!) === '' &&
          this.draftVersions.get(commandSession!) === commandDraftVersion + 1 &&
          JSON.stringify(this.draftScope()) === JSON.stringify(commandScope)
        )
          this.setDraft(text);
      }
      return;
    }
    if (command.kind === 'rewind') {
      consumeCommand();
      await this.openFileRecovery();
      return;
    }
    if (
      (command.kind === 'compact' || command.kind === 'compact_reset') &&
      management &&
      snapshot &&
      this.value.snapshotStale &&
      !this.value.observationError &&
      snapshot.view.session.parentSessionId === null &&
      snapshot.view.session.rootSessionId === snapshot.view.session.id
    ) {
      // A finished reply can render before its execution and admission reads
      // catch up. Recheck this selection before creating a management request.
      const generation = this.generation;
      const previousManagement = this.value.management;
      await this.refresh(['execution', 'admission']);
      if (
        this.disposed ||
        generation !== this.generation ||
        this.value.management !== previousManagement ||
        this.value.sessionId !== commandSession ||
        (commandSession && (this.draftVersions.get(commandSession) ?? 0) !== commandDraftVersion)
      )
        return;
      snapshot = this.value.snapshot;
    }
    if (
      !management ||
      !snapshot ||
      this.value.stale ||
      snapshot.view.session.parentSessionId !== null ||
      snapshot.view.session.rootSessionId !== snapshot.view.session.id
    ) {
      this.publish({ error: 'management_unavailable' });
      return;
    }
    if (command.kind === 'new') {
      if (this.value.creatingSession) return;
      consumeCommand();
      if (snapshot.messages.some((m) => m.role === 'user')) {
        try {
          await this.createSession(async () => {
            const id = await management.newSession();
            if (!this.disposed && id !== this.value.sessionId) await this.selectCreatedSession(id);
            return id;
          });
        } catch {
          this.publish({ error: 'session_creation_unknown' });
        }
      }
      return;
    }
    if (command.kind === 'context') {
      consumeCommand();
      await this.readContext('context');
      return;
    }
    const session = snapshot.view.session,
      base = { expectedStoreId: this.port.storeId, commandId: this.port.nextCommandId() };
    if (command.kind === 'rename')
      await this.manage({
        kind: 'session.rename',
        sessionId: session.id,
        request: { ...base, ifRevision: session.controlRevision, title: command.title },
      });
    if (command.kind === 'delete')
      await this.manage({
        kind: 'session.delete',
        sessionId: session.id,
        request: { ...base, ifRevision: session.controlRevision },
      });
    if (command.kind === 'fork')
      await this.manage({
        kind: 'session.fork',
        sessionId: session.id,
        request: {
          ...base,
          expectedContextSelectionId: session.contextSelectionId,
          newSessionId: this.port.nextCommandId(),
          title: command.title,
        },
      });
    if (command.kind === 'compact') {
      const modelId = this.value.models
        ? this.value.models.defaultModelId
        : snapshot.environment?.modelId;
      await this.manage({
        kind: 'context.compress',
        sessionId: session.id,
        request: {
          ...base,
          expectedContextSelectionId: session.contextSelectionId,
          ...(command.focus ? { focus: command.focus } : {}),
          ...(modelId ? { modelId } : {}),
        },
      });
    }
    if (command.kind === 'compact_reset') {
      await this.readContext();
      if (
        this.value.sessionId !== session.id ||
        this.value.context?.selection.id !== session.contextSelectionId
      )
        return;
      await this.manage({
        kind: 'context.compression.reset',
        sessionId: session.id,
        request: {
          ...base,
          expectedContextSelectionId: session.contextSelectionId,
          expectedCompressionId: this.value.context.compression?.id ?? null,
        },
      });
    }
    if (
      this.value.management?.intent.request.commandId === base.commandId &&
      ['accepted', 'applied', 'delete_requested'].includes(this.value.management.status)
    )
      consumeCommand();
  }
  async loadOutput(message: Message) {
    const snapshot = this.value.snapshot,
      reader = this.port.readModelOutput;
    const original = snapshot?.messages.find((m) => m.id === message.id && m.seq === message.seq);
    if (original) message = original;
    else return;
    if (!snapshot || !reader || !message.outputBody || message.sessionId !== this.value.sessionId)
      return;
    if (
      message.outputBody.readAvailability === 'unsupported' ||
      message.contentFormat === 'unsupported'
    )
      return;
    const readKey = tuiModelOutputReadKey(message);
    const failures = new Set(this.value.outputReadFailures);
    if (failures.delete(readKey)) this.publish({ outputReadFailures: failures });
    const originalSession = message.originMessage?.sessionId ?? message.sessionId;
    const originalRun = message.originMessage ? message.originMessage.runId : message.runId;
    if (!originalRun) {
      this.publish({
        outputReadFailures: new Set(this.value.outputReadFailures).add(readKey),
        errorSource: 'output',
        error: 'tui_output_identity_mismatch',
      });
      return;
    }
    const generation = this.generation,
      read = this.reading();
    try {
      const output = await reader(originalSession, message.outputBody.executionId, read.signal);
      if (read.signal.aborted || generation !== this.generation) return;
      if (
        // The current Store admits this read; the host/Core reader proves the saved origin.
        output.storeId !== this.port.storeId ||
        output.sessionId !== originalSession ||
        output.executionId !== message.outputBody.executionId ||
        output.runId !== originalRun ||
        output.output.complete !== message.outputBody.complete ||
        output.output.complete !== (output.status === 'succeeded') ||
        output.contentBytes !== message.outputBody.contentBytes ||
        output.reasoningBytes !== message.outputBody.reasoningBytes ||
        String(new TextEncoder().encode(output.output.content).byteLength) !==
          message.outputBody.contentBytes ||
        String(new TextEncoder().encode(output.output.reasoning).byteLength) !==
          message.outputBody.reasoningBytes ||
        (message.outputBody.complete
          ? output.output.toolCalls.length !== message.outputBody.toolCallCount
          : output.output.toolCalls.length !== 0)
      )
        throw new Error('tui_output_identity_mismatch');
      this.publish({
        fullOutputs: new Map(this.value.fullOutputs).set(message.id, output.output.content),
        loadedOutputBodies: new Map(this.value.loadedOutputBodies).set(message.id, output.output),
        ...(this.value.errorSource === 'output' ? { error: undefined } : {}),
      });
    } catch (error) {
      if (!read.signal.aborted && generation === this.generation)
        this.publish({
          outputReadFailures: new Set(this.value.outputReadFailures).add(readKey),
          errorSource: 'output',
          error: error instanceof Error ? error.message : 'output_failed',
        });
    } finally {
      this.reads.delete(read);
    }
  }
  async exportLoadedText() {
    const snapshot = this.value.snapshot,
      writer = this.port.exportLoadedText;
    if (!snapshot || !writer || this.disposed) {
      this.publish({ error: 'Export failed: loaded conversation unavailable' });
      return;
    }
    const generation = this.generation,
      sessionId = snapshot.view.session.id;
    const saved: TuiLoadedTextExport = freezeIntent({
      storeId: this.port.storeId,
      sessionId,
      generation,
      messages: this.transcript(snapshot.messages, true).flatMap<
        TuiLoadedTextExport['messages'][number]
      >((message) => {
        if (message.role !== 'user' && message.role !== 'assistant') return [];
        if ('afterMessageId' in message)
          return [
            {
              id: message.id,
              seq: 'local',
              role: message.role,
              content: message.content,
              complete: true,
            },
          ];
        const loaded = this.value.loadedOutputBodies.get(message.id);
        return [
          {
            id: message.id,
            seq: message.seq,
            role: message.role,
            content: loaded?.content ?? message.content,
            ...(loaded?.reasoning ? { reasoning: loaded.reasoning } : {}),
            previewOnly: Boolean(message.outputBody && !loaded),
            complete: loaded?.complete ?? message.status === 'complete',
          },
        ];
      }),
    });
    const read = this.reading();
    this.publish({ notice: undefined, error: undefined });
    try {
      const result = await writer.write(saved, read.signal);
      if (
        read.signal.aborted ||
        generation !== this.generation ||
        this.value.sessionId !== sessionId
      )
        return;
      this.publish({ notice: `Exported loaded conversation: ${result.path}`, error: undefined });
      this.setDraft('');
    } catch {
      if (
        !read.signal.aborted &&
        generation === this.generation &&
        this.value.sessionId === sessionId
      )
        this.publish({ error: 'Export failed' });
    } finally {
      this.reads.delete(read);
    }
  }
  async loadAttachment(card: Interaction) {
    const original = this.value.snapshot?.interactions.find(
      (i) => i.id === card.id && i.revision === card.revision,
    );
    if (!original) return;
    card = original;
    if (
      !this.port.readAttachment ||
      card.state !== 'pending' ||
      card.originStoreId !== this.port.storeId ||
      card.presentationSessionId !== this.value.sessionId
    )
      return;
    let proof: string;
    try {
      const attachment = interactionAttachment(card);
      if (!attachment) return;
      proof = attachment.key;
    } catch {
      return;
    }
    const generation = this.generation,
      read = this.reading();
    try {
      const content = await this.port.readAttachment(card, read.signal);
      if (
        !read.signal.aborted &&
        generation === this.generation &&
        this.value.snapshot?.interactions.some(
          (item) => item.state === 'pending' && interactionKey(item) === interactionKey(card),
        )
      ) {
        const current = this.value.snapshot!.interactions.find(
          (item) => interactionKey(item) === interactionKey(card),
        )!;
        try {
          if (interactionAttachment(current)?.key !== proof) return;
        } catch {
          return;
        }
        const attachments = new Map(this.value.attachments);
        attachments.set(interactionKey(card), content);
        this.attachmentProofs.set(interactionKey(card), proof);
        this.publish({
          attachments,
          attachment: { interactionId: card.id, revision: card.revision, content },
        });
      }
    } catch (error) {
      if (!read.signal.aborted && generation === this.generation)
        this.publish({ error: error instanceof Error ? error.message : 'attachment_failed' });
    } finally {
      this.reads.delete(read);
    }
  }
  private recordRejectedInput(command: Command) {
    if (command.status !== 'rejected') return;
    const receipt = record(command.receipt) ? command.receipt : {};
    const reason =
      typeof receipt.reason === 'string'
        ? receipt.reason
        : typeof receipt.code === 'string'
          ? receipt.code
          : command.dispatchFailure?.code;
    this.recordInputRejection(command.id, command.sessionId, reason);
  }
  private recordInputRejection(commandId: string, sessionId: string, reason?: string) {
    const original = this.submittedDrafts.get(commandId);
    const start = this.currentStartSubmission;
    if (start?.commandId === commandId && this.hasRecordedStart(start)) return;
    const content =
      original?.scope.sessionId === sessionId
        ? original.request?.content
        : start?.commandId === commandId && start.scope.sessionId === sessionId
          ? start.content
          : undefined;
    if (content === undefined || this.value.sessionId !== sessionId) return;
    const id = `rejected-input:${commandId}`;
    if (this.value.localMessages.some((message) => message.id === id)) return;
    this.publish({
      localMessages: [
        ...this.value.localMessages,
        {
          id,
          sessionId,
          afterMessageId: this.visibleMessages.at(-1)?.id ?? null,
          role: 'user',
          content,
          submissionFailure: { commandId, ...(reason ? { reason } : {}) },
        },
      ],
    });
  }
  private async write(
    sessionId: string,
    commandId: string,
    kind: string,
    submit: () => Promise<Command>,
    concurrent = false,
  ) {
    if ((!concurrent && this.busy) || this.disposed) return;
    if (!concurrent) this.busy = true;
    this.publish({ intent: { sessionId, commandId, kind, phase: 'submitting' } });
    const start =
      this.value.startSubmission?.commandId === commandId ? this.value.startSubmission : undefined;
    const startedUnknown = this.unknownIntents.has(commandId);
    const updatedDisposition = () =>
      start &&
      (this.value.startSubmission !== start ||
        (!startedUnknown && this.unknownIntents.has(commandId)));
    try {
      const command = await submit();
      if (
        command.id !== commandId ||
        command.originStoreId !== this.port.storeId ||
        command.sessionId !== sessionId ||
        ((this.port.callers ||
          this.submittedDrafts.get(commandId)?.request ||
          kind === 'interaction.answer') &&
          command.kind !== kind)
      )
        throw new Error('tui_receipt_identity_mismatch');
      // The original rejection event can be observed before its earlier POST receipt arrives.
      if (updatedDisposition()) return;
      const savedAnswer = this.answerIntent;
      if (kind === 'interaction.answer') {
        const result = record(command.receipt) ? command.receipt : {};
        if (
          !savedAnswer ||
          savedAnswer.request.commandId !== commandId ||
          (command.status !== 'rejected' &&
            (command.status !== 'applied' ||
              result.outcome !== 'answer_saved' ||
              result.interactionId !== savedAnswer.interactionId ||
              !/^(0|[1-9][0-9]*)$/.test(savedAnswer.request.expectedRevision) ||
              result.decisionRevision !==
                (BigInt(savedAnswer.request.expectedRevision) + 1n).toString()))
        )
          throw new Error('tui_answer_receipt_identity_mismatch');
        savedAnswer.phase = command.status === 'rejected' ? 'rejected' : 'applied';
        if (savedAnswer.phase === 'applied')
          this.answered.add(
            `${savedAnswer.sessionId}/${savedAnswer.interactionId}/${savedAnswer.request.expectedRevision}`,
          );
      }
      this.recordRejectedInput(command);
      if (command.status === 'needs_review')
        this.unknownIntents.set(commandId, { sessionId, commandId, kind, phase: 'unknown' });
      else this.unknownIntents.delete(commandId);
      this.publish({
        ...(start && command.status === 'rejected' ? { startSubmission: undefined } : {}),
        intent: {
          sessionId,
          commandId,
          kind,
          phase:
            command.status === 'needs_review'
              ? 'unknown'
              : command.status === 'rejected'
                ? 'rejected'
                : command.status === 'applied'
                  ? 'applied'
                  : 'accepted',
        },
      });
    } catch (error) {
      if (updatedDisposition()) return;
      if (
        error &&
        typeof error === 'object' &&
        'notSubmitted' in error &&
        error.notSubmitted === true
      ) {
        if (kind === 'interaction.answer' && this.answerIntent?.request.commandId === commandId)
          this.answerIntent.phase = 'rejected';
        this.publish({
          ...(start ? { startSubmission: undefined } : {}),
          intent: { sessionId, commandId, kind, phase: 'rejected' },
          error: error instanceof Error ? error.message : 'caller_prepare_failed',
          errorSource: this.value.localMessages.some(
            (message) => message.submissionFailure?.commandId === commandId,
          )
            ? 'input'
            : undefined,
        });
        return;
      }
      if (kind === 'interaction.answer' && this.answerIntent?.request.commandId === commandId)
        this.answerIntent.phase = 'unknown';
      this.unknownIntents.set(commandId, { sessionId, commandId, kind, phase: 'unknown' });
      this.publish({ intent: { sessionId, commandId, kind, phase: 'unknown' } });
    } finally {
      if (concurrent && this.answerIntent?.phase === 'unknown')
        this.publish({
          intent: {
            sessionId: this.answerIntent.sessionId,
            commandId: this.answerIntent.request.commandId,
            kind: 'interaction.answer',
            phase: 'unknown',
          },
        });
      if (!concurrent) this.busy = false;
    }
  }
  async send() {
    if (this.value.creatingSession) return;
    if (this.value.draft.trim().startsWith('/')) {
      await this.routeCommand(this.value.draft);
      return;
    }
    await this.sendTask(this.value.draft, this.value.planning);
  }
  private async sendTask(draft: string, planning: boolean) {
    const snapshot = this.value.snapshot;
    if (
      !snapshot ||
      !draft.trim() ||
      this.callerRestoring ||
      this.value.callerUnavailable ||
      this.pendingCaller() ||
      this.value.creatingSession ||
      this.value.stale ||
      this.hasUnknownAnswer() ||
      this.pendingRecovery() ||
      this.value.intent?.phase === 'unknown' ||
      this.busy
    )
      return;
    const run = snapshot.view.runs.find((r) => r.isActive);
    const cancelling = run?.status === 'cancelling';
    if (
      run &&
      !cancelling &&
      !['running', 'waiting_interaction', 'waiting_execution'].includes(run.status)
    )
      return;
    const commandId = this.port.nextCommandId(),
      sessionId = snapshot.view.session.id;
    const observedDraftVersion = this.draftVersions.get(sessionId) ?? 0;
    const draftScope = {
      storeId: this.port.storeId,
      workspaceId: snapshot.view.session.workspaceId,
      sessionId,
    };
    let storedDraftVersion: number | undefined;
    try {
      storedDraftVersion = this.port.drafts?.version(draftScope);
    } catch {
      this.draftUnavailable('tui_draft_storage_unavailable');
    }
    const origin = snapshot.activeCommand;
    const maintenance =
      run && origin && ['context.compress', 'context.compression.reset'].includes(origin.kind);
    if (
      maintenance &&
      (origin.id !== run.originCommandId ||
        origin.sessionId !== sessionId ||
        origin.originStoreId !== this.port.storeId)
    ) {
      this.publish({ error: 'active_command_identity_unavailable' });
      return;
    }
    const planInputs = planning
      ? {
          extensionInputs: [
            { extensionId: 'builtin.planning', definitionVersion: '1', input: { mode: 'plan' } },
          ],
        }
      : {};
    const queue =
      !!run &&
      (maintenance ||
        cancelling ||
        planning ||
        !currentActivityVerified(snapshot) ||
        this.port.activeInputKind === 'input.follow_up');
    let modelSelection: Awaited<ReturnType<TuiController['readCheckpointModel']>>;
    if (run && !queue && this.port.models) {
      const generation = this.generation;
      const read = this.reading();
      this.busy = true;
      try {
        modelSelection = await this.readCheckpointModel(
          snapshot.view.session.workspaceId,
          read.signal,
        );
      } catch (error) {
        if (!read.signal.aborted && generation === this.generation)
          this.publish({
            error: error instanceof Error ? error.message : 'model_settings_unavailable',
          });
        return;
      } finally {
        this.reads.delete(read);
        this.busy = false;
      }
      if (
        read.signal.aborted ||
        generation !== this.generation ||
        this.value.sessionId !== sessionId ||
        this.value.stale ||
        this.value.snapshotStale ||
        (this.draftVersions.get(sessionId) ?? 0) !== observedDraftVersion
      )
        return;
    }
    const intent: StartCommandRequest | SteerCommandRequest | FollowUpCommandRequest = freezeIntent(
      run && queue
        ? {
            kind: 'input.follow_up',
            expectedStoreId: this.port.storeId,
            commandId,
            afterRunId: run.id,
            contextSelectionId: snapshot.view.session.contextSelectionId,
            content: draft,
            ...planInputs,
          }
        : run
          ? {
              kind: 'input.steer',
              expectedStoreId: this.port.storeId,
              commandId,
              targetRunId: run.id,
              contextSelectionId: snapshot.view.session.contextSelectionId,
              content: draft,
              ...modelSelection,
            }
          : {
              kind: 'run.start',
              expectedStoreId: this.port.storeId,
              commandId,
              content: draft,
              ...planInputs,
            },
    );
    this.submittedDrafts.set(commandId, {
      scope: draftScope,
      localRevision: observedDraftVersion,
      storedRevision: storedDraftVersion,
      request: intent,
      ...(planning && intent.kind !== 'input.steer'
        ? {
            planningVersion: this.planningDrafts.get(this.planningKey(draftScope))?.version ?? 0,
          }
        : {}),
    });
    if (intent.kind === 'run.start')
      this.publish({
        startSubmission: {
          scope: draftScope,
          commandId,
          content: draft,
          draftVersion: observedDraftVersion,
          displayGeneration: this.displayGeneration,
        },
      });
    await this.write(sessionId, commandId, intent.kind, () =>
      this.port.callers
        ? this.submitCaller(draftScope, intent)
        : this.port.submit(sessionId, intent),
    );
    this.settleDraft(commandId);
  }

  async answer(card: Interaction, text: string) {
    const snapshot = this.value.snapshot;
    const original = snapshot?.interactions.find(
      (i) => i.id === card.id && i.revision === card.revision,
    );
    const answer = original && interactionAnswer(original, text);
    if (original) card = original;
    if (
      !snapshot ||
      this.busy ||
      this.value.stale ||
      this.hasUnknownAnswer() ||
      this.value.intent?.phase === 'unknown' ||
      !answer ||
      this.answered.has(`${card.presentationSessionId}/${card.id}/${card.revision}`) ||
      !snapshot.interactions.some((i) => i.id === card.id && i.revision === card.revision) ||
      card.originStoreId !== this.port.storeId ||
      card.presentationSessionId !== snapshot.view.session.id
    )
      return;
    if (requiresInteractionAttachment(card)) {
      try {
        const review = interactionAttachment(card);
        if (
          !review ||
          !this.value.attachments.has(interactionKey(card)) ||
          this.attachmentProofs.get(interactionKey(card)) !== review.key
        )
          return;
      } catch {
        return;
      }
    }
    const commandId = this.port.nextCommandId(),
      sessionId = card.presentationSessionId;
    const request = freezeIntent({
      expectedStoreId: this.port.storeId,
      commandId,
      expectedRevision: card.revision,
      answer: structuredClone(answer),
    });
    const interactionId = card.id;
    this.answerIntent = { sessionId, interactionId, request, phase: 'submitting' };
    await this.write(sessionId, commandId, 'interaction.answer', () =>
      this.port.answer(sessionId, interactionId, request),
    );
  }
  /** Escape from a question cancels that original execution, including a presented child. */
  async cancelInteraction(card: Interaction) {
    const snapshot = this.value.snapshot;
    if (!snapshot || this.value.loading || this.value.stale || this.busy || this.hasUnknownAnswer())
      return;
    const current = snapshot.interactions.find(
      (item) => interactionKey(item) === interactionKey(card),
    );
    const port = this.port.executions;
    if (
      current?.state !== 'pending' ||
      card.kind !== 'question' ||
      !port ||
      card.originStoreId !== this.port.storeId ||
      card.presentationSessionId !== snapshot.view.session.id
    )
      return;
    const key = `question:${interactionKey(card)}`;
    if (this.cancelled.has(key)) return;
    this.cancelled.add(key);
    const scope = {
      storeId: this.port.storeId,
      workspaceId: snapshot.view.session.workspaceId,
      sessionId: card.sessionId,
    };
    const request = freezeIntent({
      kind: 'execution.cancel' as const,
      expectedStoreId: scope.storeId,
      commandId: this.port.nextCommandId(),
      executionId: card.executionId,
    });
    await this.write(
      scope.sessionId,
      request.commandId,
      request.kind,
      async () => {
        try {
          return this.port.callers
            ? await this.submitCaller(scope, request, {
                id: current.id,
                revision: current.revision,
                presentationSessionId: current.presentationSessionId,
              })
            : port.stop(scope.sessionId, request);
        } catch (error) {
          if (error instanceof Error && 'notSubmitted' in error) this.cancelled.delete(key);
          throw error;
        }
      },
      true,
    );
  }
  async cancel() {
    if (this.pendingRecovery(true) || this.value.panel === 'recovery') {
      this.cancelRecoveryRead();
      return;
    }
    const snapshot = this.value.snapshot,
      run = snapshot?.view.runs.find(
        (r) =>
          r.isActive &&
          r.sessionId === snapshot.view.session.id &&
          r.originStoreId === this.port.storeId,
      );
    const pending = this.value.intent;
    const originalCaller = [...this.value.callers.values()]
      .reverse()
      .find(
        (row) =>
          row.intent.scope.storeId === this.port.storeId &&
          (row.intent.scope.sessionId === snapshot?.view.session.id ||
            row.intent.request.commandId === pending?.commandId) &&
          row.intent.request.kind === 'run.start' &&
          ['submitting', 'unknown', 'accepted'].includes(row.phase) &&
          !snapshot?.view.runs.some(
            (saved) => saved.originCommandId === row.intent.request.commandId && !saved.isActive,
          ),
      );
    const target =
      run?.originCommandId ??
      originalCaller?.intent.request.commandId ??
      (pending?.sessionId === snapshot?.view.session.id && pending?.kind === 'run.start'
        ? pending.commandId
        : undefined);
    if (!snapshot || !target || this.cancelled.has(target)) return;
    this.cancelled.add(target);
    const commandId = this.port.nextCommandId(),
      sessionId = run
        ? snapshot.view.session.id
        : (originalCaller?.intent.scope.sessionId ?? snapshot.view.session.id);
    const cancelScope = run
      ? this.draftScope()!
      : (originalCaller?.intent.scope ?? this.draftScope()!);
    await this.write(
      sessionId,
      commandId,
      'command.cancel',
      async () => {
        try {
          return this.port.callers
            ? await this.submitCaller(cancelScope, {
                kind: 'command.cancel',
                expectedStoreId: this.port.storeId,
                commandId,
                targetCommandId: target,
              })
            : this.port.cancel(sessionId, {
                kind: 'command.cancel',
                expectedStoreId: this.port.storeId,
                commandId,
                targetCommandId: target,
              });
        } catch (error) {
          if (error instanceof Error && 'notSubmitted' in error) this.cancelled.delete(target);
          throw error;
        }
      },
      true,
    );
  }
  async lookup() {
    if (!this.hasUnknownAnswer() && (await this.lookupCaller())) return;
    const answer = this.answerIntent;
    const intent =
      answer?.phase === 'unknown'
        ? {
            sessionId: answer.sessionId,
            commandId: answer.request.commandId,
            kind: 'interaction.answer',
            phase: 'unknown' as const,
          }
        : (this.unknownIntents.values().next().value ?? this.value.intent);
    if (intent?.phase !== 'unknown' || this.busy) {
      if (await this.lookupJobStop()) return;
      await this.lookupRecovery();
      return;
    }
    await this.write(intent.sessionId, intent.commandId, intent.kind, () =>
      this.port.getCommand(intent.commandId, intent.sessionId),
    );
    this.settleDraft(intent.commandId);
    const unresolved = this.unknownIntents.values().next().value;
    if (unresolved) this.publish({ intent: unresolved });
  }
  openExecutions(executionId?: string) {
    if (!this.port.executions) {
      this.publish({ error: 'tui_execution_reader_unavailable' });
      return;
    }
    this.closePanel();
    const selected = this.value.snapshot?.view.executions.find(
      (item) =>
        item.id === executionId && item.kind !== 'model' && item.sessionId === this.value.sessionId,
    );
    this.publish({ panel: 'executions', executionSelectedId: selected?.id });
  }
  private jobTarget(id: string): TuiJobTarget | undefined {
    const snapshot = this.value.snapshot;
    if (
      !snapshot ||
      snapshot.storeId !== this.port.storeId ||
      snapshot.view.session.id !== this.value.sessionId
    )
      return;
    const job = snapshot.view.executions.find(
      (execution) =>
        execution.id === id &&
        execution.kind === 'job' &&
        execution.sessionId === snapshot.view.session.id &&
        typeof execution.originStoreId === 'string',
    );
    if (!job) return;
    return Object.freeze({
      storeId: this.port.storeId,
      sessionId: job.sessionId,
      executionId: job.id,
      originStoreId: job.originStoreId!,
      definitionId: job.definitionId,
      definitionVersion: job.definitionVersion,
    });
  }
  async readExecution(id: string, child: boolean) {
    const target = this.jobTarget(id),
      port = this.port.executions,
      snapshot = this.value.snapshot;
    if (!target || !port || !snapshot) return;
    this.executionRead?.abort();
    const read = this.reading(),
      generation = this.generation;
    this.executionRead = read;
    const old = this.value.executionReading;
    this.publish({
      panel: 'executions',
      executionSelectedId: target.executionId,
      executionReading: {
        target,
        phase: 'reading',
        ...(old && JSON.stringify(old.target) === JSON.stringify(target)
          ? { output: old.output, child: old.child }
          : {}),
      },
    });
    try {
      const result = child
        ? { child: await readChildLog(port, target, snapshot.view, read.signal) }
        : { output: await readJobOutput(port, target, read.signal) };
      if (
        !read.signal.aborted &&
        generation === this.generation &&
        this.value.sessionId === target.sessionId &&
        this.value.panel === 'executions'
      )
        this.publish({ executionReading: { target, phase: 'ready', ...result } });
    } catch (error) {
      if (
        !read.signal.aborted &&
        generation === this.generation &&
        this.value.sessionId === target.sessionId
      )
        this.publish({
          executionReading: {
            ...this.value.executionReading!,
            target,
            phase: 'failed',
            error: error instanceof Error ? error.message : 'execution_read_failed',
          },
        });
    } finally {
      this.reads.delete(read);
    }
  }
  async stopJob(id: string) {
    const target = this.jobTarget(id),
      port = this.port.executions;
    if (
      !target ||
      target.originStoreId !== target.storeId ||
      !port ||
      this.disposed ||
      this.busy ||
      this.jobStopBusy ||
      this.callerRestoring ||
      this.value.callerUnavailable ||
      this.pendingCaller() ||
      this.value.stale ||
      this.hasUnknownAnswer() ||
      this.value.intent?.phase === 'unknown' ||
      [...this.value.jobStops.values()].some(
        (intent) => intent.phase === 'unknown' || intent.phase === 'submitting',
      )
    )
      return;
    this.jobStopBusy = true;
    this.executionRead?.abort();
    const read = this.reading(),
      generation = this.generation;
    this.executionRead = read;
    try {
      const job = originalJob(target, await port.getExecution(id, read.signal));
      read.signal.throwIfAborted();
      if (
        this.disposed ||
        generation !== this.generation ||
        this.value.sessionId !== target.sessionId ||
        this.value.stale ||
        !['planned', 'dispatching', 'running'].includes(job.status) ||
        job.cancelRequestedAt !== null
      )
        return;
      const request = Object.freeze({
        kind: 'execution.cancel' as const,
        expectedStoreId: target.storeId,
        commandId: this.port.nextCommandId(),
        executionId: target.executionId,
      });
      const intent: TuiJobStop = { target, request, phase: 'submitting' };
      this.publish({ jobStops: new Map(this.value.jobStops).set(request.commandId, intent) });
      let phase: TuiJobStop['phase'] = 'unknown';
      try {
        phase = jobStopReceipt(
          intent,
          await (this.port.callers
            ? this.submitCaller(
                {
                  storeId: target.storeId,
                  sessionId: target.sessionId,
                  workspaceId: this.value.snapshot!.view.session.workspaceId,
                },
                request,
              )
            : port.stop(target.sessionId, request)),
        );
      } catch (error) {
        if (error instanceof Error && 'notSubmitted' in error) {
          phase = 'rejected';
          this.publish({ error: error.message });
        }
        if (
          error instanceof ClientError &&
          error.code !== 'mutation_incomplete' &&
          error.status &&
          [400, 401, 403, 404, 409, 410, 413, 422, 429].includes(error.status)
        )
          phase = 'rejected';
      }
      this.publish({
        jobStops: new Map(this.value.jobStops).set(request.commandId, { ...intent, phase }),
      });
    } catch (error) {
      if (!read.signal.aborted && generation === this.generation)
        this.publish({ error: error instanceof Error ? error.message : 'job_stop_prepare_failed' });
    } finally {
      this.jobStopBusy = false;
      this.reads.delete(read);
    }
  }
  async lookupJobStop(sessionId?: string): Promise<boolean> {
    const port = this.port.executions,
      intent = [...this.value.jobStops.values()].find(
        (value) =>
          value.phase === 'unknown' && (!sessionId || value.target.sessionId === sessionId),
      );
    if (!port || !intent || this.jobStopBusy) return false;
    this.executionRead?.abort();
    const read = this.reading();
    this.executionRead = read;
    try {
      const command = await port.getCommand(intent.request.commandId, read.signal);
      read.signal.throwIfAborted();
      const phase = jobStopReceipt(intent, command);
      this.publish({
        jobStops: new Map(this.value.jobStops).set(intent.request.commandId, { ...intent, phase }),
      });
    } catch {
    } finally {
      this.reads.delete(read);
    }
    return true;
  }
  dispose() {
    this.disposed = true;
    if (this.recoveryTimer) clearTimeout(this.recoveryTimer);
    ++this.generation;
    for (const read of this.reads) read.abort();
    this.reads.clear();
    this.listeners.clear();
  }
}
