import type {
  CallerCommandRequest,
  Command,
  Execution,
  ExtensionCommandRequest,
  FileCheckpointDetail,
  FileCheckpointPage,
  FileCheckpointRecoveryBoundary,
  FileRestoreStatus,
  Interaction,
  InteractionAttachment,
  Message,
  ModelInputPage,
  ModelSettingsOperation,
  ModelSettingsView,
  PermissionMutation,
  ProviderSettingsRequest,
  Run,
  SelectContextRequest,
  SelectedContextPage,
  Session,
  SessionDirectoryActivity,
  SessionView,
  StartCommandRequest,
  Workspace,
  WorkspaceRemoval,
} from '@kite-ai/client';
import type { FileRecoveryIntent } from '@kite-ai/client/file-recovery-intent';
import type { DialogLanguage } from '@kite-ai/i18n/locale';
import type {
  TrajectoryEvidenceChunk,
  TrajectoryEvidenceCloseRequest,
  TrajectoryEvidenceDescriptor,
  TrajectoryEvidenceOpen,
  TrajectoryEvidenceReadRequest,
  TrajectoryPage,
  TrajectoryReadRequest,
  TrajectoryScope,
  TrajectorySnapshot,
} from '@kite-ai/trajectory';
import type { NativeBackgroundRequest, NativeBackgroundResult } from './background-bridge';
import type {
  BrowserAnnotationReceiptRef,
  BrowserDraftDocument,
  BrowserSavedAnnotation,
} from './browser-annotation-content';
import type {
  ContextSubmission,
  DesktopPermissionFacts,
  DesktopPermissionModeFacts,
  InteractionAnswerSubmission,
  PermissionSubmission,
} from './controller';
import type { NativeExtensionsRequest, NativeExtensionsResult } from './extensions-bridge';
import type {
  DesktopFileApplications,
  NativeFileChangeDetail,
  NativeFileChangePage,
  NativeFileChangeRequest,
  NativeFileTargetPage,
} from './file-changes-bridge';
import type { InputMetadata, InputRequest } from './input';
import type { NativeInputFileResult, NativeInputImageRequest } from './input-images-bridge';
import type { NativeInputQueueRequest, NativeInputQueueResult } from './input-queue-bridge';
import type {
  NativeInteractionHistoryPage,
  NativeInteractionHistoryRequest,
} from './interaction-history-bridge';
import type { NativeJobOutputPage, NativeJobOutputRequest } from './job-output-bridge';
import type {
  NativeMcpRequest,
  NativeMcpResult,
  NativeMcpSubmission,
  NativeUserMcpRequest,
  NativeUserMcpResult,
  NativeUserMcpSubmission,
} from './mcp-bridge';
import type { NativeBrowserBridge } from './native-browser-bridge';
import type { NativeWindowMenuBridge } from './native-menu-bridge';
import type { NativeModelPreferenceBridge } from './native-model-preference-bridge';
import type { NativePlanModeBridge } from './native-plan-mode';
import type {
  NativePlanProgressRequest,
  NativePlanProgressResult,
} from './native-plan-progress-bridge';
import type {
  NativePreviewLayoutIdentity,
  NativePreviewLayoutRequest,
} from './native-preview-layout-bridge';
import type { NativeTraceRequest, NativeTraceResult } from './native-trace-bridge';
import type { NativeTrajectoryFileBridge } from './native-trajectory-file-bridge';
import type { NativeSearchRequest, NativeSearchResult } from './native-web-search-bridge';
import type {
  NativeOutputRequest,
  NativeOutputResult,
  OutputDraftFile,
} from './output-files-bridge';
import {
  decodePluginProgress,
  type NativePluginProgress,
  type NativePluginRequest,
  type NativePluginResult,
} from './plugin-bridge';
import type {
  NativeDraftReferencesRequest,
  NativeDraftReferencesResult,
  NativePromptReferencesRequest,
  NativePromptReferencesResult,
} from './prompt-references-bridge';
import type { NativeScheduledRequest, NativeScheduledResult } from './scheduled-bridge';
import type {
  NativeSkillMarketplaceRequest,
  NativeSkillMarketplaceResult,
} from './skill-marketplace-contract';
import type {
  NativeSkillDocument,
  NativeSkillEnablementRequest,
  NativeSkillsPage,
  NativeSkillsRequest,
} from './skills-bridge';
import type {
  NativeContextUsagePage,
  NativeModelUsagePage,
  NativeRunFact,
  NativeToolExecution,
  NativeToolMessagePage,
  NativeToolMessageRequest,
  NativeToolRunPage,
} from './tool-messages-bridge';
import type { VisualHistoryPage, VisualHistoryRequest } from './visualize/bridge';
import type {
  NativeWorkspaceChangeDetail,
  NativeWorkspaceChangeEvent,
  NativeWorkspaceChangeLineStats,
  NativeWorkspaceChangePage,
  NativeWorkspaceChangeRequest,
  NativeWorkspaceChangeWorktrees,
} from './workspace-changes-bridge';

export type * from './background-bridge';
export type * from './file-changes-bridge';
export type * from './input-images-bridge';
export type * from './input-queue-bridge';
export type * from './interaction-history-bridge';
export type * from './job-output-bridge';
export type * from './mcp-bridge';
export type * from './skills-bridge';
export type * from './workspace-changes-bridge';

export type NativeAnswerMetadata = {
  /** Null starts a follow-up. Missing means no verified delivery route. */
  deliveryTargetRunId?: string | null;
  scope: {
    storeId: string;
    sessionId: string;
    workspaceId: string;
    contextSelectionId: string;
  };
  subjectId: string;
  interaction: Pick<Interaction, 'id' | 'revision' | 'kind'> &
    Partial<Pick<Interaction, 'sessionId' | 'inputDigest'>>;
  request: {
    expectedStoreId: string;
    commandId: string;
    expectedRevision: string;
  };
  bodyDigest: string;
  requestDigest: string;
  phase: 'submitting' | 'unknown' | 'accepted' | 'failed';
  association: 'current' | 'unavailable';
};

export const nativeChannel = 'kite:native:request';
export const recentConversationWindowRows = 24;

export function recentHistoryAfterSeq(upperSeq: string) {
  const upper = BigInt(upperSeq);
  return upper > 320n ? String(upper - 48n) : undefined;
}
export const nativeEventChannel = 'kite:native:changed';
export const nativeThemeChannel = 'kite:native:theme';
export const nativeClipboardChannel = 'kite:native:clipboard';
export const nativeWindowMaximizeChannel = 'kite:native:window-maximize';
export const nativeWindowAppearanceChannel = 'kite:native:window-appearance';
export const nativeFullPermissionConfirmationChannel = 'kite:native:full-permission-confirmation';
export const nativeFullPermissionConfirmationCancelChannel =
  'kite:native:full-permission-confirmation-cancel';
export const nativeStartupStatusChannel = 'kite:native:startup-status';
export const nativeStartupDiagnosticSaveChannel = 'kite:native:startup-diagnostic-save';
export type NativeStartupStatus = { readonly diagnosticAvailable: boolean };
export type NativeStartupReply =
  | { ok: true; value: NativeStartupStatus | boolean }
  | { ok: false; code: string };
export interface NativeStartupBridge {
  startupStatus(): Promise<NativeStartupStatus>;
  saveStartupDiagnostic(): Promise<boolean>;
}
export type NativeThemePreference = 'dark' | 'light' | 'system';
/** Window appearance is a host port, independent of the Service observation. */
export interface NativeThemeBridge {
  setTheme(preference: NativeThemePreference): Promise<void>;
}
export interface NativeWindowBridge
  extends Partial<import('./desktop-update-bridge').DesktopUpdateBridge> {
  getPageZoomFactor?(): number;
  writeClipboardText(text: string): Promise<void>;
  writeClipboardImage(width: number, height: number, bgra: Uint8Array): Promise<void>;
  toggleWindowMaximize(): Promise<void>;
  getWindowAppearance(): Promise<NativeWindowAppearance>;
  confirmFullPermission(input: NativeFullPermissionConfirmationRequest): Promise<boolean>;
  cancelFullPermissionConfirmation(requestId: string): void;
}
export type NativeFullPermissionConfirmationRequest = {
  requestId: string;
  language: DialogLanguage;
};
export type NativeFullPermissionConfirmationReply =
  | { ok: true; value: boolean }
  | { ok: false; code: string };
export type NativeWindowAppearance = {
  readonly backgroundMaterial: 'mica' | 'acrylic' | 'vibrancy' | 'none';
};
export type NativeWindowAppearanceReply =
  | { ok: true; value: NativeWindowAppearance }
  | { ok: false; code: string };
export type NativeCallerCommandRequest = CallerCommandRequest | ExtensionCommandRequest;
export type NativeCallerIntent = {
  queuedReferences?: NativeDraft['references'];
  referenceSpan?: readonly [number, number];
  scope: { storeId: string; sessionId: string; workspaceId: string };
  subjectId: string;
  request: NativeCallerCommandRequest;
  target: {
    kind: 'session' | 'run' | 'after_run' | 'command' | 'execution';
    id: string | null;
    contextSelectionId?: string;
  };
  bodyDigest: string;
  requestDigest: string;
  draft?: {
    id: string;
    revision: string;
    textDigest: string;
    browserAnnotations?: readonly BrowserAnnotationReceiptRef[];
    promptTextDigest?: string;
    projectionDigest?: string;
  };
};
export type NativeCallerRecord = {
  intent: NativeCallerIntent;
  phase: 'submitting' | 'unknown' | 'accepted' | 'applied' | 'rejected';
};
export type NativeCallerMetadata = Omit<NativeCallerIntent, 'request' | 'queuedReferences'> & {
  attachmentRecovery?: import('./input-images-bridge').NativeAttachmentRecovery;
  attachmentDraft?: { sessionId: string; workspaceId: string; revision: number; ids: string[] };
  request: Pick<NativeCallerCommandRequest, 'kind' | 'commandId' | 'expectedStoreId'> & {
    queuedInputCommandId?: string;
    extensionId?: string;
    actionId?: string;
  };
  phase: NativeCallerRecord['phase'];
  /** Set only after Main checks a rejected queue input's original public receipt. */
  withdrawn?: boolean;
};
export type NativeCallerBody = {
  kind: 'caller.body';
  commandId: string;
  readId: string;
  bodyDigest: string;
  offset: number;
  nextOffset: number;
  eof: boolean;
  data: string;
  bodyBytes: number;
};
/** Readonly execution projection. It cannot authorize input, answers, or cancellation. */
export type NativeExecutionObservation = {
  readonly generation: number;
  readonly storeId: string;
  readonly sessionId: string;
  readonly workspaceId: string;
  readonly viewSelection: number;
  readonly historyEpoch: number;
  readonly observedCursor: string;
  readonly phase: 'fresh' | 'refreshing' | 'unavailable';
  readonly session: Session;
  readonly runs: readonly Run[];
  readonly executions: readonly NativeToolExecution[];
  /** Scoped wake hints, not Job result evidence. */
  readonly finishedShellJobs?: readonly (readonly [executionId: string, eventCursor: string])[];
  readonly compressionProgress?: SessionView['compressionProgress'];
  readonly compressionContextUsage?: SessionView['compressionContextUsage'];
  readonly sessionUsage?: SessionView['sessionUsage'];
};
export type NativeSelection = {
  readonly workspaceGit?: import('./workspace-changes-bridge').NativeWorkspaceGitStatus;
  /** Main has observed an accepted startup worktree for this exact session. */
  readonly workspaceChangePairSupported?: true;
  readonly canReadInputQueue?: boolean;
  readonly canReadExtensions?: boolean;
  readonly canInvokeExtensions?: boolean;
  readonly canReadSkills?: boolean;
  readonly canReadContext?: boolean;
  readonly canReadModelOutput: boolean;
  readonly canReadWebSearchEvidence?: boolean;
  readonly canReadHistoryPreviews?: boolean;
  readonly historyTracked?: boolean;
  readonly canReadConversationWindow?: boolean;
  readonly canReadModelInput?: boolean;
  readonly canReadTrajectory?: boolean;
  readonly permissionUnavailable?: boolean;
  readonly permissionModeRefreshing?: boolean;
  readonly workspaceUnavailable?: boolean;
  readonly viewLoading?: boolean;
  readonly viewGeneration: number;
  readonly viewSelection?: number;
  /** Same-View durable history watermark, only when the Service supports message_changes. */
  readonly historyCursor?: string;
  /** Wakeup head may lead the metadata View; it is never a baseline or an SSE ACK. */
  readonly historyTargetCursor?: string;
  readonly storeId: string;
  readonly session: Session;
  readonly forkOrigin?: SessionView['forkOrigin'];
  readonly forkModel?: SessionView['forkModel'];
  readonly runs: readonly Run[];
  readonly activeCommand?: Command;
  readonly compressionProgress?: SessionView['compressionProgress'];
  readonly compressionContextUsage?: SessionView['compressionContextUsage'];
  readonly sessionUsage?: SessionView['sessionUsage'];
  /** Same-View compression metadata, without summary bytes, while history catches up. */
  readonly compressionMessages?: readonly Message[];
  readonly executions: readonly Execution[];
  readonly interactions: readonly Interaction[];
  readonly interactionsAfterId: string | null;
  readonly permissions?: DesktopPermissionFacts;
  readonly permissionModeFacts?: DesktopPermissionModeFacts;
};
/** Current settings forms only need the selected session identity. */
export type NativeSettingsSelection = Pick<NativeSelection, 'storeId' | 'viewSelection'> & {
  session: Pick<NativeSelection['session'], 'id'>;
};
export type NativeDraft = {
  unavailableReferenceIds?: readonly string[];
  references?: readonly import('./content-references').ContentReference[];
  outputFiles?: readonly OutputDraftFile[];
  id: string;
  storeId: string;
  workspaceId: string;
  rootSessionId: string;
  revision: number;
  content: string;
  browserAnnotations?: readonly BrowserSavedAnnotation[];
  annotationImageOffset?: number;
  /** Current-process proof of the committed receipt that cleared this exact revision. */
  consumedFrom?: { commandId: string; revision: number };
  association?: 'current' | 'unavailable';
};
export type NativeCreation = {
  input: {
    expectedStoreId: string;
    workspaceId: string;
    commandId: string;
    sessionId: string;
    title: string;
    firstInputCommandId?: string;
  };
  phase: 'pending' | 'unknown' | 'created' | 'rejected';
  code?: string;
};
export type NativeBranchFacts = {
  kind: 'conversation.branch';
  switchIssue?:
    | 'cleanup'
    | 'busy'
    | 'changed'
    | 'failed'
    | 'root'
    | 'missing'
    | 'unknown'
    | 'protected';
  storeId: string;
  workspaceId: string;
  repository: boolean;
  /** A Git repository may have a symbolic branch name before HEAD resolves to a commit. */
  hasHead?: boolean;
  worktreeAvailable?: boolean;
  current?: string;
  branches: readonly string[];
  label: string;
};
export type NativeConversationResult = {
  kind: 'conversation';
  commandId: string;
  phase: 'sending' | 'accepted' | 'failed' | 'unknown';
  stage: 'create' | 'permission' | 'input';
  creation?: NativeCreation;
  input?: InputMetadata;
  permissionCommandId?: string;
  firstInputRetryToken?: string;
  worktree?: {
    branch: string;
    status: 'creating' | 'cancelling' | 'cleaning' | 'created' | 'cancelled' | 'failed';
    continuation?: { commandId: string; switched?: true };
  };
  code?: string;
};
export type NativeRecommendedModel = { modelId: string; reasoningEffort?: NativeReasoningEffort };
export type NativeShellPreference = 'auto' | 'git-bash' | 'powershell';
export type NativeWorktreeSettingsFacts = {
  kind: 'settings.general.worktree';
  storeId: string;
  customDirectory: string | null;
  defaultDirectory: string;
};

export type NativeShellSettingsFacts = {
  kind: 'settings.general.shell';
  storeId: string;
  preference: NativeShellPreference;
  automatic: 'git-bash' | 'powershell' | null;
  gitBashAvailable: boolean;
  powerShellAvailable: boolean;
  powerShellVersion: string | null;
};

export type NativeProviderEfforts = Extract<
  ModelSettingsOperation,
  { kind: 'providerEfforts' }
>['choices'];
export type NativeModelSettingsFacts = {
  kind: 'settings.models';
  observationId: number;
  storeId: string;
  scope: 'user' | 'workspace';
  workspaceId?: string;
  canWrite: boolean;
  errors: string[];

  providerEfforts?: ModelSettingsView['providerEfforts'];
  selectedModelId?: string;
  recommendedModel?: NativeRecommendedModel;
  models: {
    id: string;
    provider?: string;
    protocol?: 'chat-completions' | 'responses';
    model?: string;
    alias?: string;
    modelBindingDigest?: string;
    contextWindowTokens?: number;
    connectionId?: string;
    contextWindowDefaultTokens?: number;
    contextWindowEditable?: boolean;
    enabled: boolean;
    configured: boolean;
    reasoningEffort?: NativeReasoningEffort | null;
    reasoningEffortChoices?: NativeReasoningEffort[];
    diagnostics: string[];
  }[];
};
export type NativeReasoningEffort =
  | 'none'
  | 'minimal'
  | 'low'
  | 'medium'
  | 'high'
  | 'xhigh'
  | 'max'
  | 'ultar';
export type NativeProvider = 'openai' | 'deepseek' | 'compatible' | 'ollama' | 'codex';
export type NativeProviderOperation = ProviderSettingsRequest['operation'];
export type NativeProviderDiscoveryOperation = Omit<
  NativeProviderOperation,
  | 'kind'
  | 'name'
  | 'modelNames'
  | 'removeModelNames'
  | 'initialModelSettings'
  | 'modelChanges'
  | 'effortChoices'
>;
export type NativeProviderDirectory = {
  kind: 'settings.providers.directory';
  modelNames: string[];
};
export type NativeProviderSettingsFacts = {
  kind: 'settings.providers';
  observationId: number;
  storeId: string;
  canWrite: boolean;
  errors: string[];
  providers: {
    id: NativeProvider;
    label: string;
    defaultBaseURL: string;
    requiresCredential: boolean;
    connections: {
      id: string;
      name?: string;
      modelIds?: string[];
      scheduledTaskNames?: string[];
      protocol?: 'chat-completions' | 'responses';
      baseURL: string;
      hasCredential: boolean;
      credentialReadiness?: 'available' | 'not_required' | 'unavailable';
      modelNames: string[];
      canWrite: boolean;
    }[];
  }[];
};
export type NativeProviderSubmission = {
  kind: 'settings.providers.submission';
  commandId: string;
  storeId: string;
  observationId: number;
  operation: NativeProviderOperation;
  phase: 'submitting' | 'unknown' | 'applied' | 'failed';
  credentialState?: 'unchanged' | 'stored' | 'outcome_unknown';
  configurationState?: 'not_attempted' | 'published' | 'outcome_unknown';
  error?: string;
};
export type NativeModelSettingsSubmission = {
  kind: 'settings.models.submission';
  commandId: string;
  storeId: string;
  scope: 'user' | 'workspace';
  workspaceId?: string;
  observationId: number;
  operation: Extract<
    ModelSettingsOperation,
    { kind: 'enabled' | 'contextWindow' | 'providerEfforts' }
  >;
  phase: 'submitting' | 'unknown' | 'applied' | 'failed';
  error?: string;
};
export type NativeContextResults = {
  startIndex: number;
  nextIndex: number | null;
  total: number;
  executions: readonly Execution[];
};
export type NativeContextResultFacts = {
  observationId: number;
  historicalResults: NativeContextResults;
};
export type NativeContextFacts = NativeContextResultFacts & {
  page: SelectedContextPage;
};
export type NativeCompressionSubmission = {
  kind: 'compress' | 'reset';
  sessionId: string;
  rootSessionId: string;
  phase: 'saved' | 'submitting' | 'unknown' | 'accepted' | 'applied' | 'failed';
  intent: {
    expectedStoreId: string;
    commandId: string;
    expectedContextSelectionId: string;
    expectedCompressionId: string | null;
    focusBytes: number;
    focusHash: string;
    modelId?: string;
    reasoningEffort?: NativeReasoningEffort;
  };
  command?: Command;
  run?: Run;
  error?: string;
};
export type NativeSessionFacts = { observationId: number; session: Session };
export type NativeSessionSubmission = {
  kind: 'fork' | 'rename' | 'delete';
  source?: 'directory' | 'message';
  label?: string;
  phase: 'saved' | 'submitting' | 'unknown' | 'applied' | 'failed';
  sessionId: string;
  workspaceId: string;
  intent: {
    expectedStoreId: string;
    commandId: string;
    ifRevision: string;
    expectedContextSelectionId: string;
    title?: string;
    newSessionId?: string;
    boundary?: { messageId: string; seq: string };
    desktop?: { model?: NativeRecommendedModel };
  };
  error?: string;
  newSessionId?: string;
  omittedExtensionState?: boolean;
  stopConfirmed?: false;
  session?: Session;
};

export function isPendingSessionMutation(phase: NativeSessionSubmission['phase']): boolean {
  return phase === 'saved' || phase === 'submitting' || phase === 'unknown';
}

export type NativeRecoveryReports = {
  kind: 'recovery.reports';
  storeId: string;
  sessionId: string;
  reports: { commandId: string; definitionId: string; createdAt?: number }[];
};
export type NativeRecoveryFacts = {
  observationId: number;
  storeId: string;
  sessionId: string;
  kind: 'run' | 'report' | 'interrupt';
  targetId?: string;
  originalCommandId?: string;
};
export type NativeRecoverySubmission = NativeRecoveryFacts & {
  commandId: string;
  phase:
    | 'submitting'
    | 'accepted'
    | 'resumed'
    | 'interrupted'
    | 'suppressed'
    | 'deferred'
    | 'failed'
    | 'outcome_unknown';
  command?: Command;
  run?: Run;
  error?: string;
};
export type NativeRecoveryIntent = Omit<NativeRecoverySubmission, 'command' | 'run'>;
export type NativeFileRecoveryObservation = {
  kind: 'fileRecovery.observation';
  observationId: number;
  inputRevision: number;
  detail: FileCheckpointDetail;
  boundary: FileCheckpointRecoveryBoundary;
};
export type NativeDirectoryPageAction =
  | { kind: 'workspaces.more' }
  | {
      kind: 'workspace.open' | 'workspace.close' | 'sessions.more';
      workspaceId: string;
    };
export type ArchivedChat = {
  id: string;
  workspaceId: string;
  project: string;
  title: string;
  updatedAt?: number;
};
export type NativeArchivePage = {
  kind: 'settings.archive';
  storeId: string;
  revision: number;
  canDelete: boolean;
  rows: ArchivedChat[];
  nextOffset?: number;
};
export type NativeDirectory = {
  paging?: {
    /** Publication order within this caller, independent of Store change cursors. */
    revision?: number;
    workspacesMore: boolean;
    workspaces: readonly { workspaceId: string; more: boolean }[];
  };
  canStartProjectless?: boolean;
  storeId: string;
  canManageSessions?: boolean;
  canConfigureWorktrees?: boolean;
  canRenameWorkspaces?: boolean;
  canReadWebSearchSettings?: boolean;
  /** Main's persisted local read receipts, independent of the renderer origin. */
  readTurns?: readonly (readonly [string, string])[];
  sessionSidebar?: import('./native-session-sidebar-bridge').NativeSessionSidebarLayout;
  workspaces: (Workspace & { rootUnavailable?: boolean })[];
  sessions: (Session & {
    activity?: SessionDirectoryActivity;
    /** Historical create provenance, only for returning to a visible source conversation. */
    worktreeSource?: { sessionId: string; workspaceId: string };
  })[];
  unavailable?: boolean;
};
export type NativeWorkspaceRemoval = {
  kind: 'workspace.removal';
  storeId: string;
  workspaceId: string;
  label: string;
  commandId?: string;
  phase: 'cancelled' | 'submitting' | 'unknown' | 'applied' | 'failed';
  receipt?: WorkspaceRemoval;
  error?: string;
};
export type NativeWorktreePreparation = {
  result: NativeConversationResult;
  creation: NativeCreation['input'];
  worktree: { branch?: string };
  workspaceId: string;
  draftIdentity?: Pick<NativeDraft, 'id' | 'revision'>;
  attachmentRevision?: number;
  attachmentSessionId?: string;
  hasAttachments?: boolean;
};
/** Applied settings commands are observations, not new mutation authority. */
export type NativeSettingsCommit = {
  generation: number;
  storeId: string;
  commandIds: readonly string[];
};
export type NativeState = {
  /** Display only, while the first send is waiting for its selected view. */
  readonly firstRun?: NativeRunFact;
  readonly conversationWorktrees?: readonly (NonNullable<NativeConversationResult['worktree']> & {
    commandId: string;
    sessionId: string;
    workspaceId: string;
    requestSubmitted?: boolean;
    failedImages?: readonly { name: string }[];
    gitCommands?: {
      readonly add: readonly string[];
      readonly checkout: readonly string[];
      readonly verified: boolean;
      readonly results?: Partial<
        Record<
          'add' | 'checkout',
          {
            readonly exitCode: number | null;
            readonly stdout: string;
            readonly stderr: string;
            readonly truncated: boolean;
            readonly running?: true;
          }
        >
      >;
    };
    reason?: string;
  })[];
  readonly worktreePreparation?: NativeWorktreePreparation & { draft: NativeDraft };
  readonly worktreePreparations?: readonly NativeWorktreePreparation[];
  /** Start of the current Electron Main lifetime, including renderer or Service reconnects. */
  readonly pendingAttachmentDrafts?: boolean;
  /** Main-owned paired Service shares this computer; not a permission grant. */
  readonly localFileReferences?: boolean;
  readonly workspaceRemovalSubmissions?: readonly NativeWorkspaceRemoval[];
  readonly workspaceRemovalUnavailable?: boolean;
  readonly environmentRevision?: number;
  readonly promptReferenceRevision?: number;
  readonly pluginCatalogueRevision?: number;
  /** Invalidations within the selected root, independent of unrelated background sessions. */
  readonly selectedEnvironmentRevision?: number;
  readonly outputFilesRevision?: number;
  readonly outputLibraryRevision?: number;
  readonly outputFilesDisplay?: import('./output-files-bridge').NativeOutputDisplayState;
  /** Read admission remains available while same-selection metadata is merely refreshing. */
  readonly environmentReadUnavailable?: boolean;
  /** The current target for independently verified child previews and message changes. */
  readonly environmentChildReading?: {
    storeId: string;
    rootSessionId: string;
    viewSelection: number;
  };
  readonly directory?: NativeDirectory;
  readonly backgroundUnavailable?: boolean;
  readonly generation: number;
  readonly fileRecoverySubmissions?: readonly FileRecoveryIntent[];
  readonly recoverySubmissions?: readonly NativeRecoverySubmission[];
  readonly historyEpoch?: number;
  readonly selection?: NativeSelection;
  /** Latest selection closed by a confirmed deletion in this generation. */
  readonly removedSelection?: { storeId: string; sessionId: string; workspaceId: string };
  readonly executionObservation?: NativeExecutionObservation;
  readonly creationSubmissions: readonly NativeCreation[];
  readonly inputSubmissions: readonly InputMetadata[];
  readonly callerSubmissions?: readonly NativeCallerMetadata[];
  readonly callerUnavailable?: boolean;
  readonly contextSubmissions?: readonly ContextSubmission[];
  readonly compressionSubmissions?: readonly NativeCompressionSubmission[];
  readonly sessionSubmissions?: readonly NativeSessionSubmission[];
  readonly modelSettingsSubmissions?: readonly NativeModelSettingsSubmission[];
  readonly providerSettingsSubmissions?: readonly NativeProviderSubmission[];
  readonly mcpSubmissions?: readonly NativeMcpSubmission[];
  readonly userMcpSubmissions?: readonly NativeUserMcpSubmission[];
  readonly mcpUnavailable?: boolean;
  readonly permissionSubmissions: readonly PermissionSubmission[];
  readonly interactionSubmissions: readonly InteractionAnswerSubmission[];
  readonly answerSubmissions?: readonly NativeAnswerMetadata[];
  readonly answerUnavailable?: boolean;
};
export type NativeHistoryChange = {
  readonly kind: 'messages.changed';
  readonly generation: number;
  readonly storeId: string;
  readonly sessionId: string;
  readonly viewSelection: number;
  readonly historyEpoch: number;
  readonly cursor: string;
};

export type NativeShellOutputChange = Omit<NativeHistoryChange, 'kind'> & {
  readonly kind: 'shellOutput.changed';
  readonly executionId: string;
};

/** A display-only confirmation for a previously completed reading. */
export type NativeHistoryChecked = Omit<NativeHistoryChange, 'kind'> & {
  readonly kind: 'history.checked';
  readonly activationId: number;
  readonly contextSelectionId: string;
  readonly upperSeq: string;
};
export type NativeTreeRemovalStarted = {
  readonly kind: 'settings.storage.removing';
  readonly generation: number;
  readonly expectedStoreId: string;
  readonly commandId: string;
};
export type NativeEvent =
  | NativeTreeRemovalStarted
  | NativeHistoryChecked
  | { readonly kind: 'environment.changed'; readonly generation: number; readonly revision: number }
  | NativeWorkspaceChangeEvent
  | NativePluginProgress
  | NativeHistoryChange
  | NativeShellOutputChange
  | {
      readonly kind: 'history.invalidated' | 'planMode.closed';
      readonly generation: number;
      readonly storeId: string;
      readonly sessionId: string;
    }
  | {
      readonly kind: 'question.deliveryRejected';
      readonly answerCommandId?: string;
      readonly generation: number;
      readonly storeId: string;
      readonly sessionId: string;
    }
  | {
      readonly kind: 'context.estimateReady';
      readonly generation: number;
      readonly storeId: string;
      readonly sessionId: string;
    }
  | { readonly generation: number; readonly kind: 'changed' }
  | { readonly kind: 'lifecycle'; readonly phase: 'quitting' | 'active' };

export function decodeNativeEvent(value: unknown): NativeEvent | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return;
  if ('kind' in value && value.kind === 'environment.changed') {
    const event = value as Partial<Extract<NativeEvent, { kind: 'environment.changed' }>>;
    if (
      Object.keys(value).length === 3 &&
      Number.isSafeInteger(event.generation) &&
      event.generation! >= 1 &&
      Number.isSafeInteger(event.revision) &&
      event.revision! >= 1
    )
      return { kind: value.kind, generation: event.generation!, revision: event.revision! };
    return;
  }
  if ('kind' in value && value.kind === 'settings.storage.removing') {
    const event = value as Partial<NativeTreeRemovalStarted>;
    if (
      Object.keys(value).length !== 4 ||
      !Number.isSafeInteger(event.generation) ||
      event.generation! < 1 ||
      typeof event.expectedStoreId !== 'string' ||
      !/^[A-Za-z0-9_-]{1,128}$/.test(event.expectedStoreId) ||
      typeof event.commandId !== 'string' ||
      !/^[A-Za-z0-9_-]{1,128}$/.test(event.commandId)
    )
      return;
    return {
      kind: value.kind,
      generation: event.generation!,
      expectedStoreId: event.expectedStoreId,
      commandId: event.commandId,
    };
  }
  if ('kind' in value && value.kind === 'settings.plugins.progress')
    return decodePluginProgress(value);
  if (
    'kind' in value &&
    (value.kind === 'planMode.closed' ||
      value.kind === 'question.deliveryRejected' ||
      value.kind === 'history.invalidated' ||
      value.kind === 'context.estimateReady')
  ) {
    type ScopedEvent = Extract<
      NativeEvent,
      {
        kind:
          | 'history.invalidated'
          | 'planMode.closed'
          | 'question.deliveryRejected'
          | 'context.estimateReady';
      }
    >;
    const event = value as Partial<ScopedEvent>;
    const id = /^[A-Za-z0-9_.:/-]{1,128}$/;
    const hasAnswer = event.kind === 'question.deliveryRejected' && 'answerCommandId' in event;
    if (hasAnswer && (typeof event.answerCommandId !== 'string' || !id.test(event.answerCommandId)))
      return;
    if (
      Object.keys(event).length === (hasAnswer ? 5 : 4) &&
      Number.isSafeInteger(event.generation) &&
      event.generation! >= 1 &&
      typeof event.storeId === 'string' &&
      id.test(event.storeId) &&
      typeof event.sessionId === 'string' &&
      id.test(event.sessionId)
    )
      return event as ScopedEvent;
    return;
  }
  if (
    'kind' in value &&
    (value.kind === 'messages.changed' ||
      value.kind === 'shellOutput.changed' ||
      value.kind === 'history.checked')
  ) {
    const event = value as Partial<
      NativeHistoryChange | NativeShellOutputChange | NativeHistoryChecked
    >;
    const shell = value.kind === 'shellOutput.changed';
    const checked = value.kind === 'history.checked';
    if (
      Object.keys(event).length !== (checked ? 10 : shell ? 8 : 7) ||
      (checked &&
        (event.kind !== 'history.checked' ||
          !Number.isSafeInteger(event.activationId) ||
          event.activationId! < 1 ||
          typeof event.contextSelectionId !== 'string' ||
          !event.contextSelectionId ||
          typeof event.upperSeq !== 'string' ||
          !/^[0-9]{1,19}$/.test(event.upperSeq))) ||
      (shell &&
        (!('executionId' in event) ||
          typeof event.executionId !== 'string' ||
          event.executionId.length < 1 ||
          event.executionId.length > 256)) ||
      !Number.isSafeInteger(event.generation) ||
      event.generation! < 1 ||
      !Number.isSafeInteger(event.viewSelection) ||
      event.viewSelection! < 1 ||
      !Number.isSafeInteger(event.historyEpoch) ||
      event.historyEpoch! < 0 ||
      typeof event.storeId !== 'string' ||
      !event.storeId ||
      typeof event.sessionId !== 'string' ||
      !event.sessionId ||
      typeof event.cursor !== 'string' ||
      !/^[1-9][0-9]{0,18}$/.test(event.cursor) ||
      BigInt(event.cursor) > 9223372036854775807n
    )
      return;
    return event as NativeHistoryChange | NativeShellOutputChange | NativeHistoryChecked;
  }
  if ('kind' in value && value.kind === 'workspaceChanges.changed') {
    const event = value as Partial<NativeWorkspaceChangeEvent>;
    const scope = event.scope;
    if (
      !scope ||
      typeof scope !== 'object' ||
      Array.isArray(scope) ||
      !Number.isSafeInteger(event.generation) ||
      event.generation! < 0 ||
      scope.generation !== event.generation ||
      !Number.isSafeInteger(scope.viewSelection) ||
      scope.viewSelection < 1 ||
      typeof event.readId !== 'string' ||
      !/^[a-zA-Z0-9_-]{1,128}$/.test(event.readId) ||
      !['storeId', 'sessionId', 'workspaceId'].every(
        (key) =>
          typeof scope[key as keyof typeof scope] === 'string' &&
          (scope[key as keyof typeof scope] as string).length > 0,
      ) ||
      (event.reset !== undefined && event.reset !== true) ||
      Object.keys(event).length !== (event.reset === true ? 5 : 4) ||
      Object.keys(scope).length !== 5
    )
      return;
    return {
      kind: 'workspaceChanges.changed',
      ...(event.reset ? { reset: true } : {}),
      generation: event.generation!,
      readId: event.readId,
      scope: {
        generation: scope.generation,
        viewSelection: scope.viewSelection,
        storeId: scope.storeId,
        sessionId: scope.sessionId,
        workspaceId: scope.workspaceId,
      },
    };
  }
  if (
    'kind' in value &&
    value.kind === 'changed' &&
    'generation' in value &&
    typeof value.generation === 'number' &&
    Number.isSafeInteger(value.generation) &&
    value.generation >= 0
  )
    return { kind: 'changed', generation: value.generation };
  if (
    'kind' in value &&
    value.kind === 'lifecycle' &&
    'phase' in value &&
    (value.phase === 'quitting' || value.phase === 'active') &&
    Object.keys(value).length === 2 &&
    Object.keys(value).every((key) => key === 'kind' || key === 'phase')
  )
    return { kind: 'lifecycle', phase: value.phase };
  return undefined;
}
export type NativeModelBodyOpen<K extends 'modelOutput' | 'modelInput'> = {
  kind: `${K}.opened`;
  readId: string;
  viewGeneration: number;
  viewSelection: number;
  storeId: string;
  sessionId: string;
  executionId: string;
  wireBytes: string;
  bodyHash: string;
  bodyBytes: string;
};
export type NativeModelBodyChunk<K extends 'modelOutput' | 'modelInput'> = {
  kind: `${K}.chunk`;
  readId: string;
  offset: number;
  nextOffset: number;
  eof: boolean;
  data: string;
};
export type NativeModelOutputOpen = NativeModelBodyOpen<'modelOutput'>;
export type NativeModelOutputChunk = NativeModelBodyChunk<'modelOutput'>;
export type NativeAttachmentOpen = {
  kind: 'interactionAttachment.opened';
  readId: string;
  viewGeneration: number;
  viewSelection: number;
  identity: string;
  reference: InteractionAttachment['reference'] & { hash: string };
};
export type NativeAttachmentChunk = {
  kind: 'interactionAttachment.chunk';
  readId: string;
  offset: number;
  nextOffset: number;
  eof: boolean;
  data: string;
};
export type NativeModelInputOpen = NativeModelBodyOpen<'modelInput'>;
export type NativeModelInputChunk = NativeModelBodyChunk<'modelInput'>;
export type NativeRequest =
  | import('./google-workspace-bridge').NativeGoogleWorkspaceRequest
  | import('./message-edit').MessageEditRequest
  | import('./message-edit').MessageEditLookupRequest
  | import('./message-edit').MessageEditCancelRequest
  | NativePromptReferencesRequest
  | NativeDraftReferencesRequest
  | NativeSearchRequest
  | NativeOutputRequest
  | NativeTraceRequest
  | { method: 'trajectory.open'; generation: number; request: TrajectoryScope }
  | {
      method: 'trajectory.events';
      generation: number;
      request: TrajectoryReadRequest;
    }
  | {
      method: 'trajectory.evidence.open';
      generation: number;
      request: TrajectoryEvidenceOpen;
    }
  | {
      method: 'trajectory.evidence.read';
      generation: number;
      request: TrajectoryEvidenceReadRequest;
    }
  | {
      method: 'trajectory.evidence.close';
      generation: number;
      request: TrajectoryEvidenceCloseRequest;
    }
  | { method: 'trajectory.cancel'; generation: number }
  | {
      method: 'session.sidebar.change';
      generation: number;
      expectedStoreId: string;
      sessionId: string;
      change: import('./native-session-sidebar-bridge').NativeSessionSidebarChange;
    }
  | {
      method: 'session.sidebar.section.change';
      generation: number;
      expectedStoreId: string;
      change: import('./native-session-sidebar-bridge').NativeSessionSectionChange;
    }
  | {
      method: 'session.window.open';
      generation: number;
      expectedStoreId: string;
      sessionId: string;
    }
  | {
      method: 'session.markRead';
      generation: number;
      expectedStoreId: string;
      sessionId: string;
      runId: string;
      status: 'completed' | 'failed' | 'cancelled' | 'interrupted';
    }
  | NativeInputQueueRequest
  | NativeInputImageRequest
  | NativeScheduledRequest
  | NativeExtensionsRequest
  | NativePlanProgressRequest
  | VisualHistoryRequest
  | NativeInteractionHistoryRequest
  | NativeToolMessageRequest
  | NativeWorkspaceChangeRequest
  | { method: 'workspaceChanges.worktrees'; generation: number; viewSelection: number }
  | NativeFileChangeRequest
  | NativeBackgroundRequest
  | {
      method: 'settings.skills.project.change';
      generation: number;
      expectedStoreId: string;
      workspaceId: string;
      skillId: string;
      revision: string;
      operation: 'enable' | 'disable' | 'remove';
      target?: string;
    }
  | {
      method: 'settings.skills.project.document';
      generation: number;
      expectedStoreId: string;
      workspaceId: string;
      skillId: string;
      revision: string;
    }
  | {
      method: 'settings.skills.projects';
      refreshWorkspace?: string;
      force?: boolean;
      generation: number;
      expectedStoreId: string;
    }
  | NativeSkillsRequest
  | NativeSkillEnablementRequest
  | NativePluginRequest
  | NativeSkillMarketplaceRequest
  | NativeJobOutputRequest
  | NativeUserMcpRequest
  | NativeMcpRequest
  | {
      method: 'interactions.next';
      generation: number;
      viewGeneration: number;
      afterId: string;
    }
  | { method: 'interactions.close'; generation: number; viewGeneration: number }
  | {
      method: 'settings.archive.read';
      generation: number;
      expectedStoreId: string;
      offset: number;
      revision?: number;
    }
  | {
      method: 'settings.archive.delete';
      generation: number;
      expectedStoreId: string;
      sessionId: string;
      revision: number;
    }
  | {
      method: 'settings.archive.restore';
      generation: number;
      expectedStoreId: string;
      sessionId: string;
      revision: number;
    }
  | import('./storage-usage').StorageRequest
  | { method: 'settings.storage.read'; generation: number; expectedStoreId: string }
  | { method: 'settings.general.mcpTls.read'; generation: number; expectedStoreId: string }
  | {
      method: 'settings.general.mcpTls.save';
      generation: number;
      expectedStoreId: string;
      enabled: boolean;
    }
  | { method: 'settings.general.sandbox.read'; generation: number }
  | { method: 'settings.general.sandbox.enable'; generation: number }
  | { method: 'settings.general.shell.read'; generation: number }
  | { method: 'settings.general.fileApplications.read'; generation: number }
  | { method: 'settings.general.worktree.read'; generation: number }
  | { method: 'settings.general.worktree.pick'; generation: number }
  | { method: 'settings.general.worktree.save'; generation: number; directory: string | null }
  | {
      method: 'settings.general.shell.save';
      generation: number;
      preference: NativeShellPreference;
    }
  | { method: 'settings.models.read'; generation: number; scope: 'user'; afterCommandId?: string }
  | { method: 'input.models.read' | 'conversation.models.read'; generation: number }
  | {
      method: 'conversation.switchBranch';
      generation: number;
      expectedStoreId: string;
      workspaceId: string;
      target: string;
    }
  | { method: 'conversation.branch'; generation: number; workspaceId: string }
  | {
      method: 'conversation.send';
      firstInputRetryToken?: string;
      preparationRevision?: number;
      attachmentRevision?: number;
      attachmentSessionId?: string;
      generation: number;
      creation: NativeCreation['input'];
      intent: StartCommandRequest;
      /** Private preparation only; appended to intent.content when retaining the original draft. */
      draftLineEndings?: string;
      draftDocument?: {
        references?: NativeDraft['references'];
        outputFiles?: NativeDraft['outputFiles'];
        content: string;
        browserAnnotations?: readonly BrowserSavedAnnotation[];
        annotationImageOffset?: number;
      };
      permissionMode?: 'accept_edits' | 'auto' | 'full';
      imageIds?: readonly string[];
      fileIds?: readonly string[];
      targetBranch?: string;
      worktree?: { branch?: string };
      continueFromWorktreeFailure?: string;
    }
  | { method: 'conversation.lookup'; generation: number; commandId: string }
  | {
      method: 'conversation.cancel';
      generation: number;
      commandId: string;
      continueInWorkspace?: true;
    }
  | { method: 'settings.providers.read'; generation: number }
  | { method: 'settings.providers.close'; generation: number }
  | {
      method: 'settings.providers.remove.confirm';
      generation: number;
      observationId: number;
      provider: NativeProvider;
      connectionId: string;
    }
  | {
      method: 'settings.providers.discover';
      generation: number;
      observationId: number;
      readId: string;
      operation: NativeProviderDiscoveryOperation;
      secret?: string;
    }
  | { method: 'settings.providers.discover.cancel'; generation: number; readId: string }
  | {
      method: 'settings.providers.save';
      generation: number;
      observationId: number;
      operation: NativeProviderOperation;
      secret?: string;
    }
  | {
      method: 'settings.providers.lookup';
      generation: number;
      commandId: string;
    }
  | { method: 'settings.models.close'; generation: number }
  | {
      method: 'settings.models.contextWindow';
      generation: number;
      observationId: number;
      modelId: string;
      contextWindowTokens: number | null;
    }
  | {
      method: 'settings.models.providerEfforts';
      generation: number;
      observationId: number;
      connectionId: string;
      choices: NativeProviderEfforts;
    }
  | {
      method: 'settings.models.enabled';
      generation: number;
      observationId: number;
      modelId: string;
      enabled: boolean;
    }
  | { method: 'settings.models.lookup'; generation: number; commandId: string }
  | { method: 'recovery.reports'; generation: number; readId: string }
  | {
      method: 'recovery.prepare';
      generation: number;
      kind: 'run' | 'report' | 'interrupt';
      targetId?: string;
      readId: string;
    }
  | {
      method: 'recovery.submit';
      generation: number;
      observationId: number;
      confirm: boolean;
      modelSelection?: NativeRecommendedModel;
    }
  | {
      method: 'recovery.lookup';
      generation: number;
      commandId: string;
      readId: string;
    }
  | { method: 'recovery.close'; generation: number; readId: string }
  | {
      method: 'fileRecovery.list';
      generation: number;
      readId: string;
      afterKey?: string;
    }
  | {
      method: 'fileRecovery.detail';
      generation: number;
      readId: string;
      pointId: string;
      inputRevision: number;
    }
  | {
      method: 'fileRecovery.status';
      generation: number;
      readId: string;
      pointId: string;
      restoreId: string;
    }
  | {
      method: 'fileRecovery.begin';
      generation: number;
      observationId: number;
      scope: 'session' | 'code' | 'both';
      title: string;
      inputRevision: number;
    }
  | { method: 'fileRecovery.continue'; generation: number; intentId: string }
  | {
      method: 'fileRecovery.lookup';
      generation: number;
      intentId: string;
      readId: string;
    }
  | { method: 'fileRecovery.listSaved'; generation: number }
  | { method: 'fileRecovery.close'; generation: number; readId: string }
  | { method: 'session.observe'; generation: number; sessionId: string }
  | { method: 'session.directory.observe'; generation: number; sessionId: string }
  | { method: 'session.directory.copyMarkdown'; generation: number; sessionId: string }
  | {
      method: 'session.message.fork';
      generation: number;
      sessionId: string;
      messageId: string;
      viewSelection: number;
      historyEpoch: number;
      modelSelection?: NativeRecommendedModel;
    }
  | {
      method: 'session.directory.submit';
      generation: number;
      observationId: number;
      mutation: { kind: 'rename'; title: string } | { kind: 'delete' } | { kind: 'fork' };
    }
  | {
      method: 'session.fork' | 'session.rename';
      generation: number;
      observationId: number;
      title: string;
    }
  | { method: 'session.delete'; generation: number; observationId: number }
  | { method: 'lookupSessionMutation'; generation: number; commandId: string }
  | {
      method: 'context.read' | 'context.next';
      generation: number;
      sessionId: string;
      readId: string;
    }
  | { method: 'context.close'; generation: number; readId: string }
  | {
      method: 'context.results.next';
      generation: number;
      observationId: number;
    }
  | {
      method: 'context.rewind';
      generation: number;
      observationId: number;
      boundary: SelectContextRequest['boundary'];
    }
  | {
      method: 'context.include';
      generation: number;
      observationId: number;
      executionId: string;
      resultRevision: string;
      scope: {
        storeId: string;
        sessionId: string;
        contextSelectionId: string;
        targetRunId?: string;
      };
    }
  | { method: 'lookupContext'; generation: number; commandId: string }
  | {
      method: 'context.compress';
      generation: number;
      observationId: number;
      focus?: string;
      modelId?: string;
      reasoningEffort?: NativeReasoningEffort;
    }
  | {
      method: 'context.compressCurrent';
      generation: number;
      sessionId: string;
      viewSelection: number;
      commandId?: string;
      modelId?: string;
      reasoningEffort?: NativeReasoningEffort;
    }
  | {
      method: 'context.resetCompression';
      generation: number;
      observationId: number;
    }
  | { method: 'lookupCompression'; generation: number; commandId: string }
  | {
      method: 'modelInputs.list';
      generation: number;
      readId: string;
      expectedStoreId: string;
      sessionId: string;
      afterSeq?: string;
      upperSeq?: string;
      limit?: number;
    }
  | { method: 'modelInputs.close'; generation: number; readId: string }
  | {
      method: 'modelInput.open';
      generation: number;
      readId: string;
      expectedStoreId: string;
      sessionId: string;
      executionId: string;
    }
  | {
      method: 'modelInput.read';
      generation: number;
      readId: string;
      offset: number;
      limit: number;
    }
  | { method: 'modelInput.close'; generation: number; readId: string }
  | {
      method: 'reply.preview';
      generation: number;
      viewSelection: number;
      historyEpoch: number;
      expectedStoreId: string;
      sessionId: string;
      messageId: string;
      executionId: string;
      runId: string;
      offset: number;
    }
  | {
      method: 'modelOutput.open';
      generation: number;
      readId: string;
      expectedStoreId: string;
      sessionId: string;
      executionId: string;
      messageId?: string;
    }
  | {
      method: 'modelOutput.read';
      generation: number;
      readId: string;
      offset: number;
      limit: number;
    }
  | { method: 'modelOutput.close'; generation: number; readId: string }
  | {
      method: 'interactionAttachment.open';
      generation: number;
      readId: string;
      key: string;
    }
  | {
      method: 'interactionAttachment.read';
      generation: number;
      readId: string;
      offset: number;
      limit: number;
    }
  | {
      method: 'interactionAttachment.close';
      generation: number;
      readId: string;
    }
  | {
      method: 'attach';
      sidebarPaging?: true;
      restoreSidebarSelection?: { storeId: string; sessionId: string };
    }
  | { method: 'directory.page'; generation: number; action: NativeDirectoryPageAction }
  | { method: 'directory.search'; generation: number }
  | {
      method: 'state' | 'directory' | 'detach' | 'workspace.pick';
      generation: number;
    }
  | {
      method: 'workspace.openProjectFolder';
      generation: number;
      expectedStoreId: string;
      workspaceId: string;
    }
  | { method: 'workspace.remove'; generation: number; workspaceId: string }
  | {
      method: 'workspace.openFolder';
      generation: number;
      viewSelection: number;
      executionRootRevision?: string;
    }
  | {
      method: 'workspace.rename';
      generation: number;
      expectedStoreId: string;
      workspaceId: string;
      name: string;
    }
  | {
      method: 'workspace.removal.lookup';
      generation: number;
      commandId: string;
    }
  | {
      method: 'select';
      generation: number;
      sessionId: string;
      activationId?: number;
    }
  | {
      method: 'createSession';
      generation: number;
      workspaceId: string;
      commandId: string;
      sessionId: string;
      title: string;
      expectedStoreId: string;
    }
  | {
      method: 'messages';
      generation: number;
      expectedStoreId?: string;
      readId?: string;
      sessionId: string;
      afterSeq?: string;
      upperSeq?: string;
      limit?: number;
      previews?: true;
      window?: true;
      beforeSeq?: string;
      /** First page may reconcile a cached reading against the newly admitted View. */
      resume?: { afterCursor: string; upperCursor: string };
      changes?: { afterCursor: string; upperCursor: string };
    }
  | { method: 'messages.close'; generation: number; readId: string }
  | {
      method: 'messages.text';
      generation: number;
      viewSelection: number;
      historyEpoch: number;
      messageId: string;
      offset: string;
    }
  | {
      method: 'execution.result';
      generation: number;
      viewSelection: number;
      historyEpoch: number;
      executionId: string;
      resultRevision: string;
      planMessageId?: string;
    }
  | {
      method: 'submit';
      draftDocument?: BrowserDraftDocument;
      attachmentRevision?: number;
      officeDocument?: BrowserDraftDocument;
      generation: number;
      sessionId: string;
      intent: InputRequest;
      draft?: NativeCallerIntent['draft'];
      imageIds?: readonly string[];
      fileIds?: readonly string[];
    }
  | {
      method: 'caller.prepare';
      generation: number;
      sessionId: string;
      intent: CallerCommandRequest;
      /** Only the pending card the user clicked may authorize an approval stop. */
      approval?: { interactionId: string; revision: string };
      draft?: NativeCallerIntent['draft'];
    }
  | {
      method: 'caller.submit' | 'caller.lookup' | 'caller.clear';
      generation: number;
      commandId: string;
    }
  | { method: 'caller.list'; generation: number }
  | {
      method: 'caller.body';
      generation: number;
      commandId: string;
      readId: string;
      offset: number;
      limit: number;
    }
  | { method: 'caller.close'; generation: number; readId: string }
  | {
      method: 'lookupInput' | 'cancelInput' | 'lookupPermission' | 'lookupInteraction';
      generation: number;
      commandId: string;
    }
  | { method: 'draft.list'; generation: number; afterId?: string }
  | { method: 'draft.original'; generation: number; draftId: string }
  | { method: 'lookupCreation'; generation: number; commandId: string }
  | { method: 'draft.read'; generation: number; sessionId: string; workspaceId?: string }
  | {
      method: 'draft.write';
      workspaceId?: string;
      references?: readonly import('./content-references').ContentReference[];
      outputFiles?: readonly OutputDraftFile[];
      generation: number;
      sessionId: string;
      revision: number;
      content: string;
      browserAnnotations?: readonly BrowserSavedAnnotation[];
      annotationImageOffset?: number;
    }
  | {
      method: 'permission.mode';
      generation: number;
      observationId: number;
      mode: 'accept_edits' | 'auto' | 'full';
      makeDefault: boolean;
    }
  | {
      method: 'permission.trust';
      generation: number;
      observationId: number;
      trusted: boolean;
    }
  | { method: 'permission.refresh'; generation: number }
  | {
      method: 'interaction.answer';
      generation: number;
      interactionId: string;
      revision: string;
      answer: import('@kite-ai/client').AnswerInteractionRequest['answer'];
      /** Stable renderer UUID for an ordinary exact approval click. */
      commandId?: string;
      expectedStoreId?: string;
      sessionId?: string;
    }
  | {
      method: 'interaction.admission';
      generation: number;
      expectedStoreId: string;
      sessionId: string;
      interactionId: string;
      revision: string;
      commandId: string;
    };
export type NativeResult =
  | { kind: 'settings.general.sandbox'; status: 'ready' | 'hidden' | 'offer' }
  | {
      kind: 'interaction.admission';
      commandId: string;
      interactionId: string;
      revision: string;
      status: 'not_admitted' | 'inflight' | 'saved' | 'unavailable';
    }
  | import('./google-workspace-bridge').NativeGoogleWorkspaceResult
  | import('./message-edit').MessageEditResult
  | NativePromptReferencesResult
  | NativeDraftReferencesResult
  | NativeSearchResult
  | NativeOutputResult
  | NativeTraceResult
  | { kind: 'reply.preview'; text: string; done: boolean }
  | { kind: 'execution.result'; result: unknown; planBody?: string }
  | { kind: 'trajectory.snapshot'; trajectory: TrajectorySnapshot }
  | { kind: 'trajectory.page'; trajectory: TrajectoryPage }
  | {
      kind: 'trajectory.evidence.opened';
      trajectory: TrajectoryEvidenceDescriptor;
    }
  | { kind: 'trajectory.evidence.chunk'; trajectory: TrajectoryEvidenceChunk }
  | NativeInputQueueResult
  | NativeInputFileResult
  | NativeScheduledResult
  | NativeExtensionsResult
  | NativePlanProgressResult
  | VisualHistoryPage
  | NativeInteractionHistoryPage
  | NativeToolMessagePage
  | NativeToolRunPage
  | NativeModelUsagePage
  | NativeContextUsagePage
  | NativeFileTargetPage
  | NativeWorkspaceChangePage
  | NativeWorkspaceChangeLineStats
  | NativeWorkspaceChangeDetail
  | NativeWorkspaceChangeWorktrees
  | NativeFileChangePage
  | NativeFileChangeDetail
  | NativeWorkspaceRemoval
  | NativeBranchFacts
  | NativeConversationResult
  | { kind: 'workspace.picked'; workspaceId: string }
  | NativeBackgroundResult
  | { kind: 'settings.skills.project.retained' }
  | { kind: 'settings.skills.project.document'; body: string; target: string; folderLabel: string }
  | import('./skills-bridge').NativeProjectSkills
  | NativeSkillsPage
  | NativeSkillDocument
  | NativeSkillMarketplaceResult
  | NativePluginResult
  | NativeJobOutputPage
  | NativeUserMcpResult
  | NativeMcpResult
  | FileCheckpointPage
  | FileCheckpointDetail
  | FileCheckpointRecoveryBoundary
  | FileRestoreStatus
  | NativeFileRecoveryObservation
  | FileRecoveryIntent
  | FileRecoveryIntent[]
  | NativeRecoveryFacts
  | NativeRecoveryReports
  | NativeRecoverySubmission
  | NativeModelSettingsFacts
  | NativeArchivePage
  | {
      kind: 'settings.archive.deletion';
      storeId: string;
      sessionId: string;
      phase: 'cancelled' | 'applied' | 'unknown';
    }
  | { kind: 'settings.archive.restored'; storeId: string; sessionId: string; revision: number }
  | import('./storage-usage').StorageTreePage
  | import('./storage-usage').StorageDeletion
  | import('./storage-usage').StorageUsage
  | { kind: 'settings.general.mcpTls'; storeId: string; enabled: boolean }
  | NativeShellSettingsFacts
  | DesktopFileApplications
  | NativeWorktreeSettingsFacts
  | { kind: 'settings.general.worktree.picked'; directoryPath: string }
  | NativeProviderSettingsFacts
  | { kind: 'settings.providers.remove.confirmed' }
  | NativeProviderDirectory
  | NativeProviderSubmission
  | NativeModelSettingsSubmission
  | NativeSessionFacts
  | { kind: 'session.directory.result'; submission: NativeSessionSubmission }
  | { kind: 'session.message.fork.result'; submission: NativeSessionSubmission }
  | NativeContextFacts
  | NativeContextResultFacts
  | NativeState
  | ModelInputPage
  | NativeModelInputOpen
  | NativeModelInputChunk
  | NativeModelOutputOpen
  | NativeModelOutputChunk
  | NativeAttachmentOpen
  | NativeAttachmentChunk
  | NativeDirectory
  | ({ kind: 'messages.text' } & import('@kite-ai/client').MessageTextChunk)
  | {
      messages: Message[];
      nextAfterSeq: string | null;
      highWaterSeq: string;
      window?: {
        snapshotCursor: string;
        nextBeforeSeq: string | null;
        openingInputs?: Message[];
        openingOutputs?: import('./output-files-bridge').NativeOpeningOutputs;
        runs: import('./tool-messages-bridge').NativeRunFact[];
        tools: import('./tool-messages-bridge').NativeToolMessageFact[];
        executions: import('./tool-messages-bridge').NativeToolExecution[];
        reviews: import('@kite-ai/client').Interaction[];
      };
      changes?: {
        afterCursor: string;
        upperCursor: string;
        nextCursor: string;
        removedIds: string[];
      };
    }
  | NativeDraft
  | NativeCreation
  | { drafts: Omit<NativeDraft, 'content'>[]; nextId: string | null }
  | InputMetadata
  | NativeCallerMetadata
  | { kind: 'caller.directory'; records: NativeCallerMetadata[] }
  | NativeCallerBody
  | PermissionMutation
  | Command
  | Session
  | null;
export type NativeReply = { ok: true; value: NativeResult } | { ok: false; code: string };
export interface ComputerFrame {
  storeId: string;
  sessionId: string;
  previewId: string;
  app: string;
  image?: string;
  issue?: 'permission' | 'unavailable';
}
export interface NativeBridge {
  readonly sidebarPaging?: true;
  onComputerFrame?(listener: (frame: ComputerFrame) => void): () => void;
  registerDraftFlush?(
    listener: () => Promise<void>,
    onStateChange?: (active: boolean) => void,
  ): () => void;
  presentPreviewLayout?(input: NativePreviewLayoutRequest): void;
  presentPreviewLayoutAsync?(
    input: NativePreviewLayoutRequest,
  ): Promise<NativePreviewLayoutIdentity>;
  subscribePreviewPresentation?(
    listener: (interrupted?: NativePreviewLayoutIdentity) => void,
  ): () => void;
  subscribeOfficePreviewFrameClosed?(
    listener: (event: import('./native-preview-layout-bridge').OfficePreviewFrameClosed) => void,
  ): () => void;
  readonly trajectoryFiles?: NativeTrajectoryFileBridge;
  fileReferences?(files: readonly File[]): readonly { name: string; uri: string }[];
  request(input: NativeRequest): Promise<NativeResult>;
  watch(listener: (event: NativeEvent) => void): () => void;
}
/** The settings presentation does not need the full native application bridge. */
export type NativeSettingsRequestPort = Pick<NativeBridge, 'request'> &
  Partial<Pick<NativeBridge, 'watch'>>;
export type NativeSettingsEditorControl = {
  close: () => void;
  hasUnsavedChanges?: () => boolean;
  blocksNavigation?: () => boolean;
};
declare global {
  interface Window {
    readonly kiteNative?: Readonly<
      NativeBridge &
        Partial<
          NativeThemeBridge &
            NativeModelPreferenceBridge &
            NativePlanModeBridge &
            NativeWindowBridge &
            NativeWindowMenuBridge &
            NativeStartupBridge &
            NativeBrowserBridge
        >
    >;
  }
}
