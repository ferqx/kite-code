import { fileURLToPath } from 'node:url';
import {
  type AgentClient,
  ClientError,
  type ConversationWindow,
  type Message,
  type SessionView,
  type Workspace,
} from '@kite-ai/client';
import {
  createDesktopController,
  type DesktopController,
  type DesktopSnapshot,
} from '../../src/controller';
import { DesktopInput } from '../../src/input';
import type {
  NativeCreation,
  NativeDirectory,
  NativeEvent,
  NativeExecutionObservation,
  NativeState,
} from '../../src/native-bridge';
import { NativeDisplayCache } from '../../src/native-display-cache';
import type { OutputDraftFile } from '../../src/output-files-bridge';
import { needsToolInput } from '../../src/tool-messages-bridge';
import { NativeAnswerJournal } from '../answer-journal';
import { NativeBackground } from '../background';
import { NativeCallerJournal } from '../caller-journal';
import { NativeConfiguration } from '../configuration';
import { NativeContext } from '../context';
import { NativeConversation } from '../conversation';
import { DesktopFileApplications } from '../desktop-file-applications';
import { NativeExtensions } from '../extensions';
import { NativeFileChanges } from '../file-changes';
import { NativeFileRecovery } from '../file-recovery';
import { NativeGitThread } from '../git-thread';
import { NativeInputFiles, worktreeAttachmentId } from '../input-files';
import { NativeInputImageReads } from '../input-image-reads';
import { NativeInputImages } from '../input-images';
import { NativeInteractionAttachmentReads } from '../interaction-attachment-reads';
import { NativeInteractionHistoryReads } from '../interaction-history-reads';
import { NativeJobOutputReads } from '../job-output-reads';
import { NativeMcpSettings } from '../mcp-settings';
import { NativeMessageEdit } from '../message-edit';
import { type HistoryBaselineRead, NativeMessageHistoryResume } from '../message-history-resume';
import { NativeModelOutputReads } from '../model-output-reads';
import type { nativeDisplayPreferences } from '../model-preference';
import type { readNativeModelRetryHistory } from '../model-retry-history';
import { type NativeAgentPluginPorts, NativeAgentPlugins } from '../native-agent-plugins';
import { NativeInputQueue } from '../native-input-queue';
import { NativeProcessOwner } from '../native-processes';
import type { NativeOfficeEditor } from '../office-editor';
import { NativeOutputDisplayVersions } from '../output-display-versions';
import { OutputLibraryThumbnails } from '../output-library-thumbnails';
import { NativeOutputSources } from '../output-sources';
import type { PrivateData } from '../private-data';
import { NativeProviderSettings } from '../provider-settings';
import { NativeRecovery } from '../recovery';
import type { ScheduledTaskRunner } from '../scheduled-task-runner';
import { NativeSessionManagement } from '../session-management';
import type { createNativeSessionSidebar } from '../session-sidebar';
import { NativeSkillCatalogueReads } from '../skill-catalogue-reads';
import type { createSkillMarketplace } from '../skill-marketplace';
import { NativeToolMessages } from '../tool-messages';
import { NativeTrajectory } from '../trajectory';
import { NativeUserMcpSettings } from '../user-mcp-settings';
import { VisitedSiteIcons } from '../visited-site-icons';
import { NativeWebSearch } from '../web-search';
import { ActivityCheckouts, readActivityCheckout } from '../workspace-changes/shell-environment';
import { NativeWorkspaceRemovalPort } from '../workspace-removal';
import { createNativeCallerGenerationOwner } from './contracts';
import * as directoryOps from './directory';
import * as observationOps from './observation';
import { publishReferenceInputs } from './reference-inputs';
import * as referencesOps from './references';
import * as requestOps from './request';
import * as sessionOps from './session';

export class NativeCaller {
  readonly localFileReferences: boolean;
  readonly referenceProtectedRoots: readonly string[];
  readonly outputSources: NativeOutputSources;
  generation = 0;
  selection = 0;
  removedSelection: NativeState['removedSelection'];
  activation: { id: number; sessionId: string; selection: number } | undefined;
  selectionActivation?: {
    key: string;
    reading: Promise<DesktopSnapshot | undefined>;
  };
  resumedSelection?: { selection: number; historyEpoch: number };
  selected: string | undefined;
  // A Renderer replacement loses its observation, not the user's selected
  // conversation. This is only an in-process display candidate; attach must
  // acquire a new selection and permissions before returning it.
  detachedSelection: Readonly<{ storeId: string; sessionId: string }> | undefined;
  lastView: { selection: number; historyEpoch: number; snapshot: DesktopSnapshot } | undefined;
  contextWorkspace: { sessionId: string; selection: number; workspaceId: string } | undefined;
  closed = false;
  permissionUnavailable = false;
  observer: AbortController | undefined;
  private startingObservation?: Promise<void>;
  stream: Promise<void> | undefined;
  refreshing: Promise<unknown> | undefined;
  refreshRequested = false;
  refreshTimer: ReturnType<typeof setTimeout> | undefined;
  executionObservation?: NativeExecutionObservation;
  modelRetryHistory?: {
    key: string;
    epoch: number;
    abort: AbortController;
    view: SessionView;
    floor?: string;
    history?: Awaited<ReturnType<typeof readNativeModelRetryHistory>>;
    reading?: Promise<void>;
  };
  modelRetryHistoryReady?: { selection: number; epoch: number };
  readonly modelRetryHistoryCache = new NativeDisplayCache<{
    floor: string;
    history: Awaited<ReturnType<typeof readNativeModelRetryHistory>>;
  }>();
  executionRefreshing?: Promise<void>;
  executionTarget?: { selection: number; cursor: string };
  admissionRevision = 0;
  admissionView?: {
    selection: number;
    revision: number;
    view: SessionView;
  };
  readonly workspaceAccessPreparations = new Set<string>();
  workspaceAccessRefreshRequested = false;
  readonly outputReads: NativeModelOutputReads;
  readonly trajectory: NativeTrajectory;
  readonly inputReads: NativeModelOutputReads<'modelInput'>;
  readonly attachmentReads: NativeInteractionAttachmentReads;
  readonly context: NativeContext;
  readonly recovery: NativeRecovery;
  readonly fileRecovery: NativeFileRecovery;
  readonly sessions: NativeSessionManagement;
  readonly workspaceRemoval: NativeWorkspaceRemovalPort;
  readonly configuration: NativeConfiguration;
  readonly inputConfiguration: NativeConfiguration;
  readonly preparationConfiguration: NativeConfiguration;
  readonly conversation: NativeConversation;
  workspaceObservation?: {
    generation: number;
    storeId: string;
    workspaces: Workspace[];
  };
  directory?: NativeDirectory;
  workspaceDisplayNames = new Map<string, string>();
  readonly workspaceNamePreferences?: ReturnType<typeof nativeDisplayPreferences<string>>;
  readonly sessionSidebar?: ReturnType<typeof createNativeSessionSidebar>;
  directoryUnavailable = false;
  archiveDeletion?: { generation: number; expectedStoreId: string; sessionId: string };
  directoryEnabled = false;
  directoryRefreshing?: Promise<void>;
  directoryRefreshRequested = false;
  directoryRefreshTimer: ReturnType<typeof setTimeout> | undefined;
  directorySnapshotCursor?: bigint;
  directorySessionIndexes = new Map<string, number>();
  readonly directoryNewSessions = new Map<string, bigint>();
  readonly directoryMessageActivity = new Map<string, { cursor: bigint; updatedAt: number }>();
  messageActivityTimer?: ReturnType<typeof setTimeout>;
  directoryEpoch = 0;
  directoryRevision = 0;
  projectPageAbort?: AbortController;
  directoryRead?: {
    generation: number;
    epoch: number;
    abort: AbortController;
    promise: Promise<NativeDirectory>;
  };
  readonly providers: NativeProviderSettings;
  readonly visitedSiteIcons = new VisitedSiteIcons();
  readonly webSearch: NativeWebSearch;
  readonly images = new NativeInputImages();
  readonly inputFiles = new NativeInputFiles();
  readonly pendingInlineOfficeFiles = new Map<string, { released: boolean }>();
  readonly inlineOfficeFiles = new Map<string, { generation: number; file: OutputDraftFile }>();
  readonly imageReads: NativeInputImageReads;
  readonly mcp: NativeMcpSettings;
  readonly userMcp: NativeUserMcpSettings;
  readonly skills: NativeSkillCatalogueReads;
  readonly agentPlugins?: NativeAgentPlugins;
  mcpWarmup?: {
    storeId: string;
    workspaceId: string;
    historyEpoch: number;
    abort: AbortController;
  };
  pluginDraftSelection = 0;
  pluginDraftWorkspaceId?: string;
  pluginDraftWorkspaceCheck?: Promise<void>;
  readonly skillMarketplace?: ReturnType<typeof createSkillMarketplace>;
  skillMutation?: Promise<unknown>;
  readonly extensions: NativeExtensions;
  readonly jobOutput: NativeJobOutputReads;
  readonly activityCheckouts = new ActivityCheckouts();
  readonly workspaceChanges: NativeGitThread;
  readonly startupWorktree?: import('../conversation-worktree').StartupWorktreePort;
  readonly fileChanges: NativeFileChanges;
  readonly toolMessages: NativeToolMessages;
  readonly interactionHistory: NativeInteractionHistoryReads;
  readonly background: NativeBackground;
  readonly environment: NativeBackground;
  environmentRevision = 0;
  promptReferenceRevision = 0;
  pluginCatalogueRevision = 0;
  selectedEnvironmentRevision = 0;
  outputFilesRevision = 0;
  outputLibraryRevision = 0;
  outputLibraryRefreshTimer?: ReturnType<typeof setTimeout>;
  outputLibraryRefreshDeadline?: number;
  readonly outputLibraryThumbnails = new OutputLibraryThumbnails();
  readonly outputDisplayVersions = new NativeOutputDisplayVersions();
  readonly readStorage?: Awaited<
    ReturnType<typeof import('@kite-ai/service/paired').launchPairedService>
  >['readStorage'];
  readonly readReplyPreview?: Awaited<
    ReturnType<typeof import('@kite-ai/service/paired').launchPairedService>
  >['readReplyPreview'];
  observedMessages = new Map<string, Message>();
  readonly messageEdit: NativeMessageEdit;
  // One-shot invalidation for previously selected roots, only while the
  // verified Store stream is continuous. No message bodies or read authority.
  historyWatch?: {
    depart: (id: string) => void;
    invalidate: (id: string) => void;
    stop: () => void;
  };
  readonly historyResume = new NativeMessageHistoryResume();
  recentHistory?: {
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
  openingHistory?: { selection: number; epoch: number; snapshot: DesktopSnapshot };
  historyEpoch = 0;
  historyHead?: {
    sessionId: string;
    selection: number;
    cursor: string;
  };
  observationUnavailable = false;
  previewRead: NativeCaller['messageRead'];
  messageRead:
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
  inputDirectory: { readId: string; abort: AbortController } | undefined;
  readonly cancellations = new Map<string, string>();
  readonly creations = new Map<string, NativeCreation>();
  readonly creating = new Map<string, Promise<NativeCreation>>();
  readonly controller: DesktopController;
  readonly input: DesktopInput;
  readonly inputQueue: NativeInputQueue;
  readonly callerJournal: NativeCallerJournal | undefined;
  readonly answerJournal: NativeAnswerJournal | undefined;
  /** Exact old renderer command UUIDs fenced before any answer intent/POST.
   * Old generations are rejected by normal native invocation admission. */
  readonly approvalAdmissionFences = new Map<string, { generation: number; target: string }>();
  readonly callerReads = new Map<
    string,
    { commandId: string; body: string; hash: string; nextOffset: number }
  >();
  scheduledTasks: ScheduledTaskRunner | undefined;
  readonly settingsMutations: { tail: Promise<unknown> };
  serializeSettingsMutation<T>(work: () => Promise<T>): Promise<T> {
    const result = this.settingsMutations.tail.then(work);
    this.settingsMutations.tail = result.catch(() => {});
    return result;
  }
  setScheduledTasks(runner: ScheduledTaskRunner) {
    this.scheduledTasks = runner;
  }
  readonly client: AgentClient;
  readonly emit: (event: NativeEvent) => void;
  readonly projectlessRoot?: string;
  readonly privateData: PrivateData | undefined;
  officeEditor?: NativeOfficeEditor;
  initialAdmission: (() => boolean) | undefined;
  readonly processes: NativeProcessOwner;
  readonly fileApplications: DesktopFileApplications;
  readonly nextGeneration: () => number;
  readonly trashProjectSkill?: (path: string) => Promise<void>;
  readonly setUserSkillEnabled?: (input: {
    expectedStoreId: string;
    revision: string;
    skillId: string;
    enabled: boolean;
  }) => Promise<void>;
  initialSelectionHint: Readonly<{ storeId: string; sessionId: string }> | undefined;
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
    startupWorktree?: import('../conversation-worktree').StartupWorktreePort,
    closePlanMode?: (storeId: string, sessionId: string) => void,
    sessionSidebar?: ReturnType<typeof createNativeSessionSidebar>,
    sharedWorktreesFrom?: NativeCaller,
    worktreesChanged?: () => void,
    projectlessRoot?: string,
    trashProjectSkill?: NativeCaller['trashProjectSkill'],
    readReplyPreview?: NativeCaller['readReplyPreview'],
    readStorage?: NativeCaller['readStorage'],
  ) {
    this.readStorage = readStorage;
    this.readReplyPreview = readReplyPreview;
    this.trashProjectSkill = trashProjectSkill;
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
    this.answerJournal = privateData
      ? new NativeAnswerJournal(client, privateData, (storeId, sessionId, answerCommandId) => {
          if (!this.closed && !this.observationUnavailable && this.selected === sessionId)
            this.emit({
              kind: 'question.deliveryRejected',
              answerCommandId,
              generation: this.generation,
              storeId,
              sessionId,
            });
        })
      : undefined;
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
      async (request, draft) => {
        for (const file of draft.outputFiles ?? [])
          await this.prepareOfficeDraft(file, request.generation);
        return publishReferenceInputs(
          this,
          request.generation,
          request.creation.expectedStoreId,
          request.creation.sessionId,
          request.intent.commandId,
          draft.references,
          request.imageIds?.length ?? 0,
        );
      },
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
        const runs = new Map(
          snapshot.view.runs
            .filter(
              (run) => run.originStoreId === scope.storeId && run.sessionId === scope.sessionId,
            )
            .map((run) => [run.id, run]),
        );
        return snapshot.view.executions.filter(
          (execution) =>
            execution.kind === 'tool' &&
            execution.originStoreId === scope.storeId &&
            execution.sessionId === scope.sessionId &&
            !!execution.runId &&
            needsToolInput(runs.get(execution.runId), execution),
        );
      },
      () => !this.permissionUnavailable && this.controller.snapshot?.sessionId === this.selected,
      async (scope, cwd, signal, factEpoch, checkoutIdentity) => {
        const selectionIsCurrent = () => {
          const current = messageScope();
          return (
            this.localFileReferences &&
            !this.permissionUnavailable &&
            current?.sessionId === scope.sessionId &&
            current.storeId === scope.storeId &&
            current.workspaceId === scope.workspaceId &&
            current.generation === scope.generation &&
            current.viewSelection === scope.viewSelection &&
            current.historyEpoch === scope.historyEpoch
          );
        };
        if (!selectionIsCurrent()) return;
        const project = await client.getWorkspace(scope.workspaceId, { signal });
        if (project.id !== scope.workspaceId || !selectionIsCurrent()) return;
        const observed = await readActivityCheckout(
          this.processes,
          protectedRoots,
          project.rootUri,
          cwd,
          signal,
          checkoutIdentity,
        );
        if (signal.aborted || !selectionIsCurrent() || !observed) return;
        const rootEpoch = this.workspaceChanges.selectedOverview()?.executionRootEpoch;
        if (rootEpoch !== undefined && (factEpoch ?? '0') !== rootEpoch) return;
        const { directory, branch } = observed;
        if (fileURLToPath(project.rootUri) === directory) return { cwd: directory, branch };
        const root = this.activityCheckouts.register(
          scope,
          project.rootUri,
          directory,
          factEpoch,
          checkoutIdentity,
        );
        return { cwd: directory, branch, checkout: root.revision, rootUri: root.rootUri };
      },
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
        if (side !== 'source' && side !== 'worktree') {
          const project = this.workspaceObservation?.workspaces.find(
            (w) => w.id === scope.workspaceId,
          );
          if (
            !this.localFileReferences ||
            this.permissionUnavailable ||
            this.controller.snapshot?.workspaceUnavailable
          )
            throw Error('workspace_changes_related_unavailable');
          const root = await client.getSessionExecutionRoot(scope.sessionId, {
            storeId: scope.storeId,
            workspaceId: scope.workspaceId,
            signal,
          });
          return this.activityCheckouts.resolve(scope, project?.rootUri, side, root.epoch);
        }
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
      workspaceChangeScope,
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
              modelId: scope.sessionId
                ? this.privateData?.modelRoute(scope.storeId, scope.sessionId)
                : undefined,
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
  requireCaller() {
    return directoryOps.requireCaller.call(this);
  }

  requireAnswers() {
    return directoryOps.requireAnswers.call(this);
  }

  requirePrivateData() {
    return directoryOps.requirePrivateData.call(this);
  }

  changed() {
    return directoryOps.changed.call(this);
  }

  resetEditedHistory() {
    return directoryOps.resetEditedHistory.call(this);
  }

  refreshAcceptedEdit(...args: Parameters<typeof directoryOps.refreshAcceptedEdit>) {
    return directoryOps.refreshAcceptedEdit.call(this, ...args);
  }

  refreshSelectedPermissionMode() {
    return directoryOps.refreshSelectedPermissionMode.call(this);
  }

  assertGeneration(...args: Parameters<typeof directoryOps.assertGeneration>) {
    return directoryOps.assertGeneration.call(this, ...args);
  }

  sessionDirectoryScope(...args: Parameters<typeof directoryOps.sessionDirectoryScope>) {
    return directoryOps.sessionDirectoryScope.call(this, ...args);
  }

  copyingSessionMarkdown = false;
  copySessionMarkdown(...args: Parameters<typeof directoryOps.copySessionMarkdown>) {
    return directoryOps.copySessionMarkdown.call(this, ...args);
  }

  requireSidebarDirectory(...args: Parameters<typeof directoryOps.requireSidebarDirectory>) {
    return directoryOps.requireSidebarDirectory.call(this, ...args);
  }

  requireSidebarSession(...args: Parameters<typeof directoryOps.requireSidebarSession>) {
    return directoryOps.requireSidebarSession.call(this, ...args);
  }

  sidebarChanged(...args: Parameters<typeof directoryOps.sidebarChanged>) {
    return directoryOps.sidebarChanged.call(this, ...args);
  }

  workspaceFolderPath(...args: Parameters<typeof directoryOps.workspaceFolderPath>) {
    return directoryOps.workspaceFolderPath.call(this, ...args);
  }

  selectScope(...args: Parameters<typeof directoryOps.selectScope>) {
    return directoryOps.selectScope.call(this, ...args);
  }

  activateSelectedSession(...args: Parameters<typeof directoryOps.activateSelectedSession>) {
    return directoryOps.activateSelectedSession.call(this, ...args);
  }

  closeRecentHistory() {
    return directoryOps.closeRecentHistory.call(this);
  }

  prepareRecentHistory(...args: Parameters<typeof directoryOps.prepareRecentHistory>) {
    return directoryOps.prepareRecentHistory.call(this, ...args);
  }

  openingSnapshot() {
    return directoryOps.openingSnapshot.call(this);
  }

  prepareWorkspaceBranch(...args: Parameters<typeof directoryOps.prepareWorkspaceBranch>) {
    return directoryOps.prepareWorkspaceBranch.call(this, ...args);
  }

  worktreeChanges(...args: Parameters<typeof directoryOps.worktreeChanges>) {
    return directoryOps.worktreeChanges.call(this, ...args);
  }

  writableScope(...args: Parameters<typeof directoryOps.writableScope>) {
    return directoryOps.writableScope.call(this, ...args);
  }

  finishQueueSelectionRefresh(
    ...args: Parameters<typeof directoryOps.finishQueueSelectionRefresh>
  ) {
    return directoryOps.finishQueueSelectionRefresh.call(this, ...args);
  }

  assertDraftAssociationLive(...args: Parameters<typeof directoryOps.assertDraftAssociationLive>) {
    return directoryOps.assertDraftAssociationLive.call(this, ...args);
  }

  wasSelectionDeleted(...args: Parameters<typeof directoryOps.wasSelectionDeleted>) {
    return directoryOps.wasSelectionDeleted.call(this, ...args);
  }

  retainedLocalDraftView(...args: Parameters<typeof directoryOps.retainedLocalDraftView>) {
    return directoryOps.retainedLocalDraftView.call(this, ...args);
  }

  availableWorkspaceScope(...args: Parameters<typeof directoryOps.availableWorkspaceScope>) {
    return directoryOps.availableWorkspaceScope.call(this, ...args);
  }

  messageReadSnapshot() {
    return directoryOps.messageReadSnapshot.call(this);
  }

  releaseReads(...args: Parameters<typeof directoryOps.releaseReads>) {
    return directoryOps.releaseReads.call(this, ...args);
  }

  invalidateDirectory(...args: Parameters<typeof directoryOps.invalidateDirectory>) {
    return directoryOps.invalidateDirectory.call(this, ...args);
  }

  applyDirectoryMessageActivity(
    ...args: Parameters<typeof directoryOps.applyDirectoryMessageActivity>
  ) {
    return directoryOps.applyDirectoryMessageActivity.call(this, ...args);
  }

  scheduleMessageActivity() {
    return directoryOps.scheduleMessageActivity.call(this);
  }

  directoryState() {
    return directoryOps.directoryState.call(this);
  }

  readDirectory(incremental = false) {
    return directoryOps.readDirectory.call(this, incremental);
  }

  scheduleDirectoryRefresh() {
    return directoryOps.scheduleDirectoryRefresh.call(this);
  }

  scheduleRefresh(...args: Parameters<typeof directoryOps.scheduleRefresh>) {
    return directoryOps.scheduleRefresh.call(this, ...args);
  }

  readonly planModeReads = new Map<string, { terminal: boolean }>();
  readonly closePlanMode?: (storeId: string, sessionId: string) => void;
  reconcilePlanModeExit(...args: Parameters<typeof directoryOps.reconcilePlanModeExit>) {
    return directoryOps.reconcilePlanModeExit.call(this, ...args);
  }

  resetModelRetryHistory() {
    return directoryOps.resetModelRetryHistory.call(this);
  }

  usesRecentHistory(...args: Parameters<typeof directoryOps.usesRecentHistory>) {
    return directoryOps.usesRecentHistory.call(this, ...args);
  }

  startModelRetryHistoryAfterPage(
    ...args: Parameters<typeof directoryOps.startModelRetryHistoryAfterPage>
  ) {
    return directoryOps.startModelRetryHistoryAfterPage.call(this, ...args);
  }

  observedModelRetryHistory(...args: Parameters<typeof directoryOps.observedModelRetryHistory>) {
    return directoryOps.observedModelRetryHistory.call(this, ...args);
  }

  observeExecution(...args: Parameters<typeof directoryOps.observeExecution>) {
    return directoryOps.observeExecution.call(this, ...args);
  }

  scheduleExecutionRefresh(...args: Parameters<typeof directoryOps.scheduleExecutionRefresh>) {
    return directoryOps.scheduleExecutionRefresh.call(this, ...args);
  }

  environmentChildScope() {
    return directoryOps.environmentChildScope.call(this);
  }

  resumingSelection() {
    return directoryOps.resumingSelection.call(this);
  }

  environmentSnapshot(...args: Parameters<typeof directoryOps.environmentSnapshot>) {
    return directoryOps.environmentSnapshot.call(this, ...args);
  }

  environmentStopAuthorization() {
    return directoryOps.environmentStopAuthorization.call(this);
  }

  scheduleSelectionRefresh(...args: Parameters<typeof directoryOps.scheduleSelectionRefresh>) {
    return directoryOps.scheduleSelectionRefresh.call(this, ...args);
  }

  drainRefresh(...args: Parameters<typeof directoryOps.drainRefresh>) {
    return directoryOps.drainRefresh.call(this, ...args);
  }

  startObservation() {
    // Overlapping attaches must not restore a View ahead of the first scan boundary.
    this.startingObservation ??= observationOps.startObservation.call(this).finally(() => {
      this.startingObservation = undefined;
    });
    return this.startingObservation;
  }

  callerState() {
    return observationOps.callerState.call(this);
  }

  observedSelection() {
    return observationOps.observedSelection.call(this);
  }

  /** Main-only presentation/input identity; never projects unrelated durable submissions. */
  browserScope(...args: Parameters<typeof observationOps.browserScope>) {
    return observationOps.browserScope.call(this, ...args);
  }

  state() {
    return observationOps.state.call(this);
  }

  answerState(...args: Parameters<typeof observationOps.answerState>) {
    return observationOps.answerState.call(this, ...args);
  }

  create(...args: Parameters<typeof observationOps.create>) {
    return observationOps.create.call(this, ...args);
  }

  promptReferenceScope(...args: Parameters<typeof referencesOps.promptReferenceScope>) {
    return referencesOps.promptReferenceScope.call(this, ...args);
  }

  readGlobalPromptSkills(...args: Parameters<typeof referencesOps.readGlobalPromptSkills>) {
    return referencesOps.readGlobalPromptSkills.call(this, ...args);
  }

  readDraftReferences(...args: Parameters<typeof referencesOps.readDraftReferences>) {
    return referencesOps.readDraftReferences.call(this, ...args);
  }

  readPromptReferences(...args: Parameters<typeof referencesOps.readPromptReferences>) {
    return referencesOps.readPromptReferences.call(this, ...args);
  }

  referenceRead?: AbortController;
  invalidatePromptReferences(refreshPluginCatalogue = true) {
    return referencesOps.invalidatePromptReferences.call(this, refreshPluginCatalogue);
  }

  lookupCreation(...args: Parameters<typeof referencesOps.lookupCreation>) {
    return referencesOps.lookupCreation.call(this, ...args);
  }

  openEditor(...args: Parameters<typeof referencesOps.openEditor>) {
    return referencesOps.openEditor.call(this, ...args);
  }

  listFileApplications(...args: Parameters<typeof referencesOps.listFileApplications>) {
    return referencesOps.listFileApplications.call(this, ...args);
  }

  openFileApplication(...args: Parameters<typeof referencesOps.openFileApplication>) {
    return referencesOps.openFileApplication.call(this, ...args);
  }

  openChangedFile(...args: Parameters<typeof referencesOps.openChangedFile>) {
    return referencesOps.openChangedFile.call(this, ...args);
  }

  openMessageFile(...args: Parameters<typeof referencesOps.openMessageFile>) {
    return referencesOps.openMessageFile.call(this, ...args);
  }

  /** Only Main may supply this source check; it is not part of the renderer request schema. */
  submitLocalPreview(...args: Parameters<typeof referencesOps.submitLocalPreview>) {
    return referencesOps.submitLocalPreview.call(this, ...args);
  }

  invoke(...args: Parameters<typeof requestOps.invoke>) {
    return requestOps.invoke.call(this, ...args);
  }

  messagePreviewScope(...args: Parameters<typeof sessionOps.messagePreviewScope>) {
    return sessionOps.messagePreviewScope.call(this, ...args);
  }

  localInputFilePreview(...args: Parameters<typeof sessionOps.localInputFilePreview>) {
    return sessionOps.localInputFilePreview.call(this, ...args);
  }

  uploadedFilePreview(...args: Parameters<typeof sessionOps.uploadedFilePreview>) {
    return sessionOps.uploadedFilePreview.call(this, ...args);
  }

  checkOutputGeneration(...args: Parameters<typeof sessionOps.checkOutputGeneration>) {
    return sessionOps.checkOutputGeneration.call(this, ...args);
  }

  startsSelectionActivation(...args: Parameters<typeof sessionOps.startsSelectionActivation>) {
    return sessionOps.startsSelectionActivation.call(this, ...args);
  }

  checkOutputScope(...args: Parameters<typeof sessionOps.checkOutputScope>) {
    return sessionOps.checkOutputScope.call(this, ...args);
  }

  outputTargetCheck(...args: Parameters<typeof sessionOps.outputTargetCheck>) {
    return sessionOps.outputTargetCheck.call(this, ...args);
  }

  admitOutputTarget(...args: Parameters<typeof sessionOps.admitOutputTarget>) {
    return sessionOps.admitOutputTarget.call(this, ...args);
  }

  renderLocalPreviewPdf(...args: Parameters<typeof sessionOps.renderLocalPreviewPdf>) {
    return sessionOps.renderLocalPreviewPdf.call(this, ...args);
  }

  renderPreviewPdf(...args: Parameters<typeof sessionOps.renderPreviewPdf>) {
    return sessionOps.renderPreviewPdf.call(this, ...args);
  }

  officeSourceKey(...args: Parameters<typeof sessionOps.officeSourceKey>) {
    return sessionOps.officeSourceKey.call(this, ...args);
  }

  openOfficeEditor(...args: Parameters<typeof sessionOps.openOfficeEditor>) {
    return sessionOps.openOfficeEditor.call(this, ...args);
  }

  officeRevision(...args: Parameters<typeof sessionOps.officeRevision>) {
    return sessionOps.officeRevision.call(this, ...args);
  }

  prepareOfficeDraft(...args: Parameters<typeof sessionOps.prepareOfficeDraft>) {
    return sessionOps.prepareOfficeDraft.call(this, ...args);
  }

  saveOfficeRevision(...args: Parameters<typeof sessionOps.saveOfficeRevision>) {
    return sessionOps.saveOfficeRevision.call(this, ...args);
  }

  materializeOutput(...args: Parameters<typeof sessionOps.materializeOutput>) {
    return sessionOps.materializeOutput.call(this, ...args);
  }

  invalidateOutputLibrary() {
    return sessionOps.invalidateOutputLibrary.call(this);
  }

  scheduleOutputLibraryRefresh() {
    return sessionOps.scheduleOutputLibraryRefresh.call(this);
  }

  clearOutputLibraryRefresh() {
    return sessionOps.clearOutputLibraryRefresh.call(this);
  }

  checkLibraryOutput(...args: Parameters<typeof sessionOps.checkLibraryOutput>) {
    return sessionOps.checkLibraryOutput.call(this, ...args);
  }

  saveOutput(...args: Parameters<typeof sessionOps.saveOutput>) {
    return sessionOps.saveOutput.call(this, ...args);
  }

  removeLibraryOutput(...args: Parameters<typeof sessionOps.removeLibraryOutput>) {
    return sessionOps.removeLibraryOutput.call(this, ...args);
  }

  operateOutputCopy(...args: Parameters<typeof sessionOps.operateOutputCopy>) {
    return sessionOps.operateOutputCopy.call(this, ...args);
  }

  openPreviewApplication(...args: Parameters<typeof sessionOps.openPreviewApplication>) {
    return sessionOps.openPreviewApplication.call(this, ...args);
  }

  listPreviewApplications(...args: Parameters<typeof sessionOps.listPreviewApplications>) {
    return sessionOps.listPreviewApplications.call(this, ...args);
  }

  checkPreviewApplication(...args: Parameters<typeof sessionOps.checkPreviewApplication>) {
    return sessionOps.checkPreviewApplication.call(this, ...args);
  }

  githubPreviewUrl(...args: Parameters<typeof sessionOps.githubPreviewUrl>) {
    return sessionOps.githubPreviewUrl.call(this, ...args);
  }

  detach() {
    return sessionOps.detach.call(this);
  }

  disposeNetwork() {
    return sessionOps.disposeNetwork.call(this);
  }

  close() {
    return sessionOps.close.call(this);
  }

  exportTrajectory(...args: Parameters<typeof sessionOps.exportTrajectory>) {
    return sessionOps.exportTrajectory.call(this, ...args);
  }

  acceptWorkspaceRemoval(...args: Parameters<typeof sessionOps.acceptWorkspaceRemoval>) {
    return sessionOps.acceptWorkspaceRemoval.call(this, ...args);
  }

  inputMetadata(...args: Parameters<typeof sessionOps.inputMetadata>) {
    return sessionOps.inputMetadata.call(this, ...args);
  }

  callerMetadata(...args: Parameters<typeof sessionOps.callerMetadata>) {
    return sessionOps.callerMetadata.call(this, ...args);
  }

  requireAttachments() {
    return sessionOps.requireAttachments.call(this);
  }

  attachmentScope(...args: Parameters<typeof sessionOps.attachmentScope>) {
    return sessionOps.attachmentScope.call(this, ...args);
  }

  acceptDirectorySessionMutation(
    ...args: Parameters<typeof sessionOps.acceptDirectorySessionMutation>
  ) {
    return sessionOps.acceptDirectorySessionMutation.call(this, ...args);
  }

  acceptSessionDeletion(...args: Parameters<typeof sessionOps.acceptSessionDeletion>) {
    return sessionOps.acceptSessionDeletion.call(this, ...args);
  }

  retireDirectoryRead() {
    return sessionOps.retireDirectoryRead.call(this);
  }

  providerRemovalSummary(...args: Parameters<typeof sessionOps.providerRemovalSummary>) {
    return sessionOps.providerRemovalSummary.call(this, ...args);
  }

  removeWorkspace(...args: Parameters<typeof sessionOps.removeWorkspace>) {
    return sessionOps.removeWorkspace.call(this, ...args);
  }

  prepareProjectlessWorkspace(...args: Parameters<typeof sessionOps.prepareProjectlessWorkspace>) {
    return sessionOps.prepareProjectlessWorkspace.call(this, ...args);
  }

  registerWorkspace(...args: Parameters<typeof sessionOps.registerWorkspace>) {
    return sessionOps.registerWorkspace.call(this, ...args);
  }

  hasActiveWork(...args: Parameters<typeof sessionOps.hasActiveWork>) {
    return sessionOps.hasActiveWork.call(this, ...args);
  }
}
