import type { DialogLanguage } from '@kite-ai/i18n/locale';
import type { TrajectoryProjection } from '@kite-ai/trajectory';
import {
  type OutputLibraryItem,
  ReadingStateCache,
  type SessionChildTabRequest,
  type SessionChildTarget,
  type SessionShellTabRequest,
  type TrajectoryViewState,
} from '@kite-ai/ui/desktop';
import { displayText, useTranslation } from '@kite-ai/ui/desktop/messages';
import {
  startTransition,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { AgentBrowserPresentation } from '../agent-browser-presentation';
import { BrowserAnnotationDrafts } from '../browser-annotation-drafts';
import type { DesktopEditor } from '../file-changes-bridge';
import { useNativeApprovalPresentation } from '../native-approval-presentation';
import type {
  NativeBranchFacts,
  NativeBridge,
  NativeCallerMetadata,
  NativeConversationResult,
  NativeCreation,
  NativeDirectory,
  NativeDraft,
  NativeHistoryChange,
  NativeSettingsCommit,
  NativeState,
  NativeWorktreePreparation,
} from '../native-bridge';
import { isPendingSessionMutation } from '../native-bridge';
import type { NativeBrowserBridge } from '../native-browser-bridge';
import type { NativeChildDetailProps } from '../native-child-detail';
import { useNativeDiagnostics } from '../native-diagnostics';
import type { DirectorySessionDialog } from '../native-directory-session-dialog';
import { NativeDisplayCache } from '../native-display-cache';
import { useNativeErrorFeedback, useNativeFeedback } from '../native-error-feedback';
import {
  confirmNativeFullPermission,
  type useNativeSessionPermissionChoice,
} from '../native-full-permission-confirmation';
import { type HistoryState, NativeHistory } from '../native-history';
import { NativeHistoryDisplay } from '../native-history-display';
import { useNativeInputImages } from '../native-input-images';
import { humanReadableOperationError } from '../native-message';
import { NativeModelCatalogueRevision } from '../native-model-catalogue-revision';
import {
  type NativeModelChoice,
  type NativeModelDisplay,
  NativeModelSnapshots,
  type NativePreparedModels,
} from '../native-model-picker';
import type { LibraryView } from '../native-output-library';
import type {
  NativeMarketplaceBrowseState,
  PluginBackLink,
  PluginPageNavigation,
} from '../native-plugins-page';
import { desktopDirectory, NativeDirectoryProjection } from '../native-presentation';
import { isProjectlessWorkspace, projectlessDraftWorkspace } from '../native-projectless';
import { NativeReasoningCache } from '../native-reasoning';
import { NativeSessionRecovery } from '../native-session-recovery';
import {
  NativeSessionSearch,
  PagedNativeSessionSearch,
  UnavailableNativeSessionSearch,
} from '../native-session-search';
import { useNativeTheme } from '../native-theme';
import { NativePlainHistory, NativeTranscriptProjection } from '../native-transcript';
import { NativeTranscriptDisplay } from '../native-transcript-display';
import type { WorkspaceChangeSelection } from '../native-workspace-changes';
import { worktreePreparationEnded } from '../native-worktree-preparation';
import { cleanupNativeTrajectoryCaches } from '../trajectory-bridge';
import { useNativePermissionChange } from '../use-native-permission-change';
import type { NativeWorkspaceGitStatus } from '../workspace-changes-bridge';
import {
  type CachedComposer,
  type DirectorySessionTarget,
  emptyHistory,
  firstConversationPublished,
  hasGitContext,
  type InteractionDraft,
  idleDraftQueue,
  imageScope,
  type PermissionMode,
  type SessionSectionEditor,
  type StateReadIntent,
} from './shared';

export type FirstSendOrder = {
  sentAt: number;
  activeRuns: ReadonlyMap<string, string>;
  unpublished: ReadonlyMap<string, string>;
};

export function useDesktopState(
  {
    bridge,
    nativeWindow,
  }: {
    bridge: NativeBridge &
      Partial<import('../native-bridge').NativeStartupBridge> &
      Partial<import('../native-bridge').NativeWindowBridge> &
      Partial<NativeBrowserBridge>;
    nativeWindow: boolean;
  },
  getSessionSelection: () => { finishRemovedSelection(value: NativeState): void },
  getNavigationActions: () => {
    permissionRequest: ReturnType<typeof useNativeSessionPermissionChoice>;
  },
) {
  const diagnostics = useNativeDiagnostics();
  const [computerFrame, setComputerFrame] = useState<import('../native-bridge').ComputerFrame>();
  useEffect(() => bridge.onComputerFrame?.(setComputerFrame), [bridge]);
  const confirmFullPermission = useCallback(
    (options: { language: DialogLanguage; signal: AbortSignal }) =>
      confirmNativeFullPermission(bridge, options),
    [bridge],
  );
  const changeCurrentPermission = useNativePermissionChange((mode) => {
    if (mode !== 'full') getNavigationActions().permissionRequest.choose(mode);
  });
  const permissionWriting = useRef(new Set<string>());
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
  const pluginNavigation = useRef<PluginPageNavigation | null>(null);
  const [pluginBackLink, setPluginBackLink] = useState<PluginBackLink>();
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
    selectionForDisplayOnly?: boolean;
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
  const preparationDrafts = useRef(
    new Map<string, { content: string; transfer?: { targetKey: string; workspaceId: string } }>(),
  );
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
  const [contextBusy, setContextBusy] = useState<boolean | 'selection'>(false);
  const [newPermission, setNewPermission] = useState<'accept_edits' | 'auto' | 'full'>();
  const [newChoice, setNewChoice] = useState<NativeModelChoice>({});
  const [newModelRevision, setNewModelRevision] = useState(0);
  const [newModelReady, setNewModelReady] = useState<{
    ready: boolean;
    choice?: NativeModelChoice;
    display?: NativeModelDisplay;
  }>({ ready: false });
  const [firstSendRows, setFirstSendRows] = useState<
    readonly {
      creation: NativeCreation['input'];
      commandId: string;
      pendingTitle?: string;
      order: FirstSendOrder;
      runId?: string;
    }[]
  >([]);
  const [firstSubmission, setFirstSubmission] = useState<{
    firstSendOrder?: FirstSendOrder;
    targetBranch?: string;
    firstInputRetryToken?: string;
    creation: NativeCreation['input'];
    commandId: string;
    text: string;
    referenceSpan?: readonly [number, number];
    draft: { content: string };
    preparationRevision: number;
    savedPreparationRevision?: number;
    preparationScope?: string;
    choice: NativeModelChoice;
    presentation?: { sourceId: number; model?: NativeModelDisplay };
    plan?: { scope: string; token?: symbol };
    permissionMode: 'accept_edits' | 'auto' | 'full';
    imageIds?: readonly string[];
    images?: readonly { name: string; thumbnailKey?: string }[];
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
  const parkedFirstSubmissions = useRef(
    new Map<
      string,
      { generation: number; page?: number; original: NonNullable<typeof firstSubmission> }
    >(),
  );
  const [, refreshParkedFirstSubmissions] = useState(0);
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
  // Attach may restore the selected Session before the first sidebar page.
  // Its arrival must not replace the freshly hydrated annotation owner.
  const noteStoreId = directory?.storeId ?? state?.selection?.storeId;
  // biome-ignore lint/correctness/useExhaustiveDependencies: Prepared bytes must not cross a Store boundary.
  const browserNotes = useMemo(
    () => new BrowserAnnotationDrafts(bridge, state?.generation),
    [bridge, state?.generation, noteStoreId],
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
        uncertain?: string;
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
  const noteText = useTranslation('activity');
  type NoteError =
    | ''
    | 'referenceInvalid'
    | 'annotationSnapshotNotReadyOrOriginalDelivery'
    | 'imagesAndAnnotationSnapshotsCannotExceed10';
  const latestNoteSaveError = useRef<{ key: string; reason: NoteError }>({
    key: '',
    reason: '',
  });
  const [noteSaveError, setNoteSaveErrorState] = useState(latestNoteSaveError.current);
  const setNoteSaveError = useCallback((reason: NoteError, key = draftOwner.current ?? '') => {
    const previous = latestNoteSaveError.current;
    if (
      (!reason && (!previous.reason || previous.key !== key)) ||
      (previous.key === key && previous.reason === reason)
    )
      return;
    const next = { key, reason };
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
  const [historyDisplay] = useState(() => new NativeHistoryDisplay());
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
  if (bridge && !history.current) {
    let previous: HistoryState['observation'] = 'pending';
    history.current = new NativeHistory(
      bridge,
      (next, incremental) => {
        if (!historyDisplay.accept(next, incremental)) return;
        // Only bulk installation is interruptible. Revocation, selection and
        // incremental updates retain their original scheduling priority.
        const bulk =
          previous === 'recent' &&
          next.observation === 'baseline' &&
          next.phase !== 'unavailable' &&
          next.messages.length > 512;
        previous = next.observation;
        if (bulk) startTransition(() => setHistoryState(next));
        else setHistoryState(next);
      },
      true,
    );
  }
  const [savedDrafts, setSavedDrafts] = useState<{
    drafts: Omit<NativeDraft, 'content'>[];
    nextId: string | null;
  }>();
  const [originalDraft, setOriginalDraft] = useState<NativeDraft>();
  const [queueFocusKey, setQueueFocusKey] = useState(0);
  const [editor, setEditor] = useState<DesktopEditor>('auto');
  const [settingsRevision, setSettingsRevision] = useState(0);
  const settingsCommits = useRef(new NativeModelCatalogueRevision());
  useLayoutEffect(() => {
    if (settingsCommits.current.observe(state, directory?.storeId))
      setSettingsRevision((value) => value + 1);
  }, [state, directory?.storeId]);
  const settingsSaved = useCallback((commit?: NativeSettingsCommit) => {
    if (!commit || settingsCommits.current.commit(commit))
      setSettingsRevision((value) => value + 1);
  }, []);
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
  // A directory event can remove the current page before its removal receipt arrives.
  const directoryRemovalFeedback = useNativeFeedback(draftFeedbackScope);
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
    directoryRemovalFeedback.message;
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
      showOperationMessage(displayText('activity', 'cannotConfirmProjectRemovalRightNow'));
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
                label: `${kind === 'fork' ? displayText('activity', 'createBranch') : kind === 'rename' ? displayText('activity', 'rename') : displayText('activity', 'delete')} · ${label}`,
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
      restored?: { storeId: string; viewSelection: number; workspaceId: string };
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
    firstSendOrder?: FirstSendOrder;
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
    continuation?: { runId: string; contextSelectionId: string };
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
    newBranch?.workspaceId === newWorkspace &&
    newBranch.storeId === directory?.storeId &&
    hasGitContext(newBranch)
      ? newBranch
      : undefined;
  const worktreeAvailable = preparationBranch?.worktreeAvailable === true;
  const worktreeBranchUnavailable =
    targetWorktreeBranch !== undefined &&
    !preparationBranch?.branches.includes(targetWorktreeBranch);
  const worktreeSendBlocked =
    newWorktree && !boundWorktreeDraft && (!worktreeAvailable || worktreeBranchUnavailable);
  const worktreeHeadLabel = preparationBranch?.current ?? displayText('activity', 'currentCommit');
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
  // Publication can precede the selected session's composer. Until that handoff,
  // edits are the next draft and must never start another first submission.
  function ordinaryFirstHandoff() {
    const first = firstRef.current;
    return (
      preparing &&
      !!first &&
      !first.worktree &&
      firstOpenPage.current === pageIntent.current &&
      first.imageScope === preparationImageScope &&
      first.result?.phase !== 'failed' &&
      first.result?.phase !== 'unknown'
    );
  }
  const firstInputAwaitingApplication =
    firstOpenPage.current === pageIntent.current &&
    (!reopenWorktree || reopenWorktree === firstSubmission?.commandId) &&
    firstSubmission?.result?.phase === 'accepted' &&
    !firstConversationPublished(firstSubmission.result);
  const ordinaryFirstUnresolved =
    (!firstSubmission?.worktree && firstSubmission?.result?.phase === 'unknown') ||
    [...parkedFirstSubmissions.current.values()].some(
      (item) =>
        item.generation === generation.current &&
        item.original.result?.phase === 'unknown' &&
        item.original.creation.expectedStoreId === directory?.storeId &&
        (item.original.imageScope === newImageScope ||
          (!!item.original.draft.content.trim() &&
            preparationDraftStore.current.get(newTextScope) === item.original.draft)),
    );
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
        referenceSpan?: readonly [number, number];
        text: string;
        phase: 'sending' | 'unknown' | 'failed' | 'accepted';
        error?: string;
        files?: readonly { name: string }[];
        images?: readonly { name: string; thumbnailKey?: string }[];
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
  // Complete search is an explicit read; opening the app does not fetch the searchable history.
  const rememberedSession = state?.selection;
  useEffect(() => {
    if (
      !bridge?.sidebarPaging ||
      !rememberedSession ||
      rememberedSession.viewLoading ||
      rememberedSession.session.deletedAt ||
      rememberedSession.session.parentSessionId !== null
    )
      return;
    try {
      window.localStorage.setItem(
        'kite.sidebarSelection',
        JSON.stringify({
          storeId: rememberedSession.storeId,
          sessionId: rememberedSession.session.id,
        }),
      );
    } catch {
      // The current reading remains available when browser preferences cannot be saved.
    }
  }, [bridge, rememberedSession]);
  const searchGeneration = state?.generation;
  const pagedSearch = !!directory?.paging;
  const readSidebarSearch = useCallback(async () => {
    if (!bridge || !searchGeneration || !searchStore) throw Error('directory_unavailable');
    const result = await bridge.request({
      method: 'directory.search',
      generation: searchGeneration,
    });
    if (
      !result ||
      !('workspaces' in result) ||
      result.storeId !== searchStore ||
      result.unavailable
    )
      throw Error('directory_unavailable');
    return desktopDirectory(result);
  }, [bridge, searchGeneration, searchStore]);
  const sessionSearch = useMemo(() => {
    return searchStore
      ? {
          scope: JSON.stringify([searchGeneration, searchStore]),
          available: searchAvailable,
          render: (props: import('@kite-ai/ui/desktop/session-search').SessionSearchProps) => {
            const activeSearchBridge = window.kiteNativeSessionSearch;
            return activeSearchBridge && pagedSearch ? (
              <PagedNativeSessionSearch
                key={JSON.stringify([searchGeneration, searchStore])}
                {...props}
                bridge={activeSearchBridge}
                read={readSidebarSearch}
                onUnavailable={() =>
                  setError(displayText('activity', 'couldNotOpenChatSearchTryAgain'))
                }
              />
            ) : activeSearchBridge ? (
              <NativeSessionSearch
                key={JSON.stringify([searchGeneration, searchStore])}
                {...props}
                bridge={activeSearchBridge}
                onUnavailable={() =>
                  setError(displayText('activity', 'couldNotOpenChatSearchTryAgain'))
                }
              />
            ) : (
              <UnavailableNativeSessionSearch
                {...props}
                onUnavailable={() =>
                  setError(displayText('activity', 'couldNotOpenChatSearchTryAgain'))
                }
              />
            );
          },
        }
      : undefined;
  }, [searchStore, searchGeneration, searchAvailable, setError, pagedSearch, readSidebarSearch]);
  const selectionRead = useRef<
    | {
        sessionId: string;
        holdPresentation: boolean;
        preservedHistoryScope?: string;
        latest?: NativeState;
      }
    | undefined
  >(undefined);
  function rememberDraft() {
    if (state?.selection && selected.current === state.selection.session.id) {
      const key = imageScope(state.selection.storeId, state.selection.session.id);
      // An input event already owns newer content, even before React commits it.
      if (!draftCache.current.has(key)) draftCache.current.set(key, { content: draft });
    }
  }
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
  const acceptRemovedSelection = useRef((value: NativeState) =>
    getSessionSelection().finishRemovedSelection(value),
  );
  acceptRemovedSelection.current = (value: NativeState) =>
    getSessionSelection().finishRemovedSelection(value);
  const parentHistoryVisible = useRef(true);
  const coveredHistoryNotice = useRef<NativeHistoryChange | undefined>(undefined);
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
  const [verifiedReplyRevision, renderVerifiedReply] = useState(0);
  const transcriptDisplay = useRef(new NativeTranscriptDisplay());
  const transcriptProjection = useRef(new NativeTranscriptProjection());
  const plainHistory = useRef(new NativePlainHistory());
  const interactionDrafts = useRef(
    new Map<
      string,
      InteractionDraft & {
        planExpansion?: { scope: string; expanded: boolean };
        storeId: string;
        sourceSessionId: string;
        presentationSessionId: string;
        cardId: string;
      }
    >(),
  );
  return {
    generation,
    setDirectoryObservation,
    startupPhase,
    startupDirectoryUnavailable,
    setStartupError,
    setStartup,
    selected,
    rememberDraft,
    viewIntent,
    selectionRead,
    history,
    setFrame,
    setDraft,
    preparationPage,
    utilityView,
    acceptRemovedSelection,
    noteReceipts,
    submittedWorktreeDrafts,
    browserNotesRef,
    imageDraftsRef,
    historyEpoch,
    interactionDrafts,
    draftCache,
    editorDraft,
    setError,
    readLifecycle,
    bridge,
    stateRefresh,
    setFailedReads,
    parentHistoryVisible,
    state,
    preparing,
    noteSaveQueue,
    directory,
    composerSnapshots,
    composerSource,
    firstRef,
    parkedFirstSubmissions,
    refreshParkedFirstSubmissions,
    ordinaryFirstUnresolved,
    frame,
    firstOpenPage,
    pageIntent,
    failureNoticeWindow,
    setPreparing,
    setPrimaryUtility,
    scheduledOpenPage,
    coveredHistoryNotice,
    worktreeExitRead,
    setWorktreeExitPending,
    setWorktreeExitNotice,
    settingsRevision,
    modelSnapshots,
    draftOwner,
    noteDraftStates,
    imageDrafts,
    submittedDrafts,
    draftRevision,
    firstSubmission,
    firstSendRows,
    setFirstSendRows,
    setPreparationHandoff,
    preparationDrafts,
    dirtyDrafts,
    setNewDraft,
    sessionRecovery,
    rememberLatestDraft,
    setStartupAttempt,
    loadedPlanModes,
    planModeChanged,
    setReopenWorktree,
    projectless,
    setWorkspaceChoice,
    workspaceChoice,
    newWorkspace,
    setDiagnosticAvailable,
    startupAttempt,
    historyState,
    historyDisplay,
    planModes,
    boundWorktreeDraft,
    showOperationMessage,
    settingsOpen,
    agentBrowserPresentation,
    setAgentBrowserRequest,
    setToolsOpen,
    setBrowserLeaseRestore,
    cachedComposer,
    agentBrowserRequest,
    browserLeaseRestore,
    worktreeInSession,
    browserDrafts,
    permissionChoice,
    setPermissionChoice,
    compressionNotice,
    resolvedChoice,
    newPermission,
    historyObservation,
    requestedChildTab,
    pendingChildOpen,
    beginChildReading,
    executionTabSequence,
    setChildTabRequest,
    activeChildTab,
    childHistoryPresented,
    writing,
    setPending,
    setSending,
    showingLibrary,
    modelChoices,
    draft,
    browserNotes,
    messages,
    setShellTabRequest,
    setChildHistoryPresented,
    firstWorktreeStatus,
    libraryOpen,
    pending,
    sending,
    setQueueFocusKey,
    approvalPresentation,
    failedReads,
    inputDeliveries,
    firstInputAwaitingApplication,
    ordinaryFirstHandoff,
    reopenWorktree,
    primaryUtility,
    newDraftRevision,
    latestInputCommands,
    setNewWorktree,
    setTargetWorktreeBranch,
    firstWorktreeCreation,
    worktreeStopFocus,
    firstWorktreeOwnsPreparation,
    recoveryVisibilityChanged,
    workspaceSnapshots,
    reasoningBodies,
    showInputError,
    setReplyPreparation,
    setFirstSubmission,
    confirmFullPermission,
    permissionWriting,
    newTextScope,
    clearedInputDrafts,
    draftFeedback,
    preparationBaselines,
    newDraftOwner,
    consumedDraft,
    newDraft,
    editorListeners,
    preparationReadsReady,
    newDraftReady,
    preparationDraftStore,
    contextIntent,
    setNewBranch,
    setTargetBranch,
    setContextBusy,
    pluginTrial,
    requestPluginTrial,
    setNewDraftReadAttempt,
    setNewChoice,
    setNewModelReady,
    setNewModelRevision,
    setNewPermission,
    projectlessCreation,
    setPreparedModels,
    setScheduledDetail,
    searchStore,
    setLibraryOpen,
    setSettingsOpen,
    searchAvailable,
    removingWorkspace,
    setRemovingWorkspace,
    sessionDialogTarget,
    directoryObservation,
    sidebarFlights,
    setSidebarPending,
    sectionFlight,
    setSectionPending,
    setSessionSection,
    sessionMutationFlight,
    pendingSessionMutationIds,
    setSessionMutationPending,
    sessionDialogFeedback,
    setSessionDialog,
    sessionDialogTrigger,
    directoryRemovalFeedback,
    sessionDialog,
    preparationTextScope,
    firstClearedDraft,
    worktreeCancelRequests,
    setWorktreeCancelCommands,
    setFirstSendProgress,
    newImageScope,
    preparationWorkspaceRegistered,
    newModelReady,
    preparationAttachmentsBlocked,
    worktreeSendBlocked,
    firstWorktreePending,
    newWorktree,
    newChoice,
    targetWorktreeBranch,
    newDraftSessionId,
    targetBranch,
    reportDraftPersistenceError,
    quitFeedback,
    setFirstPreflightError,
    clearDraftPersistenceError,
    noteRevision,
    preparationDraftReadable,
    setNewDraftReady,
    newDraftReadAttempt,
    pluginTrialRevision,
    onDraftFlushState,
    compressionRequest,
    setCompressionNotice,
    lastReportedCompressionRefusal,
    setNoteSaveError,
    setDispatchingInputDraft,
    setInputDeliveries,
    firstSendProgress,
    transcriptProjection,
    verifiedReplyRevision,
    verifiedReplyBodies,
    transcriptDisplay,
    dispatchingInputDraft,
    replyPreparation,
    worktreeHeadLabel,
    diagnostics,
    setInteractionHistoryOpen,
    interactionHistoryOpen,
    setSavedDrafts,
    savedDrafts,
    setOriginalDraft,
    originalDraft,
    setExpandedExecutions,
    expandedExecutions,
    directoryProjection,
    scheduledDetail,
    nativeWindow,
    startup,
    messageForkFlights,
    updateMessageForks,
    editor,
    setWebLinkRequest,
    webLinkSequence,
    renderVerifiedReply,
    boundDraftScope,
    worktreeInputLocked,
    preparationHandoff,
    worktreeCancelCommands,
    plainHistory,
    setSidebarHost,
    setSearchHost,
    setSessionHeaderHost,
    startupError,
    diagnosticSaveError,
    diagnosticAvailable,
    setDiagnosticSaveError,
    startupAttemptRef,
    newBranch,
    theme,
    sessionSearch,
    sidebarHost,
    searchHost,
    sessionHeaderHost,
    hideSessionPanels,
    inputErrorMessage,
    draftPersistenceMessage,
    operationMessage,
    currentToast,
    dismissInputError,
    dismissDraftPersistenceError,
    dismissOperationMessage,
    childTabRequest,
    setActiveChildTab,
    computerFrame,
    shellTabRequest,
    trajectoryReadings,
    trajectoryProjections,
    completeChildReportFocus,
    childReadings,
    workspaceChangeSelection,
    setWorkspaceNameTarget,
    workspaceRemovalResults,
    sessionMutationPending,
    sidebarPending,
    sectionPending,
    sessionMutationResults,
    preparationBranch,
    worktreeAvailable,
    worktreeBranchUnavailable,
    contextBusy,
    libraryView,
    setLibraryView,
    marketplaceBrowse,
    pluginNavigation,
    pluginBackLink,
    setPluginBackLink,
    worktreeExitPending,
    toolsOpen,
    worktreeExitNotice,
    queueFocusKey,
    noteSaveError: {
      key: noteSaveError.key,
      message: noteSaveError.reason ? noteText(noteSaveError.reason) : '',
    },
    preparationAttachmentReadError,
    newModelRevision,
    subscribeEditor,
    changeCurrentPermission,
    preparedModels,
    choiceChanged,
    setResolvedChoice,
    webLinkRequest,
    setEditor,
    settingsSaved,
    settingsPort,
    workspaceNameEditor,
    sessionSection,
  };
}
