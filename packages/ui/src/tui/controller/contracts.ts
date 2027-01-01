import type { ModelSettingsView } from '@kite-ai/client';
import {
  type AnswerInteractionRequest,
  type CancelCommandRequest,
  type Command,
  type ExecutionOutputPage,
  type FollowUpCommandRequest,
  type Interaction,
  type Message,
  type ModelOutputSnapshot,
  type PendingInputPage,
  readApprovalOptions,
  type SessionView,
  type StartCommandRequest,
  type SteerCommandRequest,
} from '@kite-ai/client';
import { describePlanReview } from '../../plan-review-answer';
import type { TuiCallerOutcome, TuiCallerPort } from '../caller';
import type { TuiDraftPort, TuiDraftScope } from '../drafts';
import type { TuiChildLog, TuiExecutionPort, TuiJobStop, TuiJobTarget } from '../executions';
import type { TuiExportPort } from '../export';
import type { TuiFileCandidatesPort, TuiFileScope } from '../file-candidates';
import type {
  TuiFileRecoveryPort,
  TuiManagementOutcome,
  TuiManagementPort,
  TuiSessionDeletion,
} from '../management';
import type { TuiMcpOutcome, TuiMcpPort, TuiMcpSnapshot } from '../mcp';
import type { TuiMcpAuthOutcome, TuiMcpAuthPort, TuiMcpAuthStatus } from '../mcp-auth';
import type { TuiMcpConnectionOutcome } from '../mcp-connection';
import type { TuiMcpPromptCommand } from '../mcp-prompts';
import type { TuiMcpReconnectionObservation, TuiMcpReconnectionOutcome } from '../mcp-reconnection';
import type {
  TuiMcpSourceSnapshot as MutationSnapshot,
  TuiMcpSourceApprovalOutcome,
  TuiMcpSourceSnapshot,
} from '../mcp-source';
import type { TuiMcpSourceMutationOutcome } from '../mcp-source-mutation';
import type { TuiMcpToolsState } from '../mcp-tools';
import type { TuiModelOutcome, TuiModelPort } from '../models';
import type { TuiDomainState, TuiDomainUpdate, TuiReadDomain } from '../observation';
import type {
  TuiPermissionOutcome,
  TuiPermissionPort,
  TuiPermissionSnapshot,
} from '../permissions';
import type { TuiPreferencePort, TuiPreferences } from '../preferences';
import type { TuiRecoveryOutcome, TuiRecoveryPort } from '../recovery';
import type { TuiSkillsPort, TuiSkillsSnapshot } from '../skills';
import type { TuiStatusPort, TuiStatusSnapshot } from '../status';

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
  readonly planProgress?: import('../ink/types').AgentPlan;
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
    /** Exact last request provider usage. Not a forecast of current context. */
    context?: {
      source: 'model_input';
      storeId: string;
      sessionId: string;
      runId: string;
      executionId: string;
      modelId: string;
      bodyHash: string;
      reportedInputTokens?: number;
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
      forecastUnavailable?: true;
      lastActualInput?: { executionId: string; inputTokens: number };
      estimatedInputTokens: number;
      totalInputTokens: number;
      baselineExecutionId?: string;
      modelBindingDigest?: string;
      contextWindowTokens?: number;
      usableInputTokens?: number;
      utilization?: number;
    };
    usage?: {
      scope?: 'session' | 'observed';
      inputTokens?: number;
      outputTokens?: number;
      cachedInputTokens?: number;
      reportedCache?: {
        inputTokens: number;
        cachedInputTokens: number;
        executionCount: number;
        missingCount: number;
      };
      executionCount: number;
      missingInputCount?: number;
      missingOutputCount?: number;
    };
  };
}
export function freezeIntent<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    for (const part of Object.values(value)) freezeIntent(part);
    Object.freeze(value);
  }
  return value;
}
export interface TuiPort {
  onboarding?: import('../onboarding').TuiOnboardingPort;
  preferences?: TuiPreferencePort;
  models?: TuiModelPort;
  mcp?: TuiMcpPort;
  mcpAuth?: TuiMcpAuthPort;
  drafts?: TuiDraftPort;
  fileCandidates?: TuiFileCandidatesPort;
  callers?: TuiCallerPort;
  exportLoadedText?: TuiExportPort;
  exportImage?: (sessionId: string, name: string, signal: AbortSignal) => Promise<{ path: string }>;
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

export interface TuiStartSubmission {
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
  sessionModelId?: string;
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
export function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
export function interactionAnswer(
  card: Interaction,
  text: string,
): NonNullable<Interaction['answer']> | undefined {
  if (card.state !== 'pending') return undefined;
  if (card.kind === 'approval') {
    if (text === 'deny') return { kind: 'approval', decision: 'deny' };
    const options = readApprovalOptions(card.request, card);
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
export function sessionSnapshotReadFailed(state: TuiState): boolean {
  return (
    state.errorSource === 'snapshot' ||
    state.domains?.execution?.error !== undefined ||
    state.domains?.admission?.error !== undefined
  );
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
