import { ClientError, type Interaction, type Message } from '@kite-ai/client';
import { fallbackSessionTitle, type TrajectoryProjection } from '@kite-ai/trajectory';
import {
  InteractionCard,
  isMcpSourceReview,
  ModelInputs,
  modelOutputTerminalObserved,
  PermissionGrantsPanel,
  PermissionPanel,
  PermissionSubmissionStatus,
  type PlanReviewDraft,
  type QuestionAnswerDraft,
  questionDraftKey,
} from '@kite-ai/ui';
import {
  type ApprovalHeaderProps,
  ChildAgentIconSlotsContext,
  CommittedErrorFeedback,
  Button as DesktopButton,
  type Message as DesktopMessage,
  joinPromptReferences,
  MessageEditButton,
  MessageForkButton,
  NativeButton,
  type OutputLibraryItem,
  outputLibraryFileKey,
  PlanExecutionProgress,
  PromptMarkdown,
  type PromptReferenceCache,
  type PromptReferenceSearchResult,
  ReadingStateCache,
  type SessionChildTabRequest,
  type SessionChildTarget,
  SessionPage,
  type SessionPageProps,
  type SessionShellTabRequest,
  SessionSummaryOverview,
  splitPromptReferences,
  type TrajectoryViewState,
  WorktreePreparationActivity,
} from '@kite-ai/ui/desktop';
import {
  Fragment,
  type ReactNode,
  startTransition,
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { AgentBrowserPanel } from './agent-browser-panel';
import {
  AgentBrowserPresentation,
  agentBrowserPresentationKeys,
} from './agent-browser-presentation';
import { BrowserAnnotationCards } from './browser-annotation-cards';
import {
  annotationReceiptRefs,
  type BrowserDraftDocument,
  composeBrowserDraft,
} from './browser-annotation-content';
import { BrowserAnnotationDrafts } from './browser-annotation-drafts';
import type {
  DesktopEditor,
  NativeFileChange,
  NativeFileChangeDetail,
} from './file-changes-bridge';
import { inputImageCount } from './input-images-bridge';
import { editableUserMessage, messageEditWorkBlock } from './message-edit';
import { forkReplySource } from './message-fork';
import {
  nativeAgentActivityForSpawn,
  nativeAgentActivityForTool,
  nativeAgentWaitRemaining,
  nativeLiveAgentWaitDispatchIds,
} from './native-agent-activity';
import {
  NativeAgentCreationHistory,
  nativeAgentCreationBatches,
  projectNativeAgentGroups,
} from './native-agent-groups';
import { NativeApproval, nativeApplicationApprovalPurpose } from './native-approval';
import { NativeApprovalFeedback } from './native-approval-feedback';
import { NativeApprovalGroup } from './native-approval-group';
import {
  nativeApprovalSubmission,
  useNativeApprovalPresentation,
} from './native-approval-presentation';
import { isOrdinaryNativeApproval, nativeApprovalPriority } from './native-approval-priority';
import { NativeBackgroundPanel } from './native-background-panel';
import type {
  NativeBranchFacts,
  NativeBridge,
  NativeCallerMetadata,
  NativeConversationResult,
  NativeCreation,
  NativeDirectory,
  NativeDraft,
  NativeGrantFacts,
  NativeHistoryChange,
  NativeRequest,
  NativeResult,
  NativeSessionSubmission,
  NativeState,
  NativeWorktreePreparation,
} from './native-bridge';
import { isPendingSessionMutation } from './native-bridge';
import type { NativeBrowserBridge } from './native-browser-bridge';
import { NativeBrowserLeaseControls } from './native-browser-lease-controls';
import { NativeBrowserPane } from './native-browser-pane';
import {
  closeNativeBrowserTab,
  nativeBrowserDisplayHint,
  restoreNativeBrowserDraft,
  restoreNativeBrowserTab,
} from './native-browser-session';
import { useNativeCacheMetrics } from './native-cache-metrics';
import { NativeCallerView } from './native-caller';
import { NativeChildDetail, type NativeChildDetailProps } from './native-child-detail';
import { compressionInFlight, manualCompressionFailure } from './native-compression-status';
import { NativeContextView } from './native-context';
import { useNativeContextUsage } from './native-context-usage';
import {
  NativeDiagnostic,
  NativeDiagnosticsProvider,
  useNativeDiagnostics,
} from './native-diagnostics';
import {
  type DirectorySessionDialog,
  NativeDirectorySessionDialog,
} from './native-directory-session-dialog';
import { NativeDisplayCache } from './native-display-cache';
import { nativeChildReadingAvailable, useNativeEnvironment } from './native-environment';
import { useNativeErrorFeedback, useNativeFeedback } from './native-error-feedback';
import { nativeExecutionObservation } from './native-execution-observation';
import { NativeExtensions } from './native-extensions';
import { NativeOperationDiff } from './native-file-changes';
import { NativeFilePreviewStatus } from './native-file-preview-status';
import { NativeFileRecoveryPanel } from './native-file-recovery';
import { useNativeFileTargets } from './native-file-targets';
import {
  confirmNativeFullPermission,
  useNativeSessionPermissionChoice,
} from './native-full-permission-confirmation';
import { type HistoryState, NativeHistory } from './native-history';
import { NativeImageGalleryProvider } from './native-image-gallery';
import {
  canAnswerWithoutWorkspace,
  isNativeAskUserQuestion,
  nativeAskUserAwaitingAnswer,
  nativeInputErrorText,
  nativePlanReviewAwaitingAnswer,
  nativeTextIntent,
} from './native-input';
import { nativeInputFileIntent } from './native-input-file-intent';
import { useNativeInputImages } from './native-input-images';
import { useNativeInputQueue } from './native-input-queue';
import { readNativeInteractionAttachment } from './native-interaction-attachment';
import { NativeInteractionHistory } from './native-interaction-history';
import { NativeJobOutputPanel } from './native-job-output-panel';
import { submitLocalOfficeRequest } from './native-local-request-submit';
import { nativeMcpLoginQuestionCopy } from './native-mcp-auth-status';
import { nativeMcpRegistrationQuestionCopy } from './native-mcp-registration-question';
import { humanReadableOperationError, NativeToast } from './native-message';
import { useNativeMessageEditor } from './native-message-editor';
import { NativeMessageText } from './native-message-text';
import { createNativeModelInputPort } from './native-model-input';
import { readNativeModelOutput, readNativeReasoning } from './native-model-output';
import { NativeModelOutputMessage } from './native-model-output-message';
import {
  type NativeModelChoice,
  type NativeModelDisplay,
  NativeModelPicker,
  NativeModelSnapshots,
  type NativePreparedModels,
  nativeModelScope,
  resolveNativeModelChoice,
} from './native-model-picker';
import { submitOfficeRequest } from './native-office-request-submit';
import {
  NativeRecentFiles,
  nativeRecentUploads,
  useNativeOutputFiles,
} from './native-output-files';
import { type LibraryView, NativeOutputLibrary } from './native-output-library';
import { useNativePageHistory } from './native-page-history';
import { readPlanMode, rememberPlanMode } from './native-plan-mode';
import { useNativePlanProgress } from './native-plan-progress';
import type { NativeMarketplaceBrowseState } from './native-plugin-marketplace';
import type { PluginStoreDestination } from './native-plugin-storefront';
import { NativePluginsPage } from './native-plugins-page';
import {
  desktopConversationMessages,
  desktopMessages,
  NativeDirectoryProjection,
} from './native-presentation';
import { afterNativePresentation } from './native-presentation-frame';
import {
  isProjectlessWorkspace,
  preparationWorkspaceId,
  projectlessDraftWorkspace,
  projectlessWorkspaceLabel,
  sharedProjectlessWorkspaceId,
} from './native-projectless';
import { nativeReadDeadline } from './native-read-deadline';
import { NativeReasoningCache, renderNativeReasoning } from './native-reasoning';
import { NativeRecoveryView } from './native-recovery';
import { NativeExecutionResult, NativeExecutionResultRead } from './native-result';
import { useNativeScheduledTasks } from './native-scheduled-tasks';
import { NativeSessionRecovery } from './native-session-recovery';
import { NativeSessionSearch, UnavailableNativeSessionSearch } from './native-session-search';
import { NativeSessionSectionDialog } from './native-session-section-dialog';
import type {
  NativeSessionSectionChange,
  NativeSessionSidebarChange,
} from './native-session-sidebar-bridge';
import { NativeSessionPanel } from './native-sessions';
import {
  matchesNativeSettingsPluginSession,
  type NativePluginSettingsRoute,
  type NativeSettingsPluginSession,
  type NativeSettingsState,
} from './native-settings-bridge';
import { NativeSettingsRoot } from './native-settings-root';
import { NativeSettingsWorkspace } from './native-settings-workspace';
import { nativeBackgroundShellCommands } from './native-shell-receipt';
import { NativeStartup } from './native-startup';
import { useNativeTheme } from './native-theme';
import {
  groupNativeToolMessages,
  liveToolMessages,
  NativeToolPresentation,
  nativeToolPresentationKey,
  readNativeAgentMessageBody,
  useNativeToolMessages,
} from './native-tool-messages';
import { type NativeToolRenderer, renderNativeToolGroup } from './native-tool-renderer';
import { NativeTrajectory } from './native-trajectory';
import {
  insertNativePlanReviewHistory,
  NativePlainHistory,
  NativeTranscriptProjection,
  nativePendingInputMessage,
  nativeReplyKey,
  useNativeRuns,
} from './native-transcript';
import {
  NativeTranscriptDisplay,
  visibleCompressionMessages,
  visibleEditPrefix,
} from './native-transcript-display';
import { useNativeTurnNotifications } from './native-turn-notifications';
import { NativePendingAttachments, NativeUserImages } from './native-user-images';
import {
  type NativeSearchReader,
  NativeWebSearchActivity,
  NativeWebSearchToolDetails,
} from './native-web-search-evidence';
import { NativeWindowFrame } from './native-window-frame';
import {
  NativeWorkspaceChanges,
  NativeWorkspaceChangesPreview,
  nativeWorktreeChangeError,
  useNativeWorkspaceChangeObservation,
  useNativeWorkspaceChangePair,
  type WorkspaceChangeSelection,
  workspaceChangeSummary,
} from './native-workspace-changes';
import { NativeWorkspaceNameDialog } from './native-workspace-name';
import {
  isNativeWorktreeExitCommand,
  resolveNativeWorktreeExit,
} from './native-worktree-navigation';
import {
  findWorktreePreparation,
  insertWorktreePreparation,
  worktreePreparationEnded,
  worktreeProgress,
  worktreeWithdrawsInput,
} from './native-worktree-preparation';
import { isCommittedPlainDraftClear, reconciledNoteRevision } from './note-draft-revision';
import { outputDraftLabel, outputDraftUri } from './output-files-bridge';
import { promptTextForSend } from './prompt-text';
import type { NativeToolMessageFact } from './tool-messages-bridge';
import { cleanupNativeTrajectoryCaches } from './trajectory-bridge';
import { useNativePermissionChange } from './use-native-permission-change';
import type {
  NativeWorkspaceChangeSide,
  NativeWorkspaceGitStatus,
} from './workspace-changes-bridge';

const imageScope = (storeId: string | undefined, sessionId: string) =>
  JSON.stringify([storeId, sessionId]);

function savedNativeInput(
  message: Message,
  commandId: string,
  scope: { storeId: string; sessionId: string },
  selection: NativeState['selection'],
) {
  return (
    message.role === 'user' &&
    !message.originMessage &&
    message.sessionId === scope.sessionId &&
    selection?.storeId === scope.storeId &&
    selection.session.id === scope.sessionId &&
    (message.humanInput?.publicCommandId === commandId ||
      message.originCommandId === commandId ||
      (message.sourceIds?.includes(commandId) &&
        selection.runs.some(
          (run) =>
            run.id === message.runId &&
            run.originStoreId === scope.storeId &&
            run.sessionId === scope.sessionId &&
            run.originCommandId === commandId,
        )))
  );
}

function worktreeConversationCreated(
  result: NativeConversationResult,
  expected: NativeCreation['input'],
) {
  const creation = result.creation;
  return (
    creation?.phase === 'created' &&
    creation.input.commandId === expected.commandId &&
    creation.input.expectedStoreId === expected.expectedStoreId &&
    creation.input.workspaceId === expected.workspaceId &&
    creation.input.sessionId === expected.sessionId
  );
}

const emptyHistory: Message[] = [];
const idleDraftQueue = Promise.resolve();

/** The renderer owns only public presentation; all I/O is the named preload bridge. */
export function nativeRootInteractionBlocksComposer(selection: NativeState['selection']): boolean {
  return !!selection?.interactions.some(
    (card) =>
      isMcpSourceReview(card) &&
      card.state === 'pending' &&
      card.originStoreId === selection.storeId &&
      card.sessionId === selection.session.id &&
      card.presentationSessionId === selection.session.id &&
      selection.executions.some(
        (execution) =>
          execution.id === card.executionId &&
          execution.originStoreId === selection.storeId &&
          execution.sessionId === selection.session.id &&
          execution.runId === card.runId &&
          ['planned', 'dispatching', 'running'].includes(execution.status),
      ) &&
      (card.runId === null ||
        selection.runs.some(
          (run) =>
            run.id === card.runId &&
            run.originStoreId === selection.storeId &&
            run.sessionId === selection.session.id &&
            run.isActive,
        )),
  );
}

function NativePlanReviewMessage({
  identity,
  register,
  focusKey,
  children,
}: {
  identity?: string;
  register: (identity: string, element: HTMLDivElement) => () => void;
  focusKey?: string;
  children?: ReactNode;
}) {
  const target = useCallback(
    (element: HTMLDivElement | null) =>
      element && identity ? register(identity, element) : undefined,
    [identity, register],
  );
  return (
    <div
      className="native-plan-review-message"
      ref={target}
      tabIndex={-1}
      data-conversation-focus={focusKey}
    >
      {children}
    </div>
  );
}

export function NativeDesktop({
  testDiagnostics = false,
  nativeWindow = false,
}: {
  testDiagnostics?: boolean;
  nativeWindow?: boolean;
} = {}) {
  const bridge = window.kiteNative;
  return bridge ? (
    <NativeDiagnosticsProvider enabled={testDiagnostics}>
      <NativeImageGalleryProvider nativeWindow={nativeWindow}>
        <NativeDesktopContent bridge={bridge} nativeWindow={nativeWindow} />
      </NativeImageGalleryProvider>
    </NativeDiagnosticsProvider>
  ) : nativeWindow ? (
    <NativeWindowFrame showHeader={false}>
      <NativeStartup phase="failed" error="原生桥不可用，请核对客户端资源。" />
    </NativeWindowFrame>
  ) : (
    <NativeStartup phase="failed" error="原生桥不可用，请核对客户端资源。" />
  );
}

type InteractionDraft =
  | { kind: 'question'; draft: QuestionAnswerDraft }
  | { kind: 'plan_review'; draft: PlanReviewDraft };

type CachedComposer = NativeModelDisplay & {
  sourceId: number;
  storeId: string;
  sessionId: string;
  workspaceId: string;
  draft: string;
  permission?: 'auto' | 'accept_edits' | 'full';
  active: boolean;
  stopping: boolean;
  waitingForAskUser: boolean;
  available: boolean;
  promptHidden: boolean;
  sendLabel: string;
  queueItems?: NonNullable<NonNullable<SessionPageProps['composer']>['queue']>['items'];
  cacheMetrics?: NonNullable<SessionPageProps['composer']>['cacheMetrics'];
  contextUsage?: NonNullable<SessionPageProps['composer']>['contextUsage'];
  canReadTrajectory?: boolean;
};

const pendingModelDisplay: NativeModelDisplay = {};

type SidebarDirectoryTarget = {
  generation: number;
  epoch: number;
  storeId: string;
};

type DirectorySessionTarget = SidebarDirectoryTarget & {
  sessionId: string;
  workspaceId: string;
};

type SessionSectionEditor = { trigger: HTMLButtonElement } & (
  | (DirectorySessionTarget & { kind: 'create-and-move' })
  | (SidebarDirectoryTarget &
      ({ kind: 'create' } | { kind: 'rename'; sectionId: string; name: string }))
);

function directorySessionError(code?: string) {
  switch (code) {
    case 'session_observation_changed':
    case 'native_selection_changed':
    case 'session_scope_mismatch':
    case 'session_revision_changed':
      return '会话状态已变化，请重新核对。';
    case 'session_mutation_pending':
      return '请先查询上一项会话操作的结果。';
    case 'context_execution_unsettled':
      return '会话或子 Agent 正在运行，结束后可以创建分支。';
    case 'permission_denied':
      return '当前用户无权修改此会话。';
    default:
      return '暂时无法完成会话操作，请重新核对。';
  }
}

// Match NativeHistory's observation identity, not its changing view revision.
function nativeHistoryScope(state: NativeState | undefined): string | undefined {
  const selection = state?.selection;
  return selection && state
    ? JSON.stringify([
        state.generation,
        selection.storeId,
        selection.session.id,
        selection.viewSelection ?? selection.viewGeneration,
        state.historyEpoch ?? 0,
      ])
    : undefined;
}

function planReadDocument(content: string): string | undefined {
  try {
    const receipt = JSON.parse(content);
    return typeof receipt?.plan?.body === 'string' ? receipt.plan.body : undefined;
  } catch {
    return undefined;
  }
}

function summaryWorkspacePath(rootUri: string | undefined): string | undefined {
  if (!rootUri) return;
  try {
    const uri = new URL(rootUri);
    if (uri.protocol !== 'file:') return;
    const path = decodeURIComponent(uri.pathname);
    if (uri.hostname && uri.hostname !== 'localhost') return `//${uri.hostname}${path}`;
    return /^\/[a-z]:/i.test(path) ? path.slice(1).replaceAll('/', '\\') : path;
  } catch {
    return;
  }
}

type PermissionMode = 'accept_edits' | 'auto' | 'full';

function NativeDesktopContent({
  bridge,
  nativeWindow,
}: {
  bridge: NativeBridge &
    Partial<import('./native-bridge').NativeStartupBridge> &
    Partial<import('./native-bridge').NativeWindowBridge> &
    Partial<NativeBrowserBridge>;
  nativeWindow: boolean;
}) {
  const diagnostics = useNativeDiagnostics();
  const confirmFullPermission = useCallback(
    (options: { language: 'zh' | 'en'; signal: AbortSignal }) =>
      confirmNativeFullPermission(bridge, options),
    [bridge],
  );
  const changeCurrentPermission = useNativePermissionChange((mode) => {
    if (mode !== 'full') permissionRequest.choose(mode);
  });
  const permissionWriting = useRef(false);
  const [permissionChoice, setPermissionChoice] = useState<{
    scope: string;
    mode: PermissionMode;
    revision?: string;
  }>();
  const [interactionHistoryOpen, setInteractionHistoryOpen] = useState(false);
  const [startup, setStartup] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [startupError, setStartupError] = useState('');
  const [diagnosticAvailable, setDiagnosticAvailable] = useState(false);
  const [diagnosticSaveError, setDiagnosticSaveError] = useState('');
  const [startupAttempt, setStartupAttempt] = useState(0);
  const startupAttemptRef = useRef(startupAttempt);
  startupAttemptRef.current = startupAttempt;
  const startupPhase = useRef(startup);
  startupPhase.current = startup;
  const startupDirectoryUnavailable = useRef(false);
  const theme = useNativeTheme();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [pluginSettingsRoute, setPluginSettingsRoute] = useState<NativePluginSettingsRoute>();
  const pluginSettingsOrigin = useRef<HTMLElement>(null);
  const [sidebarHost, setSidebarHost] = useState<HTMLDivElement | null>(null);
  const [searchHost, setSearchHost] = useState<HTMLDivElement | null>(null);
  const [sessionHeaderHost, setSessionHeaderHost] = useState<HTMLDivElement | null>(null);
  const settingsPort = nativeWindow ? window.kiteNativeSettings : undefined;
  useEffect(() => {
    if (startup !== 'ready' || !settingsPort) return;
    let idle: number | undefined;
    // Give the ready workspace a frame before preparing the hidden native view.
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        idle = requestIdleCallback(() => settingsPort.prewarm?.());
      });
    });
    return () => {
      cancelAnimationFrame(frame);
      if (idle !== undefined) cancelIdleCallback(idle);
    };
  }, [settingsPort, startup]);
  const [toolsOpen, setToolsOpen] = useState(false);
  const [agentBrowserOpen, setAgentBrowserOpen] = useState(false);
  const [agentBrowserRequest, setAgentBrowserRequest] = useState(0);
  const webLinkSequence = useRef(0);
  const [webLinkRequest, setWebLinkRequest] = useState<{
    requestId: number;
    generation: number;
    sessionId: string;
    viewIntent: number;
    url: string;
  }>();
  const [browserLeaseRestore, setBrowserLeaseRestore] = useState(0);
  const browserDrafts = useRef(new Map<string, string>());
  const agentBrowserPresentation = useRef(new AgentBrowserPresentation());
  const [primaryUtility, setPrimaryUtility] = useState<'scheduled' | 'plugins' | 'outputLibrary'>();
  const [scheduledDetail, setScheduledDetail] = useState<{ storeId: string; taskId: string }>();
  const marketplaceBrowse = useRef<NativeMarketplaceBrowseState>(undefined);
  const focusMarketplaceSearch = useRef(false);
  const [libraryView, setLibraryView] = useState<LibraryView>({
    search: '',
    category: 'all',
  });
  const [libraryOpen, setLibraryOpen] = useState<{
    page: number;
    generation: number;
    file: OutputLibraryItem;
    phase: 'selecting' | 'selected' | 'failed';
  }>();
  const utilityView = !!primaryUtility;
  const showingLibrary = primaryUtility === 'outputLibrary';
  const [preparing, setPreparingIntent] = useState(false);
  // Intent revokes actions immediately. A render frame changes ownership only
  // when the target's selection, model facts and initial draft are prepared.
  const [frame, setFrame] = useState<{
    state?: NativeState;
    draft: string;
    models?: NativePreparedModels;
    preparation: boolean;
    pendingSessionId?: string;
    preview?: CachedComposer;
  }>({ draft: '', preparation: false });
  const { state, models: preparedModels } = frame;
  const editorDraft = useRef<{ scope: string; content: string } | undefined>(undefined);
  const editorListeners = useRef(new Set<() => void>());
  const subscribeEditor = useCallback((listener: () => void) => {
    editorListeners.current.add(listener);
    return () => {
      editorListeners.current.delete(listener);
    };
  }, []);
  const draftScope =
    state?.selection && imageScope(state.selection.storeId, state.selection.session.id);
  const draft =
    editorDraft.current && editorDraft.current.scope === draftScope
      ? editorDraft.current.content
      : frame.draft;
  const approvalPresentation = useNativeApprovalPresentation(state);
  function setPreparing(value: boolean) {
    setPreparingIntent(value);
    if (value)
      setFrame((previous) => ({
        ...previous,
        preparation: true,
        pendingSessionId: undefined,
        preview: undefined,
      }));
  }
  const setDraft = useCallback((value: string | ((previous: string) => string)) => {
    const edited = editorDraft.current;
    editorDraft.current = undefined;
    setFrame((previous) => ({
      ...previous,
      draft:
        typeof value === 'function'
          ? value(
              edited &&
                previous.state?.selection &&
                edited.scope ===
                  imageScope(previous.state.selection.storeId, previous.state.selection.session.id)
                ? edited.content
                : previous.draft,
            )
          : value,
    }));
  }, []);
  function setPreparedModels(models: NativePreparedModels | undefined) {
    setFrame((previous) => ({ ...previous, models }));
  }
  const [newDraft, setNewDraft] = useState('');
  const pluginTrial = useRef<
    { page: number; storeId: string; generation: number; text: string } | undefined
  >(undefined);
  const [pluginTrialRevision, requestPluginTrial] = useState(0);
  const newDraftRevision = useRef(0);
  const preparationDrafts = useRef(new Map<string, { content: string }>());
  const newDraftOwner = useRef<string | undefined>(undefined);
  const [newDraftReady, setNewDraftReady] = useState('');
  const [newDraftReadAttempt, setNewDraftReadAttempt] = useState(0);
  const [preparationHandoff, setPreparationHandoff] = useState(false);
  const dirtyDrafts = useRef(new Set<string>());
  const [workspaceChoice, setWorkspaceChoice] = useState<{ storeId: string; id: string }>();
  const [newBranch, setNewBranch] = useState<NativeBranchFacts>();
  const [targetBranch, setTargetBranch] = useState<string>();
  const [newWorktree, setNewWorktree] = useState(false);
  const [targetWorktreeBranch, setTargetWorktreeBranch] = useState<string>();
  const [worktreeCancelCommands, setWorktreeCancelCommands] = useState(new Set<string>());
  const worktreeCancelRequests = useRef(new Set<string>());
  const worktreeStopFocus = useRef<
    { commandId: string; page?: number; button: Element } | undefined
  >(undefined);
  const [contextBusy, setContextBusy] = useState(false);
  const [newPermission, setNewPermission] = useState<'accept_edits' | 'auto' | 'full'>();
  const [newChoice, setNewChoice] = useState<NativeModelChoice>({});
  const [newModelRevision, setNewModelRevision] = useState(0);
  const [newModelReady, setNewModelReady] = useState<{
    ready: boolean;
    choice?: NativeModelChoice;
  }>({ ready: false });
  const [firstSubmission, setFirstSubmission] = useState<{
    creation: NativeCreation['input'];
    commandId: string;
    text: string;
    draft: { content: string };
    preparationRevision: number;
    savedPreparationRevision?: number;
    preparationScope?: string;
    choice: NativeModelChoice;
    plan?: { scope: string; token?: symbol };
    permissionMode: 'accept_edits' | 'auto' | 'full';
    imageIds?: readonly string[];
    images?: readonly { name: string }[];
    files?: readonly {
      id: string;
      name: string;
      uri: string;
      prepared?: boolean;
    }[];
    hasAttachments?: boolean;
    imageScope?: string;
    attachmentRevision?: number;
    worktree?: { branch?: string };
    continueFromWorktreeFailure?: string;
    worktreeDraftIdentity?: NativeWorktreePreparation['draftIdentity'];
    worktreeSessionCreated?: boolean;
    result?: NativeConversationResult;
  }>();
  const [firstPreflightError, setFirstPreflightError] = useState<{
    generation: number;
    page: number;
    scope: string;
    message: string;
  }>();
  const firstRef = useRef(firstSubmission);
  firstRef.current = firstSubmission;
  const pageIntent = useRef(0);
  const firstOpenPage = useRef<number | undefined>(undefined);
  const [reopenWorktree, setReopenWorktree] = useState<string>();
  const firstClearedDraft = useRef<{ commandId: string; draft: { content: string } } | undefined>(
    undefined,
  );
  const contextIntent = useRef(0);
  const draftCache = useRef(new Map<string, { content: string }>());
  const draftOwner = useRef<string | undefined>(undefined);
  const submittedWorktreeDrafts = useRef(
    new Map<
      string,
      {
        commandId: string;
        id: string;
        revision: number;
        draft: { content: string };
        accepted?: true;
      }
    >(),
  );
  const submittedDrafts = useRef(
    new Map<string, { storeId: string; sessionId: string; draft: { content: string } }>(),
  );
  const clearedInputDrafts = useRef(
    new Map<
      string,
      { storeId: string; sessionId: string; draft: { content: string }; empty: { content: string } }
    >(),
  );
  const consumedDraft = useRef<
    | {
        generation: number;
        view: number;
        storeId: string;
        workspaceId: string;
        sessionId: string;
        commandId: string;
        proof: NonNullable<NativeCallerMetadata['draft']>;
      }
    | undefined
  >(undefined);
  const [directoryObservation, setDirectoryObservation] = useState<{
    generation: number;
    value: NativeDirectory;
  }>();
  const directory = directoryObservation?.value;
  const projectlessCreation = useRef<NativeCreation['input'] | undefined>(undefined);
  const newWorkspace =
    workspaceChoice?.storeId === directory?.storeId && workspaceChoice
      ? workspaceChoice.id
      : directory?.canStartProjectless &&
          !directory.workspaces.some(({ id }) => !isProjectlessWorkspace(id))
        ? projectlessDraftWorkspace
        : '';
  const projectless = newWorkspace === projectlessDraftWorkspace;
  const [workspaceNameTarget, setWorkspaceNameTarget] = useState<{
    generation: number;
    storeId: string;
    workspaceId: string;
    name: string;
    trigger: HTMLButtonElement;
  }>();
  const workspaceNameEditor =
    workspaceNameTarget &&
    workspaceNameTarget.generation === directoryObservation?.generation &&
    workspaceNameTarget.storeId === directory?.storeId &&
    directory.workspaces.some((workspace) => workspace.id === workspaceNameTarget.workspaceId)
      ? workspaceNameTarget
      : undefined;
  const [directoryProjection] = useState(() => new NativeDirectoryProjection());
  const [sessionDialog, setSessionDialog] = useState<DirectorySessionDialog>();
  const sessionDialogTarget = useRef<DirectorySessionTarget | undefined>(undefined);
  const sessionDialogTrigger = useRef<HTMLButtonElement | null>(null);
  const [sessionSection, setSessionSection] = useState<SessionSectionEditor>();
  const sectionFlight = useRef(false);
  const [sectionPending, setSectionPending] = useState(false);
  const sidebarFlights = useRef(new Set<string>());
  const [sidebarPending, setSidebarPending] = useState<ReadonlySet<string>>(() => new Set());
  const sessionMutationFlight = useRef(false);
  const [sessionMutationPending, setSessionMutationPending] = useState(false);
  const messageForkFlights = useRef(new Map<string, string>());
  const [, updateMessageForks] = useState(0);
  const [worktreeExitPending, setWorktreeExitPending] = useState(false);
  const worktreeExitRead = useRef<object | undefined>(undefined);
  const [worktreeExitNotice, setWorktreeExitNotice] = useState<{
    key: string;
    nonce: number;
    text: string;
  }>();
  const imageDrafts = useNativeInputImages(
    bridge,
    state?.generation,
    directory?.storeId,
    state?.localFileReferences,
  );
  const imageDraftsRef = useRef(imageDrafts);
  imageDraftsRef.current = imageDrafts;
  // biome-ignore lint/correctness/useExhaustiveDependencies: Prepared bytes must not cross a Store boundary.
  const browserNotes = useMemo(
    () => new BrowserAnnotationDrafts(bridge, state?.generation),
    [bridge, state?.generation, directory?.storeId],
  );
  const browserNotesRef = useRef(browserNotes);
  browserNotesRef.current = browserNotes;
  const noteReceipts = useRef<readonly NativeCallerMetadata[]>([]);
  const noteRevision = useSyncExternalStore(browserNotes.subscribe, browserNotes.snapshot);
  useEffect(() => () => browserNotes.close(), [browserNotes]);
  const noteDraftStates = useRef(
    new Map<
      string,
      {
        id: string;
        workspaceId: string;
        revision: number;
        signature?: string;
        savedContent?: string;
        consumedCommand?: string;
        restoredPlain?: { snapshot: { content: string }; reading: boolean };
        uncertain?: boolean;
        managed?: boolean;
      }
    >(),
  );
  // Keep a comparison witness, not write authority, when a generation is replaced.
  // The confirmed owner is updated in place by this window's acknowledged saves.
  const preparationBaselines = useRef(
    new Map<string, { id: string; revision: number; signature?: string }>(),
  );
  const noteSaveQueue = useRef(idleDraftQueue);
  const latestNoteSaveError = useRef({
    key: '',
    message: '',
  });
  const [noteSaveError, setNoteSaveErrorState] = useState(latestNoteSaveError.current);
  const setNoteSaveError = useCallback((message: string, key = draftOwner.current ?? '') => {
    const previous = latestNoteSaveError.current;
    if (
      (!message && (!previous.message || previous.key !== key)) ||
      (previous.key === key && previous.message === message)
    )
      return;
    const next = { key, message };
    latestNoteSaveError.current = next;
    setNoteSaveErrorState(next);
  }, []);
  const noteStateOwner = useRef({ generation: state?.generation, storeId: directory?.storeId });
  const nextNoteOwner = { generation: state?.generation, storeId: directory?.storeId };
  if (
    (noteStateOwner.current.generation !== undefined &&
      nextNoteOwner.generation !== undefined &&
      noteStateOwner.current.generation !== nextNoteOwner.generation) ||
    (noteStateOwner.current.storeId !== undefined &&
      nextNoteOwner.storeId !== undefined &&
      noteStateOwner.current.storeId !== nextNoteOwner.storeId)
  ) {
    noteDraftStates.current.clear();
    if (
      noteStateOwner.current.storeId !== undefined &&
      nextNoteOwner.storeId !== undefined &&
      noteStateOwner.current.storeId !== nextNoteOwner.storeId
    ) {
      dirtyDrafts.current.clear();
      preparationDrafts.current.clear();
      preparationBaselines.current.clear();
    }
    newDraftOwner.current = undefined;
  }
  noteStateOwner.current = nextNoteOwner;
  const preparationImageScope = JSON.stringify([
    directory?.storeId,
    'new-conversation',
    newWorkspace,
  ]);
  const preparationTextScope = JSON.stringify([directory?.storeId, 'new-conversation']);
  const boundWorktreeDraft =
    preparing &&
    firstOpenPage.current === pageIntent.current &&
    firstSubmission?.worktreeSessionCreated &&
    (!reopenWorktree || reopenWorktree === firstSubmission.commandId) &&
    firstSubmission.creation.expectedStoreId === directory?.storeId &&
    firstSubmission.creation.workspaceId === newWorkspace
      ? firstSubmission.creation
      : undefined;
  const newDraftSessionId = boundWorktreeDraft?.sessionId ?? 'new-conversation';
  const boundDraftScope = boundWorktreeDraft && imageScope(directory?.storeId, newDraftSessionId);
  const newImageScope = boundDraftScope ?? preparationImageScope;
  const newTextScope = boundDraftScope ?? preparationTextScope;
  const preparationDraftStore = boundWorktreeDraft ? draftCache : preparationDrafts;
  const preparationAttachmentReadError = imageDrafts.restoreError(newImageScope);
  const preparationAttachmentsBlocked = imageDrafts.blocked(
    newImageScope,
    !!state?.pendingAttachmentDrafts && !!newWorkspace,
  );
  const movedWorktreeDrafts = useRef(new Set<string>());
  const [historyState, setHistoryState] = useState<HistoryState>({
    messages: [],
    phase: 'loading',
    observation: 'pending',
  });
  const historyObservation = historyState.observation;
  // The retained target owns its DOM during handoff. With no selected reader,
  // deriving tools, costs and transcript rows from the departing session is wasted work.
  const messages =
    frame.pendingSessionId && frame.preview && !state?.selection
      ? emptyHistory
      : historyState.messages;
  const executionTabSequence = useRef(0);
  const beginChildReading = useRef<((sessionId: string, executionId: string) => void) | undefined>(
    undefined,
  );
  const [childTabRequest, setChildTabRequest] = useState<
    SessionChildTabRequest & {
      parent: string;
      reportFocus?: NativeChildDetailProps['reportFocus'];
    }
  >();
  const completeChildReportFocus = useCallback((requestId: number) => {
    setChildTabRequest((current) =>
      current?.requestId === requestId && current.reportFocus
        ? { ...current, reportFocus: undefined }
        : current,
    );
  }, []);
  const [activeChildTab, setActiveChildTab] = useState<
    SessionChildTarget & { parent: string; cached: boolean }
  >();
  const [childHistoryPresented, setChildHistoryPresented] = useState<typeof activeChildTab>();
  const requestedChildTab = useRef(activeChildTab);
  const pendingChildOpen = useRef<{ key: string; requestId: number } | undefined>(undefined);
  useLayoutEffect(() => {
    if (childTabRequest?.requestId === pendingChildOpen.current?.requestId)
      pendingChildOpen.current = undefined;
  }, [childTabRequest]);
  const [shellTabRequest, setShellTabRequest] = useState<
    SessionShellTabRequest & { parent: string }
  >();
  const childReadings = useRef(new ReadingStateCache());
  const workspaceChangeSelection = useRef<WorkspaceChangeSelection | undefined>(undefined);
  const trajectoryReadings = useRef(new NativeDisplayCache<TrajectoryViewState>());
  const trajectoryProjections = useRef(new NativeDisplayCache<TrajectoryProjection>());
  useEffect(() => {
    if (globalThis.indexedDB) void cleanupNativeTrajectoryCaches().catch(() => {});
  }, []);
  const history = useRef<NativeHistory | undefined>(undefined);
  if (bridge && !history.current)
    history.current = new NativeHistory(bridge, setHistoryState, true);
  const [savedDrafts, setSavedDrafts] = useState<{
    drafts: Omit<NativeDraft, 'content'>[];
    nextId: string | null;
  }>();
  const [originalDraft, setOriginalDraft] = useState<NativeDraft>();
  const [grantFacts, setGrantFacts] = useState<NativeGrantFacts>();
  const [queueFocusKey, setQueueFocusKey] = useState(0);
  const [editor, setEditor] = useState<DesktopEditor>('auto');
  const [settingsRevision, setSettingsRevision] = useState(0);
  const [, choiceChanged] = useState(0);
  const modelChoices = useRef(new Map<string, NativeModelChoice>());
  const modelSnapshots = useRef(new NativeModelSnapshots());
  const composerSnapshots = useRef(new NativeDisplayCache<CachedComposer>());
  const workspaceSnapshots = useRef(new NativeDisplayCache<NativeWorkspaceGitStatus>());
  const composerSource = useRef<
    | {
        bridge: NativeBridge;
        generation: number;
        storeId?: string;
        revision: number;
        id: number;
      }
    | undefined
  >(undefined);
  const displayConnectionChanged =
    composerSource.current?.bridge !== bridge ||
    composerSource.current.generation !== (state?.generation ?? 0) ||
    composerSource.current.storeId !== directory?.storeId;
  if (displayConnectionChanged || composerSource.current?.revision !== settingsRevision) {
    composerSnapshots.current.clear();
    if (displayConnectionChanged) workspaceSnapshots.current.clear();
    composerSource.current = {
      bridge,
      generation: state?.generation ?? 0,
      storeId: directory?.storeId,
      revision: settingsRevision,
      id: (composerSource.current?.id ?? 0) + 1,
    };
  }
  const cachedComposer =
    frame.preview?.sourceId === composerSource.current.id ? frame.preview : undefined;
  const [resolvedChoice, setResolvedChoice] = useState<{
    identity: string;
    choice?: NativeModelChoice;
    ready: boolean;
    display?: NativeModelDisplay;
    settled: boolean;
  }>();
  const planModes = useRef(new Map<string, symbol>());
  const loadedPlanModes = useRef(new Set<string>());
  const [, planModeChanged] = useState(0);
  const lastReportedCompressionRefusal = useRef<string | undefined>(undefined);
  const [compressionNotice, setCompressionNotice] = useState<{
    generation: number;
    storeId: string;
    sessionId: string;
    commandId: string;
    afterMessageId?: string;
    outcomeUnknown?: boolean;
    accepted?: boolean;
  }>();
  const generation = useRef(0),
    historyEpoch = useRef<number | undefined>(undefined),
    viewIntent = useRef(0),
    scheduledOpenPage = useRef<{ page: number; nonce: number } | undefined>(undefined),
    draftRevision = useRef(0),
    compressionRequest = useRef(false),
    writing = useRef(false);
  const failureNoticeWindow = useRef(Date.now());
  const errorPresentationScope = JSON.stringify([
    state?.generation ?? generation.current,
    directory?.storeId,
    utilityView ? undefined : state?.selection?.session.id,
    utilityView ? undefined : viewIntent.current,
    pageIntent.current,
    settingsOpen ? 'settings' : utilityView ? primaryUtility : preparing ? 'new' : 'conversation',
  ]);
  const {
    message: operationMessage,
    report: showOperationMessage,
    dismiss: dismissOperationMessage,
  } = useNativeErrorFeedback(errorPresentationScope);
  const sessionDialogFeedback = useNativeErrorFeedback(errorPresentationScope);
  const {
    message: inputErrorMessage,
    report: showInputError,
    dismiss: dismissInputError,
  } = useNativeErrorFeedback(
    JSON.stringify([
      state?.generation ?? generation.current,
      directory?.storeId,
      // A first submission owns the same Toast while its new Session takes over.
      preparing ? firstSubmission?.creation.sessionId : state?.selection?.session.id,
      pageIntent.current,
      utilityView,
      settingsOpen,
    ]),
  );
  const draftFeedbackScope = JSON.stringify([
    state?.generation ?? generation.current,
    directory?.storeId,
  ]);
  // The deletion receipt remains visible when the deleted conversation hands off to a new one.
  const sessionDeletionFeedback = useNativeFeedback(draftFeedbackScope);
  const {
    message: draftPersistenceMessage,
    report: showDraftPersistenceError,
    dismiss: dismissDraftPersistenceError,
  } = useNativeErrorFeedback(draftFeedbackScope);
  const draftFeedback = useMemo(
    () => ({ scope: draftFeedbackScope, failures: new Set<string>(), shownKey: '' }),
    [draftFeedbackScope],
  );
  const currentDraftFeedback = useRef(draftFeedback);
  currentDraftFeedback.current = draftFeedback;
  const quitFeedback = useRef({ active: false, epoch: 0 });
  const reportDraftPersistenceError = useCallback(
    (key: string, message: string, epoch: number, notify = true) => {
      if (currentDraftFeedback.current !== draftFeedback) return;
      const first = !draftFeedback.failures.has(key);
      draftFeedback.failures.add(key);
      if (!notify && draftFeedback.shownKey === key) {
        draftFeedback.shownKey = '';
        showDraftPersistenceError();
      }
      if (!first || !notify || quitFeedback.current.active || epoch !== quitFeedback.current.epoch)
        return;
      draftFeedback.shownKey = key;
      showDraftPersistenceError(message);
    },
    [draftFeedback, showDraftPersistenceError],
  );
  const clearDraftPersistenceError = useCallback(
    (key: string) => {
      if (
        currentDraftFeedback.current !== draftFeedback ||
        dirtyDrafts.current.has(key) ||
        noteDraftStates.current.get(key)?.uncertain
      )
        return;
      draftFeedback.failures.delete(key);
      setNoteSaveError('', key);
      if (draftFeedback.shownKey !== key) return;
      draftFeedback.shownKey = '';
      showDraftPersistenceError();
    },
    [draftFeedback, showDraftPersistenceError, setNoteSaveError],
  );
  const onDraftFlushState = useRef<(active: boolean) => void>(() => {});
  onDraftFlushState.current = (active) => {
    quitFeedback.current.active = active;
    if (!active) return;
    // Main owns the blocking quit error. Retire this Toast and callbacks begun
    // before the attempt, without treating their unsaved data as recovered.
    quitFeedback.current.epoch++;
    draftFeedback.shownKey = '';
    showDraftPersistenceError();
  };
  useEffect(() => {
    if (!firstPreflightError || firstSubmission) return;
    setFirstPreflightError(undefined);
    if (
      preparing &&
      firstPreflightError.generation === generation.current &&
      firstPreflightError.page === pageIntent.current &&
      firstPreflightError.scope === newTextScope
    )
      showInputError(firstPreflightError.message);
  }, [firstPreflightError, firstSubmission, preparing, newTextScope, showInputError]);
  const currentToast =
    inputErrorMessage ??
    draftPersistenceMessage ??
    operationMessage ??
    sessionDeletionFeedback.message;
  const setError = useCallback(
    (message: string | undefined, operation?: string) =>
      showOperationMessage(
        message === '' ? undefined : humanReadableOperationError(message, operation),
      ),
    [showOperationMessage],
  );
  const workspaceRemovalUnavailable = state?.workspaceRemovalUnavailable;
  const removalUnavailableReported = useRef(false);
  useEffect(() => {
    if (startup !== 'ready' || workspaceRemovalUnavailable === undefined) return;
    if (workspaceRemovalUnavailable && !removalUnavailableReported.current)
      showOperationMessage('暂时无法确认项目移除结果。');
    removalUnavailableReported.current = workspaceRemovalUnavailable;
  }, [startup, workspaceRemovalUnavailable, showOperationMessage]);
  const workspaceRemovalResults = useMemo(
    () =>
      state?.workspaceRemovalSubmissions?.flatMap(({ phase, commandId, label }) =>
        phase === 'unknown' && commandId ? [{ id: commandId, label }] : [],
      ),
    [state?.workspaceRemovalSubmissions],
  );
  const sessionMutationResults = useMemo(
    () =>
      state?.sessionSubmissions?.flatMap(({ source, kind, phase, intent, label }) =>
        (source === 'directory' || source === 'message') &&
        phase === 'unknown' &&
        intent.expectedStoreId === directory?.storeId
          ? [
              {
                id: intent.commandId,
                label: `${kind === 'fork' ? '创建分支' : kind === 'rename' ? '重命名' : '删除'} · ${label}`,
              },
            ]
          : [],
      ),
    [state?.sessionSubmissions, directory?.storeId],
  );
  const sessionStoreId = state?.selection?.storeId ?? directory?.storeId;
  const pendingSessionMutationIds = useMemo(() => {
    const ids = new Set<string>();
    for (const { phase, sessionId, intent } of state?.sessionSubmissions ?? []) {
      if (intent.expectedStoreId === sessionStoreId && isPendingSessionMutation(phase))
        ids.add(sessionId);
    }
    return ids;
  }, [state?.sessionSubmissions, sessionStoreId]);
  const [failedReads, setFailedReads] = useState<{
    state?: string;
    directory?: string;
    selection?: {
      key: string;
      sessionId: string;
      freshPresentation?: boolean;
      preserveHistory?: boolean;
    };
  }>({});
  const sessionRecovery = useRef(new NativeSessionRecovery());
  const [, recoveryVisibilityChanged] = useState(0);
  const [pending, setPending] = useState(false);
  const [sending, setSending] = useState(false);
  const [dispatchingInputDraft, setDispatchingInputDraft] = useState<{
    key: string;
    commandId: string;
    draft: { content: string };
    attachmentIds: readonly string[];
  }>();
  const [firstSendProgress, setFirstSendProgress] = useState<{
    commandId: string;
    generation: number;
    created?: true;
    creation?: NativeCreation['input'];
    text?: string;
  }>();
  const [replyPreparation, setReplyPreparation] = useState<{
    commandId: string;
    scope: string;
    generation: number;
    submitted?: true;
  }>();
  const firstWorktreeOwnsPreparation =
    !!firstSubmission?.worktree &&
    firstOpenPage.current === pageIntent.current &&
    (!reopenWorktree || reopenWorktree === firstSubmission.commandId) &&
    firstSubmission.creation.expectedStoreId === directory?.storeId &&
    firstSubmission.creation.workspaceId === newWorkspace;
  const firstWorktreeStatus = firstSubmission?.result?.worktree?.status;
  const firstWorktreePending =
    firstWorktreeOwnsPreparation &&
    firstSubmission.result?.phase !== 'failed' &&
    (!firstSubmission.result?.worktree || !firstConversationPublished(firstSubmission.result));
  const firstWorktreeCreation =
    firstWorktreeOwnsPreparation && firstSubmission.worktreeSessionCreated
      ? firstSubmission.creation
      : undefined;
  const worktreeInputLocked =
    firstWorktreePending && !worktreePreparationEnded(firstWorktreeStatus);
  const preparationBranch =
    newBranch?.workspaceId === newWorkspace && newBranch.storeId === directory?.storeId
      ? newBranch
      : undefined;
  const worktreeAvailable = preparationBranch?.worktreeAvailable === true;
  const worktreeBranchUnavailable =
    targetWorktreeBranch !== undefined &&
    !preparationBranch?.branches.includes(targetWorktreeBranch);
  const worktreeSendBlocked =
    newWorktree && !boundWorktreeDraft && (!worktreeAvailable || worktreeBranchUnavailable);
  const worktreeHeadLabel = preparationBranch?.current ?? '当前提交';
  useLayoutEffect(() => {
    if (!preparing || primaryUtility || !directory?.storeId) return;
    const remember = () => {
      try {
        const commandId = firstWorktreeOwnsPreparation ? firstSubmission?.commandId : undefined;
        window.sessionStorage.setItem(
          'kite.visibleWorktreePreparation',
          JSON.stringify([directory.storeId, commandId ?? null, newWorkspace]),
        );
      } catch {}
    };
    window.addEventListener('pagehide', remember);
    return () => window.removeEventListener('pagehide', remember);
  }, [
    preparing,
    primaryUtility,
    firstWorktreeOwnsPreparation,
    firstSubmission,
    directory?.storeId,
    newWorkspace,
  ]);
  const firstInputAwaitingApplication =
    firstOpenPage.current === pageIntent.current &&
    (!reopenWorktree || reopenWorktree === firstSubmission?.commandId) &&
    firstSubmission?.result?.phase === 'accepted' &&
    !firstConversationPublished(firstSubmission.result);
  const latestInputCommands = useRef(new Map<string, string>());
  const [inputDeliveries, setInputDeliveries] = useState(
    new Map<
      string,
      {
        storeId: string;
        sessionId: string;
        kind: 'run.start' | 'input.steer' | 'input.follow_up';
        targetRunId?: string;
        afterMessageId?: string;
        afterInputCommandId?: string;
        text: string;
        phase: 'sending' | 'unknown' | 'failed' | 'accepted';
        error?: string;
        files?: readonly { name: string }[];
        images?: readonly { name: string }[];
      }
    >(),
  );

  const [removingWorkspace, setRemovingWorkspace] = useState<string>();
  const [expandedExecutions, setExpandedExecutions] = useState<{
    identity: string;
    ids: Set<string>;
  }>({ identity: '', ids: new Set() });
  const readLifecycle = useRef({ epoch: 0, quitting: false });
  const searchStore = directory?.storeId;
  const searchAvailable =
    !!directory &&
    !directory.unavailable &&
    failedReads.directory !== JSON.stringify([generation.current, readLifecycle.current.epoch]);
  const preparationReadsReady =
    startup === 'ready' &&
    searchAvailable &&
    !!directory?.storeId &&
    !!state?.generation &&
    directoryObservation?.generation === state.generation &&
    (!state.directory || state.directory.storeId === directory.storeId) &&
    !state.backgroundUnavailable;
  const preparationDraftReadable =
    preparationReadsReady &&
    (!boundWorktreeDraft ||
      (state?.selection?.session.id === boundWorktreeDraft.sessionId &&
        state.selection.storeId === boundWorktreeDraft.expectedStoreId &&
        !state.selection.viewLoading));
  const preparationWorkspaceRegistered =
    (projectless && directory?.canStartProjectless) ||
    (!!newWorkspace && !!directory?.workspaces.some((workspace) => workspace.id === newWorkspace));
  // Restoring a draft is read-only; no restart path invokes submit.
  // biome-ignore lint/correctness/useExhaustiveDependencies: Keys, not changing hook closures, own hydration.
  useEffect(() => {
    if (!state?.pendingAttachmentDrafts) return;
    if (preparing && directory?.storeId && newWorkspace) {
      // A failed restore stays parked until the user opens this preparation again.
      if (preparationReadsReady && !imageDrafts.restoreError(newImageScope))
        void imageDrafts.restore(
          newImageScope,
          newDraftSessionId,
          boundWorktreeDraft ? undefined : newWorkspace,
        );
    } else if (state.selection && !state.selection.session.parentSessionId) {
      void imageDrafts.restore(
        imageScope(state.selection.storeId, state.selection.session.id),
        state.selection.session.id,
      );
    }
    for (const caller of state.callerSubmissions ?? []) {
      if (caller.phase === 'rejected' && caller.attachmentRecovery)
        imageDrafts.recovery(
          imageScope(caller.scope.storeId, caller.attachmentRecovery.sessionId),
          caller.request.commandId,
          caller.attachmentRecovery,
        );
    }
    // The hook owns same-scope deduplication and connection-generation cancellation.
  }, [
    state?.pendingAttachmentDrafts,
    state?.callerSubmissions,
    state?.generation,
    state?.selection?.storeId,
    state?.selection?.session.id,
    state?.selection?.session.parentSessionId,
    preparing,
    preparationReadsReady,
    directory?.storeId,
    newWorkspace,
    newImageScope,
  ]);
  // Once the original Session exists, its submitted attachments can leave the shared new draft.
  // biome-ignore lint/correctness/useExhaustiveDependencies: The transfer is keyed by the confirmed original command.
  useEffect(() => {
    if (
      !firstSubmission?.worktreeSessionCreated ||
      !firstSubmission.imageScope ||
      !(
        firstSubmission.hasAttachments ||
        firstSubmission.imageIds?.length ||
        firstSubmission.files?.length
      ) ||
      state?.selection?.session.id !== firstSubmission.creation.sessionId ||
      state.selection.storeId !== firstSubmission.creation.expectedStoreId ||
      movedWorktreeDrafts.current.has(firstSubmission.commandId)
    )
      return;
    const target = imageScope(
      firstSubmission.creation.expectedStoreId,
      firstSubmission.creation.sessionId,
    );
    if (firstSubmission.imageScope === target) return;
    const source = firstSubmission.imageScope;
    const { commandId } = firstSubmission;
    movedWorktreeDrafts.current.add(commandId);
    void imageDrafts
      .restore(source, 'new-conversation', firstSubmission.creation.workspaceId)
      .then(() => imageDrafts.move(source, target, commandId))
      .catch(() => {});
  }, [firstSubmission, state?.selection?.storeId, state?.selection?.session.id]);
  const searchGeneration = state?.generation;
  const searchBridge = window.kiteNativeSessionSearch;
  const sessionSearch = useMemo(
    () =>
      searchStore
        ? {
            scope: JSON.stringify([searchGeneration, searchStore]),
            available: searchAvailable,
            render: (props: import('@kite-ai/ui/desktop/session-search').SessionSearchProps) =>
              searchBridge ? (
                <NativeSessionSearch
                  key={JSON.stringify([searchGeneration, searchStore])}
                  {...props}
                  bridge={searchBridge}
                  onUnavailable={() => setError('暂时无法打开会话搜索，请重试。')}
                />
              ) : (
                <UnavailableNativeSessionSearch
                  {...props}
                  onUnavailable={() => setError('暂时无法打开会话搜索，请重试。')}
                />
              ),
          }
        : undefined,
    [searchStore, searchGeneration, searchAvailable, setError],
  );
  const selectionRead = useRef<
    | {
        sessionId: string;
        holdPresentation: boolean;
        preservedHistoryScope?: string;
        latest?: NativeState;
      }
    | undefined
  >(undefined);
  const rememberLatestDraft = useRef<() => void>(() => {});
  rememberLatestDraft.current = rememberDraft;
  const selected = useRef<string | undefined>(undefined);
  const worktreeInSession =
    preparing &&
    firstOpenPage.current === pageIntent.current &&
    firstWorktreeCreation?.sessionId === selected.current
      ? firstWorktreeCreation
      : undefined;
  const preparationPage = preparing && !worktreeInSession;
  const hideSessionPanels = preparationPage && !utilityView;
  const acceptRemovedSelection = useRef(finishRemovedSelection);
  acceptRemovedSelection.current = finishRemovedSelection;
  const parentHistoryVisible = useRef(true);
  const coveredHistoryNotice = useRef<NativeHistoryChange | undefined>(undefined);
  type StateReadIntent = { current: number; nonce: number; epoch: number };
  type QueuedStateRead = {
    intent: StateReadIntent;
    promise: Promise<void>;
    resolve: () => void;
    reject: (cause: unknown) => void;
  };
  const stateRefresh = useRef<{
    active?: { promise: Promise<void> };
    queued?: QueuedStateRead;
  }>({});
  const verifiedReplyBodies = useRef(new Map<string, { identity: string; text: string }>());
  const reasoningBodies = useRef(new NativeReasoningCache());
  const operationDiffs = useRef(new NativeDisplayCache<NativeFileChangeDetail>());
  const [verifiedReplyRevision, renderVerifiedReply] = useState(0);
  const transcriptDisplay = useRef(new NativeTranscriptDisplay());
  const transcriptProjection = useRef(new NativeTranscriptProjection());
  const plainHistory = useRef(new NativePlainHistory());
  const interactionDrafts = useRef(
    new Map<
      string,
      InteractionDraft & {
        storeId: string;
        sourceSessionId: string;
        presentationSessionId: string;
        cardId: string;
      }
    >(),
  );
  const [dispatchingQuestions, setDispatchingQuestions] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  function acceptDirectory(value: NativeDirectory) {
    const currentGeneration = generation.current;
    setDirectoryObservation((previous) => {
      const oldLayout = previous?.value.sessionSidebar;
      const layout = value.sessionSidebar;
      return {
        generation: currentGeneration,
        value:
          previous?.generation === currentGeneration &&
          previous.value.storeId === value.storeId &&
          oldLayout?.revision !== undefined &&
          layout?.revision !== undefined &&
          oldLayout.revision > layout.revision
            ? { ...value, sessionSidebar: oldLayout }
            : value,
      };
    });
    if (startupPhase.current === 'loading' && value.unavailable) {
      startupDirectoryUnavailable.current = true;
      startupPhase.current = 'failed';
      setStartupError('native_directory_unavailable');
      setStartup('failed');
    } else if (
      !value.unavailable &&
      (startupPhase.current === 'loading' || startupDirectoryUnavailable.current)
    ) {
      // A complete observation from this generation may recover while the user
      // is still on the retry page. Explicit retries revoke the old generation.
      startupDirectoryUnavailable.current = false;
      startupPhase.current = 'ready';
      setStartupError('');
      setStartup('ready');
    }
  }
  function finishRemovedSelection(value: NativeState) {
    const removed = value.removedSelection;
    if (
      !removed ||
      selected.current !== removed.sessionId ||
      (value.directory && value.directory.storeId !== removed.storeId)
    )
      return;
    rememberDraft();
    selected.current = undefined;
    viewIntent.current++;
    selectionRead.current = undefined;
    history.current?.clearReading();
    setFrame((previous) => ({
      ...previous,
      models: undefined,
      pendingSessionId: undefined,
      preview: undefined,
    }));
    setDraft('');
    if (!preparationPage && !utilityView) prepareConversation(removed.workspaceId);
  }
  function apply(
    result: NativeResult,
    preparedView?: { draft: string; models?: NativePreparedModels },
  ) {
    if (result && 'generation' in result && result.generation === generation.current) {
      acceptRemovedSelection.current(result);
      const reading = selectionRead.current;
      const hold = reading?.holdPresentation && result.selection?.session.id === reading.sessionId;
      if (reading?.holdPresentation) reading.latest = result;
      // Global failures and directory facts still publish while the current
      // reading stays paused until the target footer can be painted coherently.
      const value: NativeState = hold ? { ...result, selection: undefined } : result;
      noteReceipts.current = value.callerSubmissions ?? [];
      for (const caller of value.callerSubmissions ?? []) {
        const key = imageScope(caller.scope.storeId, caller.scope.sessionId);
        const phase = caller.withdrawn ? 'accepted' : caller.phase;
        const submitted = submittedWorktreeDrafts.current.get(key);
        if (
          submitted?.commandId === caller.request.commandId &&
          caller.draft?.id === submitted.id &&
          caller.draft.revision === String(submitted.revision) &&
          (phase === 'accepted' || phase === 'applied' || phase === 'rejected')
        )
          settleWorktreeDraft(
            key,
            caller.scope.sessionId,
            submitted.commandId,
            phase !== 'rejected',
          );
        if (caller.draft?.browserAnnotations)
          browserNotesRef.current.restoreBinding(
            caller.request.commandId,
            key,
            caller.draft.browserAnnotations,
            phase,
          );
        browserNotesRef.current.settle(caller.request.commandId, phase, key);
        if (caller.attachmentDraft && ['accepted', 'applied'].includes(phase)) {
          const proof = caller.attachmentDraft;
          const attachmentKey =
            proof.sessionId === 'new-conversation'
              ? JSON.stringify([caller.scope.storeId, 'new-conversation', proof.workspaceId])
              : imageScope(caller.scope.storeId, proof.sessionId);
          // The connection watcher outlives render closures. Receipt reconciliation
          // must use the current attachment owner, not its pre-attach generation.
          imageDraftsRef.current.accepted(attachmentKey, proof.revision, proof.ids);
        }
      }
      if (value.directory)
        for (const attempt of value.conversationWorktrees ?? [])
          if (attempt.status === 'cancelled' || attempt.status === 'failed')
            settleWorktreeDraft(
              imageScope(value.directory.storeId, attempt.sessionId),
              attempt.sessionId,
              attempt.commandId,
              false,
            );
      for (const input of value.inputSubmissions)
        if (input.withdrawn || ['accepted', 'applied', 'terminal'].includes(input.phase))
          consumeInputDraft(input.intent.commandId, input.intent.expectedStoreId, input.sessionId);
      for (const caller of value.callerSubmissions ?? [])
        if (caller.withdrawn || ['accepted', 'applied'].includes(caller.phase)) {
          rememberConsumedDraft(caller.request.commandId, caller.scope, caller.draft);
          consumeInputDraft(caller.request.commandId, caller.scope.storeId, caller.scope.sessionId);
          reconcileRestoredPlainDraft(caller);
        }
      if (value.directory) acceptDirectory(value.directory);
      historyEpoch.current = value.historyEpoch;
      // Main has verified the exact answer_saved receipt. Promise resolution and
      // omission from a bounded pending page are not confirmation of an answer.
      for (const submission of value.interactionSubmissions)
        if (submission.phase === 'accepted' && submission.receipt)
          interactionDrafts.current.delete(questionDraftKey(submission.interaction));
      if (value.interactionSubmissions.length)
        setDispatchingQuestions((previous) => {
          const observed = value.interactionSubmissions.map((row) =>
            questionDraftKey(row.interaction),
          );
          if (!observed.some((key) => previous.has(key))) return previous;
          const next = new Set(previous);
          for (const key of observed) next.delete(key);
          return next;
        });
      for (const card of value.selection?.interactions ?? []) {
        const currentKey = questionDraftKey(card);
        for (const [key, saved] of interactionDrafts.current)
          if (
            saved.storeId === card.originStoreId &&
            saved.sourceSessionId === card.sessionId &&
            saved.presentationSessionId === card.presentationSessionId &&
            saved.cardId === card.id &&
            (key !== currentKey || card.state !== 'pending')
          )
            interactionDrafts.current.delete(key);
      }
      const selecting = !!selectionRead.current;
      // A receipt in this selection can consume its cached draft before the prepared frame is published.
      const preparedDraft =
        preparedView && value.selection
          ? draftCache.current.get(imageScope(value.selection.storeId, value.selection.session.id))
          : undefined;
      if (preparedView) editorDraft.current = undefined;
      setFrame((previousFrame) => {
        const previous = previousFrame.state;
        // Main notifications cannot publish a pending navigation's business
        // selection before its complete prepared frame, including after failure.
        if (previousFrame.pendingSessionId && !preparedView) {
          const retained =
            previous?.generation === value.generation &&
            (!value.directory || value.directory.storeId === previous.selection?.storeId)
              ? previous.selection
              : undefined;
          return {
            ...previousFrame,
            state: {
              ...value,
              selection: retained ? { ...retained, viewLoading: true } : undefined,
            },
          };
        }
        const retainedSelection = previous?.selection;
        if (
          !value.selection &&
          retainedSelection &&
          previous.generation === value.generation &&
          (!value.directory || value.directory.storeId === retainedSelection.storeId) &&
          (selecting ||
            (selected.current === retainedSelection.session.id &&
              !value.backgroundUnavailable &&
              !value.callerUnavailable &&
              (!value.directory ||
                (!value.directory.unavailable &&
                  value.directory.sessions.some(
                    (session) => session.id === retainedSelection.session.id && !session.deletedAt,
                  )))))
        )
          // Main can return a directory-only state while the selected view is being
          // refreshed. Preserve its display and wait for a current observation to write.
          return {
            ...previousFrame,
            state: {
              ...value,
              selection: {
                ...retainedSelection,
                viewLoading: true,
                permissionUnavailable: true,
                permissions: undefined,
                permissionModeFacts: undefined,
              },
            },
          };
        const sameReading =
          previous?.generation === value.generation &&
          previous?.selection?.storeId === value.selection?.storeId &&
          previous?.selection?.session.id === value.selection?.session.id;
        const observedSelection =
          sameReading &&
          value.selection?.viewLoading &&
          !value.backgroundUnavailable &&
          !value.callerUnavailable
            ? {
                ...value.selection,
                permissions: value.selection.permissions ?? previous?.selection?.permissions,
              }
            : value.selection;
        return {
          ...previousFrame,
          state: { ...value, selection: observedSelection },
          ...(preparedView && {
            ...preparedView,
            draft: preparedDraft?.content ?? preparedView.draft,
            preparation: false,
            pendingSessionId: undefined,
            preview: undefined,
          }),
        };
      });
    }
  }
  async function report(
    action: () => Promise<unknown>,
    clearError = true,
    business: boolean | string = false,
  ) {
    try {
      if (clearError && business) {
        setError('');
      }
      return await action();
    } catch (cause) {
      if (!business) return undefined;
      const code =
        cause && typeof cause === 'object'
          ? ((cause as { code?: unknown }).code ?? (cause as { message?: unknown }).message)
          : undefined;
      setError(
        typeof code === 'string' && /^[a-z][a-z0-9_]{0,80}$/.test(code) ? code : undefined,
        typeof business === 'string' ? business : undefined,
      );
      return undefined;
    }
  }
  function isCurrentRead(current: number, epoch: number, nonce?: number) {
    return (
      !readLifecycle.current.quitting &&
      current === generation.current &&
      epoch === readLifecycle.current.epoch &&
      (nonce === undefined || nonce === viewIntent.current)
    );
  }
  function refresh(): Promise<void> {
    if (!bridge || !generation.current || readLifecycle.current.quitting) return Promise.resolve();
    const intent = {
      nonce: viewIntent.current,
      current: generation.current,
      epoch: readLifecycle.current.epoch,
    };
    const owned = (promise: Promise<void>) =>
      promise.catch((cause) => {
        if (isCurrentRead(intent.current, intent.epoch, intent.nonce)) throw cause;
      });
    if (!stateRefresh.current.active) return owned(startStateRead(intent));
    const queued = stateRefresh.current.queued;
    if (queued) {
      queued.intent = intent;
      return owned(queued.promise);
    }
    let resolve!: () => void;
    let reject!: (cause: unknown) => void;
    const promise = new Promise<void>((success, failure) => {
      resolve = success;
      reject = failure;
    });
    stateRefresh.current.queued = { intent, promise, resolve, reject };
    return owned(promise);
  }
  function startStateRead({ current, nonce, epoch }: StateReadIntent): Promise<void> {
    const promise = (async () => {
      if (!bridge || !isCurrentRead(current, epoch, nonce)) return;
      let value: NativeResult;
      try {
        value = await nativeReadDeadline(bridge.request({ method: 'state', generation: current }));
      } catch (cause) {
        if (!isCurrentRead(current, epoch, nonce)) return;
        setFailedReads((previous) => ({
          ...previous,
          state: JSON.stringify([current, epoch, nonce]),
        }));
        throw cause;
      }
      if (!isCurrentRead(current, epoch, nonce)) return;
      setFailedReads((previous) => (previous.state ? { ...previous, state: undefined } : previous));
      apply(value);
      if (
        value &&
        'generation' in value &&
        value.selection &&
        !value.backgroundUnavailable &&
        selected.current === value.selection.session.id &&
        !selectionRead.current?.holdPresentation &&
        parentHistoryVisible.current
      )
        history.current?.select(current, value.selection, value.historyEpoch);
    })();
    const active = { promise };
    stateRefresh.current.active = active;
    const finish = () => {
      if (stateRefresh.current.active !== active) return;
      const queued = stateRefresh.current.queued;
      stateRefresh.current = {};
      if (queued) {
        const { current, epoch, nonce } = queued.intent;
        if (!isCurrentRead(current, epoch, nonce)) queued.resolve();
        else void startStateRead(queued.intent).then(queued.resolve, queued.reject);
      }
    };
    // Settling a forced refresh does not wait forever for notifications arriving later.
    void promise.then(finish, finish);
    return promise;
  }
  async function readDirectory(): Promise<NativeDirectory | undefined> {
    if (!bridge || readLifecycle.current.quitting) return;
    const current = generation.current,
      epoch = readLifecycle.current.epoch;
    try {
      const value = await bridge.request({
        method: 'directory',
        generation: current,
      });
      if (!isCurrentRead(current, epoch)) return;
      if (!value || !('workspaces' in value)) throw Error('native_directory_unavailable');
      acceptDirectory(value);
      setFailedReads((previous) => ({
        ...previous,
        directory: value.unavailable ? JSON.stringify([current, epoch]) : undefined,
      }));
      return value;
    } catch (cause) {
      if (!isCurrentRead(current, epoch)) return;
      // Main's observer reset replaces this GET; the next directory state owns the display.
      const code = (cause as { code?: string; message?: string }).code ?? (cause as Error).message;
      if (code === 'directory_observation_changed') return;
      setFailedReads((previous) => ({
        ...previous,
        directory: JSON.stringify([current, epoch]),
      }));
      throw cause;
    }
  }
  async function readGrants(nextPage = false) {
    const scope = state?.selection;
    if (!bridge || !scope?.canReadPermissionGrants) return;
    const current = generation.current,
      nonce = viewIntent.current;
    const previous = nextPage ? grantFacts?.page : undefined;
    setGrantFacts(undefined);
    const value = await bridge.request({
      method: 'grants.read',
      generation: current,
      sessionId: scope.session.id,
      ...(previous
        ? {
            afterSeq: previous.nextAfterSeq!,
            upperSeq: previous.upperSeq,
            revision: previous.revision,
          }
        : {}),
    });
    if (
      current !== generation.current ||
      nonce !== viewIntent.current ||
      selected.current !== scope.session.id
    )
      return;
    if (value && 'observationId' in value && 'page' in value && 'items' in value.page)
      setGrantFacts({ observationId: value.observationId, page: value.page });
  }
  async function select(
    sessionId: string,
    keepCurrentDraft = true,
    keepPage?: 'scheduled' | 'outputLibrary',
    admitted?: NativeState,
  ) {
    if (!bridge || readLifecycle.current.quitting) return;
    setAgentBrowserOpen(false);
    if (preparing) void persistPreparationDraft.current().catch(() => {});
    if (keepCurrentDraft) rememberDraft();
    const savedDraft = keepCurrentDraft ? persistNoteDraft.current() : noteSaveQueue.current;
    const target = directory?.sessions.find(
      (session) => session.id === sessionId && !session.deletedAt && !session.parentSessionId,
    );
    const retained =
      directory && composerSnapshots.current.get(imageScope(directory.storeId, sessionId));
    const preview =
      retained?.sourceId === composerSource.current?.id &&
      retained?.workspaceId === target?.workspaceId
        ? retained
        : undefined;
    const firstHandoff =
      preparing && !keepCurrentDraft && firstRef.current?.creation.sessionId === sessionId;
    const freshPresentation =
      utilityView ||
      (preparing && !firstHandoff && state?.selection?.session.id !== sessionId) ||
      (!frame.preparation && frame.pendingSessionId !== undefined) ||
      !!preview;
    if (!keepPage)
      setFrame((previous) =>
        freshPresentation || (!previous.preparation && previous.pendingSessionId !== undefined)
          ? {
              ...previous,
              state: previous.state ? { ...previous.state, selection: undefined } : undefined,
              draft: '',
              models: undefined,
              preparation: false,
              pendingSessionId: sessionId,
              preview,
            }
          : { ...previous, pendingSessionId: sessionId, preview: undefined },
      );
    // Keep the submitted preparation visible until its own selected facts arrive.
    if (firstHandoff) firstOpenPage.current = pageIntent.current;
    else failureNoticeWindow.current = Date.now();
    if (keepPage !== 'scheduled') {
      if (!firstHandoff) setPreparing(false);
      if (!keepPage) setPrimaryUtility(undefined);
    }
    const nonce = ++viewIntent.current,
      current = generation.current,
      epoch = readLifecycle.current.epoch;
    if (keepPage === 'scheduled') scheduledOpenPage.current = { page: pageIntent.current, nonce };
    selected.current = sessionId;
    coveredHistoryNotice.current = undefined;
    // Revoke actions now; any retained target display remains presentation only.
    history.current?.pause();
    setModelInputTarget(undefined);
    setGrantFacts(undefined);
    // Keep the target presentation immediate, but finish the old owner's local
    // save before Main changes its selected authority. Never write it into the target.
    if (savedDraft !== idleDraftQueue) await savedDraft.catch(() => {});
    if (!isCurrentRead(current, epoch, nonce)) return;
    try {
      await readSelection(sessionId, current, nonce, epoch, { freshPresentation, admitted });
    } catch (error) {
      // The existing read recovery can confirm this same activation. Keep the
      // schedule page visible while the selected conversation is being verified.
      const code = error instanceof ClientError ? error.code : (error as Error)?.message;
      if (keepPage !== 'scheduled' || code !== 'native_selection_changed') throw error;
    }
  }
  async function exitWorktree() {
    if (
      !selection ||
      selected.current !== selection.session.id ||
      preparing ||
      utilityView ||
      worktreeExitRead.current ||
      readLifecycle.current.quitting
    )
      return;
    const original = selection,
      current = generation.current,
      nonce = viewIntent.current,
      epoch = readLifecycle.current.epoch,
      operation = {};
    worktreeExitRead.current = operation;
    setWorktreeExitPending(true);
    setWorktreeExitNotice(undefined);
    try {
      const fresh = await readDirectory();
      if (!isCurrentRead(current, epoch, nonce) || selected.current !== original.session.id) return;
      const target = resolveNativeWorktreeExit(fresh, original);
      if (target.kind !== 'source') {
        setWorktreeExitNotice({
          key: imageScope(original.storeId, original.session.id),
          nonce,
          text:
            target.kind === 'already_source'
              ? '当前已是工作树的创建来源会话；返回来源只切换查看的会话，不改变执行目录或删除工作树。'
              : '无法核实工作树的唯一来源会话。请从侧栏选择来源项目或会话；草稿和工作树均已保留，未发送模型任务。',
        });
        return;
      }
      pageIntent.current++;
      await select(target.sessionId);
      if (isCurrentRead(current, epoch, nonce + 1) && selected.current === target.sessionId)
        setWorktreeExitNotice({
          key: imageScope(original.storeId, target.sessionId),
          nonce: nonce + 1,
          text: '已返回来源会话；工作树、未发送草稿和原任务均保留。',
        });
    } finally {
      if (worktreeExitRead.current === operation) {
        worktreeExitRead.current = undefined;
        setWorktreeExitPending(false);
      }
    }
  }
  async function readSelection(
    sessionId: string,
    current: number,
    nonce: number,
    epoch: number,
    {
      freshPresentation = false,
      preserveHistory = false,
      admitted,
    }: {
      freshPresentation?: boolean;
      preserveHistory?: boolean;
      admitted?: NativeState;
    } = {},
  ) {
    if (!isCurrentRead(current, epoch, nonce)) return;
    const original: NonNullable<typeof selectionRead.current> = {
      sessionId,
      holdPresentation: true,
      preservedHistoryScope: preserveHistory ? nativeHistoryScope(state) : undefined,
    };
    selectionRead.current = original;
    const retainedPresentation =
      !preparing &&
      state?.selection?.session.id !== sessionId &&
      directory &&
      !directory.unavailable &&
      composerSnapshots.current.get(imageScope(directory.storeId, sessionId)) &&
      directory.sessions.some(
        (session) => session.id === sessionId && !session.deletedAt && !session.parentSessionId,
      )
        ? afterNativePresentation(window)
        : undefined;
    let preparedDraft: { value: NativeResult } | { error: unknown } | undefined;
    let preparedView: { draft: string; models?: NativePreparedModels } | undefined;
    try {
      // Attach already activates a restored selection in this new generation.
      // Rebuild its readers without creating a second selection/reconciliation.
      let value: NativeResult =
        admitted ??
        (await nativeReadDeadline(
          bridge.request({
            method: 'select',
            generation: current,
            sessionId,
            activationId: nonce,
          }),
        ));
      // Verify the target while its retained tree resumes, then adopt the fresh view.
      if (retainedPresentation) await retainedPresentation;
      if (!isCurrentRead(current, epoch, nonce)) return;
      if (value && 'generation' in value && value.selection?.session.id === sessionId) {
        const targetSelection = value.selection;
        let targetModels: NativePreparedModels | undefined;
        const draftRead =
          !targetSelection.session.parentSessionId &&
          !draftCache.current.has(imageScope(targetSelection.storeId, sessionId))
            ? nativeReadDeadline(
                bridge.request({ method: 'draft.read', generation: current, sessionId }),
              ).then(
                (value) => ({ value }),
                (error: unknown) => ({ error }),
              )
            : undefined;
        const scope = nativeModelScope(
          current,
          targetSelection,
          undefined,
          String(settingsRevision),
        );
        original.latest = undefined;
        if (
          !targetSelection.canReadHistoryPreviews &&
          (freshPresentation || !state?.selection || !modelSnapshots.current.get(scope))
        ) {
          const prepared = await modelSnapshots.current.prepare(
            bridge,
            current,
            targetSelection,
            undefined,
            String(settingsRevision),
          );
          if (!isCurrentRead(current, epoch, nonce)) return;
          const latestStore = selectionRead.current?.latest?.directory?.storeId;
          if (latestStore && latestStore !== targetSelection.storeId) return;
          if (prepared.facts) modelSnapshots.current.set(scope, prepared.facts);
          targetModels = prepared;
        }
        if (draftRead) {
          preparedDraft = await draftRead;
          if (!isCurrentRead(current, epoch, nonce)) return;
          const latestStore = selectionRead.current?.latest?.directory?.storeId;
          if (latestStore && latestStore !== targetSelection.storeId) return;
        }
        if (preparedDraft && 'error' in preparedDraft) throw preparedDraft.error;
        const latest = selectionRead.current?.latest;
        if (latest) {
          const matching =
            latest.selection?.session.id === sessionId &&
            latest.selection.storeId === targetSelection.storeId &&
            latest.selection.viewSelection === targetSelection.viewSelection;
          value = matching
            ? latest
            : {
                ...latest,
                // The acknowledged identity remains readable, but a later withdrawal
                // must revoke its facts rather than resurrect the earlier permissions.
                selection: {
                  ...targetSelection,
                  permissions: undefined,
                  permissionUnavailable: true,
                  viewLoading: !latest.backgroundUnavailable && !latest.callerUnavailable,
                },
              };
        }
        original.holdPresentation = false;
        if (!preserveHistory) history.current?.preview(sessionId);
        draftOwner.current = imageScope(targetSelection.storeId, sessionId);
        const saved = preparedDraft && 'value' in preparedDraft ? preparedDraft.value : undefined;
        preparedView = {
          draft:
            draftCache.current.get(draftOwner.current)?.content ??
            (saved &&
            'content' in saved &&
            'storeId' in saved &&
            saved.storeId === targetSelection.storeId
              ? saved.content
              : ''),
          models: targetModels,
        };
      }
      if (!preparedView) throw Error('native_selection_unavailable');
      apply(value, preparedView);
      if (!isCurrentRead(current, epoch, nonce)) return;
      if (
        value &&
        'generation' in value &&
        value.selection &&
        !value.backgroundUnavailable &&
        parentHistoryVisible.current
      )
        history.current?.select(current, value.selection, value.historyEpoch);
      if (value && 'generation' in value && !value.selection?.session.parentSessionId) {
        if (preparedDraft && 'error' in preparedDraft) throw preparedDraft.error;
        const saved = preparedDraft
          ? preparedDraft.value
          : await nativeReadDeadline(
              bridge.request({ method: 'draft.read', generation: current, sessionId }),
            );
        if (!isCurrentRead(current, epoch, nonce)) return;
        if (saved && 'content' in saved && 'revision' in saved) {
          const key = imageScope(saved.storeId, sessionId);
          const known = noteDraftStates.current.get(key);
          const submitted = submittedWorktreeDrafts.current.get(key);
          if (
            submitted?.id === saved.id &&
            isCommittedPlainDraftClear(
              saved,
              submitted.revision,
              firstRef.current?.commandId === submitted.commandId
                ? (firstRef.current.result?.worktree?.continuation?.commandId ??
                    submitted.commandId)
                : submitted.commandId,
            )
          )
            settleWorktreeDraft(key, sessionId, submitted.commandId, true);
          const cached = draftCache.current.get(key);
          let restoredPlain: NonNullable<typeof known>['restoredPlain'];
          if (
            cached &&
            known?.restoredPlain?.snapshot === cached &&
            known.id === saved.id &&
            known.workspaceId === saved.workspaceId &&
            saved.rootSessionId === sessionId &&
            isCommittedPlainDraftClear(saved, known.revision)
          ) {
            draftCache.current.set(key, { content: '' });
          } else if (
            saved.content &&
            saved.storeId === value.selection?.storeId &&
            saved.workspaceId === value.selection.session.workspaceId &&
            saved.rootSessionId === sessionId &&
            !saved.browserAnnotations?.length &&
            !saved.outputFiles?.length &&
            !saved.annotationImageOffset &&
            (!cached ||
              (known?.restoredPlain?.snapshot === cached && known.revision === saved.revision))
          ) {
            const snapshot = cached ?? { content: saved.content };
            draftCache.current.set(key, snapshot);
            restoredPlain = { snapshot, reading: false };
          }
          rememberRestoredWorktreeDraft(key, saved);
          setDraft(draftCache.current.get(key)?.content ?? saved.content);
          browserNotesRef.current.restore(key, saved.browserAnnotations);
          imageDrafts.addFiles(
            key,
            (saved.outputFiles ?? []).map((output) => ({
              id: output.id,
              name: outputDraftLabel(output),
              uri: outputDraftUri(output),
              prepared: true,
              output,
            })),
          );
          for (const caller of noteReceipts.current)
            if (
              imageScope(caller.scope.storeId, caller.scope.sessionId) === key &&
              caller.draft?.browserAnnotations
            )
              browserNotesRef.current.restoreBinding(
                caller.request.commandId,
                key,
                caller.draft.browserAnnotations,
                caller.phase,
              );
          let signature =
            known?.revision === saved.revision
              ? known.signature
              : JSON.stringify({
                  content: saved.content,
                  browserAnnotations: saved.browserAnnotations ?? [],
                  annotationImageOffset: saved.annotationImageOffset ?? 0,
                  outputFiles: saved.outputFiles ?? [],
                });
          for (const caller of noteReceipts.current)
            if (
              caller.scope.storeId === saved.storeId &&
              caller.scope.sessionId === sessionId &&
              caller.draft?.id === saved.id &&
              caller.draft.revision === String(saved.revision) &&
              caller.draft.browserAnnotations &&
              JSON.stringify(caller.draft.browserAnnotations) ===
                JSON.stringify(annotationReceiptRefs(saved))
            ) {
              const restored = draftCache.current.get(key) ?? {
                content: saved.content,
              };
              if (!draftCache.current.has(key)) draftCache.current.set(key, restored);
              submittedDrafts.current.set(caller.request.commandId, {
                storeId: saved.storeId,
                sessionId,
                draft: restored.content === saved.content ? restored : { content: saved.content },
              });
              signature = JSON.stringify({
                content: saved.content,
                browserAnnotations: saved.browserAnnotations,
                annotationImageOffset: saved.annotationImageOffset ?? 0,
              });
            }
          noteDraftStates.current.delete(key);
          noteDraftStates.current.set(key, {
            id: saved.id,
            workspaceId: saved.workspaceId,
            revision: saved.revision,
            savedContent: saved.content,
            signature,
            restoredPlain,
            managed:
              !!saved.content ||
              !!saved.browserAnnotations?.length ||
              !!saved.outputFiles?.length ||
              known?.managed,
          });
          draftRevision.current = saved.revision;
          for (const caller of noteReceipts.current) reconcileRestoredPlainDraft(caller);
          trimSavedDrafts(key);
        }
      }
      if (isCurrentRead(current, epoch, nonce)) {
        setFailedReads((previous) =>
          previous.selection ? { ...previous, selection: undefined } : previous,
        );
        if (
          scheduledOpenPage.current?.page === pageIntent.current &&
          scheduledOpenPage.current.nonce === nonce
        ) {
          scheduledOpenPage.current = undefined;
          pageIntent.current++;
          setPrimaryUtility(undefined);
          setPreparing(false);
        }
        // A recovered first selection completes the same handoff as its initial
        // read. Keep this here so an automatic retry cannot leave preparing set.
        if (
          !original.holdPresentation &&
          selected.current === sessionId &&
          firstOpenPage.current === pageIntent.current &&
          firstRef.current?.creation.sessionId === sessionId &&
          value &&
          'generation' in value &&
          value.selection?.storeId === firstRef.current.creation.expectedStoreId &&
          (!firstRef.current.worktree ||
            (firstRef.current.result && firstConversationPublished(firstRef.current.result)))
        )
          await completeFirstSelection(firstRef.current, current, epoch, nonce);
      }
    } catch (cause) {
      if (retainedPresentation) await retainedPresentation;
      if (!isCurrentRead(current, epoch, nonce)) return;
      setFailedReads((previous) => ({
        ...previous,
        selection: {
          key: JSON.stringify([current, epoch, nonce]),
          sessionId,
          freshPresentation,
          preserveHistory,
        },
      }));
      throw cause;
    } finally {
      if (selectionRead.current === original && epoch === readLifecycle.current.epoch)
        selectionRead.current = undefined;
    }
  }
  async function completeFirstSelection(
    first: NonNullable<typeof firstSubmission>,
    current: number,
    epoch: number,
    nonce: number,
  ) {
    const sourceKey = first.preparationScope;
    const sessionId = first.creation.sessionId;
    // Commit edits made during first-send handoff before retiring their
    // preparation copy. Exact object/CAS ownership preserves later edits.
    if (!first.worktree && sourceKey && first.savedPreparationRevision !== undefined) {
      setPreparationHandoff(true);
      try {
        while (isCurrentRead(current, epoch, nonce)) {
          const source = preparationDrafts.current.get(sourceKey);
          const targetKey = imageScope(first.creation.expectedStoreId, sessionId);
          const target = draftCache.current.get(targetKey);
          const owns = () =>
            preparationDrafts.current.get(sourceKey) === source &&
            draftCache.current.get(targetKey) === target &&
            isCurrentRead(current, epoch, nonce);
          if (!isPendingFirstDraft(targetKey))
            await saveBrowserDraft(targetKey, sessionId, {
              content: target?.content ?? '',
              browserAnnotations: browserNotesRef.current.document(targetKey),
              annotationImageOffset: imageDrafts.get(targetKey).length,
              outputFiles: imageDrafts
                .files(targetKey)
                .flatMap((file) => (file.output ? [file.output] : [])),
            });
          if (!owns()) continue;
          await saveBrowserDraft(
            sourceKey,
            'new-conversation',
            {
              content: '',
              browserAnnotations: [],
              annotationImageOffset: 0,
              outputFiles: [],
            },
            first.creation.workspaceId,
            owns,
          );
          if (!owns()) continue;
          preparationDrafts.current.set(sourceKey, { content: '' });
          dirtyDrafts.current.delete(sourceKey);
          setDraft(target?.content ?? '');
          break;
        }
      } finally {
        setPreparationHandoff(false);
      }
    }
    if (!isCurrentRead(current, epoch, nonce)) return;
    setNewDraft('');
    setPreparing(false);
  }
  // biome-ignore lint/correctness/useExhaustiveDependencies: Startup retries replace only this bridge observation; other facts are read through refs.
  useEffect(() => {
    let alive = true;
    const startupEpoch = readLifecycle.current.epoch;
    const unwatch = bridge.watch((event) => {
      if (event.kind === 'workspaceChanges.changed' || event.kind === 'settings.plugins.progress')
        return;
      if (!alive) return;
      if (event.kind === 'lifecycle') {
        const quitting = event.phase === 'quitting';
        if (quitting === readLifecycle.current.quitting) return;
        if (quitting) sessionRecovery.current.close();
        if (quitting && !selectionRead.current) rememberLatestDraft.current();
        readLifecycle.current = {
          epoch: readLifecycle.current.epoch + 1,
          quitting,
        };
        viewIntent.current++;
        if (!quitting) {
          if (!generation.current) setStartupAttempt((value) => value + 1);
          else {
            const current = generation.current,
              nonce = viewIntent.current,
              epoch = readLifecycle.current.epoch;
            void report(async () => {
              await refresh();
              if (!isCurrentRead(current, epoch, nonce)) return;
              if (selected.current) await readSelection(selected.current, current, nonce, epoch);
              if (!isCurrentRead(current, epoch, nonce)) return;
              await readDirectory();
            }, false);
          }
        }
        return;
      }
      if (
        !readLifecycle.current.quitting &&
        generation.current > 0 &&
        event.generation === generation.current
      ) {
        if (event.kind === 'planMode.closed') {
          const key = imageScope(event.storeId, event.sessionId);
          if (!loadedPlanModes.current.has(key)) {
            loadedPlanModes.current.add(key);
            planModeChanged((revision) => revision + 1);
          }
          changePlanMode(key, false);
          return;
        }
        if (event.kind === 'messages.changed') {
          if (parentHistoryVisible.current && selected.current === event.sessionId)
            history.current?.advance(event);
          else if (selected.current === event.sessionId) {
            const previous = coveredHistoryNotice.current;
            if (
              !previous ||
              previous.generation !== event.generation ||
              previous.storeId !== event.storeId ||
              event.viewSelection > previous.viewSelection ||
              (event.viewSelection === previous.viewSelection &&
                (event.historyEpoch > previous.historyEpoch ||
                  (event.historyEpoch === previous.historyEpoch &&
                    BigInt(event.cursor) > BigInt(previous.cursor))))
            )
              coveredHistoryNotice.current = event;
          } else childReader.current.advanceChild(event);
          return;
        }
        if (event.kind === 'context.estimateReady') {
          updateContextEstimate(event);
          return;
        }
        const nonce = viewIntent.current,
          epoch = readLifecycle.current.epoch;
        void refresh().catch((cause) => {
          if (alive && isCurrentRead(event.generation, epoch, nonce))
            void report(async () => {
              throw cause;
            }, false);
        });
      }
    });
    void (async () => {
      const page = pageIntent.current;
      const keepPreparation = startupPhase.current === 'ready' && preparing;
      const previousSelection =
        selected.current === state?.selection?.session.id ? state?.selection : undefined;
      const value = await bridge.request({ method: 'attach' });
      if (!alive || startupEpoch !== readLifecycle.current.epoch) return;
      if (
        !value ||
        !('generation' in value) ||
        !Number.isSafeInteger(value.generation) ||
        value.generation < 1
      )
        throw Error('native_initialization_unavailable');
      generation.current = value.generation;
      apply(value);
      let previousWorktree: ReturnType<typeof findWorktreePreparation>;
      let resumeWorktreePreparation = false;
      let rememberedNewWorkspace: string | undefined;
      try {
        const key = 'kite.visibleWorktreePreparation';
        const saved = window.sessionStorage.getItem(key);
        window.sessionStorage.removeItem(key);
        const route: unknown = saved && JSON.parse(saved);
        if (
          Array.isArray(route) &&
          route[0] === (value.directory?.storeId ?? value.selection?.storeId) &&
          route[1] === null &&
          typeof route[2] === 'string'
        )
          rememberedNewWorkspace = route[2];
        if (Array.isArray(route) && typeof route[1] === 'string')
          previousWorktree = findWorktreePreparation(
            value,
            ({ creation, result }) =>
              route[0] === creation.expectedStoreId && route[1] === result.commandId,
          );
      } catch {}
      if (!previousWorktree && rememberedNewWorkspace === undefined && value.selection)
        previousWorktree = findWorktreePreparation(
          value,
          ({ creation }) =>
            value.selection?.storeId === creation.expectedStoreId &&
            value.selection.session.id === creation.sessionId,
        );
      resumeWorktreePreparation = !!previousWorktree && pageIntent.current === page;
      if (resumeWorktreePreparation && previousWorktree) {
        firstOpenPage.current = page;
        setReopenWorktree(previousWorktree.result.commandId);
      }
      let restoredSelection =
        !keepPreparation &&
        !resumeWorktreePreparation &&
        rememberedNewWorkspace === undefined &&
        !!value.selection &&
        !value.selection.session.deletedAt;
      if (restoredSelection && value.selection) {
        // A new Root/Caller generation has no usable history or model facts.
        // Rebuild readers for Main's activated selection before enabling the
        // restored conversation and its retained browser presentation.
        await select(value.selection.session.id, false, undefined, value);
        if (!alive || startupEpoch !== readLifecycle.current.epoch) return;
      } else {
        setPreparing(true);
      }
      const initialDirectory = await readDirectory();
      if (
        alive &&
        startupEpoch === readLifecycle.current.epoch &&
        pageIntent.current === page &&
        !keepPreparation &&
        !resumeWorktreePreparation &&
        rememberedNewWorkspace === undefined &&
        !value.selection &&
        previousSelection &&
        initialDirectory?.storeId === previousSelection.storeId &&
        !initialDirectory.unavailable &&
        initialDirectory.sessions.some(
          (session) =>
            session.id === previousSelection.session.id &&
            !session.deletedAt &&
            !session.parentSessionId,
        )
      ) {
        await select(previousSelection.session.id, false);
        restoredSelection = true;
      }
      if (
        alive &&
        startupEpoch === readLifecycle.current.epoch &&
        pageIntent.current === page &&
        !restoredSelection &&
        initialDirectory &&
        !initialDirectory.unavailable
      ) {
        const projects = initialDirectory.workspaces.filter(
          ({ id }) => !isProjectlessWorkspace(id),
        );
        if (
          initialDirectory.canStartProjectless &&
          (rememberedNewWorkspace === projectlessDraftWorkspace ||
            (keepPreparation && projectless) ||
            !projects.length)
        ) {
          setWorkspaceChoice({ storeId: initialDirectory.storeId, id: projectlessDraftWorkspace });
        } else if (projects[0]) {
          void chooseWorkspace(
            keepPreparation &&
              workspaceChoice?.storeId === initialDirectory.storeId &&
              projects.some((row) => row.id === newWorkspace)
              ? newWorkspace
              : (
                  projects.find(
                    ({ id }) =>
                      id === rememberedNewWorkspace ||
                      (rememberedNewWorkspace === undefined &&
                        !resumeWorktreePreparation &&
                        value.removedSelection?.storeId === initialDirectory.storeId &&
                        id === value.removedSelection.workspaceId) ||
                      (resumeWorktreePreparation &&
                        initialDirectory.storeId === previousWorktree?.creation.expectedStoreId &&
                        id === previousWorktree.workspaceId),
                  ) ?? projects[0]
                ).id,
            initialDirectory,
          ).catch(() => {});
        }
      }
    })().catch(async (cause) => {
      if (!alive || startupEpoch !== readLifecycle.current.epoch) return;
      const code = (cause as { code?: string })?.code ?? (cause as Error)?.message;
      if (startupPhase.current === 'ready') return;
      startupDirectoryUnavailable.current = false;
      startupPhase.current = 'failed';
      setStartupError(/^[a-z][a-z0-9_]{0,80}$/.test(code ?? '') ? code! : '请重新尝试准备项目。');
      setStartup('failed');
      try {
        const status = await bridge.startupStatus?.();
        if (alive && startupPhase.current === 'failed')
          setDiagnosticAvailable(
            status?.diagnosticAvailable === true && !!bridge.saveStartupDiagnostic,
          );
      } catch {
        // Missing diagnostics do not turn a generic startup error into a report.
      }
    });
    return () => {
      alive = false;
      unwatch();
      history.current?.clear();
      const attached = generation.current;
      generation.current = 0;
      viewIntent.current++;
      if (attached) void bridge.request({ method: 'detach', generation: attached }).catch(() => {});
    };
  }, [bridge, startupAttempt]);
  const selection = useMemo(
    () =>
      state?.selection
        ? {
            ...state.selection,
            permissionUnavailable:
              state.selection.permissionUnavailable ||
              historyState.phase !== 'complete' ||
              selected.current !== state.selection.session.id,
            viewLoading:
              state.selection.viewLoading ||
              historyState.phase === 'loading' ||
              selected.current !== state.selection.session.id,
            permissions:
              historyState.phase === 'complete' ? state.selection.permissions : undefined,
          }
        : undefined,
    [state?.selection, historyState.phase],
  );
  const planScope = selection ? imageScope(selection.storeId, selection.session.id) : '';
  const planMode = planModes.current.has(planScope);
  const rootPlanSession = !selection?.session.parentSessionId && !selection?.session.deletedAt;
  const planPreferenceStore =
    boundWorktreeDraft?.expectedStoreId ?? (rootPlanSession ? selection?.storeId : undefined);
  const planPreferenceSession =
    boundWorktreeDraft?.sessionId ?? (rootPlanSession ? selection?.session.id : undefined);
  useEffect(() => {
    if (!planPreferenceStore || !planPreferenceSession) return;
    const key = imageScope(planPreferenceStore, planPreferenceSession);
    if (loadedPlanModes.current.has(key)) return;
    let current = true;
    void readPlanMode(planPreferenceStore, planPreferenceSession).then(
      (active) => {
        if (!current || loadedPlanModes.current.has(key)) return;
        loadedPlanModes.current.add(key);
        if (active) planModes.current.set(key, Symbol());
        planModeChanged((revision) => revision + 1);
      },
      () => {
        if (current && !loadedPlanModes.current.has(key))
          showOperationMessage('无法读取此会话的计划模式，请重新打开会话核对。');
      },
    );
    return () => {
      current = false;
    };
  }, [planPreferenceStore, planPreferenceSession, showOperationMessage]);
  useEffect(() => {
    if (preparing || utilityView || settingsOpen) return;
    const keys = agentBrowserPresentationKeys(selection, selected.current);
    if (agentBrowserPresentation.current.observe(keys)) {
      setAgentBrowserRequest((value) => value + 1);
      setToolsOpen(false);
      setAgentBrowserOpen(true);
    }
  }, [selection, preparing, utilityView, settingsOpen]);
  useEffect(() => {
    const seen = new Map<string, string>();
    return bridge.watchBrowser?.((page) => {
      const control = page.control;
      if (
        control?.sessionId !== selected.current ||
        !control?.browserId ||
        !['acquiring', 'agent'].includes(control.phase) ||
        seen.get(page.id) === control.browserId
      )
        return;
      if (!seen.has(page.id) && seen.size >= 8) seen.delete(seen.keys().next().value!);
      seen.set(page.id, control.browserId);
      // The Job can be observed before Main acquires its page. Recheck only
      // after a real new lease appears; this read never opens the observation.
      setBrowserLeaseRestore((value) => value + 1);
    });
  }, [bridge]);
  // Selection counters govern IO, not the identity of an already observed display label.
  const selectionHandoff =
    (!!selectionRead.current || !!frame.pendingSessionId) &&
    selected.current !== state?.selection?.session.id;
  // Select the retained tree on the click, before Main finishes activating its
  // fresh readers. This identity is presentation only; selection still owns IO.
  const pendingSession =
    selectionHandoff && !preparationPage && !directory?.unavailable
      ? directory?.sessions.find(
          (session) =>
            session.id === selected.current && !session.deletedAt && !session.parentSessionId,
        )
      : undefined;
  const pendingReading =
    pendingSession && directory
      ? { storeId: directory.storeId, sessionId: pendingSession.id }
      : undefined;
  const displayedSelection =
    !preparationPage && !utilityView && selection?.session.id === selected.current
      ? selection
      : undefined;
  // An acknowledged fork can open before the target appears in the directory.
  const environmentPreview =
    pendingReading ??
    cachedComposer ??
    (selectionHandoff &&
    !preparationPage &&
    !utilityView &&
    directory &&
    !directory.unavailable &&
    frame.pendingSessionId &&
    frame.pendingSessionId === selected.current
      ? { storeId: directory.storeId, sessionId: frame.pendingSessionId }
      : undefined);
  const verifiedBrowserRestore = useRef('');
  const freshBrowserRestore = useRef('');
  const browserRestoreCandidate =
    state &&
    !state.callerUnavailable &&
    !state.backgroundUnavailable &&
    selection &&
    !selection.session.parentSessionId &&
    !selectionHandoff &&
    !preparing &&
    !utilityView
      ? {
          storeId: selection.storeId,
          sessionId: selection.session.id,
          generation: state.generation,
          viewSelection: selection.viewSelection ?? selection.viewGeneration,
        }
      : undefined;
  const browserRestoreCandidateKey = browserRestoreCandidate
    ? JSON.stringify([browserRestoreCandidate, agentBrowserRequest, browserLeaseRestore])
    : '';
  const browserRestoreFresh =
    !!browserRestoreCandidate && !selection?.viewLoading && !selection?.permissionUnavailable;
  freshBrowserRestore.current = browserRestoreFresh ? browserRestoreCandidateKey : '';
  if (
    verifiedBrowserRestore.current !== browserRestoreCandidateKey ||
    (!selection?.viewLoading && !browserRestoreFresh)
  )
    verifiedBrowserRestore.current = '';
  // Only retain the identity of an already verified read during a background
  // refresh. Fresh selection and permission checks still govern all writes.
  const browserRestoreScope =
    browserRestoreFresh ||
    (selection?.viewLoading && verifiedBrowserRestore.current === browserRestoreCandidateKey)
      ? browserRestoreCandidate
      : undefined;
  let browserDraft: string | undefined;
  if (worktreeInSession && !utilityView && directory?.storeId && !directory.unavailable) {
    browserDraft = browserDrafts.current.get(directory.storeId);
    if (!browserDraft) {
      const key = `kite.browserDraft:${JSON.stringify(directory.storeId)}`;
      try {
        const saved = window.sessionStorage.getItem(key);
        if (saved && /^[a-f0-9]{32}$/.test(saved)) browserDraft = saved;
      } catch {}
      browserDraft ??= crypto.randomUUID().replaceAll('-', '');
      browserDrafts.current.set(directory.storeId, browserDraft);
      try {
        window.sessionStorage.setItem(key, browserDraft);
      } catch {}
    }
  }
  const browserHandlers = useMemo(
    () => ({
      close: (id: string) => closeNativeBrowserTab(id, browserDraft, browserRestoreScope),
    }),
    [browserDraft, browserRestoreScope],
  );
  const draftViewReady =
    !!displayedSelection && !!historyState.window && historyState.phase !== 'unavailable';
  const sessionLoading =
    selectionHandoff ||
    (!state?.callerUnavailable &&
      !state?.backgroundUnavailable &&
      !(state?.selection?.permissionUnavailable && !state.selection.viewLoading) &&
      ((!!state?.selection?.viewLoading && !draftViewReady) ||
        (historyState.phase === 'loading' && !historyState.window)));
  const sessionUnavailable =
    (state?.selection?.permissionUnavailable && !state.selection.viewLoading) ||
    state?.backgroundUnavailable ||
    state?.callerUnavailable;
  const permissionFacts = !sessionUnavailable
    ? (state?.selection?.permissions ?? state?.selection?.permissionModeFacts)
    : undefined;
  const composerPermission = permissionFacts?.mode.mode;
  const permissionScope = nativeHistoryScope(state);
  const observedPermissionRevision = permissionFacts?.mode.revision;
  const permissionChoiceObserved =
    permissionChoice?.revision !== undefined &&
    observedPermissionRevision !== undefined &&
    BigInt(observedPermissionRevision) >= BigInt(permissionChoice.revision);
  const pendingPermissionChoice =
    permissionChoice?.scope === permissionScope && !permissionChoiceObserved
      ? permissionChoice
      : undefined;
  useEffect(() => {
    if (permissionChoice && !pendingPermissionChoice)
      setPermissionChoice((current) => (current === permissionChoice ? undefined : current));
  }, [permissionChoice, pendingPermissionChoice]);
  const hasUnresolvedPermission = (state?.permissionSubmissions ?? []).some((submission) =>
    ['saved', 'submitting', 'unknown'].includes(submission.phase),
  );
  const waitingForPermissionReadback = state?.permissionSubmissions.some(
    (submission) =>
      submission.kind === 'permission.mode' &&
      submission.sessionId === permissionFacts?.mode.sessionId &&
      submission.intent.expectedStoreId === permissionFacts.mode.storeId &&
      ((submission.phase === 'failed' &&
        submission.observationId === permissionFacts.observationId) ||
        (submission.receipt?.kind === 'permission.mode' &&
          submission.receipt.state === 'applied' &&
          BigInt(submission.receipt.receipt.revision) > BigInt(permissionFacts.mode.revision))),
  );
  const permissionChanging =
    !!pendingPermissionChoice ||
    !!waitingForPermissionReadback ||
    !!selection?.permissionModeRefreshing ||
    (state?.permissionSubmissions ?? []).some(
      (value) =>
        value.kind === 'permission.mode' &&
        value.sessionId === selection?.session.id &&
        ['saved', 'submitting', 'unknown'].includes(value.phase),
    );
  const choiceKey = JSON.stringify([
    selection?.storeId,
    selection?.session.workspaceId,
    selection?.session.id,
  ]);
  const choiceIdentity = JSON.stringify([
    state?.generation,
    selection?.storeId,
    selection?.session.id,
    selection?.viewSelection,
    settingsRevision,
  ]);
  const choiceViewIntent = viewIntent.current;
  const activeInputRun = selection?.runs.find((run) => run.isActive);
  const waitingForAskUser = nativeAskUserAwaitingAnswer(selection);
  const waitingForPlanReview = nativePlanReviewAwaitingAnswer(selection);
  const [planDocuments, setPlanDocuments] = useState<ReadonlyMap<string, HTMLDivElement>>(
    () => new Map(),
  );
  const lastPlanDocument = useRef<
    | {
        scope: string;
        cardId: string;
        draftKey: string;
        executionId: string;
        request: Interaction['request'];
        interaction: Interaction;
        content?: string;
        expanded?: boolean;
      }
    | undefined
  >(undefined);
  const planDocumentScope =
    state && selection
      ? JSON.stringify([
          state.generation,
          selection.storeId,
          selection.session.id,
          state.historyEpoch ?? 0,
        ])
      : undefined;
  const registerPlanDocument = useCallback((identity: string, element: HTMLDivElement) => {
    setPlanDocuments((current) => new Map(current).set(identity, element));
    return () =>
      setPlanDocuments((current) => {
        if (current.get(identity) !== element) return current;
        const next = new Map(current);
        next.delete(identity);
        return next;
      });
  }, []);
  const waitingForAskUserRef = useRef(waitingForAskUser);
  const waitingForPlanReviewRef = useRef(waitingForPlanReview);
  useLayoutEffect(() => {
    waitingForAskUserRef.current = waitingForAskUser;
    waitingForPlanReviewRef.current = waitingForPlanReview;
  }, [waitingForAskUser, waitingForPlanReview]);
  const executionObservation = nativeExecutionObservation(state);
  const executionRuns = executionObservation?.runs ?? selection?.runs;
  const executionRecords = executionObservation?.executions ?? selection?.executions;
  const activeExecutionRun = executionRuns?.find((run) => run.isActive);
  const compressionProgress = executionObservation
    ? executionObservation.compressionProgress
    : selection?.compressionProgress;
  const manualCompressionNotice =
    compressionNotice &&
    compressionNotice.generation === state?.generation &&
    compressionNotice.storeId === selection?.storeId &&
    compressionNotice.sessionId === selection.session.id
      ? compressionNotice
      : undefined;
  const currentManualCompression = manualCompressionNotice
    ? state?.compressionSubmissions?.find(
        (entry) =>
          entry.intent.commandId === manualCompressionNotice.commandId &&
          entry.intent.expectedStoreId === manualCompressionNotice.storeId &&
          entry.sessionId === manualCompressionNotice.sessionId &&
          entry.kind === 'compress',
      )
    : undefined;
  const rejectedManualCompression =
    currentManualCompression?.command?.status === 'rejected' ? currentManualCompression : undefined;
  const manualCompressionStarting =
    !!manualCompressionNotice &&
    !manualCompressionNotice.outcomeUnknown &&
    !state?.backgroundUnavailable &&
    (!currentManualCompression ||
      (compressionInFlight(currentManualCompression) &&
        currentManualCompression.phase !== 'unknown')) &&
    !executionRuns?.some(
      (run) =>
        run.originCommandId === manualCompressionNotice.commandId &&
        run.originStoreId === manualCompressionNotice.storeId &&
        run.sessionId === manualCompressionNotice.sessionId,
    );
  const manualCompressionSubmitting =
    manualCompressionStarting && !manualCompressionNotice?.accepted;
  const manualCompressionCommands = useMemo(() => {
    if (!selection) return [];
    const commands = (state?.compressionSubmissions ?? [])
      .filter(
        ({ kind, sessionId, intent }) =>
          kind === 'compress' &&
          sessionId === selection.session.id &&
          intent.expectedStoreId === selection.storeId,
      )
      .map(({ intent }) => intent.commandId);
    // The fast Run observation can arrive before progress and the full command read.
    if (selection.activeCommand?.kind === 'context.compress')
      commands.push(selection.activeCommand.id);
    if (manualCompressionNotice) commands.push(manualCompressionNotice.commandId);
    return commands;
  }, [selection, state?.compressionSubmissions, manualCompressionNotice]);
  const scopedActiveRun =
    activeExecutionRun?.originStoreId === selection?.storeId &&
    activeExecutionRun?.sessionId === selection?.session.id
      ? activeExecutionRun
      : undefined;
  const manualCompressionRunning =
    !!scopedActiveRun && manualCompressionCommands.includes(scopedActiveRun.originCommandId);
  const liveCompressionProgress =
    !!scopedActiveRun &&
    compressionProgress?.runId === scopedActiveRun.id &&
    compressionProgress.originStoreId === scopedActiveRun.originStoreId;
  const compressionActive = manualCompressionRunning || liveCompressionProgress;
  const directoryActivity =
    directory?.storeId === selection?.storeId
      ? directory?.sessions.find((session) => session.id === selection?.session.id)?.activity
      : undefined;
  // 目录观察只属于其原活动 Run；已协调终态或后来的新轮次不继承旧 owner 提示。
  // A failed directory refresh cannot confirm ownership or revive cached activity.
  const executionOwner =
    activeExecutionRun &&
    directoryActivity?.run?.isActive &&
    directoryActivity.run.id === activeExecutionRun.id
      ? directory?.unavailable
        ? 'unknown'
        : directoryActivity.executionOwner
      : undefined;
  const manualCompressionObserved =
    manualCompressionRunning &&
    !state?.backgroundUnavailable &&
    executionObservation?.phase !== 'unavailable' &&
    executionOwner !== 'unheld' &&
    executionOwner !== 'unknown';
  // Matching live progress comes from the current Runtime. Generic sidebar data can arrive later.
  const currentRuntimeCompacting = manualCompressionObserved && liveCompressionProgress;
  const executionUnconfirmed =
    !!state?.backgroundUnavailable ||
    executionOwner === 'unheld' ||
    executionOwner === 'unknown' ||
    (!!executionObservation &&
      !!activeExecutionRun &&
      (executionObservation.phase === 'unavailable' ||
        (executionOwner !== 'held' && !currentRuntimeCompacting)));
  const jobs =
    selection?.executions.filter(
      (execution) =>
        execution.kind === 'job' &&
        execution.sessionId === selection.session.id &&
        execution.originStoreId === selection.storeId,
    ) ?? [];
  const unfinishedJobs = jobs.filter((job) =>
    ['planned', 'dispatching', 'running'].includes(job.status),
  ).length;
  const unknownJobs = jobs.filter((job) => job.status === 'outcome_unknown').length;
  const nextModelReady =
    resolvedChoice?.identity === choiceIdentity &&
    resolvedChoice.ready &&
    !!resolvedChoice.choice?.modelId;
  const nextModelObserved =
    resolvedChoice?.identity === choiceIdentity && !!resolvedChoice.choice?.modelId;
  const preparedPermission = newPermission ?? selection?.permissions?.mode.mode ?? 'auto';
  const attachmentGeneration = state?.generation,
    attachmentSessionId = selection?.session.id,
    attachmentView = selection?.viewSelection,
    attachmentEpoch = state?.historyEpoch;
  const attachmentReader = useMemo(() => {
    if (!bridge || !attachmentGeneration || !attachmentSessionId || !attachmentView)
      return undefined;
    const current = attachmentGeneration,
      nonce = viewIntent.current,
      sessionId = attachmentSessionId,
      epoch = attachmentEpoch;
    return (
      attachment: import('@kite-ai/client').InteractionAttachment,
      options: { signal: AbortSignal },
    ) =>
      readNativeInteractionAttachment({
        bridge,
        generation: current,
        viewSelection: attachmentView,
        attachment,
        signal: options.signal,
        isCurrent: () =>
          current === generation.current &&
          epoch === historyEpoch.current &&
          nonce === viewIntent.current &&
          selected.current === sessionId,
      });
  }, [bridge, attachmentGeneration, attachmentSessionId, attachmentView, attachmentEpoch]);
  useEffect(() => {
    if (selection?.permissionUnavailable && !selection.viewLoading) setGrantFacts(undefined);
  }, [selection?.permissionUnavailable, selection?.viewLoading]);
  const [modelInputTarget, setModelInputTarget] = useState<{
    executionId: string;
    revision: number;
  }>();
  const inputStore = selection?.storeId,
    inputSession = selection?.session.id,
    inputEnabled = selection?.canReadModelInput === true,
    inputGeneration = state?.generation ?? 0,
    inputView = selection?.viewSelection ?? 0;
  const modelInputPort = useMemo(() => {
    if (!bridge || !inputStore || !inputSession || !inputView) return undefined;
    const nonce = viewIntent.current;
    return createNativeModelInputPort({
      bridge,
      generation: inputGeneration,
      storeId: inputStore,
      sessionId: inputSession,
      enabled: inputEnabled,
      isCurrent: () =>
        generation.current === inputGeneration &&
        viewIntent.current === nonce &&
        selected.current === inputSession,
    });
  }, [bridge, inputStore, inputSession, inputEnabled, inputGeneration, inputView]);
  const readableHistoryWindow = historyObservation === 'recent' && !!historyState.window;
  const savedHistorySelection =
    historyState.phase === 'loading' &&
    historyObservation !== 'pending' &&
    state?.selection?.canReadHistoryPreviews &&
    state.selection.session.id === selected.current &&
    !state.selection.viewLoading &&
    !state.selection.permissionUnavailable &&
    !directory?.unavailable &&
    !settingsOpen &&
    !utilityView
      ? state.selection
      : undefined;
  const canReadSavedOutputs =
    !!savedHistorySelection && (historyObservation === 'baseline' || readableHistoryWindow);
  const childReading =
    !preparationPage &&
    !utilityView &&
    state?.environmentChildReading &&
    state.environmentChildReading.rootSessionId === selected.current
      ? state.environmentChildReading
      : undefined;
  const childRootGeneration = state?.generation ?? generation.current;
  const childRoot = useRef<
    { generation: number; rootSessionId: string; storeId: string } | undefined
  >(undefined);
  if (childReading || displayedSelection?.session.parentSessionId === null) {
    childRoot.current = {
      generation: childRootGeneration,
      rootSessionId: childReading?.rootSessionId ?? displayedSelection!.session.id,
      storeId: childReading?.storeId ?? displayedSelection!.storeId,
    };
  } else if (
    preparationPage ||
    utilityView ||
    childRoot.current?.generation !== childRootGeneration ||
    childRoot.current?.rootSessionId !== selected.current ||
    (directory?.storeId && directory.storeId !== childRoot.current?.storeId) ||
    state?.removedSelection?.sessionId === selected.current
  ) {
    childRoot.current = undefined;
  }
  const childDisplay = childRoot.current;
  const childParent = JSON.stringify([childDisplay?.storeId, childDisplay?.rootSessionId]);
  const openChildTab = (
    sessionId: string,
    executionId: string,
    title: string,
    childAgentIdentity?: string,
    report?: { runId?: string },
  ) => {
    const matches = (tab?: SessionChildTarget & { parent: string }) =>
      tab?.parent === childParent && tab.sessionId === sessionId && tab.executionId === executionId;
    const visible = matches(requestedChildTab.current);
    const key = JSON.stringify([childRootGeneration, childParent, sessionId, executionId]);
    // Re-selecting the visible tab keeps its current reader and DOM.
    if (!report && (visible || pendingChildOpen.current?.key === key)) return;
    if (!visible) beginChildReading.current?.(sessionId, executionId);
    const requestId = ++executionTabSequence.current;
    pendingChildOpen.current = { key, requestId };
    const reportFocus = report && { requestId, ...report };
    setChildTabRequest({
      parent: childParent,
      requestId,
      sessionId,
      executionId,
      title,
      childAgentIdentity,
      reportFocus,
    });
  };
  const pauseParentHistoryMetadata =
    !!selection?.canReadHistoryPreviews &&
    activeChildTab?.parent === childParent &&
    !activeChildTab.cached &&
    activeChildTab !== childHistoryPresented;
  const [environmentVisible, setEnvironmentVisible] = useState(false);
  const usagePresentationScope =
    displayedSelection?.canReadHistoryPreviews && !settingsOpen && !utilityView && !pendingReading
      ? JSON.stringify([
          state?.generation,
          displayedSelection.storeId,
          displayedSelection.session.id,
          displayedSelection.viewSelection ?? displayedSelection.viewGeneration,
          state?.historyEpoch ?? 0,
        ])
      : undefined;
  const [usagePresentation, setUsagePresentation] = useState<string>();
  const deferOpeningMetadata =
    !!usagePresentationScope && usagePresentationScope !== usagePresentation;
  const outputFiles = useNativeOutputFiles({
    bridge,
    generation: state?.generation ?? generation.current,
    storeId: selection?.storeId,
    sessionId: selection?.session.id,
    revision: state?.outputFilesRevision ?? state?.historyEpoch ?? 0,
    viewSelection: selection?.viewSelection ?? selection?.viewGeneration,
    historyEpoch: state?.historyEpoch ?? 0,
    pendingReading,
    display: state?.outputFilesDisplay,
    openingOutputs: historyState.window?.openingOutputs,
    readBaselineOutputs: canReadSavedOutputs && !deferOpeningMetadata,
    referencesVisible: !!displayedSelection && environmentVisible && !settingsOpen,
    deferSourceRead: deferOpeningMetadata,
    available:
      !state?.backgroundUnavailable &&
      !(state?.selection?.permissionUnavailable && !state.selection.viewLoading),
    onError: showOperationMessage,
    turnLabel: (runId) => `来源轮次 ${runId.slice(0, 8)}`,
    onRequestLocalEdit: async (file, request) => {
      if (
        !bridge ||
        !selection ||
        executionUnconfirmed ||
        writing.current ||
        worktreeExitRead.current ||
        historyState.phase !== 'complete' ||
        file.storeId !== selection.storeId ||
        file.sessionId !== selection.session.id
      )
        return { status: 'failed' as const, message: '会话尚未就绪，请稍后重试。' };
      const current = state?.generation ?? generation.current;
      const nonce = viewIntent.current;
      const sessionId = selection.session.id;
      writing.current = true;
      setPending(true);
      setSending(true);
      try {
        return await submitLocalOfficeRequest({
          bridge,
          generation: current,
          selection,
          request,
          isCurrent: () =>
            current === generation.current &&
            nonce === viewIntent.current &&
            selected.current === sessionId,
          modelReady: nextModelReady,
          modelChoice:
            resolvedChoice?.identity === choiceIdentity ? resolvedChoice.choice : undefined,
        });
      } finally {
        writing.current = false;
        setPending(false);
        setSending(false);
        await refresh().catch(() => {});
      }
    },
    onRequestEdit: async (file, context, prompt) => {
      if (
        !bridge ||
        !selection ||
        executionUnconfirmed ||
        writing.current ||
        worktreeExitRead.current ||
        historyState.phase !== 'complete'
      )
        return {
          status: 'failed' as const,
          message: '会话尚未就绪，请稍后重试。',
        };
      const current = state?.generation ?? generation.current;
      const nonce = viewIntent.current;
      const page = pageIntent.current;
      const sessionId = selection.session.id;
      writing.current = true;
      setPending(true);
      setSending(true);
      try {
        const facts = showingLibrary
          ? await modelSnapshots.current.prepare(
              bridge,
              current,
              selection,
              undefined,
              String(settingsRevision),
            )
          : undefined;
        const modelChoice = facts
          ? resolveNativeModelChoice(
              facts.error ? undefined : facts.facts,
              selection,
              false,
              modelChoices.current.get(choiceKey) ?? {},
            ).choice
          : resolvedChoice?.identity === choiceIdentity
            ? resolvedChoice.choice
            : undefined;
        return await submitOfficeRequest({
          bridge,
          generation: current,
          selection,
          file,
          context,
          prompt,
          isCurrent: () =>
            current === generation.current &&
            nonce === viewIntent.current &&
            page === pageIntent.current &&
            selected.current === sessionId,
          modelReady: facts ? !!modelChoice : nextModelReady,
          modelChoice,
        });
      } finally {
        writing.current = false;
        setPending(false);
        setSending(false);
        await refresh().catch(() => {});
      }
    },
    onEdit: async (file, context) => {
      if (!bridge || !selection) throw Error('output_scope_unavailable');
      const destination = selection.session.id;
      const storeId = selection.storeId;
      const current = state!.generation;
      const nonce = viewIntent.current;
      const page = pageIntent.current;
      const id = crypto.randomUUID();
      await bridge.request({
        method: 'input.files.fromOutput',
        generation: state!.generation,
        id,
        context,
        target: {
          storeId: file.storeId,
          sessionId: file.sessionId,
          fileId: file.fileId,
          locator: file.locator,
        },
      });
      if (
        current !== generation.current ||
        nonce !== viewIntent.current ||
        selected.current !== destination
      ) {
        await bridge
          .request({ method: 'input.files.release', generation: current, id })
          .catch(() => {});
        throw Error('output_scope_unavailable');
      }
      imageDrafts.addFiles(imageScope(storeId, destination), [
        {
          id,
          name: outputDraftLabel({
            name: file.name,
            ownerRunId: file.ownerRunId,
            context,
          }),
          uri: outputDraftUri({ id, target: file, context }),
          prepared: true,
          output: {
            id,
            name: file.name,
            ...(context ? { context } : {}),
            ownerRunId: file.ownerRunId,
            target: {
              storeId: file.storeId,
              sessionId: file.sessionId,
              fileId: file.fileId,
              locator: file.locator,
            },
          },
        },
      ]);
      const key = imageScope(storeId, destination);
      await saveBrowserDraft(key, destination, {
        content: draftCache.current.get(key)?.content ?? draft,
        browserAnnotations: browserNotes.document(key),
        annotationImageOffset: imageDrafts.get(key).length,
        outputFiles: imageDrafts
          .files(key)
          .flatMap((entry) => (entry.output ? [entry.output] : [])),
      });
      if (showingLibrary && page === pageIntent.current && nonce === viewIntent.current)
        enterConversation(destination);
    },
  });
  const planSelection =
    !preparing &&
    !utilityView &&
    selection?.session.parentSessionId === null &&
    selection.session.deletedAt === null &&
    selected.current === selection.session.id &&
    !selection.workspaceUnavailable &&
    (!directory || directory.storeId === selection.storeId)
      ? selection
      : undefined;
  const planRun =
    planSelection &&
    activeExecutionRun?.sessionId === planSelection.session.id &&
    activeExecutionRun.originStoreId === planSelection.storeId
      ? activeExecutionRun
      : undefined;
  const planExecutions =
    planRun &&
    executionRecords?.filter(
      (entry) =>
        entry.runId === planRun.id &&
        entry.originStoreId === planRun.originStoreId &&
        entry.sessionId === planRun.sessionId &&
        entry.definitionId.startsWith('planning.') &&
        entry.definitionId !== 'planning.read',
    );
  const planHasReview =
    planRun &&
    planExecutions?.some(
      (entry) => entry.definitionId === 'planning.review' && entry.status === 'succeeded',
    );
  const finishedPlanRuns = useMemo(() => {
    if (!planSelection) return [];
    const reviewRuns = new Set(
      executionRecords
        ?.filter(
          (entry) =>
            entry.originStoreId === planSelection.storeId &&
            entry.sessionId === planSelection.session.id &&
            entry.definitionId === 'planning.review' &&
            entry.status === 'succeeded',
        )
        .map((entry) => entry.runId),
    );
    return (executionRuns ?? [])
      .filter(
        (run) =>
          !run.isActive &&
          run.sessionId === planSelection.session.id &&
          run.originStoreId === planSelection.storeId &&
          reviewRuns.has(run.id),
      )
      .sort((a, b) => (b.finishedAt ?? b.createdAt) - (a.finishedAt ?? a.createdAt))
      .map(({ id }) => id);
  }, [planSelection, executionRecords, executionRuns]);
  const planProgress = useNativePlanProgress({
    bridge,
    generation: state?.generation ?? generation.current,
    selection: planSelection,
    historyEpoch: state?.historyEpoch ?? 0,
    available:
      !!planSelection?.canReadExtensions &&
      !planSelection.viewLoading &&
      !planSelection.permissionUnavailable &&
      !selectionHandoff &&
      !executionUnconfirmed,
    unconfirmed:
      executionUnconfirmed ||
      !!directory?.unavailable ||
      !!(state?.selection?.permissionUnavailable && !state.selection.viewLoading),
    activeRun: planRun
      ? {
          id: planRun.id,
          revision: planHasReview
            ? JSON.stringify([
                planRun.status,
                planExecutions?.map(({ id, status, resultRevision }) => [
                  id,
                  status,
                  resultRevision,
                ]),
              ])
            : undefined,
        }
      : undefined,
    runs: executionRuns,
    finishedRunIds: finishedPlanRuns,
    waitingForReview: waitingForPlanReview,
  });
  // The recent page admits its own saved receipts before the older scan ends.
  const savedToolSelection =
    !preparing && !utilityView ? (savedHistorySelection ?? selection) : undefined;
  const toolMessages = useNativeToolMessages({
    bridge,
    suspended: settingsOpen,
    generation: state?.generation ?? generation.current,
    selection: !preparing && !utilityView ? selection : undefined,
    savedSelection: savedToolSelection,
    historyEpoch: state?.historyEpoch ?? 0,
    messages,
    observationRevision: selection?.viewGeneration ?? 0,
    executions: executionRecords,
    finishedShellJobs: executionObservation?.finishedShellJobs,
    window: historyState.window,
  });
  const shellCommands = useMemo(
    () => nativeBackgroundShellCommands(toolMessages.entries),
    [toolMessages.entries],
  );
  const onPlanVisibility = planProgress.onEnvironmentVisibilityChange;
  const onEnvironmentVisibilityChange = useCallback(
    (visible: boolean) => {
      setEnvironmentVisible(visible);
      onPlanVisibility(visible);
    },
    [onPlanVisibility],
  );
  const environment = useNativeEnvironment({
    summaryVisible: environmentVisible && !settingsOpen,
    shellCommands: displayedSelection ? shellCommands : undefined,
    plan: planProgress.active && (
      <PlanExecutionProgress
        plan={planProgress.active.plan}
        stale={planProgress.active.stale}
        outcome={planProgress.active.outcome}
        open={planProgress.open}
        onOpenChange={planProgress.setOpen}
      />
    ),
    references: displayedSelection ? outputFiles.references : undefined,
    bridge,
    generation: state?.generation ?? generation.current,
    historyEpoch: state?.historyEpoch ?? 0,
    selection: displayedSelection ? state?.selection : undefined,
    childReading,
    childDisplay,
    childPaused: settingsOpen || (!childReading && selectionHandoff),
    preview: environmentPreview,
    revision: state?.selectedEnvironmentRevision ?? state?.environmentRevision ?? 0,
    holdDirectory: pauseParentHistoryMetadata || (!environmentVisible && deferOpeningMetadata),
    unavailable:
      state?.environmentReadUnavailable ??
      !!(
        state?.selection?.viewLoading ||
        state?.selection?.permissionUnavailable ||
        state?.backgroundUnavailable
      ),
    connectionInterrupted: !!state?.backgroundUnavailable,
    paused:
      selectionHandoff ||
      settingsOpen ||
      (!environmentVisible &&
        !!state?.selection?.canReadHistoryPreviews &&
        historyState.phase === 'loading' &&
        historyObservation === 'pending'),
    executionUnconfirmed,
    controlUnavailable: !!(
      executionUnconfirmed ||
      state?.callerUnavailable ||
      state?.selection?.viewLoading ||
      state?.selection?.permissionUnavailable
    ),
    submissions: state?.callerSubmissions,
    onChanged: async () => {
      await refresh().catch(() => {});
    },
    onOpenChild: openChildTab,
    onOpenShell: (executionId, title) => {
      setShellTabRequest({
        parent: childParent,
        requestId: ++executionTabSequence.current,
        executionId,
        title,
      });
    },
  });
  const visibleChildTab = activeChildTab?.parent === childParent ? activeChildTab : undefined;
  const firstChildReading = visibleChildTab
    ? environment.childForTab(visibleChildTab.sessionId, visibleChildTab.executionId)
    : undefined;
  const childHasFirstReading = !!(
    firstChildReading?.facts ||
    firstChildReading?.error ||
    environment.childObservationUnavailable
  );
  useEffect(() => {
    if (!pauseParentHistoryMetadata || !visibleChildTab || !childHasFirstReading) return;
    let current = true;
    void afterNativePresentation(window).then(() => {
      if (current) setChildHistoryPresented(visibleChildTab);
    });
    return () => {
      current = false;
    };
  }, [pauseParentHistoryMetadata, visibleChildTab, childHasFirstReading]);
  const childReader = useRef(environment);
  childReader.current = environment;
  beginChildReading.current = environment.openChild;
  const childScope = environment.childScope;
  const childReadAvailable = environment.childReadAvailable;
  const childNavigationAvailable = environment.childNavigationAvailable;
  const childSessionId = visibleChildTab?.sessionId;
  const childExecutionId = visibleChildTab?.executionId;
  useEffect(() => {
    if (!childSessionId) return;
    return () =>
      childReader.current.closeChildIfOwned({
        scope: childScope,
        sessionId: childSessionId,
        executionId: childExecutionId,
      });
  }, [childScope, childSessionId, childExecutionId]);
  useEffect(() => {
    const reader = childReader.current;
    if (!childScope || !childSessionId || !childReadAvailable) return;
    const child = reader.child;
    if (
      child?.displayOnly ||
      child?.sessionId !== childSessionId ||
      child.executionId !== childExecutionId
    )
      reader.openChild(childSessionId, childExecutionId);
  }, [childScope, childReadAvailable, childSessionId, childExecutionId]);
  const displayMessages = useMemo(
    () =>
      desktopConversationMessages(
        firstSubmission?.worktree &&
          !firstSubmission.result?.worktree?.continuation &&
          worktreeWithdrawsInput(firstWorktreeStatus, firstSubmission.result?.code)
          ? messages.filter(
              (message) =>
                message.runId ||
                !savedNativeInput(
                  message,
                  firstSubmission.commandId,
                  {
                    storeId: firstSubmission.creation.expectedStoreId,
                    sessionId: firstSubmission.creation.sessionId,
                  },
                  selection,
                ),
            )
          : messages,
      ),
    [messages, firstSubmission, firstWorktreeStatus, selection],
  );
  const readingParent = !preparationPage && !utilityView;
  const libraryPreview =
    showingLibrary && libraryOpen?.page === pageIntent.current ? libraryOpen : undefined;
  const libraryPreviewTarget = !libraryPreview
    ? undefined
    : libraryPreview.generation !== generation.current ||
        libraryPreview.file.storeId !== directory?.storeId ||
        directory.unavailable ||
        state?.backgroundUnavailable ||
        libraryPreview.phase === 'failed'
      ? 'unavailable'
      : libraryPreview.phase === 'selecting' ||
          state?.selection?.session.id !== libraryPreview.file.rootSessionId ||
          state.selection.viewLoading
        ? 'pending'
        : outputFiles.libraryFileTarget(libraryPreview.file);
  const selectedModelForCheckpoint =
    resolvedChoice?.identity === choiceIdentity && resolvedChoice.choice?.modelId
      ? { ...resolvedChoice.choice, modelId: resolvedChoice.choice.modelId }
      : undefined;
  const savedInputIds = useMemo(() => {
    const ids = new Set<string>();
    for (const message of displayMessages) {
      if (
        message.role !== 'user' ||
        message.originMessage ||
        message.sessionId !== selection?.session.id
      )
        continue;
      if (message.humanInput?.publicCommandId) ids.add(message.humanInput.publicCommandId);
      if (message.originCommandId) ids.add(message.originCommandId);
    }
    return ids;
  }, [displayMessages, selection?.session.id]);
  const inputQueue = useNativeInputQueue({
    bridge,
    generation: state?.generation ?? generation.current,
    selection,
    modelSelection: selectedModelForCheckpoint,
    afterMessageId: displayMessages.at(-1)?.id,
    callerSubmissions: state?.callerSubmissions,
    savedInputs: savedInputIds,
    steeringAvailable: !executionUnconfirmed && !state?.callerUnavailable,
    compressionActive,
    historyEpoch: state?.historyEpoch ?? 0,
    readOnly: pending,
    steeringReadOnly: pending && !sending,
    available:
      readingParent &&
      !waitingForPlanReview &&
      (!pending || sending) &&
      historyState.phase === 'complete' &&
      !selection?.viewLoading &&
      !selection?.permissionUnavailable &&
      !directory?.unavailable &&
      selected.current === selection?.session.id &&
      !selectionRead.current?.holdPresentation,
    onEditText: (text) => {
      if (
        !selection ||
        selected.current !== selection.session.id ||
        draftOwner.current !== imageScope(selection.storeId, selection.session.id) ||
        draftCache.current.get(imageScope(selection.storeId, selection.session.id))?.content
      )
        return false;
      changeDraft(text);
      setQueueFocusKey((value) => value + 1);
      return true;
    },
  });
  const readingPreviewSource = !!libraryPreview && libraryPreviewTarget !== 'unavailable';
  const observeParentHistory = !settingsOpen && (readingParent || readingPreviewSource);
  parentHistoryVisible.current = observeParentHistory;
  useLayoutEffect(() => {
    const reading = selectionRead.current;
    if (!observeParentHistory || state?.backgroundUnavailable) {
      history.current?.close();
      return;
    }
    if (reading?.holdPresentation) {
      // Recovery gates actions without canceling the same observation's scan.
      // A changed Store, Session, activation or history epoch still revokes it.
      if (
        !reading.preservedHistoryScope ||
        reading.preservedHistoryScope !== nativeHistoryScope(state)
      )
        history.current?.close();
      return;
    }
    if (state?.selection && selected.current === state.selection.session.id) {
      const notice = coveredHistoryNotice.current;
      coveredHistoryNotice.current = undefined;
      if (
        notice &&
        notice.generation === state.generation &&
        notice.storeId === state.selection.storeId &&
        notice.sessionId === selected.current &&
        notice.historyEpoch === (state.historyEpoch ?? 0) &&
        notice.viewSelection === (state.selection.viewSelection ?? state.selection.viewGeneration)
      )
        history.current?.advance(notice);
      history.current?.select(state.generation, state.selection, state.historyEpoch);
    }
  }, [observeParentHistory, state]);
  const fileTargets = useNativeFileTargets({
    bridge,
    suspended: settingsOpen || pauseParentHistoryMetadata,
    generation: state?.generation ?? generation.current,
    selection: readingParent ? selection : undefined,
    historyEpoch: state?.historyEpoch ?? 0,
    messages,
    includeRead: true,
    historyPending: historyState.phase !== 'complete' || !!selection?.viewLoading,
  });
  const submittedInteractionIds: string[] = [];
  const unconfirmedApprovalIds: string[] = [];
  for (const card of state?.selection?.interactions ?? []) {
    if (card.state !== 'pending') continue;
    if (isOrdinaryNativeApproval(card)) {
      if (approvalPresentation.received(card)) submittedInteractionIds.push(card.id);
      else if (approvalPresentation.hidden(card)) unconfirmedApprovalIds.push(card.id);
    } else if (nativeApprovalSubmission(card, state)) submittedInteractionIds.push(card.id);
  }
  const submittedInteractionKey = JSON.stringify(submittedInteractionIds);
  const unconfirmedApprovalKey = JSON.stringify(unconfirmedApprovalIds);
  const liveTools = useMemo(
    () =>
      liveToolMessages(
        readingParent ? state?.selection : undefined,
        displayMessages,
        executionUnconfirmed,
        toolMessages.entries,
        new Set<string>(JSON.parse(submittedInteractionKey)),
        new Set<string>(JSON.parse(unconfirmedApprovalKey)),
        executionObservation?.executions,
      ),
    [
      readingParent,
      state?.selection,
      displayMessages,
      executionUnconfirmed,
      executionObservation?.executions,
      toolMessages.entries,
      submittedInteractionKey,
      unconfirmedApprovalKey,
    ],
  );
  const runMessages = useNativeRuns({
    executionRuns,
    windowRuns: historyState.window?.runs,
    bridge,
    generation: state?.generation ?? generation.current,
    selection: readingParent ? (savedHistorySelection ?? selection) : undefined,
    historyEpoch: state?.historyEpoch ?? 0,
    messages,
    observationRevision: selection?.viewGeneration ?? 0,
  });
  // Retry only observations and original-ID lookups; never replay a submitted mutation.
  // Scope keys revoke pending callbacks on navigation, Store/generation change or shutdown.
  useEffect(() => {
    const work = new Map<string, () => unknown | Promise<unknown>>();
    const current = generation.current,
      epoch = readLifecycle.current.epoch,
      nonce = viewIntent.current,
      sessionId = selected.current;
    const scope = JSON.stringify([current, selection?.storeId, sessionId, epoch, nonce]);
    const active = () => isCurrentRead(current, epoch, nonce);
    const retrying = (key: string) => sessionRecovery.current.has(`${scope}:${key}`);
    const add = (key: string, action: () => unknown | Promise<unknown>) =>
      work.set(`${scope}:${key}`, async () => {
        if (active()) await action();
      });
    if (!readLifecycle.current.quitting && current > 0 && document.visibilityState !== 'hidden') {
      const readKey = JSON.stringify([current, epoch, nonce]);
      if (failedReads.state === readKey) add('state-read', refresh);
      if (directory?.unavailable || failedReads.directory === JSON.stringify([current, epoch]))
        add('directory-read', async () => {
          const value = await readDirectory();
          if (active() && value && !value.unavailable && value.storeId === selection?.storeId)
            for (const key of work.keys())
              if (key !== `${scope}:directory-read`) sessionRecovery.current.wake(key);
        });
      const failedSelection =
        failedReads.selection?.key === readKey ? failedReads.selection : undefined;
      if (failedSelection) {
        const target = failedSelection.sessionId;
        add(`selection-read:${target}`, () =>
          readSelection(target, current, nonce, epoch, failedSelection),
        );
      }
      if (readingParent && selection && selection.session.id === sessionId) {
        // An admitted history read gates writes without invalidating Main's permission facts.
        // Main already owns an in-flight refresh for this selection.
        if (
          !state?.selection?.viewLoading &&
          (historyState.phase === 'unavailable' ||
            historyState.error === 'history_high_water_unavailable' ||
            state?.selection?.permissionUnavailable ||
            state?.callerUnavailable ||
            state?.backgroundUnavailable ||
            executionUnconfirmed ||
            (retrying(`selection-read:${sessionId}`) &&
              (historyState.phase === 'loading' || selection.viewLoading)))
        )
          // Both reasons own the same original selection read and recovery slot.
          add(`selection-read:${selection.session.id}`, () =>
            readSelection(selection.session.id, current, nonce, epoch, {
              freshPresentation:
                failedSelection?.sessionId === selection.session.id
                  ? failedSelection.freshPresentation
                  : false,
              preserveHistory:
                failedSelection?.sessionId === selection.session.id
                  ? failedSelection.preserveHistory
                  : true,
            }),
          );
        if (fileTargets.error || (retrying('files') && fileTargets.loading))
          add('files', () => {
            if (!fileTargets.loading) fileTargets.retry();
          });
        if (toolMessages.error || (retrying('tools') && toolMessages.loading))
          add('tools', () => {
            if (!toolMessages.loading) toolMessages.retry();
          });
        if (runMessages.error || (retrying('runs') && runMessages.loading))
          add('runs', () => {
            if (!runMessages.loading) runMessages.retry();
          });
        if (inputQueue.error || (retrying('queue') && inputQueue.loading))
          add('queue', () => {
            if (!inputQueue.loading) inputQueue.retry();
          });
        for (const row of inputQueue.submissions)
          add(`queue:${row.commandId}`, () => inputQueue.lookup(row.commandId));
      }
      const lookup = (
        method: 'lookupInput' | 'caller.lookup' | 'lookupPermission' | 'lookupInteraction',
        commandId: string,
      ) =>
        add(`${method}:${commandId}`, async () => {
          await bridge.request({ method, generation: current, commandId });
          if (active()) {
            // This lookup resolves only after verifying the original answer receipt.
            if (method === 'lookupInteraction')
              sessionRecovery.current.wake(`${scope}:directory-read`);
            await refresh();
          }
        });
      // Holding target presentation revokes actions, not exact original receipt lookups.
      const receiptStoreId =
        selection?.storeId ??
        (directory &&
        !directory.unavailable &&
        directory.sessions.some((session) => session.id === sessionId && !session.deletedAt)
          ? directory.storeId
          : undefined);
      for (const [id, input] of inputDeliveries)
        if (
          input.sessionId === sessionId &&
          input.storeId === receiptStoreId &&
          input.phase === 'unknown' &&
          !state?.inputSubmissions.some(
            (row) => row.intent.commandId === id && row.phase !== 'unknown',
          )
        )
          lookup('lookupInput', id);
      for (const row of state?.inputSubmissions ?? [])
        if (
          row.sessionId === sessionId &&
          row.intent.expectedStoreId === receiptStoreId &&
          (row.phase === 'unknown' ||
            (row.phase === 'accepted' && firstSubmission?.commandId !== row.intent.commandId))
        )
          lookup('lookupInput', row.intent.commandId);
      for (const row of state?.callerSubmissions ?? [])
        if (
          row.scope.sessionId === sessionId &&
          row.scope.storeId === receiptStoreId &&
          (row.phase === 'unknown' ||
            (row.phase === 'rejected' &&
              row.withdrawn === undefined &&
              ['input.follow_up', 'input.steer'].includes(row.request.kind)) ||
            (row.phase === 'accepted' &&
              ['run.start', 'input.follow_up'].includes(row.request.kind) &&
              !state?.inputSubmissions.some(
                (input) => input.intent.commandId === row.request.commandId,
              )))
        )
          lookup('caller.lookup', row.request.commandId);
      for (const row of state?.permissionSubmissions ?? [])
        if (
          row.sessionId === sessionId &&
          row.intent.expectedStoreId === receiptStoreId &&
          row.phase === 'unknown'
        )
          lookup('lookupPermission', row.intent.commandId);
      for (const row of state?.interactionSubmissions ?? [])
        if (
          (row.interaction.sessionId === sessionId || isNativeAskUserQuestion(row.interaction)) &&
          row.intent.expectedStoreId === receiptStoreId &&
          row.phase === 'unknown'
        )
          lookup('lookupInteraction', row.intent.commandId);
      for (const row of state?.answerSubmissions ?? [])
        if (
          row.scope.sessionId === sessionId &&
          row.scope.storeId === receiptStoreId &&
          row.phase === 'unknown'
        )
          lookup('lookupInteraction', row.request.commandId);
      const original = firstSubmission;
      if (
        original &&
        (original.result?.phase === 'unknown' ||
          (!!original.worktree && original.result?.phase === 'sending') ||
          (original.result?.phase === 'accepted' &&
            (firstInputAwaitingApplication ||
              state?.inputSubmissions.some(
                (input) =>
                  input.intent.commandId === original.commandId && input.phase === 'accepted',
              )))) &&
        !utilityView &&
        original.creation.expectedStoreId === directory?.storeId &&
        ((preparing && (!original.worktree || original.creation.workspaceId === newWorkspace)) ||
          sessionId === original.creation.sessionId)
      ) {
        const page = firstOpenPage.current;
        add(`conversation:${original.commandId}`, async () => {
          const result = await bridge
            .request({
              method: 'conversation.lookup',
              generation: current,
              commandId: original.commandId,
            })
            .catch((cause: unknown) => {
              const code = cause instanceof ClientError ? cause.code : (cause as Error)?.message;
              if (
                original.worktree &&
                original.result?.phase === 'unknown' &&
                !original.result.worktree &&
                code === 'caller_intent_missing'
              )
                return {
                  kind: 'conversation',
                  commandId: original.commandId,
                  stage: 'create',
                  phase: 'failed',
                  code,
                } satisfies NativeConversationResult;
              throw cause;
            });
          if (
            active() &&
            result &&
            'kind' in result &&
            result.kind === 'conversation' &&
            'stage' in result
          ) {
            await acceptFirstResult(result, original, current, page);
            if (active()) await refresh();
          }
        });
      }
    }
    sessionRecovery.current.reconcile(work);
  });
  // biome-ignore lint/correctness/useExhaustiveDependencies: Match the latest page and exact command before consuming this Main snapshot.
  useLayoutEffect(() => {
    const current = firstRef.current;
    const requested = firstOpenPage.current === pageIntent.current ? reopenWorktree : undefined;
    const preparation = findWorktreePreparation(
      state,
      ({ result }) => result.commandId === (requested ?? current?.commandId),
    );
    if (!preparation || !state || state.generation !== generation.current) return;
    const {
      result,
      creation,
      draft: savedDraft,
      worktree,
      attachmentRevision,
      attachmentSessionId,
      hasAttachments,
      draftIdentity,
    } = preparation;
    if (creation.expectedStoreId !== directory?.storeId) return;
    if (current?.commandId === result.commandId) {
      void acceptFirstResult(result, current, state.generation, firstOpenPage.current);
      return;
    }
    if (
      !preparing ||
      !newWorkspace ||
      creation.workspaceId !== newWorkspace ||
      primaryUtility ||
      requested !== result.commandId
    )
      return;
    const handoffPage = pageIntent.current;
    firstOpenPage.current = handoffPage;
    const recovered = {
      creation,
      commandId: result.commandId,
      text: promptTextForSend(savedDraft?.content ?? ''),
      draft: { content: savedDraft?.content ?? '' },
      preparationRevision: newDraftRevision.current,
      // Private draft reads own the editable text after a reload.
      choice: {},
      permissionMode: 'accept_edits' as const,
      imageScope: attachmentSessionId
        ? imageScope(creation.expectedStoreId, attachmentSessionId)
        : JSON.stringify([creation.expectedStoreId, 'new-conversation', creation.workspaceId]),
      attachmentRevision,
      hasAttachments,
      worktree,
      worktreeDraftIdentity: draftIdentity,
    };
    firstRef.current = recovered;
    latestInputCommands.current.set(
      imageScope(creation.expectedStoreId, creation.sessionId),
      result.commandId,
    );
    setNewWorktree(true);
    setTargetWorktreeBranch(worktree.branch);
    void acceptFirstResult(result, recovered, state.generation, handoffPage);
  }, [
    state?.worktreePreparation,
    state?.worktreePreparations,
    state?.generation,
    directory?.storeId,
    reopenWorktree,
    preparing,
    newWorkspace,
    primaryUtility,
  ]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: Only the acknowledged session and its active page may initiate this first selection.
  useLayoutEffect(() => {
    if (
      !preparing ||
      primaryUtility ||
      !firstWorktreeCreation ||
      firstOpenPage.current !== pageIntent.current ||
      selected.current === firstWorktreeCreation.sessionId
    )
      return;
    void select(firstWorktreeCreation.sessionId, false).catch(() => {});
  }, [preparing, primaryUtility, firstWorktreeCreation]);
  useLayoutEffect(() => {
    const receipt = worktreeStopFocus.current;
    if (!receipt || !worktreePreparationEnded(firstWorktreeStatus)) return;
    worktreeStopFocus.current = undefined;
    if (
      preparing &&
      !primaryUtility &&
      firstWorktreeOwnsPreparation &&
      firstSubmission?.commandId === receipt.commandId &&
      pageIntent.current === receipt.page &&
      (document.activeElement === receipt.button || document.activeElement === document.body)
    )
      document
        .querySelector<HTMLElement>('.composer [role="textbox"]')
        ?.focus({ preventScroll: true });
  }, [
    firstWorktreeStatus,
    firstWorktreeOwnsPreparation,
    firstSubmission?.commandId,
    preparing,
    primaryUtility,
  ]);
  useEffect(() => {
    const changed = () => recoveryVisibilityChanged((value) => value + 1);
    document.addEventListener('visibilitychange', changed);
    return () => {
      document.removeEventListener('visibilitychange', changed);
      sessionRecovery.current.close();
    };
  }, []);
  const onOpeningNeedsHistory = useCallback(
    (needed: boolean) => {
      if (usagePresentationScope)
        history.current?.setOpeningNeedsHistory(usagePresentationScope, needed);
    },
    [usagePresentationScope],
  );
  const onConversationPresented = useCallback(() => {
    if (!usagePresentationScope) return;
    let current = true;
    void afterNativePresentation(window).then(() => {
      if (current) setUsagePresentation(usagePresentationScope);
    });
    return () => {
      current = false;
    };
  }, [usagePresentationScope]);
  const pauseUsageReads = pauseParentHistoryMetadata || deferOpeningMetadata;
  const cacheMetrics = useNativeCacheMetrics({
    bridge,
    suspended: settingsOpen,
    pauseReads: pauseUsageReads,
    generation: state?.generation ?? generation.current,
    selection: displayedSelection,
    historyEpoch: state?.historyEpoch ?? 0,
    messages,
    historyComplete: historyState.phase === 'complete',
    observationRevision: selection?.viewGeneration ?? 0,
  });
  const currentModel = resolvedChoice?.identity === choiceIdentity ? resolvedChoice : undefined;
  const selectedModelId =
    modelChoices.current.get(choiceKey)?.modelId ?? currentModel?.choice?.modelId;
  const confirmedNextModel =
    nextModelReady && currentModel?.choice?.modelId === selectedModelId
      ? currentModel?.choice
      : undefined;
  const modelScope = nativeModelScope(
    state?.generation ?? generation.current,
    selection,
    undefined,
    String(settingsRevision),
  );
  const contextModel = modelSnapshots.current
    .get(modelScope)
    ?.models.find((model) => model.id === selectedModelId && model.enabled && model.configured);
  const contextUsage = useNativeContextUsage({
    bridge,
    generation: state?.generation ?? generation.current,
    // History loading also gates actions in the projected selection. Use Main's flags for read access.
    selection: displayedSelection ? state?.selection : undefined,
    executionObservation,
    historyEpoch: state?.historyEpoch ?? 0,
    messages,
    historyComplete: historyState.phase === 'complete',
    pauseReads:
      pauseUsageReads || (historyState.phase === 'loading' && historyObservation === 'pending'),
    suspended: settingsOpen || !!state?.callerUnavailable || !!state?.backgroundUnavailable,
    modelRevision: settingsRevision,
    modelId: selectedModelId,
    modelBindingDigest: contextModel?.modelBindingDigest,
    modelContextWindow: contextModel?.contextWindowTokens,
  });
  const updateContextEstimate = useEffectEvent(contextUsage.estimateReady);
  const usageLoadingAvailable =
    !state?.callerUnavailable &&
    !state?.backgroundUnavailable &&
    !(state?.selection?.permissionUnavailable && !state.selection.viewLoading) &&
    historyState.phase !== 'unavailable';
  const displayedContextUsage = cachedComposer ? cachedComposer.contextUsage : contextUsage.metrics;
  const contextUsageLoading = cachedComposer
    ? !cachedComposer.cacheMetrics && !cachedComposer.contextUsage
    : usageLoadingAvailable &&
      (contextUsage.pending || (!contextUsage.metrics && historyState.phase === 'loading'));
  const [workspaceChangesVisible, setWorkspaceChangesVisible] = useState(false);
  const summaryScope = displayedSelection
    ? {
        storeId: displayedSelection.storeId,
        sessionId: displayedSelection.session.id,
        workspaceId: displayedSelection.session.workspaceId,
      }
    : (cachedComposer ??
      (pendingSession &&
        directory && {
          storeId: directory.storeId,
          sessionId: pendingSession.id,
          workspaceId: pendingSession.workspaceId,
        }));
  const summaryWorkspace =
    summaryScope && directory?.storeId === summaryScope.storeId && !directory.unavailable
      ? directory.workspaces.find(({ id }) => id === summaryScope.workspaceId)
      : undefined;
  const summaryKey =
    summaryScope &&
    summaryWorkspace &&
    JSON.stringify([
      summaryScope.storeId,
      summaryScope.sessionId,
      summaryWorkspace.id,
      summaryWorkspace.rootUri,
    ]);
  const currentWorkspaceGit = summaryWorkspace && displayedSelection?.workspaceGit;
  const previousWorkspaceGit = summaryKey ? workspaceSnapshots.current.get(summaryKey) : undefined;
  // An incomplete refresh of the same checkout can keep its display facts.
  // Opening the folder and reading changes still require the current observation.
  const workspaceGit =
    previousWorkspaceGit &&
    (!currentWorkspaceGit ||
      ((currentWorkspaceGit.branchPending || currentWorkspaceGit.stale) &&
        !currentWorkspaceGit.branch &&
        !currentWorkspaceGit.detached &&
        currentWorkspaceGit.executionRootUri === previousWorkspaceGit.executionRootUri &&
        currentWorkspaceGit.executionRootRevision === previousWorkspaceGit.executionRootRevision))
      ? previousWorkspaceGit
      : currentWorkspaceGit;
  useLayoutEffect(() => {
    if (summaryKey && currentWorkspaceGit && workspaceGit)
      workspaceSnapshots.current.set(summaryKey, workspaceGit);
  }, [summaryKey, currentWorkspaceGit, workspaceGit]);
  const changesGeneration = state?.generation ?? generation.current;
  const changesVisible = workspaceChangesVisible && !settingsOpen;
  const worktreeChangesVisible = changesVisible || (environmentVisible && !settingsOpen);
  const relatedChanges = useNativeWorkspaceChangePair({
    bridge,
    generation: changesGeneration,
    selection: displayedSelection,
    watching: worktreeChangesVisible,
    refreshKey: JSON.stringify([
      currentWorkspaceGit?.executionRootUri,
      currentWorkspaceGit?.executionRootRevision,
      currentWorkspaceGit?.stale,
      state?.conversationWorktrees?.find(
        ({ sessionId }) => sessionId === displayedSelection?.session.id,
      )?.status,
    ]),
  });
  const worktreePair = relatedChanges.pair;
  const executionCheckout = worktreePair?.[worktreePair.current];
  const [worktreeChoice, setWorktreeChoice] = useState<{
    scope: string;
    side: NativeWorkspaceChangeSide;
  }>();
  const worktreeChoiceScope = JSON.stringify([
    changesGeneration,
    displayedSelection?.storeId,
    displayedSelection?.viewSelection,
    displayedSelection?.session.id,
    worktreePair?.current,
  ]);
  const activeWorktreeSide =
    worktreePair &&
    (worktreeChoice?.scope === worktreeChoiceScope ? worktreeChoice.side : worktreePair.current);
  // The registered project alone cannot identify the selected local checkout.
  const summaryDirectoryPath = summaryWorkspacePath(
    executionCheckout?.executionRootUri ??
      workspaceGit?.executionRootUri ??
      (!state?.localFileReferences ? summaryWorkspace?.rootUri : undefined),
  );
  const summaryView = displayedSelection?.viewSelection;
  const openSummaryFolder =
    bridge &&
    state?.localFileReferences &&
    !state.backgroundUnavailable &&
    !state.callerUnavailable &&
    summaryDirectoryPath &&
    currentWorkspaceGit &&
    (!executionCheckout ||
      (executionCheckout.state === 'ready' &&
        executionCheckout.executionRootUri === currentWorkspaceGit.executionRootUri)) &&
    displayedSelection &&
    displayedSelection.session.deletedAt === null &&
    (!displayedSelection.permissionUnavailable || displayedSelection.viewLoading) &&
    !displayedSelection.workspaceUnavailable &&
    summaryView !== undefined
      ? () =>
          void report(
            () =>
              bridge.request({
                method: 'workspace.openFolder',
                generation: state.generation,
                viewSelection: summaryView,
                executionRootRevision: currentWorkspaceGit.executionRootRevision,
              }),
            true,
            '打开文件夹',
          )
      : undefined;
  const retainedChangesPreview = !displayedSelection && !utilityView ? cachedComposer : undefined;
  const workspaceChanges = useNativeWorkspaceChangeObservation({
    bridge,
    generation: changesGeneration,
    selection: displayedSelection,
    enabled: changesVisible && !worktreePair && !relatedChanges.pending,
    verifiedRoot:
      displayedSelection?.workspaceGit ?? (retainedChangesPreview ? workspaceGit : undefined),
    preview: retainedChangesPreview,
    refreshKey: JSON.stringify([
      displayedSelection?.workspaceGit?.executionRootUri,
      displayedSelection?.workspaceGit?.executionRootRevision,
    ]),
  });
  const sourceChanges = useNativeWorkspaceChangeObservation({
    bridge,
    generation: changesGeneration,
    selection: worktreePair ? displayedSelection : undefined,
    enabled: worktreeChangesVisible,
    side: 'source',
    verifiedRoot: worktreePair?.source,
    summaryOnly: !changesVisible,
  });
  const createdWorktreeChanges = useNativeWorkspaceChangeObservation({
    bridge,
    generation: changesGeneration,
    selection: worktreePair ? displayedSelection : undefined,
    enabled: worktreeChangesVisible,
    side: 'worktree',
    verifiedRoot: worktreePair?.worktree,
    summaryOnly: !changesVisible,
  });
  const changesByWorktree = { source: sourceChanges, worktree: createdWorktreeChanges };
  const summaryChanges = workspaceChangeSummary(
    workspaceChanges,
    workspaceGit,
    workspaceChangesVisible,
  );
  const summaryWorktrees =
    worktreePair &&
    (['worktree', 'source'] as const).map((side) => {
      const checkout = worktreePair[side];
      const observation = changesByWorktree[side];
      const git =
        side === worktreePair.current &&
        workspaceGit?.executionRootUri === checkout.executionRootUri
          ? workspaceGit
          : undefined;
      const facts = workspaceChangeSummary(observation, git, worktreeChangesVisible);
      const problem = nativeWorktreeChangeError(checkout);
      return {
        ...facts,
        id: side,
        label: side === 'worktree' ? '会话工作树' : '来源工作树',
        active: workspaceChangesVisible && activeWorktreeSide === side,
        changes: (!problem && facts.changes) || { repository: true, truncated: false },
        changesStatus:
          problem ??
          (observation.page?.headUnavailable || git?.headUnavailable
            ? '当前分支无可用提交'
            : undefined),
      };
    });
  // File targets gate reads only. Run/Tool facts also determine the first history layout.
  const historyMetadataLoading = runMessages.loading || toolMessages.loading || fileTargets.loading;
  const conversationDomScope = JSON.stringify([
    state?.generation ?? generation.current,
    directory?.storeId,
  ]);
  const domMembership = useRef({
    scope: '',
    sessions: new Set<string>(),
    revision: 0,
    directory,
  });
  if (directory && !directory.unavailable) {
    const previous = domMembership.current;
    if (previous.scope !== conversationDomScope || previous.directory !== directory) {
      const sessions = new Set(directory.sessions.map((session) => session.id));
      domMembership.current = {
        scope: conversationDomScope,
        sessions,
        revision:
          previous.scope !== conversationDomScope
            ? 0
            : previous.revision + ([...previous.sessions].some((id) => !sessions.has(id)) ? 1 : 0),
        directory,
      };
    }
  }
  // Once presented, metadata continues to enrich the reading without hiding it.
  // Writes still require current history EOF and fresh selection authority.
  const replyDisplayScope = JSON.stringify([
    state?.generation ?? generation.current,
    selection?.storeId,
    selection?.session.id,
  ]);
  // An explicit capability removal must also retire folded and inactive retained trees.
  // Ordinary transport/read suspension does not change this display boundary.
  const reasoningAccessEpoch = reasoningBodies.current.observe(
    conversationDomScope,
    state?.selection?.canReadModelOutput ??
      (preparing && firstWorktreeOwnsPreparation ? false : undefined),
  );
  async function write(
    action: () => Promise<unknown>,
    requiresHistory = true,
    business: boolean | string = false,
  ) {
    if (
      writing.current ||
      (requiresHistory && state?.selection && historyState.phase !== 'complete')
    )
      return;
    writing.current = true;
    setPending(true);
    try {
      await report(action, true, business);
    } finally {
      writing.current = false;
      setPending(false);
      await refresh().catch(() => {});
    }
  }
  async function writeInput(action: () => Promise<unknown>, requiresHistory = true) {
    await write(async () => {
      showOperationMessage();
      showInputError();
      setSending(true);
      try {
        await action();
      } catch (error) {
        const code = (error as { code?: string })?.code ?? (error as Error)?.message;
        if (code !== 'native_selection_changed')
          showInputError(nativeInputErrorText('failed', code));
      } finally {
        setReplyPreparation((reply) => (reply?.submitted ? reply : undefined));
        setSending(false);
      }
    }, requiresHistory);
  }
  async function setPermissionMode(mode: PermissionMode, makeDefault: boolean) {
    if (!bridge || !selection || !permissionFacts || !state)
      throw Error('permission_facts_unavailable');
    const sessionId = selection.session.id;
    const receipt = await bridge.request({
      method: 'permission.mode',
      generation: state.generation,
      observationId: permissionFacts.observationId,
      mode,
      makeDefault,
    });
    if (
      !receipt ||
      !('kind' in receipt) ||
      receipt.kind !== 'permission.mode' ||
      !('state' in receipt)
    )
      throw Error('permission_outcome_unknown');
    if (receipt.state === 'applied')
      setFirstSubmission((previous) =>
        previous?.creation.sessionId === sessionId
          ? { ...previous, permissionMode: mode }
          : previous,
      );
    return receipt;
  }
  // A background refresh can temporarily withdraw the writable observation.
  // The selector can capture a choice once the original history is readable.
  const permissionHistoryReady =
    historyState.phase === 'complete' ||
    (historyState.phase === 'loading' &&
      (historyObservation === 'baseline' || readableHistoryWindow));
  const permissionReadReady =
    permissionHistoryReady &&
    state?.selection?.session.id === selected.current &&
    !state?.selection?.viewLoading;
  const permissionSwitchReady =
    !!selection &&
    permissionReadReady &&
    !permissionChanging &&
    !hasUnresolvedPermission &&
    !sessionUnavailable;
  const permissionRequest = useNativeSessionPermissionChoice({
    confirm: confirmFullPermission,
    scope:
      permissionScope &&
      displayedSelection &&
      displayedSelection.session.id === selected.current &&
      !displayedSelection.session.parentSessionId &&
      displayedSelection.session.deletedAt === null &&
      !settingsOpen
        ? JSON.stringify([permissionScope, viewIntent.current])
        : undefined,
    revision: permissionFacts
      ? JSON.stringify([
          permissionFacts.mode.scopeSessionId,
          permissionFacts.mode.mode,
          permissionFacts.mode.revision,
          permissionFacts.mode.defaultRevision,
          selection?.permissions?.trust.revision,
        ])
      : undefined,
    eligible: permissionHistoryReady && !pending && !permissionChanging && !hasUnresolvedPermission,
    ready: permissionSwitchReady && !pending && !writing.current && !permissionWriting.current,
    unavailable:
      !!sessionUnavailable ||
      (!selection?.viewLoading && !permissionFacts) ||
      hasUnresolvedPermission ||
      historyState.phase === 'unavailable',
    apply: (mode) => void switchPermissionMode(mode),
    onError: (reason) =>
      showOperationMessage(
        reason === 'dialog' ? '权限确认未完成，请重试。' : '权限状态已变化，请按最新模式重新选择。',
      ),
  });
  async function switchPermissionMode(mode: PermissionMode) {
    if (
      !permissionScope ||
      !permissionFacts ||
      !selection ||
      !permissionSwitchReady ||
      writing.current ||
      permissionWriting.current ||
      selected.current !== selection.session.id ||
      mode === composerPermission
    )
      return;
    const choice = { scope: permissionScope, mode };
    const nonce = viewIntent.current;
    const ownsChoice = () =>
      nonce === viewIntent.current &&
      selection.session.id === selected.current &&
      state?.generation === generation.current;
    permissionWriting.current = true;
    setPermissionChoice(choice);
    showOperationMessage();
    try {
      const result = await setPermissionMode(mode, false);
      if (result.state === 'applied') {
        setPermissionChoice((current) =>
          current === choice ? { ...choice, revision: result.receipt.revision } : current,
        );
        if (ownsChoice()) await refresh().catch(() => {});
        return;
      }
      throw Error(
        result.state === 'failed'
          ? (result.receipt.code ?? 'permission_change_failed')
          : 'permission_outcome_unknown',
      );
    } catch (error) {
      setPermissionChoice((current) => (current === choice ? undefined : current));
      if (!ownsChoice()) return;
      const code = (error as Error)?.message;
      showOperationMessage(
        [
          'permission_outcome_unknown',
          'network_outcome_unknown',
          'mutation_outcome_unknown',
          'mutation_incomplete',
          'connection_superseded',
          'permission_scope_mismatch',
        ].includes(code)
          ? '权限切换结果待确认。'
          : code === 'host_control_conflict'
            ? '权限已在其他位置更新，请按最新模式重新选择。'
            : '权限切换失败，请重试。',
      );
      // Read Main's failure if the normal notification has not arrived yet.
      await refresh().catch(() => {});
    } finally {
      permissionWriting.current = false;
    }
  }
  async function stopCurrentRun() {
    if (!bridge || !selection || !state || !scopedActiveRun?.isActive || executionUnconfirmed)
      throw Error('native_run_unavailable');
    const commandId = crypto.randomUUID();
    await bridge.request({
      method: 'caller.prepare',
      generation: state.generation,
      sessionId: selection.session.id,
      intent: {
        kind: 'command.cancel',
        expectedStoreId: selection.storeId,
        commandId,
        targetCommandId: scopedActiveRun.originCommandId,
      },
    });
    await bridge.request({
      method: 'caller.submit',
      generation: state.generation,
      commandId,
    });
  }
  function trimSavedDrafts(target: string) {
    const pinned = new Set([
      target,
      newTextScope,
      draftOwner.current,
      ...submittedWorktreeDrafts.current.keys(),
    ]);
    for (const rows of [submittedDrafts.current, clearedInputDrafts.current])
      for (const row of rows.values()) pinned.add(imageScope(row.storeId, row.sessionId));
    const first = firstRef.current?.creation;
    if (first) pinned.add(imageScope(first.expectedStoreId, first.sessionId));
    let count = 0,
      bytes = 0;
    for (const [key, owner] of [...noteDraftStates.current].reverse()) {
      const draft = draftCache.current.get(key);
      if (
        pinned.has(key) ||
        dirtyDrafts.current.has(key) ||
        owner.uncertain ||
        owner.consumedCommand ||
        owner.restoredPlain?.reading ||
        draftFeedback.failures.has(key) ||
        owner.savedContent === undefined ||
        (draft && draft.content !== owner.savedContent)
      )
        continue;
      const cost = 2 * (key.length + owner.savedContent.length + (owner.signature?.length ?? 0));
      if (count < 8 && bytes + cost <= 4 * 1024 * 1024) {
        count++;
        bytes += cost;
      } else {
        draftCache.current.delete(key);
        noteDraftStates.current.delete(key);
        preparationBaselines.current.delete(key);
        composerSnapshots.current.delete(key);
      }
    }
  }
  function rememberDraft() {
    if (state?.selection && selected.current === state.selection.session.id) {
      const key = imageScope(state.selection.storeId, state.selection.session.id);
      // An input event already owns newer content, even before React commits it.
      if (!draftCache.current.has(key)) draftCache.current.set(key, { content: draft });
    }
  }
  function isSubmittedWorktreeDraft(key: string) {
    const submitted = submittedWorktreeDrafts.current.get(key);
    return !!submitted && draftCache.current.get(key) === submitted.draft;
  }
  function rememberRestoredWorktreeDraft(key: string, saved: NativeDraft) {
    const first = firstRef.current;
    const identity = first?.worktreeDraftIdentity;
    if (
      !first ||
      first.result?.phase !== 'sending' ||
      !identity ||
      identity.id !== saved.id ||
      identity.revision !== saved.revision ||
      first.creation.expectedStoreId !== saved.storeId ||
      first.creation.sessionId !== saved.rootSessionId ||
      first.creation.workspaceId !== saved.workspaceId ||
      dirtyDrafts.current.has(key) ||
      submittedWorktreeDrafts.current.has(key)
    )
      return;
    const draft = draftCache.current.get(key) ?? { content: saved.content };
    if (draft.content !== saved.content) return;
    draftCache.current.set(key, draft);
    submittedWorktreeDrafts.current.set(key, { ...identity, draft, commandId: first.commandId });
  }
  function settleWorktreeDraft(
    key: string,
    sessionId: string,
    commandId: string,
    accepted: boolean,
  ) {
    const submitted = submittedWorktreeDrafts.current.get(key);
    if (submitted?.commandId !== commandId) return;
    submittedWorktreeDrafts.current.delete(key);
    if (!accepted) return;
    submitted.accepted = true;
    const owner = noteDraftStates.current.get(key);
    if (owner?.id === submitted.id && owner.revision === submitted.revision) {
      owner.consumedCommand = commandId;
      owner.signature = undefined;
    }
    if (draftCache.current.get(key) !== submitted.draft) return;
    draftCache.current.set(key, { content: '' });
    dirtyDrafts.current.delete(key);
    if (selected.current === sessionId) {
      if (draftOwner.current === key) setDraft('');
      if (newDraftOwner.current === key) setNewDraft('');
    }
  }
  function consumeInputDraft(commandId: string, storeId: string, sessionId: string) {
    const submitted = submittedDrafts.current.get(commandId);
    if (!submitted || submitted.storeId !== storeId || submitted.sessionId !== sessionId) return;
    submittedDrafts.current.delete(commandId);
    const key = imageScope(storeId, sessionId);
    browserNotesRef.current.settle(commandId, 'accepted', key);
    const savedState = noteDraftStates.current.get(key);
    if (savedState?.signature) {
      savedState.consumedCommand = commandId;
      savedState.signature = undefined;
    }
    if (draftCache.current.get(key) !== submitted.draft) return;
    const empty = { content: '' };
    draftCache.current.set(key, empty);
    dirtyDrafts.current.delete(key);
    clearedInputDrafts.current.set(commandId, { ...submitted, empty });
    if (clearedInputDrafts.current.size > 256)
      clearedInputDrafts.current.delete(clearedInputDrafts.current.keys().next().value!);
    if (draftOwner.current === key && selected.current === sessionId) setDraft('');
  }
  function rememberConsumedDraft(
    commandId: string,
    scope: NativeCallerMetadata['scope'],
    proof: NativeCallerMetadata['draft'],
  ) {
    if (
      !proof ||
      proof.revision !== String(draftRevision.current) ||
      draftOwner.current !== imageScope(scope.storeId, scope.sessionId) ||
      selected.current !== scope.sessionId
    )
      return;
    // A receipt proves the submitted version, not that storage actually consumed it.
    // Reconcile lazily on Save without changing newer editor content or Plan state.
    consumedDraft.current = {
      ...scope,
      commandId,
      generation: generation.current,
      view: viewIntent.current,
      proof,
    };
  }
  function reconcileRestoredPlainDraft(caller: NativeCallerMetadata) {
    if (!caller.withdrawn && !['accepted', 'applied'].includes(caller.phase)) return;
    const { storeId, workspaceId, sessionId } = caller.scope;
    const key = imageScope(storeId, sessionId);
    const owner = noteDraftStates.current.get(key);
    const restored = owner?.restoredPlain;
    const revision = owner?.revision;
    const current = generation.current;
    const epoch = readLifecycle.current.epoch;
    const nonce = viewIntent.current;
    const isCurrent = () =>
      isCurrentRead(current, epoch, nonce) &&
      selected.current === sessionId &&
      draftOwner.current === key &&
      noteDraftStates.current.get(key) === owner &&
      draftCache.current.get(key) === restored?.snapshot &&
      owner?.revision === revision;
    if (
      !bridge ||
      !owner ||
      !restored ||
      restored.reading ||
      !isCurrent() ||
      owner.workspaceId !== workspaceId ||
      caller.draft?.id !== owner.id ||
      caller.draft.revision !== String(revision)
    )
      return;
    restored.reading = true;
    void nativeReadDeadline(
      bridge.request({ method: 'draft.read', generation: current, sessionId }),
    )
      .then((saved) => {
        if (!isCurrent()) return;
        owner.restoredPlain = undefined;
        if (
          !saved ||
          !('revision' in saved) ||
          !('content' in saved) ||
          saved.id !== owner.id ||
          saved.storeId !== storeId ||
          saved.workspaceId !== workspaceId ||
          saved.rootSessionId !== sessionId ||
          !isCommittedPlainDraftClear(saved, owner.revision, caller.request.commandId)
        )
          return;
        owner.revision = saved.revision;
        owner.consumedCommand = undefined;
        owner.signature = JSON.stringify({
          content: '',
          browserAnnotations: [],
          annotationImageOffset: saved.annotationImageOffset ?? 0,
          outputFiles: [],
        });
        draftRevision.current = saved.revision;
        draftCache.current.set(key, { content: '' });
        setDraft('');
      })
      .catch(() => {
        // Keep the original draft if its committed clear cannot be read back.
      })
      .finally(() => {
        restored.reading = false;
      });
  }
  const promptReferenceCache = useRef<PromptReferenceCache>(new Map());
  const [referenceFocusRevision, setReferenceFocusRevision] = useState(0);
  const refreshProjectRoots = useEffectEvent(() => {
    if (startupPhase.current === 'ready' && state?.localFileReferences && !settingsOpen)
      void readDirectory().catch(() => {});
  });
  useEffect(() => {
    const invalidate = () => {
      setReferenceFocusRevision((value) => value + 1);
      refreshProjectRoots();
    };
    window.addEventListener('focus', invalidate);
    return () => window.removeEventListener('focus', invalidate);
  }, []);
  const referenceRevision = [
    state?.promptReferenceRevision,
    settingsRevision,
    referenceFocusRevision,
  ];
  async function searchPromptReferences(
    workspaceId: string | undefined,
    sessionId: string,
    query: string,
  ): Promise<PromptReferenceSearchResult> {
    if (!bridge || !directory || !state || query.length > 192)
      return { entries: [], cacheable: false };
    const value = await bridge.request({
      method: 'input.references.search',
      generation: state.generation,
      expectedStoreId: directory.storeId,
      ...(workspaceId ? { workspaceId } : {}),
      sessionId,
      query,
    });
    return value &&
      'kind' in value &&
      value.kind === 'input.references.search' &&
      'entries' in value
      ? value
      : { entries: [], cacheable: false };
  }
  const promptReferenceStoreId = directory?.storeId;
  const promptReferenceGeneration = state?.generation;
  const unavailablePromptReferences = useCallback(
    async (workspaceId: string | undefined, sessionId: string, ids: readonly string[]) => {
      if (!ids.length) return [];
      if (!bridge || !promptReferenceStoreId || !promptReferenceGeneration)
        throw Error('prompt_references_unavailable');
      try {
        const value = await bridge.request({
          method: 'input.references.resolve',
          generation: promptReferenceGeneration,
          expectedStoreId: promptReferenceStoreId,
          workspaceId,
          sessionId,
          ids,
        });
        if (
          value &&
          'kind' in value &&
          value.kind === 'input.references.resolve' &&
          'unavailableIds' in value
        )
          return value.unavailableIds;
      } catch (cause) {
        if ((cause as { code?: string })?.code === 'native_selection_changed') throw cause;
      }
      throw Error('prompt_references_unavailable');
    },
    [bridge, promptReferenceStoreId, promptReferenceGeneration],
  );
  function draftReferenceKeys(content: string) {
    return [
      ...new Set(splitPromptReferences(content).references.map((ref) => `${ref.kind}:${ref.id}`)),
    ];
  }
  async function validateDraftReferences(
    content: string,
    workspaceId: string | undefined,
    sessionId: string,
  ) {
    const ids = draftReferenceKeys(content);
    if (!ids.length) return content;
    const unavailable = await unavailablePromptReferences(workspaceId, sessionId, ids);
    if (!unavailable.length) return content;
    const { text, references } = splitPromptReferences(content);
    // Draft references identify capabilities without recording their positions in the body.
    const available = references.filter((ref) => !unavailable.includes(`${ref.kind}:${ref.id}`));
    return joinPromptReferences(text, available);
  }
  const referenceDraftWorkspace = preparing
    ? projectless
      ? undefined
      : newWorkspace
    : selection?.session.workspaceId;
  const referenceDraftSession = preparing ? 'new-conversation' : selection?.session.id;
  const referenceDraftKeys = JSON.stringify(draftReferenceKeys(preparing ? newDraft : draft));
  const referenceDraftScope = JSON.stringify([
    promptReferenceStoreId,
    promptReferenceGeneration,
    referenceDraftWorkspace,
    referenceDraftSession,
    referenceDraftKeys,
  ]);
  const [draftReferenceObservation, setDraftSkillObservation] = useState<{
    scope: string;
    unavailable: readonly string[];
  }>();
  useEffect(() => {
    const ids: string[] = JSON.parse(referenceDraftKeys);
    if (
      !ids.length ||
      !referenceDraftWorkspace ||
      !referenceDraftSession ||
      settingsOpen ||
      primaryUtility !== undefined
    )
      return;
    let active = true;
    let request = 0;
    const check = () => {
      const nonce = ++request;
      void unavailablePromptReferences(referenceDraftWorkspace, referenceDraftSession, ids)
        .then((unavailable) => {
          if (active && nonce === request)
            setDraftSkillObservation({ scope: referenceDraftScope, unavailable });
        })
        .catch(() => {});
    };
    check();
    window.addEventListener('focus', check);
    return () => {
      active = false;
      window.removeEventListener('focus', check);
    };
  }, [
    referenceDraftKeys,
    referenceDraftScope,
    referenceDraftWorkspace,
    referenceDraftSession,
    settingsOpen,
    primaryUtility,
    unavailablePromptReferences,
  ]);
  const unavailableDraftReferences =
    draftReferenceObservation?.scope === referenceDraftScope
      ? draftReferenceObservation.unavailable
      : undefined;

  function changeDraft(content: string) {
    if (!selection || selected.current !== selection.session.id) return;
    const key = imageScope(selection.storeId, selection.session.id);
    if (draftOwner.current !== key) return;
    // Publish edits synchronously so late saved reads cannot replace them.
    const previous = draftCache.current.get(key)?.content ?? draft;
    draftCache.current.set(key, { content });
    dirtyDrafts.current.add(key);
    // The editor consumes plain text directly. Changes to host-owned reference admission or
    // the worktree action still publish a new session frame immediately.
    if (
      JSON.stringify(draftReferenceKeys(previous)) !==
        JSON.stringify(draftReferenceKeys(content)) ||
      isNativeWorktreeExitCommand(previous) !== isNativeWorktreeExitCommand(content)
    ) {
      setDraft(content);
      return;
    }
    editorDraft.current = { scope: key, content };
    for (const listener of editorListeners.current) listener();
    scheduleNoteSave();
  }
  function changePlanMode(scope: string, active: boolean) {
    if (active === planModes.current.has(scope)) return;
    if (active) planModes.current.set(scope, Symbol());
    else planModes.current.delete(scope);
    planModeChanged((revision) => revision + 1);
  }
  function changeSessionPlanMode(storeId: string, sessionId: string, active: boolean) {
    const key = imageScope(storeId, sessionId);
    if (loadedPlanModes.current.has(key) && active === planModes.current.has(key)) return;
    if (!loadedPlanModes.current.has(key)) {
      loadedPlanModes.current.add(key);
      planModeChanged((revision) => revision + 1);
    }
    changePlanMode(key, active);
    void rememberPlanMode(storeId, sessionId, active).catch(() => {
      if (planModes.current.has(key) === active)
        showOperationMessage('无法保存此会话的计划模式。当前窗口仍可使用，重开后请核对。');
    });
  }
  function changeNewDraft(content: string) {
    if (
      !preparationReadsReady ||
      newDraftOwner.current !== newTextScope ||
      newDraftReady !== newTextScope
    )
      return;
    preparationDraftStore.current.set(newTextScope, { content });
    dirtyDrafts.current.add(newTextScope);
    newDraftRevision.current++;
    setNewDraft(content);
    const original = firstRef.current;
    if (
      preparing &&
      original &&
      firstOpenPage.current === pageIntent.current &&
      original.creation.expectedStoreId === directory?.storeId &&
      (!original.result ||
        original.result.phase === 'sending' ||
        original.result.phase === 'unknown' ||
        original.result.phase === 'accepted')
    )
      // Edits belong to the first Session until its selection takes over,
      // even when creation and input receipts arrive before the target reads.
      draftCache.current.set(
        imageScope(original.creation.expectedStoreId, original.creation.sessionId),
        { content },
      );
  }
  function chooseProjectless() {
    if (!directory?.canStartProjectless) return;
    if (!projectless) void persistPreparationDraft.current().catch(() => {});
    contextIntent.current++;
    setWorkspaceChoice({ storeId: directory.storeId, id: projectlessDraftWorkspace });
    setNewBranch(undefined);
    setTargetBranch(undefined);
    setNewWorktree(false);
    setTargetWorktreeBranch(undefined);
    setContextBusy(false);
  }
  async function chooseWorkspace(workspaceId: string, observedDirectory = directory) {
    if (!bridge || !observedDirectory?.workspaces.some((workspace) => workspace.id === workspaceId))
      return;
    const nonce = ++contextIntent.current,
      current = generation.current,
      storeId = observedDirectory.storeId;
    if (workspaceId !== newWorkspace) {
      void persistPreparationDraft.current().catch(() => {});
      const preparation = firstRef.current;
      if (
        !preparation?.worktree ||
        preparation.creation.workspaceId !== workspaceId ||
        preparation.creation.expectedStoreId !== storeId
      )
        setTargetWorktreeBranch(undefined);
    }
    setWorkspaceChoice({ id: workspaceId, storeId });
    setNewBranch((previous) =>
      previous?.storeId === storeId && previous.workspaceId === workspaceId ? previous : undefined,
    );
    setTargetBranch(undefined);
    setContextBusy(true);
    try {
      const value = await bridge.request({
        method: 'conversation.branch',
        generation: current,
        workspaceId,
      });
      if (nonce !== contextIntent.current || generation.current !== current) return;
      if (
        !value ||
        !('kind' in value) ||
        value.kind !== 'conversation.branch' ||
        !('repository' in value) ||
        value.storeId !== storeId ||
        value.workspaceId !== workspaceId
      )
        throw Error('workspace_observation_unavailable');
      if (!value.repository && !boundWorktreeDraft) {
        setNewWorktree(false);
        setTargetWorktreeBranch(undefined);
      }
      setNewBranch(value);
    } catch (cause) {
      if (nonce === contextIntent.current && generation.current === current)
        setNewBranch(undefined);
      throw cause;
    } finally {
      if (nonce === contextIntent.current) setContextBusy(false);
    }
  }
  function guardPluginNavigation(proceed: () => void) {
    proceed();
  }
  function prepareConversation(workspaceId?: string) {
    guardPluginNavigation(() => beginConversation(workspaceId));
  }
  function tryPluginExample(text: string) {
    if (!directory?.storeId || !state?.generation || !preparationReadsReady) return;
    guardPluginNavigation(() => {
      beginConversation(preparing ? undefined : settingsSnapshot.workspaceId);
      pluginTrial.current = {
        page: pageIntent.current,
        storeId: directory.storeId,
        generation: state.generation,
        text,
      };
      requestPluginTrial((revision) => revision + 1);
    });
  }
  function beginConversation(workspaceId?: string) {
    if (utilityView && preparing && workspaceId === undefined && !firstRef.current?.worktree) {
      pageIntent.current++;
      if (firstRef.current) {
        firstOpenPage.current = pageIntent.current;
        const result = firstRef.current.result;
        const creation = result?.creation;
        if (
          creation?.phase === 'created' &&
          result &&
          firstConversationPublished(result) &&
          creation.input.expectedStoreId === directory?.storeId
        )
          void report(() => select(creation.input.sessionId, false));
      }
      setPrimaryUtility(undefined);
      return;
    }
    if (preparing) {
      if (newDraftReady !== newTextScope && draftFeedback.failures.has(newTextScope))
        setNewDraftReadAttempt((attempt) => attempt + 1);
      void persistPreparationDraft.current().catch(() => {});
    }
    setNewChoice({});
    setNewModelReady({ ready: false });
    setNewModelRevision((value) => value + 1);
    rememberDraft();
    void persistNoteDraft.current().catch(() => {});
    pageIntent.current++;
    // The new preparation owns the composer before any older selection read settles.
    viewIntent.current++;
    setPrimaryUtility(undefined);
    setToolsOpen(false);
    setAgentBrowserOpen(false);
    setPreparing(true);
    if (newPermission === undefined && selection?.permissions)
      setNewPermission(selection.permissions.mode.mode);
    const previousWorktree = firstRef.current?.worktree && firstRef.current;
    setReopenWorktree(undefined);
    const target =
      workspaceId ??
      directory?.workspaces.find(({ id }) => !isProjectlessWorkspace(id))?.id ??
      (directory?.canStartProjectless ? projectlessDraftWorkspace : undefined);
    projectlessCreation.current = undefined;
    if (
      firstRef.current?.result?.phase !== 'unknown' &&
      !pending &&
      !firstInputAwaitingApplication &&
      !previousWorktree
    ) {
      firstRef.current = undefined;
      setFirstSubmission(undefined);
    }
    setNewWorktree(false);
    setTargetWorktreeBranch(undefined);
    if (target && preparationReadsReady && state?.pendingAttachmentDrafts) {
      const targetScope = JSON.stringify([directory?.storeId, 'new-conversation', target]);
      if (imageDrafts.restoreError(targetScope))
        void imageDrafts.restore(targetScope, 'new-conversation', target);
    }
    // Selection comes from the directory. The optional branch read only updates its picker.
    if (target === projectlessDraftWorkspace) chooseProjectless();
    else if (target) void chooseWorkspace(target).catch(() => {});
    else {
      contextIntent.current++;
      setWorkspaceChoice(undefined);
      setNewBranch(undefined);
      setTargetBranch(undefined);
      setContextBusy(false);
    }
  }
  function openScheduledTasks() {
    guardPluginNavigation(() => showScheduledTasks());
  }
  function changeScheduledDetail(taskId: string | undefined) {
    if (taskId === undefined) {
      const list = pageHistory.destination(
        -1,
        (route) => route.kind === 'scheduled' && route.id === undefined,
      );
      if (list) pageHistory.move(list.index);
    }
    showScheduledTasks(taskId);
  }
  function showScheduledTasks(taskId?: string) {
    pageIntent.current++;
    setPreparedModels(undefined);
    setToolsOpen(false);
    setAgentBrowserOpen(false);
    setScheduledDetail(
      taskId !== undefined && searchStore ? { storeId: searchStore, taskId } : undefined,
    );
    setPrimaryUtility('scheduled');
  }
  function openPlugins() {
    if (primaryUtility === 'plugins') return;
    pageIntent.current++;
    setToolsOpen(false);
    setAgentBrowserOpen(false);
    setPrimaryUtility('plugins');
  }
  function openOutputLibrary() {
    if (primaryUtility === 'outputLibrary') return;
    guardPluginNavigation(() => {
      pageIntent.current++;
      setToolsOpen(false);
      setAgentBrowserOpen(false);
      setPrimaryUtility('outputLibrary');
    });
  }
  function openLibraryFile(file: OutputLibraryItem, retry = false) {
    const alreadySelected =
      !retry &&
      !preparing &&
      selected.current === file.rootSessionId &&
      state?.selection?.session.id === file.rootSessionId &&
      state.selection.storeId === file.storeId &&
      !state.selection.viewLoading &&
      !state.selection.permissionUnavailable &&
      !selectionRead.current &&
      libraryPreview?.phase !== 'selecting';
    const open = {
      page: pageIntent.current,
      generation: generation.current,
      file,
      phase: alreadySelected ? ('selected' as const) : ('selecting' as const),
    };
    setLibraryOpen(open);
    if (alreadySelected) return;
    if (directory?.storeId !== file.storeId || directory.unavailable) {
      setLibraryOpen({ ...open, phase: 'failed' });
      return;
    }
    void select(file.rootSessionId, true, 'outputLibrary').then(
      () => setLibraryOpen((value) => (value === open ? { ...open, phase: 'selected' } : value)),
      () => setLibraryOpen((value) => (value === open ? { ...open, phase: 'failed' } : value)),
    );
  }
  function closeLibraryPreview() {
    const file = libraryPreview?.file;
    setLibraryOpen(undefined);
    if (!file) return;
    const key = outputLibraryFileKey(file);
    requestAnimationFrame(() => {
      const library = document.querySelector('.output-library');
      const scrollport = library?.querySelector('.output-library-scroll');
      if (!scrollport) return;
      const bounds = scrollport.getBoundingClientRect();
      const visible = Array.from(
        scrollport.querySelectorAll<HTMLButtonElement>('.output-library-file'),
      ).filter((button) => {
        const row = button.getBoundingClientRect();
        return row.bottom > bounds.top && row.top < bounds.bottom;
      });
      const focus =
        visible.find((button) => button.parentElement?.dataset.outputLibraryFile === key) ??
        visible[0] ??
        library?.querySelector<HTMLInputElement>('.output-library-search input');
      focus?.focus({ preventScroll: true });
    });
  }
  function openSettings() {
    setPluginSettingsRoute(undefined);
    pluginSettingsOrigin.current = null;
    setSettingsOpen(true);
  }
  function openConversation(sessionId: string) {
    guardPluginNavigation(() => enterConversation(sessionId));
  }
  function showConversationPage() {
    pageIntent.current++;
    setPrimaryUtility(undefined);
    setPreparing(false);
  }
  function enterConversation(sessionId: string) {
    const sameTarget =
      selected.current === sessionId &&
      (!!selectionRead.current ||
        (selection?.storeId === directory?.storeId && selection?.session.id === sessionId));
    if (sameTarget && readingParent && !utilityView) {
      if (
        !selectionRead.current &&
        selection &&
        !selection.viewLoading &&
        !selection.permissionUnavailable
      )
        clearOpenedSidebarUnread(sessionId);
      return;
    }
    const currentWorktree =
      firstRef.current?.worktree &&
      firstRef.current.creation.sessionId === sessionId &&
      firstRef.current;
    const pendingWorktree =
      currentWorktree ||
      findWorktreePreparation(
        state,
        ({ creation }) =>
          creation.sessionId === sessionId && creation.expectedStoreId === directory?.storeId,
      );
    if (
      pendingWorktree?.worktree &&
      pendingWorktree.result &&
      !firstConversationPublished(pendingWorktree.result) &&
      pendingWorktree.creation.sessionId === sessionId &&
      pendingWorktree.creation.expectedStoreId === directory?.storeId
    ) {
      // The session can be read while the original worktree attempt still owns
      // cancellation and the draft used for a retry.
      void persistPreparationDraft.current().catch(() => {});
      pageIntent.current++;
      firstOpenPage.current = pageIntent.current;
      setReopenWorktree(pendingWorktree.result.commandId);
      setPrimaryUtility(undefined);
      setPreparing(true);
      setNewWorktree(true);
      void chooseWorkspace(pendingWorktree.creation.workspaceId).catch(() => {});
      setTargetWorktreeBranch(pendingWorktree.worktree.branch);
      return;
    }
    showConversationPage();
    if (!sameTarget || frame.preparation || utilityView)
      void report(async () => {
        const request = select(sessionId);
        const nonce = viewIntent.current;
        await request;
        if (nonce === viewIntent.current && selected.current === sessionId)
          clearOpenedSidebarUnread(sessionId);
      });
  }
  function pageHistoryAction(direction: -1 | 1) {
    if (
      !searchAvailable ||
      !directory ||
      state?.callerUnavailable ||
      state?.backgroundUnavailable ||
      settingsOpen ||
      readLifecycle.current.quitting
    )
      return;
    const destination = pageHistory.destination(direction, (route) => {
      if (route.kind === 'conversation')
        return directory.sessions.some(
          (row) => row.id === route.id && !row.deletedAt && !row.parentSessionId,
        );
      if (route.kind === 'new')
        return (
          !route.id ||
          (route.id === projectlessDraftWorkspace && !!directory.canStartProjectless) ||
          directory.workspaces.some((workspace) => workspace.id === route.id)
        );
      if (route.kind === 'scheduled' && route.id !== undefined)
        return scheduledTaskProps.tasks.some((task) => task.id === route.id);
      return true;
    });
    if (!destination) return;
    return () =>
      guardPluginNavigation(() => {
        const { index, route } = destination;
        pageHistory.move(index);
        if (route.kind === 'conversation') enterConversation(route.id);
        else if (route.kind === 'new') beginConversation(route.id || undefined);
        else if (route.kind === 'plugins') openPlugins();
        else if (route.kind === 'outputLibrary') openOutputLibrary();
        else showScheduledTasks(route.id);
      });
  }
  async function acceptWorkspaceRemoval(value: NativeResult) {
    if (
      !value ||
      !('kind' in value) ||
      value.kind !== 'workspace.removal' ||
      !('phase' in value) ||
      !('storeId' in value) ||
      value.storeId !== directory?.storeId
    )
      return;
    if (value.phase === 'failed') {
      showOperationMessage(
        value.error === 'permission_denied'
          ? '当前用户无权移除此项目。'
          : '本地服务拒绝了此次移除。',
      );
      return;
    }
    if (value.phase === 'unknown') {
      showOperationMessage('移除结果待确认。');
      return;
    }
    if (value.phase !== 'applied') return;
    history.current?.evictStore(value.storeId);
    if (
      selection?.session.workspaceId === value.workspaceId ||
      newWorkspace === value.workspaceId
    ) {
      pageIntent.current++;
      viewIntent.current++;
      contextIntent.current++;
      selected.current = undefined;
      history.current?.clearReading();
      setDraft('');
      setPreparing(true);
      setPrimaryUtility(undefined);
      setToolsOpen(false);
      setAgentBrowserOpen(false);
      setWorkspaceChoice(undefined);
      setNewBranch(undefined);
      setTargetBranch(undefined);
      setNewWorktree(false);
      setTargetWorktreeBranch(undefined);
      setContextBusy(false);
      if (firstRef.current?.creation.workspaceId === value.workspaceId)
        setFirstSubmission(undefined);
    }
    await readDirectory();
    await refresh();
  }
  async function removeWorkspace(workspaceId: string) {
    if (!bridge || removingWorkspace) return;
    const current = generation.current,
      label = directory?.workspaces.find((w) => w.id === workspaceId)?.name ?? workspaceId;
    setRemovingWorkspace(label);
    try {
      const value = await bridge.request({
        method: 'workspace.remove',
        generation: current,
        workspaceId,
      });
      if (generation.current === current) await acceptWorkspaceRemoval(value).catch(() => {});
    } finally {
      setRemovingWorkspace(undefined);
      await refresh().catch(() => {});
    }
  }
  async function lookupWorkspaceRemoval(commandId: string) {
    if (!bridge) return;
    const current = generation.current;
    const value = await bridge.request({
      method: 'workspace.removal.lookup',
      generation: current,
      commandId,
    });
    if (generation.current !== current) return;
    await acceptWorkspaceRemoval(value).catch(() => {});
    await refresh().catch(() => {});
  }
  const isCurrentSessionDialog = (target: DirectorySessionTarget) =>
    sessionDialogTarget.current === target && isCurrentRead(target.generation, target.epoch);

  function sidebarDirectoryTarget(): SidebarDirectoryTarget | undefined {
    if (
      !directory ||
      directory.unavailable ||
      directoryObservation?.generation !== generation.current
    )
      return;
    return {
      generation: generation.current,
      epoch: readLifecycle.current.epoch,
      storeId: directory.storeId,
    };
  }

  function sidebarSessionTarget(sessionId: string): DirectorySessionTarget | undefined {
    const target = sidebarDirectoryTarget();
    if (!target || !directory) return;
    const session = directory.sessions.find(
      (row) => row.id === sessionId && row.deletedAt === null && row.parentSessionId === null,
    );
    if (!session) return;
    return {
      ...target,
      sessionId,
      workspaceId: session.workspaceId,
    };
  }

  async function runSidebarOperation(target: DirectorySessionTarget, task: () => Promise<void>) {
    if (!isCurrentRead(target.generation, target.epoch)) throw Error('session_scope_unavailable');
    const { sessionId } = target;
    if (sidebarFlights.current.has(sessionId)) throw Error('session_mutation_pending');
    sidebarFlights.current.add(sessionId);
    setSidebarPending(new Set(sidebarFlights.current));
    try {
      await task();
    } finally {
      sidebarFlights.current.delete(sessionId);
      setSidebarPending(new Set(sidebarFlights.current));
    }
  }

  async function saveSidebarLayout(
    target: SidebarDirectoryTarget,
    request: Extract<
      NativeRequest,
      { method: 'session.sidebar.change' | 'session.sidebar.section.change' }
    >,
  ) {
    const value = await bridge.request(request).catch(async (cause) => {
      await readDirectory().catch(() => {});
      throw cause;
    });
    if (!isCurrentRead(target.generation, target.epoch)) return;
    if (
      !value ||
      !('workspaces' in value) ||
      value.storeId !== target.storeId ||
      !value.sessionSidebar
    )
      throw Error('session_sidebar_unavailable');
    acceptDirectory(value);
  }

  function changeSidebarSession(
    target: DirectorySessionTarget,
    change: NativeSessionSidebarChange,
  ) {
    return runSidebarOperation(target, () =>
      saveSidebarLayout(target, {
        method: 'session.sidebar.change',
        generation: target.generation,
        expectedStoreId: target.storeId,
        sessionId: target.sessionId,
        change,
      }),
    );
  }

  async function changeSidebarSection(
    target: SidebarDirectoryTarget,
    change: NativeSessionSectionChange,
  ) {
    if (!isCurrentRead(target.generation, target.epoch)) throw Error('session_scope_unavailable');
    if (sectionFlight.current) throw Error('session_mutation_pending');
    sectionFlight.current = true;
    setSectionPending(true);
    try {
      await saveSidebarLayout(target, {
        method: 'session.sidebar.section.change',
        generation: target.generation,
        expectedStoreId: target.storeId,
        change,
      });
    } finally {
      sectionFlight.current = false;
      setSectionPending(false);
    }
  }

  function manageSidebarSection(
    sectionId: string,
    action: 'rename' | 'read' | 'create' | 'remove',
    trigger: HTMLButtonElement,
  ) {
    const target = sidebarDirectoryTarget();
    const section = directory?.sessionSidebar?.sections.find(({ id }) => id === sectionId);
    if (!target || !section || sectionFlight.current) return;
    if (action === 'rename') {
      setSessionSection({ ...target, kind: 'rename', sectionId, name: section.name, trigger });
    } else if (action === 'create') {
      setSessionSection({ ...target, kind: 'create', trigger });
    } else {
      void report(
        () => changeSidebarSection(target, { kind: action, sectionId }),
        true,
        action === 'read' ? '将分区会话标为已读' : '移除分区',
      );
    }
  }

  function clearOpenedSidebarUnread(sessionId: string) {
    if (
      !directory?.sessionSidebar?.entries.some(
        (entry) => entry.sessionId === sessionId && entry.unread,
      )
    )
      return;
    const target = sidebarSessionTarget(sessionId);
    if (target && !sidebarFlights.current.has(sessionId))
      void report(
        () => changeSidebarSession(target, { kind: 'unread', unread: false }),
        true,
        '更新未读状态',
      );
  }

  function updateSessionSidebar(sessionId: string, change: NativeSessionSidebarChange) {
    const target = sidebarSessionTarget(sessionId);
    if (target && !sidebarFlights.current.has(sessionId))
      void report(() => changeSidebarSession(target, change), true, '更新会话列表');
  }

  function copySidebarSessionMarkdown(sessionId: string) {
    const target = sidebarSessionTarget(sessionId);
    if (!target || sidebarFlights.current.has(sessionId)) return;
    showOperationMessage();
    void runSidebarOperation(target, async () => {
      await bridge.request({
        method: 'session.directory.copyMarkdown',
        generation: target.generation,
        sessionId,
      });
    }).catch((cause) => {
      if (!isCurrentRead(target.generation, target.epoch)) return;
      const code = (cause as { code?: string })?.code ?? (cause as Error)?.message;
      showOperationMessage(
        code === 'session_markdown_history_changed'
          ? '会话内容刚刚变更，剪贴板未更新。请重试。'
          : '暂时无法复制会话，剪贴板未更新。请重试。',
      );
    });
  }

  async function forkSidebarSession(sessionId: string) {
    const target = sidebarSessionTarget(sessionId);
    if (!target || sessionMutationFlight.current || pendingSessionMutationIds.has(sessionId))
      return;
    const page = pageIntent.current;
    const nonce = viewIntent.current;
    sessionMutationFlight.current = true;
    setSessionMutationPending(true);
    showOperationMessage();
    try {
      const facts = await bridge.request({
        method: 'session.directory.observe',
        generation: target.generation,
        sessionId,
      });
      if (!isCurrentRead(target.generation, target.epoch)) return;
      if (
        !facts ||
        !('observationId' in facts) ||
        !('session' in facts) ||
        facts.session.id !== sessionId ||
        facts.session.workspaceId !== target.workspaceId ||
        facts.session.parentSessionId !== null ||
        facts.session.deletedAt !== null
      )
        throw Error('session_scope_mismatch');
      const result = await bridge.request({
        method: 'session.directory.submit',
        generation: target.generation,
        observationId: facts.observationId,
        mutation: { kind: 'fork' },
      });
      if (!isCurrentRead(target.generation, target.epoch)) return;
      if (
        !result ||
        !('submission' in result) ||
        result.kind !== 'session.directory.result' ||
        result.submission.kind !== 'fork' ||
        result.submission.sessionId !== sessionId ||
        result.submission.workspaceId !== target.workspaceId ||
        result.submission.intent.expectedStoreId !== target.storeId
      )
        throw Error('session_result_unavailable');
      const { submission } = result;
      if (submission.phase === 'applied' && submission.newSessionId) {
        await readDirectory().catch(() => {});
        if (page === pageIntent.current && isCurrentRead(target.generation, target.epoch, nonce))
          await report(() => select(submission.newSessionId!), true, '打开新分支');
      } else {
        showSessionMutationResult(submission);
      }
    } catch (cause) {
      if (isCurrentRead(target.generation, target.epoch))
        showOperationMessage(directorySessionError((cause as { code?: string })?.code));
    } finally {
      await refresh().catch(() => {});
      sessionMutationFlight.current = false;
      setSessionMutationPending(false);
    }
  }

  function closeSessionDialog() {
    sessionDialogTarget.current = undefined;
    sessionDialogFeedback.report();
    setSessionDialog(undefined);
  }
  useEffect(() => {
    const target = sessionDialogTarget.current;
    if (
      target &&
      (state?.generation !== target.generation || directory?.storeId !== target.storeId)
    ) {
      sessionDialogTarget.current = undefined;
      setSessionDialog(undefined);
    } else if (target && directory?.unavailable && !sessionMutationFlight.current) {
      sessionDialogTarget.current = { ...target };
      setSessionDialog(
        (dialog) => dialog && { ...dialog, facts: undefined, needsObservation: true },
      );
    }
  }, [state?.generation, directory?.storeId, directory?.unavailable]);

  async function observeDirectorySession(target: DirectorySessionTarget) {
    sessionDialogFeedback.report();
    setSessionDialog(
      (dialog) => dialog && { ...dialog, facts: undefined, needsObservation: false },
    );
    try {
      const facts = await bridge.request({
        method: 'session.directory.observe',
        generation: target.generation,
        sessionId: target.sessionId,
      });
      if (!isCurrentSessionDialog(target)) return;
      if (
        !facts ||
        !('observationId' in facts) ||
        !('session' in facts) ||
        facts.session.id !== target.sessionId ||
        facts.session.workspaceId !== target.workspaceId ||
        facts.session.parentSessionId !== null ||
        facts.session.deletedAt !== null
      )
        throw Error('session_scope_mismatch');
      setSessionDialog((dialog) => dialog && { ...dialog, label: facts.session.title, facts });
    } catch (cause) {
      if (isCurrentSessionDialog(target)) {
        setSessionDialog((dialog) => dialog && { ...dialog, needsObservation: true });
        sessionDialogFeedback.report(
          directorySessionError((cause as { code?: string })?.code ?? (cause as Error)?.message),
        );
      }
    }
  }

  function openSessionDialog(
    sessionId: string,
    kind: DirectorySessionDialog['kind'],
    trigger: HTMLButtonElement,
  ) {
    if (
      sessionDialogTarget.current ||
      sessionMutationFlight.current ||
      pendingSessionMutationIds.has(sessionId) ||
      !directory ||
      directory.unavailable
    )
      return;
    const row = directory.sessions.find((entry) => entry.id === sessionId);
    if (!row || row.parentSessionId !== null || row.deletedAt !== null) return;
    const target = {
      generation: generation.current,
      epoch: readLifecycle.current.epoch,
      storeId: directory.storeId,
      sessionId,
      workspaceId: row.workspaceId,
    };
    sessionDialogTarget.current = target;
    sessionDialogTrigger.current = trigger;
    showOperationMessage();
    sessionDeletionFeedback.report();
    setSessionDialog({ kind, label: row.title });
    void observeDirectorySession(target);
  }

  function showSessionMutationResult(submission: NativeSessionSubmission) {
    if (submission.phase === 'unknown')
      showOperationMessage('会话操作结果待确认。请从项目栏查询结果。');
    else if (submission.phase === 'failed')
      showOperationMessage(directorySessionError(submission.error));
    else if (submission.phase === 'applied' && submission.kind === 'delete')
      sessionDeletionFeedback.report('会话已删除');
  }

  async function submitDirectorySession(title: string) {
    const target = sessionDialogTarget.current;
    if (
      !target ||
      !isCurrentSessionDialog(target) ||
      directory?.storeId !== target.storeId ||
      !sessionDialog?.facts ||
      sessionMutationFlight.current
    )
      return;
    sessionMutationFlight.current = true;
    setSessionMutationPending(true);
    try {
      const result = await bridge.request({
        method: 'session.directory.submit',
        generation: target.generation,
        observationId: sessionDialog.facts.observationId,
        mutation: sessionDialog.kind === 'rename' ? { kind: 'rename', title } : { kind: 'delete' },
      });
      if (!isCurrentSessionDialog(target)) return;
      if (
        !result ||
        !('submission' in result) ||
        result.kind !== 'session.directory.result' ||
        result.submission.kind !== sessionDialog.kind ||
        result.submission.sessionId !== target.sessionId ||
        result.submission.workspaceId !== target.workspaceId ||
        result.submission.intent.expectedStoreId !== target.storeId
      )
        throw Error('session_result_unavailable');
      const { submission } = result;
      if (submission.phase === 'failed') {
        setSessionDialog((dialog) => dialog && { ...dialog, needsObservation: true });
        sessionDialogFeedback.report(directorySessionError(submission.error));
      } else {
        closeSessionDialog();
        showSessionMutationResult(submission);
      }
    } catch (cause) {
      if (!isCurrentSessionDialog(target)) return;
      const code = (cause as { code?: string })?.code ?? (cause as Error)?.message;
      setSessionDialog((dialog) => dialog && { ...dialog, needsObservation: true });
      sessionDialogFeedback.report(directorySessionError(code));
    } finally {
      await refresh().catch(() => {});
      sessionMutationFlight.current = false;
      setSessionMutationPending(false);
    }
  }

  async function lookupDirectorySessionMutation(commandId: string) {
    if (sessionMutationFlight.current) return;
    const current = generation.current,
      epoch = readLifecycle.current.epoch;
    sessionMutationFlight.current = true;
    setSessionMutationPending(true);
    showOperationMessage();
    sessionDeletionFeedback.report();
    try {
      const result = await bridge.request({
        method: 'lookupSessionMutation',
        generation: current,
        commandId,
      });
      if (!isCurrentRead(current, epoch)) return;
      if (
        result &&
        'submission' in result &&
        result.kind === 'session.directory.result' &&
        result.submission.intent.commandId === commandId &&
        result.submission.intent.expectedStoreId === directory?.storeId
      ) {
        showSessionMutationResult(result.submission);
      } else if (
        result &&
        'submission' in result &&
        result.kind === 'session.message.fork.result'
      ) {
        showMessageForkResult(result.submission);
      }
    } catch {
      if (isCurrentRead(current, epoch))
        showOperationMessage('会话操作结果仍未确认，可以稍后查询。');
    } finally {
      await refresh().catch(() => {});
      sessionMutationFlight.current = false;
      setSessionMutationPending(false);
    }
  }
  function requestAddWorkspace() {
    guardPluginNavigation(() => void addWorkspace());
  }
  async function addWorkspace() {
    if (!bridge) return;
    await write(
      async () => {
        const current = generation.current,
          page = pageIntent.current;
        const picked = await bridge.request({
          method: 'workspace.pick',
          generation: current,
        });
        if (
          current !== generation.current ||
          page !== pageIntent.current ||
          !picked ||
          !('kind' in picked) ||
          picked.kind !== 'workspace.picked' ||
          !('workspaceId' in picked)
        )
          return;
        const observedDirectory = await readDirectory().catch(() => undefined);
        if (current !== generation.current || page !== pageIntent.current || !observedDirectory)
          return;
        rememberDraft();
        setPreparing(true);
        setPrimaryUtility(undefined);
        setToolsOpen(false);
        setAgentBrowserOpen(false);
        // Registration has succeeded; optional branch reads must not report that add as failed.
        void chooseWorkspace(picked.workspaceId, observedDirectory).catch(() => {});
      },
      false,
      '添加项目',
    );
  }
  function firstIntent(
    original: NonNullable<typeof firstSubmission>,
  ): Extract<NativeRequest, { method: 'conversation.send' }>['intent'] {
    return {
      kind: 'run.start',
      expectedStoreId: original.creation.expectedStoreId,
      commandId: original.commandId,
      content: original.text,
      ...nativeInputFileIntent(original.files ?? []),
      ...original.choice,
      ...(original.plan?.token
        ? {
            extensionInputs: [
              {
                extensionId: 'builtin.planning',
                definitionVersion: '1',
                input: { mode: 'plan' },
              },
            ],
          }
        : {}),
    };
  }
  async function acceptFirstResult(
    value: NativeConversationResult,
    original: NonNullable<typeof firstSubmission>,
    current: number,
    page: number | undefined,
    sendingReceipt = false,
  ) {
    const previous = firstRef.current;
    if (
      current !== generation.current ||
      previous?.commandId !== original.commandId ||
      value.commandId !== original.commandId ||
      (value.phase === 'sending' && previous.result && !original.worktree)
    )
      return;
    if (original.worktree && previous.result) {
      const prior = previous.result;
      const advance =
        worktreeProgress(value.worktree?.status) - worktreeProgress(prior.worktree?.status);
      if (
        advance < 0 ||
        (prior.phase === 'failed' && value.phase !== 'failed') ||
        (prior.phase === 'accepted' && value.phase === 'sending') ||
        (prior.input?.command?.status === 'applied' &&
          value.input?.command?.status !== 'applied') ||
        (prior.phase === value.phase &&
          prior.stage === value.stage &&
          prior.worktree?.status === value.worktree?.status &&
          prior.worktree?.branch === value.worktree?.branch &&
          prior.worktree?.continuation?.commandId === value.worktree?.continuation?.commandId &&
          prior.worktree?.continuation?.switched === value.worktree?.continuation?.switched &&
          prior.creation?.phase === value.creation?.phase &&
          prior.input?.phase === value.input?.phase &&
          prior.input?.command?.status === value.input?.command?.status &&
          prior.code === value.code)
      )
        return;
    }
    const worktreeCreation =
      !!original.worktree && worktreeConversationCreated(value, original.creation);
    if (
      worktreeCreation &&
      original.preparationScope === preparationTextScope &&
      preparationDrafts.current.get(preparationTextScope) === original.draft
    ) {
      preparationDrafts.current.delete(preparationTextScope);
      dirtyDrafts.current.delete(preparationTextScope);
    }
    const nextSubmission = {
      ...previous,
      result: value,
      worktreeSessionCreated: previous.worktreeSessionCreated || worktreeCreation,
    };
    firstRef.current = nextSubmission;
    setFirstSubmission(nextSubmission);
    const provisional =
      !!original.worktree || value.creation?.input.firstInputCommandId === original.commandId;
    const published = firstConversationPublished(value);
    if (original.plan) {
      const { scope, token } = original.plan;
      const target = imageScope(original.creation.expectedStoreId, original.creation.sessionId);
      const remaining = planModes.current.get(scope);
      // A newer marker follows the still-owned preparation draft into its new Session.
      const ownsPreparation =
        firstOpenPage.current === pageIntent.current &&
        original.preparationScope === newDraftOwner.current &&
        preparationWorkspaceId(original.creation.workspaceId) === newWorkspace;
      if (
        scope !== target &&
        value.creation?.phase === 'created' &&
        (worktreeCreation || published) &&
        remaining &&
        (remaining === token || ownsPreparation)
      ) {
        if (!planModes.current.has(target))
          changeSessionPlanMode(
            original.creation.expectedStoreId,
            original.creation.sessionId,
            true,
          );
        changePlanMode(scope, false);
      }
    }
    if (original.worktree && (published || value.phase === 'failed'))
      settleWorktreeDraft(
        imageScope(original.creation.expectedStoreId, original.creation.sessionId),
        original.creation.sessionId,
        original.commandId,
        value.phase === 'accepted',
      );
    if (value.creation?.phase === 'created' && (worktreeCreation || published))
      markFirstCreation(original.commandId);
    if (sendingReceipt && (value.phase === 'failed' || value.phase === 'unknown'))
      setSending(false);
    if (
      value.phase === 'unknown' &&
      previous.result?.phase === 'unknown' &&
      value.creation?.phase === previous.result.creation?.phase &&
      value.creation?.input.sessionId === previous.result.creation?.input.sessionId
    )
      return;
    // Directory observation is recoverable independently of the known receipt.
    // Do not turn an acknowledged submission back into unknown or stop handoff.
    if (value.phase !== 'sending' || (worktreeCreation && !previous.result?.creation))
      void readDirectory().catch(() => {});
    if (value.creation?.phase === 'created' && published) {
      if (original.preparationScope && original.savedPreparationRevision !== undefined) {
        const saved = noteDraftStates.current.get(original.preparationScope);
        if (saved) saved.consumedCommand = original.commandId;
        if (preparationDrafts.current.get(original.preparationScope) === original.draft)
          preparationDrafts.current.set(original.preparationScope, { content: '' });
      }
      const sessionId = value.creation.input.sessionId;
      if (value.phase === 'accepted')
        imageDrafts.accepted(
          original.worktree
            ? imageScope(original.creation.expectedStoreId, sessionId)
            : (original.imageScope ?? ''),
          original.attachmentRevision,
          [...(original.imageIds ?? []), ...(original.files?.map((file) => file.id) ?? [])],
        );
      else if (original.imageScope && value.phase === 'failed')
        await imageDrafts.move(
          original.imageScope,
          imageScope(value.creation.input.expectedStoreId, sessionId),
        );
      if (!original.worktree || original.choice.modelId)
        modelChoices.current.set(
          JSON.stringify([
            value.creation.input.expectedStoreId,
            value.creation.input.workspaceId,
            sessionId,
          ]),
          original.choice,
        );
      const key = imageScope(value.creation.input.expectedStoreId, sessionId);
      const cachedDraft = draftCache.current.get(key);
      const cleared = firstClearedDraft.current;
      if (
        cachedDraft &&
        (cachedDraft === original.draft ||
          (cleared?.commandId === original.commandId && cachedDraft === cleared.draft))
      ) {
        const clear = value.phase === 'sending' || value.phase === 'accepted';
        const next = clear
          ? cachedDraft === original.draft
            ? { content: '' }
            : cachedDraft
          : original.draft;
        firstClearedDraft.current = clear
          ? { commandId: original.commandId, draft: next }
          : undefined;
        if (next !== cachedDraft) {
          draftCache.current.set(key, next);
          if (original.worktree && clear) {
            dirtyDrafts.current.delete(key);
            if (newDraftOwner.current === key && selected.current === sessionId)
              setNewDraft(next.content);
          }
          if (draftOwner.current === key && selected.current === sessionId) setDraft(next.content);
        }
      }
      if (
        (page === pageIntent.current || firstOpenPage.current === pageIntent.current) &&
        selected.current !== sessionId
      ) {
        // The selection records its own read recovery. Its failure cannot
        // invalidate the already acknowledged first-submission receipt. Later
        // receipt lookups leave that activation and its read retries in place.
        await select(sessionId, false).catch(() => {});
      } else if (
        original.worktree &&
        firstOpenPage.current === pageIntent.current &&
        selected.current === sessionId &&
        !selectionRead.current
      ) {
        // A same-session retry can advance the selected draft revision while
        // its original view stays open. Refresh the draft owner before retiring
        // the preparation copy, preserving the current conversation reading.
        await readSelection(sessionId, current, viewIntent.current, readLifecycle.current.epoch, {
          preserveHistory: true,
        }).catch(() => {});
      }
    } else {
      const restorePreparation =
        value.phase === 'failed' || worktreePreparationEnded(value.worktree?.status);
      if (provisional && restorePreparation && original.preparationScope) {
        const draft = noteDraftStates.current.get(original.preparationScope);
        if (draft?.consumedCommand === original.commandId) draft.consumedCommand = undefined;
      }
      if (
        (provisional ? restorePreparation : value.phase !== 'accepted') &&
        newDraftRevision.current === original.preparationRevision &&
        (!original.worktree ||
          (firstOpenPage.current === pageIntent.current &&
            original.preparationScope === newDraftOwner.current &&
            original.creation.workspaceId === newWorkspace))
      )
        setNewDraft((draft) => draft || original.draft.content);
    }
  }
  function firstConversationPublished(result: NativeConversationResult) {
    if (result.worktree)
      return (
        result.worktree.continuation?.switched ||
        (result.worktree.status === 'created' &&
          (result.input?.command?.status === 'applied' || result.input?.phase === 'rejected'))
      );
    return (
      result.creation?.input.firstInputCommandId !== result.commandId ||
      result.input?.command?.status === 'applied'
    );
  }
  async function cancelWorktree(commandId: string, continueInWorkspace?: true) {
    const original = firstRef.current;
    if (
      !bridge ||
      !original?.worktree ||
      original.commandId !== commandId ||
      worktreeCancelRequests.current.has(commandId)
    )
      return;
    const current = generation.current;
    const page = firstOpenPage.current;
    const button = document.activeElement;
    if (button?.matches('.worktree-preparation-actions button'))
      worktreeStopFocus.current = { commandId, page, button };
    worktreeCancelRequests.current.add(commandId);
    setWorktreeCancelCommands(new Set(worktreeCancelRequests.current));
    try {
      const result = await bridge.request({
        method: 'conversation.cancel',
        generation: current,
        commandId,
        ...(continueInWorkspace && { continueInWorkspace }),
      });
      if (result && 'kind' in result && result.kind === 'conversation' && 'stage' in result)
        await acceptFirstResult(result, original, current, page);
    } catch (cause) {
      const code = cause instanceof ClientError ? cause.code : (cause as Error)?.message;
      if (
        current === generation.current &&
        page === pageIntent.current &&
        (code === 'caller_storage_unavailable' || code === 'draft_storage_unavailable')
      )
        showOperationMessage(
          continueInWorkspace ? '无法保存切换请求，请重试。' : '无法保存停止请求，请重试。',
        );
    } finally {
      if (current === generation.current) void refresh().catch(() => {});
      worktreeCancelRequests.current.delete(commandId);
      setWorktreeCancelCommands(new Set(worktreeCancelRequests.current));
    }
  }
  function markFirstCreation(commandId: string) {
    setFirstSendProgress((progress) =>
      progress?.commandId === commandId && !progress.created
        ? { ...progress, created: true }
        : progress,
    );
  }
  function isPendingFirstDraft(key: string) {
    // Main still owns the submitted draft until the input receipt. The empty editor is temporary.
    if (isSubmittedWorktreeDraft(key)) return true;
    const first = firstRef.current;
    if (!first || key !== imageScope(first.creation.expectedStoreId, first.creation.sessionId))
      return false;
    const cached = draftCache.current.get(key);
    if (
      first.worktree &&
      first.result?.phase !== 'failed' &&
      !worktreePreparationEnded(first.result?.worktree?.status) &&
      cached === first.draft
    )
      return true;
    const cleared = firstClearedDraft.current;
    return (
      first.result?.phase === 'sending' &&
      cleared?.commandId === first.commandId &&
      cached === cleared.draft
    );
  }
  function sendFirst(continueFromWorktreeFailure?: string) {
    const { images, files } = visibleComposerAttachments(newImageScope);
    const draft = preparationDraftStore.current.get(newTextScope) ?? { content: newDraft };
    const plan = planModes.current.get(newImageScope);
    if (
      writing.current ||
      !bridge ||
      !directory ||
      (continueFromWorktreeFailure !== undefined &&
        continueFromWorktreeFailure !== worktreeRetryCommand) ||
      !preparationReadsReady ||
      state?.callerUnavailable ||
      !preparationWorkspaceRegistered ||
      newDraftReady !== newTextScope ||
      (boundWorktreeDraft && !loadedPlanModes.current.has(newImageScope)) ||
      !newModelReady.ready ||
      !newModelReady.choice?.modelId ||
      (!draft.content.trim() && !images.length && !files.length) ||
      images.some((image) => image.loading || image.error) ||
      files.some((file) => file.error) ||
      preparationAttachmentsBlocked ||
      (!continueFromWorktreeFailure && worktreeSendBlocked) ||
      firstWorktreePending ||
      (!firstSubmission?.worktree && firstSubmission?.result?.phase === 'unknown') ||
      firstInputAwaitingApplication
    )
      return;
    const current = generation.current,
      page = pageIntent.current;
    const preparationContext = contextIntent.current;
    firstOpenPage.current = page;
    const prior = firstRef.current;
    const retry =
      newWorktree &&
      firstWorktreeOwnsPreparation &&
      (prior?.result?.worktree?.status === 'cancelled' ||
        prior?.result?.worktree?.status === 'failed');
    const sessionId = crypto.randomUUID();
    if (
      projectless &&
      projectlessCreation.current &&
      prior?.creation.commandId === projectlessCreation.current.commandId &&
      prior.result?.creation?.phase === 'rejected'
    )
      projectlessCreation.current = {
        ...projectlessCreation.current,
        commandId: crypto.randomUUID(),
      };
    if (projectless && projectlessCreation.current?.expectedStoreId !== directory.storeId)
      projectlessCreation.current = {
        expectedStoreId: directory.storeId,
        workspaceId: sharedProjectlessWorkspaceId,
        commandId: crypto.randomUUID(),
        sessionId,
        title: '',
      };
    const original: NonNullable<typeof firstSubmission> & {
      imageScope: string;
      preparationScope: string;
    } = {
      creation: (projectless
        ? projectlessCreation.current
        : retry
          ? prior.creation
          : undefined) ?? {
        expectedStoreId: directory.storeId,
        workspaceId: newWorkspace,
        commandId: crypto.randomUUID(),
        sessionId,
        title: '',
      },
      commandId: crypto.randomUUID(),
      text: promptTextForSend(draft.content),
      draft,
      preparationRevision: newDraftRevision.current,
      imageScope: newImageScope,
      preparationScope: newTextScope,
      attachmentRevision: undefined as number | undefined,
      imageIds: images.map((image) => image.id),
      images: images.map(({ name }) => ({ name })),
      files,
      choice: newModelReady.choice ?? newChoice,
      plan: { scope: newImageScope, token: plan },
      permissionMode: preparedPermission,
      worktree: newWorktree
        ? continueFromWorktreeFailure
          ? {}
          : { branch: targetWorktreeBranch }
        : undefined,
      continueFromWorktreeFailure,
      worktreeSessionCreated: retry && prior.worktreeSessionCreated,
    };
    // Local preparation has not dispatched an input. Keep this same editable
    // draft visible until its exact snapshot can become a submitted intent.
    if (!retry) {
      firstRef.current = undefined;
      setFirstSubmission(undefined);
    }
    void writeInput(async () => {
      setFirstSendProgress({
        commandId: original.commandId,
        generation: current,
        creation: original.worktree ? undefined : original.creation,
        text: original.worktree ? undefined : original.text,
      });
      let dispatched = false;
      try {
        if (draftReferenceKeys(original.draft.content).length) {
          const normalized = await validateDraftReferences(
            original.draft.content,
            projectless ? undefined : original.creation.workspaceId,
            'new-conversation',
          );
          if (
            generation.current !== current ||
            pageIntent.current !== page ||
            contextIntent.current !== preparationContext
          )
            throw Error('native_selection_changed');
          if (preparationDraftStore.current.get(original.preparationScope) !== original.draft)
            throw Error('draft_changed_before_send');
          if (normalized !== original.draft.content) {
            changeNewDraft(normalized);
            if (!normalized.trim() && !original.imageIds?.length && !original.files?.length) return;
            original.draft = preparationDrafts.current.get(original.preparationScope)!;
            original.preparationRevision = newDraftRevision.current;
            original.text = promptTextForSend(original.draft.content);
          }
        }
        await saveBrowserDraft(
          original.preparationScope,
          newDraftSessionId,
          {
            content: original.draft.content,
            browserAnnotations: [],
            annotationImageOffset: 0,
            outputFiles: [],
          },
          projectless ? undefined : original.creation.workspaceId,
        );
        const savedDraft = noteDraftStates.current.get(original.preparationScope)!;
        const savedDraftId = savedDraft.id;
        original.savedPreparationRevision = savedDraft.revision;
        original.attachmentRevision = await imageDrafts.flush(original.imageScope);
        if (
          generation.current !== current ||
          pageIntent.current !== page ||
          contextIntent.current !== preparationContext
        )
          throw Error('native_selection_changed');
        if (preparationDraftStore.current.get(original.preparationScope) !== original.draft)
          throw Error('draft_changed_before_send');
        // Publish the delivery and clear the composer only at the actual dispatch
        // boundary. Later edits now belong to the first Session, as before.
        setReopenWorktree(undefined);
        firstRef.current = original;
        latestInputCommands.current.set(
          imageScope(original.creation.expectedStoreId, original.creation.sessionId),
          original.commandId,
        );
        setFirstSubmission(original);
        const sessionKey = imageScope(
          original.creation.expectedStoreId,
          original.creation.sessionId,
        );
        draftCache.current.set(sessionKey, original.draft);
        setNewDraft('');
        // Only an exact committed source revision may be consumed by this first send.
        const owner = noteDraftStates.current.get(original.preparationScope);
        if (owner?.id === savedDraftId && owner.revision === original.savedPreparationRevision)
          owner.consumedCommand = original.commandId;
        if (boundWorktreeDraft)
          submittedWorktreeDrafts.current.set(sessionKey, {
            commandId: original.commandId,
            id: savedDraftId,
            revision: original.savedPreparationRevision,
            draft: original.draft,
          });
        dispatched = true;
        const value = await bridge.request({
          method: 'conversation.send',
          preparationRevision: original.savedPreparationRevision,
          attachmentRevision: original.attachmentRevision,
          generation: current,
          creation: original.creation,
          intent: firstIntent(original),
          ...(original.draft.content.length > original.text.length
            ? {
                draftLineEndings: original.draft.content.slice(original.text.length),
              }
            : {}),
          imageIds: original.imageIds,
          fileIds: original.files?.filter((file) => file.prepared).map((file) => file.id),
          permissionMode: original.permissionMode,
          ...(continueFromWorktreeFailure && { continueFromWorktreeFailure }),
          ...(original.worktree
            ? {
                worktree: original.worktree,
                ...(boundWorktreeDraft
                  ? { attachmentSessionId: boundWorktreeDraft.sessionId }
                  : {}),
              }
            : { targetBranch }),
        });
        if (!value || !('kind' in value) || value.kind !== 'conversation' || !('stage' in value))
          throw Error('conversation_response_unknown');
        await acceptFirstResult(value, original, current, page, true);
      } catch (cause) {
        // No command exists when the local durable draft barrier failed. Do not query or label it unknown.
        if (!dispatched) {
          // An explicit send that never left the local draft barrier still needs
          // immediate failure feedback, not a later autosave warning or lookup.
          if (noteDraftStates.current.get(original.preparationScope)?.uncertain)
            reportDraftPersistenceError(
              original.preparationScope,
              '',
              quitFeedback.current.epoch,
              false,
            );
          const code = (cause as { code?: string })?.code ?? (cause as Error)?.message;
          if (code !== 'native_selection_changed')
            setFirstPreflightError({
              generation: current,
              page,
              scope: original.preparationScope,
              message: nativeInputErrorText('failed', code),
            });
          return;
        }
        const code = (cause as { code?: string })?.code ?? (cause as Error)?.message;
        const progress =
          firstRef.current?.commandId === original.commandId ? firstRef.current.result : undefined;
        const value: NativeConversationResult = {
          kind: 'conversation',
          commandId: original.commandId,
          phase:
            [
              'invalid_native_request',
              'native_request_too_large',
              'native_sender_denied',
              'conversation_submission_pending',
              'conversation_original_unresolved',
            ].includes(code) ||
            (original.worktree &&
              [
                'draft_revision_conflict',
                'caller_storage_unavailable',
                'draft_storage_unavailable',
                'conversation_worktree_unavailable',
              ].includes(code))
              ? 'failed'
              : 'unknown',
          stage: progress?.stage ?? 'create',
          creation: progress?.creation,
          worktree: progress?.worktree,
          code:
            original.worktree ||
            code === 'native_request_too_large' ||
            code === 'conversation_submission_pending'
              ? code
              : 'conversation_response_unknown',
        };
        if (firstRef.current?.commandId === original.commandId) {
          await acceptFirstResult(value, original, current, page, true);
        }
      } finally {
        setFirstSendProgress(undefined);
      }
    }, false);
  }
  function saveBrowserDraft(
    key: string,
    sessionId: string,
    document: BrowserDraftDocument,
    workspaceId?: string,
    stillCurrent: () => boolean = () => true,
  ): Promise<void> {
    const serialized = JSON.stringify(document),
      currentGeneration = generation.current,
      owner = noteDraftStates.current.get(key),
      snapshot =
        sessionId === 'new-conversation'
          ? preparationDrafts.current.get(key)
          : draftCache.current.get(key);
    const ownsSnapshot = () =>
      stillCurrent() &&
      (sessionId === 'new-conversation'
        ? preparationDrafts.current.get(key)
        : draftCache.current.get(key)) === snapshot;
    const task = async () => {
      if (
        !bridge ||
        generation.current !== currentGeneration ||
        noteDraftStates.current.get(key) !== owner
      )
        throw Error('native_selection_changed');
      if (!ownsSnapshot()) return;
      const saved = owner;
      if (!saved || saved.uncertain) throw Error('browser_draft_save_unconfirmed');
      if (saved.signature === serialized) {
        if (snapshot?.content === document.content) dirtyDrafts.current.delete(key);
        return;
      }
      const readDraft = async () => {
        const observed = await bridge.request({
          method: 'draft.read',
          generation: currentGeneration,
          sessionId,
          ...(workspaceId ? { workspaceId } : {}),
        });
        if (generation.current !== currentGeneration || noteDraftStates.current.get(key) !== saved)
          throw Error('native_selection_changed');
        if (
          !observed ||
          !('revision' in observed) ||
          !('content' in observed) ||
          observed.id !== saved.id ||
          observed.workspaceId !== saved.workspaceId ||
          (sessionId === 'new-conversation'
            ? JSON.stringify([observed.storeId, 'new-conversation'])
            : imageScope(observed.storeId, observed.rootSessionId)) !== key
        )
          throw Error('browser_draft_save_unconfirmed');
        return observed;
      };
      const reconcile = async (knownDraft?: Awaited<ReturnType<typeof readDraft>>) => {
        // After a cold open, Main may consume the exact saved revision before its
        // receipt reaches this renderer. The matching draft read proves that transition.
        const commandId = saved.consumedCommand ?? knownDraft?.consumedFrom?.commandId;
        if (!commandId) return false;
        const observed = knownDraft ?? (await readDraft());
        if (
          observed.revision !== saved.revision &&
          (observed.content !== '' ||
            observed.browserAnnotations?.length ||
            observed.outputFiles?.length)
        )
          throw Error('browser_draft_save_unconfirmed');
        const previous = saved.revision;
        const revision = reconciledNoteRevision(previous, commandId, observed);
        if (revision === previous) return false;
        // The exact committed clear updates the durable baseline even if this
        // write has been superseded. A later edit may retype the consumed text.
        saved.revision = revision;
        saved.signature = JSON.stringify({
          content: observed.content,
          browserAnnotations: observed.browserAnnotations ?? [],
          annotationImageOffset: observed.annotationImageOffset ?? 0,
          outputFiles: observed.outputFiles ?? [],
        });
        return true;
      };
      await reconcile();
      if (!ownsSnapshot()) return;
      let expectedRevision = saved.revision;
      const write = () =>
        bridge.request({
          method: 'draft.write',
          generation: currentGeneration,
          sessionId,
          ...(workspaceId ? { workspaceId } : {}),
          revision: expectedRevision,
          ...document,
          browserAnnotations: document.browserAnnotations ?? [],
        });
      let result: NativeResult;
      try {
        try {
          result = await write();
        } catch (cause) {
          const code = (cause as { code?: string })?.code ?? (cause as Error)?.message;
          if (code === 'native_selection_changed' && selected.current === sessionId) {
            // Main rejected before touching the draft during a view refresh.
            await refresh().catch(() => {});
            if (
              selected.current !== sessionId ||
              generation.current !== currentGeneration ||
              noteDraftStates.current.get(key) !== saved
            )
              throw cause;
            if (!ownsSnapshot()) return;
            result = await write();
          } else {
            if (code !== 'draft_revision_conflict') throw cause;
            const observed = await readDraft();
            const observedDocument = JSON.stringify({
              content: observed.content,
              browserAnnotations: observed.browserAnnotations ?? [],
              annotationImageOffset: observed.annotationImageOffset ?? 0,
              outputFiles: observed.outputFiles ?? [],
            });
            if (observed.revision === expectedRevision + 1 && observedDocument === serialized) {
              result = observed;
            } else {
              // Only an acknowledged input may advance a changed draft baseline.
              const advanced = await reconcile(observed);
              if (!ownsSnapshot()) return;
              if (!advanced) throw cause;
              expectedRevision = saved.revision;
              result = await write();
            }
          }
        }
      } catch (cause) {
        const code = (cause as { code?: string })?.code ?? (cause as Error)?.message;
        if (code !== 'native_selection_changed') saved.uncertain = true;
        throw cause;
      }
      if (
        !result ||
        !('revision' in result) ||
        !('content' in result) ||
        result.revision !== expectedRevision + 1 ||
        result.id !== saved.id ||
        result.workspaceId !== saved.workspaceId ||
        result.content !== document.content
      ) {
        saved.uncertain = true;
        throw Error('browser_draft_save_unconfirmed');
      }
      saved.consumedCommand = undefined;
      saved.revision = result.revision;
      saved.managed = true;
      saved.savedContent = result.content;
      saved.signature = serialized;
      if (ownsSnapshot() && snapshot?.content === document.content) dirtyDrafts.current.delete(key);
      if (generation.current === currentGeneration && selected.current === sessionId)
        draftRevision.current = result.revision;
    };
    const pendingSave = noteSaveQueue.current.then(task, task).catch((error) => {
      dirtyDrafts.current.add(key);
      throw error;
    });
    const queued = pendingSave.catch(() => {});
    noteSaveQueue.current = queued;
    void queued.then(() => {
      if (noteSaveQueue.current === queued) noteSaveQueue.current = idleDraftQueue;
    });
    return pendingSave;
  }
  const persistNoteDraft = useRef<(notify?: boolean) => Promise<void>>(() => Promise.resolve());
  persistNoteDraft.current = (notify = true) => {
    if (!selection || !bridge || selection.session.parentSessionId) return noteSaveQueue.current;
    const key = imageScope(selection.storeId, selection.session.id);
    const feedbackEpoch = quitFeedback.current.epoch;
    if (
      selected.current !== selection.session.id ||
      draftOwner.current !== key ||
      isPendingFirstDraft(key) ||
      browserNotes.blocked(key) ||
      (!(draftCache.current.get(key)?.content ?? draft) &&
        !dirtyDrafts.current.has(key) &&
        !browserNotes.get(key).length &&
        !imageDrafts.files(key).some((file) => file.output) &&
        !noteDraftStates.current.get(key)?.managed)
    )
      return noteSaveQueue.current;
    try {
      const document = {
        content: draftCache.current.get(key)?.content ?? draft,
        browserAnnotations: browserNotes.document(key),
        annotationImageOffset: imageDrafts.get(key).length,
        outputFiles: imageDrafts.files(key).flatMap((file) => (file.output ? [file.output] : [])),
      };
      return saveBrowserDraft(
        key,
        selection.session.id,
        document,
        undefined,
        () => !isPendingFirstDraft(key),
      ).then(
        () => clearDraftPersistenceError(key),
        (error) => {
          const code = (error as { code?: string })?.code ?? (error as Error)?.message;
          if (code !== 'native_selection_changed')
            reportDraftPersistenceError(
              key,
              '草稿尚未确认保存。内容仍保留在窗口中，请重新打开原会话核对。',
              feedbackEpoch,
              notify,
            );
          throw error;
        },
      );
    } catch (error) {
      // Snapshot preparation has not completed; quit/send must not claim it is durable.
      return Promise.reject(error);
    }
  };
  const noteSaveSignal = selection
    ? JSON.stringify([
        imageScope(selection.storeId, selection.session.id),
        selection.viewLoading,
        state?.backgroundUnavailable,
        noteRevision,
        draft,
        imageDrafts.get(imageScope(selection.storeId, selection.session.id)).length,
        imageDrafts
          .files(imageScope(selection.storeId, selection.session.id))
          .flatMap((file) => (file.output ? [file.output] : [])),
      ])
    : '';
  const noteSaveTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const scheduleNoteSave = useCallback(() => {
    clearTimeout(noteSaveTimer.current);
    noteSaveTimer.current = setTimeout(() => void persistNoteDraft.current().catch(() => {}), 500);
  }, []);
  useEffect(() => {
    if (!noteSaveSignal) return;
    scheduleNoteSave();
    return () => clearTimeout(noteSaveTimer.current);
  }, [noteSaveSignal, scheduleNoteSave]);
  const persistPreparationDraft = useRef<(notify?: boolean) => Promise<void>>(() =>
    Promise.resolve(),
  );
  persistPreparationDraft.current = (notify = true) => {
    const feedbackEpoch = quitFeedback.current.epoch;
    const content = preparationDraftStore.current.get(newTextScope)?.content;
    if (
      !preparing ||
      !bridge ||
      newDraftOwner.current !== newTextScope ||
      content === undefined ||
      isPendingFirstDraft(newTextScope)
    )
      return noteSaveQueue.current;
    const saved = noteDraftStates.current.get(newTextScope);
    if (!dirtyDrafts.current.has(newTextScope) && !saved?.uncertain) return noteSaveQueue.current;
    if (!preparationReadsReady || newDraftReady !== newTextScope || !saved)
      return Promise.reject(Error('draft_not_loaded'));
    return saveBrowserDraft(
      newTextScope,
      newDraftSessionId,
      {
        content,
        browserAnnotations: [],
        annotationImageOffset: 0,
        outputFiles: [],
      },
      newWorkspace,
      () => !isPendingFirstDraft(newTextScope),
    ).then(
      () => clearDraftPersistenceError(newTextScope),
      (error) => {
        reportDraftPersistenceError(
          newTextScope,
          '新对话草稿尚未确认保存。内容仍保留在窗口中，请重新打开新对话核对。',
          feedbackEpoch,
          notify,
        );
        throw error;
      },
    );
  };
  // A fresh preparation has a Store-private draft. A confirmed worktree Session owns its draft.
  // biome-ignore lint/correctness/useExhaustiveDependencies: The explicit same-page retry starts a new read even when the owner is unchanged.
  useEffect(() => {
    if (!preparing || !bridge || !directory?.storeId || !state?.generation) return;
    if (!preparationDraftReadable) {
      setNewDraftReady('');
      return;
    }
    let active = true;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let releaseRetry: (() => void) | undefined;
    const key = newTextScope,
      storeId = directory.storeId,
      current = state.generation,
      feedbackEpoch = quitFeedback.current.epoch;
    const submitted = boundWorktreeDraft && submittedWorktreeDrafts.current.get(key);
    newDraftOwner.current = key;
    setNewDraft(preparationDraftStore.current.get(key)?.content ?? '');
    setNewDraftReady('');
    const ownsRead = () =>
      active && generation.current === current && newDraftOwner.current === key;
    void (async () => {
      await noteSaveQueue.current;
      let saved: NativeResult = null;
      for (const delay of [100, 250, 500, 0]) {
        if (!ownsRead()) return;
        try {
          saved = await nativeReadDeadline(
            bridge.request({
              method: 'draft.read',
              generation: current,
              sessionId: newDraftSessionId,
            }),
          );
          break;
        } catch (error) {
          if (!ownsRead()) return;
          const code = (error as { code?: string })?.code ?? (error as Error)?.message;
          if (
            !delay ||
            ![
              'draft_association_unavailable',
              'directory_observation_changed',
              'native_generation_changed',
            ].includes(code ?? '')
          )
            throw error;
          await new Promise<void>((resolve) => {
            releaseRetry = resolve;
            retryTimer = setTimeout(resolve, delay);
          });
          if (!ownsRead()) return;
          if (
            code === 'draft_association_unavailable' ||
            code === 'directory_observation_changed'
          ) {
            // A retained directory is display-only while Main is replacing its
            // workspace observation. Refresh the same Store before retrying.
            const observed = await nativeReadDeadline(
              bridge.request({ method: 'directory', generation: current }),
            ).catch(() => undefined);
            if (!ownsRead()) return;
            if (observed && 'workspaces' in observed && observed.storeId !== storeId) return;
          }
        }
      }
      if (!ownsRead()) return;
      if (
        !saved ||
        !('content' in saved) ||
        !('revision' in saved) ||
        saved.storeId !== storeId ||
        saved.rootSessionId !== newDraftSessionId ||
        saved.workspaceId !== (boundWorktreeDraft?.workspaceId ?? 'new-conversation') ||
        typeof saved.id !== 'string' ||
        !saved.id ||
        typeof saved.content !== 'string' ||
        saved.browserAnnotations?.length ||
        saved.outputFiles?.length ||
        (saved.annotationImageOffset ?? 0) !== 0 ||
        !Number.isSafeInteger(saved.revision) ||
        saved.revision < 0
      )
        throw Error('draft_not_loaded');
      const submittedRevision =
        submitted && saved.id === submitted.id && saved.revision === submitted.revision;
      // A read begun before admission can still return the submitted revision.
      if (submittedRevision && submitted.accepted) return;
      const owner = {
        id: saved.id,
        workspaceId: saved.workspaceId,
        revision: saved.revision,
        managed: !!saved.content,
        consumedCommand: submittedRevision ? submitted.commandId : undefined,
        signature: JSON.stringify({
          content: saved.content,
          browserAnnotations: [],
          annotationImageOffset: 0,
          outputFiles: [],
        }),
      };
      const local = preparationDraftStore.current.get(key);
      if (local && dirtyDrafts.current.has(key)) {
        const prior = preparationBaselines.current.get(key);
        if (
          prior?.id !== owner.id ||
          (local.content !== saved.content &&
            (prior.revision !== owner.revision || prior.signature !== owner.signature))
        ) {
          // Never silently rebase an unsaved edit over a different durable revision.
          // Revoke direct save/first-send paths too; keep both copies intact.
          noteDraftStates.current.delete(key);
          reportDraftPersistenceError(
            key,
            '已保存的新对话草稿与本窗口的修改冲突，未覆盖任何内容。请先复制本窗口的文字，再核对已保存的版本。',
            feedbackEpoch,
          );
          return;
        }
        if (local.content === saved.content) dirtyDrafts.current.delete(key);
      } else if (local?.content !== saved.content)
        preparationDraftStore.current.set(key, { content: saved.content });
      preparationBaselines.current.set(key, owner);
      noteDraftStates.current.set(key, owner);
      if (boundWorktreeDraft) rememberRestoredWorktreeDraft(key, saved);
      setNewDraft(preparationDraftStore.current.get(key)!.content);
      setNewDraftReady(key);
      clearDraftPersistenceError(key);
    })().catch(() => {
      if (ownsRead())
        reportDraftPersistenceError(
          key,
          '新对话草稿尚未确认读取。请保留当前窗口，重新打开新对话核对。',
          feedbackEpoch,
        );
    });
    return () => {
      active = false;
      clearTimeout(retryTimer);
      releaseRetry?.();
    };
  }, [
    bridge,
    preparing,
    preparationDraftReadable,
    newDraftReadAttempt,
    directory?.storeId,
    state?.generation,
    newTextScope,
    clearDraftPersistenceError,
    reportDraftPersistenceError,
  ]);
  // The trial is scoped to this exact preparation visit and adopts only an observed empty draft.
  // biome-ignore lint/correctness/useExhaustiveDependencies: The listed ownership/readiness changes drive the one-shot handoff.
  useEffect(() => {
    const trial = pluginTrial.current;
    if (!trial) return;
    if (
      trial.page !== pageIntent.current ||
      trial.storeId !== directory?.storeId ||
      trial.generation !== state?.generation ||
      !preparing ||
      utilityView
    ) {
      pluginTrial.current = undefined;
      return;
    }
    if (!preparationReadsReady || newDraftReady !== newTextScope || preparationAttachmentsBlocked)
      return;
    pluginTrial.current = undefined;
    if (
      pending ||
      sending ||
      firstInputAwaitingApplication ||
      firstRef.current?.result?.phase === 'unknown'
    )
      return;
    if (preparationDrafts.current.get(newTextScope)?.content !== '') return;
    if (imageDrafts.get(newImageScope).length || imageDrafts.files(newImageScope).length) return;
    changeNewDraft(trial.text);
  }, [
    pluginTrialRevision,
    preparing,
    utilityView,
    directory?.storeId,
    state?.generation,
    preparationReadsReady,
    newDraftReady,
    newTextScope,
    newImageScope,
    preparationAttachmentsBlocked,
  ]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: Each edit restarts the debounce; the callback reads the latest synchronous snapshot.
  useEffect(() => {
    if (!preparing || newDraftReady !== newTextScope) return;
    const timer = setTimeout(() => void persistPreparationDraft.current().catch(() => {}), 500);
    return () => clearTimeout(timer);
  }, [preparing, newDraft, newTextScope, newDraftReady]);
  const flushDrafts = useRef<() => Promise<void>>(() => Promise.resolve());
  flushDrafts.current = async () => {
    await persistPreparationDraft.current(false);
    await persistNoteDraft.current(false);
    await imageDrafts.flushForQuit();
    // Existing asynchronous handoffs may have delivered a newer draft while
    // attachment preparation settled. Confirm the latest owner snapshot too.
    await persistPreparationDraft.current(false);
    await persistNoteDraft.current(false);
    await noteSaveQueue.current;
    if (
      dirtyDrafts.current.size ||
      [...noteDraftStates.current.values()].some((saved) => saved.uncertain)
    )
      throw Error('draft_save_unconfirmed');
  };
  useEffect(
    () =>
      bridge?.registerDraftFlush?.(
        () => flushDrafts.current(),
        (active) => onDraftFlushState.current(active),
      ),
    [bridge],
  );
  async function compactCurrentSession(draftKey: string) {
    if (!bridge || !state || !selection || selected.current !== selection.session.id) return;
    if (compressionRequest.current) return;
    if (
      imageDrafts.get(draftKey).length ||
      imageDrafts.files(draftKey).length ||
      browserNotes.get(draftKey).length
    )
      return;
    const showCompressionRejection = (code: string) =>
      showOperationMessage(manualCompressionFailure(code, true).message);
    if (!selection.canReadContext) return showCompressionRejection('capability_unavailable');
    const viewSelection = selection.viewSelection;
    if (viewSelection === undefined || selection.viewLoading || draftOwner.current !== draftKey)
      return showCompressionRejection('context_view_unavailable');
    if (selection.permissionUnavailable)
      return showCompressionRejection('compression_permission_unverified');
    if (executionUnconfirmed) return showCompressionRejection('compression_execution_unverified');
    if (writing.current) return showCompressionRejection('compression_input_submitting');
    if (waitingForAskUserRef.current || waitingForPlanReviewRef.current)
      return showCompressionRejection('compression_waiting_for_answer');
    if (activeExecutionRun) return showCompressionRejection('compression_run_active');
    const current = state.generation;
    const epoch = readLifecycle.current.epoch;
    const nonce = viewIntent.current;
    const existing = state.compressionSubmissions?.find(
      (entry) =>
        entry.kind === 'compress' &&
        entry.sessionId === selection.session.id &&
        entry.intent.expectedStoreId === selection.storeId &&
        entry.intent.expectedContextSelectionId === selection.session.contextSelectionId &&
        entry.intent.expectedCompressionId === null &&
        entry.intent.focusBytes === 0 &&
        entry.phase === 'unknown',
    );
    const commandId = existing?.intent.commandId ?? crypto.randomUUID();
    if (!existing && selectedModelId && !confirmedNextModel)
      return showCompressionRejection('model_unavailable');
    const model = existing ? existing.intent : confirmedNextModel;
    const reportCompressionFailure = (
      cause?: unknown,
      rejected = false,
      originalId = commandId,
    ) => {
      const { outcomeUnknown, message } = manualCompressionFailure(cause, rejected);
      setCompressionNotice((notice) =>
        notice?.commandId !== commandId
          ? notice
          : outcomeUnknown
            ? { ...notice, outcomeUnknown: true }
            : undefined,
      );
      if (
        isCurrentRead(current, epoch, nonce) &&
        lastReportedCompressionRefusal.current !== originalId
      ) {
        if (rejected) lastReportedCompressionRefusal.current = originalId;
        showOperationMessage(message);
      }
    };
    compressionRequest.current = true;
    setCompressionNotice({
      generation: current,
      storeId: selection.storeId,
      sessionId: selection.session.id,
      commandId,
      afterMessageId:
        manualCompressionNotice?.commandId === commandId
          ? manualCompressionNotice.afterMessageId
          : displayMessages.at(-1)?.id,
    });
    changeDraft('');
    try {
      const result = await bridge.request({
        method: 'context.compressCurrent',
        generation: current,
        sessionId: selection.session.id,
        viewSelection,
        commandId,
        ...(model?.modelId === undefined ? {} : { modelId: model.modelId }),
        ...(model?.reasoningEffort === undefined ? {} : { reasoningEffort: model.reasoningEffort }),
      });
      if (
        !result ||
        !('kind' in result) ||
        result.kind !== 'context.compress' ||
        !('id' in result) ||
        !('originStoreId' in result) ||
        result.originStoreId !== selection.storeId ||
        !('sessionId' in result) ||
        result.sessionId !== selection.session.id ||
        !('status' in result)
      )
        throw Error('compression_receipt_mismatch');
      if (result.status === 'rejected') reportCompressionFailure(result.receipt, true, result.id);
      else if (result.status === 'needs_review') reportCompressionFailure();
      else
        setCompressionNotice((notice) =>
          notice?.commandId === commandId
            ? { ...notice, commandId: result.id, accepted: true }
            : notice,
        );
    } catch (cause) {
      reportCompressionFailure(cause);
    } finally {
      compressionRequest.current = false;
      await refresh().catch(() => {});
    }
  }
  function sendInput() {
    if (
      !bridge ||
      !selection ||
      selected.current !== selection.session.id ||
      worktreeExitRead.current
    )
      return;
    const images = imageDrafts.get(imageScope(selection.storeId, selection.session.id));
    const files = imageDrafts.files(imageScope(selection.storeId, selection.session.id));
    const draftKey = imageScope(selection.storeId, selection.session.id);
    const plan = planModes.current.get(draftKey);
    let submittedDraft = draftCache.current.get(draftKey) ?? {
      content: draft,
    };
    if (
      submittedDraft.content.trim().toLowerCase() === '/compact' &&
      !images.length &&
      !files.length &&
      !browserNotes.get(draftKey).length
    ) {
      void compactCurrentSession(draftKey);
      return;
    }
    if (
      manualCompressionSubmitting ||
      waitingForPlanReviewRef.current ||
      waitingForAskUserRef.current ||
      sendContentBlocked
    )
      return;
    if (
      !plan &&
      isNativeWorktreeExitCommand(submittedDraft.content) &&
      !images.length &&
      !files.length &&
      !browserNotes.get(draftKey).length
    ) {
      void report(exitWorktree, false, '返回来源会话');
      return;
    }
    if (!loadedPlanModes.current.has(draftKey)) return;
    let noteBatch: ReturnType<BrowserAnnotationDrafts['capture']>,
      noteDocument: BrowserDraftDocument,
      submittedText: string;
    try {
      noteBatch = browserNotes.capture(draftKey);
      noteDocument = {
        content: submittedDraft.content,
        browserAnnotations: browserNotes.document(draftKey),
        annotationImageOffset: images.length,
        outputFiles: files.flatMap((file) => (file.output ? [file.output] : [])),
      };
      submittedText = composeBrowserDraft(noteDocument);
    } catch {
      setNoteSaveError('注释快照尚未就绪或原发送结果待核实。');
      return;
    }
    if (!submittedText.trim() && !images.length && !files.length) return;
    if (
      images.some((image) => image.loading || image.error) ||
      files.some((file) => file.error) ||
      imageDrafts.blocked(draftKey)
    )
      return;
    const imageIds = [
      ...images.map((image) => image.id),
      ...noteBatch.entries.map((item) => item.imageId),
    ];
    if (imageIds.length > inputImageCount) {
      setNoteSaveError('图片与注释快照合计不能超过10张。');
      return;
    }
    void writeInput(async () => {
      messageEditor.discardUnsent();
      const current = state?.generation ?? 0,
        nonce = viewIntent.current,
        sessionId = selection.session.id,
        commandId = crypto.randomUUID();
      if (!selection.runs.some((run) => run.isActive))
        setReplyPreparation({ commandId, scope: draftKey, generation: current });
      if (draftReferenceKeys(submittedDraft.content).length) {
        const normalized = await validateDraftReferences(
          submittedDraft.content,
          selection.session.workspaceId,
          sessionId,
        );
        if (
          current !== generation.current ||
          nonce !== viewIntent.current ||
          selected.current !== sessionId ||
          (draftCache.current.has(draftKey) && draftCache.current.get(draftKey) !== submittedDraft)
        )
          throw Error('native_selection_changed');
        if (normalized !== submittedDraft.content) {
          changeDraft(normalized);
          submittedDraft = draftCache.current.get(draftKey)!;
          noteDocument = { ...noteDocument, content: submittedDraft.content };
          submittedText = composeBrowserDraft(noteDocument);
          if (!submittedText.trim() && !images.length && !files.length) return;
        }
      }
      latestInputCommands.current.set(draftKey, commandId);
      try {
        await saveBrowserDraft(draftKey, sessionId, noteDocument);
      } catch (error) {
        if (noteDraftStates.current.get(draftKey)?.uncertain)
          reportDraftPersistenceError(draftKey, '', quitFeedback.current.epoch, false);
        throw error;
      }
      const attachmentRevision = await imageDrafts.flush(draftKey);
      const submittedRevision = draftRevision.current;
      if (
        current !== generation.current ||
        nonce !== viewIntent.current ||
        selected.current !== sessionId ||
        (draftCache.current.get(draftKey) !== submittedDraft && draftCache.current.has(draftKey))
      )
        throw Error('native_selection_changed');
      if (waitingForAskUserRef.current || waitingForPlanReviewRef.current) return;
      draftCache.current.set(draftKey, submittedDraft);
      const intent = {
        ...nativeTextIntent(
          selection,
          commandId,
          submittedText,
          !!plan,
          resolvedChoice?.identity === choiceIdentity ? resolvedChoice.choice : undefined,
        ),
        ...nativeInputFileIntent(files),
      };
      if (intent.kind !== 'input.steer' && !nextModelReady)
        throw Error('model_selection_unavailable');
      if (
        firstSubmission?.creation.sessionId === sessionId &&
        firstSubmission.result?.phase === 'failed' &&
        intent.kind === 'run.start'
      ) {
        const original = {
          ...firstSubmission,
          commandId,
          text: submittedText,
          draft: submittedDraft,
          imageScope: imageScope(selection.storeId, sessionId),
          attachmentRevision,
          imageIds,
          files,
          images: images.map(({ name }) => ({ name })),
          choice: resolvedChoice?.choice ?? {},
          plan: plan ? { scope: draftKey, token: plan } : undefined,
          result: undefined,
        };
        browserNotes.bind(commandId, noteBatch);
        if (noteBatch.entries.length)
          submittedDrafts.current.set(commandId, {
            storeId: selection.storeId,
            sessionId,
            draft: submittedDraft,
          });
        firstRef.current = original;
        setFirstSubmission(original);
        setDraft('');
        const page = pageIntent.current;
        try {
          const value = await bridge.request({
            method: 'conversation.send',
            attachmentSessionId: sessionId,
            attachmentRevision,
            generation: current,
            creation: original.creation,
            intent,
            ...(noteBatch.entries.length ? { draftDocument: noteDocument } : {}),
            ...(!noteBatch.entries.length && submittedDraft.content.length > submittedText.length
              ? {
                  draftLineEndings: submittedDraft.content.slice(submittedText.length),
                }
              : {}),
            permissionMode: original.permissionMode,
            imageIds,
            fileIds: files.filter((file) => file.prepared).map((file) => file.id),
          });
          if (!value || !('kind' in value) || value.kind !== 'conversation' || !('stage' in value))
            throw Error('conversation_response_unknown');
          browserNotes.settle(commandId, value.phase, draftKey);
          if (value.phase === 'accepted')
            consumeInputDraft(commandId, selection.storeId, sessionId);
          await acceptFirstResult(value, original, current, page, true);
        } catch (cause) {
          const code = (cause as { code?: string })?.code ?? (cause as Error)?.message;
          browserNotes.settle(
            commandId,
            ['invalid_native_request', 'native_request_too_large', 'native_sender_denied'].includes(
              code,
            )
              ? 'failed'
              : 'unknown',
            draftKey,
          );
          if (firstRef.current?.commandId === original.commandId) {
            setFirstSubmission({
              ...original,
              result: {
                kind: 'conversation',
                commandId,
                stage: 'input',
                creation: { input: original.creation, phase: 'created' },
                phase: [
                  'invalid_native_request',
                  'native_request_too_large',
                  'native_sender_denied',
                ].includes(code)
                  ? 'failed'
                  : 'unknown',
                code: 'conversation_response_unknown',
              },
            });
            if (
              draftCache.current.get(draftKey) === submittedDraft &&
              nonce === viewIntent.current &&
              current === generation.current
            )
              setDraft((draft) => draft || original.draft.content);
          }
        }
        return;
      }
      browserNotes.bind(commandId, noteBatch);
      submittedDrafts.current.set(commandId, {
        storeId: selection.storeId,
        sessionId,
        draft: submittedDraft,
      });
      const attachmentIds = [...imageIds, ...files.map((file) => file.id)];
      // Hand off the submitted draft's presentation to the sending bubble.
      // The original draft and attachment bytes still belong to the session until acceptance.
      setReplyPreparation((reply) =>
        reply?.commandId === commandId ? { ...reply, submitted: true } : reply,
      );
      setDispatchingInputDraft({ key: draftKey, commandId, draft: submittedDraft, attachmentIds });
      setInputDeliveries((previous) => {
        const predecessor = [...previous]
          .reverse()
          .find(
            ([, input]) => input.storeId === selection.storeId && input.sessionId === sessionId,
          );
        return new Map(previous).set(commandId, {
          storeId: selection.storeId,
          sessionId,
          kind: intent.kind,
          ...(intent.kind === 'input.steer' ? { targetRunId: intent.targetRunId } : {}),
          afterMessageId: displayMessages.at(-1)?.id,
          afterInputCommandId: predecessor?.[0],
          text: submittedText,
          phase: 'sending',
          files: files.map(({ name }) => ({ name })),
          images: images.map(({ name }) => ({ name })),
        });
      });
      const savedForSend = noteDraftStates.current.get(draftKey);
      if (savedForSend) savedForSend.consumedCommand = commandId;
      let value: NativeResult;
      try {
        value = await bridge.request({
          method: 'submit',
          attachmentRevision,
          generation: current,
          sessionId,
          intent,
          imageIds,
          fileIds: files.filter((file) => file.prepared).map((file) => file.id),
        });
      } catch (cause) {
        const code =
          (cause as { code?: string; message?: string })?.code ?? (cause as Error)?.message;
        browserNotes.settle(
          commandId,
          ['invalid_native_request', 'native_request_too_large', 'native_sender_denied'].includes(
            code,
          )
            ? 'failed'
            : 'unknown',
          draftKey,
        );
        setInputDeliveries((previous) => {
          const next = new Map(previous),
            original = next.get(commandId);
          if (original)
            next.set(commandId, {
              ...original,
              error: code,
              phase: [
                'invalid_native_request',
                'native_request_too_large',
                'native_sender_denied',
              ].includes(code)
                ? 'failed'
                : 'unknown',
            });
          return next;
        });
        return;
      } finally {
        setDispatchingInputDraft(undefined);
      }
      const withdrawn = value && 'withdrawn' in value && value.withdrawn === true;
      const accepted =
        withdrawn ||
        (value && 'phase' in value && ['accepted', 'applied', 'terminal'].includes(value.phase));
      setInputDeliveries((previous) => {
        const next = new Map(previous),
          original = next.get(commandId);
        if (withdrawn) next.delete(commandId);
        else if (original)
          next.set(commandId, {
            ...original,
            error:
              value && 'error' in value && typeof value.error === 'string'
                ? value.error
                : undefined,
            phase: accepted
              ? 'accepted'
              : value && 'phase' in value && ['failed', 'rejected'].includes(value.phase)
                ? 'failed'
                : 'unknown',
          });
        return next;
      });
      browserNotes.settle(
        commandId,
        withdrawn ? 'accepted' : value && 'phase' in value ? value.phase : 'unknown',
        draftKey,
      );
      if (accepted) imageDrafts.accepted(draftKey, attachmentRevision, attachmentIds);
      if (accepted && current === generation.current) {
        if (value && 'draft' in value)
          rememberConsumedDraft(
            commandId,
            {
              storeId: selection.storeId,
              workspaceId: selection.session.workspaceId,
              sessionId,
            },
            value.draft,
          );
        consumeInputDraft(commandId, selection.storeId, sessionId);
      }
      const cleared = clearedInputDrafts.current.get(commandId);
      // An exact private-storage receipt already confirms this particular clear.
      // A later edit (even a later blank), a changed view, or an ordinary accepted
      // receipt without the committed revision keeps the established CAS path.
      if (
        accepted &&
        intent.kind === 'input.follow_up' &&
        current === generation.current &&
        nonce === viewIntent.current &&
        selected.current === sessionId &&
        draftOwner.current === draftKey &&
        savedForSend &&
        noteDraftStates.current.get(draftKey) === savedForSend &&
        savedForSend.revision === submittedRevision &&
        draftRevision.current === submittedRevision &&
        !savedForSend.uncertain &&
        cleared?.draft === submittedDraft &&
        draftCache.current.get(draftKey) === cleared.empty &&
        !dirtyDrafts.current.has(draftKey) &&
        !imageDrafts.get(draftKey).length &&
        !imageDrafts.files(draftKey).length &&
        !browserNotes.get(draftKey).length &&
        value &&
        'draft' in value &&
        value.draft?.id === savedForSend.id &&
        value.draft.revision === String(submittedRevision) &&
        'consumedDraftRevision' in value &&
        Number.isSafeInteger(value.consumedDraftRevision) &&
        value.consumedDraftRevision === submittedRevision + 1
      ) {
        savedForSend.revision = value.consumedDraftRevision;
        savedForSend.consumedCommand = undefined;
        savedForSend.managed = true;
        savedForSend.signature = JSON.stringify({
          content: '',
          browserAnnotations: [],
          annotationImageOffset: 0,
          outputFiles: [],
        });
        draftRevision.current = value.consumedDraftRevision;
      }
    });
  }
  const approvalReadIntent = viewIntent.current,
    approvalReadEpoch = readLifecycle.current.epoch;
  const visibleInteractions = selection?.interactions.filter((card) => {
    if (approvalPresentation.hidden(card)) return false;
    if (!isNativeAskUserQuestion(card)) return true;
    const key = questionDraftKey(card);
    return (
      !dispatchingQuestions.has(key) &&
      !state?.interactionSubmissions.some((row) => questionDraftKey(row.interaction) === key) &&
      !state?.answerSubmissions?.some(
        (row) =>
          row.scope.storeId === card.originStoreId &&
          row.scope.sessionId === card.presentationSessionId &&
          row.interaction.id === card.id &&
          row.interaction.revision === card.revision,
      )
    );
  });
  const pendingPlanReviews = new Set(
    preparing
      ? []
      : visibleInteractions?.filter(
          (card) =>
            card.kind === 'plan_review' && card.state === 'pending' && !isMcpSourceReview(card),
        ),
  );
  const pendingPlan = pendingPlanReviews.values().next().value;
  useLayoutEffect(() => {
    if (!pendingPlan || !planDocumentScope) return;
    const draftKey = questionDraftKey(pendingPlan);
    const previous = lastPlanDocument.current;
    if (previous?.scope === planDocumentScope && previous.draftKey === draftKey) return;
    lastPlanDocument.current = {
      scope: planDocumentScope,
      cardId: pendingPlan.id,
      draftKey,
      executionId: pendingPlan.executionId,
      request: pendingPlan.request,
      interaction: pendingPlan,
    };
  }, [pendingPlan, planDocumentScope]);
  const footerInteractions = visibleInteractions?.filter((card) => !pendingPlanReviews.has(card));
  const hasPendingInteraction = footerInteractions?.some(
    (card) =>
      ['approval', 'question', 'plan_review'].includes(card.kind) && card.state === 'pending',
  );
  const hasPendingRootInteraction = nativeRootInteractionBlocksComposer(selection);
  const hasPendingRootBusinessInteraction = nativeRootInteractionBlocksComposer(
    selection
      ? {
          ...selection,
          interactions: selection.interactions.filter((card) => card.kind === 'question'),
        }
      : selection,
  );
  const canCompose =
    !!selection &&
    !selection.session.parentSessionId &&
    (!hasPendingRootInteraction || hasPendingRootBusinessInteraction);
  const localWorktreeExit =
    !!selection &&
    !planMode &&
    isNativeWorktreeExitCommand(draft) &&
    !imageDrafts.get(imageScope(selection.storeId, selection.session.id)).length &&
    !imageDrafts.files(imageScope(selection.storeId, selection.session.id)).length &&
    !browserNotes.get(imageScope(selection.storeId, selection.session.id)).length;
  const currentSendLabel = localWorktreeExit
    ? '返回来源会话'
    : activeInputRun
      ? planMode
        ? '排队新的计划任务'
        : executionUnconfirmed
          ? '排队后续输入'
          : ['context.compress', 'context.compression.reset'].includes(
                selection?.activeCommand?.kind ?? '',
              )
            ? '排队压缩后的输入'
            : '排队后续输入'
      : planMode
        ? '发送计划任务'
        : '发送明确的新轮次';
  useLayoutEffect(() => {
    if (!state || !selection || selected.current !== selection.session.id || frame.pendingSessionId)
      return;
    if (sessionUnavailable || historyState.phase === 'unavailable') {
      composerSnapshots.current.delete(imageScope(selection.storeId, selection.session.id));
      return;
    }
    if (!permissionHistoryReady || selection.viewLoading) return;
    const display =
      resolvedChoice?.identity === choiceIdentity ? resolvedChoice.display : undefined;
    composerSnapshots.current.set(imageScope(selection.storeId, selection.session.id), {
      sourceId: composerSource.current!.id,
      storeId: selection.storeId,
      sessionId: selection.session.id,
      workspaceId: selection.session.workspaceId,
      draft,
      ...display,
      permission: composerPermission,
      active: !!activeInputRun && !executionUnconfirmed,
      stopping: activeInputRun?.status === 'cancelling',
      waitingForAskUser,
      available: canCompose,
      promptHidden: waitingForPlanReview || hasPendingRootInteraction,
      sendLabel: currentSendLabel,
      queueItems: inputQueue.queue?.items,
      cacheMetrics: cacheMetrics.metrics,
      contextUsage: contextUsage.metrics,
      canReadTrajectory: selection.canReadTrajectory,
    });
  }, [
    state,
    selection,
    canCompose,
    hasPendingRootInteraction,
    composerPermission,
    sessionUnavailable,
    permissionHistoryReady,
    historyState.phase,
    frame.pendingSessionId,
    resolvedChoice,
    choiceIdentity,
    draft,
    activeInputRun,
    waitingForAskUser,
    waitingForPlanReview,
    executionUnconfirmed,
    currentSendLabel,
    inputQueue.queue?.items,
    cacheMetrics.metrics,
    contextUsage.metrics,
  ]);
  const worktreeExitTarget = resolveNativeWorktreeExit(directory, selection);
  const retainedComposer =
    selection && composerSnapshots.current.get(imageScope(selection.storeId, selection.session.id));
  const hasPermissionDisplay = retainedComposer?.sourceId === composerSource.current.id;
  const displayedPermission =
    (!sessionUnavailable
      ? (permissionRequest.pendingMode ?? pendingPermissionChoice?.mode)
      : undefined) ??
    composerPermission ??
    (!sessionUnavailable && selection?.viewLoading && hasPermissionDisplay
      ? retainedComposer?.permission
      : undefined);
  const cancelCurrentRunBusinessDisabled =
    pending ||
    executionUnconfirmed ||
    !!(selection?.permissionUnavailable && !selection.viewLoading) ||
    !!state?.callerUnavailable ||
    !selection ||
    !!state?.callerSubmissions?.some(
      (value) =>
        value.request.kind === 'command.cancel' &&
        value.scope.storeId === selection?.storeId &&
        value.scope.sessionId === selection?.session.id &&
        ['saved', 'submitting', 'unknown'].includes(value.phase),
    );
  const cancelCurrentRunDisabled =
    cancelCurrentRunBusinessDisabled ||
    historyState.phase !== 'complete' ||
    !!selection?.permissionUnavailable ||
    selected.current !== selection?.session.id;
  const savedFirstInput = useRef<string | undefined>(undefined);
  const firstInputIdentity =
    firstSubmission &&
    JSON.stringify([firstSubmission.creation.expectedStoreId, firstSubmission.commandId]);
  const firstVisible =
    firstSubmission &&
    directory?.storeId === firstSubmission.creation.expectedStoreId &&
    (preparing
      ? firstOpenPage.current === pageIntent.current &&
        (!reopenWorktree || reopenWorktree === firstSubmission.commandId) &&
        (!firstSubmission.worktree || firstWorktreeOwnsPreparation)
      : (selected.current === undefined ||
          selected.current === firstSubmission.creation.sessionId) &&
        selection?.storeId === firstSubmission.creation.expectedStoreId &&
        selection.session.id === firstSubmission.creation.sessionId);
  const confirmedFirstCreation =
    firstSubmission &&
    !firstSubmission.worktree &&
    state?.creationSubmissions.find(
      ({ input, phase }) =>
        phase === 'created' &&
        input.commandId === firstSubmission.creation.commandId &&
        input.expectedStoreId === firstSubmission.creation.expectedStoreId &&
        input.sessionId === firstSubmission.creation.sessionId &&
        input.workspaceId === firstSubmission.creation.workspaceId,
    );
  // biome-ignore lint/correctness/useExhaustiveDependencies: Read the current page intent before acting on this exact creation receipt.
  useEffect(() => {
    const original = firstRef.current;
    const current = state?.generation;
    if (
      !confirmedFirstCreation ||
      confirmedFirstCreation.input.firstInputCommandId !== undefined ||
      !original ||
      original.result ||
      original.creation.commandId !== confirmedFirstCreation.input.commandId ||
      current !== generation.current
    )
      return;
    const page = pageIntent.current;
    if (
      !preparing ||
      utilityView ||
      firstOpenPage.current !== page ||
      directory?.storeId !== confirmedFirstCreation.input.expectedStoreId
    ) {
      markFirstCreation(original.commandId);
      return;
    }
    void acceptFirstResult(
      {
        kind: 'conversation',
        commandId: original.commandId,
        phase: 'sending',
        stage: 'permission',
        creation: confirmedFirstCreation,
      },
      original,
      current,
      page,
    );
  }, [confirmedFirstCreation, state?.generation, preparing, utilityView, directory?.storeId]);
  // The directory can confirm creation before the send receipt or prepared
  // readers arrive. Highlight that original page's row without changing IO.
  const firstDirectorySession =
    firstVisible &&
    (!firstSubmission.worktree || firstWorktreeCreation) &&
    firstOpenPage.current === pageIntent.current &&
    !directory?.unavailable &&
    firstSubmission.result?.creation?.phase !== 'rejected'
      ? directory?.sessions.find(
          (session) =>
            session.id === firstSubmission.creation.sessionId &&
            session.workspaceId === firstSubmission.creation.workspaceId &&
            !session.deletedAt &&
            !session.parentSessionId,
        )
      : undefined;
  const observedFirstPublication = useRef<string | undefined>(undefined);
  // Bound ordinary first inputs publish their directory row only after application.
  const firstPublished =
    firstVisible &&
    (observedFirstPublication.current === firstInputIdentity ||
      (!!firstDirectorySession &&
        !!confirmedFirstCreation &&
        confirmedFirstCreation.input.firstInputCommandId === firstSubmission.commandId));
  useLayoutEffect(() => {
    if (firstPublished) observedFirstPublication.current = firstInputIdentity;
  }, [firstPublished, firstInputIdentity]);
  const localFirstProgress =
    firstSendProgress?.generation === state?.generation ? firstSendProgress : undefined;
  const pendingFirstCreation =
    !directory?.unavailable &&
    !state?.backgroundUnavailable &&
    (!firstInputIdentity || observedFirstPublication.current !== firstInputIdentity) &&
    firstSubmission?.result?.phase !== 'failed' &&
    firstSubmission?.result?.phase !== 'unknown'
      ? (localFirstProgress?.creation ?? (!firstSubmission?.worktree && firstSubmission?.creation))
      : undefined;
  const pendingFirstRow =
    pendingFirstCreation && pendingFirstCreation.expectedStoreId === directory?.storeId
      ? pendingFirstCreation
      : undefined;
  const firstSidebarSelection =
    firstDirectorySession?.id ??
    (preparing &&
    firstOpenPage.current === pageIntent.current &&
    pendingFirstRow &&
    preparationWorkspaceId(pendingFirstRow.workspaceId) === newWorkspace
      ? pendingFirstRow?.sessionId
      : undefined);
  const firstTitleScope =
    pendingFirstRow ??
    (firstVisible && !firstSubmission.worktree ? firstSubmission.creation : undefined);
  const firstTitleText = firstTitleScope
    ? firstSubmission?.creation.sessionId === firstTitleScope.sessionId
      ? firstSubmission.text
      : localFirstProgress?.text
    : undefined;
  const initialFirstTitle = useMemo(
    () => (firstTitleText === undefined ? undefined : fallbackSessionTitle(firstTitleText)),
    [firstTitleText],
  );
  const visibleFirstPreparation =
    preparing &&
    firstOpenPage.current === pageIntent.current &&
    localFirstProgress?.creation &&
    localFirstProgress.creation.expectedStoreId === directory?.storeId &&
    preparationWorkspaceId(localFirstProgress.creation.workspaceId) === newWorkspace &&
    !firstVisible &&
    !directory?.unavailable &&
    !state?.backgroundUnavailable
      ? localFirstProgress
      : undefined;
  const firstContinuationCommand = firstSubmission?.result?.worktree?.continuation?.commandId;
  const firstSaved =
    firstVisible &&
    (savedFirstInput.current === firstInputIdentity ||
      messages.some((message) =>
        savedFirstConversationInput(message, firstSubmission, firstContinuationCommand),
      ));
  function savedFirstConversationInput(
    message: Parameters<typeof savedNativeInput>[0],
    first: NonNullable<typeof firstSubmission>,
    continuationCommand?: string,
  ) {
    const scope = { storeId: first.creation.expectedStoreId, sessionId: first.creation.sessionId };
    return (
      savedNativeInput(message, first.commandId, scope, selection) ||
      (!!continuationCommand && savedNativeInput(message, continuationCommand, scope, selection))
    );
  }
  const firstWorktreeVisible = firstVisible && !!firstSubmission.worktree;
  const firstWorktreeMessage = firstWorktreeVisible
    ? displayMessages.find((message) =>
        savedFirstConversationInput(message, firstSubmission, firstContinuationCommand),
      )
    : undefined;
  const firstHasAttachments = !!(
    firstSubmission?.hasAttachments ||
    firstSubmission?.files?.length ||
    firstSubmission?.images?.length
  );
  useEffect(() => {
    if (!firstSubmission || firstSubmission.worktree) return;
    const original = firstSubmission;
    const rejected = state?.inputSubmissions.find(
      (input) =>
        input.intent.commandId === original.commandId &&
        input.intent.expectedStoreId === original.creation.expectedStoreId &&
        input.sessionId === original.creation.sessionId &&
        input.phase === 'rejected',
    );
    if (!rejected) return;
    setFirstSubmission((previous) =>
      previous?.commandId === original.commandId && previous.result?.phase !== 'failed'
        ? {
            ...previous,
            result: {
              kind: 'conversation',
              commandId: original.commandId,
              stage: 'input',
              creation: { input: original.creation, phase: 'created' },
              input: rejected,
              phase: 'failed',
              code: rejected.error,
            },
          }
        : previous,
    );
    const cleared = firstClearedDraft.current;
    const key = imageScope(original.creation.expectedStoreId, original.creation.sessionId);
    if (
      cleared?.commandId === original.commandId &&
      draftCache.current.get(key) === cleared.draft &&
      selection?.storeId === original.creation.expectedStoreId &&
      selection.session.id === original.creation.sessionId &&
      selected.current === original.creation.sessionId
    ) {
      draftCache.current.set(key, original.draft);
      setDraft((current) => current || original.draft.content);
      firstClearedDraft.current = undefined;
    }
  }, [firstSubmission, state?.inputSubmissions, selection, setDraft]);
  useLayoutEffect(() => {
    // A later cold read must not revive a first-input placeholder already
    // replaced by verified history. Keep its receipt/retry owner intact.
    if (firstSaved) savedFirstInput.current = firstInputIdentity;
  }, [firstSaved, firstInputIdentity]);
  const failureNoticesSince = failureNoticeWindow.current;
  const freshTranscript = useMemo(() => {
    if (!readingParent || !selection) {
      transcriptProjection.current.clear();
      return {
        messages: readingParent
          ? desktopMessages(displayMessages.filter((message) => !message.agentResult))
          : [],
      };
    }
    const boundary = JSON.stringify([
      replyDisplayScope,
      selection.viewSelection ?? selection.viewGeneration,
      state?.historyEpoch,
    ]);
    // Complete a live compression row from the same View as its published usage.
    // History can deliver the terminal Message before that View is available.
    const scopedRuns = new Set(
      runMessages.runs
        .filter(
          (run) =>
            run.originStoreId === selection.storeId &&
            run.sessionId === selection.session.id &&
            (run.id === compressionProgress?.runId ||
              run.id === selection.compressionProgress?.runId ||
              run.originCommandId === manualCompressionNotice?.commandId),
        )
        .map((run) => run.id),
    );
    const waitingForCompressionView = (message: Message) =>
      !!message.runId &&
      scopedRuns.has(message.runId) &&
      !message.originMessage &&
      message.sessionId === selection.session.id &&
      message.compression?.status === 'completed' &&
      !!message.compression.accounting &&
      !selection.compressionMessages?.some(
        (row) => row.id === message.id && row.compression?.status === 'completed',
      );
    return transcriptProjection.current.project(bridge, boundary, verifiedReplyRevision, {
      messages: scopedRuns.size
        ? displayMessages.filter((message) => !waitingForCompressionView(message))
        : displayMessages,
      runs: runMessages.runs,
      tools: toolMessages.entries,
      pendingToolMessages: toolMessages.pendingMessageIds,
      executions: executionRecords ?? [],
      compressionMessages: selection.compressionMessages,
      compressionProgress,
      manualCompressionCommands,
      manualCompressionNotice,
      storeId: selection.storeId,
      sessionId: selection.session.id,
      failureNoticesSince,
      historyLoading: historyState.phase === 'loading',
      traceTurns: true,
      fullReply: (message) => {
        const body = verifiedReplyBodies.current.get(
          JSON.stringify([replyDisplayScope, message.id]),
        );
        return body && body.identity === nativeReplyKey(replyDisplayScope, message)
          ? body.text
          : undefined;
      },
    });
  }, [
    bridge,
    readingParent,
    displayMessages,
    runMessages.runs,
    toolMessages.entries,
    toolMessages.pendingMessageIds,
    selection,
    executionRecords,
    compressionProgress,
    manualCompressionCommands,
    manualCompressionNotice,
    replyDisplayScope,
    state?.historyEpoch,
    failureNoticesSince,
    historyState.phase,
    verifiedReplyRevision,
  ]);
  useEffect(() => {
    if (!manualCompressionNotice) return;
    if (rejectedManualCompression) {
      const { commandId } = manualCompressionNotice;
      if (lastReportedCompressionRefusal.current !== commandId) {
        lastReportedCompressionRefusal.current = commandId;
        showOperationMessage(
          manualCompressionFailure(rejectedManualCompression.command?.receipt, true).message,
        );
      }
      setCompressionNotice((notice) => (notice === manualCompressionNotice ? undefined : notice));
      return;
    }
    if (
      freshTranscript.messages.some(
        (message) =>
          message.systemKind === 'compaction' &&
          message.presentationKey === manualCompressionNotice.commandId &&
          message.settled,
      )
    )
      setCompressionNotice((notice) => (notice === manualCompressionNotice ? undefined : notice));
  }, [
    freshTranscript.messages,
    manualCompressionNotice,
    rejectedManualCompression,
    showOperationMessage,
  ]);
  const transcriptBoundary = JSON.stringify([
    state?.generation,
    directory?.storeId ?? selection?.storeId,
  ]);
  const transcriptKey =
    readingParent && selection
      ? JSON.stringify([
          state?.generation,
          selection.storeId,
          selection.session.id,
          selection.session.workspaceId,
          state?.historyEpoch ?? 0,
        ])
      : undefined;
  const transcriptLoading = historyMetadataLoading || historyState.phase !== 'complete';
  const transcriptUnavailable = !!(
    runMessages.error ||
    toolMessages.error ||
    fileTargets.error ||
    (selection?.permissionUnavailable && !selection.viewLoading)
  );
  const transcriptComplete =
    historyState.phase === 'complete' &&
    !!selection &&
    !selection.viewLoading &&
    !selection.permissionUnavailable;
  // biome-ignore lint/correctness/useExhaustiveDependencies: Verified reads and retirement advance the revision of the body map.
  const transcript = useMemo(
    () =>
      transcriptDisplay.current.project({
        bridge,
        boundary: transcriptBoundary,
        key: transcriptKey,
        messages: displayMessages,
        replies: verifiedReplyBodies.current.size
          ? displayMessages.map((message) =>
              verifiedReplyBodies.current.get(JSON.stringify([replyDisplayScope, message.id])),
            )
          : [],
        transcript: freshTranscript,
        loading: transcriptLoading,
        unavailable: transcriptUnavailable,
        complete: transcriptComplete,
      }),
    [
      bridge,
      transcriptBoundary,
      transcriptKey,
      displayMessages,
      replyDisplayScope,
      verifiedReplyRevision,
      freshTranscript,
      transcriptLoading,
      transcriptUnavailable,
      transcriptComplete,
    ],
  );
  const withdrawnInputs = useMemo(
    () =>
      new Set(
        (state?.callerSubmissions ?? [])
          .filter(
            (row) =>
              row.withdrawn &&
              row.scope.storeId === selection?.storeId &&
              row.scope.sessionId === selection.session.id &&
              row.scope.workspaceId === selection.session.workspaceId,
          )
          .map((row) => row.request.commandId),
      ),
    [selection, state?.callerSubmissions],
  );
  useEffect(() => {
    if (!selection || (!displayMessages.length && !withdrawnInputs.size)) return;
    setInputDeliveries((previous) => {
      const next = new Map(
        [...previous].filter(
          ([id, input]) =>
            !withdrawnInputs.has(id) &&
            !displayMessages.some((message) => savedNativeInput(message, id, input, selection)),
        ),
      );
      return next.size === previous.size ? previous : next;
    });
  }, [displayMessages, selection, withdrawnInputs]);
  const queuedInputs = inputQueue.entries;
  const [observedInputDelivery, setObservedInputDelivery] = useState<string>();
  const pendingInputModels = useMemo(
    () =>
      [...inputDeliveries].flatMap(([id, input]) => {
        if (
          preparing ||
          input.storeId !== selection?.storeId ||
          input.sessionId !== selection.session.id ||
          withdrawnInputs.has(id) ||
          queuedInputs?.some((item) => item.id === id) ||
          state?.callerSubmissions?.some(
            (row) =>
              row.scope.storeId === input.storeId &&
              row.scope.sessionId === input.sessionId &&
              row.request.kind === 'input.steer' &&
              row.request.queuedInputCommandId === id &&
              row.phase !== 'rejected',
          ) ||
          displayMessages.some((message) => savedNativeInput(message, id, input, selection))
        )
          return [];
        const metadata = state?.inputSubmissions.find(
          (row) =>
            row.intent.commandId === id &&
            row.sessionId === input.sessionId &&
            row.intent.expectedStoreId === input.storeId,
        );
        const caller = state?.callerSubmissions?.find(
          (row) =>
            row.request.commandId === id &&
            row.scope.sessionId === input.sessionId &&
            row.scope.storeId === input.storeId,
        );
        if (
          caller?.phase === 'rejected' &&
          caller.withdrawn === undefined &&
          ['input.follow_up', 'input.steer'].includes(input.kind)
        )
          return [];
        const observedPhases = [metadata?.phase, caller?.phase];
        // Promise receipts and observation snapshots arrive independently. A stale
        // submitting/accepted snapshot cannot revive an explicitly rejected send.
        // Persisted messages already took over above; their execution failures stay visible.
        const started =
          input.kind !== 'input.steer' &&
          selection.runs.some(
            (run) =>
              run.originCommandId === id &&
              run.originStoreId === input.storeId &&
              run.sessionId === input.sessionId,
          );
        const phase = started
          ? 'accepted'
          : input.phase === 'failed' ||
              observedPhases.some((phase) => phase === 'failed' || phase === 'rejected')
            ? 'failed'
            : input.phase === 'accepted' ||
                id === observedInputDelivery ||
                observedPhases.some(
                  (phase) => phase === 'accepted' || phase === 'applied' || phase === 'terminal',
                )
              ? 'accepted'
              : input.phase === 'unknown' || observedPhases.includes('unknown')
                ? 'unknown'
                : 'sending';
        return [
          {
            ...nativePendingInputMessage(id, input, phase, selection),
            hasAttachments: !!(input.files?.length || input.images?.length),
          },
        ];
      }),
    [
      inputDeliveries,
      preparing,
      selection,
      displayMessages,
      state?.inputSubmissions,
      state?.callerSubmissions,
      withdrawnInputs,
      queuedInputs,
      observedInputDelivery,
    ],
  );
  const rejectedInputs = useMemo(() => {
    const rejected = new Map<string, string | undefined>();
    if (!selection) return rejected;
    const transferred = new Set(
      (state?.callerSubmissions ?? [])
        .filter(
          (row) =>
            row.scope.storeId === selection.storeId &&
            row.scope.sessionId === selection.session.id &&
            row.request.kind === 'input.steer' &&
            row.phase !== 'rejected',
        )
        .map((row) => row.request.queuedInputCommandId)
        .filter(Boolean),
    );
    for (const row of state?.callerSubmissions ?? [])
      if (
        row.phase === 'rejected' &&
        !transferred.has(row.request.commandId) &&
        (row.request.kind === 'run.start' ||
          (row.request.kind === 'input.follow_up' && row.withdrawn === false)) &&
        row.scope.storeId === selection.storeId &&
        row.scope.sessionId === selection.session.id
      )
        rejected.set(row.request.commandId, undefined);
    for (const input of state?.inputSubmissions ?? [])
      if (
        input.phase === 'rejected' &&
        !input.withdrawn &&
        !transferred.has(input.intent.commandId) &&
        ['run.start', 'input.follow_up'].includes(input.intent.kind) &&
        input.intent.expectedStoreId === selection.storeId &&
        input.sessionId === selection.session.id
      )
        rejected.set(input.intent.commandId, input.error);
    return rejected;
  }, [selection, state?.callerSubmissions, state?.inputSubmissions]);
  useEffect(() => {
    if (!selection) return;
    for (const [id, cleared] of clearedInputDrafts.current) {
      if (cleared.storeId !== selection.storeId || cleared.sessionId !== selection.session.id)
        continue;
      const saved = displayMessages.some((message) =>
        savedNativeInput(message, id, cleared, selection),
      );
      const started = selection.runs.some(
        (run) =>
          run.originCommandId === id &&
          run.originStoreId === cleared.storeId &&
          run.sessionId === cleared.sessionId,
      );
      if (saved || started || withdrawnInputs.has(id)) {
        clearedInputDrafts.current.delete(id);
        continue;
      }
      if (
        !rejectedInputs.has(id) &&
        !pendingInputModels.some((input) => input.id === id && input.delivery === 'failed')
      )
        continue;
      clearedInputDrafts.current.delete(id);
      const key = imageScope(cleared.storeId, cleared.sessionId);
      // Restore only the empty draft produced by this exact acknowledgment. Even
      // an intentional later empty edit owns a different object and must survive.
      if (draftCache.current.get(key) !== cleared.empty) continue;
      draftCache.current.set(key, cleared.draft);
      if (draftOwner.current === key && selected.current === cleared.sessionId)
        setDraft(cleared.draft.content);
    }
  }, [selection, displayMessages, rejectedInputs, pendingInputModels, withdrawnInputs, setDraft]);
  const firstRun =
    firstVisible &&
    !preparing &&
    runMessages.runs.find(
      (run) =>
        run.originStoreId === firstSubmission.creation.expectedStoreId &&
        run.sessionId === firstSubmission.creation.sessionId &&
        run.originCommandId === (firstContinuationCommand ?? firstSubmission.commandId),
    );
  const displayedInputDelivery =
    dispatchingInputDraft &&
    (observedInputDelivery === dispatchingInputDraft.commandId ||
      (selection &&
        dispatchingInputDraft.key === imageScope(selection.storeId, selection.session.id) &&
        (queuedInputs?.some(({ id }) => id === dispatchingInputDraft.commandId) ||
          pendingInputModels.some(
            ({ id, settled }) => id === dispatchingInputDraft.commandId && settled,
          ) ||
          displayMessages.some((message) =>
            savedNativeInput(
              message,
              dispatchingInputDraft.commandId,
              { storeId: selection.storeId, sessionId: selection.session.id },
              selection,
            ),
          ))));
  const displayedInputCommand = displayedInputDelivery
    ? dispatchingInputDraft?.commandId
    : undefined;
  useLayoutEffect(() => {
    if (displayedInputCommand && observedInputDelivery !== displayedInputCommand)
      setObservedInputDelivery(displayedInputCommand);
  }, [displayedInputCommand, observedInputDelivery]);
  const firstInputConfirmed = firstPublished || firstSaved || !!firstRun;
  // Keep the write and draft ownership until the IPC result. The spinner follows the
  // same observed input as the transcript and queue, even when that result is still pending.
  const sendLoading =
    sending &&
    !displayedInputDelivery &&
    !firstSendProgress?.created &&
    !(firstSendProgress?.commandId === firstSubmission?.commandId && firstInputConfirmed);
  const inputScope = preparing
    ? firstVisible && firstOpenPage.current === pageIntent.current
      ? firstSubmission.creation
      : undefined
    : selection && selected.current === selection.session.id
      ? { expectedStoreId: selection.storeId, sessionId: selection.session.id }
      : undefined;
  const inputScopeKey = inputScope && imageScope(inputScope.expectedStoreId, inputScope.sessionId);
  const latestInputId = inputScopeKey && latestInputCommands.current.get(inputScopeKey);
  const rejectedId = latestInputId ?? rejectedInputs.keys().next().value;
  const latestDelivery = pendingInputModels.find(({ id }) => id === latestInputId);
  const firstResult =
    firstVisible && latestInputId === firstSubmission.commandId && !firstRun
      ? firstSubmission.result
      : undefined;
  const failedBeforeRun =
    rejectedId !== undefined &&
    rejectedInputs.has(rejectedId) &&
    !runMessages.runs.some(
      (run) =>
        run.originCommandId === rejectedId &&
        run.originStoreId === inputScope?.expectedStoreId &&
        run.sessionId === inputScope?.sessionId,
    );
  let inputIssue: { id: string; phase: 'failed' | 'unknown'; reason?: string } | undefined;
  if (inputScope && !sending && !settingsOpen && !utilityView) {
    if (failedBeforeRun)
      inputIssue = { id: rejectedId, phase: 'failed', reason: rejectedInputs.get(rejectedId) };
    else if (
      (firstResult?.phase === 'failed' &&
        (!firstResult.worktree ||
          firstResult.worktree.status === 'created' ||
          firstResult.worktree.continuation?.switched)) ||
      (firstResult?.phase === 'unknown' && !firstSubmission?.worktree && !firstInputConfirmed)
    )
      inputIssue = {
        id: firstResult.commandId,
        phase: firstResult.phase,
        reason: firstResult.code,
      };
    else if (latestDelivery?.delivery === 'failed' || latestDelivery?.delivery === 'unknown')
      inputIssue = {
        id: latestDelivery.id,
        phase: latestDelivery.delivery,
        reason: inputDeliveries.get(latestDelivery.id)?.error,
      };
  }
  const inputIssueKey =
    inputIssue && JSON.stringify([inputScopeKey, inputIssue.id, inputIssue.phase]);
  const inputIssueText =
    inputIssue &&
    (firstSubmission?.worktree &&
    firstResult?.commandId === inputIssue.id &&
    !firstResult.worktree &&
    inputIssue.reason !== 'native_request_too_large'
      ? '未能启动工作树创建，草稿已保留。'
      : nativeInputErrorText(inputIssue.phase, inputIssue.reason));
  const previousInputIssue = useRef<string | undefined>(undefined);
  const shownInputIssues = useRef(new Set<string>());
  useEffect(() => {
    if (previousInputIssue.current === inputIssueKey) return;
    const previous = previousInputIssue.current;
    previousInputIssue.current = inputIssueKey;
    if (!inputIssueKey || shownInputIssues.current.has(inputIssueKey)) {
      if (previous) showInputError();
      return;
    }
    shownInputIssues.current.add(inputIssueKey);
    if (shownInputIssues.current.size > 256)
      shownInputIssues.current.delete(shownInputIssues.current.values().next().value!);
    showOperationMessage();
    showInputError(inputIssueText);
  }, [inputIssueKey, inputIssueText, showInputError, showOperationMessage]);
  const confirmedFirstReply = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    if (firstRun && (!firstRun.isActive || !executionUnconfirmed))
      confirmedFirstReply.current = firstInputIdentity;
  }, [firstRun, firstInputIdentity, executionUnconfirmed]);
  const pendingFirstReply =
    firstVisible &&
    !firstSubmission.worktree &&
    confirmedFirstReply.current !== firstInputIdentity &&
    (!firstSubmission.result ||
      firstSubmission.result.phase === 'sending' ||
      firstSubmission.result.phase === 'accepted' ||
      (firstPublished && firstSubmission.result.phase === 'unknown')) &&
    !rejectedInputs.has(firstSubmission.commandId) &&
    !state?.callerUnavailable &&
    !state?.backgroundUnavailable &&
    !directory?.unavailable &&
    executionObservation?.phase !== 'unavailable' &&
    historyState.phase !== 'unavailable' &&
    (!transcript.turnActivity || (firstRun && executionUnconfirmed && !executionOwner)) &&
    (!firstRun || firstRun.isActive)
      ? firstSubmission.commandId
      : undefined;
  const ordinaryReplyId =
    replyPreparation?.scope === inputScopeKey && replyPreparation?.generation === state?.generation
      ? replyPreparation?.commandId
      : undefined;
  const ordinaryDelivery = ordinaryReplyId ? inputDeliveries.get(ordinaryReplyId) : undefined;
  const ordinaryRun = ordinaryReplyId
    ? runMessages.runs.find(
        (run) =>
          run.originCommandId === ordinaryReplyId &&
          run.originStoreId === inputScope?.expectedStoreId &&
          run.sessionId === inputScope?.sessionId,
      )
    : undefined;
  const ordinaryReplyObserved =
    ordinaryRun &&
    (!ordinaryRun.isActive ||
      (transcript.turnActivity &&
        !executionUnconfirmed &&
        (!executionObservation ||
          (executionOwner === 'held' && scopedActiveRun?.id === ordinaryRun.id))));
  const ordinaryReplyFailed =
    ordinaryReplyId &&
    (ordinaryDelivery?.phase === 'failed' ||
      ordinaryDelivery?.phase === 'unknown' ||
      rejectedInputs.has(ordinaryReplyId));
  useLayoutEffect(() => {
    if (ordinaryReplyObserved || ordinaryReplyFailed)
      setReplyPreparation((reply) => (reply?.commandId === ordinaryReplyId ? undefined : reply));
  }, [ordinaryReplyObserved, ordinaryReplyFailed, ordinaryReplyId]);
  const pendingOrdinaryReply =
    ordinaryReplyId &&
    !preparing &&
    !ordinaryReplyObserved &&
    !ordinaryReplyFailed &&
    !state?.callerUnavailable &&
    !state?.backgroundUnavailable &&
    !directory?.unavailable &&
    executionObservation?.phase !== 'unavailable' &&
    historyState.phase !== 'unavailable' &&
    (!transcript.turnActivity || ordinaryRun?.isActive)
      ? ordinaryReplyId
      : undefined;
  const pendingReplyId =
    visibleFirstPreparation?.commandId ?? pendingFirstReply ?? pendingOrdinaryReply;
  const toolPresentation = useRef(new NativeToolPresentation());
  const creationHistory = useRef(new NativeAgentCreationHistory());
  const creationBatches = useMemo(
    () =>
      selection
        ? creationHistory.current.retain(
            JSON.stringify([
              state?.generation,
              selection.storeId,
              selection.session.id,
              selection.session.contextSelectionId,
              state?.historyEpoch,
            ]),
            nativeAgentCreationBatches(
              [
                ...new Map(
                  [...(historyState.window?.executions ?? []), ...(executionRecords ?? [])].map(
                    (execution) => [execution.id, execution],
                  ),
                ).values(),
              ],
              selection.storeId,
              selection.session.id,
            ),
          )
        : [],
    [
      executionRecords,
      historyState.window?.executions,
      selection,
      state?.generation,
      state?.historyEpoch,
    ],
  );
  const creationKeys = useMemo(
    () =>
      new Set(
        creationBatches.flatMap(({ toolKeys }) => toolKeys.filter((key) => key !== undefined)),
      ),
    [creationBatches],
  );
  const awaitingOpeningTurn = transcript.turnActivity?.awaitingAgentResultOpening
    ? transcript.turnActivity.turnId
    : undefined;
  const preparationWorktrees = useMemo(() => {
    const scope = preparing
      ? firstVisible && firstSubmission.worktree
        ? firstSubmission.creation
        : undefined
      : selection &&
          directory?.storeId === selection.storeId &&
          selected.current === selection.session.id
        ? { sessionId: selection.session.id, workspaceId: selection.session.workspaceId }
        : undefined;
    if (!scope) return [];
    // The tool action starts after the paired Service confirms its session.
    if (preparing && !firstWorktreeCreation && !worktreePreparationEnded(firstWorktreeStatus))
      return [];
    const rows = (state?.conversationWorktrees ?? []).filter(
      ({ workspaceId, sessionId }) =>
        workspaceId === scope.workspaceId && sessionId === scope.sessionId,
    );
    if (firstVisible && firstSubmission.worktree) {
      const result = firstSubmission.result;
      const worktree =
        result?.worktree ??
        (result?.phase === 'failed' || firstSubmission.continueFromWorktreeFailure
          ? undefined
          : {
              status: 'creating' as const,
              branch: firstSubmission.worktree.branch ?? worktreeHeadLabel,
            });
      if (worktree) {
        const index = rows.findIndex(({ commandId }) => commandId === firstSubmission.commandId);
        const localRow = {
          ...scope,
          ...worktree,
          commandId: firstSubmission.commandId,
          reason: result?.code,
        };
        if (index < 0) rows.push(localRow);
        else if (
          worktreeProgress(worktree.status) > worktreeProgress(rows[index]?.status) ||
          (worktree.continuation?.switched && !rows[index]?.continuation?.switched)
        )
          rows[index] = localRow;
        const activeIndex = index < 0 ? rows.length - 1 : index;
        const activeRow = rows[activeIndex];
        if (preparing && activeRow?.branch === 'HEAD' && activeRow.status !== 'created')
          rows[activeIndex] = {
            ...activeRow,
            branch: firstSubmission.worktree.branch ?? worktreeHeadLabel,
          };
      }
    }
    return rows;
  }, [
    preparing,
    firstVisible,
    firstSubmission,
    firstWorktreeCreation,
    firstWorktreeStatus,
    directory?.storeId,
    selection,
    state?.conversationWorktrees,
    worktreeHeadLabel,
  ]);
  const displayedFirstWorktree = preparationWorktrees.find(
    ({ commandId }) => commandId === firstSubmission?.commandId,
  );
  const displayedFirstWorktreeStatus = displayedFirstWorktree?.status;
  const firstWorktreeInputWithdrawn =
    !displayedFirstWorktree?.continuation &&
    worktreeWithdrawsInput(displayedFirstWorktreeStatus, displayedFirstWorktree?.reason);
  const worktreeStopCommand =
    preparing &&
    !utilityView &&
    firstVisible &&
    firstWorktreePending &&
    !firstSubmission.continueFromWorktreeFailure &&
    displayedFirstWorktreeStatus !== 'cleaning' &&
    displayedFirstWorktreeStatus !== 'cancelled' &&
    displayedFirstWorktreeStatus !== 'failed'
      ? firstSubmission.commandId
      : undefined;
  const editorScope =
    state && selection && selected.current === selection.session.id && !preparing
      ? {
          generation: state.generation,
          storeId: selection.storeId,
          sessionId: selection.session.id,
          viewSelection: selection.viewSelection ?? selection.viewGeneration,
          historyEpoch: state.historyEpoch ?? 0,
          contextSelectionId: selection.session.contextSelectionId,
        }
      : undefined;
  const messageEditor = useNativeMessageEditor(bridge, editorScope, showOperationMessage);
  const {
    acceptedTarget: accepted,
    draft: editDraft,
    acknowledge: acknowledgeMessageEdit,
  } = messageEditor;
  const submittedEdit =
    accepted ?? (editDraft?.sending || editDraft?.unknown ? editDraft : undefined);
  const editCommandId = accepted?.inputCommandId ?? editDraft?.commandId;
  const savedEdit =
    submittedEdit && editCommandId
      ? displayMessages.find((message) =>
          savedNativeInput(message, editCommandId, submittedEdit, selection),
        )
      : undefined;
  // History can publish the replacement before the View retires the old Run
  // facts. A history delta can also add the replacement before removing the old tail.
  const editedTailIds = useMemo(() => {
    const ids = new Set<string>();
    if (!submittedEdit || (!accepted && !savedEdit)) return ids;
    const cut = BigInt(submittedEdit.message.seq);
    const replacement = savedEdit && BigInt(savedEdit.seq);
    for (const message of displayMessages) {
      const seq = BigInt(message.seq);
      if (seq >= cut && (replacement === undefined || seq < replacement)) ids.add(message.id);
    }
    return ids;
  }, [submittedEdit, accepted, savedEdit, displayMessages]);
  const currentEditSelectionId = selection?.session.contextSelectionId;
  const editHistoryReady =
    savedEdit &&
    !editedTailIds.size &&
    currentEditSelectionId &&
    submittedEdit?.contextSelectionId !== currentEditSelectionId &&
    transcript.messages.some((row) => row.id === savedEdit.id);
  const pendingEdit = !editHistoryReady && (accepted || savedEdit) ? submittedEdit : undefined;
  const acceptedEditMessageId = pendingEdit && (savedEdit?.id ?? pendingEdit.message.id);
  useEffect(() => {
    if (accepted && editHistoryReady) acknowledgeMessageEdit(accepted.inputCommandId);
  }, [accepted, editHistoryReady, acknowledgeMessageEdit]);
  const messageModels = useMemo(() => {
    const creationUpper = executionObservation?.session.nextSeq ?? selection?.session.nextSeq;
    const knownExecutions = new Set(executionRecords?.map(({ id }) => id));
    // History can publish a receipt ahead of the fast execution reading.
    // Its original Model batch must decide whether the first Tool is standalone.
    const earlyCreations = new Set(
      creationUpper === undefined
        ? []
        : displayMessages
            .filter(
              (message) =>
                message.role === 'tool' &&
                !message.originMessage &&
                message.sessionId === selection?.session.id &&
                message.sourceIds?.length === 1 &&
                !knownExecutions.has(message.sourceIds[0]!) &&
                BigInt(message.seq) > BigInt(creationUpper),
            )
            .map(({ id }) => id),
    );
    const models =
      preparing &&
      (!worktreeInSession ||
        worktreeInSession.sessionId !== selection?.session.id ||
        worktreeInSession.expectedStoreId !== selection.storeId)
        ? []
        : toolPresentation.current.project(
            replyDisplayScope,
            transcript.messages.filter(
              (message) => message.toolName !== 'spawn_agent' || !earlyCreations.has(message.id),
            ),
            toolMessages.entries,
            awaitingOpeningTurn
              ? liveTools.filter(({ message }) => message.turnId !== awaitingOpeningTurn)
              : liveTools,
            {
              bridge,
              key: JSON.stringify([state?.generation, directory?.storeId ?? selection?.storeId]),
            },
            toolMessages.pendingMessageIds,
            creationKeys,
            {
              showPendingReceipts:
                !!savedToolSelection?.canReadHistoryPreviews &&
                !savedToolSelection.canReadConversationWindow,
            },
          );
    // Older saved inputs may identify their command only through the exact
    // local Run and sourceIds. Keep that proven alias across later refreshes.
    const inputsByMessage = new Map<string, string>();
    const inputRuns = new Map(selection?.runs.map((run) => [run.id, run]));
    for (const message of displayMessages) {
      const run = message.runId ? inputRuns.get(message.runId) : undefined;
      if (
        message.role === 'user' &&
        !message.originMessage &&
        message.sessionId === selection?.session.id &&
        run?.sessionId === selection?.session.id &&
        run?.originStoreId === selection?.storeId &&
        run?.originCommandId &&
        message.sourceIds?.includes(run.originCommandId)
      )
        inputsByMessage.set(message.id, run.originCommandId);
    }
    for (let index = 0; index < models.length; index++) {
      const model = models[index]!;
      const commandId = inputsByMessage.get(model.id);
      const original = inputQueue.guidanceAliases.get(model.presentationKey ?? commandId ?? '');
      if (original) models[index] = { ...model, presentationKey: original };
      else if (!model.presentationKey && commandId)
        models[index] = { ...model, presentationKey: commandId };
      if (
        firstHasAttachments &&
        firstWorktreeMessage?.id === model.id &&
        !firstWorktreeMessage.runId &&
        !model.hasAttachments
      )
        models[index] = { ...models[index]!, hasAttachments: true };
    }
    if (selection && executionRecords)
      insertNativePlanReviewHistory(
        models,
        displayMessages,
        executionRecords,
        selection.storeId,
        selection.session.id,
      );
    for (const message of displayMessages) {
      if (
        message.role !== 'user' ||
        message.inputKind !== 'interaction.answer' ||
        message.originMessage ||
        message.sessionId !== selection?.session.id ||
        !message.runId ||
        message.sourceIds?.length !== 2 ||
        message.sourceIds[0] !== message.originCommandId
      )
        continue;
      const key = nativeToolPresentationKey(
        selection.storeId,
        message.sessionId,
        message.runId,
        message.sourceIds[1]!,
      );
      const answerIndex = models.findIndex((model) => model.id === message.id);
      const planIndex = models.findIndex(
        (model) => model.toolName === 'planning.review' && model.presentationKey === key,
      );
      // The request was shown before the reply even if its ToolResult settled later.
      if (answerIndex >= 0 && planIndex > answerIndex)
        models.splice(answerIndex, 0, ...models.splice(planIndex, 1));
    }
    const guideModels = selection
      ? [...inputQueue.guidance.values()].map((guide) => ({
          ...nativePendingInputMessage(
            guide.id,
            {
              storeId: selection.storeId,
              sessionId: selection.session.id,
              targetRunId: guide.targetRunId,
              kind: guide.continuing ? 'input.follow_up' : 'input.steer',
              text: guide.text,
            },
            guide.phase,
            selection,
          ),
          hasAttachments: guide.hasAttachments,
        }))
      : [];
    const pendingMessages = [
      ...pendingInputModels.filter(
        (input) =>
          !inputQueue.guidance.has(input.id) &&
          (inputDeliveries.get(input.id)?.kind !== 'input.follow_up' || !!input.turnId),
      ),
      ...guideModels,
    ];
    const pendingIds = new Set(pendingMessages.map((input) => input.id));
    for (const input of pendingMessages) {
      const guide = inputQueue.guidance.get(input.id);
      if (input.delivery === 'failed' || (!guide && rejectedInputs.has(input.id) && !input.turnId))
        continue;
      // Run observation can arrive before persisted user history. Keep the
      // original input ahead of its own status, tool output and reply throughout.
      const delivery = inputDeliveries.get(input.id);
      const afterMessageId = guide ? guide.afterMessageId : delivery?.afterMessageId;
      const afterMessageIndex = afterMessageId
        ? models.findIndex((message) => message.id === afterMessageId)
        : -1;
      const previousCommandId = guide ? undefined : delivery?.afterInputCommandId;
      const savedPredecessor =
        previousCommandId && delivery
          ? displayMessages.find((message) =>
              savedNativeInput(message, previousCommandId, delivery, selection),
            )
          : undefined;
      const afterInputIndex = previousCommandId
        ? models.findIndex(
            (message) => message.id === previousCommandId || message.id === savedPredecessor?.id,
          )
        : -1;
      const afterIndex = Math.max(afterMessageIndex, afterInputIndex);
      const index =
        input.turnId && (!guide || afterIndex >= 0)
          ? models.findIndex(
              (message, index) =>
                index > afterIndex &&
                message.turnId === input.turnId &&
                !pendingIds.has(message.id),
            )
          : -1;
      if (index < 0) models.push(input);
      else models.splice(index, 0, input);
    }
    if (
      firstVisible &&
      !firstSaved &&
      (firstSubmission.result?.phase !== 'failed' ||
        (firstSubmission.worktreeSessionCreated &&
          displayedFirstWorktreeStatus === 'failed' &&
          historyState.phase === 'loading')) &&
      !firstWorktreeInputWithdrawn &&
      !rejectedInputs.has(firstSubmission.commandId)
    ) {
      const pending = nativePendingInputMessage(
        firstSubmission.commandId,
        {
          storeId: firstSubmission.creation.expectedStoreId,
          sessionId: firstSubmission.creation.sessionId,
          kind: 'run.start',
          text: firstSubmission.text,
        },
        !firstSubmission.worktree && firstInputConfirmed
          ? 'accepted'
          : (firstSubmission.result?.phase ?? 'sending'),
        selection,
      );
      const ownTurn = pending.turnId
        ? models.findIndex((model) => model.turnId === pending.turnId)
        : -1;
      // An explicit first-input retry keeps its created Session and earlier saved input.
      // Place the new attempt after that history, ahead of its own observed activity.
      const position =
        ownTurn >= 0 ? ownTurn : models.some((model) => model.role === 'user') ? models.length : 0;
      models.splice(position, 0, {
        ...pending,
        ...(firstSubmission.worktree ? { delivery: undefined } : {}),
        hasAttachments: firstHasAttachments,
      });
    }
    const visible = insertWorktreePreparation(
      visibleCompressionMessages(models),
      preparationWorktrees,
      (commandId, continuationCommandId) => {
        if (firstVisible && !firstSaved && firstSubmission.commandId === commandId)
          return commandId;
        return (
          selection &&
          displayMessages.find((message) => {
            const scope = { storeId: selection.storeId, sessionId: selection.session.id };
            return (
              savedNativeInput(message, commandId, scope, selection) ||
              (!!continuationCommandId &&
                savedNativeInput(message, continuationCommandId, scope, selection))
            );
          })?.id
        );
      },
    );
    if (!pendingEdit || !editCommandId) return groupNativeToolMessages(visible);
    const source = savedEdit ?? pendingEdit.message;
    const { text } = pendingEdit;
    const retained = visible.filter(
      (row) => row.id === source.id || !editedTailIds.has(row.reasoningSource ?? row.id),
    );
    const rows = retained.some((row) => row.id === source.id)
      ? retained
      : [...retained, desktopMessages([{ ...source, content: text, deferredText: undefined }])[0]!];
    const prefix = visibleEditPrefix(rows, source.id, text);
    return groupNativeToolMessages(
      prefix.map((row) =>
        row.id === source.id ? { ...row, presentationKey: editCommandId } : row,
      ),
    );
  }, [
    preparing,
    bridge,
    state?.generation,
    directory?.storeId,
    transcript.messages,
    awaitingOpeningTurn,
    executionObservation?.session.nextSeq,
    executionRecords,
    toolMessages.entries,
    toolMessages.pendingMessageIds,
    savedToolSelection?.canReadHistoryPreviews,
    savedToolSelection?.canReadConversationWindow,
    creationKeys,
    liveTools,
    pendingInputModels,
    inputDeliveries,
    inputQueue.guidance,
    inputQueue.guidanceAliases,
    rejectedInputs,
    replyDisplayScope,
    displayMessages,
    firstVisible,
    firstSaved,
    firstInputConfirmed,
    firstHasAttachments,
    firstWorktreeMessage,
    worktreeInSession,
    firstSubmission,
    displayedFirstWorktreeStatus,
    firstWorktreeInputWithdrawn,
    historyState.phase,
    preparationWorktrees,
    selection,
    pendingEdit,
    savedEdit,
    editCommandId,
    editedTailIds,
  ]);
  const pendingTraceToolTurns = toolPresentation.current.pendingTurns(
    transcript.messages,
    messageModels,
    toolMessages.pendingMessageIds,
  );
  const waitingForVisibleSavedTools =
    !!pendingTraceToolTurns?.size &&
    transcript.messages.some(
      ({ turnId, turnTerminalStatus }) =>
        turnId &&
        turnTerminalStatus &&
        turnTerminalStatus !== 'completed' &&
        pendingTraceToolTurns.has(turnId),
    );
  const messagesById = useMemo(() => {
    const values = new Map(displayMessages.map((message) => [message.id, message]));
    if (pendingEdit && !savedEdit) values.set(pendingEdit.message.id, pendingEdit.message);
    return values;
  }, [displayMessages, pendingEdit, savedEdit]);
  const toolFactsById = useMemo(
    () => new Map(toolMessages.entries.map((fact) => [fact.messageId, fact])),
    [toolMessages.entries],
  );
  const liveAgentWaits = useMemo(() => {
    const targets = new Map<string, readonly string[]>();
    for (const { message, execution } of liveTools) {
      if (message.toolName !== 'wait_agent_events') continue;
      const ids = nativeLiveAgentWaitDispatchIds(execution);
      if (ids) targets.set(message.id, ids);
    }
    for (const row of messageModels) {
      if (row.toolName !== 'wait_agent_events' || targets.has(row.id)) continue;
      const ids = toolPresentation.current.retainedAgentWaitDispatchIds(row);
      if (ids) targets.set(row.id, ids);
    }
    return targets;
  }, [liveTools, messageModels]);
  const childActivityForTool = useCallback(
    (row: DesktopMessage, fact: NativeToolMessageFact | undefined) => {
      const message = messagesById.get(row.id);
      return (
        (row.toolName === 'spawn_agent' && !message?.originMessage
          ? nativeAgentActivityForSpawn(environment.agentActivities, row.presentationKey)
          : undefined) ?? nativeAgentActivityForTool(environment.agentActivities, message, fact)
      );
    },
    [environment.agentActivities, messagesById],
  );
  const agentGroups = useMemo(() => {
    const factFor = (row: DesktopMessage) =>
      toolFactsById.get(row.id) ?? toolPresentation.current.retainedFact(row);
    return projectNativeAgentGroups(messageModels, {
      factFor,
      activityFor: (row) => childActivityForTool(row, factFor(row)),
      messageFor: (row) => messagesById.get(row.id),
      liveWaitTargets: liveAgentWaits,
      batches: creationBatches,
      activeTurn: executionUnconfirmed ? undefined : transcript.turnActivity?.turnId,
    });
  }, [
    creationBatches,
    childActivityForTool,
    executionUnconfirmed,
    liveAgentWaits,
    messageModels,
    messagesById,
    toolFactsById,
    transcript.turnActivity?.turnId,
  ]);
  const forkOrigin = selection?.forkOrigin;
  const forkAfter = useMemo(() => {
    if (!forkOrigin) return undefined;
    const upper = BigInt(forkOrigin.sourceUpperSeq);
    for (let index = agentGroups.messages.length - 1; index >= 0; index--) {
      const id = agentGroups.messages[index]!.id;
      if (id === acceptedEditMessageId) continue;
      const message = messagesById.get(id);
      if (message && BigInt(message.seq) <= upper) return id;
    }
    return undefined;
  }, [acceptedEditMessageId, agentGroups.messages, messagesById, forkOrigin]);
  const forkSourceDirectory =
    forkOrigin && selection && directory?.storeId === selection.storeId && !directory.unavailable
      ? directory
      : undefined;
  const forkSource = forkSourceDirectory?.sessions.find(
    (session) =>
      session.id === forkOrigin?.sourceSessionId &&
      session.workspaceId === selection?.session.workspaceId &&
      session.parentSessionId === null &&
      session.deletedAt === null,
  );
  const forkDivider: SessionPageProps['forkDivider'] =
    forkOrigin &&
    selected.current === selection?.session.id &&
    !preparing &&
    (forkAfter !== undefined || historyObservation === 'baseline')
      ? {
          afterMessageId: forkAfter ?? null,
          sourceUnavailable: !!forkSourceDirectory && !forkSource,
          onOpenSource:
            forkSource && !state?.callerUnavailable && !state?.backgroundUnavailable
              ? () => {
                  if (selected.current === selection?.session.id) enterConversation(forkSource.id);
                }
              : undefined,
        }
      : undefined;
  const waitingForAgents = executionUnconfirmed
    ? undefined
    : nativeAgentWaitRemaining(selection, transcript.turnActivity?.turnId);
  let standaloneAgentWait = waitingForAgents;
  if (selection && waitingForAgents && agentGroups.groupedWaits.size) {
    const groupedWaitKeys = new Set(
      messageModels
        .filter((row) => agentGroups.groupedWaits.has(row.id))
        .map((row) => row.presentationKey ?? row.id),
    );
    // The saved receipt can arrive before the live selection catches up.
    // Its group row still owns the waiting presentation for this execution.
    standaloneAgentWait = nativeAgentWaitRemaining(
      selection,
      transcript.turnActivity?.turnId,
      (id, runId) =>
        !groupedWaitKeys.has(
          nativeToolPresentationKey(selection.storeId, selection.session.id, runId, id),
        ),
    );
  }
  let latestFinalReply: (typeof messageModels)[number] | undefined;
  let latestReadableTurn: string | undefined;
  for (let index = messageModels.length - 1; index >= 0; index--) {
    const message = messageModels[index]!;
    if (message.role === 'assistant' || message.role === 'user')
      latestReadableTurn ??= message.turnId;
    if (
      message.role === 'assistant' &&
      message.finalReply &&
      message.settled &&
      (message.text || message.copyText)
    ) {
      latestFinalReply = message;
      break;
    }
  }
  const pendingFinalBody =
    latestFinalReply?.copyText === null
      ? messagesById.get(latestFinalReply.id)?.outputBody
      : undefined;
  const waitingForFirstReplyBody =
    selection?.canReadModelOutput &&
    transcriptComplete &&
    !transcriptUnavailable &&
    !transcript.turnActivity &&
    !pendingInputModels.length &&
    !state?.callerUnavailable &&
    !state?.backgroundUnavailable &&
    !directory?.unavailable &&
    pendingFinalBody?.complete &&
    pendingFinalBody.readAvailability !== 'unsupported' &&
    Number(pendingFinalBody.contentBytes) > 0 &&
    Number(pendingFinalBody.contentBytes) <= 64 * 1024;
  // Failed and stopped turns show their process by default. Give the original saved
  // tool rows the same bounded first-paint window as a short saved reply body.
  const waitingForFirstToolRows =
    waitingForVisibleSavedTools &&
    savedToolSelection?.canReadHistoryPreviews &&
    !savedToolSelection.viewLoading &&
    !savedToolSelection.permissionUnavailable &&
    !transcriptUnavailable &&
    !state?.callerUnavailable &&
    !state?.backgroundUnavailable &&
    !directory?.unavailable;
  const waitingForRecentToolRows =
    !!savedHistorySelection &&
    historyObservation === 'recent' &&
    latestReadableTurn !== undefined &&
    pendingTraceToolTurns?.has(latestReadableTurn);
  const historyIncludesPlanReview = useMemo(
    () =>
      executionRecords?.some(
        (execution) => execution.kind === 'tool' && execution.definitionId === 'planning.review',
      ) ||
      displayMessages.some(
        (message) =>
          message.inputKind === 'interaction.answer' ||
          message.toolCalls?.some((call) => call.name === 'planning.review'),
      ),
    [displayMessages, executionRecords],
  );
  const planReviewRows = new Map<string, string>();
  if (!preparing && selection) {
    const toolKeys = new Set(
      messageModels
        .filter((message) => message.toolName === 'planning.review')
        .map((message) => message.presentationKey),
    );
    for (const card of pendingPlanReviews) {
      const identity = questionDraftKey(card);
      const toolKey =
        card.definitionId === 'planning.review' && card.definitionVersion === '1' && card.runId
          ? nativeToolPresentationKey(
              card.originStoreId,
              card.sessionId,
              card.runId,
              card.executionId,
            )
          : undefined;
      if (toolKey && toolKeys.has(toolKey) && !planReviewRows.has(toolKey)) {
        planReviewRows.set(toolKey, identity);
      }
    }
  }
  const anchoredPlanReviews = new Set(planReviewRows.values());
  const renderInteraction = (
    interaction: Interaction,
    embedded: boolean,
    header?: ApprovalHeaderProps,
  ) => {
    if (!selection || !state) return null;
    const answerGeneration = state.generation;
    const answerView = viewIntent.current;
    const planReview = interaction.kind === 'plan_review';
    const sourceReview = isMcpSourceReview(interaction);
    const needsWorkspace =
      selection.workspaceUnavailable &&
      !canAnswerWithoutWorkspace(interaction, scopedActiveRun ? [scopedActiveRun] : []);
    const answerUnavailable =
      needsWorkspace ||
      (planReview && executionUnconfirmed) ||
      ((planReview || sourceReview) && (selection.viewLoading || selection.permissionUnavailable));
    const draftKey = questionDraftKey(interaction);
    const initialDraft = interactionDrafts.current.get(draftKey);
    const saveDraft = (entry: InteractionDraft) =>
      interactionDrafts.current.set(draftKey, {
        ...entry,
        storeId: interaction.originStoreId,
        sourceSessionId: interaction.sessionId,
        presentationSessionId: interaction.presentationSessionId,
        cardId: interaction.id,
      });
    const saved = state?.answerSubmissions?.find(
      (row) =>
        row.scope.storeId === interaction.originStoreId &&
        row.scope.sessionId === interaction.presentationSessionId &&
        row.interaction.id === interaction.id &&
        row.interaction.revision === interaction.revision,
    );
    const currentSubmission = state?.interactionSubmissions.find(
      (row) => questionDraftKey(row.interaction) === draftKey,
    );
    return (
      <InteractionCard
        compactApproval={embedded}
        inlinePlanReview={planReview}
        planAnswerPaused={planReview && !!answerUnavailable}
        sourceReviewAnswerPaused={sourceReview && !!answerUnavailable}
        planDocumentTarget={
          planReview && interaction.state === 'pending'
            ? (planDocuments.get(draftKey) ?? null)
            : undefined
        }
        planDocument={
          lastPlanDocument.current?.scope === planDocumentScope &&
          lastPlanDocument.current?.draftKey === draftKey
            ? lastPlanDocument.current
            : undefined
        }
        onPlanDocumentChange={
          planReview && planDocumentScope
            ? (change) => {
                const previous = lastPlanDocument.current;
                lastPlanDocument.current = {
                  ...(previous?.draftKey === draftKey && previous.scope === planDocumentScope
                    ? previous
                    : {}),
                  ...change,
                  scope: planDocumentScope,
                  cardId: interaction.id,
                  draftKey,
                  executionId: interaction.executionId,
                  request: interaction.request,
                  interaction,
                };
              }
            : undefined
        }
        key={draftKey}
        interaction={nativeMcpRegistrationQuestionCopy(
          nativeMcpLoginQuestionCopy(interaction, selection.storeId, selection.session.id),
          selection.storeId,
          selection.session.id,
        )}
        renderApproval={(props) => (
          <NativeApproval
            {...props}
            embedded={embedded}
            header={header}
            applicationPurpose={nativeApplicationApprovalPurpose(
              interaction,
              selection.executions,
              toolMessages.entries,
            )}
            disabled={
              props.disabled ||
              !!selection.viewLoading ||
              (!!selection.permissionUnavailable &&
                !(selection.workspaceUnavailable && !needsWorkspace)) ||
              !!needsWorkspace ||
              historyState.phase !== 'complete' ||
              !!directory?.unavailable
            }
            onAnswer={
              props.onAnswer
                ? async (card, answer) => {
                    if (isOrdinaryNativeApproval(card))
                      await approvalPresentation.submit(card, () => props.onAnswer!(card, answer));
                    else await report(() => Promise.resolve(props.onAnswer!(card, answer)));
                  }
                : undefined
            }
          />
        )}
        onReadAttachment={attachmentReader}
        submission={
          saved
            ? { phase: saved.phase, commandId: saved.request.commandId }
            : currentSubmission
              ? {
                  phase: currentSubmission.phase,
                  commandId: currentSubmission.intent.commandId,
                  error: currentSubmission.error,
                }
              : undefined
        }
        initialQuestionDraft={initialDraft?.kind === 'question' ? initialDraft.draft : undefined}
        onQuestionDraftChange={(draft) => saveDraft({ kind: 'question', draft })}
        initialPlanDraft={initialDraft?.kind === 'plan_review' ? initialDraft.draft : undefined}
        onPlanDraftChange={(draft) => saveDraft({ kind: 'plan_review', draft })}
        onAnswer={
          answerUnavailable && !planReview && !sourceReview
            ? undefined
            : async (_card, answer) => {
                const backgroundQuestion = isNativeAskUserQuestion(interaction);
                if (
                  answerUnavailable ||
                  ((planReview || sourceReview || backgroundQuestion) &&
                    (generation.current !== answerGeneration ||
                      viewIntent.current !== answerView ||
                      selected.current !== selection.session.id))
                ) {
                  if (backgroundQuestion) return;
                  throw new ClientError('interaction_observation_changed');
                }
                const request = {
                  method: 'interaction.answer',
                  generation: generation.current,
                  interactionId: interaction.id,
                  revision: interaction.revision,
                  answer,
                } as const;
                if (backgroundQuestion) {
                  const epoch = readLifecycle.current.epoch;
                  setDispatchingQuestions((previous) => new Set(previous).add(draftKey));
                  const showFailure = () => {
                    if (
                      isCurrentRead(answerGeneration, epoch, answerView) &&
                      selected.current === selection.session.id
                    )
                      showOperationMessage('回答未保存，可以停止当前任务。');
                  };
                  void (async () => {
                    try {
                      const result = await bridge.request(request);
                      if (result && 'status' in result && result.status === 'rejected')
                        showFailure();
                    } catch (cause) {
                      if (
                        cause instanceof Error &&
                        /\b(?:interaction_observation_changed|interaction_answer_invalid|interaction_scope_mismatch|interaction_scope_denied|attachment_not_loaded|answer_scope_unavailable|workspace_identity_unavailable)$/.test(
                          cause.message,
                        )
                      )
                        showFailure();
                    } finally {
                      // Keep the dismissal until Main owns the submitted card or the read recovers.
                      await refresh()
                        .then(() => {
                          setDispatchingQuestions((previous) => {
                            if (!previous.has(draftKey)) return previous;
                            const next = new Set(previous);
                            next.delete(draftKey);
                            return next;
                          });
                        })
                        .catch(() => {});
                    }
                  })();
                  return;
                }
                try {
                  await bridge.request(request);
                } finally {
                  // Observation failure cannot turn a saved answer into a retryable failure.
                  if (planReview || sourceReview) await refresh().catch(() => {});
                  else if (isOrdinaryNativeApproval(interaction)) void refresh().catch(() => {});
                }
                if (!planReview && !sourceReview && !isOrdinaryNativeApproval(interaction))
                  await refresh();
              }
        }
      />
    );
  };
  const interactionCards =
    selection && state ? (
      <NativeApprovalGroup
        interactions={footerInteractions ?? []}
        storeId={selection.storeId}
        rootSessionId={
          selection.session.rootSessionId ??
          (!selection.session.parentSessionId ? selection.session.id : '')
        }
        owners={environment.approvalOwners}
        priority={
          footerInteractions?.some(isOrdinaryNativeApproval)
            ? nativeApprovalPriority(selection)
            : undefined
        }
        renderInteraction={renderInteraction}
      />
    ) : undefined;
  const renderPermissionGrants = () => (
    <>
      {selection && (
        <PermissionGrantsPanel
          facts={
            grantFacts?.page.sessionId === selection.session.id &&
            grantFacts.page.storeId === selection.storeId
              ? grantFacts
              : undefined
          }
          busy={(state?.grantSubmissions ?? []).some((value) =>
            ['saved', 'submitting', 'unknown'].includes(value.phase),
          )}
          onRead={selection.canReadPermissionGrants ? () => readGrants() : undefined}
          onNext={
            grantFacts?.page.nextAfterSeq !== null && grantFacts
              ? () => readGrants(true)
              : undefined
          }
          onClear={
            selection.canReadPermissionGrants && grantFacts
              ? async (observationId) => {
                  const current = generation.current,
                    nonce = viewIntent.current;
                  try {
                    await bridge.request({
                      method: 'grants.clear',
                      generation: current,
                      observationId,
                    });
                  } finally {
                    if (current === generation.current && nonce === viewIntent.current)
                      setGrantFacts(undefined);
                  }
                  await refresh();
                }
              : undefined
          }
        />
      )}
      {(state?.grantSubmissions ?? []).map((submission) => (
        <section key={submission.intent.commandId} aria-label="原授权清除选择">
          <div>
            <p>
              原会话 {submission.sessionId} · 工作区 {submission.workspaceId} · 原存储{' '}
              {submission.intent.expectedStoreId} · 授权版本 {submission.intent.ifRevision}
            </p>
          </div>
          <PermissionSubmissionStatus
            submission={{
              commandId: diagnostics ? submission.intent.commandId : '当前操作',
              phase: submission.phase,
              error: submission.error,
            }}
          />
          {submission.phase === 'unknown' && (
            <NativeButton
              type="button"
              onClick={() =>
                void report(async () => {
                  await bridge.request({
                    method: 'lookupGrant',
                    generation: generation.current,
                    commandId: submission.intent.commandId,
                  });
                  await refresh();
                })
              }
            >
              查询原授权清除选择
            </NativeButton>
          )}
        </section>
      ))}
    </>
  );
  const renderSessionTools = () => (
    <section id="native-session-tools" aria-label="会话与任务">
      <header>
        <h2>会话与任务</h2>
      </header>
      {selection && state && (
        <details
          data-interaction-history
          onToggle={(event) => setInteractionHistoryOpen(event.currentTarget.open)}
        >
          <summary>交互记录</summary>
          {interactionHistoryOpen && (
            <NativeInteractionHistory
              bridge={bridge}
              generation={state.generation}
              selection={selection}
              historyEpoch={state.historyEpoch ?? 0}
            />
          )}
        </details>
      )}
      <details>
        <summary>目录与已保存草稿</summary>
        <section aria-label="工作区与会话">
          <h2>已读取的工作区与会话</h2>
          <NativeButton
            type="button"
            onClick={() =>
              void write(async () => {
                await bridge.request({
                  method: 'workspace.pick',
                  generation: generation.current,
                });
                await readDirectory();
              })
            }
          >
            选择本地项目
          </NativeButton>
          <NativeButton type="button" onClick={() => void report(readDirectory)}>
            重新读取目录
          </NativeButton>
          <NativeButton
            type="button"
            onClick={() =>
              void report(async () => {
                const value = await bridge.request({
                  method: 'draft.list',
                  generation: generation.current,
                });
                if (value && 'drafts' in value) setSavedDrafts(value);
              })
            }
          >
            读取已保存草稿
          </NativeButton>
          {savedDrafts?.drafts.map((saved) => (
            <NativeButton
              type="button"
              key={saved.id}
              onClick={() =>
                void report(async () => {
                  const value = await bridge.request({
                    method: 'draft.original',
                    generation: generation.current,
                    draftId: saved.id,
                  });
                  if (value && 'content' in value && 'revision' in value) setOriginalDraft(value);
                })
              }
            >
              {diagnostics
                ? `草稿 ${saved.rootSessionId} · 修订 ${saved.revision}`
                : '读取已保存草稿'}
            </NativeButton>
          ))}
          {savedDrafts?.nextId && (
            <NativeButton
              type="button"
              onClick={() =>
                void report(async () => {
                  const value = await bridge.request({
                    method: 'draft.list',
                    generation: generation.current,
                    afterId: savedDrafts.nextId!,
                  });
                  if (value && 'drafts' in value) setSavedDrafts(value);
                })
              }
            >
              下一页草稿
            </NativeButton>
          )}
          {originalDraft && (
            <section aria-label="原关联草稿">
              <p>
                {originalDraft.association === 'current'
                  ? '原关联仍有效；此处仅阅读已保存文本。'
                  : '原关联不可用，文本已保留，没有绑定当前会话。'}
              </p>
              <p>
                {diagnostics
                  ? `原会话 ${originalDraft.rootSessionId} · 修订 ${originalDraft.revision}`
                  : '已保存的原关联草稿'}
              </p>
              <textarea aria-label="保留的原关联草稿" value={originalDraft.content} readOnly />
              <NativeButton type="button" onClick={() => setOriginalDraft(undefined)}>
                关闭草稿阅读
              </NativeButton>
            </section>
          )}
          {state?.creationSubmissions
            .filter((submission) => diagnostics || submission.phase !== 'created')
            .map((submission) => (
              <section key={submission.input.commandId} aria-label="会话创建意图">
                <p>
                  {diagnostics ? `原会话 ${submission.input.sessionId} · 创建` : '创建会话：'}
                  {submission.phase === 'pending'
                    ? '正在提交'
                    : submission.phase === 'unknown'
                      ? '结果待核实'
                      : submission.phase === 'created'
                        ? '已确认'
                        : '被拒绝'}
                </p>
                <NativeDiagnostic>
                  <p>
                    原创建命令 {submission.input.commandId} · 原工作区{' '}
                    {submission.input.workspaceId}
                  </p>
                </NativeDiagnostic>
                <p>{submission.code}</p>
                {(submission.phase === 'unknown' || submission.phase === 'pending') && (
                  <NativeButton
                    type="button"
                    disabled={pending}
                    onClick={() =>
                      void write(async () => {
                        await bridge.request({
                          method: 'lookupCreation',
                          generation: generation.current,
                          commandId: submission.input.commandId,
                        });
                        apply(
                          await bridge.request({
                            method: 'state',
                            generation: generation.current,
                          }),
                        );
                        await readDirectory();
                      })
                    }
                  >
                    核实原创建命令
                  </NativeButton>
                )}
              </section>
            ))}
        </section>
      </details>
      {state && directory && (
        <NativeBackgroundPanel
          bridge={bridge}
          generation={state.generation}
          storeId={directory.storeId}
          unavailable={state.backgroundUnavailable ?? false}
          onChanged={refresh}
        />
      )}
      {selection && state && (
        <section aria-label="当前会话详情">
          {modelInputPort && (
            <ModelInputs
              key={`${state.generation}/${selection.storeId}/${selection.session.id}/${modelInputTarget?.revision ?? 0}`}
              client={modelInputPort}
              storeId={selection.storeId}
              sessionId={selection.session.id}
              window={window}
              initialExecutionId={modelInputTarget?.executionId}
            />
          )}
          <section aria-label={diagnostics ? 'Runtime logs' : '执行记录'}>
            <h2>{diagnostics ? 'Runtime logs · 已保存执行' : '执行记录'}</h2>
            <p>
              {diagnostics
                ? '此处是已保存执行的有限投影，不是全部 Runtime 事件。'
                : '查看已保存的执行状态与结果。'}
            </p>
            {selection.executions.map((execution) => (
              <details
                key={`${state.generation}/${selection.viewSelection}/${state.historyEpoch}/${selection.storeId}/${selection.session.id}/${execution.id}`}
                onToggle={(event) => {
                  const identity = `${state.generation}/${selection.viewSelection}/${state.historyEpoch}/${selection.storeId}/${selection.session.id}`,
                    open = event.currentTarget.open;
                  setExpandedExecutions((old) => {
                    const ids = new Set(old.identity === identity ? old.ids : []);
                    if (open) ids.add(execution.id);
                    else ids.delete(execution.id);
                    return { identity, ids };
                  });
                }}
              >
                <summary>
                  {execution.definitionId} · {execution.status}
                </summary>
                <NativeDiagnostic>
                  <p>
                    原执行 {execution.id} · kind {execution.kind}
                  </p>
                </NativeDiagnostic>
                {execution.kind === 'model' && selection.canReadModelInput && (
                  <NativeButton
                    type="button"
                    onClick={() =>
                      setModelInputTarget((previous) => ({
                        executionId: execution.id,
                        revision: (previous?.revision ?? 0) + 1,
                      }))
                    }
                  >
                    检查原 Model 输入{diagnostics ? ` · ${execution.id}` : ''}
                  </NativeButton>
                )}
                {execution.kind === 'job' &&
                  !selection.session.parentSessionId &&
                  !selection.interactions.some(
                    (card) => card.kind === 'question' && card.state === 'pending',
                  ) &&
                  ['planned', 'dispatching', 'running'].includes(execution.status) && (
                    <NativeButton
                      type="button"
                      disabled={pending}
                      onClick={() =>
                        void report(async () => {
                          const commandId = crypto.randomUUID();
                          await bridge.request({
                            method: 'caller.prepare',
                            generation: generation.current,
                            sessionId: selection.session.id,
                            intent: {
                              kind: 'execution.cancel',
                              expectedStoreId: selection.storeId,
                              commandId,
                              executionId: execution.id,
                            },
                          });
                          await bridge.request({
                            method: 'caller.submit',
                            generation: generation.current,
                            commandId,
                          });
                          await refresh();
                        })
                      }
                    >
                      停止原 Job{diagnostics ? ` · ${execution.id}` : ''}
                    </NativeButton>
                  )}
                {execution.kind === 'job' &&
                  expandedExecutions.identity ===
                    `${state.generation}/${selection.viewSelection}/${state.historyEpoch}/${selection.storeId}/${selection.session.id}` &&
                  expandedExecutions.ids.has(execution.id) && (
                    <NativeJobOutputPanel
                      bridge={bridge}
                      generation={state.generation}
                      selection={selection}
                      historyEpoch={state.historyEpoch ?? 0}
                      executionId={execution.id}
                    />
                  )}
                {selection.canReadHistoryPreviews ? (
                  expandedExecutions.identity ===
                    `${state.generation}/${selection.viewSelection}/${state.historyEpoch}/${selection.storeId}/${selection.session.id}` &&
                  expandedExecutions.ids.has(execution.id) && (
                    <NativeExecutionResultRead
                      key={execution.resultRevision}
                      bridge={bridge}
                      generation={state.generation}
                      viewSelection={selection.viewSelection ?? selection.viewGeneration}
                      historyEpoch={state.historyEpoch ?? 0}
                      executionId={execution.id}
                      resultRevision={execution.resultRevision}
                      model={execution.kind === 'model'}
                    />
                  )
                ) : (
                  <NativeExecutionResult
                    result={execution.result}
                    model={execution.kind === 'model'}
                  />
                )}
              </details>
            ))}
          </section>
          {!hasPendingInteraction && interactionCards}
          {selection.interactionsAfterId !== null && (
            <NativeButton
              type="button"
              disabled={pending}
              onClick={() => {
                const original = selection,
                  nonce = viewIntent.current,
                  current = generation.current;
                void report(async () => {
                  let value: NativeResult;
                  try {
                    value = await bridge.request({
                      method: 'interactions.next',
                      generation: current,
                      viewGeneration: original.viewGeneration,
                      afterId: original.interactionsAfterId!,
                    });
                  } catch (error) {
                    if (
                      nonce === viewIntent.current &&
                      current === generation.current &&
                      selected.current === original.session.id
                    )
                      throw error;
                    return;
                  }
                  if (
                    nonce === viewIntent.current &&
                    current === generation.current &&
                    selected.current === original.session.id
                  )
                    apply(value);
                });
              }}
            >
              下一页待决请求（替换当前窗口）
            </NativeButton>
          )}
          <NativeButton
            type="button"
            onClick={() =>
              void report(() =>
                bridge.request({
                  method: 'interactions.close',
                  generation: generation.current,
                  viewGeneration: selection.viewGeneration,
                }),
              )
            }
          >
            停止读取待决后页
          </NativeButton>
          {selection.permissionUnavailable && (
            <p role="status">权限事实暂不可核实。权限操作只读；已有选择仍按原身份保留。</p>
          )}
          {selection.permissionUnavailable && (
            <NativeButton
              type="button"
              disabled={pending}
              onClick={() =>
                void report(async () => {
                  apply(
                    await bridge.request({
                      method: 'permission.refresh',
                      generation: generation.current,
                    }),
                  );
                })
              }
            >
              重新核实权限事实
            </NativeButton>
          )}
          <PermissionPanel
            facts={selection.permissions}
            busy={
              pending ||
              state.permissionSubmissions.some((value) =>
                ['saved', 'submitting', 'unknown'].includes(value.phase),
              )
            }
            onSetMode={
              selection.permissions?.trust.trusted
                ? async (mode, makeDefault) => {
                    await setPermissionMode(mode, makeDefault);
                    await refresh();
                  }
                : undefined
            }
            onSetTrust={
              selection.permissions
                ? async (trusted) => {
                    await bridge.request({
                      method: 'permission.trust',
                      generation: generation.current,
                      observationId: selection.permissions!.observationId,
                      trusted,
                    });
                    await refresh();
                  }
                : undefined
            }
            onRefresh={async () => {
              apply(
                await bridge.request({
                  method: 'permission.refresh',
                  generation: generation.current,
                }),
              );
            }}
          />
          <NativeRecoveryView
            bridge={bridge}
            generation={state.generation}
            selection={selection}
            submissions={state.recoverySubmissions}
            modelSelection={selectedModelForCheckpoint}
            onRefresh={refresh}
          />
          <NativeContextView
            bridge={bridge}
            generation={state.generation}
            selection={selection}
            submissions={state.contextSubmissions}
            compressionSubmissions={state.compressionSubmissions}
            compressionModel={confirmedNextModel}
            compressionModelUnavailable={!!selectedModelId && !confirmedNextModel}
            onInspectModel={(executionId) =>
              setModelInputTarget({ executionId, revision: Date.now() })
            }
            onRefresh={refresh}
          />
          {renderPermissionGrants()}
        </section>
      )}
      {bridge && state && <NativeCallerView bridge={bridge} state={state} onRefresh={refresh} />}
      {(state?.inputSubmissions ?? [])
        .filter(
          (submission) =>
            diagnostics ||
            ['submitting', 'unknown', 'accepted'].includes(submission.phase) ||
            !!submission.error ||
            !!submission.run?.isActive,
        )
        .map((submission) => (
          <div key={submission.intent.commandId}>
            <p>
              {diagnostics
                ? `原命令 ${submission.intent.commandId}：${submission.phase}`
                : `提交状态：${submission.phase}`}
            </p>
            {(diagnostics ||
              ['submitting', 'unknown', 'accepted'].includes(submission.phase) ||
              !!submission.run?.isActive) && (
              <NativeButton
                type="button"
                onClick={() =>
                  void report(async () => {
                    await bridge.request({
                      method: 'lookupInput',
                      generation: generation.current,
                      commandId: submission.intent.commandId,
                    });
                    await refresh();
                  })
                }
              >
                查询原命令
              </NativeButton>
            )}
            {submission.error && <p role="alert">{submission.error}</p>}
            {(diagnostics ||
              ['submitting', 'unknown', 'accepted'].includes(submission.phase) ||
              !!submission.run?.isActive) &&
              submission.intent.kind !== 'command.cancel' &&
              !(
                selection?.storeId === submission.intent.expectedStoreId &&
                selection.session.id === submission.sessionId &&
                selection.interactions.some(
                  (card) => card.kind === 'question' && card.state === 'pending',
                )
              ) && (
                <NativeButton
                  type="button"
                  onClick={() =>
                    void report(async () => {
                      await bridge.request({
                        method: 'cancelInput',
                        generation: generation.current,
                        commandId: submission.intent.commandId,
                      });
                      await refresh();
                    })
                  }
                >
                  停止原命令
                </NativeButton>
              )}
          </div>
        ))}
      {state?.answerUnavailable && <p role="status">原答复私有记录不可用；不发送新的答复。</p>}
      {(state?.answerSubmissions ?? [])
        .filter(
          (submission) =>
            diagnostics ||
            (submission.interaction.kind !== 'question' && submission.phase !== 'accepted'),
        )
        .map((submission) => (
          <div key={submission.request.commandId}>
            <p>
              {diagnostics ? (
                <>
                  持久原答复 {submission.request.commandId}：{submission.phase} · Store{' '}
                  {submission.scope.storeId} · Session {submission.scope.sessionId} · Interaction{' '}
                  {submission.interaction.id} · revision {submission.request.expectedRevision} ·{' '}
                  {submission.association}
                </>
              ) : (
                <>答复状态：{submission.phase}</>
              )}
            </p>
            <NativeButton
              type="button"
              onClick={() =>
                void report(async () => {
                  try {
                    await bridge.request({
                      method: 'lookupInteraction',
                      generation: generation.current,
                      commandId: submission.request.commandId,
                    });
                  } finally {
                    await refresh();
                  }
                })
              }
            >
              只查原答复
              {diagnostics ? ` · ${submission.request.commandId}` : ''}
            </NativeButton>
          </div>
        ))}
      {(state?.interactionSubmissions ?? [])
        .filter(
          (submission) =>
            diagnostics ||
            (!isNativeAskUserQuestion(submission.interaction) &&
              !['accepted', 'applied'].includes(submission.phase)),
        )
        .filter(
          (submission) =>
            !state?.answerSubmissions?.some(
              (row) => row.request.commandId === submission.intent.commandId,
            ),
        )
        .map((submission) => (
          <div key={submission.intent.commandId}>
            <p>
              {diagnostics
                ? `答复原命令 ${submission.intent.commandId}：${submission.phase}`
                : `答复状态：${submission.phase}`}
            </p>
            {submission.phase === 'unknown' && (
              <NativeButton
                type="button"
                onClick={() =>
                  void report(async () => {
                    await bridge.request({
                      method: 'lookupInteraction',
                      generation: generation.current,
                      commandId: submission.intent.commandId,
                    });
                    await refresh();
                  })
                }
              >
                查询原答复
              </NativeButton>
            )}
          </div>
        ))}
      {(state?.permissionSubmissions ?? []).map((submission) => (
        <div key={submission.intent.commandId}>
          <NativeDiagnostic>
            <p>
              权限原会话 {submission.sessionId} · 根范围 {submission.rootSessionId} · 工作区{' '}
              {submission.workspaceId} · Store {submission.intent.expectedStoreId}
            </p>
          </NativeDiagnostic>
          <PermissionSubmissionStatus
            submission={{
              commandId: diagnostics ? submission.intent.commandId : '当前操作',
              phase: submission.phase,
              error: submission.error,
            }}
          />
          {submission.phase === 'unknown' && (
            <NativeButton
              type="button"
              onClick={() =>
                void report(async () => {
                  await bridge.request({
                    method: 'lookupPermission',
                    generation: generation.current,
                    commandId: submission.intent.commandId,
                  });
                  await refresh();
                })
              }
            >
              查询原权限选择
            </NativeButton>
          )}
        </div>
      ))}

      <NativeFileRecoveryPanel
        bridge={bridge}
        generation={state?.generation ?? generation.current}
        selection={selection}
        submissions={state?.fileRecoverySubmissions ?? []}
        onRefresh={refresh}
        onSelect={select}
      />
      <NativeSessionPanel
        bridge={bridge}
        generation={state?.generation ?? generation.current}
        selection={selection}
        submissions={state?.sessionSubmissions ?? []}
        onRefresh={async () => {
          await readDirectory();
          await refresh();
        }}
        onSelect={select}
      />
    </section>
  );
  const workspaceModels = useNativeTurnNotifications(
    bridge,
    state?.generation ?? generation.current,
    directory,
    directory
      ? directoryProjection.project(
          directory,
          selection,
          state?.directory?.storeId === directory.storeId && !state.backgroundUnavailable
            ? state.conversationWorktrees
            : undefined,
          manualCompressionStarting || manualCompressionObserved
            ? selection?.session.id
            : undefined,
        )
      : [],
    !preparing &&
      !utilityView &&
      !settingsOpen &&
      selected.current === selection?.session.id &&
      historyState.phase !== 'unavailable'
      ? selection
      : undefined,
  );
  const loadedWorkspaces = useMemo(
    () =>
      workspaceModels.filter(
        (workspace) => workspace.state === 'loaded' && !isProjectlessWorkspace(workspace.id),
      ),
    [workspaceModels],
  );
  const rawSidebarWorkspaces = useMemo(() => {
    if (!firstTitleScope || !initialFirstTitle) return workspaceModels;
    const saved = directory?.sessions.find(
      (session) =>
        session.id === firstTitleScope.sessionId &&
        session.workspaceId === firstTitleScope.workspaceId,
    );
    if (saved?.title || saved?.deletedAt) return workspaceModels;
    return workspaceModels.map((workspace) => {
      if (workspace.id !== firstTitleScope.workspaceId) return workspace;
      const published = workspace.sessions.some(
        (session) => session.sessionId === firstTitleScope.sessionId,
      );
      if (published)
        return {
          ...workspace,
          sessions: workspace.sessions.map((session) =>
            session.sessionId === firstTitleScope.sessionId
              ? { ...session, displayName: initialFirstTitle }
              : session,
          ),
        };
      if (!pendingFirstRow) return workspace;
      return {
        ...workspace,
        sessions: [
          {
            sessionId: pendingFirstRow.sessionId,
            displayName: initialFirstTitle,
            status: 'idle',
            pendingFirstSend: true,
          },
          ...workspace.sessions,
        ],
      };
    });
  }, [workspaceModels, pendingFirstRow, firstTitleScope, initialFirstTitle, directory?.sessions]);
  const sidebarWorkspaces = useMemo(() => {
    const projects = rawSidebarWorkspaces.filter(({ id }) => !isProjectlessWorkspace(id));
    const sessions = rawSidebarWorkspaces
      .filter(({ id }) => isProjectlessWorkspace(id))
      .flatMap((workspace) => workspace.sessions);
    if (
      pendingFirstRow &&
      initialFirstTitle &&
      isProjectlessWorkspace(pendingFirstRow.workspaceId) &&
      !sessions.some(({ sessionId }) => sessionId === pendingFirstRow.sessionId)
    )
      sessions.unshift({
        sessionId: pendingFirstRow.sessionId,
        displayName: initialFirstTitle,
        status: 'idle',
        pendingFirstSend: true,
      });
    return sessions.length
      ? [
          ...projects,
          {
            id: projectlessDraftWorkspace,
            label: projectlessWorkspaceLabel,
            projectless: true,
            sessions,
            sessionCount: sessions.length,
            state: 'loaded' as const,
          },
        ]
      : projects;
  }, [rawSidebarWorkspaces, pendingFirstRow, initialFirstTitle]);
  const firstHeaderTitle =
    firstTitleScope && (firstVisible || firstSidebarSelection === firstTitleScope.sessionId)
      ? (sidebarWorkspaces
          .find((workspace) => workspace.id === preparationWorkspaceId(firstTitleScope.workspaceId))
          ?.sessions.find((session) => session.sessionId === firstTitleScope.sessionId)
          ?.displayName ?? initialFirstTitle)
      : undefined;
  const scheduledTaskProps = useNativeScheduledTasks({
    bridge,
    generation: state?.generation ?? 0,
    storeId: directory?.storeId,
    active: primaryUtility === 'scheduled',
    canStartProjectless: directory?.canStartProjectless,
    viewedTaskId:
      scheduledDetail?.storeId === directory?.storeId ? scheduledDetail?.taskId : undefined,
    revision: settingsRevision,
    workspaces: loadedWorkspaces,
    sessionDirectory: directory,
    onOpen: async (sessionId) => {
      try {
        await select(sessionId, true, 'scheduled');
      } catch {
        throw Error('scheduled_run_session_unavailable');
      }
    },
  });
  const scheduledDetailId =
    primaryUtility === 'scheduled' &&
    scheduledDetail &&
    scheduledDetail.storeId === searchStore &&
    scheduledTaskProps.tasks.some((task) => task.id === scheduledDetail.taskId)
      ? scheduledDetail.taskId
      : undefined;
  useLayoutEffect(() => {
    if (primaryUtility === 'scheduled' && scheduledDetail && scheduledDetailId === undefined) {
      scheduledOpenPage.current = undefined;
      setScheduledDetail(undefined);
    }
  }, [primaryUtility, scheduledDetail, scheduledDetailId]);
  const pageHistory = useNativePageHistory(
    nativeWindow && startup === 'ready' ? searchStore : undefined,
    primaryUtility ?? (preparationPage ? 'new' : 'conversation'),
    utilityView
      ? scheduledDetailId
      : preparationPage
        ? newWorkspace
        : (worktreeInSession?.sessionId ??
          frame.pendingSessionId ??
          (selection?.storeId === searchStore ? selection?.session.id : undefined)),
    pageIntent.current,
  );
  const isEditingMessage = (id: string) => messageEditor.draft?.messageId === id;
  const renderNativeAttachments: NonNullable<SessionPageProps['renderMessageAttachments']> = (
    model,
  ) => {
    const message = messagesById.get(model.id);
    if (model.role === 'user' && !message?.images?.length && !message?.files?.length) {
      const firstPending =
        firstVisible &&
        ((!firstSaved && model.id === firstSubmission.commandId) ||
          (firstWorktreeMessage?.id === model.id && !firstWorktreeMessage.runId));
      const failedWorktree = preparationWorktrees.find(
        (row) => row.commandId === (model.presentationKey ?? model.id) && row.status === 'failed',
      );
      if (failedWorktree)
        return (
          <NativePendingAttachments
            failed
            files={firstPending ? firstSubmission.files : undefined}
            images={failedWorktree.failedImages}
          />
        );
      if (firstPending)
        return (
          <NativePendingAttachments
            files={
              firstSubmission.files ??
              (firstSubmission.imageScope
                ? imageDrafts.files(firstSubmission.imageScope)
                : undefined)
            }
            images={
              firstSubmission.images ??
              (firstSubmission.imageScope ? imageDrafts.get(firstSubmission.imageScope) : undefined)
            }
          />
        );
    }
    const delivery = inputDeliveries.get(model.id);
    if (delivery && !messagesById.has(model.id))
      return <NativePendingAttachments files={delivery.files} images={delivery.images} />;
    if (!message || !selection || !state) return null;
    return (
      <NativeUserImages
        bridge={bridge}
        previews={imageDrafts.previews}
        generation={state.generation}
        viewSelection={selection.viewSelection ?? selection.viewGeneration}
        historyEpoch={state.historyEpoch ?? 0}
        message={message}
        openFile={outputFiles.openUpload}
        localFileReferences={state.localFileReferences}
        readAvailable={
          !selection.viewLoading && historyState.phase === 'complete' && !directory?.unavailable
        }
      />
    );
  };
  const messageFileRootUri =
    selection && directory?.storeId === selection.storeId && !directory.unavailable
      ? directory.workspaces.find(({ id }) => id === selection.session.workspaceId)?.rootUri
      : undefined;
  const messageReadAvailable =
    !!selection &&
    !selection.viewLoading &&
    historyState.phase === 'complete' &&
    !directory?.unavailable;
  const editBlockReason = useMemo(() => {
    if (!messageReadAvailable) return '会话记录暂不可用。请等记录恢复后再重发。';
    if (executionUnconfirmed) return '当前会话的执行状态待核实。请稍后再试。';
    return messageEditWorkBlock(selection?.session.id, executionRuns, executionRecords);
  }, [
    messageReadAvailable,
    executionUnconfirmed,
    selection?.session.id,
    executionRuns,
    executionRecords,
  ]);
  const messageForks = state?.sessionSubmissions ?? [];
  const forkScope =
    editorScope &&
    JSON.stringify([editorScope.generation, editorScope.storeId, editorScope.sessionId]);
  const messageForkPending = forkScope && messageForkFlights.current.get(forkScope);
  const sessionMutationUnsettled =
    !!editorScope && pendingSessionMutationIds.has(editorScope.sessionId);
  // Forks are top-level sessions. Only sub-agent navigation has a parent session.
  const canForkMessage = !!selection?.canReadContext && selection.session.parentSessionId === null;
  const canForkReply = (row: DesktopMessage, message: Message | undefined) =>
    row.finalReply && !!forkReplySource(message);
  const forkToQuery = (messageId: string) =>
    editorScope &&
    messageForks.find(
      ({ source, sessionId, phase, intent }) =>
        source === 'message' &&
        phase === 'unknown' &&
        sessionId === editorScope.sessionId &&
        intent.expectedStoreId === editorScope.storeId &&
        intent.boundary?.messageId === messageId,
    );
  function showMessageForkResult(submission: NativeSessionSubmission) {
    if (submission.phase === 'unknown')
      showOperationMessage('分支创建结果待确认，可从原消息或项目栏查询。');
    else if (submission.phase === 'failed') {
      showOperationMessage(
        submission.error === 'context_boundary_invalid' ||
          submission.error === 'context_boundary_unpaired'
          ? '这条消息当前不能作为分支切点。'
          : directorySessionError(submission.error),
      );
    }
  }
  async function forkFromMessage(message: Message) {
    const scope = editorScope;
    if (!scope || !forkScope || !canForkMessage || messageForkFlights.current.has(forkScope))
      return;
    const previous = forkToQuery(message.id);
    if (!previous && sessionMutationUnsettled) return;
    const epoch = readLifecycle.current.epoch,
      nonce = viewIntent.current;
    const current = () =>
      isCurrentRead(scope.generation, epoch, nonce) && selected.current === scope.sessionId;
    if (!current()) return;
    const modelSelection = confirmedNextModel ?? modelChoices.current.get(choiceKey);
    showOperationMessage();
    messageForkFlights.current.set(forkScope, message.id);
    updateMessageForks((revision) => revision + 1);
    try {
      const result = await bridge.request(
        previous
          ? {
              method: 'lookupSessionMutation',
              generation: scope.generation,
              commandId: previous.intent.commandId,
            }
          : {
              method: 'session.message.fork',
              generation: scope.generation,
              viewSelection: scope.viewSelection,
              historyEpoch: scope.historyEpoch,
              sessionId: scope.sessionId,
              messageId: message.id,
              ...(modelSelection?.modelId
                ? { modelSelection: { ...modelSelection, modelId: modelSelection.modelId } }
                : {}),
            },
      );
      if (!current()) return;
      if (
        !result ||
        !('kind' in result) ||
        result.kind !== 'session.message.fork.result' ||
        !('submission' in result) ||
        result.submission.sessionId !== scope.sessionId ||
        result.submission.intent.expectedStoreId !== scope.storeId ||
        result.submission.intent.boundary?.messageId !== message.id ||
        result.submission.intent.boundary.seq !== message.seq
      )
        throw Error('session_result_unavailable');
      const { submission } = result;
      if (submission.phase === 'applied' && submission.newSessionId)
        await report(() => select(submission.newSessionId!), true, '打开新分支');
      else showMessageForkResult(submission);
    } catch (error) {
      if (current())
        showOperationMessage(
          previous
            ? '分支创建结果仍未确认，可以稍后查询。'
            : directorySessionError((error as { code?: string })?.code),
        );
    } finally {
      messageForkFlights.current.delete(forkScope);
      updateMessageForks((revision) => revision + 1);
    }
  }
  const fileTargetsById = new Map(fileTargets.entries.map((target) => [target.messageId, target]));
  const displayedFileTargetsById = new Map(
    fileTargets.displayEntries.map((target) => [target.messageId, target]),
  );
  const isVerifiedFileTarget = (target: NativeFileChange) => {
    const current = fileTargetsById.get(target.messageId);
    return current?.changeId === target.changeId && current.path === target.path;
  };
  const toolFileScope =
    state &&
    selection &&
    JSON.stringify([
      state.generation,
      selection.storeId,
      selection.session.id,
      selection.session.workspaceId,
      selection.viewSelection ?? selection.viewGeneration,
      state.historyEpoch ?? 0,
    ]);
  const toolFileReadAvailable = messageReadAvailable && !selection?.permissionUnavailable;
  const uploadStore = toolFileReadAvailable ? selection?.storeId : undefined;
  const uploadSession = toolFileReadAvailable ? selection?.session.id : undefined;
  const recentUploads = useMemo(
    () =>
      uploadStore && uploadSession
        ? nativeRecentUploads(displayMessages, uploadStore, uploadSession)
        : [],
    [displayMessages, uploadStore, uploadSession],
  );
  const toolFileAccess = useRef<
    | {
        scope: string;
        sessionId: string;
        generation: number;
        epoch: number;
        nonce: number;
        bridge: NativeBridge;
        editor: DesktopEditor;
        targets: ReadonlyMap<string, NativeFileChange>;
      }
    | undefined
  >(undefined);
  useLayoutEffect(() => {
    toolFileAccess.current =
      toolFileReadAvailable && toolFileScope && state && selection
        ? {
            scope: toolFileScope,
            sessionId: selection.session.id,
            generation: state.generation,
            epoch: readLifecycle.current.epoch,
            nonce: viewIntent.current,
            bridge,
            editor,
            targets: fileTargetsById,
          }
        : undefined;
  });
  const terminalObserved = (message: Message) =>
    modelOutputTerminalObserved(message, selection?.executions ?? [], runMessages.runs);
  const openNativeWebLink = (url: string) => {
    if (
      !state ||
      !selection ||
      selection.viewLoading ||
      historyState.phase !== 'complete' ||
      selected.current !== selection.session.id ||
      !/^https?:\/\//i.test(url)
    )
      return;
    setWebLinkRequest({
      requestId: ++webLinkSequence.current,
      generation: state.generation,
      sessionId: selection.session.id,
      viewIntent: viewIntent.current,
      url,
    });
  };
  function searchReader(id: string | undefined, live: boolean): NativeSearchReader | undefined {
    if (
      !id ||
      !state ||
      !selection?.canReadWebSearchEvidence ||
      directory?.unavailable ||
      selection.permissionUnavailable ||
      selection.viewLoading ||
      preparing
    )
      return;
    const scope = {
      generation: state.generation,
      expectedStoreId: selection.storeId,
      sessionId: selection.session.id,
      executionId: id,
      viewSelection: selection.viewSelection ?? selection.viewGeneration,
    };
    return {
      scope: JSON.stringify(scope),
      executionId: id,
      live,
      read: async () => {
        const value = await bridge.request({ method: 'webSearch.evidence', ...scope });
        return value &&
          'kind' in value &&
          value.kind === 'webSearch.evidence' &&
          'evidence' in value
          ? (value.evidence ?? undefined)
          : undefined;
      },
    };
  }
  const pretextSearchReaders = (executionRecords ?? [])
    .filter(
      (e) =>
        e.sessionId === selection?.session.id &&
        e.kind === 'model' &&
        !e.parentExecutionId &&
        ['dispatching', 'running'].includes(e.status) &&
        !messages.some(
          (m) =>
            m.role === 'assistant' &&
            !m.originMessage &&
            (m.outputBody?.executionId === e.id || m.sourceIds?.includes(e.id)) &&
            !!(m.content || (m.outputBody && m.outputBody.contentBytes !== '0')),
        ),
    )
    .slice(-1)
    .flatMap((e) => {
      const reader = searchReader(e.id, true);
      return reader ? [reader] : [];
    });
  const openChildReport = (
    sessionId: string,
    executionId: string,
    title: string,
    runId?: string | null,
  ) => {
    if (!childNavigationAvailable || !selection || selected.current !== selection.session.id)
      return;
    openChildTab(sessionId, executionId, title, JSON.stringify([selection.storeId, sessionId]), {
      ...(runId ? { runId } : {}),
    });
  };
  const openResultChild = (messageId: string, executionId: string) => {
    const opening = transcript.messages.find(
      (row) => row.id === messageId && row.agentResultOpening,
    );
    const result = opening?.agentResult;
    if (!result) return;
    if (result.executionId === executionId) {
      openChildReport(result.childSessionId, executionId, result.name, result.childRunId);
      return;
    }
    const member = result.members?.find((entry) => entry.executionId === executionId);
    if (member) openChildReport(member.childSessionId, executionId, member.name);
  };
  const renderNativeMessage = (
    model: Parameters<NonNullable<SessionPageProps['renderMessageContent']>>[0],
    detailsOpen = true,
  ): ReactNode => {
    if (editorScope && isEditingMessage(model.id)) {
      const intent = viewIntent.current;
      return messageEditor.render(
        editorScope,
        confirmedNextModel,
        editBlockReason,
        () =>
          generation.current === editorScope.generation &&
          selected.current === editorScope.sessionId &&
          viewIntent.current === intent,
      );
    }
    const message = messagesById.get(model.id);
    const firstPending = firstVisible && !firstSaved && model.id === firstSubmission.commandId;
    const openable = messageReadAvailable;
    if (
      message?.deferredText &&
      (model.shell || model.toolName === 'shell_execute') &&
      !toolFactsById.get(model.id)?.deferredReceipt
    )
      return null;
    const toolOutput = message?.role === 'tool';
    const currentToolRead = toolOutput && !!savedHistorySelection;
    const deferredText =
      message?.deferredText && model.id !== acceptedEditMessageId && selection && state ? (
        <NativeMessageText
          key={JSON.stringify([replyDisplayScope, message.id, message.deferredText.sha256])}
          bridge={bridge}
          generation={state.generation}
          viewSelection={selection.viewSelection ?? selection.viewGeneration}
          historyEpoch={state.historyEpoch ?? 0}
          storeId={selection.storeId}
          message={message}
          available={(openable && !selection.permissionUnavailable) || currentToolRead}
          allowCurrentRead={currentToolRead}
          readOnOpen={toolOutput}
          toolOutput={toolOutput}
          automatic={message.role !== 'tool' && message.role !== 'user'}
          active={detailsOpen}
        />
      ) : undefined;
    if (deferredText) return deferredText;
    const openFile = (path: string, line?: number) => {
      if (
        !message ||
        !selection ||
        !state ||
        !openable ||
        selected.current !== selection.session.id
      )
        return;
      const intent = viewIntent.current;
      const sourceEpoch = state.historyEpoch ?? 0;
      const current = () =>
        generation.current === state.generation &&
        viewIntent.current === intent &&
        (historyEpoch.current ?? 0) === sourceEpoch &&
        selected.current === selection.session.id;
      void report(
        async () => {
          const result = await bridge
            .request({
              method: 'messageFile.open',
              generation: state.generation,
              viewSelection: selection.viewSelection ?? selection.viewGeneration,
              historyEpoch: sourceEpoch,
              messageId: message.id,
              path,
              ...(line === undefined ? {} : { line }),
              editor,
            })
            .catch((error: unknown) => {
              if (current()) throw error;
            });
          if (
            !result ||
            !('kind' in result) ||
            result.kind !== 'messageFile.preview' ||
            !('handleId' in result)
          )
            return;
          if (
            !current() ||
            result.storeId !== selection.storeId ||
            result.sessionId !== selection.session.id
          ) {
            void bridge
              .request({
                method: 'localPreview.release',
                generation: state.generation,
                handleId: result.handleId,
              })
              .catch(() => {});
            return;
          }
          outputFiles.openPreview({ ...result, kind: 'local-preview' });
        },
        false,
        '打开文件',
      );
    };
    if (
      model.role === 'user' &&
      (firstPending ||
        (!message && (inputDeliveries.has(model.id) || inputQueue.guidance.has(model.id))) ||
        (message &&
          !message.agentMessage &&
          !message.agentResult &&
          !message.outputBody &&
          message.contentFormat !== 'unsupported'))
    )
      return model.text ? (
        <PromptMarkdown
          text={model.text}
          openFile={message ? openFile : undefined}
          fileRootUri={messageFileRootUri}
          files={
            message?.files ??
            (firstPending ? firstSubmission.files : inputDeliveries.get(model.id)?.files)
          }
        />
      ) : null;
    if (!message || !selection || !state) return null;
    if (message.agentMessage)
      return <NativeModelOutputMessage message={message} storeId={selection.storeId} />;
    if (
      message.role === 'user' &&
      !message.content &&
      !message.outputBody &&
      message.contentFormat !== 'unsupported'
    )
      return null;
    const observedTerminal = terminalObserved(message);
    const interruptedReply =
      message.role === 'assistant' &&
      message.status === 'incomplete' &&
      (message.content || message.outputBody) &&
      (observedTerminal ||
        (message.sourceIds?.length === 1 &&
          executionRecords?.some(
            (execution) =>
              execution.id === message.sourceIds?.[0] &&
              execution.sessionId === message.sessionId &&
              execution.runId === message.runId &&
              execution.kind === 'model' &&
              (execution.status === 'failed' || execution.status === 'cancelled'),
          )));
    return (
      <>
        {interruptedReply && <p className="message-label">已中断的回复片段</p>}
        <NativeModelOutputMessage
          key={JSON.stringify([
            state.generation,
            selection.storeId,
            selection.session.id,
            message.id,
          ])}
          message={message}
          storeId={selection.storeId}
          readVerifiedLiveWindow={
            !settingsOpen &&
            !selection.viewLoading &&
            !selection.permissionUnavailable &&
            !state.backgroundUnavailable &&
            !directory?.unavailable &&
            !message.originMessage &&
            message.role === 'assistant' &&
            message.status === 'incomplete' &&
            historyObservation === 'recent' &&
            historyState.window?.messages.includes(message) === true
          }
          searchReader={
            !message.originMessage && message.role === 'assistant'
              ? searchReader(
                  message.outputBody?.executionId ??
                    (message.sourceIds?.length === 1 ? message.sourceIds[0] : undefined),
                  message.status === 'incomplete' &&
                    executionRecords?.some(
                      (e) =>
                        e.id === (message.outputBody?.executionId ?? message.sourceIds?.[0]) &&
                        ['dispatching', 'running'].includes(e.status),
                    ) === true,
                )
              : undefined
          }
          terminalObserved={observedTerminal}
          canReadRestoredOrigin
          openFile={openFile}
          fileRootUri={messageFileRootUri}
          onContent={(text) => {
            const key = JSON.stringify([replyDisplayScope, message.id]);
            const before = verifiedReplyBodies.current.get(key);
            if (text === undefined && !before) return;
            const identity = nativeReplyKey(replyDisplayScope, message);
            if (text === undefined) verifiedReplyBodies.current.delete(key);
            else verifiedReplyBodies.current.set(key, { identity, text });
            if (before?.text !== text || (before && before.identity !== identity))
              renderVerifiedReply((value) => value + 1);
          }}
          onRead={
            selection.canReadModelOutput
              ? async ({ sessionId, executionId, signal }) => {
                  const current = state.generation,
                    nonce = viewIntent.current;
                  return readNativeModelOutput({
                    bridge,
                    generation: current,
                    expectedStoreId: selection.storeId,
                    sessionId,
                    viewSessionId: selection.session.id,
                    messageId: message.id,
                    executionId,
                    signal,
                    isCurrent: () =>
                      generation.current === current &&
                      viewIntent.current === nonce &&
                      selected.current === selection.session.id,
                  });
                }
              : undefined
          }
        />
      </>
    );
  };
  const readAgentMessageBody =
    bridge && state && selection
      ? (fact: Parameters<typeof readNativeAgentMessageBody>[2], signal: AbortSignal) =>
          readNativeAgentMessageBody(
            bridge,
            {
              generation: state.generation,
              historyEpoch: state.historyEpoch ?? 0,
              viewSelection: selection.viewSelection ?? selection.viewGeneration,
              storeId: selection.storeId,
              sessionId: selection.session.id,
              workspaceId: selection.session.workspaceId,
            },
            fact,
            signal,
          )
      : undefined;
  const preparationComposerDraft =
    newDraftOwner.current === newTextScope && !worktreeInputLocked
      ? visibleComposerDraft(newTextScope, newDraft)
      : '';
  const preparationComposerAttachments =
    worktreeInSession || (frame.preparation && !pendingReading)
      ? visibleComposerAttachments(newImageScope)
      : undefined;
  const preparationComposerReadOnly =
    !preparing ||
    preparationHandoff ||
    worktreeInputLocked ||
    !preparationReadsReady ||
    newDraftReady !== newTextScope;
  const preparationSendReadGated =
    !preparationReadsReady ||
    !!state?.callerUnavailable ||
    !newModelReady.ready ||
    newDraftReady !== newTextScope ||
    (!!boundWorktreeDraft && !loadedPlanModes.current.has(newImageScope)) ||
    preparationAttachmentsBlocked;
  const preparationSendDisabled =
    !preparationWorkspaceRegistered ||
    !newModelReady.choice?.modelId ||
    firstWorktreePending ||
    (!firstSubmission?.worktree && firstSubmission?.result?.phase === 'unknown') ||
    firstInputAwaitingApplication;
  const worktreeRetryCommand =
    preparing &&
    !utilityView &&
    newWorktree &&
    firstWorktreeOwnsPreparation &&
    firstVisible &&
    firstWorktreeStatus === 'failed' &&
    displayedFirstWorktreeStatus === 'failed'
      ? firstSubmission.commandId
      : undefined;
  const worktreeRetryFormId = worktreeRetryCommand && `worktree-retry-${worktreeRetryCommand}`;
  const worktreeContinueSubmit = 'continue-in-workspace';
  const worktreeActionDisabled =
    pending ||
    sending ||
    preparationComposerReadOnly ||
    preparationSendReadGated ||
    preparationSendDisabled ||
    (!preparationComposerDraft.trim() &&
      !preparationComposerAttachments?.images.length &&
      !preparationComposerAttachments?.files.length) ||
    !!preparationComposerAttachments?.images.some((image) => image.loading || image.error) ||
    !!preparationComposerAttachments?.files.some((file) => file.error);
  const worktreeStopDisabled =
    !!state?.callerUnavailable ||
    (worktreeStopCommand !== undefined &&
      (worktreeCancelCommands.has(worktreeStopCommand) ||
        displayedFirstWorktreeStatus === 'cancelling'));
  const worktreeCanSwitch =
    displayedFirstWorktreeStatus === 'creating' || displayedFirstWorktreeStatus === 'cancelling';
  const renderNativeTools: NativeToolRenderer = (group, controls) => {
    const worktree = group.length === 1 ? group[0]?.preparationWorktree : undefined;
    if (worktree) {
      const activeAttempt = worktree.commandId === worktreeStopCommand;
      const failedForm =
        worktreeRetryFormId && worktree.commandId === worktreeRetryCommand
          ? worktreeRetryFormId
          : undefined;
      const continueInWorkspace = failedForm
        ? {
            formId: failedForm,
            value: worktreeContinueSubmit,
            disabled: worktreeActionDisabled,
          }
        : activeAttempt && worktreeCanSwitch
          ? {
              disabled: worktreeStopDisabled,
              onClick: () => void cancelWorktree(worktree.commandId, true),
            }
          : undefined;
      return (
        <WorktreePreparationActivity
          worktree={worktree}
          cancel={
            activeAttempt
              ? {
                  disabled: worktreeStopDisabled,
                  onClick: () => void cancelWorktree(worktree.commandId),
                }
              : undefined
          }
          retry={
            failedForm
              ? { formId: failedForm, disabled: worktreeActionDisabled || worktreeSendBlocked }
              : undefined
          }
          continueInWorkspace={continueInWorkspace}
        />
      );
    }
    const plan =
      group.length === 1 && group[0]?.toolName === 'planning.review' ? group[0] : undefined;
    const review = plan?.presentationKey && planReviewRows.get(plan.presentationKey);
    if (review)
      return (
        <NativePlanReviewMessage
          identity={review}
          register={registerPlanDocument}
          focusKey={plan?.presentationKey}
        />
      );
    const previousPlan = lastPlanDocument.current;
    const previousInteraction = previousPlan?.interaction;
    const carried =
      plan &&
      previousPlan?.scope === planDocumentScope &&
      previousInteraction?.runId &&
      plan.presentationKey ===
        nativeToolPresentationKey(
          previousInteraction.originStoreId,
          previousInteraction.sessionId,
          previousInteraction.runId,
          previousInteraction.executionId,
        )
        ? previousPlan
        : undefined;
    let renderReview: ((fallback: ReactNode) => ReactNode) | undefined;
    if (plan?.status === 'completed' && state && selection) {
      const original = messagesById.get(plan.id);
      const origin = original?.originMessage ?? original;
      const live = liveTools.find((entry) => entry.message.id === plan.id)?.execution;
      const reviewExecution =
        live ??
        executionRecords?.find(
          (entry) =>
            entry.kind === 'tool' &&
            entry.definitionId === 'planning.review' &&
            entry.definitionVersion === '1' &&
            entry.runId &&
            entry.originStoreId === selection.storeId &&
            entry.sessionId === selection.session.id &&
            plan.id === `native-execution:${entry.id}` &&
            plan.presentationKey ===
              nativeToolPresentationKey(selection.storeId, entry.sessionId, entry.runId, entry.id),
        );
      const executionId =
        original?.sourceIds?.length === 1 ? original.sourceIds[0] : reviewExecution?.id;
      const runId = origin?.runId ?? reviewExecution?.runId;
      const sessionId = origin?.sessionId ?? reviewExecution?.sessionId;
      const storeId =
        original?.originMessage?.storeId ?? reviewExecution?.originStoreId ?? selection.storeId;
      if (executionId && runId && sessionId) {
        const previous =
          state.interactionSubmissions.find(
            ({ interaction }) =>
              interaction.kind === 'plan_review' &&
              interaction.executionId === executionId &&
              interaction.runId === runId &&
              interaction.sessionId === sessionId &&
              interaction.originStoreId === storeId,
          )?.interaction ?? carried?.interaction;
        renderReview = (fallback) => (
          <NativePlanReviewMessage register={registerPlanDocument} focusKey={plan.presentationKey}>
            <NativeInteractionHistory
              bridge={bridge}
              generation={state.generation}
              selection={selection}
              historyEpoch={state.historyEpoch ?? 0}
              planReview={{ executionId, runId, sessionId, storeId, settled: plan.settled }}
              verifiedReview={historyState.window?.reviews.find(
                (card) =>
                  card.executionId === executionId &&
                  card.runId === runId &&
                  card.sessionId === sessionId &&
                  card.originStoreId === storeId &&
                  card.state !== 'pending',
              )}
              carriedPlanDocument={carried}
              fallback={
                previous ? (
                  <InteractionCard
                    interaction={previous}
                    inlinePlanReview
                    planDocument={carried?.cardId === previous.id ? carried : undefined}
                  />
                ) : (
                  fallback
                )
              }
            />
          </NativePlanReviewMessage>
        );
      }
    }
    if (!renderReview && plan && !plan.settled && carried)
      return (
        <NativePlanReviewMessage register={registerPlanDocument} focusKey={plan.presentationKey}>
          <InteractionCard
            interaction={carried.interaction}
            inlinePlanReview
            planDocument={carried}
          />
        </NativePlanReviewMessage>
      );
    const rendered = renderNativeToolGroup(group, controls, {
      tools: toolMessages.entries,
      retainedFact: (model) => toolPresentation.current.retainedFact(model),
      retainsLiveRow: (model) => toolPresentation.current.retainsLiveRow(model),
      targets: fileTargets.displayEntries,
      liveTools,
      agentGroups: agentGroups.creationGroups,
      agentOperations: agentGroups.operationGroups,
      activeTurn: executionUnconfirmed ? undefined : transcript.turnActivity?.turnId,
      executionUnconfirmed,
      observationUnavailable: !!(selection?.viewLoading || selection?.permissionUnavailable),
      diagnostics,
      metadataPending: toolMessages.pendingMessageIds,
      planFileBlocked: !toolFileReadAvailable,
      openPlanFile: (fact) => {
        const message = messagesById.get(fact.messageId);
        if (
          !selection ||
          !toolFileReadAvailable ||
          selected.current !== selection.session.id ||
          (!fact.planReadFile && !fact.planWriteFile) ||
          !fact.target ||
          message?.originMessage ||
          message?.role !== 'tool' ||
          message.status !== 'complete' ||
          message.sourceIds?.length !== 1 ||
          message.sourceIds[0] !== fact.executionId
        )
          return;
        outputFiles.openPreview({
          kind: 'plan-file-preview',
          storeId: selection.storeId,
          sessionId: selection.session.id,
          messageId: message.id,
          name: fact.target,
          ...(fact.planWriteFile
            ? { writeExecution: { id: fact.executionId, resultRevision: fact.resultRevision } }
            : {}),
        });
      },
      readAgentMessageBody,
      renderOriginal: renderNativeMessage,
      hasOriginal: (model) => {
        const message = messagesById.get(model.id);
        return (
          !!message &&
          !!selection &&
          !!state &&
          !(
            message.deferredText &&
            (model.shell || model.toolName === 'shell_execute') &&
            !toolFactsById.get(model.id)?.deferredReceipt
          )
        );
      },
      renderSearch: (model, executionId, live) => {
        const message = messagesById.get(model.id);
        const exact = message
          ? !message.originMessage &&
            message.role === 'tool' &&
            message.sessionId === selection?.session.id &&
            message.sourceIds?.length === 1 &&
            message.sourceIds[0] === executionId
          : liveTools.some(
              ({ execution, message: row }) =>
                row.id === model.id &&
                execution.id === executionId &&
                execution.originStoreId === selection?.storeId &&
                execution.sessionId === selection?.session.id,
            );
        const reader = exact ? searchReader(executionId, live) : undefined;
        return (
          <NativeWebSearchToolDetails
            key={reader?.scope ?? executionId}
            headingQuery={model.target}
            reader={reader}
            unsupported={!selection?.canReadWebSearchEvidence}
          />
        );
      },
      hasDeferredText: (model) => !!messagesById.get(model.id)?.deferredText,
      agentProps: (model, fact) => {
        const activity = childActivityForTool(model, fact);
        return {
          childAgent: activity?.childAgent,
          childDispatchId: activity?.executionId,
          childDetail:
            activity &&
            childNavigationAvailable &&
            (toolFactsById.has(model.id) ||
              (model.toolName === 'spawn_agent' &&
                nativeAgentActivityForSpawn(environment.agentActivities, model.presentationKey) ===
                  activity))
              ? {
                  label: activity.childAgent.name,
                  onOpen: () =>
                    openChildReport(
                      activity.sessionId,
                      activity.executionId,
                      activity.childAgent.name,
                    ),
                }
              : undefined,
        };
      },
      renderImages: (model, fact, readOpen) => {
        const message = messagesById.get(model.id);
        const images = fact?.images;
        return message && images?.length && selection && state ? (
          <NativeUserImages
            key={model.id}
            bridge={bridge}
            previews={imageDrafts.previews}
            generation={state.generation}
            viewSelection={selection.viewSelection ?? selection.viewGeneration}
            historyEpoch={state.historyEpoch ?? 0}
            message={message}
            images={images}
            readAvailable={
              readOpen &&
              !selection.viewLoading &&
              historyState.phase === 'complete' &&
              !directory?.unavailable &&
              toolFactsById.has(model.id) &&
              !toolMessages.pendingMessageIds.has(model.id)
            }
          />
        ) : null;
      },
      renderFileChange: (entry, open, openFile) =>
        state ? (
          <NativeOperationDiff
            scope={replyDisplayScope}
            receipt={messagesById.get(entry.messageId)}
            bridge={bridge}
            generation={state.generation}
            entry={entry}
            openFile={openFile}
            editor={editor}
            open={open}
            readAvailable={toolFileReadAvailable && isVerifiedFileTarget(entry)}
            cache={operationDiffs.current}
            fileOpenBlocked={!toolFileReadAvailable || !isVerifiedFileTarget(entry)}
          />
        ) : null,
      fileOpenBlockedForTarget: (target) => !toolFileReadAvailable || !isVerifiedFileTarget(target),
      openFileForTarget: (target) => {
        if (!toolFileScope || !target.openable || !target.path) return;
        // A cached history row keeps its verified button through read transitions.
        // Invoke only under the current scope and against the current verified target.
        return (path) => {
          const access = toolFileAccess.current;
          const current = access?.targets.get(target.messageId);
          if (
            !access ||
            access.scope !== toolFileScope ||
            access.bridge !== bridge ||
            selected.current !== access.sessionId ||
            !isCurrentRead(access.generation, access.epoch, access.nonce) ||
            path !== target.path ||
            current?.path !== target.path ||
            current.changeId !== target.changeId ||
            !current.openable
          )
            return;
          void report(() =>
            access.bridge.request({
              method: 'fileChanges.open',
              generation: access.generation,
              changeId: current.changeId,
              editor: access.editor,
            }),
          );
        };
      },
    });
    return renderReview ? renderReview(rendered) : rendered;
  };
  const liveToolsById = new Map(liveTools.map((tool) => [tool.message.id, tool.execution]));
  const sharedHistoryFacts = [
    bridge,
    replyDisplayScope,
    imageDrafts.previews,
    state?.historyEpoch,
    selection?.viewSelection ?? selection?.viewGeneration,
    selection?.session.workspaceId,
    selection?.permissionUnavailable,
    selection?.canReadModelOutput,
    selection?.canReadWebSearchEvidence,
    messageReadAvailable,
    historyState.phase === 'unavailable',
    preparing,
    reasoningAccessEpoch,
    messageFileRootUri,
    editor,
  ];
  const plainPrefix = plainHistory.current.read(displayMessages);
  const plainHistoryFacts =
    plainPrefix &&
    outputFiles.plainTurnFacts &&
    !messageEditor.draft &&
    !messageForkPending &&
    !sessionMutationUnsettled &&
    !messageModels.some(
      (row) =>
        row.role === 'tool' ||
        row.role === 'thinking' ||
        row.role === 'subagent' ||
        row.reasoningSource ||
        row.delivery ||
        row.hasAttachments ||
        (row.role === 'system' &&
          row.systemKind !== 'turn_timing' &&
          row.systemKind !== 'turn_terminal'),
    )
      ? [
          ...sharedHistoryFacts,
          editBlockReason,
          canForkMessage,
          plainPrefix,
          ...outputFiles.plainTurnFacts,
        ]
      : undefined;
  const historyEntryFacts: NonNullable<SessionPageProps['historyEntryFacts']> = (rows, turnId) => {
    return [
      ...sharedHistoryFacts,
      ...rows.flatMap((row) => {
        const original = messagesById.get(row.reasoningSource ?? row.id);
        const facts: unknown[] = [original];
        if (canForkReply(row, original))
          facts.push(
            canForkMessage,
            sessionMutationUnsettled,
            messageForkPending,
            forkToQuery(row.id)?.intent.commandId,
          );
        if (row.role === 'user' && editableUserMessage(original)) {
          facts.push(editBlockReason, editorScope?.sessionId, !!messageEditor.draft);
          if (isEditingMessage(row.id))
            facts.push(
              messageEditor.draft,
              messageEditor.busy,
              confirmedNextModel?.modelId,
              confirmedNextModel?.reasoningEffort,
            );
        }
        if (original && row.role === 'assistant') facts.push(terminalObserved(original));
        if (original && row.reasoningSource)
          facts.push(history.current?.inlineReasoningRevision(original));
        if (row.role === 'tool') {
          const tool = toolFactsById.get(row.id);
          const live = liveToolsById.get(row.id);
          const child = nativeAgentActivityForTool(environment.agentActivities, original, tool);
          facts.push(
            row.preparationWorktree,
            tool,
            fileTargetsById.get(row.id),
            displayedFileTargetsById.get(row.id),
            toolMessages.pendingMessageIds.has(row.id),
            toolPresentation.current.retainedFact(row),
            toolPresentation.current.retainsLiveRow(row),
            JSON.stringify(child?.childAgent),
            child?.started,
            child?.executionId,
            child?.sessionId,
            !!child && childReadAvailable,
            JSON.stringify(live),
            !!live && executionUnconfirmed,
            !!live && !!(selection?.viewLoading || selection?.permissionUnavailable),
          );
          if (row.preparationWorktree) {
            const { commandId } = row.preparationWorktree;
            if (commandId === worktreeRetryCommand)
              facts.push(worktreeRetryFormId, worktreeActionDisabled, worktreeSendBlocked);
            if (commandId === worktreeStopCommand)
              facts.push(worktreeStopCommand, worktreeStopDisabled, worktreeCanSwitch);
          }
          if (row.toolName === 'planning.review') {
            const executionId = original?.sourceIds?.[0] ?? live?.id;
            const carried = lastPlanDocument.current;
            facts.push(
              planReviewRows.get(row.presentationKey ?? ''),
              carried?.executionId === executionId && carried?.scope === planDocumentScope
                ? carried
                : undefined,
              state?.interactionSubmissions.find(
                ({ interaction }) =>
                  interaction.kind === 'plan_review' &&
                  interaction.executionId === executionId &&
                  interaction.runId ===
                    (original?.originMessage?.runId ?? original?.runId ?? live?.runId) &&
                  interaction.sessionId ===
                    (original?.originMessage?.sessionId ??
                      original?.sessionId ??
                      live?.sessionId) &&
                  interaction.originStoreId ===
                    (original?.originMessage?.storeId ?? live?.originStoreId ?? selection?.storeId),
              )?.interaction,
            );
          }
        }
        return facts;
      }),
      ...(turnId ? outputFiles.turnOutputFacts(selection?.session.id, turnId) : []),
    ];
  };
  const windowsTitlebar = nativeWindow && document.documentElement.dataset.platform === 'windows';
  const windowFrame = (content: ReactNode) =>
    nativeWindow ? (
      <NativeWindowFrame
        showHeader={startup === 'ready'}
        navigation={{
          sidebarHost: setSidebarHost,
          searchHost: setSearchHost,
          sessionHeaderHost: windowsTitlebar ? setSessionHeaderHost : undefined,
          back: pageHistoryAction(-1),
          forward: pageHistoryAction(1),
        }}
        applicationEnabled={
          startup === 'ready' &&
          !pending &&
          !removingWorkspace &&
          !settingsOpen &&
          !readLifecycle.current.quitting
        }
        onAction={(action) => {
          if (
            startupPhase.current !== 'ready' ||
            writing.current ||
            readLifecycle.current.quitting ||
            settingsOpen
          )
            return;
          if (action === 'settings') openSettings();
          else {
            if (action === 'new-conversation') prepareConversation();
            else if (action === 'add-workspace') requestAddWorkspace();
          }
        }}
      >
        {content}
      </NativeWindowFrame>
    ) : (
      content
    );
  if (startup !== 'ready')
    return windowFrame(
      <NativeStartup
        phase={startup}
        error={startupError}
        diagnosticSaveError={diagnosticSaveError}
        onSaveDiagnostic={
          diagnosticAvailable
            ? () => {
                setDiagnosticSaveError('');
                const attempt = startupAttempt;
                void bridge.saveStartupDiagnostic?.().catch(() => {
                  if (startupPhase.current === 'failed' && attempt === startupAttemptRef.current)
                    setDiagnosticSaveError('保存启动诊断失败，请选择新的文件名并重试。');
                });
              }
            : undefined
        }
        onRetry={
          bridge
            ? () => {
                if (startupPhase.current !== 'failed') return;
                startupDirectoryUnavailable.current = false;
                startupPhase.current = 'loading';
                startupAttemptRef.current++;
                setError('');
                setStartupError('');
                setDiagnosticAvailable(false);
                setDiagnosticSaveError('');
                setStartup('loading');
                setStartupAttempt((attempt) => attempt + 1);
              }
            : undefined
        }
      />,
    );
  const sendContentBlocked =
    !selection ||
    pendingInputModels.some((input) => input.delivery === 'unknown') ||
    browserNotes.blocked(imageScope(selection.storeId, selection.session.id)) ||
    browserNotes
      .get(imageScope(selection.storeId, selection.session.id))
      .some((note) => note.status !== 'ready') ||
    (firstSubmission?.creation.sessionId === selection.session.id &&
      firstSubmission.result?.phase === 'unknown');
  function visibleComposerDraft(key: string, fallback: string) {
    if (isSubmittedWorktreeDraft(key)) return '';
    const snapshot = draftCache.current.get(key);
    if (
      dispatchingInputDraft?.key === key &&
      snapshot === dispatchingInputDraft.draft &&
      !(inputIssue?.id === dispatchingInputDraft.commandId && inputScopeKey === key)
    )
      return '';
    return fallback;
  }
  function visibleComposerAttachments(key: string) {
    const files = imageDrafts.files(key);
    const images = imageDrafts.get(key);
    const originalWorktreeDraft =
      firstSubmission?.worktree && (firstSubmission.imageScope === key || boundDraftScope === key);
    const hidden =
      dispatchingInputDraft?.key === key && !rejectedInputs.has(dispatchingInputDraft.commandId)
        ? dispatchingInputDraft.attachmentIds
        : firstSubmission &&
            ((originalWorktreeDraft && !firstWorktreeOwnsPreparation) ||
              (firstVisible &&
                (firstSubmission.imageScope === key || originalWorktreeDraft) &&
                !rejectedInputs.has(firstSubmission.commandId) &&
                !worktreePreparationEnded(displayedFirstWorktreeStatus) &&
                (!firstSubmission.result ||
                  firstSubmission.result.phase === 'sending' ||
                  (firstPublished && firstSubmission.result.phase === 'unknown') ||
                  firstInputAwaitingApplication)))
          ? [
              ...(firstSubmission.imageIds ?? []),
              ...(firstSubmission.files?.map((file) => file.id) ?? []),
            ]
          : undefined;
    if (!hidden?.length) return { files, images };
    const submitted = new Set(hidden);
    return {
      files: files.filter((file) => !submitted.has(file.id)),
      images: images.filter((image) => !submitted.has(image.id)),
    };
  }
  const settingsWorkspace = preparing
    ? newBranch?.workspaceId === newWorkspace && newBranch?.storeId === directory?.storeId
      ? newWorkspace
      : undefined
    : selection?.storeId === directory?.storeId &&
        selection?.session.id === selected.current &&
        !selection?.workspaceUnavailable
      ? selection?.session.workspaceId
      : undefined;
  const settingsSnapshot: Omit<NativeSettingsState, 'instanceId'> = {
    generation: generation.current,
    storeId: directory?.storeId,
    selection:
      selection?.storeId && selection.storeId === directory?.storeId
        ? {
            storeId: selection.storeId,
            session: { id: selection.session.id },
            viewSelection: selection.viewSelection,
          }
        : undefined,
    workspaceId:
      settingsWorkspace &&
      !directory?.unavailable &&
      directory?.workspaces.some((workspace) => workspace.id === settingsWorkspace)
        ? settingsWorkspace
        : undefined,
    pluginMcpSessionId:
      !preparing &&
      primaryUtility !== 'scheduled' &&
      !directory?.unavailable &&
      settingsWorkspace &&
      directory?.workspaces.some((workspace) => workspace.id === settingsWorkspace) &&
      selection?.session.workspaceId === settingsWorkspace
        ? selection.session.id
        : undefined,
    webSearchSessionId:
      !preparing && selection?.storeId === directory?.storeId ? selection?.session.id : undefined,
    canReadWebSearch: !!directory?.canReadWebSearchSettings && !directory.unavailable,
    windowsShell: nativeWindow && document.documentElement.dataset.platform === 'windows',
    canConfigureWorktrees: nativeWindow && !!directory?.canConfigureWorktrees,
    editor,
    appearance: theme.value,
    theme: document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light',
    userMcpSubmissions: state?.userMcpSubmissions?.filter(
      (entry) => entry.storeId === directory?.storeId,
    ),
    providerSubmissions: state?.providerSettingsSubmissions?.filter(
      (entry) => entry.storeId === directory?.storeId,
    ),
    modelSubmissions: state?.modelSettingsSubmissions?.filter(
      (entry) => entry.storeId === directory?.storeId,
    ),
  };
  // Reattach the exact conversation's controls while Main revalidates its selected view.
  const restoreInteractiveConversation =
    readingParent &&
    !settingsOpen &&
    !worktreeInSession &&
    !!directory &&
    !directory.unavailable &&
    !sessionUnavailable &&
    !state?.callerUnavailable &&
    !state?.backgroundUnavailable &&
    !(state?.selection?.permissionUnavailable && !state.selection.viewLoading) &&
    historyState.phase !== 'unavailable' &&
    (!!pendingReading ||
      (displayedSelection?.storeId === directory.storeId &&
        !displayedSelection.session.parentSessionId));
  const composerPreviewTarget =
    cachedComposer ?? (restoreInteractiveConversation ? pendingReading : undefined);
  const composerPreviewScope =
    composerPreviewTarget &&
    imageScope(composerPreviewTarget.storeId, composerPreviewTarget.sessionId);
  const sessionPage = (
    <SessionPage
      key={directory?.storeId ?? 'connecting'}
      writeClipboardText={window.kiteNative?.writeClipboardText}
      onHeaderMouseDown={(clickCount) => {
        if (clickCount === 2)
          void window.kiteNative?.toggleWindowMaximize?.().catch((cause) =>
            report(
              async () => {
                throw cause;
              },
              false,
              '调整窗口大小',
            ),
          );
      }}
      workspaces={sidebarWorkspaces}
      sessionSearch={sessionSearch}
      windowNavigationHosts={
        nativeWindow
          ? {
              sidebar: sidebarHost,
              search: searchHost,
              sessionHeader: windowsTitlebar ? sessionHeaderHost : undefined,
            }
          : undefined
      }
      sidebarSelected={firstSidebarSelection}
      hideSessionPanels={hideSessionPanels}
      initiallyClosedSummaryScope={
        !preparationPage && !utilityView && firstVisible
          ? JSON.stringify([
              firstSubmission.creation.expectedStoreId,
              firstSubmission.creation.sessionId,
            ])
          : undefined
      }
      selected={
        !utilityView && !preparationPage
          ? (worktreeInSession?.sessionId ??
            pendingSession?.id ??
            (selection?.storeId === directory?.storeId &&
            (selected.current === undefined || selected.current === selection?.session.id)
              ? selection?.session.id
              : undefined))
          : undefined
      }
      sessionLabel={
        firstHeaderTitle ??
        (preparationPage
          ? '新对话'
          : pendingReading
            ? pendingSession?.title || '新对话'
            : selection && selection.session.id === selected.current
              ? selection.session.title || '新对话'
              : worktreeInSession
                ? '新对话'
                : 'Kite')
      }
      readingKey={
        visibleFirstPreparation?.creation
          ? JSON.stringify([
              visibleFirstPreparation.creation.expectedStoreId,
              visibleFirstPreparation.creation.sessionId,
            ])
          : firstVisible && (!firstSaved || firstWorktreeVisible)
            ? JSON.stringify([
                firstSubmission.creation.expectedStoreId,
                firstSubmission.creation.sessionId,
              ])
            : preparing
              ? 'new-conversation'
              : JSON.stringify([
                  pendingReading?.storeId ?? selection?.storeId,
                  pendingReading?.sessionId ?? selection?.session.id,
                ])
      }
      tabsScopeKey={
        retainedChangesPreview
          ? JSON.stringify([retainedChangesPreview.storeId, retainedChangesPreview.sessionId])
          : firstVisible && (!firstSaved || firstWorktreeVisible)
            ? JSON.stringify([
                firstSubmission.creation.expectedStoreId,
                firstSubmission.creation.sessionId,
              ])
            : preparing
              ? JSON.stringify([directory?.storeId, 'new-conversation'])
              : JSON.stringify([directory?.storeId, selected.current])
      }
      conversationCache={{
        restoreInteractive: restoreInteractiveConversation,
        interactive:
          (preparing && firstWorktreeOwnsPreparation) ||
          (!!selection && selected.current === selection.session.id),
        scope: JSON.stringify([conversationDomScope, reasoningAccessEpoch]),
        revision: JSON.stringify([state?.historyEpoch ?? 0, domMembership.current.revision]),
        readActive:
          !settingsOpen &&
          !!selection &&
          selected.current === selection.session.id &&
          !selection.viewLoading &&
          !state?.backgroundUnavailable &&
          !directory?.unavailable &&
          historyState.phase === 'complete' &&
          (!historyMetadataLoading || !!selection.canReadHistoryPreviews),
      }}
      messages={
        pendingReading && !(firstVisible && (!firstSaved || firstWorktreeVisible))
          ? []
          : agentGroups.messages
      }
      forkDivider={pendingReading ? undefined : forkDivider}
      hideEmptyWelcome={
        !!visibleFirstPreparation ||
        (!preparing && rejectedInputs.size > 0) ||
        firstWorktreeVisible ||
        (firstVisible && firstSubmission.result?.phase === 'failed')
      }
      initialPresentationPending={
        !worktreeInSession &&
        !(firstVisible && !firstSaved) &&
        !pendingInputModels.length &&
        !!selection &&
        historyState.phase !== 'unavailable' &&
        !state?.callerUnavailable &&
        !state?.backgroundUnavailable &&
        !(state?.selection?.permissionUnavailable && !state.selection.viewLoading) &&
        !runMessages.error &&
        !toolMessages.error &&
        !fileTargets.error &&
        ((historyIncludesPlanReview &&
          !historyState.window &&
          (historyState.phase === 'loading' || runMessages.loading || toolMessages.loading)) ||
          (historyState.phase === 'loading'
            ? historyObservation === 'pending'
            : !selection.canReadHistoryPreviews &&
              ((canCompose &&
                !waitingForPlanReview &&
                (resolvedChoice?.identity !== choiceIdentity || !resolvedChoice.settled)) ||
                !!selection.viewLoading ||
                runMessages.loading ||
                toolMessages.loading ||
                fileTargets.loading)))
      }
      historyStart={displayedSelection ? historyState.historyStart : undefined}
      openingInputIds={displayedSelection ? historyState.window?.openingInputIds : undefined}
      earlierHistoryPending={
        !!displayedSelection && historyState.phase === 'loading' && historyObservation === 'recent'
      }
      onOpeningNeedsHistory={onOpeningNeedsHistory}
      synchronizePresentation={!preparing && !frame.preparation && !(firstVisible && !firstSaved)}
      onConversationPresented={onConversationPresented}
      initialPresentationHoldMs={
        historyState.window
          ? undefined
          : waitingForFirstReplyBody || waitingForFirstToolRows
            ? 250
            : waitingForRecentToolRows
              ? 120
              : undefined
      }
      retainedPresentation={
        !!cachedComposer || (!!pendingReading && restoreInteractiveConversation)
      }
      renderMessageContent={renderNativeMessage}
      onOpenMessageLink={openNativeWebLink}
      renderMessageAttachments={renderNativeAttachments}
      renderMessageActions={(model) => {
        if (
          (model.role !== 'user' && model.role !== 'assistant') ||
          model.pendingSave ||
          model.delivery ||
          isEditingMessage(model.id) ||
          !editorScope
        )
          return null;
        const message = messagesById.get(model.id);
        if (
          model.id === acceptedEditMessageId ||
          !message ||
          message.sessionId !== editorScope.sessionId
        )
          return null;
        const querying = !!forkToQuery(message.id);
        const pending = messageForkPending === message.id;
        return (
          <>
            {editableUserMessage(message) && (
              <MessageEditButton
                blocked={!!messageEditor.draft || !!editBlockReason}
                onClick={(event) => {
                  if (messageEditor.draft)
                    showOperationMessage('请先发送或取消当前正在编辑的消息。');
                  else if (editBlockReason) showOperationMessage(editBlockReason);
                  else messageEditor.open(message, editorScope, event.currentTarget);
                }}
              />
            )}
            {canForkMessage && canForkReply(model, message) && (
              <MessageForkButton
                pending={pending}
                querying={querying}
                disabled={!!messageForkPending || (!querying && sessionMutationUnsettled)}
                onClick={() => void forkFromMessage(message)}
              />
            )}
          </>
        );
      }}
      renderToolActivity={renderNativeTools}
      onOpenAgentResultChild={childNavigationAvailable ? openResultChild : undefined}
      historyEntryFacts={historyEntryFacts}
      plainHistoryFacts={plainHistoryFacts}
      traceTurns
      pendingTraceToolTurns={pendingTraceToolTurns}
      renderReasoning={(model, open) => {
        const message = model.reasoningSource && messagesById.get(model.reasoningSource);
        const original = message || undefined;
        const executionId = original?.sourceIds?.[0];
        const runId = original?.originMessage?.runId ?? original?.runId;
        if (!original || !executionId || !runId || !selection || !state) return null;
        const current = state.generation;
        const nonce = viewIntent.current;
        const readable =
          selection.canReadModelOutput &&
          !directory?.unavailable &&
          historyState.phase !== 'unavailable' &&
          !selection.permissionUnavailable;
        return renderNativeReasoning({
          storeId: selection?.storeId,
          // Transport revalidation retires the reader, not the already verified display body.
          scope: JSON.stringify([replyDisplayScope, reasoningAccessEpoch]),
          readEpoch: state.historyEpoch,
          authorized: selection.canReadModelOutput === true,
          original,
          open,
          cache: reasoningBodies.current,
          // A settled thinking label can still receive reasoning from the same streaming Model.
          revision: history.current?.inlineReasoningRevision(original),
          read: readable
            ? (signal) =>
                readNativeReasoning({
                  bridge,
                  generation: current,
                  expectedStoreId: selection.storeId,
                  sessionId: original.originMessage?.sessionId ?? original.sessionId,
                  viewSessionId: selection.session.id,
                  messageId: original.id,
                  executionId,
                  runId,
                  signal,
                  isCurrent: () =>
                    generation.current === current &&
                    viewIntent.current === nonce &&
                    selected.current === selection.session.id,
                })
            : undefined,
        });
      }}
      turnActivity={
        acceptedEditMessageId
          ? undefined
          : pendingReplyId
            ? {
                turnId: transcript.turnActivity?.turnId ?? pendingReplyId,
                presentationKey: pendingReplyId,
                status: 'preparing',
              }
            : !preparing && transcript.turnActivity
              ? {
                  ...transcript.turnActivity,
                  executionUnconfirmed,
                  hideRunningStatus: compressionActive,
                  waitingForAgents: standaloneAgentWait ?? waitingForAgents,
                  agentWaitInGroup: !!waitingForAgents && !standaloneAgentWait,
                  // Read admission is revoked during scans; the last observed Run still owns its label.
                  unavailable: executionObservation
                    ? executionObservation.phase === 'unavailable'
                    : historyState.phase === 'unavailable' ||
                      !!(state?.selection?.permissionUnavailable && !state.selection.viewLoading),
                }
              : undefined
      }
      notices={
        <>
          {pretextSearchReaders.map((reader) => (
            <NativeWebSearchActivity key={reader.scope} reader={reader} />
          ))}
          {diagnostics && fileTargets.error && (
            <p role="alert">
              {fileTargets.error}{' '}
              <DesktopButton onClick={fileTargets.retry}>重新读取文件路径</DesktopButton>
            </p>
          )}
          {diagnostics && runMessages.error && (
            <p role="alert">
              {runMessages.error}{' '}
              <DesktopButton onClick={runMessages.retry}>重新核对本轮状态</DesktopButton>
            </p>
          )}
          {diagnostics && cacheMetrics.error && (
            <p role="status">
              {cacheMetrics.error}{' '}
              <DesktopButton onClick={cacheMetrics.retry}>重新读取缓存指标</DesktopButton>
            </p>
          )}
          {diagnostics && toolMessages.error && (
            <p role="alert">
              {toolMessages.error}{' '}
              <DesktopButton onClick={toolMessages.retry}>重新核对工具状态</DesktopButton>
            </p>
          )}
        </>
      }
      beforeConversation={
        <>
          <NativeToast
            key={
              inputErrorMessage
                ? 'input'
                : draftPersistenceMessage
                  ? 'draft'
                  : operationMessage
                    ? 'operation'
                    : 'session-deletion'
            }
            message={currentToast}
            onDismiss={
              inputErrorMessage
                ? dismissInputError
                : draftPersistenceMessage
                  ? dismissDraftPersistenceError
                  : operationMessage
                    ? dismissOperationMessage
                    : sessionDeletionFeedback.dismiss
            }
          />
          <NativeApprovalFeedback
            scope={
              !preparing &&
              !selectionHandoff &&
              state?.generation === generation.current &&
              selection?.session.id === selected.current
                ? JSON.stringify([state?.generation, selection?.storeId, selection?.session.id])
                : undefined
            }
            notices={approvalPresentation.notices}
            paused={!!currentToast || settingsOpen}
            onLookup={async (notice) => {
              if (
                !state ||
                !isCurrentRead(state.generation, approvalReadEpoch, approvalReadIntent) ||
                selection?.session.id !== selected.current ||
                preparing ||
                selectionHandoff
              )
                return;
              const current = state.generation;
              const sessionId = selection?.session.id;
              try {
                if (notice.commandId)
                  await bridge.request({
                    method: 'lookupInteraction',
                    generation: current,
                    commandId: notice.commandId,
                  });
              } finally {
                if (
                  isCurrentRead(current, approvalReadEpoch, approvalReadIntent) &&
                  sessionId === selected.current
                )
                  await refresh();
              }
            }}
          />
        </>
      }
      loading={
        !preparing &&
        !(firstVisible && !firstSaved) &&
        (!!pendingReading ||
          (selectionHandoff && !messages.length) ||
          (!!selection &&
            historyState.phase !== 'complete' &&
            !messages.length &&
            !acceptedEditMessageId))
      }
      renderBrowser={(props) => (
        <NativeBrowserPane
          {...props}
          newTabFiles={
            <NativeRecentFiles
              active={props.visible && !settingsOpen && !utilityView}
              uploads={recentUploads}
              order={outputFiles.recentOrder}
              onOpenUpload={(file) => void outputFiles.openUpload(file)}
            />
          }
          scope={browserRestoreScope}
          draft={browserDraft}
          initialHint={nativeBrowserDisplayHint(props.id, browserRestoreScope, browserDraft)}
          annotate={
            !browserDraft && state && selection
              ? (page, noteVisible, annotationToolbarHost) => (
                  <AgentBrowserPanel
                    key={JSON.stringify([
                      state.generation,
                      selection.storeId,
                      selection.session.id,
                      page.id,
                    ])}
                    annotationOnly
                    annotationToolbarHost={annotationToolbarHost}
                    expectedBrowserId={page.control?.browserId}
                    bridge={bridge}
                    scope={{
                      generation: state.generation,
                      viewSelection: selection.viewSelection ?? selection.viewGeneration,
                      historyEpoch: state.historyEpoch ?? 0,
                      storeId: selection.storeId,
                      sessionId: selection.session.id,
                      workspaceId: selection.session.workspaceId,
                      contextSelectionId: selection.session.contextSelectionId,
                    }}
                    visible={noteVisible}
                    canRead={selection.canReadExtensions === true}
                    canInvoke={selection.canInvokeExtensions === true}
                    submissions={state.callerSubmissions}
                    onAnnotate={(capture) => {
                      if (
                        generation.current !== state.generation ||
                        selected.current !== selection.session.id ||
                        capture.source.browserId !== page.control?.browserId
                      )
                        return;
                      const key = imageScope(selection.storeId, selection.session.id);
                      if (draftOwner.current !== key) return;
                      if (!noteDraftStates.current.has(key))
                        throw Error('browser_draft_not_loaded');
                      browserNotes.add(key, capture);
                    }}
                  />
                )
              : undefined
          }
          controlTools={(page) =>
            !browserDraft && state && selection ? (
              <NativeBrowserLeaseControls
                bridge={bridge}
                scope={{
                  generation: state.generation,
                  viewSelection: selection.viewSelection ?? selection.viewGeneration,
                  historyEpoch: state.historyEpoch ?? 0,
                  storeId: selection.storeId,
                  sessionId: selection.session.id,
                  workspaceId: selection.session.workspaceId,
                  contextSelectionId: selection.session.contextSelectionId,
                }}
                page={page}
                visible={props.visible}
                canRead={selection.canReadExtensions === true}
                canInvoke={selection.canInvokeExtensions === true}
                submissions={state.callerSubmissions}
              />
            ) : null
          }
        />
      )}
      closeBrowser={browserHandlers.close}
      restoreBrowser={
        browserDraft && window.kiteNative?.restoreBrowserDraft
          ? () => restoreNativeBrowserDraft(browserDraft)
          : browserRestoreScope && window.kiteNative?.restoreBrowser
            ? async () => {
                const key = JSON.stringify([
                  browserRestoreScope,
                  agentBrowserRequest,
                  browserLeaseRestore,
                ]);
                try {
                  const page = await restoreNativeBrowserTab(browserRestoreScope);
                  if (freshBrowserRestore.current === key) verifiedBrowserRestore.current = key;
                  return page;
                } catch (error) {
                  if (verifiedBrowserRestore.current === key) verifiedBrowserRestore.current = '';
                  throw error;
                }
              }
            : undefined
      }
      browserRestoreKey={
        browserDraft
          ? JSON.stringify(['draft', browserDraft])
          : browserRestoreScope
            ? JSON.stringify([browserRestoreScope, agentBrowserRequest, browserLeaseRestore])
            : undefined
      }
      browserPending={
        !!pendingReading ||
        (!!selected.current &&
          !selection?.session.parentSessionId &&
          !browserRestoreScope &&
          !preparing &&
          !utilityView)
      }
      childTabRequest={
        !preparing && !utilityView && childTabRequest?.parent === childParent
          ? childTabRequest
          : undefined
      }
      onChildSessionChange={(target) => {
        const previous = requestedChildTab.current;
        if (!target && !previous) return;
        if (
          target &&
          previous?.parent === childParent &&
          previous.sessionId === target.sessionId &&
          previous.executionId === target.executionId
        )
          return;
        const next = target
          ? {
              ...target,
              parent: childParent,
              cached: !!environment.childForTab(target.sessionId, target.executionId)?.facts,
            }
          : undefined;
        requestedChildTab.current = next;
        if (next?.cached) startTransition(() => setActiveChildTab(next));
        else setActiveChildTab(next);
      }}
      shellTabRequest={
        !preparing && !utilityView && shellTabRequest?.parent === childParent
          ? shellTabRequest
          : undefined
      }
      renderShell={!preparing && !utilityView ? environment.renderShell : undefined}
      renderTrajectory={
        retainedChangesPreview?.canReadTrajectory
          ? ({ closeButton }) => (
              <NativeTrajectory
                preview
                visible={false}
                closeButton={closeButton}
                bridge={bridge}
                generation={state?.generation ?? generation.current}
                storeId={retainedChangesPreview.storeId}
                sessionId={retainedChangesPreview.sessionId}
                stateCache={trajectoryReadings.current}
                projectionCache={trajectoryProjections.current}
              />
            )
          : !preparing && !utilityView && selection?.canReadTrajectory === true
            ? ({ visible, closeButton }) => (
                <NativeTrajectory
                  visible={visible && !settingsOpen}
                  closeButton={closeButton}
                  bridge={bridge}
                  generation={state?.generation ?? generation.current}
                  storeId={selection.storeId}
                  sessionId={selection.session.id}
                  selection={selection.viewSelection}
                  stateCache={trajectoryReadings.current}
                  projectionCache={trajectoryProjections.current}
                />
              )
            : undefined
      }
      trajectoryPreview={!!retainedChangesPreview?.canReadTrajectory}
      childConversationCache={{
        parent: childParent,
        scope: JSON.stringify([childRootGeneration, childDisplay?.storeId, reasoningAccessEpoch]),
        revision: JSON.stringify([state?.historyEpoch ?? 0, domMembership.current.revision]),
        restoreInteractive: !settingsOpen && environment.childDisplayAvailable,
        interactive: !settingsOpen && childReadAvailable,
        readActive: ({ sessionId, executionId }) => {
          const detail = environment.childForTab(sessionId, executionId);
          if (!detail?.facts) return undefined;
          return (
            !settingsOpen &&
            childReadAvailable &&
            nativeChildReadingAvailable(detail) &&
            (!!childReading ||
              (!!selection && selected.current === selection.session.id && !directory?.unavailable))
          );
        },
      }}
      renderChildSession={({ sessionId, executionId, onTitleChange }) => {
        const requested =
          childTabRequest?.parent === childParent &&
          childTabRequest.sessionId === sessionId &&
          childTabRequest.executionId === executionId
            ? childTabRequest
            : undefined;
        const reportFocus = requested?.reportFocus;
        return (
          <NativeChildDetail
            bridge={bridge}
            imagePreviews={imageDrafts.previews}
            child={environment.childForTab(sessionId, executionId)}
            generation={state?.generation ?? generation.current}
            storeId={childDisplay?.storeId ?? ''}
            sessionId={sessionId}
            executionId={executionId}
            reportFocus={reportFocus}
            onReportFocused={completeChildReportFocus}
            onOpeningNeedsHistory={environment.setChildOpeningNeedsHistory}
            executionUnconfirmed={executionUnconfirmed}
            readActive={
              !settingsOpen &&
              childReadAvailable &&
              (!!childReading ||
                (!!selection &&
                  selected.current === selection.session.id &&
                  !directory?.unavailable))
            }
            onTitleChange={onTitleChange}
            readingCache={childReadings.current}
            renderTurnOutputs={(turn, opening) =>
              outputFiles.renderChildTurnOutputs(sessionId, turn, opening)
            }
            turnOutputFacts={(turnId, opening) =>
              outputFiles.turnOutputFacts(sessionId, turnId, opening)
            }
            writeClipboardText={window.kiteNative?.writeClipboardText}
          />
        );
      }}
      fileChangesContent={
        retainedChangesPreview
          ? (closeButton) => (
              <NativeWorkspaceChangesPreview
                bridge={bridge}
                generation={state?.generation ?? generation.current}
                observation={workspaceChanges}
                closeButton={closeButton}
              />
            )
          : !preparing && !utilityView && selection
            ? (closeButton) => (
                <NativeWorkspaceChanges
                  bridge={bridge}
                  closeButton={closeButton}
                  generation={state?.generation ?? generation.current}
                  selection={selection}
                  fileSelection={workspaceChangeSelection}
                  observation={workspaceChanges}
                  related={
                    worktreePair &&
                    activeWorktreeSide && {
                      pair: worktreePair,
                      side: activeWorktreeSide,
                      views: changesByWorktree,
                      refresh: relatedChanges.refresh,
                    }
                  }
                />
              )
            : undefined
      }
      fileChangesPreview={!!retainedChangesPreview}
      fileTabRequest={outputFiles.request}
      renderFile={({ target, visible }) => {
        if (!('messageId' in target)) return outputFiles.renderFile({ target });
        if (!state || !selection || !visible || selection.permissionUnavailable) return null;
        const message = messagesById.get(target.messageId);
        if (target.storeId !== selection.storeId || target.sessionId !== selection.session.id)
          return null;
        const body =
          message && !message.deferredText ? planReadDocument(message.content) : undefined;
        return (
          <section className="native-file-preview" aria-label={`预览 ${target.name}`}>
            <div className="native-file-preview-viewport native-plan-read-document">
              {target.writeExecution && toolFileReadAvailable ? (
                <NativeExecutionResultRead
                  key={JSON.stringify([replyDisplayScope, target.writeExecution])}
                  bridge={bridge}
                  generation={state.generation}
                  viewSelection={selection.viewSelection ?? selection.viewGeneration}
                  historyEpoch={state.historyEpoch ?? 0}
                  executionId={target.writeExecution.id}
                  resultRevision={target.writeExecution.resultRevision}
                  model={false}
                  planMessageId={target.messageId}
                />
              ) : message?.deferredText && !target.writeExecution ? (
                <NativeMessageText
                  key={JSON.stringify([replyDisplayScope, message.id, message.deferredText.sha256])}
                  bridge={bridge}
                  generation={state.generation}
                  viewSelection={selection.viewSelection ?? selection.viewGeneration}
                  historyEpoch={state.historyEpoch ?? 0}
                  storeId={selection.storeId}
                  message={message}
                  available={toolFileReadAvailable}
                  projectText={planReadDocument}
                  readOnOpen
                />
              ) : body !== undefined ? (
                <pre className="tool-detail">{body}</pre>
              ) : (
                <p role="status">无法读取已保存的计划。</p>
              )}
            </div>
          </section>
        );
      }}
      closeFile={outputFiles.closeFile}
      renderTurnOutputs={outputFiles.renderTurnOutputs}
      environmentInformation={
        environment.hasCard
          ? (openChanges, closeButton) =>
              environment.card(
                <SessionSummaryOverview
                  environment={
                    summaryWorkspace
                      ? {
                          location: state?.localFileReferences ? '本机' : undefined,
                          project: summaryWorkspace.name,
                          path: summaryDirectoryPath,
                        }
                      : undefined
                  }
                  onOpenFolder={openSummaryFolder}
                  context={displayedContextUsage}
                  contextPending={contextUsageLoading || (!displayedSelection && !cachedComposer)}
                  {...summaryChanges}
                  changeRows={summaryWorktrees?.map((row) => ({
                    ...row,
                    onOpenChanges:
                      displayedSelection && openChanges
                        ? () => {
                            if (row.active) return;
                            setWorktreeChoice({ scope: worktreeChoiceScope, side: row.id });
                            openChanges();
                          }
                        : undefined,
                  }))}
                  onOpenChanges={displayedSelection ? openChanges : undefined}
                />,
                closeButton,
              )
          : undefined
      }
      onEnvironmentVisibilityChange={onEnvironmentVisibilityChange}
      onWorkspaceChangesVisibilityChange={setWorkspaceChangesVisible}
      connected={generation.current > 0}
      connectionLabel={
        diagnostics
          ? generation.current > 0
            ? directory?.unavailable
              ? '本地 Agent · 目录状态待核实'
              : '本地 Agent'
            : '本地 Agent'
          : ''
      }
      mutationBusy={pending || !!removingWorkspace}
      defaultExpanded
      actions={{
        newSession: () => prepareConversation(),
        resumeNewConversation: utilityView && preparing ? () => prepareConversation() : undefined,
        newWorkspaceSession: prepareConversation,
        openProjectlessFolder:
          summaryWorkspace && isProjectlessWorkspace(summaryWorkspace.id)
            ? openSummaryFolder
            : undefined,
        addWorkspace: requestAddWorkspace,
        renameWorkspace:
          directory?.canRenameWorkspaces && directoryObservation?.generation === generation.current
            ? (workspaceId, trigger) => {
                const workspace = directory.workspaces.find(({ id }) => id === workspaceId);
                if (workspace)
                  setWorkspaceNameTarget({
                    generation: directoryObservation.generation,
                    storeId: directory.storeId,
                    workspaceId,
                    name: workspace.name,
                    trigger,
                  });
              }
            : undefined,
        removeWorkspace: directory?.unavailable
          ? undefined
          : (id) => void report(() => removeWorkspace(id), true, '移除项目'),
        workspaceRemovalResults,
        manageSession: directory?.canManageSessions ? openSessionDialog : undefined,
        sessionMutationBusy: !!directory?.unavailable || sessionMutationPending,
        pendingSessionMutationIds: sidebarPending.size
          ? new Set([...pendingSessionMutationIds, ...sidebarPending])
          : pendingSessionMutationIds,
        sessionSections: directory?.sessionSidebar?.sections,
        manageSessionSection: directory?.sessionSidebar ? manageSidebarSection : undefined,
        sessionSectionBusy: !!directory?.unavailable || sectionPending,
        sessionMenu:
          directory?.sessionSidebar || nativeWindow
            ? {
                ...(directory?.sessionSidebar
                  ? {
                      setPinned: (id, pinned) => updateSessionSidebar(id, { kind: 'pin', pinned }),
                      setUnread: (id, unread) =>
                        updateSessionSidebar(id, { kind: 'unread', unread }),
                      moveToSection: (id, sectionId) =>
                        updateSessionSidebar(id, { kind: 'move', sectionId }),
                      createSection: (id, trigger) => {
                        const target = sidebarSessionTarget(id);
                        if (target && !sidebarFlights.current.has(id))
                          setSessionSection({ ...target, kind: 'create-and-move', trigger });
                      },
                    }
                  : {}),
                fork: directory?.canManageSessions
                  ? (id) => void forkSidebarSession(id)
                  : undefined,
                copyMarkdown: copySidebarSessionMarkdown,
                permanentDelete: true,
              }
            : undefined,
        sessionMutationResults,
        sessionLookupBusy: sessionMutationPending,
        lookupSessionMutation: (commandId) => void lookupDirectorySessionMutation(commandId),
        lookupWorkspaceRemoval: (commandId) =>
          void report(() => lookupWorkspaceRemoval(commandId), true, '查询移除结果'),
        settings: () => openSettings(),
        scheduledTasks: openScheduledTasks,
        plugins: openPlugins,
        outputLibrary: openOutputLibrary,
        connection: diagnostics
          ? { label: '重新读取目录', run: () => void report(readDirectory) }
          : undefined,
      }}
      onOpen={openConversation}
      newConversation={
        preparing && !utilityView
          ? {
              projects:
                directory?.workspaces
                  .filter(({ id }) => !isProjectlessWorkspace(id))
                  .map((workspace) => ({
                    path: workspace.id,
                    label: workspace.name,
                  })) ?? [],
              workspace: newWorkspace,
              sessionBound: !!boundWorktreeDraft,
              branch: preparationBranch
                ? {
                    ...preparationBranch,
                    current: targetBranch ?? preparationBranch.current,
                    label: targetBranch ?? preparationBranch.label,
                  }
                : undefined,
              worktree: preparationBranch?.repository
                ? {
                    enabled: newWorktree,
                    available: worktreeAvailable,
                    branch: targetWorktreeBranch,
                    currentBranch: preparationBranch.current,
                    issue: !worktreeAvailable
                      ? preparationBranch.label === '尚无提交'
                        ? '项目还没有可用于创建工作树的提交。'
                        : '暂时无法在当前项目创建工作树。'
                      : newWorktree && worktreeBranchUnavailable
                        ? '所选起始分支已不可用，请重新选择。'
                        : undefined,
                    onEnabledChange: setNewWorktree,
                    onBranch: setTargetWorktreeBranch,
                  }
                : undefined,
              busy: pending || firstWorktreePending,
              branchBusy: contextBusy,
              onProject: (id) => void chooseWorkspace(id).catch(() => {}),
              onAddProject: () => void addWorkspace(),
              projectless: directory?.canStartProjectless
                ? { selected: projectless, onSelect: chooseProjectless }
                : undefined,
              onBranch: (branch) =>
                setTargetBranch(branch === newBranch?.current ? undefined : branch),
              onRefreshBranch: () => void chooseWorkspace(newWorkspace).catch(() => {}),
            }
          : undefined
      }
      scheduledTasks={
        primaryUtility === 'scheduled'
          ? {
              ...scheduledTaskProps,
              detailNavigation: { taskId: scheduledDetailId, onChange: changeScheduledDetail },
            }
          : undefined
      }
      outputLibraryPage={
        primaryUtility === 'outputLibrary' ? (
          <NativeOutputLibrary
            key={directory?.storeId}
            bridge={bridge}
            storeId={directory?.storeId}
            generation={state?.generation ?? generation.current}
            revision={state?.outputLibraryRevision ?? 0}
            available={
              !!directory &&
              !directory.unavailable &&
              !state?.callerUnavailable &&
              !state?.backgroundUnavailable
            }
            view={libraryView}
            onView={setLibraryView}
            activeFile={libraryPreview?.file}
            onOpen={openLibraryFile}
            onRemoved={(file, fileGeneration) =>
              setLibraryOpen((value) =>
                value?.generation === fileGeneration &&
                outputLibraryFileKey(value.file) === outputLibraryFileKey(file)
                  ? undefined
                  : value,
              )
            }
            onError={showOperationMessage}
          />
        ) : undefined
      }
      pluginsPage={
        primaryUtility === 'plugins' ? (
          <NativePluginsPage
            key={JSON.stringify([settingsSnapshot.generation, settingsSnapshot.storeId])}
            bridge={bridge}
            state={settingsSnapshot}
            settingsOpen={settingsOpen}
            registrationRevision={state?.promptReferenceRevision}
            marketplaceBrowse={marketplaceBrowse}
            focusSearchOnBrowse={focusMarketplaceSearch}
            onOpenSettings={(target: PluginStoreDestination, origin: HTMLElement) => {
              const { storeId, generation, workspaceId } = settingsSnapshot;
              if (!storeId || settingsOpen) return;
              pluginSettingsOrigin.current = origin;
              setPluginSettingsRoute({ storeId, generation, workspaceId, target });
              setSettingsOpen(true);
            }}
            onTryExample={tryPluginExample}
          />
        ) : undefined
      }
      headerActions={
        <>
          {!preparing && state?.backgroundUnavailable && (
            <span
              role="status"
              className="min-w-0 truncate text-xs text-muted-foreground"
              title="连接暂不可用，当前状态待核实。"
            >
              连接暂不可用，当前状态待核实。
            </span>
          )}
          {!preparing && !utilityView && worktreeExitTarget.kind === 'source' && (
            <DesktopButton
              variant="ghost"
              title={`返回来源会话：${directory?.sessions.find((session) => session.id === worktreeExitTarget.sessionId)?.title || '来源会话'}`}
              aria-label="返回来源会话"
              disabled={
                worktreeExitPending || pending || selected.current !== selection?.session.id
              }
              onClick={() => void report(exitWorktree, false, '返回来源会话')}
            >
              返回来源会话
            </DesktopButton>
          )}
          {!utilityView && !hideSessionPanels && (
            <NativeDiagnostic>
              <DesktopButton
                variant="ghost"
                aria-expanded={toolsOpen}
                onClick={() => {
                  setAgentBrowserOpen(false);
                  setToolsOpen(!toolsOpen);
                }}
              >
                会话工具
              </DesktopButton>
            </NativeDiagnostic>
          )}
          <NativeDiagnostic>
            <DesktopButton variant="ghost" onClick={() => openSettings()}>
              设置
            </DesktopButton>
          </NativeDiagnostic>
        </>
      }
      statusNotice={
        !preparing &&
        selection && (
          <>
            {worktreeExitNotice?.key === imageScope(selection.storeId, selection.session.id) &&
              worktreeExitNotice.nonce === viewIntent.current &&
              selected.current === selection.session.id && (
                <p className="hint" role="status" aria-label="工作树导航">
                  {worktreeExitNotice.text}
                </p>
              )}
            <NativeDiagnostic>
              {inputQueue.error && (
                <div className="queue-operation-notice" role="status">
                  {inputQueue.error}
                  <DesktopButton variant="ghost" onClick={inputQueue.retry}>
                    重新读取队列
                  </DesktopButton>
                </div>
              )}
              {inputQueue.submissions.map((submission) => (
                <div className="queue-operation-notice" key={submission.commandId} role="status">
                  {submission.phase === 'applied'
                    ? '消息已从队列移除，原文尚未放入输入框。'
                    : '队列操作结果尚未确认。'}
                  <DesktopButton
                    variant="ghost"
                    disabled={inputQueue.busy}
                    onClick={() => void inputQueue.lookup(submission.commandId)}
                  >
                    {submission.operation === 'edit' ? '核对并取回原文' : '核对原队列操作'}
                  </DesktopButton>
                </div>
              ))}
              {((diagnostics && historyState.phase === 'complete') ||
                selection.session.historyPurgedAt !== undefined) && (
                <p role="status">
                  {selection.session.historyPurgedAt !== undefined
                    ? '此会话的历史正文已由离线维护清理；原操作回执和执行边界仍保留。'
                    : '历史已完整读取至固定高水位；当前执行事实仍须核实。'}
                </p>
              )}
              {selection.runs
                .filter(() => diagnostics)
                .map((run) => (
                  <p key={run.id}>轮次：{run.status}</p>
                ))}
              {executionUnconfirmed && (
                <p role="status" aria-label="会话执行状态待核实">
                  {executionOwner === 'unheld'
                    ? '原执行者已释放，执行状态待核实。'
                    : '无法核实原执行者，执行状态待核实。'}
                  历史记录已保留，尚未确认的执行结果不会自动重试。
                </p>
              )}
              {diagnostics && (
                <p role="status" aria-label="当前会话后台状态">
                  后台状态：{unfinishedJobs} 项未结束，{unknownJobs} 项未知
                  {executionUnconfirmed ? ' · 执行状态待核实' : ''}
                  {state?.selection?.viewLoading ||
                  state?.selection?.permissionUnavailable ||
                  state?.backgroundUnavailable
                    ? ' · 上次确认状态'
                    : ''}
                </p>
              )}
            </NativeDiagnostic>
          </>
        )
      }
      interaction={
        !preparing &&
        !selectionHandoff &&
        (hasPendingInteraction || pendingPlanReviews.size > 0) ? (
          <>
            {hasPendingInteraction && interactionCards}
            {hasPendingRootInteraction &&
              activeInputRun &&
              activeInputRun.sessionId === selection?.session.id &&
              activeInputRun.originStoreId === selection.storeId && (
                <DesktopButton
                  aria-label="停止任务"
                  disabled={cancelCurrentRunDisabled || activeInputRun.status === 'cancelling'}
                  onClick={() => void write(stopCurrentRun)}
                >
                  {activeInputRun.status === 'cancelling' ? '正在停止…' : '停止任务'}
                </DesktopButton>
              )}
            {Array.from(pendingPlanReviews, (card) => {
              const identity = questionDraftKey(card);
              return (
                <Fragment key={identity}>
                  {!anchoredPlanReviews.has(identity) && (
                    <NativePlanReviewMessage identity={identity} register={registerPlanDocument} />
                  )}
                  {renderInteraction(card, false)}
                </Fragment>
              );
            })}
          </>
        ) : undefined
      }
      interactionHidesPrompt={!!hasPendingRootInteraction && !selectionHandoff}
      composer={
        composerPreviewScope && !worktreeInSession && cachedComposer?.available !== false
          ? {
              scopeKey: composerPreviewScope,
              draft: visibleComposerDraft(
                composerPreviewScope,
                draftCache.current.get(composerPreviewScope)?.content ??
                  cachedComposer?.draft ??
                  '',
              ),
              showPromptReferences: true,
              onChange: () => {},
              onSend: () => {},
              onCancel: () => {},
              inputLabel: '当前会话私有草稿',
              inputPlaceholder: '输入新的想法',
              promptHidden: cachedComposer?.promptHidden,
              onFileReferences: () => [],
              onFilesSelected: () => {},
              onImageFiles: () => {},
              active: cachedComposer?.active ?? false,
              sendLabel: cachedComposer?.sendLabel,
              // Revalidating a cached page must not look like a queue edit to the composer.
              queueFocusKey,
              queue: cachedComposer?.queueItems
                ? {
                    items: cachedComposer.queueItems,
                    disabled: true,
                    onEdit: () => {},
                    onDelete: () => {},
                    onReorder: () => {},
                    onSteer: () => {},
                  }
                : undefined,
              contextHasInput: browserNotes.get(composerPreviewScope).length > 0,
              ...visibleComposerAttachments(composerPreviewScope),
              onRemoveFile: () => {},
              onRemoveImage: () => {},
              context: (
                <div
                  inert
                  onClickCapture={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                  }}
                  onKeyDownCapture={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                  }}
                >
                  <BrowserAnnotationCards
                    owner={browserNotes}
                    scope={composerPreviewScope}
                    error={
                      noteSaveError.key === composerPreviewScope ? noteSaveError.message : undefined
                    }
                  />
                </div>
              ),
              cacheMetrics: cachedComposer?.cacheMetrics,
              contextUsage: cachedComposer?.contextUsage,
              contextUsageLoading: !!cachedComposer && contextUsageLoading,
              metricsLoading: !cachedComposer?.cacheMetrics && !cachedComposer?.contextUsage,
              stopping: cachedComposer?.stopping ?? false,
              preferStop: cachedComposer?.waitingForAskUser,
              disabled: false,
              readOnly: true,
              sessionLoading: true,
              readGate: { send: true, permission: true, cancel: true },
              permission: cachedComposer?.permission,
              planActive: planModes.current.has(composerPreviewScope),
              onPermissionChange: cachedComposer?.permission ? () => {} : undefined,
              options: (
                <>
                  <NativeModelPicker
                    bridge={bridge}
                    generation={state?.generation ?? 0}
                    preview={cachedComposer ?? pendingModelDisplay}
                    value={{}}
                    onChange={() => {}}
                    onReady={() => {}}
                    snapshots={modelSnapshots.current}
                  />
                </>
              ),
            }
          : (worktreeInSession || (frame.preparation && !pendingReading)) && state && directory
            ? {
                draft: preparationComposerDraft,
                formId: worktreeRetryFormId,
                alternateSend: worktreeRetryCommand
                  ? {
                      value: worktreeContinueSubmit,
                      disabled: worktreeActionDisabled,
                      onSend: () => sendFirst(worktreeRetryCommand),
                    }
                  : undefined,
                scopeKey: newImageScope,
                promptReferenceRootLabel: directory.workspaces.find(({ id }) => id === newWorkspace)
                  ?.name,
                promptReferenceCache: promptReferenceCache.current,
                promptReferenceScope: JSON.stringify([
                  state.generation,
                  newImageScope,
                  directory.workspaces.find(({ id }) => id === newWorkspace)?.rootUri,
                  state.backgroundUnavailable,
                ]),
                promptReferenceRevision: JSON.stringify([...referenceRevision, newBranch?.current]),
                unavailablePromptReferenceKeys: unavailableDraftReferences,
                promptReferences: (query) =>
                  searchPromptReferences(
                    projectless ? undefined : newWorkspace,
                    'new-conversation',
                    query,
                  ),
                onFileReferences: projectless ? undefined : imageDrafts.fileReferences,
                imageLimit: inputImageCount,
                ...preparationComposerAttachments,
                imageError:
                  (noteSaveError.key === newTextScope ? noteSaveError.message : '') ||
                  (preparationAttachmentReadError ? undefined : imageDrafts.error(newImageScope)),
                onValidateAttachments: (images, files) =>
                  imageDrafts.validateAttachments(newImageScope, images, files),
                onFilesSelected: (files) => imageDrafts.addFiles(newImageScope, files),
                onRemoveFile: (id) => imageDrafts.removeIds([id]),
                onImageFiles: (files) => {
                  return imageDrafts.add(newImageScope, files);
                },
                onRemoveImage: (id) => imageDrafts.removeIds([id]),
                onChange: changeNewDraft,
                onSend: sendFirst,
                planActive: planModes.current.has(newImageScope),
                onPlanChange: (active) =>
                  boundWorktreeDraft
                    ? changeSessionPlanMode(directory.storeId, newDraftSessionId, active)
                    : changePlanMode(newImageScope, active),
                active: false,
                stopping: false,
                disabled: pending,
                readOnly: preparationComposerReadOnly,
                readGate: {
                  send: preparationSendReadGated,
                },
                sessionLoading: !preparing,
                sending: sending && !worktreeStopCommand,
                sendLoading,

                sendDisabled: preparationSendDisabled || worktreeSendBlocked,
                inputLabel: worktreeInSession ? '当前会话私有草稿' : '新对话草稿',
                sendLabel: planModes.current.has(newImageScope) ? '发送计划任务' : '发送首条消息',
                permission: preparedPermission,
                fullPermissionScope: JSON.stringify([directory.storeId, 'new-conversation']),
                confirmFullPermission,
                onPermissionChange: setNewPermission,
                permissionDisabled: pending,
                options: (
                  <NativeModelPicker
                    key={JSON.stringify([directory.storeId, newModelRevision])}
                    disabled={!preparing || !preparationReadsReady}
                    snapshots={modelSnapshots.current}
                    bridge={bridge}
                    generation={state.generation}
                    preparing={{ storeId: directory.storeId }}
                    revision={String(settingsRevision)}
                    value={newChoice}
                    onChange={setNewChoice}
                    onReady={(ready, choice) =>
                      setNewModelReady((previous) =>
                        JSON.stringify(previous) === JSON.stringify({ ready, choice })
                          ? previous
                          : { ready, choice },
                      )
                    }
                  />
                ),
              }
            : !selectionHandoff && canCompose && selection && state
              ? {
                  draftSource: {
                    subscribe: subscribeEditor,
                    read: () => {
                      const scope = imageScope(selection.storeId, selection.session.id);
                      return visibleComposerDraft(
                        scope,
                        editorDraft.current?.scope === scope ? editorDraft.current.content : draft,
                      );
                    },
                  },
                  draft: visibleComposerDraft(
                    imageScope(selection.storeId, selection.session.id),
                    draft,
                  ),
                  contextHasInput:
                    browserNotes.get(imageScope(selection.storeId, selection.session.id)).length >
                    0,
                  context: (
                    <>
                      <BrowserAnnotationCards
                        owner={browserNotes}
                        scope={imageScope(selection.storeId, selection.session.id)}
                        error={
                          noteSaveError.key ===
                            imageScope(selection.storeId, selection.session.id) &&
                          browserNotes.get(imageScope(selection.storeId, selection.session.id))
                            .length > 0
                            ? noteSaveError.message
                            : undefined
                        }
                      />
                      {imageDrafts.recoveryFailed(
                        imageScope(selection.storeId, selection.session.id),
                      ).length > 0 && (
                        <NativeButton
                          type="button"
                          disabled={
                            pending || historyState.phase !== 'complete' || !!selection.viewLoading
                          }
                          onClick={() =>
                            void write(async () => {
                              const originalGeneration = state.generation;
                              for (const commandId of imageDrafts.recoveryFailed(
                                imageScope(selection.storeId, selection.session.id),
                              )) {
                                if (
                                  generation.current !== originalGeneration ||
                                  selected.current !== selection.session.id
                                )
                                  return;
                                await bridge.request({
                                  method: 'caller.lookup',
                                  generation: originalGeneration,
                                  commandId,
                                });
                              }
                              await refresh();
                            }, false)
                          }
                        >
                          重新恢复附件
                        </NativeButton>
                      )}
                    </>
                  ),
                  queue: inputQueue.queue,
                  queueFocusKey,
                  scopeKey: imageScope(selection.storeId, selection.session.id),
                  promptReferenceRootLabel: directory?.workspaces.find(
                    ({ id }) => id === selection.session.workspaceId,
                  )?.name,
                  promptReferenceCache: promptReferenceCache.current,
                  promptReferenceScope: JSON.stringify([
                    state.generation,
                    selection.storeId,
                    selection.session.workspaceId,
                    selection.session.id,
                    selection.workspaceGit?.executionRootUri,
                    selection.workspaceGit?.executionRootRevision,
                    selection.permissions?.trust?.revision,
                    selection.permissionUnavailable,
                    selection.workspaceUnavailable,
                    state.backgroundUnavailable,
                  ]),
                  promptReferenceRevision: JSON.stringify([
                    ...referenceRevision,
                    selection.workspaceGit?.branch,
                    selection.workspaceGit?.detached,
                    selection.workspaceGit?.filesRevision,
                    selection.workspaceGit?.count,
                  ]),
                  unavailablePromptReferenceKeys: unavailableDraftReferences,
                  promptReferences: (query) =>
                    searchPromptReferences(
                      selection.session.workspaceId,
                      selection.session.id,
                      query,
                    ),
                  onFileReferences: imageDrafts.fileReferences,
                  imageLimit: inputImageCount,
                  ...visibleComposerAttachments(
                    imageScope(selection.storeId, selection.session.id),
                  ),
                  imageError:
                    (noteSaveError.key === imageScope(selection.storeId, selection.session.id) &&
                    !browserNotes.get(imageScope(selection.storeId, selection.session.id)).length
                      ? noteSaveError.message
                      : '') ||
                    imageDrafts.error(imageScope(selection.storeId, selection.session.id)),
                  onValidateAttachments: (images, files) =>
                    imageDrafts.validateAttachments(
                      imageScope(selection.storeId, selection.session.id),
                      images,
                      files,
                    ),
                  onFilesSelected: (files) =>
                    imageDrafts.addFiles(
                      imageScope(selection.storeId, selection.session.id),
                      files,
                    ),
                  onRemoveFile: (id) => imageDrafts.removeIds([id]),
                  onImageFiles: (files) => {
                    return imageDrafts.add(
                      imageScope(selection.storeId, selection.session.id),
                      files,
                    );
                  },
                  onRemoveImage: (id) => imageDrafts.removeIds([id]),
                  onChange: changeDraft,
                  onSend: sendInput,
                  onCompact:
                    selection.canReadContext && !selection.viewLoading
                      ? () =>
                          void compactCurrentSession(
                            imageScope(selection.storeId, selection.session.id),
                          )
                      : undefined,
                  planActive: planMode,
                  onPlanChange: (active) =>
                    changeSessionPlanMode(selection.storeId, selection.session.id, active),
                  onCancel: () => void write(stopCurrentRun),
                  active:
                    (!!activeExecutionRun && !executionUnconfirmed) || manualCompressionObserved,
                  cacheMetrics: cacheMetrics.metrics,
                  contextUsage: displayedContextUsage,
                  contextUsageLoading,
                  cacheMetricsLoading:
                    usageLoadingAvailable && cacheMetrics.pending && !cacheMetrics.metrics,
                  stopping: activeExecutionRun?.status === 'cancelling',
                  preferStop:
                    waitingForAskUser ||
                    (selection.workspaceUnavailable && hasPendingRootInteraction),
                  cancelDisabled: cancelCurrentRunBusinessDisabled || !scopedActiveRun,
                  disabled: pending || inputQueue.busy,
                  readOnly: selected.current !== selection.session.id,
                  readGate: {
                    send:
                      manualCompressionSubmitting ||
                      (!loadedPlanModes.current.has(planScope) && !localWorktreeExit) ||
                      worktreeExitPending ||
                      permissionChanging ||
                      imageDrafts.blocked(imageScope(selection.storeId, selection.session.id)) ||
                      (!nextModelReady && !localWorktreeExit) ||
                      (historyState.phase !== 'complete' && !draftViewReady) ||
                      !!selection.viewLoading,
                    permission: !permissionHistoryReady,
                    cancel:
                      (historyState.phase !== 'complete' && !draftViewReady) ||
                      !!selection.viewLoading,
                  },
                  sessionLoading,
                  sending,
                  sendLoading: sendLoading || (manualCompressionStarting && !draft.trim()),
                  // A routine history scan gates actions without removing the observed label.
                  promptHidden: waitingForPlanReview,
                  permissionWhenPromptHidden:
                    !waitingForPlanReview && hasPendingRootBusinessInteraction,
                  permission: displayedPermission,
                  fullPermissionRequest: permissionRequest,
                  permissionDisabled:
                    pending || !!sessionUnavailable || !permissionRequest.canChoose,
                  permissionPending: permissionChanging || !!permissionRequest.pendingMode,
                  onPermissionChange:
                    displayedPermission || (selection.viewLoading && !hasPermissionDisplay)
                      ? changeCurrentPermission
                      : undefined,
                  sendDisabled:
                    waitingForAskUser ||
                    waitingForPlanReview ||
                    sendContentBlocked ||
                    (!localWorktreeExit && (!nextModelObserved || sessionUnavailable)) ||
                    historyState.phase === 'unavailable',
                  inputLabel: '当前会话私有草稿',
                  inputPlaceholder: '输入新的想法',
                  sendLabel:
                    manualCompressionStarting && !draft.trim()
                      ? '正在压缩上下文'
                      : currentSendLabel,
                  options: (
                    <>
                      <NativeModelPicker
                        snapshots={modelSnapshots.current}
                        prepared={preparedModels}
                        onError={showOperationMessage}
                        bridge={bridge}
                        generation={state.generation}
                        selection={selection}
                        disabled={selected.current !== selection.session.id}
                        revision={String(settingsRevision)}
                        value={modelChoices.current.get(choiceKey) ?? {}}
                        onChange={(choice) => {
                          modelChoices.current.set(choiceKey, choice);
                          choiceChanged((value) => value + 1);
                        }}
                        onReady={(ready, choice, presentation) => {
                          const isCurrentChoice = () =>
                            selected.current === selection.session.id &&
                            generation.current === state.generation &&
                            viewIntent.current === choiceViewIntent;
                          if (!isCurrentChoice()) return;
                          setResolvedChoice((previous) => {
                            if (!isCurrentChoice()) return previous;
                            const value = {
                              identity: choiceIdentity,
                              choice,
                              ready,
                              ...presentation,
                              settled: presentation?.settled ?? false,
                            };
                            return JSON.stringify(previous) === JSON.stringify(value)
                              ? previous
                              : value;
                          });
                        }}
                      />
                      <NativeDiagnostic>
                        <NativeButton
                          type="button"
                          disabled={pending}
                          onClick={() =>
                            void write(async () => {
                              const original = {
                                generation: generation.current,
                                epoch: readLifecycle.current.epoch,
                                view: viewIntent.current,
                                sessionId: selection.session.id,
                                storeId: selection.storeId,
                                workspaceId: selection.session.workspaceId,
                                revision: draftRevision.current,
                              };
                              const key = imageScope(original.storeId, original.sessionId);
                              // Reconcile only the CAS revision; keep the payload from this click.
                              const payload = {
                                content: draftCache.current.get(key)?.content ?? draft,
                                ...(browserNotes.get(key).length ||
                                noteDraftStates.current.get(key)?.signature
                                  ? {
                                      browserAnnotations: browserNotes.document(key),
                                      annotationImageOffset: imageDrafts.get(key).length,
                                    }
                                  : {}),
                              };
                              let revision = original.revision;
                              const consumed = consumedDraft.current;
                              if (
                                consumed?.generation === original.generation &&
                                consumed.view === original.view &&
                                consumed.storeId === original.storeId &&
                                consumed.workspaceId === original.workspaceId &&
                                consumed.sessionId === original.sessionId &&
                                consumed.proof.revision === String(revision)
                              ) {
                                const ownsRead = () =>
                                  isCurrentRead(
                                    original.generation,
                                    original.epoch,
                                    original.view,
                                  ) &&
                                  selected.current === original.sessionId &&
                                  draftOwner.current === key &&
                                  draftRevision.current === original.revision;
                                let saved: NativeResult;
                                try {
                                  saved = await bridge.request({
                                    method: 'draft.read',
                                    generation: original.generation,
                                    sessionId: original.sessionId,
                                  });
                                } catch (cause) {
                                  if (!ownsRead()) return;
                                  throw cause;
                                }
                                if (!ownsRead()) return;
                                if (
                                  saved &&
                                  'content' in saved &&
                                  'revision' in saved &&
                                  saved.id === consumed.proof.id &&
                                  saved.storeId === original.storeId &&
                                  saved.workspaceId === original.workspaceId &&
                                  saved.rootSessionId === original.sessionId &&
                                  saved.content === '' &&
                                  saved.revision === revision + 1 &&
                                  saved.consumedFrom?.commandId === consumed.commandId &&
                                  saved.consumedFrom.revision === revision
                                )
                                  draftRevision.current = revision = saved.revision;
                                if (consumedDraft.current === consumed)
                                  consumedDraft.current = undefined;
                              }
                              const saved = await bridge.request({
                                method: 'draft.write',
                                generation: original.generation,
                                sessionId: original.sessionId,
                                revision,
                                ...payload,
                              });
                              if (
                                saved &&
                                'content' in saved &&
                                'revision' in saved &&
                                generation.current === original.generation &&
                                viewIntent.current === original.view &&
                                selected.current === original.sessionId
                              ) {
                                draftRevision.current = saved.revision;
                                const current = noteDraftStates.current.get(key);
                                if (current) {
                                  current.revision = saved.revision;
                                  current.signature = JSON.stringify({
                                    content: saved.content,
                                    browserAnnotations: saved.browserAnnotations ?? [],
                                    annotationImageOffset: saved.annotationImageOffset ?? 0,
                                    outputFiles: saved.outputFiles ?? [],
                                  });
                                  current.managed = true;
                                  current.uncertain = false;
                                  current.consumedCommand = undefined;
                                }
                              }
                            }, false)
                          }
                        >
                          保留草稿
                        </NativeButton>
                      </NativeDiagnostic>
                    </>
                  ),
                }
              : undefined
      }
      readOnlyReason={selection?.session.parentSessionId ? '子会话只读' : undefined}
      browserTabRequest={
        webLinkRequest &&
        state &&
        selection &&
        webLinkRequest.generation === state.generation &&
        webLinkRequest.sessionId === selection.session.id &&
        webLinkRequest.viewIntent === viewIntent.current &&
        !preparing &&
        !utilityView
          ? {
              requestId: webLinkRequest.requestId,
              createIfMissing: true,
              onOpen: (id) => {
                setWebLinkRequest((pending) => (pending === webLinkRequest ? undefined : pending));
                if (
                  generation.current !== webLinkRequest.generation ||
                  selected.current !== webLinkRequest.sessionId ||
                  viewIntent.current !== webLinkRequest.viewIntent
                )
                  return;
                void report(async () => {
                  if (!window.kiteNative?.browserRequest) throw Error('browser_unavailable');
                  await window.kiteNative.browserRequest({
                    action: 'navigate',
                    id,
                    input: webLinkRequest.url,
                  });
                });
              },
            }
          : agentBrowserOpen && selection && !preparing && !utilityView
            ? {
                requestId: agentBrowserRequest,
                createIfMissing: false,
              }
            : undefined
      }
      detailPanel={
        libraryPreview
          ? {
              label: '资料预览',
              title: libraryPreview.file.name,
              content: (
                <div className="output-library-preview">
                  {typeof libraryPreviewTarget === 'object' ? (
                    outputFiles.renderFile({ target: libraryPreviewTarget })
                  ) : (
                    <NativeFilePreviewStatus
                      state={
                        libraryPreviewTarget === 'unavailable'
                          ? { message: '无法读取文件信息', retry: true }
                          : 'loading'
                      }
                      onRetry={() => openLibraryFile(libraryPreview.file, true)}
                    />
                  )}
                </div>
              ),
              onClose: closeLibraryPreview,
            }
          : diagnostics && toolsOpen
            ? {
                label: '会话与任务',
                content: (
                  <>
                    {renderSessionTools()}
                    {selection && state && (
                      <NativeExtensions
                        key={JSON.stringify([
                          state.generation,
                          selection.viewSelection,
                          state.historyEpoch,
                          selection.storeId,
                          selection.session.id,
                          selection.session.contextSelectionId,
                        ])}
                        bridge={bridge}
                        scope={{
                          generation: state.generation,
                          viewSelection: selection.viewSelection ?? selection.viewGeneration,
                          historyEpoch: state.historyEpoch ?? 0,
                          storeId: selection.storeId,
                          sessionId: selection.session.id,
                          workspaceId: selection.session.workspaceId,
                          contextSelectionId: selection.session.contextSelectionId,
                        }}
                        submissions={state.callerSubmissions}
                        canRead={selection.canReadExtensions === true}
                        canInvoke={selection.canInvokeExtensions === true}
                      />
                    )}
                  </>
                ),
                onClose: () => setToolsOpen(false),
              }
            : undefined
      }
    />
  );
  if (
    pluginSettingsRoute &&
    pluginSettingsRoute.generation === settingsSnapshot.generation &&
    pluginSettingsRoute.storeId === settingsSnapshot.storeId &&
    pluginSettingsRoute.workspaceId === settingsSnapshot.workspaceId
  )
    Object.assign(settingsSnapshot, { pluginRoute: pluginSettingsRoute });
  const closeSettings = () => {
    setSettingsOpen(false);
    setPluginSettingsRoute(undefined);
    const origin = pluginSettingsOrigin.current;
    pluginSettingsOrigin.current = null;
    if (origin)
      requestAnimationFrame(() => {
        const destination = origin.isConnected
          ? origin
          : document.querySelector<HTMLInputElement>('.kite-plugin-storefront input');
        destination?.focus({ preventScroll: true });
      });
  };
  const settingsActions = {
    bridge,
    onClose: closeSettings,
    onBrowsePlugins: () => {
      if (readLifecycle.current.quitting) return;
      pluginSettingsOrigin.current = null;
      focusMarketplaceSearch.current = true;
      openPlugins();
      closeSettings();
    },
    onReturnToSession: (scope: NativeSettingsPluginSession) => {
      if (
        !matchesNativeSettingsPluginSession(scope, settingsSnapshot) ||
        scope.sessionId !== selected.current ||
        readLifecycle.current.quitting
      )
        return;
      if (primaryUtility) {
        pluginSettingsOrigin.current = null;
        showConversationPage();
      }
      closeSettings();
    },
    onEditorChange: setEditor,
    onThemeChange: theme.onChange,
    onSaved: () => setSettingsRevision((value) => value + 1),
  };
  return windowFrame(
    <CommittedErrorFeedback report={showOperationMessage}>
      <ChildAgentIconSlotsContext.Provider value={environment.childAgentIconSlots}>
        {outputFiles.withReferences(sessionPage)}
      </ChildAgentIconSlotsContext.Provider>
      {settingsOpen &&
        (settingsPort ? (
          <NativeSettingsRoot
            {...settingsActions}
            port={settingsPort}
            state={settingsSnapshot}
            onUnavailable={() => setError('暂时无法打开设置，请重试。')}
          />
        ) : (
          <NativeSettingsWorkspace
            {...settingsActions}
            state={{ ...settingsSnapshot, instanceId: 'local-settings' }}
          />
        ))}
      {workspaceNameEditor && (
        <NativeWorkspaceNameDialog
          name={workspaceNameEditor.name}
          trigger={workspaceNameEditor.trigger}
          onClose={() =>
            setWorkspaceNameTarget((target) =>
              target === workspaceNameEditor ? undefined : target,
            )
          }
          onSave={async (name) => {
            const { generation: observedGeneration, storeId, workspaceId } = workspaceNameEditor;
            const epoch = readLifecycle.current.epoch;
            if (!bridge || !isCurrentRead(observedGeneration, epoch))
              throw Error('workspace_name_scope_changed');
            const value = await bridge.request({
              method: 'workspace.rename',
              generation: observedGeneration,
              expectedStoreId: storeId,
              workspaceId,
              name,
            });
            if (!isCurrentRead(observedGeneration, epoch)) return;
            if (!value || !('workspaces' in value) || value.storeId !== storeId)
              throw Error('workspace_name_unavailable');
            acceptDirectory(value);
          }}
        />
      )}
      {sessionSection &&
        sessionSection.storeId === directory?.storeId &&
        sessionSection.generation === directoryObservation?.generation && (
          <NativeSessionSectionDialog
            initialName={sessionSection.kind === 'rename' ? sessionSection.name : undefined}
            moveSession={sessionSection.kind === 'create-and-move'}
            available={
              !!directory.sessionSidebar &&
              !directory.unavailable &&
              (sessionSection.kind === 'create-and-move'
                ? !!sidebarSessionTarget(sessionSection.sessionId)
                : sessionSection.kind === 'create' ||
                  directory.sessionSidebar.sections.some(
                    ({ id }) => id === sessionSection.sectionId,
                  ))
            }
            onClose={() => setSessionSection(undefined)}
            onSave={(name) =>
              sessionSection.kind === 'create-and-move'
                ? changeSidebarSession(sessionSection, { kind: 'create', name })
                : changeSidebarSection(
                    sessionSection,
                    sessionSection.kind === 'rename'
                      ? { kind: 'rename', sectionId: sessionSection.sectionId, name }
                      : { kind: 'create', name },
                  )
            }
            returnFocus={() => {
              const { trigger } = sessionSection;
              requestAnimationFrame(() => {
                const replacement =
                  sessionSection.kind === 'create-and-move'
                    ? document.querySelector<HTMLButtonElement>(
                        `.session-heading[data-session-id="${CSS.escape(sessionSection.sessionId)}"] .session-row`,
                      )
                    : undefined;
                const button = trigger.isConnected ? trigger : replacement;
                if (button && !button.disabled && !button.closest('[hidden],[inert]'))
                  button.focus({ preventScroll: true });
                else
                  document
                    .querySelector<HTMLButtonElement>('.primary-navigation .new-session')
                    ?.focus();
              });
            }}
          />
        )}
      {sessionDialog && (
        <NativeDirectorySessionDialog
          dialog={sessionDialog}
          pending={sessionMutationPending}
          toast={{
            message: sessionDialogFeedback.message,
            onDismiss: sessionDialogFeedback.dismiss,
          }}
          observeAvailable={!!directory && !directory.unavailable}
          onClose={closeSessionDialog}
          returnFocus={() => {
            const trigger = sessionDialogTrigger.current;
            if (trigger?.isConnected && !trigger.disabled) trigger.focus();
            else
              document
                .querySelector<HTMLButtonElement>('.primary-navigation .new-session')
                ?.focus();
          }}
          onObserve={() => {
            const target = sessionDialogTarget.current;
            if (target) void observeDirectorySession(target);
          }}
          onSubmit={(title) => void submitDirectorySession(title)}
        />
      )}
    </CommittedErrorFeedback>,
  );
}
