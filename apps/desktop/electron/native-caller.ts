import { createHash, randomUUID } from 'node:crypto';
import { open, rename, rm, rmdir, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import type { OutputFileTarget } from '@kite-ai/client';
import {
  type AgentClient,
  type AppliedCursor,
  ClientError,
  type ConversationWindow,
  type CreateWorkspaceRequest,
  type InputFileReference,
  interactionAttachment,
  type Message,
  requiresInteractionAttachment,
  type SessionView,
  type Workspace,
} from '@kite-ai/client';
import { managedPluginSkillId } from '@kite-ai/service/agent-plugins';
import type { StartupWorktreeChanges } from '@kite-ai/service/paired';
import { browserDraftMatches, composeBrowserDraft } from '../src/browser-annotation-content';
import {
  createDesktopController,
  type DesktopController,
  type DesktopSnapshot,
  permissionChangeAffectsView,
} from '../src/controller';
import { type DesktopEditor, isDesktopApplicationId } from '../src/file-changes-bridge';
import type { FilePreviewCopyAction } from '../src/file-preview-actions';
import {
  DesktopInput,
  type InputMetadata,
  type InputSubmission,
  inputMetadata,
} from '../src/input';
import { editableUserMessage } from '../src/message-edit';
import { forkReplySource } from '../src/message-fork';
import type {
  NativeCallerCommandRequest,
  NativeCallerRecord,
  NativeCreation,
  NativeDirectory,
  NativeEvent,
  NativeExecutionObservation,
  NativeRequest,
  NativeResult,
  NativeSessionSubmission,
  NativeState,
} from '../src/native-bridge';
import { recentConversationWindowRows, recentHistoryAfterSeq } from '../src/native-bridge';
import type { NativeBrowserRestoreScope } from '../src/native-browser-bridge';
import { NativeDisplayCache } from '../src/native-display-cache';
import { nativeHasUnsettledWork } from '../src/native-execution-observation';
import { previousSessionEffort } from '../src/native-model-preference-bridge';
import { nativePlanProgress } from '../src/native-plan-progress-bridge';
import {
  isProjectlessWorkspace,
  projectlessDraftWorkspace,
  projectlessWorkspaceLabel,
} from '../src/native-projectless';
import { nativeReadDeadline } from '../src/native-read-deadline';
import { sessionSidebarTerminalTurn } from '../src/native-session-sidebar-bridge';
import { isWorkspaceDisplayName } from '../src/native-workspace-name-policy';
import type { OutputDraftFile } from '../src/output-files-bridge';
import {
  type NativeDraftReferencesRequest,
  type NativeDraftReferencesResult,
  type NativePromptReference,
  type NativePromptReferencesRequest,
  type NativePromptReferencesResult,
  nativeReferenceMatches,
} from '../src/prompt-references-bridge';
import { isNativeBuiltinSkill } from '../src/skills-bridge';
import {
  activeContextModel,
  type NativeToolExecution,
  nativeExecutionWindowLimit,
  nativeShellExitCode,
} from '../src/tool-messages-bridge';
import type {
  NativeWorkspaceChangeRoot,
  NativeWorkspaceChangeScope,
} from '../src/workspace-changes-bridge';
import { NativeAnswerJournal } from './answer-journal';
import { NativeBackground } from './background';
import {
  callerCanonical,
  callerMetadata,
  callerTextDigest,
  NativeCallerJournal,
  nativeDraftProof,
} from './caller-journal';
import { NativeConfiguration } from './configuration';
import { NativeContext } from './context';
import { NativeConversation } from './conversation';
import {
  nativeConversationOpening,
  nativeConversationWindow,
  verifyNativeConversationWindow,
} from './conversation-window';
import {
  type DesktopFileApplicationHost,
  DesktopFileApplications,
} from './desktop-file-applications';
import { type EditorHandoff, openEditor } from './editor';
import { NativeExtensions } from './extensions';
import { NativeFileChanges } from './file-changes';
import { openPreviewFile, type PreviewFileHost } from './file-preview-actions';
import { NativeFileRecovery } from './file-recovery';
import { NativeGitThread } from './git-thread';
import { NativeInputFiles, worktreeAttachmentId } from './input-files';
import { NativeInputImageReads } from './input-image-reads';
import { NativeInputImages } from './input-images';
import { NativeInteractionAttachmentReads } from './interaction-attachment-reads';
import { NativeInteractionHistoryReads } from './interaction-history-reads';
import { NativeJobOutputReads } from './job-output-reads';
import { NativeMcpSettings } from './mcp-settings';
import { verifyNativeMcpSourceAnswer } from './mcp-source-answer';
import { NativeMessageEdit } from './message-edit';
import { type HistoryBaselineRead, NativeMessageHistoryResume } from './message-history-resume';
import { NativeModelOutputReads } from './model-output-reads';
import type { nativeDisplayPreferences } from './model-preference';
import { mergeNativeModelRetryHistory, readNativeModelRetryHistory } from './model-retry-history';
import { type NativeAgentPluginPorts, NativeAgentPlugins } from './native-agent-plugins';
import { NativeInputQueue } from './native-input-queue';
import { NativeProcessOwner } from './native-processes';
import { NativeOfficeEditor } from './office-editor';
import { NativeOutputDisplayVersions, nativeOutputRecord } from './output-display-versions';
import { canOpenOutputInApp, createOutputCopyPath, saveOutputFile } from './output-files';
import { OutputLibraryThumbnails } from './output-library-thumbnails';
import { NativeOutputSources } from './output-sources';
import type { StoredPendingAttachment } from './pending-attachments';
import { NativePermissionGrants } from './permission-grants';
import type { DraftScope, PrivateData } from './private-data';
import { registerProjectlessWorkspace } from './projectless-workspace';
import { searchPromptFiles } from './prompt-reference-files';
import { NativeProviderSettings } from './provider-settings';
import { NativeRecovery } from './recovery';
import type { ScheduledTaskRunner } from './scheduled-task-runner';
import { NativeSessionManagement } from './session-management';
import { readSessionMarkdown } from './session-markdown';
import type { createNativeSessionSidebar } from './session-sidebar';
import { NativeSkillCatalogueReads } from './skill-catalogue-reads';
import type { createSkillMarketplace } from './skill-marketplace';
import { nativePlanWriteFile } from './tool-message-fact';
import { NativeToolMessages } from './tool-messages';
import { invokeNativeTrace } from './trace-extensions';
import { NativeTrajectory } from './trajectory';
import {
  NativeUploadedFilePreview,
  type UploadedPreviewRequestSource,
} from './uploaded-file-preview';
import { NativeUserMcpSettings } from './user-mcp-settings';
import { VisitedSiteIcons } from './visited-site-icons';
import { NativeWebSearch } from './web-search';
import { NativeWorkspaceRemovalPort } from './workspace-removal';

type PreviewRequestInputs = { image?: Buffer; upload?: UploadedPreviewRequestSource };

const commandsWithoutWorkspace = new Set<NativeCallerCommandRequest['kind']>([
  'run.start',
  'input.follow_up',
  'input.steer',
  'command.cancel',
  'execution.cancel',
]);

async function observeProjectRoot(
  workspace: Workspace,
): Promise<NativeDirectory['workspaces'][number]> {
  try {
    if (!(await stat(fileURLToPath(workspace.rootUri))).isDirectory())
      return { ...workspace, rootUnavailable: true };
  } catch (error) {
    if (
      ['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM'].includes((error as NodeJS.ErrnoException).code ?? '')
    )
      return { ...workspace, rootUnavailable: true };
  }
  return workspace;
}

/** Share this allocator across replacement Callers owned by the same Main. */
export function createNativeCallerGenerationOwner(): () => number {
  let generation = 0;
  return () => ++generation;
}

// These Store events update only the Execution record. Run and interaction
// transitions have their own events and still refresh the directory.
const executionOnlyChanges = new Set([
  'execution.planned',
  'execution.dispatching',
  'execution.running',
]);

export class NativeCaller {
  private readonly localFileReferences: boolean;
  private readonly referenceProtectedRoots: readonly string[];
  private readonly outputSources: NativeOutputSources;
  private generation = 0;
  private selection = 0;
  private removedSelection: NativeState['removedSelection'];
  private activation: { id: number; sessionId: string; selection: number } | undefined;
  private selectionActivation?: {
    key: string;
    reading: Promise<DesktopSnapshot | undefined>;
  };
  private resumedSelection?: { selection: number; historyEpoch: number };
  private selected: string | undefined;
  // A Renderer replacement loses its observation, not the user's selected
  // conversation. This is only an in-process display candidate; attach must
  // acquire a new selection and permissions before returning it.
  private detachedSelection: Readonly<{ storeId: string; sessionId: string }> | undefined;
  private lastView:
    | { selection: number; historyEpoch: number; snapshot: DesktopSnapshot }
    | undefined;
  private contextWorkspace:
    | { sessionId: string; selection: number; workspaceId: string }
    | undefined;
  private closed = false;
  private permissionUnavailable = false;
  private observer: AbortController | undefined;
  private stream: Promise<void> | undefined;
  private refreshing: Promise<unknown> | undefined;
  private refreshRequested = false;
  private refreshTimer: ReturnType<typeof setTimeout> | undefined;
  private executionObservation?: NativeExecutionObservation;
  private modelRetryHistory?: {
    key: string;
    epoch: number;
    abort: AbortController;
    view: SessionView;
    floor?: string;
    history?: Awaited<ReturnType<typeof readNativeModelRetryHistory>>;
    reading?: Promise<void>;
  };
  private modelRetryHistoryReady?: { selection: number; epoch: number };
  private readonly modelRetryHistoryCache = new NativeDisplayCache<{
    floor: string;
    history: Awaited<ReturnType<typeof readNativeModelRetryHistory>>;
  }>();
  private executionRefreshing?: Promise<void>;
  private executionTarget?: { selection: number; cursor: string };
  private admissionRevision = 0;
  private admissionView?: {
    selection: number;
    revision: number;
    view: SessionView;
  };
  private readonly workspaceAccessPreparations = new Set<string>();
  private workspaceAccessRefreshRequested = false;
  private readonly outputReads: NativeModelOutputReads;
  private readonly trajectory: NativeTrajectory;
  private readonly inputReads: NativeModelOutputReads<'modelInput'>;
  private readonly attachmentReads: NativeInteractionAttachmentReads;
  private readonly grants: NativePermissionGrants;
  private readonly context: NativeContext;
  private readonly recovery: NativeRecovery;
  private readonly fileRecovery: NativeFileRecovery;
  private readonly sessions: NativeSessionManagement;
  private readonly workspaceRemoval: NativeWorkspaceRemovalPort;
  private readonly configuration: NativeConfiguration;
  private readonly inputConfiguration: NativeConfiguration;
  private readonly preparationConfiguration: NativeConfiguration;
  private readonly conversation: NativeConversation;
  private workspaceObservation?: {
    generation: number;
    storeId: string;
    workspaces: Workspace[];
  };
  private directory?: NativeDirectory;
  private workspaceDisplayNames = new Map<string, string>();
  private readonly workspaceNamePreferences?: ReturnType<typeof nativeDisplayPreferences<string>>;
  private readonly sessionSidebar?: ReturnType<typeof createNativeSessionSidebar>;
  private directoryUnavailable = false;
  private directoryEnabled = false;
  private directoryRefreshing?: Promise<void>;
  private directoryRefreshRequested = false;
  private directoryRefreshTimer: ReturnType<typeof setTimeout> | undefined;
  private directorySnapshotCursor?: bigint;
  private directorySessionIndexes = new Map<string, number>();
  private readonly directoryNewSessions = new Map<string, bigint>();
  private readonly directoryMessageActivity = new Map<
    string,
    { cursor: bigint; updatedAt: number }
  >();
  private messageActivityTimer?: ReturnType<typeof setTimeout>;
  private directoryEpoch = 0;
  private directoryRead?: {
    generation: number;
    epoch: number;
    abort: AbortController;
    promise: Promise<NativeDirectory>;
  };
  private readonly providers: NativeProviderSettings;
  readonly visitedSiteIcons = new VisitedSiteIcons();
  private readonly webSearch: NativeWebSearch;
  private readonly images = new NativeInputImages();
  private readonly inputFiles = new NativeInputFiles();
  private readonly pendingInlineOfficeFiles = new Map<string, { released: boolean }>();
  private readonly inlineOfficeFiles = new Map<
    string,
    { generation: number; file: OutputDraftFile }
  >();
  private readonly imageReads: NativeInputImageReads;
  private readonly mcp: NativeMcpSettings;
  private readonly userMcp: NativeUserMcpSettings;
  private readonly skills: NativeSkillCatalogueReads;
  private readonly agentPlugins?: NativeAgentPlugins;
  private pluginDraftSelection = 0;
  private pluginDraftWorkspaceId?: string;
  private pluginDraftWorkspaceCheck?: Promise<void>;
  private readonly skillMarketplace?: ReturnType<typeof createSkillMarketplace>;
  private skillSearch?: AbortController;
  private skillMutation?: {
    abort: AbortController;
    promise: Promise<unknown>;
  };
  private readonly extensions: NativeExtensions;
  private readonly jobOutput: NativeJobOutputReads;
  private readonly workspaceChanges: NativeGitThread;
  private readonly startupWorktree?: import('./conversation-worktree').StartupWorktreePort;
  private readonly fileChanges: NativeFileChanges;
  private readonly toolMessages: NativeToolMessages;
  private readonly interactionHistory: NativeInteractionHistoryReads;
  private readonly background: NativeBackground;
  private readonly environment: NativeBackground;
  private environmentRevision = 0;
  private promptReferenceRevision = 0;
  private selectedEnvironmentRevision = 0;
  private outputFilesRevision = 0;
  private outputLibraryRevision = 0;
  private outputLibraryRefreshTimer?: ReturnType<typeof setTimeout>;
  private outputLibraryRefreshDeadline?: number;
  private readonly outputLibraryThumbnails = new OutputLibraryThumbnails();
  private readonly outputDisplayVersions = new NativeOutputDisplayVersions();
  private observedMessages = new Map<string, Message>();
  private readonly messageEdit: NativeMessageEdit;
  private readonly historyResume = new NativeMessageHistoryResume();
  private recentHistory?: {
    selection: number;
    epoch: number;
    abort: AbortController;
    opening?: { promise: Promise<DesktopSnapshot>; resolve(snapshot: DesktopSnapshot): void };
    latest?: { contextSelectionId: string; window: Promise<ConversationWindow | undefined> };
    prepared?: {
      storeId: string;
      sessionId: string;
      cursor: string;
      contextSelectionId: string;
      upperSeq: string;
      afterSeq: string;
      abort: AbortController;
      messages?: Promise<Message[] | undefined>;
      window?: Promise<ConversationWindow | undefined>;
    };
  };
  private openingHistory?: { selection: number; epoch: number; snapshot: DesktopSnapshot };
  private historyEpoch = 0;
  private historyHead?: {
    sessionId: string;
    selection: number;
    cursor: string;
  };
  private observationUnavailable = false;
  private messageRead:
    | {
        readId: string;
        generation: number;
        selection: number;
        sessionId: string;
        storeId: string;
        upperSeq: string;
        abort: AbortController;
        effectiveLimit?: number;
        baseline?: HistoryBaselineRead;
        window?: { cursor: string; beforeSeq: string | null; rows: Message[][] };
      }
    | undefined;
  private inputDirectory: { readId: string; abort: AbortController } | undefined;
  private readonly cancellations = new Map<string, string>();
  private readonly creations = new Map<string, NativeCreation>();
  private readonly creating = new Map<string, Promise<NativeCreation>>();
  private readonly controller: DesktopController;
  private readonly input: DesktopInput;
  private readonly inputQueue: NativeInputQueue;
  private readonly callerJournal: NativeCallerJournal | undefined;
  private readonly answerJournal: NativeAnswerJournal | undefined;
  private readonly callerReads = new Map<
    string,
    { commandId: string; body: string; hash: string; nextOffset: number }
  >();
  private scheduledTasks: ScheduledTaskRunner | undefined;
  private readonly settingsMutations: { tail: Promise<unknown> };
  private serializeSettingsMutation<T>(work: () => Promise<T>): Promise<T> {
    const result = this.settingsMutations.tail.then(work);
    this.settingsMutations.tail = result.catch(() => {});
    return result;
  }
  setScheduledTasks(runner: ScheduledTaskRunner) {
    this.scheduledTasks = runner;
  }
  private readonly client: AgentClient;
  private readonly emit: (event: NativeEvent) => void;
  private readonly projectlessRoot?: string;
  private readonly privateData: PrivateData | undefined;
  private officeEditor?: NativeOfficeEditor;
  private initialAdmission: (() => boolean) | undefined;
  private readonly processes: NativeProcessOwner;
  private readonly fileApplications: DesktopFileApplications;
  private readonly nextGeneration: () => number;
  private readonly setUserSkillEnabled?: (input: {
    expectedStoreId: string;
    revision: string;
    skillId: string;
    enabled: boolean;
  }) => Promise<void>;
  private initialSelectionHint: Readonly<{ storeId: string; sessionId: string }> | undefined;
  constructor(
    client: AgentClient,
    emit: (event: NativeEvent) => void,
    privateData?: PrivateData,
    protectedRoots: readonly string[] = [],
    initialAdmission?: { readonly client: AgentClient; consume(): boolean },
    processes = new NativeProcessOwner(),
    nextGeneration = createNativeCallerGenerationOwner(),
    initialSelectionHint?: Readonly<{ storeId: string; sessionId: string }>,
    skillMarketplace?: ReturnType<typeof createSkillMarketplace>,
    localFileReferences = false,
    workspaceNamePreferences?: ReturnType<typeof nativeDisplayPreferences<string>>,
    agentPlugins?: NativeAgentPluginPorts,
    gitWorkerPath?: string,
    setUserSkillEnabled?: NativeCaller['setUserSkillEnabled'],
    startupWorktree?: import('./conversation-worktree').StartupWorktreePort,
    closePlanMode?: (storeId: string, sessionId: string) => void,
    sessionSidebar?: ReturnType<typeof createNativeSessionSidebar>,
    sharedWorktreesFrom?: NativeCaller,
    worktreesChanged?: () => void,
    projectlessRoot?: string,
  ) {
    this.projectlessRoot = projectlessRoot;
    this.setUserSkillEnabled = setUserSkillEnabled;
    this.settingsMutations = sharedWorktreesFrom?.settingsMutations ?? { tail: Promise.resolve() };
    this.closePlanMode = closePlanMode;
    this.workspaceNamePreferences = workspaceNamePreferences;
    this.sessionSidebar = sessionSidebar;
    this.localFileReferences = localFileReferences;
    this.startupWorktree = localFileReferences ? startupWorktree : undefined;
    this.referenceProtectedRoots = protectedRoots;
    this.nextGeneration = nextGeneration;
    this.initialSelectionHint = initialSelectionHint;
    this.processes = processes;
    this.fileApplications = new DesktopFileApplications(processes);
    this.client = client;
    this.emit = emit;
    this.privateData = privateData;
    this.skillMarketplace = skillMarketplace;
    if (initialAdmission && initialAdmission.client !== client)
      throw new ClientError('connection_not_admitted');
    this.initialAdmission = initialAdmission?.consume;
    this.answerJournal = privateData ? new NativeAnswerJournal(client, privateData) : undefined;
    if (!client.serverInfo?.storeId) throw new ClientError('connection_not_admitted');
    try {
      for (const value of privateData?.creations() ?? []) {
        const original =
          value.phase === 'pending' && !sharedWorktreesFrom
            ? privateData!.finish(value.input.commandId, 'unknown')
            : value;
        this.creations.set(original.input.commandId, original);
      }
    } catch {
      // Private user data failure does not prevent reading Service history.
    }
    this.controller = createDesktopController({
      admittedClient: client,
      readContextOnSelect: false,
      readActiveCommandOnSelect: true,
      lightweightSessionState: true,
      onOriginalSelectionView: (view, generation) => this.prepareRecentHistory(view, generation),
      onSnapshot: (snapshot) => {
        if (snapshot.sessionId === this.selected) {
          this.openingHistory = undefined;
          if (
            this.lastView?.selection === this.selection &&
            this.lastView.snapshot.view.session.contextSelectionId !==
              snapshot.view.session.contextSelectionId
          )
            this.resetEditedHistory();
          this.lastView = { selection: this.selection, historyEpoch: this.historyEpoch, snapshot };
        }
        this.changed();
      },
      onExecutionObservation: (view) => {
        this.prepareRecentHistory(view);
        this.observeExecution(view);
      },
      onPermissionSubmission: (submission) => {
        const snapshot = this.controller.snapshot;
        const facts = snapshot?.permissions ?? snapshot?.permissionModeFacts;
        if (
          submission.kind === 'permission.mode' &&
          facts &&
          !this.observationUnavailable &&
          !this.permissionUnavailable
        ) {
          const result = submission.receipt;
          if (
            result?.kind === 'permission.mode' &&
            result.state === 'applied' &&
            (submission.rootSessionId === facts.mode.scopeSessionId || result.receipt.makeDefault)
          ) {
            if (!this.controller.applySelectedPermissionMode(submission, result))
              this.refreshSelectedPermissionMode();
          } else if (
            submission.phase === 'failed' &&
            submission.observationId === facts.observationId
          ) {
            // A failed write consumes this observation even when no Store event follows.
            this.refreshSelectedPermissionMode();
          }
        }
        this.changed();
      },
      onInteractionSubmission: (submission) => {
        if (submission.phase === 'accepted' && submission.interaction.kind === 'plan_review')
          this.reconcilePlanModeExit(submission.interaction.executionId);
        this.changed();
      },
      interactionAnswerJournal: {
        prepare: (submission, view) => this.requireAnswers().prepare(submission, view),
        finish: (submission) => this.requireAnswers().finish(submission),
        lookup: (submission) => this.requireAnswers().lookup(submission.intent.commandId),
      },
    });
    this.callerJournal = privateData ? new NativeCallerJournal(client, privateData) : undefined;
    this.workspaceRemoval = new NativeWorkspaceRemovalPort(
      client,
      () => this.privateData,
      () => {
        const info = this.client.serverInfo;
        return !this.closed && this.generation > 0 && info?.storeId && info.subjectId
          ? {
              generation: this.generation,
              storeId: info.storeId,
              subjectId: info.subjectId,
            }
          : undefined;
      },
      (id) => {
        const observed = this.workspaceObservation;
        return !this.observationUnavailable &&
          observed?.generation === this.generation &&
          observed.storeId === this.client.serverInfo?.storeId
          ? observed.workspaces.find((w) => w.id === id)
          : undefined;
      },
      () => this.changed(),
    );
    this.background = new NativeBackground(
      client,
      () => {
        const info = this.client.serverInfo;
        return !this.closed &&
          !this.observationUnavailable &&
          this.generation > 0 &&
          info?.storeId &&
          info.subjectId
          ? {
              generation: this.generation,
              storeId: info.storeId,
              subjectId: info.subjectId,
            }
          : undefined;
      },
      {
        prepare: (item, commandId) => this.requireCaller().prepareBackgroundStop(item, commandId),
        submit: (commandId) => this.requireCaller().submit(commandId),
      },
    );
    this.environment = new NativeBackground(
      client,
      () => {
        const info = this.client.serverInfo;
        // A metadata refresh temporarily clears controller.snapshot. It does not
        // revoke an admitted root's read leases while the same selection remains
        // current; every child read still verifies its live backend binding.
        const snapshot = this.environmentSnapshot();
        return !this.closed &&
          !this.observationUnavailable &&
          this.generation > 0 &&
          info?.storeId &&
          info.subjectId &&
          snapshot?.sessionId === this.selected &&
          snapshot?.view.storeId === info.storeId &&
          snapshot.view.session.parentSessionId === null &&
          snapshot.view.session.deletedAt === null
          ? {
              generation: this.generation,
              storeId: info.storeId,
              subjectId: info.subjectId,
              rootSessionId: snapshot.sessionId,
              viewSelection: this.selection,
              historyEpoch: this.historyEpoch,
            }
          : undefined;
      },
      {
        prepare: (item, commandId, verify) =>
          this.requireCaller().prepareBackgroundStop(item, commandId, verify),
        submit: (commandId, verify) => this.requireCaller().submit(commandId, verify),
        retire: (commandId, verify) => {
          this.callerJournal?.rejectUndispatched(commandId, verify);
        },
      },
      (window, item) =>
        this.selected === item.rootSession.id && !this.permissionUnavailable
          ? this.outputDisplayVersions.opening(item.rootSession.id, window, item)
          : undefined,
      () => this.environmentChildScope(),
    );
    this.outputSources = new NativeOutputSources(client, () => {
      const info = this.client.serverInfo;
      return !this.closed &&
        !this.observationUnavailable &&
        this.selected &&
        info?.storeId &&
        info.subjectId
        ? {
            generation: this.generation,
            selection: this.selection,
            storeId: info.storeId,
            sessionId: this.selected,
            subjectId: info.subjectId,
          }
        : undefined;
    });
    this.input = new DesktopInput({
      admittedClient: client,
      onSubmission: () => this.changed(),
      caller: {
        submit: async (sessionId, intent) => {
          const journal = this.requireCaller();
          await journal.prepare(sessionId, intent);
          return journal.submit(intent.commandId);
        },
        lookup: (commandId) => this.requireCaller().lookup(commandId),
      },
    });
    const preparationScope = () =>
      !this.closed && !this.observationUnavailable && this.generation > 0
        ? {
            generation: this.generation,
            storeId: this.client.serverInfo!.storeId!,
          }
        : undefined;
    this.preparationConfiguration = new NativeConfiguration(client, () => {
      const scope = preparationScope();
      return scope ? { ...scope, selection: 0 } : undefined;
    });
    this.conversation = new NativeConversation(
      client,
      preparationScope,
      (id) => {
        const scope = preparationScope(),
          observed = this.workspaceObservation;
        return scope &&
          observed?.generation === scope.generation &&
          observed.storeId === scope.storeId
          ? observed.workspaces.find((workspace) => workspace.id === id)
          : undefined;
      },
      () => this.requirePrivateData(),
      (input, onFirst) => this.create(input, onFirst),
      (commandId) => this.lookupCreation(commandId),
      () => this.requireCaller(),
      this.input,
      () => this.hasActiveWork(),
      () => this.changed(),
      protectedRoots,
      {
        listBranches: (path) => this.workspaceChanges.listBranches(path),
        queryBranch: (path) => this.workspaceChanges.queryBranch(path),
        switchBranch: (path, branch, expected) =>
          this.workspaceChanges.switchBranch(path, branch, expected),
      },
      (sessionId, ids) =>
        this.images.publish(this.client, this.client.serverInfo!.storeId!, sessionId, ids),
      (sessionId, ids) =>
        this.inputFiles.publish(
          this.client,
          this.client.serverInfo!.storeId!,
          sessionId,
          ids,
          (target) => this.admitOutputTarget(this.generation, target),
        ),
      startupWorktree,
      async (request, deliveryCommandId) => {
        if (!request.imageIds?.length && !request.fileIds?.length) return {};
        const { expectedStoreId, sessionId } = request.creation;
        const { commandId } = request.intent;
        const saved = this.requireAttachments().worktreeAttachments(commandId);
        const imageId = (id: string) => worktreeAttachmentId(commandId, id);
        const fileId = (id: string) => worktreeAttachmentId(deliveryCommandId ?? commandId, id);
        const images = new NativeInputImages();
        const files = new NativeInputFiles();
        try {
          for (const item of saved) {
            if (item.kind === 'reference' || !item.chunks) continue;
            const owner = item.kind === 'image' ? images : files;
            owner.restore(
              {
                id: item.kind === 'image' ? imageId(item.id) : fileId(item.id),
                name: item.name,
                size: item.size!,
                hash: item.hash!,
                mediaType: item.mediaType!,
              },
              item.chunks,
            );
          }
          const [publishedImages, publishedFiles] = await Promise.all([
            images.publish(
              this.client,
              expectedStoreId,
              sessionId,
              request.imageIds?.map(imageId) ?? [],
            ),
            files.publish(
              this.client,
              expectedStoreId,
              sessionId,
              request.fileIds?.map(fileId) ?? [],
            ),
          ]);
          return { images: publishedImages, files: publishedFiles };
        } finally {
          await Promise.all([images.close(), files.close()]);
        }
      },
      sharedWorktreesFrom?.conversation.worktrees,
      worktreesChanged,
      (request) => this.prepareProjectlessWorkspace(request),
    );
    const current = () =>
      !this.closed && this.selected
        ? {
            generation: this.generation,
            selection: this.selection,
            storeId: this.client.serverInfo!.storeId!,
            sessionId: this.selected,
          }
        : undefined;
    this.outputReads = new NativeModelOutputReads(client, current);
    this.trajectory = new NativeTrajectory(client, current);
    const messageScope = () => {
      const scope = current(),
        snapshot = this.messageReadSnapshot();
      return scope &&
        !this.observationUnavailable &&
        snapshot?.sessionId === scope.sessionId &&
        snapshot.view.storeId === scope.storeId
        ? {
            generation: scope.generation,
            viewSelection: scope.selection,
            historyEpoch: this.historyEpoch,
            storeId: scope.storeId,
            sessionId: scope.sessionId,
            workspaceId: snapshot.view.session.workspaceId,
          }
        : undefined;
    };
    this.inputQueue = new NativeInputQueue(
      client,
      () => {
        const scope = messageScope();
        const subjectId = this.client.serverInfo?.subjectId;
        return scope && subjectId && !this.permissionUnavailable && this.privateData
          ? { ...scope, subjectId }
          : undefined;
      },
      () => this.requirePrivateData(),
      () => this.changed(),
    );
    this.toolMessages = new NativeToolMessages(
      client,
      messageScope,
      () => this.observedMessages,
      () => {
        const scope = messageScope();
        if (!scope) return [];
        const fresh = this.controller.snapshot;
        const snapshot =
          fresh?.sessionId === scope.sessionId
            ? fresh
            : this.lastView?.selection === scope.viewSelection
              ? this.lastView.snapshot
              : undefined;
        if (
          !snapshot ||
          snapshot.sessionId !== scope.sessionId ||
          snapshot.view.storeId !== scope.storeId
        )
          return [];
        const runs = new Set(
          snapshot.view.runs
            .filter(
              (run) =>
                run.isActive &&
                run.originStoreId === scope.storeId &&
                run.sessionId === scope.sessionId,
            )
            .map((run) => run.id),
        );
        return snapshot.view.executions.filter(
          (execution) =>
            execution.kind === 'tool' &&
            execution.originStoreId === scope.storeId &&
            execution.sessionId === scope.sessionId &&
            !!execution.runId &&
            runs.has(execution.runId),
        );
      },
      () => !this.permissionUnavailable && this.controller.snapshot?.sessionId === this.selected,
    );
    this.imageReads = new NativeInputImageReads(client, messageScope, () => this.observedMessages);
    this.messageEdit = new NativeMessageEdit(client, () => this.requireCaller());
    this.interactionHistory = new NativeInteractionHistoryReads(client, messageScope);
    this.extensions = new NativeExtensions(
      client,
      () => {
        const scope = messageScope(),
          fresh = this.controller.snapshot,
          snapshot =
            fresh?.sessionId === this.selected
              ? fresh
              : this.lastView?.selection === this.selection
                ? this.lastView.snapshot
                : undefined;
        return scope &&
          snapshot?.sessionId === scope.sessionId &&
          snapshot.view.session.parentSessionId === null &&
          snapshot.view.session.deletedAt === null
          ? {
              ...scope,
              contextSelectionId: snapshot.view.session.contextSelectionId,
            }
          : undefined;
      },
      {
        prepare: (sessionId, request) => this.requireCaller().prepare(sessionId, request),
        submit: (commandId) => this.requireCaller().submit(commandId),
        lookup: (commandId) => this.requireCaller().lookup(commandId),
        records: () => this.requireCaller().records(),
        releaseFirst: (commandId) => this.requireCaller().releaseFirst(commandId),
      },
    );
    const workspaceChangeScope = () => {
      const scope = messageScope();
      const observed = this.workspaceObservation;
      return scope &&
        !this.observationUnavailable &&
        observed?.generation === this.generation &&
        observed.storeId === this.client.serverInfo?.storeId &&
        observed.workspaces.some(({ id }) => id === scope.workspaceId)
        ? scope
        : undefined;
    };
    this.workspaceChanges = new NativeGitThread(
      () => (this.controller.snapshot?.workspaceUnavailable ? undefined : workspaceChangeScope()),
      protectedRoots,
      (scope, signal) =>
        client.getSessionExecutionRoot(scope.sessionId, {
          storeId: scope.storeId,
          workspaceId: scope.workspaceId,
          signal,
        }),
      (event) => {
        if (!this.closed) this.emit(event);
      },
      () => this.changed(),
      gitWorkerPath,
      async (scope, side, signal) => {
        const pair = await this.worktreeChanges(scope, signal);
        const root = pair?.[side];
        if (!pair || !root) throw Error('workspace_changes_related_unavailable');
        if (root.state !== 'ready' || !root.revision || !root.identity)
          throw Error(`workspace_changes_related_${root.state}`);
        return {
          rootUri: root.rootUri,
          revision: root.revision,
          checkout: {
            identity: root.identity,
            commonDir: pair.commonDir,
            commonIdentity: pair.commonIdentity,
          },
        };
      },
      this.startupWorktree ? workspaceChangeScope : undefined,
    );
    this.fileChanges = new NativeFileChanges(
      client,
      messageScope,
      (id) => this.observedMessages.get(id),
      (id) => {
        const observed = this.workspaceObservation;
        return !this.observationUnavailable &&
          observed?.generation === this.generation &&
          observed.storeId === this.client.serverInfo?.storeId
          ? observed.workspaces.find((workspace) => workspace.id === id)
          : undefined;
      },
      protectedRoots,
    );
    this.jobOutput = new NativeJobOutputReads(client, (executionId) => {
      const scope = current(),
        snapshot = this.environmentSnapshot(),
        execution = snapshot?.view.executions.find((item) => item.id === executionId);
      if (
        !scope ||
        this.observationUnavailable ||
        this.permissionUnavailable ||
        !snapshot ||
        snapshot.sessionId !== scope.sessionId ||
        snapshot.view.storeId !== scope.storeId ||
        !execution ||
        !execution.originStoreId ||
        execution.sessionId !== scope.sessionId ||
        execution.kind !== 'job'
      )
        return undefined;
      return {
        generation: scope.generation,
        viewSelection: scope.selection,
        historyEpoch: this.historyEpoch,
        storeId: scope.storeId,
        originStoreId: execution.originStoreId,
        sessionId: scope.sessionId,
        workspaceId: snapshot.view.session.workspaceId,
        executionId,
      };
    });
    if (agentPlugins)
      this.agentPlugins = new NativeAgentPlugins(
        agentPlugins,
        (requested) => {
          const storeId = client.serverInfo?.storeId;
          if (this.closed || !storeId) return undefined;
          const scope = { generation: this.generation, storeId, selection: this.selection };
          if (!requested) return scope;
          const snapshot = this.messageReadSnapshot();
          const observed = this.workspaceObservation;
          if (
            this.observationUnavailable ||
            this.directoryUnavailable ||
            observed?.generation !== scope.generation ||
            observed.storeId !== storeId ||
            !observed.workspaces.some(({ id }) => id === requested)
          )
            return scope;
          if (
            snapshot?.view.storeId === storeId &&
            !snapshot.workspaceUnavailable &&
            snapshot.view.session.workspaceId === requested
          )
            return {
              ...scope,
              workspaceId: requested,
              ...(snapshot.view.session.deletedAt === null &&
              snapshot.view.session.parentSessionId === null
                ? { sessionId: snapshot.sessionId }
                : {}),
            };
          if (requested === this.pluginDraftWorkspaceId)
            return { ...scope, workspaceId: requested, draftSelection: this.pluginDraftSelection };
          return scope;
        },
        () => this.hasActiveWork(AbortSignal.timeout(25_000)),
      );
    this.skills = new NativeSkillCatalogueReads(client, () => {
      return !this.closed && client.serverInfo?.storeId
        ? { generation: this.generation, storeId: client.serverInfo.storeId }
        : undefined;
    });
    this.attachmentReads = new NativeInteractionAttachmentReads(
      this.controller.readInteractionAttachment.bind(this.controller),
      () => {
        const scope = current(),
          snapshot = this.controller.snapshot;
        return scope && snapshot?.sessionId === scope.sessionId
          ? { ...scope, interactions: snapshot.interactions }
          : undefined;
      },
    );
    this.configuration = new NativeConfiguration(
      client,
      () =>
        !this.closed
          ? {
              generation: this.generation,
              selection: this.selection,
              storeId: this.client.serverInfo!.storeId!,
              ...(this.selected ? { sessionId: this.selected } : {}),
            }
          : undefined,
      () => this.changed(),
      privateData,
    );
    const configurationScope = () =>
      !this.closed
        ? {
            generation: this.generation,
            selection: this.selection,
            storeId: this.client.serverInfo!.storeId!,
            ...(this.selected ? { sessionId: this.selected } : {}),
          }
        : undefined;
    this.webSearch = new NativeWebSearch(
      client,
      () => {
        const scope = configurationScope();
        return scope
          ? {
              ...scope,
              readOnly:
                !!scope.sessionId &&
                (!this.controller.snapshot ||
                  this.controller.snapshot.sessionId !== scope.sessionId ||
                  this.controller.snapshot.view.session.parentSessionId !== null ||
                  this.controller.snapshot.workspaceUnavailable),
            }
          : undefined;
      },
      this.visitedSiteIcons,
    );
    this.inputConfiguration = new NativeConfiguration(client, configurationScope);
    this.providers = new NativeProviderSettings(
      client,
      configurationScope,
      () => this.changed(),
      privateData,
    );
    this.userMcp = new NativeUserMcpSettings(
      client,
      () =>
        !this.closed && this.client.serverInfo?.storeId
          ? {
              generation: this.generation,
              storeId: this.client.serverInfo.storeId,
            }
          : undefined,
      () => this.changed(),
      privateData,
    );
    this.mcp = new NativeMcpSettings(
      client,
      current,
      () => this.changed(),
      privateData,
      async (row, executionId) => {
        if (
          client.serverInfo?.storeId !== row.request.expectedStoreId ||
          client.serverInfo.subjectId !== row.subjectId
        )
          throw new ClientError('mcp_cancel_scope_unavailable');
        const journal = this.requireCaller();
        const prior = journal
          .records()
          .find(
            (record) =>
              record.intent.request.kind === 'execution.cancel' &&
              record.intent.request.executionId === executionId &&
              record.intent.scope.storeId === row.request.expectedStoreId &&
              record.intent.scope.sessionId === row.sessionId &&
              record.intent.subjectId === row.subjectId,
          );
        const commandId =
          prior?.intent.request.commandId ??
          this.cancellations.get(`mcp:${executionId}`) ??
          crypto.randomUUID();
        this.cancellations.set(`mcp:${executionId}`, commandId);
        if (!prior)
          await journal.prepare(row.sessionId, {
            kind: 'execution.cancel',
            commandId,
            expectedStoreId: row.request.expectedStoreId,
            executionId,
          });
        await journal.submit(commandId);
      },
    );
    this.fileRecovery = new NativeFileRecovery(client, current, () => this.changed(), privateData);
    this.recovery = new NativeRecovery(client, current, () => this.changed(), privateData);
    this.sessions = new NativeSessionManagement(
      client,
      current,
      () => this.changed(),
      (sessionId) => this.sessionDirectoryScope(sessionId),
      sharedWorktreesFrom?.sessions.mutationOwner,
    );
    this.inputReads = new NativeModelOutputReads(client, current, 'modelInput');
    this.grants = new NativePermissionGrants(
      client,
      () => {
        const scope = current(),
          snapshot = this.controller.snapshot;
        if (!scope) return undefined;
        const workspaceId =
          snapshot?.sessionId === scope.sessionId
            ? snapshot.view.session.workspaceId
            : this.contextWorkspace?.sessionId === scope.sessionId &&
                this.contextWorkspace.selection === scope.selection
              ? this.contextWorkspace.workspaceId
              : undefined;
        return workspaceId ? { ...scope, workspaceId } : undefined;
      },
      () => this.changed(),
    );
    this.context = new NativeContext(
      client,
      () => {
        const scope = current(),
          snapshot = this.controller.snapshot;
        if (!scope) return undefined;
        const workspaceId =
          snapshot?.sessionId === scope.sessionId
            ? snapshot.view.session.workspaceId
            : this.contextWorkspace?.sessionId === scope.sessionId &&
                this.contextWorkspace.selection === scope.selection
              ? this.contextWorkspace.workspaceId
              : undefined;
        return workspaceId ? { ...scope, workspaceId } : undefined;
      },
      () => this.changed(),
    );
  }
  private requireCaller() {
    if (!this.callerJournal) throw new ClientError('caller_storage_unavailable');
    return this.callerJournal;
  }
  private requireAnswers() {
    if (!this.answerJournal) throw new ClientError('answer_storage_unavailable');
    return this.answerJournal;
  }
  private requirePrivateData() {
    if (!this.privateData) throw new ClientError('draft_storage_unavailable');
    return this.privateData;
  }
  private changed() {
    if (!this.closed) this.emit({ generation: this.generation, kind: 'changed' });
  }
  private resetEditedHistory() {
    this.historyEpoch++;
    this.historyResume.clear();
    this.closeRecentHistory();
    this.historyHead = undefined;
    this.messageRead?.abort.abort();
  }
  private refreshAcceptedEdit(sessionId: string) {
    if (this.selected !== sessionId) return;
    this.admissionView = undefined;
    if (this.observer) this.scheduleSelectionRefresh(this.observer.signal);
  }
  private refreshSelectedPermissionMode() {
    const reading = this.controller.refreshSelectedPermissionMode();
    this.changed();
    void reading.catch(() => {}).finally(() => this.changed());
  }
  assertGeneration(generation: number) {
    if (this.closed || generation !== this.generation)
      throw new ClientError('native_generation_changed');
  }
  private sessionDirectoryScope(sessionId: string) {
    const storeId = this.client.serverInfo?.storeId;
    if (
      this.closed ||
      !this.directoryEnabled ||
      this.observationUnavailable ||
      this.directoryUnavailable ||
      !storeId ||
      this.directory?.storeId !== storeId
    )
      return undefined;
    const row = this.directory.sessions.find(
      (session) =>
        session.id === sessionId && session.parentSessionId === null && session.deletedAt === null,
    );
    return row
      ? {
          generation: this.generation,
          selection: this.directoryEpoch,
          storeId,
          sessionId,
          workspaceId: row.workspaceId,
        }
      : undefined;
  }
  private copyingSessionMarkdown = false;
  async copySessionMarkdown(
    request: Extract<NativeRequest, { method: 'session.directory.copyMarkdown' }>,
    checkSender: () => void,
    write: (text: string) => void,
  ) {
    this.assertGeneration(request.generation);
    const scope = this.sessionDirectoryScope(request.sessionId);
    if (!scope) throw new ClientError('session_markdown_unavailable');
    if (this.copyingSessionMarkdown) throw new ClientError('session_markdown_busy');
    const check = () => {
      checkSender();
      this.assertGeneration(request.generation);
      const current = this.sessionDirectoryScope(request.sessionId);
      if (
        !current ||
        current.storeId !== scope.storeId ||
        current.workspaceId !== scope.workspaceId ||
        current.selection !== scope.selection
      )
        throw new ClientError('session_markdown_unavailable');
    };
    this.copyingSessionMarkdown = true;
    try {
      const text = await readSessionMarkdown(this.client, scope, check);
      check();
      write(text);
    } finally {
      this.copyingSessionMarkdown = false;
    }
  }
  private requireSidebarDirectory(scope: {
    generation: number;
    expectedStoreId: string;
  }): NativeDirectory {
    this.assertGeneration(scope.generation);
    const directory = this.directory;
    if (
      !directory ||
      directory.storeId !== scope.expectedStoreId ||
      this.directoryUnavailable ||
      this.observationUnavailable
    )
      throw new ClientError('session_scope_unavailable');
    return directory;
  }
  requireSidebarSession(scope: {
    generation: number;
    expectedStoreId: string;
    sessionId: string;
  }): NativeDirectory['sessions'][number] {
    const directory = this.requireSidebarDirectory(scope);
    const session = directory.sessions[this.directorySessionIndexes.get(scope.sessionId) ?? -1];
    if (
      !session ||
      session.id !== scope.sessionId ||
      session.deletedAt !== null ||
      session.parentSessionId !== null ||
      !directory.workspaces.some((workspace) => workspace.id === session.workspaceId)
    )
      throw new ClientError('session_scope_unavailable');
    return session;
  }
  sidebarChanged(storeId: string) {
    if (this.directory?.storeId === storeId) this.changed();
  }
  workspaceFolderPath(request: Extract<NativeRequest, { method: 'workspace.openFolder' }>): string {
    this.assertGeneration(request.generation);
    const snapshot = this.messageReadSnapshot();
    const observed = this.workspaceObservation;
    if (
      !this.localFileReferences ||
      request.viewSelection !== this.selection ||
      this.permissionUnavailable ||
      !snapshot ||
      snapshot.view.session.deletedAt !== null ||
      snapshot.workspaceUnavailable ||
      this.directoryUnavailable ||
      observed?.generation !== request.generation ||
      observed.storeId !== snapshot.view.storeId ||
      observed.storeId !== this.client.serverInfo?.storeId
    )
      throw new ClientError('workspace_folder_unavailable');
    const workspace = observed.workspaces.find(
      ({ id }) => id === snapshot.view.session.workspaceId,
    );
    const status = this.workspaceChanges.selectedOverview();
    if (
      !workspace ||
      (request.executionRootRevision !== undefined &&
        request.executionRootRevision !== status?.executionRootRevision)
    )
      throw new ClientError('workspace_folder_unavailable');
    const uri = status?.executionRootUri ?? workspace.rootUri;
    if (!uri?.startsWith('file:')) throw new ClientError('workspace_folder_unavailable');
    return fileURLToPath(uri);
  }
  private selectScope(sessionId: string) {
    const snapshot = this.controller.snapshot;
    if (!snapshot || this.selected !== sessionId || snapshot.sessionId !== sessionId)
      throw new ClientError('native_selection_changed');
    return snapshot;
  }
  private activateSelectedSession(sessionId: string): Promise<DesktopSnapshot | undefined> {
    const key = JSON.stringify([
      this.generation,
      this.client.serverInfo?.storeId,
      sessionId,
      this.selection,
      this.historyEpoch,
    ]);
    if (this.selectionActivation?.key === key) return this.selectionActivation.reading;
    this.closeRecentHistory();
    if (
      this.client.serverInfo?.capabilities.includes('session_state') &&
      this.client.serverInfo.capabilities.includes('message_changes')
    ) {
      this.recentHistory = {
        selection: this.selection,
        epoch: this.historyEpoch,
        abort: new AbortController(),
        ...(this.client.serverInfo.capabilities.includes('conversation_window')
          ? { opening: Promise.withResolvers<DesktopSnapshot>() }
          : {}),
      };
      const read = this.recentHistory;
      const info = this.client.serverInfo;
      const session = this.directory?.sessions[this.directorySessionIndexes.get(sessionId) ?? -1];
      if (
        read.opening &&
        info.capabilities.includes('conversation_window_latest') &&
        this.directory?.storeId === info.storeId &&
        !this.directoryUnavailable &&
        session?.id === sessionId &&
        session.parentSessionId === null &&
        session.deletedAt === null &&
        !this.historyResume.has(
          JSON.stringify([
            this.generation,
            info.storeId,
            session.workspaceId,
            sessionId,
            read.epoch,
            true,
          ]),
        )
      ) {
        read.latest = {
          contextSelectionId: session.contextSelectionId,
          window: this.client
            .readConversationWindow(
              session.id,
              {
                storeId: info.storeId!,
                contextSelectionId: session.contextSelectionId,
                ...nativeConversationOpening(this.client),
              },
              { signal: AbortSignal.any([read.abort.signal, AbortSignal.timeout(8_000)]) },
            )
            .catch(() => undefined),
        };
      }
    }
    // Share the original activation outcome, including a lost reply or failure.
    // Current permissions still come from the Controller's fresh snapshot.
    const reading = this.controller.selectSession(sessionId);
    this.selectionActivation = { key, reading };
    return reading;
  }

  private closeRecentHistory() {
    this.recentHistory?.abort.abort();
    this.recentHistory = undefined;
  }

  private prepareRecentHistory(view: SessionView, originalGeneration?: number) {
    const read = this.recentHistory;
    const session = view.session;
    if (
      !read ||
      read.selection !== this.selection ||
      read.epoch !== this.historyEpoch ||
      session.id !== this.selected ||
      session.deletedAt != null ||
      !session.contextSelectionId ||
      !view.snapshotCursor
    )
      return;
    const afterSeq = recentHistoryAfterSeq(session.nextSeq);
    const window = this.client.serverInfo?.capabilities.includes('conversation_window');
    const key = JSON.stringify([
      this.generation,
      view.storeId,
      session.workspaceId,
      session.id,
      this.historyEpoch,
      true,
    ]);
    const liveWindow =
      window &&
      view.runs.some(
        (run) => run.isActive && run.sessionId === session.id && run.originStoreId === view.storeId,
      );
    const canResume = this.historyResume.has(key);
    if ((!afterSeq && !window) || (canResume && !liveWindow)) return;
    const previous = read.prepared;
    if (
      previous?.cursor === view.snapshotCursor &&
      previous.contextSelectionId === session.contextSelectionId &&
      previous.upperSeq === session.nextSeq
    )
      return;
    previous?.abort.abort();
    const abort = new AbortController();
    const signal = AbortSignal.any([read.abort.signal, abort.signal, AbortSignal.timeout(8_000)]);
    const readWindow = async () => {
      const latest = read.latest;
      if (latest?.contextSelectionId === session.contextSelectionId) {
        const ahead = await latest.window;
        signal.throwIfAborted();
        if (
          ahead?.highWaterSeq === session.nextSeq &&
          BigInt(ahead.snapshotCursor) >= BigInt(view.snapshotCursor!)
        )
          return verifyNativeConversationWindow(ahead, session, view.storeId, view.snapshotCursor);
      }
      return this.client.readConversationWindow(
        session.id,
        {
          storeId: view.storeId,
          contextSelectionId: session.contextSelectionId,
          upperSeq: session.nextSeq,
          ...nativeConversationOpening(this.client),
        },
        { signal },
      );
    };
    // Adoption still requires the renderer's ordinary selection at this exact View.
    read.prepared = {
      storeId: view.storeId,
      sessionId: session.id,
      cursor: view.snapshotCursor,
      contextSelectionId: session.contextSelectionId,
      upperSeq: session.nextSeq,
      afterSeq: afterSeq ?? '0',
      abort,
      ...(window
        ? { window: readWindow().catch(() => undefined) }
        : {
            messages: this.client
              .listMessages(session.id, {
                afterSeq,
                upperSeq: session.nextSeq,
                limit: 200,
                previews: true,
                signal,
              })
              .catch(() => undefined),
          }),
    };
    const pending = read.prepared;
    if (!canResume && read.opening && originalGeneration !== undefined && pending.window) {
      void pending.window.then((window) => {
        if (
          !window?.messages.some(
            (message) =>
              (message.role === 'assistant' || message.role === 'user') &&
              message.content.length > 0,
          ) ||
          read !== this.recentHistory ||
          pending !== read.prepared ||
          read.abort.signal.aborted ||
          this.observationUnavailable ||
          this.selected !== session.id ||
          this.selection !== read.selection ||
          this.historyEpoch !== read.epoch ||
          this.controller.snapshot?.sessionId === session.id
        )
          return;
        const snapshot: DesktopSnapshot = {
          sessionId: session.id,
          generation: originalGeneration,
          view,
          publicViews: [],
          interactions: [],
          interactionsAfterId: null,
        };
        this.openingHistory = { selection: read.selection, epoch: read.epoch, snapshot };
        read.opening?.resolve(snapshot);
      });
    }
  }
  private openingSnapshot() {
    const opening = this.openingHistory;
    return !this.observationUnavailable &&
      opening?.selection === this.selection &&
      opening.epoch === this.historyEpoch &&
      opening.snapshot.sessionId === this.selected
      ? opening.snapshot
      : undefined;
  }
  private prepareWorkspaceBranch(
    generation: number,
    sessionId: string,
    view: number,
    milliseconds = 2500,
  ): Promise<void> {
    if (!this.localFileReferences || this.controller.snapshot?.workspaceUnavailable)
      return Promise.resolve();
    return nativeReadDeadline(
      (async () => {
        const workspaceId = this.controller.snapshot?.view.session.workspaceId;
        if (
          this.directoryUnavailable ||
          !this.workspaceObservation?.workspaces.some((workspace) => workspace.id === workspaceId)
        )
          await this.readDirectory();
        if (
          this.generation === generation &&
          this.selection === view &&
          this.selected === sessionId
        )
          await this.workspaceChanges.prepareSelectedBranch();
      })(),
      milliseconds,
    ).catch(() => {});
  }
  private async worktreeChanges(scope: NativeWorkspaceChangeScope, signal?: AbortSignal) {
    if (!this.startupWorktree) return;
    const check = () => {
      signal?.throwIfAborted();
      const view = this.messageReadSnapshot()?.view;
      if (
        this.closed ||
        this.generation !== scope.generation ||
        this.selection !== scope.viewSelection ||
        view?.storeId !== scope.storeId ||
        view.session.id !== scope.sessionId ||
        view.session.workspaceId !== scope.workspaceId ||
        view.session.deletedAt !== null ||
        this.client.serverInfo?.storeId !== scope.storeId
      )
        throw Error('workspace_changes_stale');
    };
    check();
    const { changes } = await this.startupWorktree(
      {
        operation: 'changes',
        expectedStoreId: scope.storeId,
        sessionId: scope.sessionId,
        workspaceId: scope.workspaceId,
      },
      { signal },
    );
    check();
    if (
      changes &&
      (changes.storeId !== scope.storeId ||
        changes.sessionId !== scope.sessionId ||
        changes.workspaceId !== scope.workspaceId)
    )
      throw Error('workspace_changes_stale');
    return changes;
  }
  private writableScope(sessionId: string) {
    const snapshot = this.selectScope(sessionId);
    if (snapshot.view.session.parentSessionId !== null)
      throw new ClientError('child_session_readonly');
    return snapshot;
  }
  private async finishQueueSelectionRefresh(stillSelected: () => boolean) {
    // The execution read does not itself restore the Controller's writable snapshot.
    await this.executionRefreshing;
    if (!stillSelected() || this.controller.snapshot) return;
    if (this.refreshRequested && !this.refreshing && this.observer) {
      clearTimeout(this.refreshTimer);
      this.refreshTimer = undefined;
      this.scheduleSelectionRefresh(this.observer.signal);
    }
    await this.refreshing;
  }
  private assertDraftAssociationLive(sessionId: string) {
    if (this.wasSelectionDeleted(sessionId)) throw new ClientError('draft_association_unavailable');
  }
  private wasSelectionDeleted(sessionId: string) {
    return (
      this.removedSelection?.sessionId === sessionId &&
      this.removedSelection.storeId === this.client.serverInfo?.storeId
    );
  }
  private retainedLocalDraftView(sessionId: string) {
    const previous = this.lastView;
    if (
      !this.controller.snapshot &&
      !this.observationUnavailable &&
      !this.permissionUnavailable &&
      (this.refreshing || this.executionRefreshing || this.refreshRequested) &&
      this.selected === sessionId &&
      previous?.selection === this.selection &&
      previous.historyEpoch === this.historyEpoch &&
      previous.snapshot.sessionId === sessionId &&
      previous.snapshot.view.storeId === this.client.serverInfo?.storeId &&
      previous.snapshot.view.session.parentSessionId === null
    ) {
      // The local draft owner survives a refresh of this exact selection.
      return previous.snapshot;
    }
    return undefined;
  }
  private availableWorkspaceScope(sessionId: string) {
    const snapshot = this.writableScope(sessionId);
    if (snapshot.workspaceUnavailable) throw new ClientError('workspace_identity_unavailable');
    return snapshot;
  }
  private messageReadSnapshot() {
    const snapshot = this.controller.snapshot;
    if (!this.selected || this.observationUnavailable) return undefined;
    if (snapshot) return snapshot.sessionId === this.selected ? snapshot : undefined;
    // Ordinary refresh can clear the current snapshot within the same selection.
    if (
      this.lastView?.selection === this.selection &&
      this.lastView.snapshot.sessionId === this.selected
    )
      return this.lastView.snapshot;
    return undefined;
  }
  private releaseReads(includeGlobalSettings = true, switchingSession = false) {
    this.selectionActivation = undefined;
    this.inputQueue.release();
    this.environment.release();
    this.controller.cancelInteractionRead();
    this.callerReads.clear();
    this.configuration.release();
    this.inputConfiguration.release();
    this.providers.release();
    this.mcp.release();
    if (includeGlobalSettings) {
      this.userMcp.release();
      this.skills.release();
      this.agentPlugins?.release();
      this.pluginDraftWorkspaceId = undefined;
      this.pluginDraftWorkspaceCheck = undefined;
      this.pluginDraftSelection++;
      this.skillSearch?.abort();
      this.skillSearch = undefined;
    }
    this.extensions.release();
    this.jobOutput.release();
    this.fileChanges.release();
    this.workspaceChanges.releaseSelection(switchingSession);
    this.toolMessages.release(switchingSession);
    this.imageReads.release();
    this.interactionHistory.release();
    this.closeRecentHistory();
    this.messageRead?.abort.abort();
    this.messageRead = undefined;
    this.outputReads.release();
    this.trajectory.release();
    this.inputReads.release();
    this.attachmentReads.release();
    this.inputDirectory?.abort.abort();
    this.grants.release();
    this.context.release();
    this.recovery.release();
    this.fileRecovery.release();
    this.sessions.release();
    if (switchingSession) this.historyResume.hold(this.observedMessages);
    this.observedMessages.clear();
    if (!switchingSession) this.historyResume.clear();
  }
  private invalidateDirectory(clear = false) {
    this.workspaceChanges.releaseProjects();
    this.directoryEpoch++;
    this.sessions.release('directory');
    this.directoryRead?.abort.abort();
    this.directoryRead = undefined;
    this.directoryRefreshing = undefined;
    this.directoryRefreshRequested = false;
    clearTimeout(this.directoryRefreshTimer);
    this.directoryRefreshTimer = undefined;
    clearTimeout(this.messageActivityTimer);
    this.messageActivityTimer = undefined;
    this.directorySnapshotCursor = undefined;
    this.directorySessionIndexes.clear();
    this.directoryNewSessions.clear();
    this.directoryMessageActivity.clear();
    this.directoryUnavailable = true;
    this.workspaceObservation = undefined;
    if (clear) this.directory = undefined;
  }
  private applyDirectoryMessageActivity(sessions: NativeDirectory['sessions']) {
    let patched: NativeDirectory['sessions'] | undefined;
    for (const [id, next] of this.directoryMessageActivity) {
      const index = this.directorySessionIndexes.get(id);
      if (index === undefined) continue;
      const session = sessions[index]!;
      if (session.activity && session.activity.updatedAt !== next.updatedAt) {
        patched ??= sessions.slice();
        patched[index] = {
          ...session,
          activity: { ...session.activity, updatedAt: next.updatedAt },
        };
      }
    }
    return patched ?? sessions;
  }
  private scheduleMessageActivity() {
    if (this.closed || this.messageActivityTimer) return;
    this.messageActivityTimer = setTimeout(() => {
      this.messageActivityTimer = undefined;
      if (this.directory && !this.directoryUnavailable) {
        const sessions = this.applyDirectoryMessageActivity(this.directory.sessions);
        if (sessions !== this.directory.sessions) this.directory = { ...this.directory, sessions };
      }
      this.changed();
    }, 250);
  }
  private directoryState(): NativeDirectory | undefined {
    let readTurns: NativeDirectory['readTurns'];
    let sessionSidebar: NativeDirectory['sessionSidebar'];
    if (this.directory) {
      try {
        readTurns = this.privateData?.readTurns(this.directory.storeId);
      } catch {
        /* Keep directory reading available without inventing unread facts. */
      }
      try {
        sessionSidebar = this.sessionSidebar?.read(this.directory.storeId);
      } catch {
        /* The directory remains readable when the personal layout cannot be verified. */
      }
    }
    return this.directory
      ? {
          ...this.directory,
          ...(this.projectlessRoot ? { canStartProjectless: true } : {}),
          ...(this.workspaceNamePreferences ? { canRenameWorkspaces: true } : {}),
          workspaces: this.directory.workspaces.map((workspace) => {
            const name = isProjectlessWorkspace(workspace.id)
              ? projectlessWorkspaceLabel
              : (this.workspaceDisplayNames.get(workspace.id) ?? workspace.name);
            return name === workspace.name ? workspace : { ...workspace, name };
          }),
          ...(readTurns !== undefined ? { readTurns } : {}),
          ...(sessionSidebar !== undefined ? { sessionSidebar } : {}),
          unavailable: this.directoryUnavailable || this.observationUnavailable,
        }
      : undefined;
  }
  private async readDirectory(): Promise<NativeDirectory> {
    const generation = this.generation,
      epoch = this.directoryEpoch;
    if (this.directoryRead?.generation === generation && this.directoryRead.epoch === epoch)
      return this.directoryRead.promise;
    const abort = new AbortController(),
      storeId = this.client.serverInfo!.storeId!;
    const promise = (async () => {
      const registeredWorkspaces = await this.client.listAllWorkspaces({
        signal: abort.signal,
      });
      const projectRoots = this.localFileReferences
        ? Promise.all(registeredWorkspaces.map(observeProjectRoot))
        : registeredWorkspaces;
      let snapshotCursor: string | undefined;
      const sessions = this.client.serverInfo!.capabilities.includes('session_directory_activity')
        ? (
            await this.client.listAllSessionDirectory({
              signal: abort.signal,
              onSnapshot: (cursor) => {
                snapshotCursor = cursor;
              },
            })
          ).map((item) => ({
            ...item.session,
            activity: item.activity,
            ...(item.worktreeSource ? { worktreeSource: item.worktreeSource } : {}),
          }))
        : await this.client.listAllSessions({ signal: abort.signal });
      const workspaces: NativeDirectory['workspaces'] = await projectRoots;
      this.assertGeneration(generation);
      abort.signal.throwIfAborted();
      if (epoch !== this.directoryEpoch || this.client.serverInfo?.storeId !== storeId)
        throw new ClientError('directory_identity_conflict');
      const observed = snapshotCursor === undefined ? undefined : BigInt(snapshotCursor);
      this.directorySnapshotCursor = observed;
      this.directorySessionIndexes = new Map(sessions.map((session, index) => [session.id, index]));
      for (const [id, cursor] of this.directoryNewSessions)
        if (observed === undefined || cursor <= observed) this.directoryNewSessions.delete(id);
      for (const [id, activity] of this.directoryMessageActivity)
        if (
          observed === undefined ||
          activity.cursor <= observed ||
          (!this.directorySessionIndexes.has(id) && !this.directoryNewSessions.has(id))
        )
          this.directoryMessageActivity.delete(id);
      const selectedWorkspace = this.controller.snapshot?.view.session.workspaceId;
      const rootAvailabilityChanged =
        selectedWorkspace &&
        this.directory?.storeId === storeId &&
        this.directory.workspaces.find(({ id }) => id === selectedWorkspace)?.rootUnavailable !==
          workspaces.find(({ id }) => id === selectedWorkspace)?.rootUnavailable;
      this.directory = {
        storeId,
        workspaces,
        sessions: this.applyDirectoryMessageActivity(sessions),
        canReadWebSearchSettings:
          this.client.serverInfo!.capabilities.includes('web_search_settings'),
        canManageSessions: this.client.serverInfo!.capabilities.includes('sessions'),
        ...(this.client.serverInfo!.capabilities.includes('desktop_startup_worktree')
          ? { canConfigureWorktrees: true }
          : {}),
      };
      this.workspaceDisplayNames.clear();
      if (this.workspaceNamePreferences) {
        for (const workspace of workspaces) {
          try {
            const name = this.workspaceNamePreferences.read(
              JSON.stringify([storeId, workspace.id]),
            );
            if (name) this.workspaceDisplayNames.set(workspace.id, name);
          } catch {
            // A failed preference read leaves the registered name available.
          }
        }
      }
      this.directoryUnavailable = false;
      this.workspaceObservation = { generation, storeId, workspaces };
      this.workspaceChanges.initializeProjects(workspaces, this.localFileReferences);
      if (this.localFileReferences) this.workspaceChanges.selectedOverview();
      if (rootAvailabilityChanged && this.observer)
        this.scheduleSelectionRefresh(this.observer.signal);
      return this.directory;
    })().catch((error) => {
      if (generation === this.generation && epoch === this.directoryEpoch)
        this.directoryUnavailable = true;
      if (abort.signal.aborted && epoch !== this.directoryEpoch)
        throw new ClientError('directory_observation_changed');
      throw error;
    });
    const reading = { generation, epoch, abort, promise };
    this.directoryRead = reading;
    try {
      return await promise;
    } finally {
      if (this.directoryRead === reading) this.directoryRead = undefined;
    }
  }
  private scheduleDirectoryRefresh() {
    if (!this.directoryEnabled || this.closed) return;
    this.directoryRefreshRequested = true;
    if (this.directoryRefreshing || this.directoryRefreshTimer) return;
    this.directoryRefreshRequested = false;
    const generation = this.generation;
    const refresh = this.readDirectory().then(
      () => {},
      () => {},
    );
    this.directoryRefreshing = refresh;
    void refresh.finally(() => {
      if (this.directoryRefreshing !== refresh) return;
      this.directoryRefreshing = undefined;
      if (generation !== this.generation || !this.directoryEnabled || this.closed) return;
      this.changed();
      // Persistent output can notify once per segment. Keep one successor observation,
      // including notifications that arrive just after a fast directory read finishes.
      this.directoryRefreshTimer = setTimeout(() => {
        this.directoryRefreshTimer = undefined;
        if (this.directoryRefreshRequested) this.scheduleDirectoryRefresh();
      }, 100);
    });
  }
  private scheduleRefresh(signal: AbortSignal) {
    this.scheduleDirectoryRefresh();
    this.scheduleSelectionRefresh(signal);
  }
  private readonly planModeReads = new Map<string, { terminal: boolean }>();
  private readonly closePlanMode?: (storeId: string, sessionId: string) => void;

  private reconcilePlanModeExit(executionId: string, terminal = false) {
    const closePlanMode = this.closePlanMode;
    if (!closePlanMode || !this.answerJournal) return;
    const inFlight = this.planModeReads.get(executionId);
    if (inFlight) {
      inFlight.terminal ||= terminal;
      return;
    }
    const { storeId, subjectId } = this.client.serverInfo ?? {};
    if (!storeId || !subjectId) return;
    const journal = this.answerJournal;
    let record: ReturnType<NativeAnswerJournal['getPlanModeExit']>;
    try {
      record = journal.getPlanModeExit(executionId);
    } catch {
      return; // An unreadable answer journal cannot confirm approval.
    }
    if (!record || record.intent.scope.storeId !== storeId || record.intent.subjectId !== subjectId)
      return;
    const { intent } = record;
    const generation = this.generation;
    const observation = { terminal };
    this.planModeReads.set(executionId, observation);
    void this.client
      .getExecution(executionId, { signal: AbortSignal.timeout(8_000) })
      .then((execution) => {
        if (
          this.closed ||
          this.generation !== generation ||
          execution.kind !== 'tool' ||
          execution.id !== executionId ||
          execution.originStoreId !== storeId ||
          execution.sessionId !== intent.scope.sessionId ||
          execution.runId !== intent.interaction.runId ||
          execution.definitionId !== intent.interaction.definitionId ||
          execution.definitionVersion !== intent.interaction.definitionVersion
        )
          return;
        if (execution.status === 'failed' || execution.status === 'cancelled') {
          journal.resolvePlanModeExit(record);
          return;
        }
        const { result } = execution;
        if (
          execution.status !== 'succeeded' ||
          !result ||
          typeof result !== 'object' ||
          Array.isArray(result)
        )
          return;
        const { details } = result;
        if (
          details &&
          typeof details === 'object' &&
          !Array.isArray(details) &&
          details.status === 'approved' &&
          details.decision === 'approve'
        ) {
          closePlanMode(storeId, execution.sessionId);
          journal.resolvePlanModeExit(record);
          this.emit({
            kind: 'planMode.closed',
            generation,
            storeId,
            sessionId: execution.sessionId,
          });
        } else journal.resolvePlanModeExit(record);
      })
      .catch(() => {
        // A later Store observation can retry this read. Never retry the answer.
      })
      .finally(() => {
        this.planModeReads.delete(executionId);
        if (!terminal && observation.terminal && !this.closed && this.generation === generation)
          this.reconcilePlanModeExit(executionId, true);
      });
  }

  private resetModelRetryHistory() {
    this.modelRetryHistory?.abort.abort();
    this.modelRetryHistory = undefined;
  }

  private usesRecentHistory(view: SessionView) {
    return (
      this.client.serverInfo?.capabilities.includes('session_state') &&
      this.client.serverInfo.capabilities.includes('message_changes') &&
      recentHistoryAfterSeq(view.session.nextSeq)
    );
  }

  private startModelRetryHistoryAfterPage(view: SessionView) {
    if (
      !this.usesRecentHistory(view) ||
      (this.modelRetryHistoryReady?.selection === this.selection &&
        this.modelRetryHistoryReady.epoch === this.historyEpoch)
    )
      return;
    const ready = { selection: this.selection, epoch: this.historyEpoch };
    this.modelRetryHistoryReady = ready;
    setImmediate(() => {
      if (
        this.closed ||
        ready !== this.modelRetryHistoryReady ||
        this.selection !== ready.selection ||
        this.historyEpoch !== ready.epoch
      )
        return;
      const current = this.messageReadSnapshot()?.view;
      if (current?.session.id === view.session.id && current.storeId === view.storeId)
        this.observedModelRetryHistory(current);
    });
  }

  private observedModelRetryHistory(view: SessionView): readonly NativeToolExecution[] {
    const scope = {
      storeId: view.storeId,
      sessionId: view.session.id,
      workspaceId: view.session.workspaceId,
    };
    const generation = this.generation;
    const selection = this.selection;
    const epoch = this.historyEpoch;
    const key = JSON.stringify([
      generation,
      epoch,
      scope.storeId,
      scope.sessionId,
      scope.workspaceId,
    ]);
    const previous = this.modelRetryHistory;
    const floor = view.executions.at(-nativeExecutionWindowLimit)?.id;
    if (!floor || !this.client.serverInfo?.capabilities.includes('trajectory')) {
      if (previous?.key !== key) this.resetModelRetryHistory();
      return this.modelRetryHistory?.history?.executions ?? [];
    }
    if (previous?.key !== key || previous.epoch !== epoch) {
      this.resetModelRetryHistory();
      const cached = this.modelRetryHistoryCache.get(key);
      this.modelRetryHistory = {
        key,
        epoch,
        view,
        abort: new AbortController(),
        floor: cached?.floor,
        history: cached?.history,
      };
    }
    const owner = this.modelRetryHistory!;
    owner.view = view;
    const historyCanStart =
      !this.usesRecentHistory(view) ||
      (this.modelRetryHistoryReady?.selection === selection &&
        this.modelRetryHistoryReady.epoch === epoch);
    if (historyCanStart && !owner.reading && owner.floor !== floor) {
      const current = () =>
        this.modelRetryHistory === owner &&
        !owner.abort.signal.aborted &&
        !this.closed &&
        this.generation === generation &&
        this.selection === selection &&
        this.historyEpoch === epoch &&
        this.selected === scope.sessionId &&
        this.client.serverInfo?.storeId === scope.storeId;
      owner.reading = readNativeModelRetryHistory(
        this.client,
        scope,
        owner.abort.signal,
        owner.history,
      ).then(
        (history) => {
          owner.reading = undefined;
          if (!current()) return;
          owner.history = history;
          owner.floor = floor;
          this.modelRetryHistoryCache.set(key, { floor, history });
          this.observeExecution(owner.view);
        },
        () => {
          // The current observation remains available. A later View can retry this history read.
          owner.reading = undefined;
        },
      );
    }
    return owner.history?.executions ?? [];
  }

  private observeExecution(view: SessionView) {
    if (view.session.id !== this.selected || view.storeId !== this.client.serverInfo?.storeId)
      return;
    if (view.session.deletedAt != null) {
      this.acceptSessionDeletion(view.storeId, view.session.id, view.session.workspaceId);
      return;
    }
    for (const execution of view.executions)
      if (
        execution.definitionId === 'planning.review' &&
        ['succeeded', 'failed', 'cancelled'].includes(execution.status)
      )
        this.reconcilePlanModeExit(execution.id, true);
    const previous = this.executionObservation;
    if (
      previous &&
      previous.generation === this.generation &&
      previous.viewSelection === this.selection &&
      previous.historyEpoch === this.historyEpoch &&
      BigInt(previous.observedCursor) > BigInt(view.snapshotCursor)
    )
      return;
    const history = this.observedModelRetryHistory(view);
    const observation: NativeExecutionObservation = {
      generation: this.generation,
      storeId: view.storeId,
      sessionId: view.session.id,
      workspaceId: view.session.workspaceId,
      viewSelection: this.selection,
      historyEpoch: this.historyEpoch,
      observedCursor: view.snapshotCursor,
      phase: this.observationUnavailable
        ? 'unavailable'
        : this.executionTarget?.selection === this.selection &&
            BigInt(view.snapshotCursor) < BigInt(this.executionTarget.cursor)
          ? 'refreshing'
          : 'fresh',
      session: view.session,
      runs: view.runs,
      // The fast reading must carry the Model's body-free creation batches
      // alongside the first Tools, so the renderer can start with their group.
      executions: view.executions.map((execution) => ({
        id: execution.id,
        originStoreId: execution.originStoreId,
        sessionId: execution.sessionId,
        runId: execution.runId,
        kind: execution.kind,
        definitionId: execution.definitionId,
        definitionVersion: execution.definitionVersion,
        status: execution.status,
        resultRevision: execution.resultRevision,
        cancelRequestedAt: execution.cancelRequestedAt,
        parentExecutionId: execution.parentExecutionId,
        ...(execution.kind === 'model' && execution.modelRetry && execution.authorization
          ? { authorization: { dispatched: execution.authorization.dispatched } }
          : {}),
        ...(execution.kind === 'job' &&
        execution.definitionId === 'shell.command' &&
        execution.definitionVersion === '1' &&
        execution.status === 'planned' &&
        execution.authorization?.check
          ? {
              authorization: {
                dispatched: execution.authorization.dispatched,
                check: execution.authorization.check,
              },
            }
          : {}),
        ...(execution.kind === 'tool' &&
        execution.definitionId === 'planning.review' &&
        execution.definitionVersion === '1' &&
        execution.authorization?.dispatched
          ? {
              authorization: { dispatched: true },
              planReviewSkipped:
                execution.status === 'succeeded' &&
                execution.result !== null &&
                typeof execution.result === 'object' &&
                !Array.isArray(execution.result) &&
                execution.result.planReviewSkipped === true,
            }
          : {}),
        shellExitCode: nativeShellExitCode(execution),
        modelRetry: execution.modelRetry,
        ...(execution.kind === 'model' && execution.status === 'failed'
          ? { result: execution.result }
          : {}),
        ...(execution.kind === 'model' &&
        execution.status === 'succeeded' &&
        execution.result &&
        typeof execution.result === 'object' &&
        !Array.isArray(execution.result) &&
        Array.isArray(execution.result.agentSpawnBatches)
          ? { result: { agentSpawnBatches: execution.result.agentSpawnBatches } }
          : {}),
      })),
      compressionProgress: view.compressionProgress,
      compressionContextUsage: view.compressionContextUsage,
    };
    this.executionObservation = history.length
      ? {
          ...observation,
          executions: mergeNativeModelRetryHistory(history, observation.executions),
        }
      : observation;
    this.changed();
  }
  private scheduleExecutionRefresh(signal: AbortSignal, cursor: string) {
    const sessionId = this.selected,
      selection = this.selection,
      epoch = this.historyEpoch;
    if (!sessionId || signal.aborted || this.closed) return;
    if (
      !this.executionTarget ||
      this.executionTarget.selection !== selection ||
      BigInt(this.executionTarget.cursor) < BigInt(cursor)
    )
      this.executionTarget = { selection, cursor };
    if (this.executionRefreshing) return;
    const target = this.executionTarget;
    const admissionRevision = this.admissionRevision;
    if (this.executionObservation?.viewSelection === selection)
      this.executionObservation = {
        ...this.executionObservation,
        phase: 'refreshing',
      };
    const reading = (async () => {
      try {
        let view = await this.controller.refreshExecution(sessionId, signal);
        // A shared GET may have captured its snapshot just before the event arrived.
        if (
          view &&
          BigInt(view.snapshotCursor) < BigInt(target.cursor) &&
          selection === this.selection &&
          epoch === this.historyEpoch
        )
          view = await this.controller.refreshExecution(sessionId, signal);
        if (selection !== this.selection || epoch !== this.historyEpoch) return;
        if (!view || BigInt(view.snapshotCursor) < BigInt(target.cursor))
          throw new ClientError('execution_observation_unavailable');
        this.observeExecution(view);
        this.admissionView = { selection, revision: admissionRevision, view };
      } catch {
        if (selection === this.selection && epoch === this.historyEpoch) {
          if (this.executionObservation)
            this.executionObservation = {
              ...this.executionObservation,
              phase: 'unavailable',
            };
          this.permissionUnavailable = true;
          this.environment.release();
          this.jobOutput.release();
        }
      }
    })();
    this.executionRefreshing = reading;
    this.changed();
    void reading.finally(() => {
      if (this.executionRefreshing !== reading) return;
      this.executionRefreshing = undefined;
      this.changed();
      const next = this.executionTarget;
      const currentSignal = this.observer?.signal;
      if (next && next !== target && currentSignal && !currentSignal.aborted && !this.closed)
        this.scheduleExecutionRefresh(currentSignal, next.cursor);
      else if (this.refreshRequested && !signal.aborted && !this.closed)
        this.scheduleSelectionRefresh(signal);
    });
  }
  private environmentChildScope() {
    const info = this.client.serverInfo;
    if (
      this.closed ||
      this.observationUnavailable ||
      !this.selected ||
      this.generation < 1 ||
      this.selection < 1 ||
      !info?.storeId ||
      !info.subjectId ||
      info.dataAvailability !== 'available' ||
      !info.capabilities.includes('conversation_window_latest') ||
      !info.capabilities.includes('message_changes') ||
      !info.capabilities.includes('model_outputs')
    )
      return undefined;
    // Exact child reads recheck this root and the carrier in the paired Service.
    return {
      generation: this.generation,
      storeId: info.storeId,
      subjectId: info.subjectId,
      rootSessionId: this.selected,
      viewSelection: this.selection,
      historyEpoch: this.historyEpoch,
    };
  }
  private resumingSelection() {
    return (
      !this.observationUnavailable &&
      this.resumedSelection?.selection === this.selection &&
      this.resumedSelection.historyEpoch === this.historyEpoch
    );
  }
  private environmentSnapshot(retainDuringRefresh = true): DesktopSnapshot | undefined {
    if (this.observationUnavailable || this.permissionUnavailable) return undefined;
    const snapshot =
      this.controller.snapshot ??
      (retainDuringRefresh &&
      (this.refreshing || this.executionRefreshing || this.refreshRequested) &&
      this.lastView?.selection === this.selection &&
      this.lastView.historyEpoch === this.historyEpoch &&
      this.lastView.snapshot.sessionId === this.selected
        ? this.lastView.snapshot
        : undefined);
    return snapshot &&
      snapshot.sessionId === this.selected &&
      snapshot.view.storeId === this.client.serverInfo?.storeId &&
      snapshot.view.session.parentSessionId === null &&
      snapshot.view.session.deletedAt === null
      ? snapshot
      : undefined;
  }
  private environmentStopAuthorization() {
    const generation = this.generation,
      selection = this.selection,
      epoch = this.historyEpoch;
    return () => {
      if (
        this.closed ||
        this.generation !== generation ||
        this.selection !== selection ||
        this.historyEpoch !== epoch ||
        this.refreshing ||
        this.executionRefreshing ||
        this.refreshRequested ||
        !this.environmentSnapshot(false)
      )
        throw new ClientError('background_stop_unavailable');
    };
  }
  private scheduleSelectionRefresh(signal: AbortSignal) {
    this.refreshRequested = true;
    if (
      this.refreshing ||
      this.executionRefreshing ||
      this.refreshTimer ||
      signal.aborted ||
      this.closed
    )
      return;
    const refresh = (async () => {
      if (this.refreshRequested && !this.closed && !signal.aborted) {
        this.refreshRequested = false;
        const selected = this.selected,
          view = this.selection;
        if (selected) {
          try {
            const offered = this.admissionView;
            this.admissionView = undefined;
            const snapshot = await this.controller.refreshSession(
              selected,
              offered?.selection === view && offered.revision === this.admissionRevision
                ? offered.view
                : undefined,
            );
            if (snapshot && selected === this.selected && view === this.selection)
              this.permissionUnavailable = false;
          } catch {
            if (selected === this.selected && view === this.selection) {
              this.permissionUnavailable = true;
              this.environment.release();
              this.jobOutput.release();
            }
          }
        }
      }
      this.changed();
    })();
    this.refreshing = refresh;
    if (this.selected) this.changed();
    void refresh.finally(() => {
      if (this.refreshing !== refresh) return;
      this.refreshing = undefined;
      if (!signal.aborted && !this.closed)
        this.refreshTimer = setTimeout(() => {
          this.refreshTimer = undefined;
          if (this.refreshRequested) this.scheduleSelectionRefresh(signal);
        }, 100);
    });
  }
  private async drainRefresh(followSuccessors = false) {
    do {
      const pending = this.refreshing;
      await pending;
      if (this.refreshing === pending) this.refreshing = undefined;
    } while (followSuccessors && this.refreshing);
  }
  private async startObservation() {
    if (this.stream) return;
    // Main may hand off its just-completed paired admission. Consume it once;
    // serverInfo alone is insufficient after network disposal or a later attach.
    const initialAdmission = this.initialAdmission;
    this.initialAdmission = undefined;
    if (!initialAdmission?.()) await this.client.connect();
    const signal = new AbortController();
    this.observer = signal;
    const originalStore = this.client.serverInfo!.storeId!;
    const invalidate = () => {
      if (this.observationUnavailable) return;
      this.invalidateDirectory();
      this.background.release();
      this.environment.release();
      this.outputSources.reset();
      this.outputDisplayVersions.reset();
      this.observationUnavailable = true;
      this.controller.resetObservation();
      this.permissionUnavailable = true;
      this.historyEpoch++;
      this.historyResume.clear();
      this.closeRecentHistory();
      this.modelRetryHistory?.abort.abort();
      this.executionObservation = undefined;
      this.executionTarget = undefined;
      this.admissionRevision++;
      this.admissionView = undefined;
      this.historyHead = undefined;
      this.skills.release();
      this.extensions.release();
      this.jobOutput.release();
      this.fileChanges.release();
      this.workspaceChanges.releaseSelection();
      this.toolMessages.release();
      this.interactionHistory.release();
      this.attachmentReads.release();
      this.messageRead?.abort.abort();
      this.grants.release();
      this.context.release();
      this.recovery.release();
      this.fileRecovery.release();
      this.sessions.release();
      this.changed();
    };
    this.stream = (async () => {
      let reset = false,
        readySeen = false,
        resynchronize = false,
        resumeCommitted = false,
        startAfter: AppliedCursor | undefined;
      const canResumeCommitted = () =>
        readySeen &&
        !reset &&
        this.client.hasCommittedEventHost &&
        this.client.lastAppliedCursor?.storeId === originalStore &&
        !!this.environmentChildScope();
      while (!signal.signal.aborted && !this.closed) {
        try {
          if (reset) {
            readySeen = false;
            const info = await this.client.verifyConnection({
              signal: signal.signal,
            });
            if (info.dataAvailability !== 'available') throw new ClientError('data_unavailable');
            if (this.client.serverInfo!.storeId !== originalStore)
              throw new ClientError('store_identity_mismatch');
            const baseline = await this.client.listWorkspaceDirectory(
              { storeId: originalStore, limit: 1 },
              { signal: signal.signal },
            );
            startAfter = {
              storeId: originalStore,
              sequence: baseline.snapshotCursor,
            };
            if (this.directoryEnabled) await this.readDirectory();
            // The replacement history depends on admitted Main reads. Establish
            // it after ready; awaiting it here would prevent the stream opening.
            resynchronize = true;
            reset = false;
          }
          const acknowledged = this.client.lastAppliedCursor;
          if (
            startAfter &&
            acknowledged &&
            acknowledged.storeId === startAfter.storeId &&
            BigInt(acknowledged.sequence) >= BigInt(startAfter.sequence)
          )
            startAfter = undefined;
          await this.client.observe({
            signal: signal.signal,
            // Main owns the observation epoch. SDK-internal transport retries
            // would leave the old execution/admission fresh until the next ready.
            reconnect: false,
            ...(startAfter ? { startAfter } : acknowledged ? { cursor: acknowledged } : {}),
            onReady: async (ready) => {
              if (resumeCommitted) {
                resumeCommitted = false;
                // The admitted sidecar validated the original Store and last applied cursor.
                // Keep cached histories and let replay advance the child in its existing view.
                this.scheduleDirectoryRefresh();
                return;
              }
              const replacement = readySeen || resynchronize;
              // Every replacement transport needs a fresh history baseline even
              // when replay did not expire; ready's head is not an ACK.
              // A reset has already invalidated the preceding history epoch.
              if (readySeen) {
                this.controller.resetObservation();
                this.historyEpoch++;
                this.historyResume.clear();
                this.closeRecentHistory();
                this.modelRetryHistory?.abort.abort();
                this.executionObservation = undefined;
                this.executionTarget = undefined;
                this.admissionView = undefined;
                this.admissionRevision++;
                this.historyHead = undefined;
                this.messageRead?.abort.abort();
              }
              readySeen = true;
              this.environmentRevision++;
              this.selectedEnvironmentRevision++;
              this.outputFilesRevision++;
              this.outputLibraryRevision++;
              this.clearOutputLibraryRefresh();
              this.outputLibraryThumbnails.reset();
              this.outputSources.reset();
              this.outputDisplayVersions.reset();
              this.observationUnavailable = false;
              const reconcile =
                this.selected &&
                (resynchronize ||
                  this.client.serverInfo?.capabilities.includes('session_reconciliation'));
              const resumeEvents = !!(replacement && reconcile && this.environmentChildScope());
              this.permissionUnavailable = resumeEvents;
              if (!resumeEvents) this.changed();
              if (reconcile && this.selected) {
                const { selected: sessionId, selection, historyEpoch } = this;
                const isCurrent = () =>
                  !signal.signal.aborted &&
                  !this.closed &&
                  !this.observationUnavailable &&
                  this.selected === sessionId &&
                  this.selection === selection &&
                  this.historyEpoch === historyEpoch;
                // Explicit selection, first input and initial ready share one
                // activation within the exact admission/selection epoch.
                const pending = this.refreshing;
                const reading = (async () => {
                  await pending?.catch(() => {});
                  if (!isCurrent()) return;
                  this.permissionUnavailable = true;
                  const activated = await this.activateSelectedSession(sessionId);
                  if (!isCurrent()) return;
                  const snapshot = this.controller.snapshot;
                  if (
                    !snapshot ||
                    BigInt(snapshot.view.snapshotCursor) < BigInt(ready.highWaterCursor)
                  ) {
                    const fresh = await this.controller.refreshSession(sessionId);
                    if (fresh && BigInt(fresh.view.snapshotCursor) < BigInt(ready.highWaterCursor))
                      throw new ClientError('observation_cursor_unavailable');
                    return fresh;
                  }
                  return activated;
                })();
                this.refreshing = reading;
                const resumed = resumeEvents ? { selection, historyEpoch } : undefined;
                if (resumed) {
                  this.resumedSelection = resumed;
                  this.changed();
                }
                const settled = reading
                  .then(
                    () => {
                      if (isCurrent()) this.permissionUnavailable = false;
                    },
                    () => {
                      if (!isCurrent()) return;
                      this.permissionUnavailable = true;
                      if (this.executionObservation?.viewSelection === selection)
                        this.executionObservation = {
                          ...this.executionObservation,
                          phase: 'unavailable',
                        };
                      if (!resumeEvents) this.changed();
                    },
                  )
                  .finally(() => {
                    if (resumed && this.resumedSelection === resumed)
                      this.resumedSelection = undefined;
                    if (this.refreshing !== reading) return;
                    this.refreshing = undefined;
                    if (!resumeEvents || !isCurrent()) return;
                    this.changed();
                    if (this.refreshRequested) this.scheduleSelectionRefresh(signal.signal);
                  });
                // The replacement stream can start replay while the root View
                // checks permissions. Its child readers bind each read separately.
                if (!resumeEvents) await settled;
              }
              // History is a separately scoped renderer read. Hidden pages may
              // never open it, and a failed read must not stall global changes.
              // The new historyEpoch already retires the preceding baseline.
              resynchronize = false;
              // A ready-only stream at the reloaded baseline adds no new facts.
              if (!startAfter || ready.highWaterCursor !== startAfter.sequence) {
                this.scheduleDirectoryRefresh();
                const snapshot = this.controller.snapshot;
                if (
                  this.selected &&
                  !this.permissionUnavailable &&
                  (!snapshot ||
                    snapshot.sessionId !== this.selected ||
                    BigInt(snapshot.view.snapshotCursor) < BigInt(ready.highWaterCursor))
                )
                  this.scheduleSelectionRefresh(signal.signal);
              }
            },
            onChange: async (change) => {
              if (change.type === 'context.estimate_ready') {
                if (
                  change.sessionId &&
                  change.sessionId === this.selected &&
                  !this.observationUnavailable
                )
                  this.emit({
                    kind: 'context.estimateReady',
                    generation: this.generation,
                    storeId: originalStore,
                    sessionId: change.sessionId,
                  });
                return;
              }
              if (change.type === 'command.rejected' && change.sessionId)
                void this.context
                  .observeCompressionRejection(originalStore, change.sessionId, change.objectId)
                  .catch(() => {});
              if (change.type === 'run.finished' && change.sessionId)
                void this.context
                  .observeCompressionRunFinished(originalStore, change.sessionId, change.objectId)
                  .catch(() => {});
              if (
                change.type === 'session.created' &&
                change.sessionId &&
                this.directorySnapshotCursor !== undefined &&
                BigInt(change.cursor) > this.directorySnapshotCursor
              )
                this.directoryNewSessions.set(change.sessionId, BigInt(change.cursor));
              const messageUpdate = change.type === 'message.updated' && !!change.sessionId;
              const hasMessageChanges =
                this.client.serverInfo?.capabilities.includes('message_changes');
              const messageHistory =
                messageUpdate && change.sessionId === this.selected && hasMessageChanges;
              const childHistory =
                messageUpdate &&
                hasMessageChanges &&
                !!this.selected &&
                change.sessionId !== this.selected &&
                this.environment.includesSession(change.sessionId!);
              if (messageHistory) {
                this.historyHead = {
                  sessionId: change.sessionId!,
                  selection: this.selection,
                  cursor: change.cursor,
                };
              }
              if ((messageHistory || childHistory) && !this.observationUnavailable)
                this.emit({
                  kind: 'messages.changed',
                  generation: this.generation,
                  storeId: originalStore,
                  sessionId: change.sessionId!,
                  viewSelection: this.selection,
                  historyEpoch: this.historyEpoch,
                  cursor: change.cursor,
                });
              const activity = change.payload;
              if (
                change.type === 'host_control.changed' &&
                activity &&
                typeof activity === 'object' &&
                !Array.isArray(activity) &&
                activity.kind === 'permission.mode' &&
                !this.workspaceAccessPreparations.size
              ) {
                const snapshot = this.controller.snapshot;
                const facts = snapshot?.permissions ?? snapshot?.permissionModeFacts;
                const affectsSelection = permissionChangeAffectsView(
                  change,
                  this.controller.permissionView,
                  originalStore,
                );
                if (facts && !this.observationUnavailable && !this.permissionUnavailable) {
                  if (
                    affectsSelection &&
                    !(
                      change.sessionId === facts.mode.scopeSessionId &&
                      this.controller.ownsPermissionModeChange(change)
                    )
                  )
                    this.refreshSelectedPermissionMode();
                  return;
                }
                if (!affectsSelection && change.sessionId !== this.selected) return;
              }
              if (
                messageUpdate &&
                this.directorySnapshotCursor !== undefined &&
                !this.directoryUnavailable &&
                this.client.serverInfo?.capabilities.includes('message_changes') &&
                activity &&
                typeof activity === 'object' &&
                !Array.isArray(activity) &&
                Object.keys(activity).length === 1 &&
                typeof activity.updatedAt === 'number' &&
                Number.isSafeInteger(activity.updatedAt) &&
                !Number.isNaN(new Date(activity.updatedAt).getTime())
              ) {
                const sessionId = change.sessionId!,
                  cursor = BigInt(change.cursor);
                const previous = this.directoryMessageActivity.get(sessionId);
                const knownSession = this.directorySessionIndexes.has(sessionId);
                if (
                  (knownSession || this.directoryNewSessions.has(sessionId)) &&
                  cursor > (previous?.cursor ?? this.directorySnapshotCursor)
                ) {
                  this.directoryMessageActivity.set(sessionId, {
                    cursor,
                    updatedAt: activity.updatedAt,
                  });
                  if (knownSession) this.scheduleMessageActivity();
                }
                return;
              }
              const changedSession = change.sessionId;
              if (
                change.type === 'extension.record_updated' &&
                change.objectId.startsWith('builtin.output-library/')
              ) {
                this.invalidateOutputLibrary();
                return;
              }
              // References surface through their owning message or file receipt.
              // A Job's saved output is read at its own requested high water.
              if (
                changedSession &&
                activity === null &&
                (change.type === 'artifact.published' || change.type === 'execution.output')
              )
                return;
              const affectsEnvironment =
                !changedSession ||
                changedSession === this.selected ||
                change.type === 'session.created' ||
                this.environment.includesSession(changedSession);
              const outputRecord = nativeOutputRecord(change);
              if (outputRecord?.kind === 'delivery') {
                this.scheduleOutputLibraryRefresh();
              } else if (
                outputRecord?.kind === 'output' ||
                change.type === 'session.forked' ||
                change.type === 'session.renamed' ||
                change.type === 'session.delete_requested'
              ) {
                this.invalidateOutputLibrary();
              }
              const outputOnly =
                !!changedSession &&
                outputRecord?.hasRecordId === true &&
                (activity === null ||
                  (typeof activity === 'object' &&
                    !Array.isArray(activity) &&
                    Object.keys(activity).length === 1 &&
                    typeof activity.outputRunId === 'string' &&
                    !!activity.outputRunId));
              if (!outputOnly) this.environmentRevision++;
              if (
                change.sessionId === this.selected &&
                change.type === 'session.execution_root.changed'
              ) {
                await this.workspaceChanges.invalidateExecutionRoot().catch(() => {});
                if (this.localFileReferences) this.changed();
              }
              const outputDisplayChanged = this.outputDisplayVersions.changed(change, outputRecord);
              const outputSourceChanged =
                (change.sessionId === this.selected ||
                  (!!change.sessionId &&
                    (this.outputSources.includesSession(change.sessionId) ||
                      this.environment.includesSession(change.sessionId)))) &&
                ((outputRecord && outputRecord.kind !== 'output-index') ||
                  change.type === 'run.finished' ||
                  change.type === 'run.started');
              if (outputSourceChanged) this.outputFilesRevision++;
              if (change.type === 'run.finished') this.invalidatePromptReferences();
              if (outputDisplayChanged || (outputOnly && outputSourceChanged)) this.changed();
              if (outputOnly) return;
              if (
                change.type === 'session.created' ||
                (change.type === 'run.started' &&
                  change.sessionId !== this.selected &&
                  !!change.sessionId &&
                  !this.outputSources.includesSession(change.sessionId) &&
                  !this.environment.includesSession(change.sessionId))
              )
                this.outputFilesRevision++;
              if (change.type === 'session.delete_requested') {
                this.outputSources.reset();
                this.outputFilesRevision++;
                if (changedSession) this.acceptSessionDeletion(originalStore, changedSession);
              }
              const historyOnly =
                !!this.selected &&
                this.client.serverInfo?.capabilities.includes('message_changes') &&
                (messageHistory ||
                  (change.type === 'session.renamed' && change.sessionId !== this.selected) ||
                  (change.type.endsWith('.history_collected') &&
                    change.sessionId !== this.selected));
              if (historyOnly && !messageHistory) {
                this.historyHead = {
                  sessionId: this.selected!,
                  selection: this.selection,
                  cursor: change.cursor,
                };
                this.changed();
              }
              if (
                !changedSession ||
                change.payload !== null ||
                !executionOnlyChanges.has(change.type)
              )
                this.scheduleDirectoryRefresh();
              const executionChange =
                change.sessionId === this.selected &&
                (change.type.startsWith('run.') || change.type.startsWith('execution.'));
              if (change.type === 'execution.finished')
                this.reconcilePlanModeExit(change.objectId, true);
              const permissionChange = permissionChangeAffectsView(
                change,
                this.controller.permissionView,
                this.client.serverInfo?.storeId,
              );
              const selectionChange =
                (!change.sessionId && change.type !== 'host_control.changed') ||
                change.sessionId === this.selected ||
                permissionChange;
              if (selectionChange && !historyOnly) this.admissionRevision++;
              if (executionChange) {
                if (change.type === 'execution.finished' && this.selected)
                  this.toolMessages.observeShellJobFinished(
                    {
                      generation: this.generation,
                      storeId: originalStore,
                      sessionId: this.selected,
                      viewSelection: this.selection,
                      historyEpoch: this.historyEpoch,
                    },
                    change.objectId,
                    change.cursor,
                  );
                this.controller.invalidateSelection();
                this.scheduleExecutionRefresh(signal.signal, change.cursor);
              }
              const ownWorkspacePreparation =
                change.type === 'host_control.changed' &&
                this.workspaceAccessPreparations.has(change.objectId);
              const removesSelectedWorkspace =
                change.type === 'workspace.removed' &&
                change.objectId === this.controller.permissionView?.session.workspaceId;
              if ((!ownWorkspacePreparation && permissionChange) || removesSelectedWorkspace) {
                this.permissionUnavailable = true;
                this.environment.release();
                this.jobOutput.release();
                this.changed();
              }
              if (
                !ownWorkspacePreparation &&
                ((change.sessionId === this.selected && change.type.startsWith('interaction.')) ||
                  permissionChange ||
                  removesSelectedWorkspace)
              )
                this.controller.invalidateSelection();
              // The global cursor is still acknowledged for every change. Only
              // selected facts and their observed root/Workspace controls invalidate metadata.
              if (selectionChange) {
                // Preparation itself re-reads the applied grant. Its own durable event
                // must not invalidate that read; foreign changes still refresh immediately.
                if (ownWorkspacePreparation) this.workspaceAccessRefreshRequested = true;
                else if (!historyOnly) this.scheduleSelectionRefresh(signal.signal);
              }
              // Creation is conservative: the next exact root directory establishes
              // a new descendant's membership. Known descendants need no foreign View GET.
              if (affectsEnvironment && !messageHistory && !childHistory)
                this.selectedEnvironmentRevision++;
            },
            onReset: () => {
              resumeCommitted = false;
              reset = true;
              invalidate();
            },
          });
          if (!signal.signal.aborted && !this.closed && !reset) {
            resumeCommitted = canResumeCommitted();
            if (!resumeCommitted) {
              invalidate();
              reset = true;
            }
          }
        } catch (error) {
          if (signal.signal.aborted || this.closed) break;
          const code = (error as { code?: string }).code;
          resumeCommitted =
            canResumeCommitted() && (error instanceof TypeError || code === 'events_unavailable');
          if (!resumeCommitted) {
            invalidate();
            if (
              [
                'store_identity_mismatch',
                'bootstrap_identity_mismatch',
                'profile_identity_mismatch',
                'connection_identity_mismatch',
              ].includes(code ?? '')
            )
              break;
            reset = true;
          }
        }
        if (!signal.signal.aborted && !this.closed)
          await new Promise<void>((resolve) => {
            const abort = () => {
              clearTimeout(timer);
              resolve();
            };
            const timer = setTimeout(() => {
              signal.signal.removeEventListener('abort', abort);
              resolve();
            }, 250);
            signal.signal.addEventListener('abort', abort, { once: true });
          });
      }
    })().finally(() => {
      if (this.observer === signal) {
        this.observer = undefined;
        this.stream = undefined;
      }
    });
  }

  private callerState() {
    try {
      return {
        callerSubmissions: this.requireCaller()
          .records()
          .map((row) => this.callerMetadata(row)),
      };
    } catch {
      return { callerSubmissions: [], callerUnavailable: true };
    }
  }
  private observedSelection() {
    const fresh = this.controller.snapshot;
    if (fresh && fresh.sessionId === this.selected)
      this.lastView = {
        selection: this.selection,
        historyEpoch: this.historyEpoch,
        snapshot: fresh,
      };
    const snapshot =
      fresh?.sessionId === this.selected
        ? fresh
        : this.lastView?.selection === this.selection &&
            this.lastView.snapshot.sessionId === this.selected
          ? this.lastView.snapshot
          : undefined;
    const unavailable =
      this.observationUnavailable ||
      this.permissionUnavailable ||
      !fresh ||
      fresh.sessionId !== this.selected;
    return {
      snapshot,
      unavailable,
      viewLoading: !fresh && (!this.permissionUnavailable || this.resumingSelection()),
    };
  }
  /** Main-only presentation/input identity; never projects unrelated durable submissions. */
  browserScope(kind: 'presentation' | 'input'): NativeBrowserRestoreScope | undefined {
    const { snapshot, unavailable, viewLoading } = this.observedSelection();
    if (
      !snapshot ||
      snapshot.sessionId !== this.selected ||
      snapshot.view.session.parentSessionId ||
      (kind === 'presentation'
        ? this.observationUnavailable ||
          snapshot.view.session.deletedAt !== null ||
          (unavailable && !viewLoading)
        : unavailable || viewLoading || snapshot.workspaceUnavailable)
    )
      return undefined;
    return {
      storeId: snapshot.view.storeId,
      sessionId: snapshot.view.session.id,
      generation: this.generation,
      viewSelection: this.selection,
    };
  }
  state(): NativeState {
    const observedSelection = this.observedSelection();
    const childReading = this.environmentChildScope();
    const opening = !observedSelection.snapshot ? this.openingSnapshot() : undefined;
    const snapshot = observedSelection.snapshot ?? opening;
    const unavailable = observedSelection.unavailable || !!opening;
    const viewLoading = observedSelection.viewLoading || !!opening;
    const workspaceGit = this.workspaceChanges.selectedOverview();
    const workspaceChangePairSupported =
      this.startupWorktree &&
      snapshot?.view.session.deletedAt === null &&
      this.conversation.worktrees?.hasAcceptedAttempt({
        storeId: snapshot.view.storeId,
        sessionId: snapshot.view.session.id,
        workspaceId: snapshot.view.session.workspaceId,
      });
    const selection =
      snapshot && this.selected === snapshot.sessionId
        ? {
            canReadSkills: this.client.serverInfo!.capabilities.includes('skill_catalogue'),
            canReadExtensions: this.client.serverInfo!.capabilities.includes('extension_queries'),
            canInvokeExtensions:
              this.client.serverInfo!.capabilities.includes('extensions_actions') &&
              this.client.serverInfo!.capabilities.includes('commands') &&
              !snapshot.workspaceUnavailable,
            canReadWebSearchEvidence:
              this.client.serverInfo!.capabilities.includes('web_search_evidence'),
            canReadModelOutput: this.client.serverInfo!.capabilities.includes('model_outputs'),
            canReadHistoryPreviews:
              this.client.serverInfo!.capabilities.includes('session_state') &&
              this.client.serverInfo!.capabilities.includes('message_changes'),
            canReadConversationWindow:
              this.client.serverInfo!.capabilities.includes('conversation_window'),
            canReadModelInput: this.client.serverInfo!.capabilities.includes('model_inputs'),
            canReadTrajectory: this.client.serverInfo!.capabilities.includes('trajectory'),
            canReadPermissionGrants:
              this.client.serverInfo!.capabilities.includes('permission_grants'),
            canReadContext: this.client.serverInfo!.capabilities.includes('context'),
            canReadInputQueue:
              !!this.privateData &&
              this.client.serverInfo!.capabilities.includes('pending_input_queue'),
            viewGeneration: snapshot.generation,
            viewSelection: this.selection,
            workspaceGit,
            ...(workspaceChangePairSupported && { workspaceChangePairSupported: true as const }),
            historyCursor: this.client.serverInfo!.capabilities.includes('message_changes')
              ? snapshot.view.snapshotCursor
              : undefined,
            historyTargetCursor:
              this.historyHead?.sessionId === this.selected &&
              this.historyHead.selection === this.selection &&
              BigInt(this.historyHead.cursor) > BigInt(snapshot.view.snapshotCursor)
                ? this.historyHead.cursor
                : undefined,
            storeId: snapshot.view.storeId,
            session: snapshot.view.session,
            forkOrigin: snapshot.view.forkOrigin,
            forkModel: snapshot.view.forkModel,
            runs: snapshot.view.runs,
            // Same-selection refresh keeps readonly display facts, while all
            // actions still wait for fresh permissions. Real observation or
            // permission loss revokes the hot indicator immediately.
            compressionProgress:
              this.observationUnavailable || this.permissionUnavailable
                ? undefined
                : snapshot.view.compressionProgress,
            compressionContextUsage:
              this.observationUnavailable || this.permissionUnavailable
                ? undefined
                : snapshot.view.compressionContextUsage,
            compressionMessages: snapshot.view.messages
              .filter((message) => message.compression && !message.originMessage)
              .map((message) => ({
                id: message.id,
                sessionId: message.sessionId,
                runId: message.runId,
                seq: message.seq,
                sourceIds: message.sourceIds,
                status: message.status,
                compression: message.compression,
                originCommandId: message.originCommandId,
                role: message.role,
                content: '',
              })),
            activeCommand: snapshot.activeCommand && {
              ...snapshot.activeCommand,
              receipt: null,
            },
            executions: snapshot.view.executions,
            interactions: snapshot.interactions,
            interactionsAfterId: snapshot.interactionsAfterId,
            permissions: unavailable ? undefined : snapshot.permissions,
            permissionModeFacts: unavailable ? undefined : snapshot.permissionModeFacts,
            permissionModeRefreshing: this.controller.permissionModeRefreshing,
            ...(snapshot.workspaceUnavailable ? { workspaceUnavailable: true } : {}),
            permissionUnavailable: unavailable,
            viewLoading,
          }
        : undefined;
    const observed = this.executionObservation;
    const executionObservation =
      observed?.viewSelection === this.selection &&
      observed.generation === this.generation &&
      observed.sessionId === this.selected &&
      observed.historyEpoch === this.historyEpoch
        ? observed
        : undefined;
    // A later refresh keeps already covered hints; it cannot expose a newer
    // event before the corresponding Store cursor has actually been observed.
    const finishedShellJobs =
      executionObservation &&
      executionObservation.phase !== 'unavailable' &&
      !unavailable &&
      !viewLoading
        ? this.toolMessages.shellJobCompletions(
            executionObservation,
            executionObservation.observedCursor,
          )
        : undefined;
    return {
      generation: this.generation,
      ...this.conversation.worktrees?.state(),
      localFileReferences: this.localFileReferences,
      pendingAttachmentDrafts: !!this.privateData?.attachments,
      environmentRevision: this.environmentRevision,
      promptReferenceRevision: this.promptReferenceRevision,
      selectedEnvironmentRevision: this.selectedEnvironmentRevision,
      outputFilesRevision: this.outputFilesRevision,
      outputLibraryRevision: this.outputLibraryRevision,
      outputFilesDisplay:
        !this.closed &&
        !this.observationUnavailable &&
        !this.permissionUnavailable &&
        this.client.serverInfo?.storeId &&
        this.client.serverInfo.subjectId
          ? this.outputDisplayVersions.snapshot(
              this.client.serverInfo.storeId,
              this.client.serverInfo.subjectId,
              this.selected,
            )
          : undefined,
      environmentReadUnavailable:
        this.observationUnavailable || this.permissionUnavailable || !this.environmentSnapshot(),
      ...(childReading
        ? {
            environmentChildReading: {
              storeId: childReading.storeId,
              rootSessionId: childReading.rootSessionId,
              viewSelection: childReading.viewSelection,
            },
          }
        : {}),
      directory: this.directoryState(),
      backgroundUnavailable: this.observationUnavailable,
      selection,
      removedSelection: this.removedSelection,
      executionObservation:
        executionObservation && finishedShellJobs?.length
          ? { ...executionObservation, finishedShellJobs }
          : executionObservation,
      historyEpoch: this.historyEpoch,
      creationSubmissions: [...this.creations.values()],
      grantSubmissions: this.grants.submissions,
      contextSubmissions: this.context.submissions,
      fileRecoverySubmissions: this.fileRecovery.submissions,
      recoverySubmissions: this.recovery.submissions,
      compressionSubmissions: this.context.compressionSubmissions,
      sessionSubmissions: this.sessions.submissions,
      workspaceRemovalSubmissions: this.workspaceRemoval.submissions,
      workspaceRemovalUnavailable: this.workspaceRemoval.storageUnavailable,
      modelSettingsSubmissions: this.configuration.submissions,
      providerSettingsSubmissions: this.providers.submissions,
      mcpSubmissions: this.mcp.submissions,
      userMcpSubmissions: this.userMcp.submissions,
      mcpUnavailable: this.mcp.storageUnavailable,
      inputSubmissions: this.input.submissions.map((row) => this.inputMetadata(row)),
      ...this.callerState(),
      permissionSubmissions: [
        ...this.controller.permissionSubmissions,
        ...this.conversation.permissionSubmissions,
      ],
      interactionSubmissions: this.controller.interactionSubmissions,
      ...this.answerState(snapshot?.view),
    };
  }
  private answerState(view?: DesktopSnapshot['view']) {
    try {
      return { answerSubmissions: this.requireAnswers().metadata(view) };
    } catch {
      return { answerSubmissions: [], answerUnavailable: true };
    }
  }
  private create(input: NativeCreation['input'], onFirst?: () => void): Promise<NativeCreation> {
    if (input.expectedStoreId !== this.client.serverInfo!.storeId)
      throw new ClientError('store_identity_mismatch');
    const saved = this.requirePrivateData().begin(structuredClone(input));
    const pending = this.creating.get(input.commandId);
    if (pending) return pending;
    for (const [id, creation] of this.creations)
      if (
        id !== input.commandId &&
        !this.creating.has(id) &&
        (creation.phase === 'created' || creation.phase === 'rejected')
      )
        this.creations.delete(id);
    if (!saved.created) {
      this.creations.set(input.commandId, saved.value);
      return Promise.resolve(saved.value);
    }
    onFirst?.();
    this.creations.set(input.commandId, saved.value);
    this.changed();
    const work = (async () => {
      let value: NativeCreation;
      try {
        const session = await this.client.createSession(saved.value.input);
        if (
          session.id !== input.sessionId ||
          session.workspaceId !== input.workspaceId ||
          session.parentSessionId !== null
        )
          throw new ClientError('creation_identity_mismatch');
        value = this.requirePrivateData().finish(input.commandId, 'created');
      } catch (error) {
        const known =
          error instanceof ClientError &&
          error.problem &&
          error.status !== undefined &&
          error.status >= 400 &&
          error.status < 500 &&
          ![408, 425, 429].includes(error.status);
        value = this.requirePrivateData().finish(
          input.commandId,
          known ? 'rejected' : 'unknown',
          error instanceof ClientError ? error.code : 'network_outcome_unknown',
        );
      }
      this.creations.set(input.commandId, value);
      this.changed();
      return value;
    })().finally(() => {
      this.creating.delete(input.commandId);
      this.changed();
    });
    this.creating.set(input.commandId, work);
    return work;
  }
  private async promptReferenceScope(
    request: NativePromptReferencesRequest | NativeDraftReferencesRequest,
  ) {
    const { generation, expectedStoreId: storeId, workspaceId, sessionId } = request;
    const preparing = sessionId === 'new-conversation';
    const selection = preparing ? this.pluginDraftSelection : this.controller.snapshot;
    if (preparing) await this.pluginDraftWorkspaceCheck;
    const assertScope = () => {
      this.assertGeneration(generation);
      if (this.client.serverInfo?.storeId !== storeId || this.observationUnavailable)
        throw new ClientError('native_selection_changed');
      if (preparing) {
        if (
          selection !== this.pluginDraftSelection ||
          (workspaceId !== undefined && workspaceId !== this.pluginDraftWorkspaceId)
        )
          throw new ClientError('native_selection_changed');
      } else {
        const visible = this.controller.snapshot;
        if (
          !visible ||
          workspaceId === undefined ||
          this.selected !== sessionId ||
          visible.sessionId !== sessionId ||
          visible.view.storeId !== storeId ||
          visible.view.session.workspaceId !== workspaceId ||
          visible.workspaceUnavailable ||
          visible.view.session.deletedAt !== null ||
          visible.view.session.parentSessionId !== null
        )
          throw new ClientError('native_selection_changed');
      }
    };
    return assertScope;
  }

  private async readGlobalPromptSkills(
    storeId: string,
    signal: AbortSignal,
    assertScope: () => void,
  ) {
    let page = await this.client.listUserSkills({ storeId, signal });
    const revision = page.revision;
    const entries = [];
    for (;;) {
      assertScope();
      signal.throwIfAborted();
      if (page.availability !== 'available') {
        throw new ClientError('prompt_references_unavailable');
      }
      entries.push(
        ...page.entries.filter(
          (entry) =>
            entry.enabled &&
            entry.state === 'available' &&
            (entry.source?.scope === 'user' || isNativeBuiltinSkill(entry)),
        ),
      );
      if (page.complete) return entries;
      page = await this.client.listUserSkills({
        storeId,
        signal,
        revision,
        afterId: page.nextAfterId!,
      });
    }
  }

  private async readDraftReferences(
    request: NativeDraftReferencesRequest,
  ): Promise<NativeDraftReferencesResult> {
    const assertScope = await this.promptReferenceScope(request);
    assertScope();
    // Distinguish a missing identity in a verified catalogue from an unavailable catalogue.
    const readSkills = async () => {
      if (!request.ids.some((id) => id.startsWith('skill:'))) return [];
      const signal = AbortSignal.timeout(3200);
      if (!request.workspaceId)
        return (
          await this.readGlobalPromptSkills(request.expectedStoreId, signal, assertScope)
        ).map((entry) => `skill:${entry.id}`);
      const catalogue = await this.client.listAllSkills(request.workspaceId, {
        storeId: request.expectedStoreId,
        signal,
      });
      if (catalogue.availability !== 'available')
        throw new ClientError('prompt_references_unavailable');
      return catalogue.entries
        .filter((entry) => entry.enabled && entry.state === 'available')
        .map((entry) => `skill:${entry.id}`);
    };
    const readPlugins = async () => {
      if (!request.workspaceId || !request.ids.some((id) => id.startsWith('plugin:'))) return [];
      const catalogue = await this.agentPlugins?.invoke({
        method: 'settings.plugins.list',
        generation: request.generation,
        expectedStoreId: request.expectedStoreId,
        workspaceId: request.workspaceId,
      });
      if (catalogue?.kind !== 'settings.plugins.list')
        throw new ClientError('prompt_references_unavailable');
      return catalogue.plugins
        .filter((entry) => entry.enabled)
        .map((entry) => `plugin:${entry.pluginId}`);
    };
    const [skills, plugins] = await Promise.all([readSkills(), readPlugins()]);
    assertScope();
    const available = new Set([...skills, ...plugins]);
    return {
      kind: 'input.references.resolve',
      unavailableIds: request.ids.filter((id) => !available.has(id)),
    };
  }

  private async readPromptReferences(
    request: NativePromptReferencesRequest,
  ): Promise<NativePromptReferencesResult> {
    const { generation, expectedStoreId: storeId, workspaceId, sessionId, query } = request;
    const preparing = sessionId === 'new-conversation';
    const assertScope = await this.promptReferenceScope(request);
    assertScope();
    this.referenceRead?.abort();
    const abort = new AbortController();
    this.referenceRead = abort;
    const timer = setTimeout(() => abort.abort(), 3200);
    const signal = abort.signal;
    const hasQuery = Boolean(query.trim());
    const previewLimit = hasQuery ? 4 : 1;
    try {
      const files = async () => {
        if (!workspaceId || !this.localFileReferences) return [];
        const workspace = this.workspaceObservation?.workspaces.find(
          (item) => item.id === workspaceId,
        );
        const root = preparing
          ? workspace
          : await this.client.getSessionExecutionRoot(sessionId, {
              storeId,
              workspaceId,
              signal,
            });
        assertScope();
        if (!root) return [];
        const matches = await searchPromptFiles(
          root.rootUri,
          query,
          this.referenceProtectedRoots,
          signal,
        );
        return matches.slice(0, previewLimit);
      };
      const pluginMatches = async () => {
        if (!workspaceId) return [];
        const result = await this.agentPlugins?.invoke({
          method: 'settings.plugins.list',
          generation,
          expectedStoreId: storeId,
          workspaceId,
        });
        assertScope();
        return result?.kind === 'settings.plugins.list'
          ? result.plugins.filter(
              (plugin) =>
                plugin.enabled &&
                nativeReferenceMatches(
                  query,
                  plugin.pluginId,
                  plugin.manifest.name,
                  plugin.manifest.description,
                ),
            )
          : [];
      };
      let cacheable = true;
      const matchingPlugins = await pluginMatches().catch(() => {
        cacheable = false;
        return [];
      });
      const availableSkills = (async () => {
        if (workspaceId) {
          const catalogue = await this.client.listAllSkills(workspaceId, { storeId, signal });
          assertScope();
          if (catalogue.availability !== 'available') {
            cacheable = false;
            return [];
          }
          return catalogue.entries.filter((entry) => entry.enabled && entry.state === 'available');
        }
        return this.readGlobalPromptSkills(storeId, signal, assertScope);
      })();
      const skillEntries = availableSkills.then((entries) =>
        entries.flatMap((item): NativePromptReference[] =>
          item.name &&
          nativeReferenceMatches(query, item.id, item.name, item.description ?? undefined)
            ? [
                {
                  kind: 'skill',
                  id: item.id,
                  name: item.name,
                  source: isNativeBuiltinSkill(item)
                    ? 'builtin'
                    : item.source?.scope === 'project'
                      ? 'workspace'
                      : item.source?.scope,
                  detail: item.description?.replace(/\s+/gu, ' ').slice(0, 180),
                },
              ]
            : [],
        ),
      );
      const plugins = async () => {
        if (!workspaceId) return [];
        const needsMcp = matchingPlugins.some((plugin) => plugin.mcp.length > 0);
        const readiness = needsMcp
          ? await this.client.getPluginReadiness(workspaceId, storeId, { signal }).catch(() => {
              cacheable = false;
              return undefined;
            })
          : undefined;
        const availableSkillIds = new Set(
          matchingPlugins.some((plugin) => !plugin.mcp.length && plugin.skills.length)
            ? (await availableSkills.catch(() => [])).map((entry) => entry.id)
            : [],
        );
        assertScope();
        signal.throwIfAborted();
        const ready = new Set(readiness?.readyServerIds);
        const current = new Map(
          (await pluginMatches()).map((plugin) => [plugin.pluginId, plugin.revision]),
        );
        const readyPlugins = matchingPlugins.filter(
          (plugin) =>
            current.get(plugin.pluginId) === plugin.revision &&
            (plugin.mcp.length
              ? plugin.mcp.every((mcp) => mcp.available && mcp.serverId && ready.has(mcp.serverId))
              : plugin.skills.some(({ name }) =>
                  availableSkillIds.has(managedPluginSkillId(plugin.pluginId, name)),
                )),
        );
        return (hasQuery ? readyPlugins.slice(0, previewLimit) : readyPlugins).map(
          (plugin): NativePromptReference => ({
            kind: 'plugin',
            id: plugin.pluginId,
            name: plugin.manifest.name,
            detail: plugin.manifest.description?.replace(/\s+/gu, ' ').slice(0, 180),
          }),
        );
      };
      const groups = await Promise.allSettled([files(), skillEntries, plugins()]);
      assertScope();
      if (this.referenceRead !== abort) throw new ClientError('native_selection_changed');
      return {
        kind: 'input.references.search',
        entries: groups.flatMap((group) => (group.status === 'fulfilled' ? group.value : [])),
        ...(!cacheable || signal.aborted || groups.some((group) => group.status === 'rejected')
          ? { cacheable: false }
          : {}),
      };
    } finally {
      clearTimeout(timer);
      if (this.referenceRead === abort) this.referenceRead = undefined;
    }
  }

  private referenceRead?: AbortController;

  private invalidatePromptReferences() {
    this.promptReferenceRevision++;
    this.changed();
  }

  private async lookupCreation(commandId: string): Promise<NativeCreation> {
    const original = this.creations.get(commandId) ?? this.requirePrivateData().creation(commandId);
    if (!original) throw new ClientError('creation_intent_missing');
    if (original.input.expectedStoreId !== this.client.serverInfo!.storeId)
      throw new ClientError('store_identity_mismatch');
    const command = await this.client.getCommand(commandId);
    if (!command) return original;
    if (
      command.id !== commandId ||
      command.sessionId !== original.input.sessionId ||
      command.originStoreId !== original.input.expectedStoreId ||
      command.kind !== 'session.create'
    )
      throw new ClientError('creation_identity_mismatch');
    let value = original;
    if (command.status === 'applied') {
      if (
        !command.receipt ||
        typeof command.receipt !== 'object' ||
        Array.isArray(command.receipt) ||
        command.receipt.sessionId !== original.input.sessionId
      )
        throw new ClientError('creation_identity_mismatch');
      const view = await this.client.getView(original.input.sessionId);
      if (
        view.storeId !== original.input.expectedStoreId ||
        view.session.id !== original.input.sessionId ||
        view.session.workspaceId !== original.input.workspaceId ||
        view.session.parentSessionId !== null ||
        view.session.deletedAt !== null
      )
        throw new ClientError('creation_identity_mismatch');
      value = this.requirePrivateData().finish(commandId, 'created');
    } else if (command.status === 'rejected')
      value = this.requirePrivateData().finish(commandId, 'rejected');
    this.creations.set(commandId, value);
    this.changed();
    return value;
  }
  async openEditor(
    editor: 'vscode' | 'zed' | 'textedit',
    target: string,
    line?: number,
    handoff?: EditorHandoff,
  ): Promise<void> {
    if (this.closed) throw new ClientError('native_draining');
    await openEditor(editor, target, this.processes, line, handoff);
  }
  async listFileApplications(generation: number, host: DesktopFileApplicationHost) {
    this.assertGeneration(generation);
    const result = await this.fileApplications.list(host);
    this.assertGeneration(generation);
    return result;
  }
  openFileApplication(
    editor: DesktopEditor,
    target: string,
    line: number | undefined,
    host: DesktopFileApplicationHost,
    check: () => void,
  ) {
    if (this.closed) throw new ClientError('native_draining');
    return this.fileApplications.open(editor, target, line, host, check);
  }
  async openChangedFile(
    request: Extract<NativeRequest, { method: 'fileChanges.open' }>,
    perform: (
      editor: DesktopEditor,
      target: string,
      line: undefined,
      check: () => void,
    ) => Promise<void>,
  ) {
    await this.drainRefresh();
    this.assertGeneration(request.generation);
    this.availableWorkspaceScope(this.selected ?? '');
    await this.fileChanges.open(request.changeId, request.editor, perform);
    this.assertGeneration(request.generation);
  }
  async openMessageFile(
    request: Extract<NativeRequest, { method: 'messageFile.open' }>,
    perform: (
      editor: DesktopEditor,
      target: string,
      line: number | undefined,
      check: () => void,
    ) => Promise<void>,
  ) {
    await this.drainRefresh();
    this.messagePreviewScope(request.generation, request);
    await this.fileChanges.openMessageFile(request, perform);
    this.assertGeneration(request.generation);
  }
  /** Only Main may supply this source check; it is not part of the renderer request schema. */
  async submitLocalPreview(
    request: Extract<NativeRequest, { method: 'localPreview.submit' }>,
    content: string,
    check: () => Promise<void>,
    inputs: PreviewRequestInputs,
  ): Promise<NativeResult> {
    if (request.intent.files?.length || request.intent.images?.length)
      throw new ClientError('local_preview_request_invalid');
    return this.invoke(
      {
        method: 'submit',
        generation: request.generation,
        sessionId: request.sessionId,
        intent: { ...request.intent, content },
      },
      check,
      inputs,
    );
  }
  async invoke(
    request: NativeRequest,
    localSourceCheck?: () => Promise<void>,
    previewInputs?: PreviewRequestInputs,
  ): Promise<NativeResult> {
    if (request.method === 'attach') {
      if (this.closed) throw new ClientError('native_closed');
      const previousSelection =
        this.selected && this.client.serverInfo?.storeId
          ? {
              storeId: this.client.serverInfo.storeId,
              sessionId: this.selected,
            }
          : this.detachedSelection;
      this.images.reset();
      this.inputFiles.reset();
      this.inlineOfficeFiles.clear();
      this.releaseReads();
      this.background.release();
      this.invalidateDirectory(true);
      this.directoryEnabled = true;
      this.selection++;
      const generation = this.nextGeneration();
      this.generation = generation;
      this.selected = undefined;
      this.removedSelection = undefined;
      this.activation = undefined;
      await this.startObservation();
      this.assertGeneration(generation);
      this.conversation.worktrees?.refresh();
      const initialSelectionHint = this.initialSelectionHint;
      this.initialSelectionHint = undefined;
      const selectionHint = previousSelection ?? initialSelectionHint;
      const restoreSelection =
        selectionHint && selectionHint.storeId === this.client.serverInfo?.storeId
          ? selectionHint.sessionId
          : undefined;
      if (!restoreSelection) this.detachedSelection = undefined;
      if (restoreSelection) {
        try {
          return await this.invoke({
            method: 'select',
            generation,
            sessionId: restoreSelection,
          });
        } catch (error) {
          this.assertGeneration(generation);
          if (
            !this.wasSelectionDeleted(restoreSelection) &&
            (!(error instanceof ClientError) || error.code !== 'session_not_found')
          )
            throw error;
          this.selected = undefined;
          this.detachedSelection = undefined;
        }
      }
      return this.state();
    }
    if (
      request.method.startsWith('settings.mcp.') &&
      !['settings.mcp.lookup', 'settings.mcp.clear', 'settings.mcp.close'].includes(request.method)
    )
      throw new ClientError('mcp_user_scope_required');
    const localDraftRequest =
      request.method === 'draft.read' ||
      (request.method === 'draft.write' && !request.outputFiles?.length);
    const openingDraft =
      request.method === 'draft.read' && request.sessionId === this.selected
        ? this.openingSnapshot()
        : undefined;
    if (request.method === 'draft.read' || request.method === 'draft.write')
      this.assertDraftAssociationLive(request.sessionId);
    if (
      !openingDraft &&
      !(localDraftRequest && this.retainedLocalDraftView(request.sessionId)) &&
      !request.method.startsWith('background.') &&
      !request.method.startsWith('interactionHistory.') &&
      !request.method.startsWith('extensions.') &&
      !request.method.startsWith('trajectory.') &&
      request.method !== 'trace.manage' &&
      !request.method.startsWith('settings.userMcp.') &&
      ![
        // These reads use the exact retained selection and report unavailable
        // permissions while metadata refreshes; they must not wait for that GET.
        'state',
        'messages',
        'select',
        'detach',
        'messageEdit.cancel',
        'messageEdit.send',
        'messageEdit.lookup',
        'workspace.rename',
        'workspace.removal.lookup',
        'session.directory.observe',
        'session.directory.submit',
        'session.sidebar.change',
        'session.sidebar.section.change',
        'session.message.fork',
        'lookupSessionMutation',
        'messages.close',
        'modelInputs.close',
        'modelOutput.close',
        'modelInput.close',
        'interactionAttachment.close',
        'recovery.close',
        'fileRecovery.close',
        'interactions.close',
        'settings.plugins.close',
        'settings.skills.close',
        'settings.skills.open',
        'settings.skills.next',
        'settings.skills.document',
        'settings.skills.document.close',
        'settings.skills.setEnabled',
        'settings.skills.search',
        'settings.skills.install',
        'settings.skills.uninstall',
        'jobOutput.open',
        'jobOutput.next',
        'jobOutput.close',
        'workspaceChanges.list',
        'workspaceChanges.worktrees',
        'workspaceChanges.lineStats',
        'workspaceChanges.detail',
        'workspaceChanges.close',
        'fileChanges.list',
        'fileTargets.list',
        'toolMessages.list',
        'toolMessages.runs',
        'toolMessages.usage',
        'toolMessages.contextUsage',
        'toolMessages.close',
        'input.image.open',
        'input.image.read',
        'input.image.close',
        'input.images.begin',
        'input.images.append',
        'input.images.finish',
        'input.images.release',
        'input.files.begin',
        'input.files.append',
        'input.files.finish',
        'input.files.release',
        'fileChanges.detail',
        'fileChanges.close',
      ].includes(request.method)
    )
      await this.drainRefresh();
    this.assertGeneration(request.generation);
    const generation = request.generation;
    const background =
      'surface' in request && request.surface === 'environment'
        ? this.environment
        : this.background;
    let result: NativeResult;
    if (
      this.controller.snapshot?.workspaceUnavailable &&
      [
        'fileRecovery.begin',
        'fileRecovery.continue',
        'extensions.invoke',
        'fileChanges.open',
        'messageFile.open',
        'context.rewind',
        'context.include',
        'context.resetCompression',
      ].includes(request.method)
    )
      throw new ClientError('workspace_identity_unavailable');
    switch (request.method) {
      case 'webSearch.settings.read':
      case 'webSearch.settings.save':
      case 'webSearch.settings.test':
      case 'webSearch.evidence': {
        if (request.method === 'webSearch.evidence') {
          const snapshot = this.messageReadSnapshot();
          if (!snapshot || snapshot.sessionId !== request.sessionId || this.permissionUnavailable)
            throw new ClientError('native_selection_changed');
        }
        result = await this.webSearch.invoke(request);
        break;
      }
      case 'trace.manage':
        result = await invokeNativeTrace(this.client.traceExtensions, request.operation);
        break;
      case 'trajectory.open':
        result = {
          kind: 'trajectory.snapshot',
          trajectory: await this.trajectory.open(request.request),
        };
        break;
      case 'trajectory.events':
        result = {
          kind: 'trajectory.page',
          trajectory: await this.trajectory.readEvents(request.request),
        };
        break;
      case 'trajectory.evidence.open':
        result = {
          kind: 'trajectory.evidence.opened',
          trajectory: await this.trajectory.openEvidence(request.request),
        };
        break;
      case 'trajectory.evidence.read':
        result = {
          kind: 'trajectory.evidence.chunk',
          trajectory: await this.trajectory.readEvidence(request.request),
        };
        break;
      case 'trajectory.evidence.close':
        result = await this.trajectory.closeEvidence(request.request);
        break;
      case 'trajectory.cancel':
        this.trajectory.release();
        result = null;
        break;
      case 'session.markRead': {
        const snapshot = this.selectScope(request.sessionId);
        const run = snapshot.view.runs.find((run) => run.id === request.runId);
        const latest = this.directory?.sessions.find((session) => session.id === request.sessionId)
          ?.activity?.run;
        if (
          snapshot.view.storeId !== request.expectedStoreId ||
          this.directory?.storeId !== request.expectedStoreId ||
          this.directoryUnavailable ||
          this.observationUnavailable ||
          !run ||
          run.isActive ||
          run.status !== request.status ||
          !latest ||
          latest.isActive ||
          latest.id !== run.id ||
          latest.status !== run.status
        )
          throw new ClientError('turn_read_observation_changed');
        this.requirePrivateData().markTurnRead(request);
        result = this.state();
        if (this.sessionSidebar) this.sessionSidebar.notify(request.expectedStoreId);
        else this.changed();
        break;
      }
      case 'session.sidebar.change': {
        const session = this.requireSidebarSession(request);
        if (!this.sessionSidebar) throw new ClientError('session_sidebar_unavailable');
        this.sessionSidebar.change(
          request.expectedStoreId,
          session.id,
          request.change,
          sessionSidebarTerminalTurn(session.activity?.run),
        );
        result = this.directoryState()!;
        break;
      }
      case 'session.sidebar.section.change': {
        const directory = this.requireSidebarDirectory(request);
        const sidebar = this.sessionSidebar;
        if (!sidebar) throw new ClientError('session_sidebar_unavailable');
        const { change } = request;
        const readTurns = new Map<string, string | undefined>();
        if (change.kind === 'read') {
          const members = sidebar.read(directory.storeId).entries;
          for (const entry of members) {
            if (entry.sectionId !== change.sectionId) continue;
            const session =
              directory.sessions[this.directorySessionIndexes.get(entry.sessionId) ?? -1];
            if (
              session?.id === entry.sessionId &&
              session.deletedAt === null &&
              session.parentSessionId === null
            )
              readTurns.set(session.id, sessionSidebarTerminalTurn(session.activity?.run));
          }
        }
        sidebar.changeSection(directory.storeId, change, readTurns);
        result = this.directoryState()!;
        break;
      }
      case 'session.window.open':
        throw new ClientError('session_window_unavailable');
      case 'input.queue.read':
        result = await this.inputQueue.read(request);
        break;
      case 'input.queue.close':
        this.inputQueue.closeRead(request.readId);
        result = null;
        break;
      case 'input.queue.withdraw':
      case 'input.queue.reorder':
        result = await this.inputQueue.mutate(request);
        break;
      case 'input.queue.steer': {
        if (
          this.requireCaller()
            .records()
            .some(
              (row) =>
                row.intent.request.kind === 'input.steer' &&
                row.intent.request.queuedInputCommandId === request.targetCommandId &&
                ['submitting', 'unknown'].includes(row.phase),
            )
        )
          throw new ClientError('input_queue_observation_unavailable');
        const prepared = await this.inputQueue.prepareSteer(request);
        const deferred = {
          kind: 'input.queue.deferred' as const,
          targetCommandId: request.targetCommandId,
        };
        if ('deferred' in prepared) {
          result = deferred;
          break;
        }
        const continuing = { ...deferred, kind: 'input.queue.continuing' as const };
        if ('continuing' in prepared) {
          result = continuing;
          break;
        }
        const { scope, intent } = prepared;
        const { sessionId } = scope;
        const stillSelected = () =>
          !this.closed &&
          this.generation === scope.generation &&
          this.selection === scope.viewSelection &&
          this.historyEpoch === scope.historyEpoch &&
          this.selected === sessionId &&
          this.client.serverInfo?.storeId === scope.storeId &&
          this.client.serverInfo.subjectId === scope.subjectId &&
          !this.observationUnavailable &&
          !this.permissionUnavailable;
        if (
          stillSelected() &&
          !this.controller.snapshot &&
          (this.executionRefreshing || this.refreshing || this.refreshRequested)
        )
          await nativeReadDeadline(this.finishQueueSelectionRefresh(stillSelected), 2500);
        if (!stillSelected()) throw new ClientError('input_queue_observation_unavailable');
        const snapshot = this.writableScope(sessionId);
        if (
          snapshot.view.storeId !== scope.storeId ||
          snapshot.view.session.workspaceId !== scope.workspaceId ||
          snapshot.view.session.deletedAt !== null
        )
          throw new ClientError('input_queue_observation_unavailable');
        const journal = this.requireCaller();
        await journal.prepare(sessionId, intent, undefined, async () => {
          if (!stillSelected()) throw new ClientError('input_queue_observation_unavailable');
        });
        this.changed();
        try {
          await journal.submit(intent.commandId);
        } catch (error) {
          if (
            error instanceof ClientError &&
            error.code === 'input_queue_steer_compression_active'
          ) {
            result = deferred;
            break;
          }
          if (
            error instanceof ClientError &&
            ['input_target_stopped', 'input_already_consumed'].includes(error.code) &&
            journal.record(intent.commandId)?.phase === 'rejected' &&
            stillSelected() &&
            (await this.inputQueue.continuingFollowUp(scope, intent).catch(() => false))
          ) {
            result = continuing;
            break;
          }
          /* Durable original lookup only. */
        } finally {
          this.changed();
        }
        const row = journal.record(intent.commandId)!;
        result = this.callerMetadata(row);
        break;
      }
      case 'input.queue.lookup':
        result = await this.inputQueue.lookup(request.commandId);
        break;
      case 'input.queue.ack':
        this.inputQueue.ack(request.commandId);
        result = null;
        break;
      case 'input.images.begin':
        this.images.begin(request);
        result = null;
        break;
      case 'outputs.library': {
        const { storeId, search, category, before } = request;
        if (this.observationUnavailable || this.client.serverInfo?.storeId !== storeId)
          throw new ClientError('output_library_unavailable');
        const revision = this.outputLibraryRevision;
        const thumbnails = this.outputLibraryThumbnails.beginPage(
          JSON.stringify([storeId, search, category]),
          before,
        );
        const page = await this.client.listOutputLibrary({ storeId, search, category, before });
        this.assertGeneration(generation);
        if (this.observationUnavailable || this.client.serverInfo?.storeId !== page.storeId)
          throw new ClientError('output_library_unavailable');
        if (revision === this.outputLibraryRevision)
          this.outputLibraryThumbnails.remember(thumbnails, page);
        result = { kind: 'outputs.library', page };
        break;
      }
      case 'outputs.library.thumbnail': {
        const src = await this.outputLibraryThumbnails.read(this.client, request.target, () => {
          this.assertGeneration(generation);
          if (
            this.observationUnavailable ||
            this.client.serverInfo?.storeId !== request.target.storeId
          )
            throw new ClientError('output_library_unavailable');
        });
        result = src ? { kind: 'outputs.library.thumbnail', src } : null;
        break;
      }
      case 'outputs.sources':
        result = await this.outputSources.read(generation, request.scope);
        if (this.outputDisplayVersions.sources(request.scope.sessionId, result.sources))
          this.changed();
        break;
      case 'outputs.retry': {
        await this.outputSources.retry(generation, {
          scope: request.scope,
          collectionId: request.collectionId,
          expectedRevision: request.expectedRevision,
        });
        result = null;
        break;
      }
      case 'outputs.query': {
        const page = await this.outputSources.query(generation, {
          scope: request.scope,
          runId: request.runId,
          beforeKey: request.beforeKey,
          collectionBeforeKey: request.collectionBeforeKey,
          limit: request.limit,
        });
        result = { kind: 'outputs.page', page };
        break;
      }
      case 'outputs.pdf.page': {
        await this.admitOutputTarget(generation, request.target);
        const check = this.outputTargetCheck(generation, request.target);
        check();
        const page = await this.client.renderOutputPdfPage(request.target, {
          page: request.page,
        });
        check();
        result = { kind: 'outputs.pdf.page', pdf: page };
        break;
      }
      case 'outputs.info': {
        const resolved = await this.admitOutputTarget(generation, request.target);
        result = { kind: 'outputs.info', file: resolved.summary };
        break;
      }
      case 'outputs.office.preview':
      case 'outputs.office.save':
      case 'outputs.preview.interaction':
      case 'outputs.preview.control':
      case 'outputs.save':
      case 'outputs.library.save':
      case 'outputs.library.remove':
      case 'outputs.reveal':
      case 'outputs.openInApp':
      case 'outputs.openWith':
      case 'outputs.openApplications':
      case 'localPreview.open':
      case 'localPreview.release':
      case 'localPreview.check':
      case 'localPreview.openApplications':
      case 'localPreview.action':
      case 'localPreview.interaction':
      case 'localPreview.request.result':
      case 'localPreview.submit':
      case 'outputs.preview.open':
      case 'outputs.preview.frame.ready':
      case 'outputs.preview.close':
      case 'outputs.preview.request.result':
      case 'outputs.preview.bounds':
        throw new ClientError('native_host_operation_unavailable');
      case 'input.files.fromOutput': {
        const originalSelection = this.selection;
        if (this.pendingInlineOfficeFiles.has(request.id))
          throw new ClientError('native_file_invalid');
        const preparation = { released: false };
        this.pendingInlineOfficeFiles.set(request.id, preparation);
        try {
          const resolved = await this.admitOutputTarget(generation, request.target);
          if (this.selection !== originalSelection)
            throw new ClientError('output_scope_unavailable');
          await this.prepareOfficeDraft(
            {
              id: request.id,
              name: resolved.summary.name,
              target: request.target,
              context: request.context,
            },
            generation,
          );
          try {
            this.checkOutputScope(generation, request.target);
            if (this.selection !== originalSelection)
              throw new ClientError('output_scope_unavailable');
            if (preparation.released) throw new ClientError('native_file_missing');
          } catch (error) {
            this.inputFiles.release(request.id);
            this.inlineOfficeFiles.delete(request.id);
            throw error;
          }
          if (this.inlineOfficeFiles.size >= 128)
            this.inlineOfficeFiles.delete(this.inlineOfficeFiles.keys().next().value!);
          this.inlineOfficeFiles.set(request.id, {
            generation,
            file: structuredClone({
              id: request.id,
              name: resolved.summary.name,
              ownerRunId: resolved.summary.ownerRunId,
              target: request.target,
              ...(request.context ? { context: request.context } : {}),
            }),
          });
          result = null;
        } finally {
          this.pendingInlineOfficeFiles.delete(request.id);
          if (preparation.released) {
            this.inputFiles.release(request.id);
            this.inlineOfficeFiles.delete(request.id);
          }
        }
        break;
      }
      case 'input.attachments.move': {
        const target = await this.attachmentScope(
          generation,
          request.sessionId,
          request.workspaceId,
        );
        const source = await this.attachmentScope(
          generation,
          'new-conversation',
          request.workspaceId,
        );
        this.assertGeneration(generation);
        result = this.requireAttachments().move(
          source,
          request.revision,
          target,
          request.targetRevision,
          request.worktreeCommandId,
        );
        break;
      }
      case 'input.attachments.read':
      case 'input.attachments.write':
      case 'input.attachments.preview': {
        const scope = await this.attachmentScope(
          generation,
          request.sessionId,
          request.workspaceId,
        );
        const data = this.requireAttachments();
        if (request.method === 'input.attachments.write') {
          const entries: StoredPendingAttachment[] = request.attachments.map((item) => {
            if (item.kind === 'reference') {
              if (!this.localFileReferences) throw new ClientError('attachment_scope_unavailable');
              return { ...item, state: item.state ?? 'ready' };
            }
            if (item.state === 'error') return { ...item, state: 'error' };
            try {
              const prepared =
                item.kind === 'image'
                  ? this.images.snapshot(item.id)
                  : this.inputFiles.snapshot(item.id);
              if (prepared.name !== item.name) throw new ClientError('attachment_metadata_invalid');
              return prepared;
            } catch (error) {
              if (
                !(error instanceof ClientError) ||
                !['native_image_missing', 'native_file_missing'].includes(error.code)
              )
                throw error;
              const previous = data
                .read(scope, false)
                .attachments.find(
                  (saved) =>
                    saved.id === item.id &&
                    saved.kind === item.kind &&
                    saved.name === item.name &&
                    saved.state === 'ready',
                );
              if (!previous) throw error;
              return { ...previous, chunks: data.readBytes(scope, item.id) };
            }
          });
          result = data.save(scope, request.revision, entries);
          break;
        }
        const saved = data.read(scope, request.method !== 'input.attachments.preview');
        if (request.method === 'input.attachments.preview') {
          const item = saved.attachments.find(
            (item) => item.id === request.id && item.kind === 'image' && item.state === 'ready',
          );
          if (!item) throw new ClientError('attachment_bytes_unavailable');
          const prepared = this.images.snapshot(item.id);
          if (prepared.hash !== item.hash || prepared.size !== item.size)
            throw new ClientError('attachment_bytes_unavailable');
          const bytes = this.images.preview(item.id, request.offset);
          result = {
            kind: 'input.image.chunk',
            readId: item.id,
            offset: request.offset,
            nextOffset: request.offset + bytes.length,
            data: bytes.toString('base64'),
            done: request.offset + bytes.length === item.size,
          };
          break;
        }
        const restored: { id: string; kind: 'image' | 'file' }[] = [];
        try {
          result = {
            ...saved,
            attachments: saved.attachments.map((item) => {
              if (item.state !== 'ready' || item.kind === 'reference') return item;
              const owner = item.kind === 'image' ? this.images : this.inputFiles;
              let existing = false;
              try {
                owner.snapshot(item.id);
                existing = true;
              } catch {}
              try {
                owner.restore(
                  {
                    id: item.id,
                    name: item.name,
                    size: item.size!,
                    hash: item.hash!,
                    mediaType: item.mediaType!,
                  },
                  data.readBytes(scope, item.id),
                );
                if (!existing) restored.push({ id: item.id, kind: item.kind });
                return item;
              } catch (error) {
                // Owner capacity/identity failures are transient preparation failures,
                // never evidence that the durable original bytes are damaged.
                if (error instanceof ClientError) throw error;
                return { ...item, state: 'error' as const, error: 'attachment_bytes_unavailable' };
              }
            }),
          };
        } catch (error) {
          for (const item of restored)
            (item.kind === 'image' ? this.images : this.inputFiles).release(item.id);
          throw error;
        }
        break;
      }
      case 'input.files.begin':
        this.inputFiles.begin(request);
        result = null;
        break;
      case 'input.files.append':
        this.inputFiles.append(request.id, request.offset, request.data);
        result = null;
        break;
      case 'input.files.finish':
        this.inputFiles.finish(request.id);
        result = null;
        break;
      case 'input.files.release':
        if (this.pendingInlineOfficeFiles.has(request.id))
          this.pendingInlineOfficeFiles.get(request.id)!.released = true;
        this.inlineOfficeFiles.delete(request.id);
        this.inputFiles.release(request.id);
        result = null;
        break;
      case 'input.images.append':
        this.images.append(request.id, request.offset, request.data);
        result = null;
        break;
      case 'input.images.finish':
        this.images.finish(request.id);
        result = null;
        break;
      case 'input.images.release':
        this.images.release(request.id);
        result = null;
        break;
      case 'input.image.open':
        result = await this.imageReads.open(request);
        break;
      case 'input.image.read':
        result = this.imageReads.read(request.readId, request.offset);
        break;
      case 'input.image.close':
        this.imageReads.close(request.readId);
        result = null;
        break;
      case 'scheduled.list':
      case 'scheduled.save':
      case 'scheduled.toggle':
      case 'scheduled.delete':
      case 'scheduled.runNow': {
        const tasks = this.scheduledTasks;
        if (!tasks) throw new ClientError('scheduled_tasks_unavailable');
        if (request.method === 'scheduled.save')
          await this.serializeSettingsMutation(async () => {
            this.assertGeneration(generation);
            this.providers.assertSchedulingAllowed();
            return tasks.save(request.input, request.operation);
          });
        else if (request.method === 'scheduled.toggle')
          await this.serializeSettingsMutation(async () => {
            this.assertGeneration(generation);
            if (request.enabled) this.providers.assertSchedulingAllowed();
            return tasks.toggle(request.id, request.enabled);
          });
        else if (request.method === 'scheduled.delete')
          await this.serializeSettingsMutation(async () => {
            this.assertGeneration(generation);
            return tasks.delete(request.id);
          });
        else if (request.method === 'scheduled.runNow') await tasks.runNow(request.id);
        result = tasks.list();
        break;
      }
      case 'extensions.open':
        result = await this.extensions.open(request);
        break;
      case 'planning.progress': {
        const scope = this.messagePreviewScope(generation, request);
        const subjectId = this.client.serverInfo?.subjectId;
        const views = await this.client
          .queryExtension(scope.sessionId, 'builtin.planning', 'planning.progress.display', {
            runId: request.runId,
            history: request.history,
          })
          .catch((error: unknown) => {
            if (
              error instanceof ClientError &&
              ['permission_denied', 'session_not_found'].includes(error.code)
            )
              return undefined;
            throw error;
          });
        const current = this.messagePreviewScope(generation, request);
        if (
          current.storeId !== scope.storeId ||
          current.sessionId !== scope.sessionId ||
          this.client.serverInfo?.subjectId !== subjectId
        )
          throw new ClientError('native_selection_changed');
        result = views
          ? nativePlanProgress(views, { ...scope, runId: request.runId, history: request.history })
          : { kind: 'planning.progress', ...scope, runId: request.runId, plans: [] };
        break;
      }
      case 'extensions.query':
        result = await this.extensions.query(request);
        break;
      case 'extensions.read':
        result = this.extensions.read(request);
        break;
      case 'extensions.close':
        this.extensions.close(request.readId);
        result = null;
        break;
      case 'extensions.release':
        this.extensions.release();
        result = null;
        break;
      case 'extensions.invoke':
        result = await this.extensions.invoke(request);
        this.changed();
        break;
      case 'extensions.lookup':
        result = await this.extensions.lookup(request.commandId);
        this.changed();
        break;
      case 'interactionHistory.open':
        result = await this.interactionHistory.open(request);
        break;
      case 'interactionHistory.next':
        result = await this.interactionHistory.next(request.readId);
        break;
      case 'interactionHistory.close':
        this.interactionHistory.close(request.readId);
        result = null;
        break;
      case 'interactionHistory.attachment.open':
        result = await this.interactionHistory.attachments.open(request);
        break;
      case 'interactionHistory.attachment.read':
        result = this.interactionHistory.attachments.read(request);
        break;
      case 'interactionHistory.attachment.close':
        this.interactionHistory.attachments.close(request.readId);
        result = null;
        break;
      case 'toolMessages.list':
        result = await this.toolMessages.list(request);
        break;
      case 'toolMessages.runs':
        result = await this.toolMessages.runs(request);
        break;
      case 'toolMessages.contextUsage': {
        const observation = this.executionObservation;
        const active =
          request.activeExecutionId &&
          observation?.phase !== 'unavailable' &&
          observation?.generation === this.generation &&
          observation.sessionId === this.selected &&
          observation.storeId === this.client.serverInfo?.storeId &&
          observation.viewSelection === this.selection &&
          observation.historyEpoch === this.historyEpoch
            ? activeContextModel(observation)
            : undefined;
        result = await this.toolMessages.contextUsage(request, active);
        break;
      }
      case 'toolMessages.usage':
        result = await this.toolMessages.usage(request);
        break;
      case 'toolMessages.close':
        this.toolMessages.close(request.readId);
        result = null;
        break;
      case 'workspaceChanges.list':
        result = await this.workspaceChanges.list(request);
        break;
      case 'workspaceChanges.worktrees': {
        const view = this.messageReadSnapshot()?.view;
        if (!view || request.viewSelection !== this.selection)
          throw Error('workspace_changes_stale');
        const related = await this.worktreeChanges({
          generation,
          viewSelection: request.viewSelection,
          storeId: view.storeId,
          sessionId: view.session.id,
          workspaceId: view.session.workspaceId,
        });
        const root = (root: StartupWorktreeChanges['source']): NativeWorkspaceChangeRoot => ({
          state: root.state,
          executionRootUri: root.rootUri,
          executionRootRevision: root.revision,
        });
        result = {
          kind: 'workspaceChanges.worktrees',
          ...(related && {
            pair: {
              current: related.current,
              source: root(related.source),
              worktree: root(related.worktree),
            },
          }),
        };
        break;
      }
      case 'workspaceChanges.lineStats':
        result = await this.workspaceChanges.lineStats(generation, request.readId, request.side);
        break;
      case 'workspaceChanges.detail':
        result = await this.workspaceChanges.detail(
          generation,
          request.readId,
          request.changeId,
          request.listReadId,
          request.side,
        );
        break;
      case 'workspaceChanges.close':
        this.workspaceChanges.closeRead(generation, request.readId, request.side);
        result = null;
        break;
      case 'fileChanges.list':
        result = await this.fileChanges.list(request);
        break;
      case 'fileTargets.list':
        result = await this.fileChanges.list(request, true);
        break;
      case 'fileChanges.detail':
        result = await this.fileChanges.detail(
          request.changeId,
          request.readId,
          request.offset,
          request.view,
        );
        break;
      case 'fileChanges.close':
        this.fileChanges.close(request.readId);
        result = null;
        break;
      case 'fileChanges.open':
      case 'messageFile.open':
      case 'input.file.preview':
        throw new ClientError('native_host_operation_unavailable');
      case 'background.open':
        result = await background.open(request.readId);
        break;
      case 'background.next':
        result = background.next(request.readId);
        break;
      case 'background.close':
        background.close(request.readId);
        result = null;
        break;
      case 'background.stop':
        result = await background.stop(
          request.observationId,
          request.executionId,
          request.commandId,
          background === this.environment ? this.environmentStopAuthorization() : undefined,
        );
        this.changed();
        break;
      case 'background.output.open':
        result = await background.outputOpen(request);
        break;
      case 'background.shellCommand':
        result = await background.shellCommand(request);
        break;
      case 'background.shellCommand.close':
        background.closeShellCommand(request.readId);
        result = null;
        break;
      case 'background.output.next':
        result = await background.outputNext(request.readId);
        break;
      case 'background.output.close':
        background.outputClose(request.readId);
        result = null;
        break;
      case 'background.child.open':
        result = await background.childOpen(request);
        break;
      case 'background.child.read':
        result = background.childRead(request);
        break;
      case 'background.child.close':
        background.childClose(request.readId);
        result = null;
        break;
      case 'background.child.file':
        result = await background.childFile(
          request.changeId,
          request.readId,
          request.offset,
          request.view,
        );
        break;
      case 'background.child.file.close':
        background.childFileClose(request.readId);
        result = null;
        break;
      case 'background.child.text':
        result = await background.childText(request.handle, request.offset);
        break;
      case 'background.child.model.open':
        result = await background.childModelOpen(request.handle, request.readId);
        break;
      case 'background.child.model.read':
        result = background.childModelRead(request);
        break;
      case 'background.child.model.close':
        background.childModelClose(request.readId);
        result = null;
        break;
      case 'background.child.image.open':
        result = await background.childImageOpen(request.handle, request.readId, request.index);
        break;
      case 'background.child.image.read':
        result = background.childImageRead(request.readId, request.offset);
        break;
      case 'background.child.image.close':
        background.childImageClose(request.readId);
        result = null;
        break;
      case 'jobOutput.open':
        result = await this.jobOutput.open(request);
        break;
      case 'jobOutput.next':
        result = await this.jobOutput.next(request.readId);
        break;
      case 'jobOutput.close':
        this.jobOutput.close(request.readId);
        result = null;
        break;
      case 'settings.plugins.mcp.read':
      case 'settings.plugins.mcp.submit':
      case 'settings.plugins.mcp.lookup':
      case 'settings.plugins.mcp.credential':
      case 'settings.plugins.mcp.packageConfiguration':
      case 'settings.plugins.mcp.python':
        if (!this.agentPlugins) throw new ClientError('native_host_operation_unavailable');
        result = await this.agentPlugins.invokeMcp(request, this.mcp);
        if (
          request.method === 'settings.plugins.mcp.submit' ||
          request.method === 'settings.plugins.mcp.credential' ||
          request.method === 'settings.plugins.mcp.packageConfiguration' ||
          request.method === 'settings.plugins.mcp.python'
        )
          this.invalidatePromptReferences();
        return result;
      case 'settings.plugins.list':
      case 'settings.plugins.registration':
      case 'settings.plugins.marketplace.list':
      case 'settings.plugins.marketplace.describe':
      case 'settings.plugins.marketplace.refresh':
      case 'settings.plugins.marketplace.add':
      case 'settings.plugins.marketplace.remove':
      case 'settings.plugins.marketplace.setSourceEnabled':
      case 'settings.plugins.marketplace.registration':
      case 'settings.plugins.marketplace.inspect':
      case 'settings.plugins.setEnabled':
      case 'settings.plugins.setComponentEnabled':
      case 'settings.plugins.rollback':
      case 'settings.plugins.close':
      case 'settings.plugins.inspect':
      case 'settings.plugins.install':
      case 'settings.plugins.checkUpdate':
      case 'settings.plugins.update':
      case 'settings.plugins.remove':
      case 'settings.plugins.skill.register':
        if (!this.agentPlugins) throw new ClientError('native_host_operation_unavailable');
        if (request.method === 'settings.plugins.close') {
          await this.agentPlugins.invoke(request);
          this.mcp.release();
          return null;
        }
        result = await this.agentPlugins
          .invoke(
            request,
            'progressId' in request && request.progressId
              ? (progress) => {
                  if (!this.closed)
                    this.emit({
                      kind: 'settings.plugins.progress',
                      generation: request.generation,
                      expectedStoreId: request.expectedStoreId,
                      workspaceId: request.workspaceId,
                      progressId: request.progressId!,
                      progress,
                    });
                }
              : undefined,
          )
          .catch((error: unknown) => {
            if (request.method === 'settings.plugins.remove') this.invalidatePromptReferences();
            throw error;
          });
        if (
          request.method === 'settings.plugins.install' ||
          request.method === 'settings.plugins.update' ||
          request.method === 'settings.plugins.remove' ||
          request.method === 'settings.plugins.setEnabled' ||
          request.method === 'settings.plugins.setComponentEnabled' ||
          request.method === 'settings.plugins.rollback' ||
          request.method === 'settings.plugins.skill.register'
        )
          this.invalidatePromptReferences();
        return result;
      case 'settings.skills.setEnabled': {
        const setEnabled = this.setUserSkillEnabled;
        if (!setEnabled) throw new ClientError('native_host_operation_unavailable');
        return this.serializeSettingsMutation(async () => {
          if (this.closed || this.generation !== request.generation)
            throw new ClientError('native_generation_changed');
          if (this.client.serverInfo?.storeId !== request.expectedStoreId)
            throw new ClientError('store_identity_mismatch');
          await setEnabled({
            expectedStoreId: request.expectedStoreId,
            skillId: request.skillId,
            revision: request.revision,
            enabled: request.enabled,
          });
          this.invalidatePromptReferences();
          return null;
        });
      }
      case 'settings.skills.open':
        result = await this.skills.open(request);
        break;
      case 'settings.skills.document':
        result = await this.skills.document(request);
        break;
      case 'settings.skills.document.close':
        this.skills.closeDocument(request.readId);
        result = null;
        break;
      case 'settings.skills.next':
        result = await this.skills.next(request.readId);
        break;
      case 'settings.skills.close':
        this.skills.close(request.readId);
        result = null;
        break;
      case 'settings.skills.search': {
        if (!this.skillMarketplace) throw new ClientError('skill_marketplace_unavailable');
        this.skillSearch?.abort();
        const search = new AbortController();
        this.skillSearch = search;
        try {
          const results = await this.skillMarketplace.search(request.query, search.signal);
          if (search.signal.aborted) throw new ClientError('skill_marketplace_unavailable');
          result = { kind: 'settings.skills.search', results };
        } finally {
          if (this.skillSearch === search) this.skillSearch = undefined;
        }
        break;
      }
      case 'settings.skills.install':
      case 'settings.skills.uninstall': {
        if (!this.skillMarketplace) throw new ClientError('skill_marketplace_unavailable');
        const installing = request.method === 'settings.skills.install';
        if (this.skillMutation)
          throw new ClientError(
            installing ? 'skill_marketplace_install_busy' : 'skill_marketplace_mutation_busy',
          );
        const abort = new AbortController();
        const promise = installing
          ? this.skillMarketplace.install(request.selection, abort.signal).then((result) => ({
              kind: 'settings.skills.install' as const,
              result,
            }))
          : this.skillMarketplace.uninstall(request.selection).then((result) => ({
              kind: 'settings.skills.uninstall' as const,
              result,
            }));
        this.skillMutation = { abort, promise };
        try {
          result = await promise;
          this.invalidatePromptReferences();
        } finally {
          this.skillMutation = undefined;
        }
        break;
      }
      case 'settings.userMcp.read':
        return this.userMcp.read();
      case 'settings.userMcp.close':
        this.userMcp.release();
        return this.state();
      case 'settings.userMcp.submit':
        return this.userMcp.submit(request.observationId, request.operation);
      case 'settings.userMcp.lookup':
        return this.userMcp.lookup(request.commandId);
      case 'settings.userMcp.cancel':
        return this.userMcp.cancel(request.commandId);
      case 'settings.userMcp.clear':
        this.userMcp.clear(request.commandId);
        return this.state();
      case 'settings.userMcp.tools':
        return this.userMcp.tools(
          request.observationId,
          request.serverId,
          request.connectionGeneration,
          request.afterIndex,
        );
      case 'settings.workspaceMcp.read':
        return this.mcp.workspaceDirectory(request);
      case 'settings.mcp.read':
        result = await this.mcp.read();
        break;
      case 'settings.mcp.close':
        this.mcp.release();
        result = null;
        break;
      case 'settings.mcp.sources':
        result = await this.mcp.sources(request.observationId, request.afterId);
        break;
      case 'settings.mcp.snapshots':
        result = await this.mcp.snapshots(request.observationId, request.afterKey);
        break;
      case 'settings.mcp.auth':
        result = await this.mcp.auth(request.observationId, request.serverId);
        break;
      case 'settings.mcp.removePreview':
        result = await this.mcp.removePreview(
          request.observationId,
          request.serverId,
          request.scope,
        );
        break;
      case 'settings.mcp.submit':
        result = await this.mcp.submit(request.observationId, request.operation);
        break;
      case 'settings.mcp.lookup':
        result = await this.mcp.lookup(request.commandId);
        break;
      case 'settings.mcp.cancel':
        result = await this.mcp.cancel(request.commandId);
        break;
      case 'settings.mcp.clear':
        this.mcp.clear(request.commandId);
        result = null;
        break;
      case 'settings.mcp.tools':
        result = await this.mcp.tools(request.observationId, request.recordKey, request.startIndex);
        break;
      case 'settings.mcp.descriptor':
        result = await this.mcp.descriptor(
          request.observationId,
          request.recordKey,
          request.index,
          request.readId,
        );
        break;
      case 'settings.mcp.descriptor.read':
        result = this.mcp.descriptorRead(request.readId, request.offset, request.limit);
        break;
      case 'settings.mcp.descriptor.close':
        this.mcp.descriptorClose(request.readId);
        result = null;
        break;
      case 'interactions.next': {
        this.selectScope(this.selected ?? '');
        await this.controller.nextInteractionPage(request.viewGeneration, request.afterId);
        result = this.state();
        break;
      }
      case 'interactions.close':
        this.controller.cancelInteractionRead(request.viewGeneration);
        result = null;
        break;
      case 'fileRecovery.list':
        result = await this.fileRecovery.list(request.readId, request.afterKey);
        break;
      case 'fileRecovery.detail':
        result = await this.fileRecovery.detail(
          request.pointId,
          request.readId,
          request.inputRevision,
        );
        break;
      case 'fileRecovery.status':
        result = await this.fileRecovery.status(request.pointId, request.restoreId, request.readId);
        break;
      case 'fileRecovery.begin':
        result = await this.fileRecovery.begin(
          request.observationId,
          request.scope,
          request.title,
          request.inputRevision,
        );
        break;
      case 'fileRecovery.continue':
        result = await this.fileRecovery.continue(request.intentId);
        break;
      case 'fileRecovery.lookup':
        result = await this.fileRecovery.lookup(request.intentId, request.readId);
        break;
      case 'fileRecovery.listSaved':
        result = await this.fileRecovery.saved();
        break;
      case 'fileRecovery.close':
        this.fileRecovery.close(request.readId);
        result = null;
        break;
      case 'session.observe':
        result = await this.sessions.observe(request.sessionId);
        break;
      case 'messageEdit.cancel':
        this.messageEdit.cancel(request);
        result = null;
        break;
      case 'messageEdit.lookup': {
        result = await this.messageEdit.lookup(request);
        if (result.phase === 'applied') this.refreshAcceptedEdit(request.sessionId);
        break;
      }
      case 'messageEdit.send': {
        const { view } = this.writableScope(request.sessionId);
        const selection = this.selection;
        const message = this.observedMessages.get(request.messageId);
        if (
          !editableUserMessage(message) ||
          message.sessionId !== view.session.id ||
          view.session.parentSessionId !== null
        )
          throw new ClientError('message_edit_source_changed');
        const verify = () => {
          this.assertGeneration(generation);
          const current = this.messageReadSnapshot()?.view;
          const observed = this.observedMessages.get(message.id);
          if (
            selection !== this.selection ||
            this.selected !== request.sessionId ||
            this.wasSelectionDeleted(request.sessionId) ||
            this.client.serverInfo?.storeId !== view.storeId ||
            (current && current.session.contextSelectionId !== view.session.contextSelectionId) ||
            (observed && observed.seq !== message.seq)
          )
            throw new ClientError('message_edit_source_changed');
          const observedView = current ?? view;
          if (nativeHasUnsettledWork(observedView.runs, observedView.executions))
            throw new ClientError('context_execution_unsettled');
        };
        result = await this.messageEdit.send(request, message, view, verify);
        if (result.phase === 'applied') this.refreshAcceptedEdit(request.sessionId);
        break;
      }
      case 'session.directory.observe':
        result = await this.sessions.observe(request.sessionId, 'directory');
        break;
      case 'session.directory.copyMarkdown':
        throw new ClientError('native_host_operation_unavailable');
      case 'session.message.fork': {
        const snapshot = this.messageReadSnapshot();
        const message = this.observedMessages.get(request.messageId);
        const source = forkReplySource(message);
        if (
          this.observationUnavailable ||
          this.permissionUnavailable ||
          request.viewSelection !== this.selection ||
          request.historyEpoch !== this.historyEpoch ||
          request.sessionId !== this.selected ||
          snapshot?.sessionId !== request.sessionId ||
          snapshot.view.session.parentSessionId !== null ||
          !source ||
          message?.sessionId !== request.sessionId
        )
          throw new ClientError('session_observation_changed');
        let model = request.modelSelection;
        if (!model) {
          const modelId = this.privateData?.modelRoute(snapshot.view.storeId, request.sessionId);
          const reasoningEffort = previousSessionEffort(snapshot.view, modelId);
          model = modelId
            ? { modelId, ...(reasoningEffort === undefined ? {} : { reasoningEffort }) }
            : snapshot.view.forkModel;
        }
        const submission = await this.sessions.forkFromMessage(
          snapshot.view.session,
          { messageId: message.id, seq: message.seq },
          source,
          model,
        );
        result = { kind: 'session.message.fork.result', submission };
        break;
      }
      case 'session.directory.submit': {
        const mutation = request.mutation;
        const submission = await this.sessions.submitDirectory(
          request.observationId,
          mutation.kind,
          mutation.kind === 'rename' ? mutation.title : undefined,
        );
        this.assertGeneration(generation);
        this.acceptDirectorySessionMutation(submission);
        result = { kind: 'session.directory.result', submission };
        break;
      }
      case 'session.fork':
      case 'session.rename':
      case 'session.delete':
        if (this.permissionUnavailable || this.controller.snapshot?.sessionId !== this.selected)
          throw new ClientError('session_view_unavailable');
        result = await this.sessions.submit(
          request.observationId,
          request.method === 'session.fork'
            ? 'fork'
            : request.method === 'session.rename'
              ? 'rename'
              : 'delete',
          'title' in request ? request.title : undefined,
        );
        break;
      case 'lookupSessionMutation': {
        result = await this.sessions.lookup(request.commandId);
        this.assertGeneration(generation);
        const submission = this.sessions.directorySubmission(request.commandId);
        if (submission) {
          this.acceptDirectorySessionMutation(submission);
          result = { kind: 'session.directory.result', submission };
        } else {
          const fork = this.sessions.messageSubmission(request.commandId);
          if (fork) result = { kind: 'session.message.fork.result', submission: fork };
        }
        break;
      }
      case 'recovery.prepare':
        result = await this.recovery.prepare(request.kind, request.targetId, request.readId);
        break;
      case 'recovery.submit':
        result = await this.recovery.submit(
          request.observationId,
          request.confirm,
          request.modelSelection,
        );
        break;
      case 'recovery.lookup':
        result = await this.recovery.lookup(request.commandId, request.readId);
        break;
      case 'recovery.close':
        this.recovery.close(request.readId);
        result = null;
        break;
      case 'context.read':
        result = await this.context.read(request.sessionId, false, request.readId);
        break;
      case 'context.next':
        result = await this.context.read(request.sessionId, true, request.readId);
        break;
      case 'context.close':
        this.context.close(request.readId);
        result = null;
        break;
      case 'context.results.next':
        result = await this.context.nextResults(request.observationId);
        break;
      case 'context.rewind':
        if (this.permissionUnavailable || this.controller.snapshot?.sessionId !== this.selected)
          throw new ClientError('context_view_unavailable');
        result = await this.context.rewind(request.observationId, request.boundary);
        break;
      case 'context.include':
        if (this.permissionUnavailable || this.controller.snapshot?.sessionId !== this.selected)
          throw new ClientError('context_view_unavailable');
        result = await this.context.include(
          request.observationId,
          request.executionId,
          request.resultRevision,
          request.scope,
        );
        break;
      case 'lookupContext':
        result = await this.context.lookup(request.commandId);
        break;
      case 'context.compress':
      case 'context.resetCompression':
        if (this.permissionUnavailable) throw new ClientError('context_view_unavailable');
        result = await this.context.maintainCompression(
          request.observationId,
          request.method === 'context.compress' ? 'compress' : 'reset',
          'focus' in request ? request.focus : undefined,
          request.method === 'context.compress'
            ? { modelId: request.modelId, reasoningEffort: request.reasoningEffort }
            : undefined,
        );
        break;
      case 'context.compressCurrent': {
        const snapshot = this.controller.snapshot;
        if (
          this.permissionUnavailable ||
          !snapshot ||
          snapshot.sessionId !== request.sessionId ||
          request.sessionId !== this.selected ||
          request.viewSelection !== this.selection
        )
          throw new ClientError('context_view_unavailable');
        result = await this.context.compressCurrent(
          request.sessionId,
          request.viewSelection,
          snapshot.view.session.contextSelectionId,
          request.commandId,
          { modelId: request.modelId, reasoningEffort: request.reasoningEffort },
        );
        break;
      }
      case 'lookupCompression':
        result = await this.context.lookupCompression(request.commandId);
        break;
      case 'state':
        result = this.state();
        break;
      case 'settings.general.shell.read':
      case 'settings.general.shell.save':
        throw new ClientError('desktop_shell_settings_unavailable');
      case 'settings.general.fileApplications.read':
        throw new ClientError('file_applications_unavailable');
      case 'settings.general.worktree.read':
      case 'settings.general.worktree.pick':
      case 'settings.general.worktree.save':
        throw new ClientError('desktop_worktree_settings_unavailable');
      case 'settings.models.read':
        result = await this.configuration.read(request.afterCommandId);
        break;
      case 'input.models.read': {
        if (!this.selected) throw new ClientError('native_selection_changed');
        const sessionId = this.selected;
        const facts = await this.inputConfiguration.read();
        result = {
          ...facts,
          ...(this.privateData?.modelRoute(facts.storeId, sessionId)
            ? {
                selectedModelId: this.privateData.modelRoute(facts.storeId, sessionId),
              }
            : {}),
        };
        break;
      }
      case 'conversation.models.read':
        result = {
          ...(await this.preparationConfiguration.read()),
          canWrite: false,
        };
        break;
      case 'conversation.branch': {
        const branchSelection = ++this.pluginDraftSelection;
        const storeId = this.client.serverInfo?.storeId;
        const workspaceCheck = Promise.withResolvers<void>();
        this.pluginDraftWorkspaceId = undefined;
        this.pluginDraftWorkspaceCheck = workspaceCheck.promise;
        try {
          result = await this.conversation.branch(request.workspaceId, () => {
            if (
              branchSelection === this.pluginDraftSelection &&
              generation === this.generation &&
              storeId === this.client.serverInfo?.storeId
            )
              this.pluginDraftWorkspaceId = request.workspaceId;
            workspaceCheck.resolve();
          });
        } finally {
          workspaceCheck.resolve();
        }
        break;
      }
      case 'conversation.send':
        result = await this.conversation.send(request);
        break;
      case 'conversation.lookup':
        result = await this.conversation.lookup(request.commandId);
        break;
      case 'conversation.cancel':
        if (!this.conversation.worktrees)
          throw new ClientError('conversation_worktree_unavailable');
        result = this.conversation.worktrees.cancel(request.commandId, request.continueInWorkspace);
        break;
      case 'settings.providers.read':
        result = await this.providers.read();
        break;
      case 'settings.providers.discover':
        result = await this.providers.discover(
          request.observationId,
          request.readId,
          request.operation,
          request.secret,
        );
        break;
      case 'settings.providers.discover.cancel':
        this.providers.cancelDiscovery(request.readId);
        result = null;
        break;
      case 'settings.providers.remove.confirm':
        throw new ClientError('native_host_operation_unavailable');
      case 'settings.providers.save':
        result = await this.serializeSettingsMutation(async () => {
          this.assertGeneration(generation);
          return this.providers.submit(request.observationId, request.operation, request.secret);
        });
        break;
      case 'settings.providers.lookup':
        result = await this.providers.lookup(request.commandId);
        break;
      case 'settings.providers.close':
        this.providers.cancelRead();
        result = null;
        break;
      case 'settings.models.enabled':
      case 'settings.models.default':
        result = await this.configuration.submit(
          request.observationId,
          request.method === 'settings.models.default'
            ? { kind: 'default', modelId: request.modelId }
            : {
                kind: 'enabled',
                modelId: request.modelId,
                enabled: request.enabled,
              },
        );
        break;
      case 'settings.models.lookup':
        result = await this.configuration.lookup(request.commandId);
        break;
      case 'settings.models.close':
        this.configuration.release();
        result = null;
        break;
      case 'workspace.rename': {
        const { expectedStoreId, workspaceId, name } = request;
        if (
          !this.workspaceNamePreferences ||
          this.client.serverInfo?.storeId !== expectedStoreId ||
          this.directory?.storeId !== expectedStoreId ||
          !this.directory?.workspaces.some((workspace) => workspace.id === workspaceId) ||
          !isWorkspaceDisplayName(name)
        )
          throw new ClientError('workspace_name_unavailable');
        this.workspaceNamePreferences.remember(
          JSON.stringify([expectedStoreId, workspaceId]),
          name,
        );
        this.workspaceDisplayNames.set(workspaceId, name);
        result = this.directoryState()!;
        this.changed();
        break;
      }
      case 'workspace.removal.lookup':
        result = await this.workspaceRemoval.lookup(request.commandId);
        this.acceptWorkspaceRemoval(result);
        break;
      case 'workspace.remove':
      case 'workspace.pick':
      case 'workspace.openFolder':
        throw new ClientError('native_host_operation_required');
      case 'detach':
        this.detach();
        return null;
      case 'directory':
        await this.readDirectory();
        result = this.directoryState()!;
        break;
      case 'select': {
        const previous = this.activation;
        const retry = request.activationId !== undefined && previous?.id === request.activationId;
        if (
          request.activationId !== undefined &&
          previous &&
          (request.activationId < previous.id ||
            (retry &&
              (previous.sessionId !== request.sessionId ||
                previous.selection !== this.selection ||
                this.selected !== request.sessionId)))
        )
          throw new ClientError('native_selection_changed');
        const joining = request.sessionId === this.selected && this.resumingSelection();
        if (retry || joining) {
          if (!retry && request.activationId !== undefined)
            this.activation = {
              id: request.activationId,
              sessionId: request.sessionId,
              selection: this.selection,
            };
          const activation = this.activation;
          const selection = this.selection;
          // A lost IPC reply or failed read does not authorize replaying activation's POST.
          // A same-root request during reconnect joins the selection already being observed.
          const check = () => {
            this.assertGeneration(generation);
            if (
              this.activation !== activation ||
              this.selected !== request.sessionId ||
              this.selection !== selection
            )
              throw new ClientError('native_selection_changed');
          };
          check();
          let refreshed = false;
          while (this.refreshing) {
            await this.refreshing.catch(() => {});
            check();
            if (
              !this.permissionUnavailable &&
              this.controller.snapshot?.sessionId === request.sessionId
            ) {
              refreshed = true;
              break;
            }
          }
          if (!refreshed) {
            const reading = this.controller.refreshSession(request.sessionId);
            this.refreshing = reading;
            try {
              await reading;
            } finally {
              if (this.refreshing === reading) this.refreshing = undefined;
              if (this.refreshRequested && this.observer)
                this.scheduleRefresh(this.observer.signal);
            }
          }
          check();
          this.permissionUnavailable = false;
          await this.prepareWorkspaceBranch(generation, request.sessionId, this.selection);
          check();
          const snapshot = this.selectScope(request.sessionId);
          this.contextWorkspace = {
            sessionId: request.sessionId,
            selection: this.selection,
            workspaceId: snapshot.view.session.workspaceId,
          };
          result = this.state();
          break;
        }
        this.releaseReads(false, true);
        this.lastView = undefined;
        this.openingHistory = undefined;
        this.contextWorkspace = undefined;
        this.resetModelRetryHistory();
        this.selection++;
        this.selected = request.sessionId;
        this.activation =
          request.activationId === undefined
            ? undefined
            : {
                id: request.activationId,
                sessionId: request.sessionId,
                selection: this.selection,
              };
        const view = this.selection;
        let branchPreparation: Promise<void> | undefined;
        const reading = this.activateSelectedSession(request.sessionId)
          .then(() => {
            if (this.selected === request.sessionId && this.selection === view) {
              this.permissionUnavailable = false;
              const snapshot = this.controller.snapshot;
              if (snapshot?.sessionId === request.sessionId)
                this.contextWorkspace = {
                  sessionId: request.sessionId,
                  selection: view,
                  workspaceId: snapshot.view.session.workspaceId,
                };
              void this.conversation.worktrees?.readHistory(request.sessionId);
              // Keep the recent-history opening path responsive if Git is slow.
              branchPreparation = this.prepareWorkspaceBranch(
                generation,
                request.sessionId,
                view,
                snapshot && this.usesRecentHistory(snapshot.view) ? 250 : undefined,
              );
            }
          })
          .catch((error) => {
            if (this.selected === request.sessionId && this.selection === view)
              this.permissionUnavailable = true;
            throw error;
          });
        const complete = reading.finally(() => {
          if (this.refreshing === reading) this.refreshing = undefined;
          if (this.refreshRequested && this.observer) this.scheduleRefresh(this.observer.signal);
        });
        this.refreshing = reading;
        if (this.environmentChildScope()) this.changed();
        const opening = this.recentHistory?.opening;
        if (opening) {
          const first = await Promise.race([complete.then(() => undefined), opening.promise]);
          this.assertGeneration(generation);
          if (this.selected !== request.sessionId || view !== this.selection)
            throw new ClientError('native_selection_changed');
          if (first && this.openingSnapshot() === first) {
            const publishOpeningSettlement = () => {
              if (this.selected !== request.sessionId || this.selection !== view) return;
              this.openingHistory = undefined;
              this.changed();
            };
            void complete.then(publishOpeningSettlement, publishOpeningSettlement);
            result = this.state();
            break;
          }
        }
        await complete;
        const canPresent =
          this.client.serverInfo?.capabilities.includes('session_state') &&
          this.controller.snapshot?.sessionId === request.sessionId &&
          !this.permissionUnavailable &&
          !this.observationUnavailable;
        if (!canPresent) await this.drainRefresh(true);
        await branchPreparation;
        this.assertGeneration(generation);
        if (this.selected !== request.sessionId || view !== this.selection)
          throw new ClientError('native_selection_changed');
        const snapshot = this.selectScope(request.sessionId);
        this.contextWorkspace = {
          sessionId: request.sessionId,
          selection: view,
          workspaceId: snapshot.view.session.workspaceId,
        };
        result = this.state();
        break;
      }
      case 'createSession':
        result = await this.create({
          expectedStoreId: request.expectedStoreId,
          workspaceId: request.workspaceId,
          commandId: request.commandId,
          sessionId: request.sessionId,
          title: request.title,
        });
        break;
      case 'lookupCreation':
        result = await this.lookupCreation(request.commandId);
        break;
      case 'modelInputs.close':
        if (this.inputDirectory?.readId === request.readId) this.inputDirectory.abort.abort();
        result = null;
        break;
      case 'modelInputs.list': {
        const snapshot = this.selectScope(request.sessionId);
        if (snapshot.view.storeId !== request.expectedStoreId)
          throw new ClientError('store_identity_mismatch');
        const view = this.selection,
          abort = new AbortController();
        this.inputDirectory?.abort.abort();
        this.inputDirectory = { readId: request.readId, abort };
        try {
          result = await this.client.listModelInputs(request.sessionId, {
            expectedStoreId: request.expectedStoreId,
            ...(request.afterSeq === undefined ? {} : { afterSeq: request.afterSeq }),
            ...(request.upperSeq === undefined ? {} : { upperSeq: request.upperSeq }),
            limit: request.limit ?? 200,
            signal: abort.signal,
          });
          abort.signal.throwIfAborted();
          if (this.selection !== view || this.selected !== request.sessionId)
            throw new ClientError('native_selection_changed');
        } finally {
          if (this.inputDirectory?.abort === abort) this.inputDirectory = undefined;
        }
        break;
      }
      case 'modelInput.open':
        this.outputReads.release();
        result = await this.inputReads.open(request);
        break;
      case 'modelInput.read':
        result = this.inputReads.read(request);
        break;
      case 'modelInput.close':
        this.inputReads.close(request.readId);
        result = null;
        break;
      case 'modelOutput.open': {
        this.inputReads.release();
        const message = request.messageId
          ? this.observedMessages.get(request.messageId)
          : undefined;
        const inline =
          message?.role === 'assistant' &&
          !message.outputBody &&
          !message.compression &&
          !message.agentMessage &&
          !message.agentResult &&
          message.firstOutput === 'reasoning' &&
          message.sourceIds?.length === 1 &&
          message.sourceIds[0] === request.executionId;
        if (
          request.messageId &&
          (!message ||
            message.sessionId !== this.selected ||
            message.contentFormat === 'unsupported' ||
            (!inline && message.outputBody?.executionId !== request.executionId) ||
            message.outputBody?.readAvailability === 'unsupported')
        )
          throw new ClientError('model_output_message_unavailable');
        const origin = message?.originMessage;
        if (origin && origin.runId === null)
          throw new ClientError('model_output_identity_mismatch');
        const runId = origin?.runId ?? message?.runId;
        if (message && !runId) throw new ClientError('model_output_identity_mismatch');
        result = await this.outputReads.open(
          request,
          message
            ? {
                sessionId: origin?.sessionId ?? message.sessionId,
                ...(origin ? { originStoreId: origin.storeId } : {}),
                runId: runId!,
                body: message.outputBody,
                ...(inline
                  ? { inlineMessage: { status: message.status, content: message.content } }
                  : {}),
                ...(!origin && message.status === 'incomplete' && !message.toolCalls?.length
                  ? { livePreview: message.content }
                  : {}),
              }
            : undefined,
        );
        break;
      }
      case 'modelOutput.read':
        result = this.outputReads.read(request);
        break;
      case 'modelOutput.close':
        this.outputReads.close(request.readId);
        result = null;
        break;
      case 'input.references.search':
        return this.readPromptReferences(request);
      case 'input.references.resolve':
        return this.readDraftReferences(request);
      case 'messages.close':
        if (this.messageRead?.readId === request.readId) {
          this.messageRead.abort.abort();
          this.messageRead = undefined;
        }
        result = null;
        break;
      case 'execution.result': {
        const snapshot = this.controller.snapshot;
        const verify = () => {
          this.assertGeneration(request.generation);
          const current = this.controller.snapshot;
          const message = request.planMessageId
            ? this.observedMessages.get(request.planMessageId)
            : undefined;
          const observed = request.planMessageId
            ? message?.role === 'tool' &&
              message.status === 'complete' &&
              !message.originMessage &&
              message.contentFormat !== 'unsupported' &&
              message.sessionId === snapshot?.sessionId &&
              !!message.runId &&
              message.sourceIds?.length === 1 &&
              message.sourceIds[0] === request.executionId
            : current?.view.executions.some(
                (execution) =>
                  execution.id === request.executionId &&
                  execution.resultRevision === request.resultRevision,
              );
          if (
            !snapshot ||
            !current ||
            current.view.storeId !== snapshot.view.storeId ||
            this.selected !== snapshot.sessionId ||
            current.sessionId !== snapshot.sessionId ||
            this.observationUnavailable ||
            this.permissionUnavailable ||
            this.selection !== request.viewSelection ||
            this.historyEpoch !== request.historyEpoch ||
            !observed
          )
            throw new ClientError('native_selection_changed');
          return message;
        };
        const message = verify();
        const execution = await this.client.getExecution(request.executionId, {
          signal: AbortSignal.timeout(8_000),
        });
        verify();
        if (
          execution.id !== request.executionId ||
          execution.sessionId !== snapshot!.sessionId ||
          execution.resultRevision !== request.resultRevision
        )
          throw new ClientError('native_selection_changed');
        if (request.planMessageId) {
          const input = execution.toolInput;
          if (
            execution.originStoreId !== snapshot!.view.storeId ||
            execution.runId !== message?.runId ||
            !nativePlanWriteFile(execution) ||
            !input ||
            typeof input !== 'object' ||
            Array.isArray(input) ||
            typeof input.body !== 'string'
          )
            throw new ClientError('native_selection_changed');
          result = { kind: 'execution.result', result: null, planBody: input.body };
        } else result = { kind: 'execution.result', result: execution.result };
        break;
      }
      case 'messages.text': {
        const snapshot = this.controller.snapshot;
        const message = this.observedMessages.get(request.messageId);
        const body = message?.deferredText;
        const verify = () => {
          this.assertGeneration(request.generation);
          if (
            !snapshot ||
            !message ||
            !body ||
            this.observationUnavailable ||
            this.permissionUnavailable ||
            this.selected !== message.sessionId ||
            snapshot.sessionId !== message.sessionId ||
            this.selection !== request.viewSelection ||
            this.historyEpoch !== request.historyEpoch ||
            this.observedMessages.get(request.messageId)?.deferredText?.sha256 !== body.sha256
          )
            throw new ClientError('message_text_unavailable');
        };
        verify();
        const chunk = await this.client.readMessageText(
          message!.sessionId,
          message!.id,
          {
            storeId: snapshot!.view.storeId,
            seq: message!.seq,
            sha256: body!.sha256,
            offset: request.offset,
          },
          { signal: AbortSignal.timeout(8_000) },
        );
        verify();
        if (
          chunk.storeId !== snapshot!.view.storeId ||
          chunk.sessionId !== message!.sessionId ||
          chunk.messageId !== message!.id ||
          chunk.seq !== message!.seq ||
          chunk.sha256 !== body!.sha256 ||
          chunk.bytes !== body!.bytes ||
          chunk.offset !== request.offset
        )
          throw new ClientError('message_text_identity_mismatch');
        result = { kind: 'messages.text', ...chunk };
        break;
      }
      case 'messages': {
        const snapshot =
          this.controller.snapshot?.sessionId === request.sessionId
            ? this.controller.snapshot
            : this.lastView?.selection === this.selection &&
                this.lastView.snapshot.sessionId === request.sessionId
              ? this.lastView.snapshot
              : request.window
                ? this.openingSnapshot()
                : undefined;
        if (!snapshot || this.selected !== request.sessionId)
          throw new ClientError('native_selection_changed');
        if (request.expectedStoreId && request.expectedStoreId !== snapshot.view.storeId)
          throw new ClientError('store_identity_mismatch');
        const upperSeq = request.upperSeq ?? snapshot.view.session.nextSeq,
          selection = this.selection,
          historyEpoch = this.historyEpoch;
        if (!request.changes && BigInt(upperSeq) > BigInt(snapshot.view.session.nextSeq))
          throw new ClientError('history_high_water_unavailable');
        const historyCursor =
          this.historyHead?.sessionId === this.selected &&
          this.historyHead.selection === selection &&
          BigInt(this.historyHead.cursor) > BigInt(snapshot.view.snapshotCursor)
            ? this.historyHead.cursor
            : snapshot.view.snapshotCursor;
        if (request.changes && BigInt(request.changes.upperCursor) > BigInt(historyCursor))
          throw new ClientError('history_high_water_unavailable');
        const readId = request.readId ?? crypto.randomUUID();
        if (
          this.messageRead?.readId !== readId ||
          this.messageRead.generation !== request.generation ||
          this.messageRead.selection !== selection ||
          this.messageRead.sessionId !== request.sessionId ||
          this.messageRead.storeId !== snapshot.view.storeId ||
          this.messageRead.upperSeq !== upperSeq ||
          this.messageRead.abort.signal.aborted
        ) {
          this.messageRead?.abort.abort();
          this.messageRead = {
            readId,
            generation: request.generation,
            selection,
            sessionId: request.sessionId,
            storeId: snapshot.view.storeId,
            upperSeq,
            abort: new AbortController(),
          };
        }
        const reading = this.messageRead!;
        if (request.window) {
          if (!this.client.serverInfo?.capabilities.includes('conversation_window'))
            throw new ClientError('capability_unavailable');
          const prepared = this.recentHistory;
          const prefetched = prepared?.prepared;
          const session = snapshot.view.session;
          const signal = reading.abort.signal;
          const fromSelection =
            !request.beforeSeq &&
            request.limit === recentConversationWindowRows &&
            prefetched?.window &&
            prepared?.selection === selection &&
            prepared.epoch === historyEpoch &&
            prefetched.storeId === snapshot.view.storeId &&
            prefetched.sessionId === session.id &&
            prefetched.contextSelectionId === session.contextSelectionId &&
            prefetched.upperSeq === upperSeq
              ? await prefetched.window
              : undefined;
          signal.throwIfAborted();
          const window =
            fromSelection &&
            BigInt(fromSelection.snapshotCursor) >= BigInt(snapshot.view.snapshotCursor)
              ? fromSelection
              : await this.client.readConversationWindow(
                  session.id,
                  {
                    storeId: snapshot.view.storeId,
                    contextSelectionId: session.contextSelectionId,
                    upperSeq,
                    ...(request.beforeSeq ? { beforeSeq: request.beforeSeq } : {}),
                    ...(!request.beforeSeq && request.limit === recentConversationWindowRows
                      ? nativeConversationOpening(this.client)
                      : request.limit
                        ? { limit: request.limit }
                        : {}),
                  },
                  { signal },
                );
          signal.throwIfAborted();
          if (
            this.messageRead !== reading ||
            this.selected !== session.id ||
            this.selection !== selection ||
            this.historyEpoch !== historyEpoch
          )
            throw new ClientError('native_selection_changed');
          verifyNativeConversationWindow(
            window,
            session,
            snapshot.view.storeId,
            snapshot.view.snapshotCursor,
          );
          if (prepared && prepared === this.recentHistory) this.closeRecentHistory();
          const presentation = nativeConversationWindow(window);
          const rows = window.messages.map((message) => structuredClone(message));
          for (const message of rows) this.observedMessages.set(message.id, message);
          for (const input of window.openingInputs ?? [])
            this.observedMessages.set(input.id, input);
          if (request.beforeSeq === undefined)
            reading.window = {
              cursor: snapshot.view.snapshotCursor,
              beforeSeq: window.nextBeforeSeq,
              rows: [rows],
            };
          else if (reading.window?.beforeSeq === request.beforeSeq) {
            reading.window.rows.push(rows);
            reading.window.beforeSeq = window.nextBeforeSeq;
          } else reading.window = undefined;
          if (reading.window?.beforeSeq === null) {
            const all = reading.window.rows.reverse().flat();
            this.observedMessages = new Map(all.map((row) => [row.id, row]));
            if (!this.permissionUnavailable && !this.observationUnavailable) {
              const key = JSON.stringify([
                this.generation,
                snapshot.view.storeId,
                session.workspaceId,
                session.id,
                historyEpoch,
                true,
              ]);
              this.historyResume.complete(key, reading.window.cursor, upperSeq, all);
            }
            this.startModelRetryHistoryAfterPage(snapshot.view);
            reading.window = undefined;
          }
          result = {
            messages: window.messages,
            highWaterSeq: upperSeq,
            nextAfterSeq: null,
            window: {
              snapshotCursor: window.snapshotCursor,
              nextBeforeSeq: window.nextBeforeSeq,
              openingInputs: window.openingInputs,
              ...presentation,
              openingOutputs:
                this.permissionUnavailable || this.observationUnavailable
                  ? undefined
                  : this.outputDisplayVersions.opening(session.id, window),
            },
          };
          break;
        }
        const previews = request.changes
          ? this.client.serverInfo?.capabilities.includes('session_state') === true
          : !!request.previews;
        const historyKey = JSON.stringify([
          this.generation,
          snapshot.view.storeId,
          snapshot.view.session.workspaceId,
          request.sessionId,
          historyEpoch,
          previews,
        ]);
        const baselineEligible =
          !request.changes &&
          this.client.serverInfo?.capabilities.includes('message_changes') &&
          upperSeq === snapshot.view.session.nextSeq &&
          !this.permissionUnavailable &&
          !this.observationUnavailable &&
          snapshot === this.controller.snapshot &&
          snapshot.view.session.deletedAt == null;
        if (
          baselineEligible &&
          request.resume &&
          request.afterSeq === '0' &&
          request.resume.upperCursor === snapshot.view.snapshotCursor
        ) {
          this.historyResume.hold(this.observedMessages);
          const restored = await this.historyResume
            .read(
              this.client,
              historyKey,
              request.sessionId,
              snapshot.view.storeId,
              upperSeq,
              request.resume,
              !!request.previews,
              reading.abort.signal,
            )
            .catch((error) => {
              if (['cursor_expired', 'response_too_large'].includes((error as ClientError).code))
                return;
              throw error;
            });
          reading.abort.signal.throwIfAborted();
          if (
            this.messageRead !== reading ||
            selection !== this.selection ||
            historyEpoch !== this.historyEpoch ||
            this.selected !== request.sessionId
          )
            throw new ClientError('native_selection_changed');
          if (
            restored &&
            snapshot === this.controller.snapshot &&
            !this.permissionUnavailable &&
            !this.observationUnavailable &&
            Buffer.byteLength(JSON.stringify(restored.page)) <= 4 * 1048576 - 256
          ) {
            this.observedMessages = restored.rows;
            this.historyResume.complete(
              historyKey,
              request.resume.upperCursor,
              upperSeq,
              restored.advanced ? [...restored.rows.values()] : undefined,
            );
            this.startModelRetryHistoryAfterPage(snapshot.view);
            result = restored.page;
            break;
          }
        }
        if (baselineEligible && (request.afterSeq ?? '0') === '0')
          reading.baseline = {
            key: historyKey,
            cursor: snapshot.view.snapshotCursor,
            upperSeq,
            afterSeq: '0',
            rows: [],
            bytes: 0,
          };
        else if (
          !baselineEligible ||
          reading.baseline?.key !== historyKey ||
          reading.baseline.afterSeq !== request.afterSeq
        )
          reading.baseline = undefined;
        let limit = Math.min(request.limit ?? 100, reading.effectiveLimit ?? Infinity);
        for (;;) {
          let messages: Message[];
          let changesPage: Awaited<ReturnType<AgentClient['listMessageChanges']>> | undefined;
          try {
            if (request.changes) {
              changesPage = await this.client.listMessageChanges(
                request.sessionId,
                {
                  storeId: snapshot.view.storeId,
                  ...request.changes,
                  ...(this.client.serverInfo?.capabilities.includes('session_state')
                    ? { previews: 'true' as const }
                    : {}),
                  upperSeq: request.upperSeq,
                  afterSeq: request.afterSeq,
                  limit,
                },
                { signal: reading.abort.signal },
              );
              messages = changesPage.messages;
            } else {
              const prefetched = this.recentHistory;
              const page = prefetched?.prepared;
              const reusable =
                page &&
                request.previews &&
                limit === 200 &&
                prefetched?.selection === selection &&
                prefetched.epoch === historyEpoch &&
                page.storeId === snapshot.view.storeId &&
                page.sessionId === request.sessionId &&
                page.cursor === snapshot.view.snapshotCursor &&
                page.contextSelectionId === snapshot.view.session.contextSelectionId &&
                page.upperSeq === upperSeq &&
                page.afterSeq === request.afterSeq;
              const ready = reusable ? await page.messages : undefined;
              reading.abort.signal.throwIfAborted();
              if (prefetched === this.recentHistory) this.closeRecentHistory();
              messages =
                ready ??
                (await this.client.listMessages(request.sessionId, {
                  afterSeq: request.afterSeq,
                  upperSeq,
                  limit,
                  ...(request.previews ? { previews: true } : {}),
                  signal: reading.abort.signal,
                }));
            }
          } catch (error) {
            if (
              request.changes &&
              (error as { code?: string }).code === 'cursor_expired' &&
              !reading.abort.signal.aborted &&
              this.messageRead === reading &&
              historyEpoch === this.historyEpoch &&
              selection === this.selection &&
              request.sessionId === this.selected
            ) {
              this.historyEpoch++;
              this.historyResume.clear();
              this.closeRecentHistory();
              this.historyHead = undefined;
              this.permissionUnavailable = true;
              if (this.observer) this.scheduleSelectionRefresh(this.observer.signal);
              this.changed();
              throw new ClientError('native_selection_changed');
            }
            if ((error as { code?: string }).code !== 'response_too_large' || limit === 1)
              throw error;
            limit = Math.max(1, Math.floor(limit / 2));
            continue;
          }
          reading.abort.signal.throwIfAborted();
          if (
            selection !== this.selection ||
            historyEpoch !== this.historyEpoch ||
            request.sessionId !== this.selected ||
            this.messageRead !== reading
          )
            throw new ClientError('native_selection_changed');
          const page = {
            messages,
            highWaterSeq: changesPage?.highWaterSeq ?? upperSeq,
            nextAfterSeq: changesPage
              ? changesPage.nextAfterSeq
              : messages.length === limit && messages.at(-1)!.seq !== upperSeq
                ? messages.at(-1)!.seq
                : null,
            ...(changesPage
              ? {
                  changes: {
                    afterCursor: changesPage.afterCursor,
                    upperCursor: changesPage.upperCursor,
                    nextCursor: changesPage.nextCursor,
                    removedIds: changesPage.removedIds,
                  },
                }
              : {}),
          };
          if (Buffer.byteLength(JSON.stringify(page)) > 4 * 1048576 - 256) {
            if (limit === 1) throw new ClientError('history_item_unavailable');
            limit = Math.max(1, Math.floor(limit / 2));
            continue;
          }
          if (changesPage) reading.upperSeq = changesPage.highWaterSeq;
          reading.effectiveLimit = Math.min(reading.effectiveLimit ?? Infinity, limit);
          this.historyResume.advance(historyKey, changesPage, request.afterSeq);
          const observed = messages.map((message) => structuredClone(message));
          for (const message of observed) this.observedMessages.set(message.id, message);
          for (const id of changesPage?.removedIds ?? []) this.observedMessages.delete(id);
          if (reading.baseline) {
            if (!this.historyResume.append(reading.baseline, observed))
              reading.baseline = undefined;
            else if (page.nextAfterSeq === null) {
              const { key, cursor, upperSeq, rows } = reading.baseline;
              this.historyResume.complete(key, cursor, upperSeq, rows);
              this.observedMessages = new Map(reading.baseline.rows.map((row) => [row.id, row]));
              reading.baseline = undefined;
            } else reading.baseline.afterSeq = page.nextAfterSeq;
          }
          if (
            page.nextAfterSeq === null &&
            (changesPage || request.afterSeq !== recentHistoryAfterSeq(upperSeq))
          )
            this.startModelRetryHistoryAfterPage(snapshot.view);
          result = page;
          break;
        }
        break;
      }
      case 'caller.list':
        result = {
          kind: 'caller.directory',
          records: this.requireCaller()
            .records()
            .map((row) => this.callerMetadata(row)),
        };
        break;
      case 'caller.prepare': {
        if (commandsWithoutWorkspace.has(request.intent.kind))
          this.writableScope(request.sessionId);
        else this.availableWorkspaceScope(request.sessionId);
        const row = await this.requireCaller().prepare(
          request.sessionId,
          request.intent,
          request.draft,
        );
        if (
          (request.intent.kind === 'run.start' || request.intent.kind === 'input.follow_up') &&
          request.intent.modelId
        )
          this.requirePrivateData().rememberModelRoute(
            request.intent.expectedStoreId,
            request.sessionId,
            request.intent.modelId,
          );
        result = this.callerMetadata(row);
        break;
      }
      case 'caller.submit':
      case 'caller.lookup': {
        const stored = this.requireCaller().record(request.commandId);
        if (
          request.method === 'caller.submit' &&
          stored &&
          !commandsWithoutWorkspace.has(stored.intent.request.kind) &&
          this.controller.snapshot?.workspaceUnavailable &&
          this.controller.snapshot.sessionId === stored.intent.scope.sessionId
        )
          throw new ClientError('workspace_identity_unavailable');
        let verified = true;
        try {
          const original = this.requireCaller().record(request.commandId);
          if (
            request.method === 'caller.submit' &&
            original?.intent.request.kind !== 'extension.invoke'
          )
            await this.requireCaller().submit(request.commandId);
          else await this.requireCaller().lookup(request.commandId);
        } catch {
          verified = false;
        }
        const row = this.requireCaller().record(request.commandId);
        if (!row) throw new ClientError('caller_intent_missing');
        result = {
          ...this.callerMetadata(row),
          ...(!verified ? { phase: 'unknown' as const } : {}),
        };
        break;
      }
      case 'caller.clear':
        await this.requireCaller().clear(request.commandId);
        result = null;
        break;
      case 'caller.body': {
        const row = this.requireCaller().record(request.commandId);
        if (!row) throw new ClientError('caller_intent_missing');
        let read = this.callerReads.get(request.readId);
        if (!read) {
          if (request.offset !== 0 || this.callerReads.size >= 16)
            throw new ClientError('caller_reader_unavailable');
          const body = callerCanonical(row.intent.request);
          read = {
            commandId: request.commandId,
            body,
            hash: callerTextDigest(body),
            nextOffset: 0,
          };
          this.callerReads.set(request.readId, read);
        }
        if (
          read.commandId !== request.commandId ||
          read.hash !== row.intent.bodyDigest ||
          request.offset !== read.nextOffset
        )
          throw new ClientError('caller_reader_unavailable');
        let end = Math.min(read.body.length, request.offset + request.limit);
        if (
          end < read.body.length &&
          end > request.offset &&
          /[\uD800-\uDBFF]/.test(read.body[end - 1]!)
        )
          end--;
        if (end === request.offset && end < read.body.length)
          throw new ClientError('caller_reader_unavailable');
        read.nextOffset = end;
        result = {
          kind: 'caller.body',
          commandId: read.commandId,
          readId: request.readId,
          bodyDigest: read.hash,
          offset: request.offset,
          nextOffset: end,
          eof: end === read.body.length,
          data: read.body.slice(request.offset, end),
          bodyBytes: Buffer.byteLength(read.body),
        };
        break;
      }
      case 'caller.close':
        this.callerReads.delete(request.readId);
        result = null;
        break;
      case 'submit': {
        if (
          (request.officeDocument || localSourceCheck) &&
          this.requireCaller()
            .records()
            .some(
              (row) =>
                row.intent.scope.sessionId === request.sessionId &&
                ['submitting', 'unknown'].includes(row.phase),
            )
        )
          throw new ClientError('caller_clear_unconfirmed');
        const originalSelection = this.selection;
        const snapshot = request.officeDocument
          ? this.availableWorkspaceScope(request.sessionId)
          : this.writableScope(request.sessionId);
        if (
          this.controller.permissionModeRefreshing ||
          this.controller.permissionSubmissions.some(
            (row) =>
              row.kind === 'permission.mode' &&
              row.sessionId === request.sessionId &&
              ['saved', 'submitting', 'unknown'].includes(row.phase),
          )
        )
          throw new ClientError('permission_intent_pending');
        if (request.intent.expectedStoreId !== snapshot.view.storeId)
          throw new ClientError('store_identity_mismatch');
        const bindAttachments =
          request.attachmentRevision === undefined
            ? undefined
            : this.requireAttachments().capture(
                {
                  storeId: snapshot.view.storeId,
                  workspaceId: snapshot.view.session.workspaceId,
                  rootSessionId: request.sessionId,
                },
                request.attachmentRevision,
                request.imageIds ?? [],
                request.fileIds ?? [],
                request.intent.files ?? [],
              );
        if (snapshot.permissions) {
          const before = this.controller.permissionSubmissions.length;
          const preparation = this.controller.prepareWorkspaceAccess(
            snapshot.permissions.observationId,
          );
          const grant = this.controller.permissionSubmissions[before];
          if (grant) this.workspaceAccessPreparations.add(grant.intent.commandId);
          try {
            await preparation;
          } finally {
            if (grant) this.workspaceAccessPreparations.delete(grant.intent.commandId);
            if (!this.workspaceAccessPreparations.size && this.workspaceAccessRefreshRequested) {
              this.workspaceAccessRefreshRequested = false;
              if (this.observer) this.scheduleSelectionRefresh(this.observer.signal);
            }
          }
          this.assertGeneration(generation);
          if (originalSelection !== this.selection || this.selected !== request.sessionId)
            throw new ClientError('native_selection_changed');
        }
        if (request.officeDocument) {
          const document = request.officeDocument;
          const file = document.outputFiles?.[0];
          const registered = file && this.inlineOfficeFiles.get(file.id);
          if (
            !file ||
            document.outputFiles?.length !== 1 ||
            !file.context ||
            file.context.editor ||
            document.browserAnnotations?.length ||
            request.imageIds?.length ||
            request.intent.images?.length ||
            request.intent.files?.length ||
            request.draft ||
            request.fileIds?.length !== 1 ||
            request.fileIds[0] !== file.id ||
            !registered ||
            registered.generation !== generation ||
            callerCanonical(registered.file) !== callerCanonical(file) ||
            composeBrowserDraft(document) !== request.intent.content
          )
            throw new ClientError('output_draft_mismatch');
        }
        if (localSourceCheck) await localSourceCheck();
        let intent = request.intent;
        try {
          if (previewInputs?.image) {
            const id = createHash('sha256').update(intent.commandId).digest('hex');
            const image = await this.client.uploadInputImage(request.sessionId, {
              expectedStoreId: snapshot.view.storeId,
              id: `local-pdf-${id}`,
              name: 'PDF 选区.png',
              mediaType: 'image/png',
              data: previewInputs.image.toString('base64'),
            });
            intent = { ...intent, images: [image] };
          }
          if (request.imageIds?.length) {
            const images = await this.images.publish(
              this.client,
              snapshot.view.storeId,
              request.sessionId,
              request.imageIds,
            );
            this.assertGeneration(generation);
            if (originalSelection !== this.selection || this.selected !== request.sessionId)
              throw new ClientError('native_selection_changed');
            intent = { ...request.intent, images };
          }
          const upload = previewInputs?.upload;
          let files: InputFileReference[] | undefined;
          if (request.fileIds?.length) {
            files = await this.inputFiles.publish(
              this.client,
              snapshot.view.storeId,
              request.sessionId,
              request.fileIds,
              (target) => this.admitOutputTarget(generation, target),
            );
          } else if (upload) {
            // Input imports are bound to one command. Create a fresh reference to the
            // already verified bytes, then use the normal working-copy preparation.
            const id = createHash('sha256')
              .update(`preview-upload:${intent.commandId}`)
              .digest('hex');
            const file = await this.client.uploadInputFile(
              request.sessionId,
              {
                expectedStoreId: snapshot.view.storeId,
                id,
                name: upload.name,
                mediaType: upload.mediaType,
                size: upload.size,
                hash: upload.sourceHash,
              },
              await upload.read(),
            );
            files = [file];
          }
          if (files?.length) {
            this.assertGeneration(generation);
            if (originalSelection !== this.selection || this.selected !== request.sessionId)
              throw new ClientError('native_selection_changed');
            await this.client.prepareWorkingInputs({
              expectedStoreId: snapshot.view.storeId,
              targetSessionId: request.sessionId,
              commandId: request.intent.commandId,
              files,
            });
            this.assertGeneration(generation);
            if (originalSelection !== this.selection || this.selected !== request.sessionId)
              throw new ClientError('native_selection_changed');
            intent = { ...intent, files: [...(intent.files ?? []), ...files] };
          }
        } catch (error) {
          // Attachment preparation has not reached caller.prepare or input.start.
          // A prior identity can nevertheless own an earlier dispatch: preserve its
          // unknown outcome instead of turning a retry's local failure into rejection.
          if (
            this.input.submissions.some(
              (row) => row.intent.commandId === request.intent.commandId,
            ) ||
            this.requireCaller().record(request.intent.commandId)
          )
            throw error;
          const code = (error as { code?: string })?.code ?? (error as Error)?.message;
          result = inputMetadata({
            sessionId: request.sessionId,
            intent: request.intent,
            phase: 'failed',
            error: /^[a-z][a-z0-9_]{0,80}$/.test(code ?? '') ? code : 'input_preparation_failed',
          });
          break;
        }
        let draftProof = request.draft;
        if (!request.officeDocument && !localSourceCheck) {
          const savedOutputDraft = this.requirePrivateData().read({
            storeId: snapshot.view.storeId,
            workspaceId: snapshot.view.session.workspaceId,
            rootSessionId: snapshot.view.session.rootSessionId ?? snapshot.view.session.id,
          });
          if (savedOutputDraft.outputFiles?.some((file) => !request.fileIds?.includes(file.id)))
            throw new ClientError('output_draft_mismatch');
          if (!draftProof) {
            const saved = this.requirePrivateData().read({
              storeId: snapshot.view.storeId,
              workspaceId: snapshot.view.session.workspaceId,
              rootSessionId: request.sessionId,
            });
            if (
              saved.browserAnnotations?.length &&
              !browserDraftMatches(saved, request.intent.content)
            )
              throw new ClientError('caller_draft_unavailable');
            if (browserDraftMatches(saved, request.intent.content))
              draftProof = nativeDraftProof(saved);
          }
        }
        const journal = this.requireCaller();
        const prepared = await journal.prepare(
          request.sessionId,
          intent,
          draftProof,
          localSourceCheck,
        );
        try {
          this.assertGeneration(generation);
          if (originalSelection !== this.selection || this.selected !== request.sessionId)
            throw new ClientError('native_selection_changed');
          bindAttachments?.(intent.commandId);
          if (intent.kind !== 'input.steer' && intent.modelId)
            this.requirePrivateData().rememberModelRoute(
              intent.expectedStoreId,
              request.sessionId,
              intent.modelId,
            );
        } catch (cause) {
          if (!journal.rejectUndispatched(intent.commandId)) throw cause;
          const code = (cause as { code?: string })?.code ?? (cause as Error)?.message;
          result = inputMetadata({
            sessionId: request.sessionId,
            intent,
            phase: 'failed',
            error: /^[a-z][a-z0-9_]{0,80}$/.test(code ?? '') ? code : 'input_preparation_failed',
          });
          break;
        }
        result = this.inputMetadata(
          intent.kind === 'run.start'
            ? await this.input.start(request.sessionId, intent)
            : intent.kind === 'input.steer'
              ? await this.input.steer(request.sessionId, intent)
              : await this.input.followUp(request.sessionId, intent),
        );
        if (prepared.intent.draft && result) {
          const draft = prepared.intent.draft;
          const consumedDraftRevision =
            intent.kind === 'input.follow_up' &&
            !request.officeDocument &&
            !localSourceCheck &&
            !intent.images?.length &&
            !intent.files?.length &&
            !request.imageIds?.length &&
            !request.fileIds?.length &&
            !draft.browserAnnotations?.length &&
            generation === this.generation &&
            originalSelection === this.selection &&
            this.selected === request.sessionId &&
            (result.phase === 'accepted' || result.phase === 'applied' || result.withdrawn)
              ? this.privateData?.confirmedDraftConsumption?.(
                  {
                    storeId: prepared.intent.scope.storeId,
                    workspaceId: prepared.intent.scope.workspaceId,
                    rootSessionId: prepared.intent.scope.sessionId,
                  },
                  draft.id,
                  intent.commandId,
                  draft.revision,
                )
              : undefined;
          result = {
            ...result,
            draft,
            ...(consumedDraftRevision === undefined ? {} : { consumedDraftRevision }),
          };
        }
        break;
      }
      case 'cancelInput': {
        const journal = this.requireCaller(),
          original = journal.record(request.commandId);
        if (
          !original ||
          ['command.cancel', 'execution.cancel'].includes(original.intent.request.kind)
        )
          throw new ClientError('input_intent_missing');
        const previous = journal
          .records()
          .find(
            (r) =>
              r.intent.request.kind === 'command.cancel' &&
              r.intent.request.targetCommandId === request.commandId &&
              r.intent.scope.storeId === original.intent.scope.storeId &&
              r.intent.scope.sessionId === original.intent.scope.sessionId,
          );
        const id =
          previous?.intent.request.commandId ??
          this.cancellations.get(request.commandId) ??
          crypto.randomUUID();
        this.cancellations.set(request.commandId, id);
        if (!previous)
          await journal.prepare(original.intent.scope.sessionId, {
            kind: 'command.cancel',
            commandId: id,
            expectedStoreId: original.intent.scope.storeId,
            targetCommandId: request.commandId,
          });
        try {
          await journal.submit(id);
        } catch {}
        const row = journal.record(id);
        if (!row) throw new ClientError('caller_intent_missing');
        result = this.callerMetadata(row);
        break;
      }
      case 'lookupInput':
        result = this.inputMetadata(await this.input.lookup(request.commandId));
        break;
      case 'lookupInteraction': {
        const saved = this.controller.interactionSubmissions.find(
          (value) => value.intent.commandId === request.commandId,
        );
        result = saved
          ? await this.controller.lookupInteractionAnswer(saved.interaction)
          : await this.requireAnswers().lookup(request.commandId);
        if (!saved && this.closePlanMode) {
          const record = this.requireAnswers()
            .records()
            .find((row) => row.intent.request.commandId === request.commandId);
          if (record?.planModeExit === 'pending')
            this.reconcilePlanModeExit(record.intent.interaction.executionId);
        }
        break;
      }
      case 'lookupPermission':
        result = this.conversation.permissionSubmissions.some(
          (row) => row.intent.commandId === request.commandId,
        )
          ? await this.conversation.lookupPermission(request.commandId)
          : await this.controller.lookupPermissionMutation(request.commandId);
        break;
      case 'permission.mode':
      case 'permission.trust': {
        if (request.method === 'permission.trust')
          this.availableWorkspaceScope(this.selected ?? '');
        else this.writableScope(this.selected ?? '');
        if (this.permissionUnavailable || this.controller.permissionModeRefreshing)
          throw new ClientError('permission_facts_unavailable');
        if (
          this.conversation.permissionSubmissions.some((row) =>
            ['saved', 'submitting', 'unknown'].includes(row.phase),
          )
        )
          throw new ClientError('permission_intent_pending');
        result =
          request.method === 'permission.mode'
            ? await this.controller.setPermissionMode(
                request.mode,
                request.makeDefault,
                request.observationId,
              )
            : await this.controller.setWorkspaceTrust(request.trusted, request.observationId);
        break;
      }
      case 'permission.refresh': {
        const selected = this.selected,
          view = this.selection;
        try {
          await this.controller.refreshPermissions();
          await this.refreshing;
          if (selected === this.selected && view === this.selection)
            this.permissionUnavailable = false;
        } catch (error) {
          if (selected === this.selected && view === this.selection) {
            this.permissionUnavailable = true;
            this.environment.release();
            this.jobOutput.release();
          }
          this.changed();
          throw error;
        }
        result = this.state();
        break;
      }
      case 'interactionAttachment.open':
        this.selectScope(this.selected ?? '');
        result = await this.attachmentReads.open(request);
        break;
      case 'interactionAttachment.read':
        result = this.attachmentReads.read(request);
        break;
      case 'interactionAttachment.close':
        this.attachmentReads.close(request.readId);
        result = null;
        break;
      case 'interaction.answer': {
        const snapshot = this.selectScope(this.selected ?? '');
        const card = snapshot.interactions.find(
          (card) => card.id === request.interactionId && card.revision === request.revision,
        );
        if (!card) throw new ClientError('interaction_observation_changed');
        verifyNativeMcpSourceAnswer(card, request.answer, this.client.serverInfo!.storeId!);
        if (requiresInteractionAttachment(card)) {
          const attachment = interactionAttachment(card);
          if (!attachment || !this.attachmentReads.hasLoaded(attachment.key))
            throw new ClientError('attachment_not_loaded');
        }
        if (!this.controller.interactionSubmission(card) && this.requireAnswers().saved(card))
          throw new ClientError('interaction_answer_already_saved');
        result = await this.controller.answerInteraction(card, request.answer);
        break;
      }
      case 'draft.list':
        result = this.requirePrivateData().list(request.afterId);
        break;
      case 'draft.original': {
        const original = this.requirePrivateData().readId(request.draftId);
        let association: 'current' | 'unavailable' = 'unavailable';
        if (original.storeId === this.client.serverInfo!.storeId) {
          try {
            const view = await this.client.getView(original.rootSessionId);
            if (
              view.storeId === original.storeId &&
              view.session.workspaceId === original.workspaceId &&
              (view.session.rootSessionId ?? view.session.id) === original.rootSessionId &&
              view.session.deletedAt === null
            )
              association = 'current';
          } catch {}
        }
        result = { ...original, association };
        break;
      }
      case 'draft.read':
      case 'draft.write': {
        if (request.sessionId === 'new-conversation') {
          const observed = this.workspaceObservation;
          const storeId = this.client.serverInfo?.storeId;
          if (
            !storeId ||
            this.observationUnavailable ||
            observed?.generation !== generation ||
            observed.storeId !== storeId ||
            (request.workspaceId !== undefined &&
              !observed.workspaces.some((workspace) => workspace.id === request.workspaceId) &&
              !(this.projectlessRoot && request.workspaceId === projectlessDraftWorkspace))
          )
            throw new ClientError('draft_association_unavailable');
          // Preparation text follows the composer across workspace choices; attachments
          // retain their separate per-workspace owner and never share this draft scope.
          const scope = {
            storeId,
            workspaceId: 'new-conversation',
            rootSessionId: 'new-conversation',
          };
          if (
            request.method === 'draft.write' &&
            (request.browserAnnotations?.length ||
              request.outputFiles?.length ||
              request.annotationImageOffset)
          )
            throw new ClientError('draft_association_unavailable');
          result =
            request.method === 'draft.read'
              ? this.requirePrivateData().read(scope)
              : this.requirePrivateData().save(scope, request.revision, request.content);
          break;
        }
        this.assertDraftAssociationLive(request.sessionId);
        const originalSelection = this.selection;
        const retained =
          openingDraft ??
          (localDraftRequest ? this.retainedLocalDraftView(request.sessionId) : undefined);
        const snapshot = retained ?? this.writableScope(request.sessionId);
        if (
          request.workspaceId !== undefined &&
          request.workspaceId !== snapshot.view.session.workspaceId
        )
          throw new ClientError('draft_association_unavailable');
        if (snapshot.view.session.deletedAt !== null)
          throw new ClientError('draft_association_unavailable');
        const scope = {
          storeId: snapshot.view.storeId,
          workspaceId: snapshot.view.session.workspaceId,
          rootSessionId: snapshot.view.session.rootSessionId ?? snapshot.view.session.id,
        };
        if (request.method === 'draft.write') {
          for (const file of request.outputFiles ?? []) {
            const resolved = await this.admitOutputTarget(generation, file.target);
            if (
              resolved.summary.name !== file.name ||
              (file.ownerRunId !== undefined && file.ownerRunId !== resolved.summary.ownerRunId)
            )
              throw new ClientError('output_draft_mismatch');
            await this.prepareOfficeDraft(file, generation);
          }
        }
        if (this.selection !== originalSelection) throw new ClientError('output_scope_unavailable');
        this.assertDraftAssociationLive(request.sessionId);
        result =
          request.method === 'draft.read'
            ? this.requirePrivateData().read(scope)
            : this.requirePrivateData().save(
                scope,
                request.revision,
                request.content,
                request.browserAnnotations,
                request.annotationImageOffset,
                request.outputFiles,
              );
        if (retained && request.method === 'draft.read' && result.outputFiles?.length) {
          // Output attachments still depend on a fresh business View. Read the
          // draft again after waiting so a concurrent edit retains its version.
          await this.drainRefresh();
          this.assertGeneration(generation);
          this.assertDraftAssociationLive(request.sessionId);
          const fresh = this.writableScope(request.sessionId);
          if (
            this.selection !== originalSelection ||
            fresh.view.storeId !== scope.storeId ||
            fresh.view.session.workspaceId !== scope.workspaceId ||
            fresh.view.session.deletedAt !== null
          )
            throw new ClientError('output_scope_unavailable');
          result = this.requirePrivateData().read(scope);
        }
        if (result.outputFiles?.length) {
          for (const file of result.outputFiles) {
            if (file.target.storeId !== snapshot.view.storeId)
              throw new ClientError('output_scope_unavailable');
            this.assertGeneration(generation);
            if (this.selected !== request.sessionId || this.selection !== originalSelection)
              throw new ClientError('output_scope_unavailable');
            await this.prepareOfficeDraft(file, generation);
            if (this.selection !== originalSelection)
              throw new ClientError('output_scope_unavailable');
            this.assertDraftAssociationLive(request.sessionId);
          }
        }
        break;
      }
      case 'grants.read':
        result = await this.grants.read(request);
        break;
      case 'grants.clear':
        if (this.permissionUnavailable || this.controller.snapshot?.sessionId !== this.selected)
          throw new ClientError('permission_observation_unavailable');
        result = await this.grants.clear(request.observationId);
        break;
      case 'lookupGrant':
        result = await this.grants.lookup(request.commandId);
        break;
    }
    this.assertGeneration(generation);
    return result;
  }
  messagePreviewScope(
    generation: number,
    original?: { viewSelection: number; historyEpoch: number },
  ) {
    this.assertGeneration(generation);
    if (
      original &&
      (original.viewSelection !== this.selection || original.historyEpoch !== this.historyEpoch)
    )
      throw new ClientError('native_selection_changed');
    const storeId = this.client.serverInfo?.storeId;
    const sessionId = this.selected;
    const snapshot = this.messageReadSnapshot();
    if (!storeId || !sessionId || this.permissionUnavailable || snapshot?.view.storeId !== storeId)
      throw new ClientError('output_scope_unavailable');
    if (snapshot.view.session.parentSessionId !== null)
      throw new ClientError('child_session_readonly');
    if (snapshot.view.session.deletedAt !== null || snapshot.workspaceUnavailable)
      throw new ClientError('workspace_identity_unavailable');
    return { storeId, sessionId };
  }
  localInputFilePreview(
    request: Extract<NativeRequest, { method: 'input.file.preview' }>,
    index: number,
  ) {
    const scope = this.messagePreviewScope(request.generation, request);
    const attachment = () => {
      const message = this.observedMessages.get(request.messageId);
      if (
        message?.role === 'user' &&
        message.status === 'complete' &&
        message.sessionId === scope.sessionId
      )
        return message.files?.[index];
      return undefined;
    };
    const original = attachment();
    if (
      !this.localFileReferences ||
      !original ||
      original.reference ||
      !original.uri.startsWith('file://')
    )
      throw new ClientError('local_preview_unavailable');
    const path = fileURLToPath(original.uri);
    const check = () => {
      const current = this.messagePreviewScope(request.generation, request);
      const file = attachment();
      if (
        current.storeId !== scope.storeId ||
        current.sessionId !== scope.sessionId ||
        !file ||
        file.reference ||
        file.name !== original.name ||
        file.uri !== original.uri
      )
        throw new ClientError('local_preview_replaced');
    };
    return {
      scope,
      name: original.name,
      check,
      authorize: async (read: (path: string) => Promise<void>) => {
        check();
        await this.openMessageFile(
          { ...request, method: 'messageFile.open', path, editor: 'vscode' },
          async (_editor, verified) => {
            check();
            await read(verified);
            check();
          },
        );
      },
    };
  }
  uploadedFilePreview(request: Extract<NativeRequest, { method: 'input.file.preview' }>) {
    const scope = this.messagePreviewScope(request.generation, request);
    const subjectId = this.client.serverInfo?.subjectId;
    const attachment = () => {
      const message = this.observedMessages.get(request.messageId);
      if (
        message?.role !== 'user' ||
        message.status !== 'complete' ||
        message.sessionId !== scope.sessionId
      )
        return undefined;
      return [...(message.files ?? []), ...(message.images ?? [])].find(
        (item) => item.reference?.id === request.referenceId,
      );
    };
    const file = attachment();
    const reference = file?.reference;
    if (
      !file ||
      !reference ||
      !subjectId ||
      reference.subjectId !== subjectId ||
      reference.storeId !== scope.storeId ||
      reference.sessionId !== scope.sessionId ||
      reference.scope.kind !== 'session' ||
      reference.scope.id !== scope.sessionId ||
      !/^(0|[1-9][0-9]*)$/.test(reference.size)
    )
      throw new ClientError('local_preview_unavailable');
    const identity = JSON.stringify(file);
    const check = () => {
      const current = this.messagePreviewScope(request.generation, request);
      if (
        current.storeId !== scope.storeId ||
        current.sessionId !== scope.sessionId ||
        this.client.serverInfo?.subjectId !== subjectId ||
        JSON.stringify(attachment()) !== identity
      )
        throw new ClientError('local_preview_replaced');
    };
    const preview = new NativeUploadedFilePreview({
      key: JSON.stringify([
        request.generation,
        request.viewSelection,
        request.historyEpoch,
        scope,
        request.referenceId,
      ]),
      name: file.name,
      reference,
      inputFile: 'uri' in file,
      check,
      verify: async (signal) => {
        const current = await this.client.getSessionState(scope.sessionId, { signal });
        if (
          current.storeId !== scope.storeId ||
          current.session.id !== scope.sessionId ||
          current.session.deletedAt !== null
        )
          throw new ClientError('local_preview_replaced');
      },
      read: async (signal) =>
        (
          await this.client.readArtifact(
            scope.sessionId,
            { expectedStoreId: scope.storeId, refId: reference.id, scope: reference.scope },
            { expectedReference: reference, signal },
          )
        ).content,
      stream: (signal) => this.client.readInputFileStream(reference, { signal }),
      renderPdf: (page, signal) =>
        this.client.renderLocalPdfSnapshot(
          {
            expectedStoreId: scope.storeId,
            sessionId: scope.sessionId,
            sourceHash: reference.hash,
            refId: reference.id,
            page,
          },
          signal,
        ),
    });
    return { scope, preview };
  }
  checkOutputGeneration(generation: number) {
    this.assertGeneration(generation);
  }
  startsSelectionActivation(request: Extract<NativeRequest, { method: 'select' }>) {
    return (
      request.activationId === undefined ||
      this.activation === undefined ||
      request.activationId > this.activation.id
    );
  }
  checkOutputScope(generation: number, target: OutputFileTarget) {
    this.assertGeneration(generation);
    this.outputSources.checkTarget(generation, target);
  }
  outputTargetCheck(generation: number, target: OutputFileTarget) {
    this.assertGeneration(generation);
    return this.outputSources.targetCheck(generation, target);
  }
  async admitOutputTarget(generation: number, target: OutputFileTarget) {
    this.assertGeneration(generation);
    const resolved = await this.outputSources.resolve(generation, target);
    this.checkOutputScope(generation, target);
    return resolved;
  }
  async renderLocalPreviewPdf(
    generation: number,
    bytes: Uint8Array,
    sourceHash: string,
    page: number,
    signal: AbortSignal,
  ) {
    const scope = this.messagePreviewScope(generation);
    const result = await this.client.renderLocalPdfSnapshot(
      {
        expectedStoreId: scope.storeId,
        sessionId: scope.sessionId,
        sourceHash,
        page,
        data: Buffer.from(bytes).toString('base64'),
      },
      signal,
    );
    const current = this.messagePreviewScope(generation);
    if (current.storeId !== scope.storeId || current.sessionId !== scope.sessionId)
      throw new ClientError('local_preview_replaced');
    return result;
  }
  async renderPreviewPdf(
    generation: number,
    target: OutputFileTarget,
    page: number,
    signal: AbortSignal,
  ) {
    const check = this.outputTargetCheck(generation, target);
    check();
    const result = await this.client.renderOutputPdfPage(target, { page, signal });
    check();
    return result;
  }
  private officeSourceKey(target: OutputFileTarget) {
    return callerCanonical([target.storeId, target.sessionId, target.fileId, target.locator]);
  }
  private async openOfficeEditor(
    request: { generation: number; target: OutputFileTarget },
    checkSender: () => void = () => {},
  ) {
    const resolved = await this.admitOutputTarget(request.generation, request.target);
    const access = this.outputTargetCheck(request.generation, request.target);
    const check = () => {
      access();
      checkSender();
    };
    check();
    if (!this.officeEditor) {
      const root = this.requirePrivateData().officeEditorRoot?.();
      if (!root) throw new ClientError('office_editor_storage_unavailable');
      this.officeEditor = new NativeOfficeEditor({
        root,
        storage: this.requirePrivateData().officeEditorStorage?.(),
      });
    }
    const editor = this.officeEditor;
    const snapshot = await editor.open({
      sourceKey: this.officeSourceKey(request.target),
      name: resolved.summary.name,
      check,
    });
    check();
    return { editor, snapshot, summary: resolved.summary, check };
  }
  async officeRevision(
    request: {
      generation: number;
      target: OutputFileTarget;
      editorId: string;
      revision: number;
    },
    checkSender: () => void = () => {},
  ) {
    const state = await this.openOfficeEditor(request, checkSender);
    state.editor.assertSource(request.editorId, this.officeSourceKey(request.target));
    const revision = await state.editor.resolve(request.editorId, request.revision);
    state.check();
    return { ...state, revision };
  }
  private async prepareOfficeDraft(file: OutputDraftFile, generation: number) {
    const resolved = await this.admitOutputTarget(generation, file.target);
    if (
      resolved.summary.name !== file.name ||
      (file.ownerRunId && file.ownerRunId !== resolved.summary.ownerRunId)
    )
      throw new ClientError('output_draft_mismatch');
    if (!file.context?.editor) {
      if (file.context && file.context.sourceHash !== resolved.reference.hash)
        throw new ClientError('output_draft_mismatch');
      this.inputFiles.fromOutput(file.id, file.target, file.name);
      return;
    }
    const ref = file.context.editor;
    const state = await this.officeRevision({
      generation,
      target: file.target,
      editorId: ref.editorId,
      revision: ref.revision,
    });
    if (state.revision.hash !== ref.sourceHash) throw new ClientError('output_draft_mismatch');
    const editor = state.editor;
    this.inputFiles.fromOutput(file.id, file.target, file.name, {
      identity: JSON.stringify(ref),
      publish: async (client, storeId, sessionId, importId) => {
        const revision = await editor.resolve(ref.editorId, ref.revision);
        if (revision.hash !== ref.sourceHash) throw new ClientError('output_draft_mismatch');
        const mediaType =
          'application/vnd.openxmlformats-officedocument.presentationml.presentation';
        try {
          const previous = await client.getInputFileImport(sessionId, importId);
          if (
            previous.originStoreId !== storeId ||
            previous.sessionId !== sessionId ||
            previous.state === 'released' ||
            previous.name !== file.name ||
            previous.reference.hash !== ref.sourceHash ||
            previous.reference.size !== String(revision.size) ||
            previous.reference.mediaType !== mediaType
          )
            throw new ClientError('input_file_import_conflict');
          return {
            name: previous.name,
            uri: previous.uri,
            reference: previous.reference,
          };
        } catch (error) {
          if (!(error instanceof ClientError) || error.code !== 'input_file_not_found') throw error;
        }
        const stream = revision.openStream();
        try {
          return await client.uploadInputFile(
            sessionId,
            {
              expectedStoreId: storeId,
              id: importId,
              name: file.name,
              mediaType,
              size: String(revision.size),
              hash: revision.hash,
            },
            // The file stream emits bytes. Node and Bun declare different Web reader overloads.
            Readable.toWeb(stream) as unknown as ReadableStream<Uint8Array>,
          );
        } finally {
          stream.destroy();
        }
      },
    });
  }
  async saveOfficeRevision(
    request: {
      generation: number;
      target: OutputFileTarget;
      editorId: string;
      revision: number;
    },
    pick: (name: string) => Promise<string | undefined>,
    checkSender: () => void = () => {},
  ) {
    const state = await this.officeRevision(request, checkSender);
    const destination = await pick(state.summary.name);
    state.check();
    if (!destination) return { kind: 'outputs.saved' as const, cancelled: true };
    const temporary = join(dirname(destination), `.kite-office-save-${randomUUID()}.tmp`);
    let file: Awaited<ReturnType<typeof open>> | undefined;
    const stream = state.revision.openStream();
    try {
      file = await open(temporary, 'wx', 0o600);
      const hash = createHash('sha256');
      let size = 0;
      for await (const chunk of stream) {
        state.check();
        size += chunk.length;
        if (size > state.revision.size) throw Error('office_editor_integrity_failed');
        hash.update(chunk);
        let offset = 0;
        while (offset < chunk.length) {
          const written = await file.write(chunk, offset, chunk.length - offset);
          if (!written.bytesWritten) throw Error('office_editor_write_failed');
          offset += written.bytesWritten;
        }
      }
      if (size !== state.revision.size || hash.digest('hex') !== state.revision.hash)
        throw Error('office_editor_integrity_failed');
      await file.sync();
      await file.close();
      file = undefined;
      state.check();
      await rename(temporary, destination);
      return { kind: 'outputs.saved' as const, cancelled: false };
    } finally {
      stream.destroy();
      await file?.close().catch(() => {});
      await rm(temporary, { force: true }).catch(() => {});
    }
  }
  async materializeOutput(
    generation: number,
    target: OutputFileTarget,
    path: string,
    check: () => void,
  ) {
    const resolved = await this.admitOutputTarget(generation, target);
    const access = this.outputTargetCheck(generation, target);
    access();
    check();
    await saveOutputFile(this.client, target, path, () => {
      access();
      check();
    });
    return { ...resolved.summary, sourceHash: resolved.reference.hash };
  }
  private invalidateOutputLibrary() {
    this.clearOutputLibraryRefresh();
    this.outputLibraryRevision++;
    this.outputLibraryThumbnails.reset();
    this.changed();
  }
  private scheduleOutputLibraryRefresh() {
    // A collection publishes immutable delivery rows individually. Keep the
    // current admission through the burst. Hides, deletes and resets stay immediate.
    clearTimeout(this.outputLibraryRefreshTimer);
    const now = Date.now();
    this.outputLibraryRefreshDeadline ??= now + 1500;
    this.outputLibraryRefreshTimer = setTimeout(
      () => {
        this.clearOutputLibraryRefresh();
        this.outputLibraryRevision++;
        this.changed();
      },
      Math.max(0, Math.min(350, this.outputLibraryRefreshDeadline - now)),
    );
  }
  private clearOutputLibraryRefresh() {
    clearTimeout(this.outputLibraryRefreshTimer);
    this.outputLibraryRefreshTimer = undefined;
    this.outputLibraryRefreshDeadline = undefined;
  }
  private checkLibraryOutput(generation: number, target: OutputFileTarget) {
    this.assertGeneration(generation);
    if (this.observationUnavailable || this.client.serverInfo?.storeId !== target.storeId)
      throw new ClientError('output_library_unavailable');
  }
  async saveOutput(
    request: {
      method?: 'outputs.save' | 'outputs.library.save';
      generation: number;
      target: OutputFileTarget;
    },
    pick: (name: string) => Promise<string | undefined>,
    checkSender: () => void,
    onSaved?: (path: string, current: () => void) => void | Promise<void>,
  ) {
    const { generation, target } = request;
    const library = request.method === 'outputs.library.save';
    const scopedFile = library ? undefined : await this.admitOutputTarget(generation, target);
    const access = library
      ? () => this.checkLibraryOutput(generation, target)
      : this.outputTargetCheck(generation, target);
    const current = () => {
      access();
      checkSender();
    };
    current();
    const resolved = scopedFile ?? (await this.client.resolveOutputFile(target));
    current();
    const destination = await pick(resolved.summary.name);
    current();
    if (!destination) return { kind: 'outputs.saved' as const, cancelled: true };
    await saveOutputFile(this.client, request.target, destination, current);
    if (onSaved) {
      current();
      await onSaved(destination, current);
    }
    return { kind: 'outputs.saved' as const, cancelled: false };
  }
  async removeLibraryOutput(
    { generation, target }: { generation: number; target: OutputFileTarget },
    confirm: (name: string) => Promise<boolean>,
    checkSender: () => void,
  ) {
    const current = () => {
      this.checkLibraryOutput(generation, target);
      checkSender();
    };
    current();
    const resolved = await this.client.resolveOutputFile(target);
    current();
    if (!(await confirm(resolved.summary.name)))
      return { kind: 'outputs.library.removed' as const, removed: false };
    current();
    await this.client.removeOutputLibraryFile(target);
    current();
    this.invalidateOutputLibrary();
    return { kind: 'outputs.library.removed' as const, removed: true };
  }
  async operateOutputCopy(
    request: { generation: number; target: OutputFileTarget },
    host: PreviewFileHost,
    action: FilePreviewCopyAction,
    checkSender: () => void,
  ) {
    let destination: string | undefined;
    try {
      await this.saveOutput(
        request,
        async (name) => {
          if (action === 'default' && !canOpenOutputInApp(name)) {
            throw Error('output_open_in_app_unsupported');
          }
          if (isDesktopApplicationId(action)) {
            await this.checkPreviewApplication(action, name);
            this.outputTargetCheck(request.generation, request.target)();
            checkSender();
          }
          destination = await createOutputCopyPath(host.downloadsDirectory(), name);
          return destination;
        },
        checkSender,
        (path, current) => this.openPreviewApplication(action, path, host, current),
      );
    } catch (error) {
      if (destination) {
        await rm(destination, { force: true }).catch(() => {});
        await rmdir(dirname(destination)).catch(() => {});
      }
      throw error;
    }
  }
  openPreviewApplication(
    action: FilePreviewCopyAction,
    path: string,
    host: PreviewFileHost,
    check: () => void,
  ) {
    if (isDesktopApplicationId(action))
      return this.fileApplications.openForPreview(action, path, check);
    return openPreviewFile(action, path, host, this.processes, check);
  }
  listPreviewApplications(name: string, host: Pick<DesktopFileApplicationHost, 'icon'>) {
    return this.fileApplications.listForPreview(name, host);
  }
  async checkPreviewApplication(action: FilePreviewCopyAction, name: string) {
    if (isDesktopApplicationId(action))
      await this.fileApplications.previewApplication(name, action);
  }
  githubPreviewUrl(path: string) {
    return this.workspaceChanges.githubUrl(path);
  }
  detach() {
    this.resetModelRetryHistory();
    this.clearOutputLibraryRefresh();
    this.outputLibraryThumbnails.reset();
    if (this.selected && this.client.serverInfo?.storeId)
      this.detachedSelection = {
        storeId: this.client.serverInfo.storeId,
        sessionId: this.selected,
      };
    this.initialAdmission = undefined;
    this.directoryEnabled = false;
    this.releaseReads();
    this.background.release();
    this.invalidateDirectory(true);
    this.preparationConfiguration.release();
    this.workspaceObservation = undefined;
    this.selection++;
    this.generation = this.nextGeneration();
    this.images.reset();
    this.inputFiles.reset();
    this.selected = undefined;
    this.removedSelection = undefined;
  }
  async disposeNetwork() {
    this.initialAdmission = undefined;
    clearTimeout(this.refreshTimer);
    this.refreshTimer = undefined;
    this.refreshRequested = false;
    this.releaseReads();
    this.background.release();
    this.invalidateDirectory();
    this.observer?.abort();
    this.client.disposeNetwork();
    await this.stream;
    this.observer = undefined;
    this.stream = undefined;
  }
  async close() {
    this.closed = true;
    this.sessions.close();
    const skillMutation = this.skillMutation;
    skillMutation?.abort.abort();
    this.detach();
    const stopped = Promise.all([
      this.processes.close(),
      this.workspaceChanges.close(),
      this.agentPlugins?.close(),
    ]);
    void stopped.catch(() => {});
    try {
      await this.images.close();
      await this.inputFiles.close();
      await this.officeEditor?.close();
      await this.imageReads.closeAll();
      await this.trajectory.close();
      await this.disposeNetwork();
      await this.inputQueue.close();
      await this.settingsMutations.tail;
      if (skillMutation) await Promise.allSettled([skillMutation.promise]);
      await Promise.allSettled(this.creating.values());
      await this.conversation.close();
      this.input.disposeObserver();
      this.controller.disposeNetwork();
    } finally {
      await stopped;
    }
  }
  async exportTrajectory(
    generation: number,
    path: string,
    snapshot: import('@kite-ai/trajectory').TrajectorySnapshot,
    includeEvidence: boolean,
  ): Promise<void> {
    this.assertGeneration(generation);
    await this.trajectory.export(path, snapshot, includeEvidence);
    this.assertGeneration(generation);
  }
  private acceptWorkspaceRemoval(result: import('../src/native-bridge').NativeWorkspaceRemoval) {
    if (result.phase !== 'applied' || result.storeId !== this.client.serverInfo?.storeId) return;
    if (
      this.directory?.sessions.find((s) => s.id === this.selected)?.workspaceId ===
        result.workspaceId ||
      this.lastView?.snapshot.view.session.workspaceId === result.workspaceId
    ) {
      this.releaseReads(false);
      this.selected = undefined;
      this.lastView = undefined;
      this.contextWorkspace = undefined;
      this.resetModelRetryHistory();
      this.selection++;
    }
    this.invalidateDirectory();
    this.changed();
  }
  private inputMetadata(row: InputSubmission): InputMetadata {
    const metadata = inputMetadata(row);
    return this.callerJournal?.withdrawal(row.intent.commandId) === true
      ? { ...metadata, withdrawn: true }
      : metadata;
  }
  private callerMetadata(row: NativeCallerRecord) {
    const { commandId, kind } = row.intent.request;
    const withdrawn =
      row.phase === 'rejected' ? this.callerJournal?.withdrawal(commandId) : undefined;
    const attachmentDraft = this.privateData?.attachments?.proof(commandId);
    // Older interrupted clients may have committed rejection before recording the
    // recovery marker. The persisted consumed binding is still an unresolved proof.
    const recoveryAllowed =
      row.phase !== 'rejected' ||
      !['input.follow_up', 'input.steer'].includes(kind) ||
      withdrawn === false;
    const attachmentRecovery = recoveryAllowed
      ? (attachmentDraft?.recovery ??
        (row.phase === 'rejected' && this.privateData?.attachments?.recoveryItems(commandId)?.length
          ? {
              phase: 'unavailable' as const,
              sessionId: row.intent.scope.sessionId,
              workspaceId: row.intent.scope.workspaceId,
              error: 'attachment_recovery_pending',
            }
          : undefined))
      : undefined;
    return {
      ...callerMetadata(row),
      ...(withdrawn === undefined ? {} : { withdrawn }),
      ...(attachmentDraft ? { attachmentDraft } : {}),
      ...(attachmentRecovery ? { attachmentRecovery } : {}),
    };
  }
  private requireAttachments() {
    const data = this.requirePrivateData().attachments;
    if (!data) throw new ClientError('attachment_storage_unavailable');
    return data;
  }
  private async attachmentScope(
    generation: number,
    sessionId: string,
    workspaceId?: string,
  ): Promise<DraftScope> {
    const storeId = this.client.serverInfo!.storeId!;
    if (sessionId === 'new-conversation') {
      const observed = this.workspaceObservation;
      if (
        !workspaceId ||
        this.observationUnavailable ||
        observed?.generation !== generation ||
        observed.storeId !== storeId ||
        (!observed.workspaces.some((workspace) => workspace.id === workspaceId) &&
          !(this.projectlessRoot && workspaceId === projectlessDraftWorkspace))
      )
        throw new ClientError('attachment_scope_unavailable');
      return { storeId, workspaceId, rootSessionId: sessionId };
    }
    if (this.observationUnavailable) throw new ClientError('attachment_scope_unavailable');
    const view = await (this.client.serverInfo?.capabilities.includes('session_state')
      ? this.client.getSessionState(sessionId)
      : this.client.getView(sessionId, { includeMessages: false }));
    this.assertGeneration(generation);
    if (view.session.deletedAt !== null)
      this.requireAttachments().deleteSession(storeId, sessionId);
    if (
      this.client.serverInfo?.storeId !== storeId ||
      view.storeId !== storeId ||
      view.session.id !== sessionId ||
      view.session.parentSessionId !== null ||
      view.session.deletedAt !== null ||
      (workspaceId !== undefined && workspaceId !== view.session.workspaceId)
    )
      throw new ClientError('attachment_scope_unavailable');
    return { storeId, workspaceId: view.session.workspaceId, rootSessionId: sessionId };
  }
  private acceptDirectorySessionMutation(result: NativeSessionSubmission) {
    if (
      result.phase !== 'applied' ||
      result.intent.expectedStoreId !== this.client.serverInfo?.storeId
    )
      return;
    if (result.kind === 'fork') {
      this.scheduleDirectoryRefresh();
      return;
    }
    const receipt = result.session;
    if (!receipt) return;
    if (result.kind === 'delete') {
      this.acceptSessionDeletion(result.intent.expectedStoreId, receipt.id, receipt.workspaceId);
      return;
    }
    const directory = this.directory;
    if (directory?.storeId === result.intent.expectedStoreId) {
      const row = directory.sessions.find(({ id }) => id === receipt.id);
      if (row && BigInt(row.controlRevision) <= BigInt(receipt.controlRevision)) {
        this.retireDirectoryRead();
        this.directory = {
          ...directory,
          sessions: directory.sessions.map((item) =>
            item === row
              ? { ...item, title: receipt.title, controlRevision: receipt.controlRevision }
              : item,
          ),
        };
      }
    }
    this.scheduleDirectoryRefresh();
    if (this.selected === result.sessionId && this.observer)
      this.scheduleSelectionRefresh(this.observer.signal);
    this.changed();
  }
  private acceptSessionDeletion(storeId: string, sessionId: string, workspaceId?: string) {
    if (storeId !== this.client.serverInfo?.storeId) return;
    const directory = this.directory?.storeId === storeId ? this.directory : undefined;
    const row = directory?.sessions.find(({ id }) => id === sessionId);
    if (row || this.directoryRead) this.retireDirectoryRead();
    if (directory && row) {
      const sessions = directory.sessions.filter(({ id }) => id !== sessionId);
      this.directory = { ...directory, sessions };
      this.directorySessionIndexes = new Map(sessions.map((session, index) => [session.id, index]));
    }
    this.directoryMessageActivity.delete(sessionId);
    this.directoryNewSessions.delete(sessionId);
    if (
      this.detachedSelection?.storeId === storeId &&
      this.detachedSelection.sessionId === sessionId
    )
      this.detachedSelection = undefined;
    const view = this.messageReadSnapshot()?.view ?? this.controller.permissionView;
    const removedWorkspace =
      workspaceId ??
      (view?.storeId === storeId && view.session.id === sessionId
        ? view.session.workspaceId
        : row?.workspaceId);
    if (this.selected === sessionId && removedWorkspace) {
      this.removedSelection = { storeId, sessionId, workspaceId: removedWorkspace };
      this.releaseReads(false);
      this.controller.resetObservation();
      this.selected = undefined;
      this.lastView = undefined;
      this.contextWorkspace = undefined;
      this.permissionUnavailable = true;
      this.resetModelRetryHistory();
      this.selection++;
    }
    try {
      this.privateData?.attachments?.deleteSession(storeId, sessionId);
    } finally {
      this.scheduleDirectoryRefresh();
      this.changed();
    }
  }
  private retireDirectoryRead() {
    // An in-flight observation may still contain the pre-mutation row.
    this.directoryEpoch++;
    this.directoryRead?.abort.abort();
    this.directoryRead = undefined;
  }
  providerRemovalSummary(
    request: Extract<NativeRequest, { method: 'settings.providers.remove.confirm' }>,
    confirmed = false,
  ) {
    this.assertGeneration(request.generation);
    return this.providers.removalSummary(
      request.observationId,
      request.provider,
      request.connectionId,
      confirmed,
    );
  }
  async removeWorkspace(
    generation: number,
    workspaceId: string,
    confirm: (label: string) => Promise<boolean>,
  ) {
    this.assertGeneration(generation);
    const name = this.workspaceDisplayNames.get(workspaceId);
    const result = await this.workspaceRemoval.remove(workspaceId, (label) =>
      confirm(name ?? label),
    );
    this.assertGeneration(generation);
    this.acceptWorkspaceRemoval(result);
    return result;
  }
  private async prepareProjectlessWorkspace(
    request: Extract<NativeRequest, { method: 'conversation.send' }>,
  ) {
    const { generation, creation } = request;
    const { workspaceId, expectedStoreId } = creation;
    const check = () => {
      this.assertGeneration(generation);
      if (this.client.serverInfo?.storeId !== expectedStoreId)
        throw new ClientError('store_identity_mismatch');
    };
    const root = this.projectlessRoot;
    if (
      !root ||
      !this.localFileReferences ||
      request.worktree ||
      request.targetBranch !== undefined ||
      request.intent.files?.length
    )
      throw new ClientError('projectless_workspace_unavailable');
    try {
      await registerProjectlessWorkspace(this.client, root, creation, check);
      const directory = await this.readDirectory();
      if (!directory.workspaces.some((row) => row.id === workspaceId)) await this.readDirectory();
      check();
    } catch {
      check();
      throw new ClientError('projectless_workspace_unavailable');
    }
  }
  async registerWorkspace(
    generation: number,
    workspace: Omit<CreateWorkspaceRequest, 'expectedStoreId'>,
  ) {
    this.assertGeneration(generation);
    const existing = (await this.client.listAllWorkspaces()).find(
      (w) => w.rootUri === workspace.rootUri,
    );
    this.assertGeneration(generation);
    const result =
      existing ??
      (await this.client.createWorkspace({
        ...workspace,
        expectedStoreId: this.client.serverInfo!.storeId!,
      }));
    this.assertGeneration(generation);
    return result;
  }
  async hasActiveWork(signal?: AbortSignal) {
    const sessions = await this.client.listAllSessions({ signal });
    for (const session of sessions) {
      const view = this.client.serverInfo?.capabilities.includes('session_state')
        ? await this.client.getSessionState(session.id, { signal })
        : await this.client.getView(session.id, { signal });
      if (nativeHasUnsettledWork(view.runs, view.executions)) return true;
    }
    return false;
  }
}
