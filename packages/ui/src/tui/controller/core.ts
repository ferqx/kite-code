import type {
  AnswerInteractionRequest,
  FollowUpCommandRequest,
  Interaction,
  Message,
  SessionView,
  StartCommandRequest,
  SteerCommandRequest,
} from '@kite-ai/client';
import type { TuiDraftScope } from '../drafts';
import type { TuiManagementOutcome } from '../management';
import type { TuiMcpOutcome } from '../mcp';
import type { TuiMcpAuthOutcome } from '../mcp-auth';
import type { TuiMcpConnectionOutcome } from '../mcp-connection';
import type { TuiMcpReconnectionOutcome } from '../mcp-reconnection';
import type { TuiMcpSourceApprovalOutcome } from '../mcp-source';
import type { TuiMcpSourceMutationOutcome } from '../mcp-source-mutation';
import type { TuiModelOutcome } from '../models';
import type { TuiReadDomain } from '../observation';
import type { TuiPermissionOutcome } from '../permissions';
import {
  defaultTuiPreferences,
  type TuiPreferenceEdit,
  verifyTuiPreferences,
} from '../preferences';
import type { TuiRecoveryOutcome } from '../recovery';
import * as commandsOps from './commands';
import type {
  TuiIntent,
  TuiLocalMessage,
  TuiPort,
  TuiSnapshot,
  TuiStartSubmission,
  TuiState,
} from './contracts';
import * as managementOps from './management';
import * as mcpConnectionsOps from './mcp-connections';
import * as mcpSourcesOps from './mcp-sources';
import * as preferencesOps from './preferences';
import * as recoveryOps from './recovery';
import * as sessionOps from './session';

export class TuiController {
  value: TuiState = {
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
  listeners = new Set<() => void>();
  observedStartCommandId?: string;
  sessionCreation?: { sessionId: string | undefined; generation: number; draft: string };
  displayClearGeneration = 0;
  clearedDisplay?: {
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
  reads = new Set<AbortController>();
  directoryRead?: AbortController;
  fileRead?: AbortController;
  generation = 0;
  historyGeneration = 0;
  historyRead?: AbortController;
  domainEpoch = 0;
  domainReads = new Map<
    TuiReadDomain,
    {
      revision: number;
      applied: number;
      cursor?: string;
      read?: AbortController;
      task?: Promise<void>;
    }
  >();
  fullRefresh?: Promise<void>;
  fullRefreshDirty = false;
  sessionActivation?: { sessionId: string; done: Promise<boolean> };
  activationFailure?: { sessionId: string; error: string };
  contextRead?: AbortController;
  sessionDeletionRead?: AbortController;
  modelRead?: AbortController;
  modelIntents = new Map<string, TuiModelOutcome>();
  readonly sessionModels = new Map<string, string>();
  selectSessionModel(sessionId: string, modelId: string) {
    if (
      this.disposed ||
      this.value.sessionId !== sessionId ||
      this.value.snapshot?.view.session.id !== sessionId
    )
      return;
    this.sessionModels.set(sessionId, modelId);
    this.publish({ sessionModelId: modelId, error: undefined });
  }
  mcpRead?: AbortController;
  mcpToolsRead?: AbortController;
  mcpIntents = new Map<string, TuiMcpOutcome>();
  mcpBusy = false;
  mcpConnectionRead?: AbortController;
  mcpConnectionIntents = new Map<string, TuiMcpConnectionOutcome>();
  mcpConnectionBusy = false;
  mcpReconnectionRead?: AbortController;
  mcpReconnectionIntents = new Map<string, TuiMcpReconnectionOutcome>();
  mcpReconnectionBusy = false;
  mcpMutationRead?: AbortController;
  mcpMutationFactsRead?: AbortController;
  mcpMutationBusy = false;
  mcpMutationIntents = new Map<string, TuiMcpSourceMutationOutcome>();
  mcpAuthRead?: AbortController;
  mcpAuthBusy = false;
  mcpAuthView = 0;
  mcpAuthOutcomes = new Map<string, TuiMcpAuthOutcome>();
  mcpSourceRead?: AbortController;
  mcpSourceLookupRead?: AbortController;
  mcpSourceBusy = false;
  mcpSourceIntents = new Map<string, TuiMcpSourceApprovalOutcome>();
  permissionRead?: AbortController;
  permissionRefreshRead?: AbortController;
  permissionFactsGeneration = 0;
  permissionFactsError?: { sessionId: string; error: string };
  statusRead?: AbortController;
  skillsRead?: AbortController;
  mcpPromptRead?: AbortController;
  selectingMcpPrompt = false;
  permissionIntents = new Map<string, TuiPermissionOutcome>();
  disposed = false;
  get statusHost() {
    return this.port.status
      ? {
          mode: this.port.status.mode,
          transport: this.port.status.transport,
          profile: this.port.status.profile,
        }
      : undefined;
  }
  busy = false;
  jobStopBusy = false;
  callerRead?: AbortController;
  callerRestoring = false;
  executionRead?: AbortController;
  answerIntent?: {
    readonly sessionId: string;
    readonly interactionId: string;
    readonly request: AnswerInteractionRequest;
    phase: TuiIntent['phase'];
  };
  hasUnknownAnswer() {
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
  answered = new Set<string>();
  attachmentProofs = new Map<string, string>();
  unknownIntents = new Map<string, TuiIntent>();
  cancelled = new Set<string>();
  managementIntents = new Map<string, TuiManagementOutcome>();
  managementRead?: AbortController;
  handledDeletions = new Set<string>();
  recoveryRestoring = false;
  recoveryRestoreFailed = false;
  recoveryIntents = new Map<string, TuiRecoveryOutcome>();
  recoveryRead?: AbortController;
  drafts = new Map<string, string>();
  draftVersions = new Map<string, number>();
  planningDrafts = new Map<string, { enabled: boolean; version: number }>();
  planningKey(scope: TuiDraftScope) {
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
  submittedDrafts = new Map<
    string,
    {
      scope: TuiDraftScope;
      localRevision: number;
      storedRevision?: number;
      request?: StartCommandRequest | FollowUpCommandRequest | SteerCommandRequest;
      planningVersion?: number;
    }
  >();
  settleDraft(commandId: string) {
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
  draftScope(snapshot = this.value.snapshot): TuiDraftScope | undefined {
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
  preferenceGeneration = 0;
  preferenceSaving = false;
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
  get currentStartSubmission() {
    const start = this.value.startSubmission;
    const scope = this.draftScope();
    return start &&
      scope?.storeId === start.scope.storeId &&
      scope.sessionId === start.scope.sessionId &&
      scope.workspaceId === start.scope.workspaceId
      ? start
      : undefined;
  }
  hasRecordedStart(start: TuiStartSubmission) {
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
  findSubmittedRun(start: TuiStartSubmission, snapshot?: TuiSnapshot) {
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
  transcript(messages: readonly Message[], includeCleared = false) {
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
  recoveryTimer?: ReturnType<typeof setTimeout>;
  recoveryAttempt = 0;
  recoveryRunning = false;
  automaticRecoveryIntents() {
    return [...this.recoveryIntents.values()].filter(
      (entry) =>
        entry.intent.sessionId === this.value.sessionId &&
        ['outcome_unknown', 'accepted'].includes(entry.status),
    );
  }
  needsAutomaticRead() {
    return sessionOps.needsAutomaticRead.call(this);
  }

  scheduleAutomaticRead() {
    return sessionOps.scheduleAutomaticRead.call(this);
  }

  publish(...args: Parameters<typeof sessionOps.publish>) {
    return sessionOps.publish.call(this, ...args);
  }

  reading() {
    return sessionOps.reading.call(this);
  }

  list() {
    return sessionOps.list.call(this);
  }

  observationUnavailable(...args: Parameters<typeof sessionOps.observationUnavailable>) {
    return sessionOps.observationUnavailable.call(this, ...args);
  }

  /** Only the host's validated original-Store SSE ready establishes observation again. */
  observationReady(...args: Parameters<typeof sessionOps.observationReady>) {
    return sessionOps.observationReady.call(this, ...args);
  }

  readFileCandidates(...args: Parameters<typeof sessionOps.readFileCandidates>) {
    return sessionOps.readFileCandidates.call(this, ...args);
  }

  setDraft(...args: Parameters<typeof sessionOps.setDraft>) {
    return sessionOps.setDraft.call(this, ...args);
  }

  createSession(...args: Parameters<typeof sessionOps.createSession>) {
    return sessionOps.createSession.call(this, ...args);
  }

  selectCreatedSession(...args: Parameters<typeof sessionOps.selectCreatedSession>) {
    return sessionOps.selectCreatedSession.call(this, ...args);
  }

  select(...args: Parameters<typeof sessionOps.select>) {
    return sessionOps.select.call(this, ...args);
  }

  retireDomainReads() {
    return sessionOps.retireDomainReads.call(this);
  }

  domainState(...args: Parameters<typeof sessionOps.domainState>) {
    return sessionOps.domainState.call(this, ...args);
  }

  /** Registration is synchronous; the wire cursor acknowledges invalidation only. */
  changed(...args: Parameters<typeof sessionOps.changed>) {
    return sessionOps.changed.call(this, ...args);
  }

  checkUnobservedStart() {
    return sessionOps.checkUnobservedStart.call(this);
  }

  hasObservedStart(...args: Parameters<typeof sessionOps.hasObservedStart>) {
    return sessionOps.hasObservedStart.call(this, ...args);
  }

  observeStartFailure(...args: Parameters<typeof sessionOps.observeStartFailure>) {
    return sessionOps.observeStartFailure.call(this, ...args);
  }

  /** Automatic reads preserve selection, drafts, panels, and activation ownership. */
  refresh(...args: Parameters<typeof sessionOps.refresh>) {
    return sessionOps.refresh.call(this, ...args);
  }

  readDomain(...args: Parameters<typeof sessionOps.readDomain>) {
    return sessionOps.readDomain.call(this, ...args);
  }

  refreshFullSnapshot() {
    return sessionOps.refreshFullSnapshot.call(this);
  }

  applySnapshot(...args: Parameters<typeof sessionOps.applySnapshot>) {
    return sessionOps.applySnapshot.call(this, ...args);
  }

  fileRecoveryRead?: AbortController;
  openFileRecovery() {
    return recoveryOps.openFileRecovery.call(this);
  }

  readFileRecoveryPoint(...args: Parameters<typeof recoveryOps.readFileRecoveryPoint>) {
    return recoveryOps.readFileRecoveryPoint.call(this, ...args);
  }

  chooseFileRecoveryScope(...args: Parameters<typeof recoveryOps.chooseFileRecoveryScope>) {
    return recoveryOps.chooseFileRecoveryScope.call(this, ...args);
  }

  selectSavedFileRecovery(...args: Parameters<typeof recoveryOps.selectSavedFileRecovery>) {
    return recoveryOps.selectSavedFileRecovery.call(this, ...args);
  }

  startFileRecovery(...args: Parameters<typeof recoveryOps.startFileRecovery>) {
    return recoveryOps.startFileRecovery.call(this, ...args);
  }

  publishFileRecoveryResult(...args: Parameters<typeof recoveryOps.publishFileRecoveryResult>) {
    return recoveryOps.publishFileRecoveryResult.call(this, ...args);
  }

  applyFileRecoverySession(...args: Parameters<typeof recoveryOps.applyFileRecoverySession>) {
    return recoveryOps.applyFileRecoverySession.call(this, ...args);
  }

  observeFileRecovery(...args: Parameters<typeof recoveryOps.observeFileRecovery>) {
    return recoveryOps.observeFileRecovery.call(this, ...args);
  }

  closePanel() {
    return recoveryOps.closePanel.call(this);
  }

  openSkills() {
    return recoveryOps.openSkills.call(this);
  }

  /** Retained prompt metadata is read-only. Selection preserves the original UI-only injection. */
  refreshMcpPromptCommands() {
    return recoveryOps.refreshMcpPromptCommands.call(this);
  }

  refreshSkillCommands() {
    return recoveryOps.refreshSkillCommands.call(this);
  }

  readSkills(...args: Parameters<typeof recoveryOps.readSkills>) {
    return recoveryOps.readSkills.call(this, ...args);
  }

  restoreCallers() {
    return recoveryOps.restoreCallers.call(this);
  }

  pendingCaller() {
    return recoveryOps.pendingCaller.call(this);
  }

  submitCaller(...args: Parameters<typeof recoveryOps.submitCaller>) {
    return recoveryOps.submitCaller.call(this, ...args);
  }

  lookupCaller(...args: Parameters<typeof recoveryOps.lookupCaller>) {
    return recoveryOps.lookupCaller.call(this, ...args);
  }

  cancelCallerRead() {
    return recoveryOps.cancelCallerRead.call(this);
  }

  clearCaller(...args: Parameters<typeof recoveryOps.clearCaller>) {
    return recoveryOps.clearCaller.call(this, ...args);
  }

  openRecovery() {
    return recoveryOps.openRecovery.call(this);
  }

  submitRecovery(...args: Parameters<typeof recoveryOps.submitRecovery>) {
    return recoveryOps.submitRecovery.call(this, ...args);
  }

  saveRecovery(...args: Parameters<typeof recoveryOps.saveRecovery>) {
    return recoveryOps.saveRecovery.call(this, ...args);
  }

  lookupRecovery(...args: Parameters<typeof recoveryOps.lookupRecovery>) {
    return recoveryOps.lookupRecovery.call(this, ...args);
  }

  cancelRecoveryRead() {
    return recoveryOps.cancelRecoveryRead.call(this);
  }

  pendingRecovery(...args: Parameters<typeof recoveryOps.pendingRecovery>) {
    return recoveryOps.pendingRecovery.call(this, ...args);
  }

  openStatus() {
    return recoveryOps.openStatus.call(this);
  }

  readContext(...args: Parameters<typeof managementOps.readContext>) {
    return managementOps.readContext.call(this, ...args);
  }

  manage(...args: Parameters<typeof managementOps.manage>) {
    return managementOps.manage.call(this, ...args);
  }

  saveManagement(...args: Parameters<typeof managementOps.saveManagement>) {
    return managementOps.saveManagement.call(this, ...args);
  }

  publishManagement(...args: Parameters<typeof managementOps.publishManagement>) {
    return managementOps.publishManagement.call(this, ...args);
  }

  openManagementRequests(...args: Parameters<typeof managementOps.openManagementRequests>) {
    return managementOps.openManagementRequests.call(this, ...args);
  }

  selectManagementRequest(...args: Parameters<typeof managementOps.selectManagementRequest>) {
    return managementOps.selectManagementRequest.call(this, ...args);
  }

  cancelManagementRead() {
    return managementOps.cancelManagementRead.call(this);
  }

  /** Viewing an original result never selects/forks/deletes a Session or cancels work. */
  lookupManagementRequest() {
    return managementOps.lookupManagementRequest.call(this);
  }

  performManagement(...args: Parameters<typeof managementOps.performManagement>) {
    return managementOps.performManagement.call(this, ...args);
  }

  finishSessionDeletion(...args: Parameters<typeof managementOps.finishSessionDeletion>) {
    return managementOps.finishSessionDeletion.call(this, ...args);
  }

  lookupManagement(...args: Parameters<typeof managementOps.lookupManagement>) {
    return managementOps.lookupManagement.call(this, ...args);
  }

  closeSessionDeletion() {
    return managementOps.closeSessionDeletion.call(this);
  }

  requestSessionDeletion(...args: Parameters<typeof managementOps.requestSessionDeletion>) {
    return managementOps.requestSessionDeletion.call(this, ...args);
  }

  confirmSessionDeletion() {
    return managementOps.confirmSessionDeletion.call(this);
  }

  updateSessionDeletion(...args: Parameters<typeof managementOps.updateSessionDeletion>) {
    return managementOps.updateSessionDeletion.call(this, ...args);
  }

  lookupSessionDeletion() {
    return managementOps.lookupSessionDeletion.call(this);
  }

  rewindBoundary(...args: Parameters<typeof managementOps.rewindBoundary>) {
    return managementOps.rewindBoundary.call(this, ...args);
  }

  includeExecution(...args: Parameters<typeof managementOps.includeExecution>) {
    return managementOps.includeExecution.call(this, ...args);
  }

  restoreMcp() {
    return managementOps.restoreMcp.call(this);
  }

  selectMcpOriginal(...args: Parameters<typeof managementOps.selectMcpOriginal>) {
    return managementOps.selectMcpOriginal.call(this, ...args);
  }

  readMcpTools(...args: Parameters<typeof managementOps.readMcpTools>) {
    return managementOps.readMcpTools.call(this, ...args);
  }

  restoreMcpConnections() {
    return managementOps.restoreMcpConnections.call(this);
  }

  selectMcpConnection(...args: Parameters<typeof managementOps.selectMcpConnection>) {
    return managementOps.selectMcpConnection.call(this, ...args);
  }

  requestMcpConnection(...args: Parameters<typeof mcpConnectionsOps.requestMcpConnection>) {
    return mcpConnectionsOps.requestMcpConnection.call(this, ...args);
  }

  lookupMcpConnection() {
    return mcpConnectionsOps.lookupMcpConnection.call(this);
  }

  restoreMcpReconnections() {
    return mcpConnectionsOps.restoreMcpReconnections.call(this);
  }

  openMcpReconnections() {
    return mcpConnectionsOps.openMcpReconnections.call(this);
  }

  closeMcpReconnections() {
    return mcpConnectionsOps.closeMcpReconnections.call(this);
  }

  selectMcpReconnection(...args: Parameters<typeof mcpConnectionsOps.selectMcpReconnection>) {
    return mcpConnectionsOps.selectMcpReconnection.call(this, ...args);
  }

  canReviewMcpReconnection(...args: Parameters<typeof mcpConnectionsOps.canReviewMcpReconnection>) {
    return mcpConnectionsOps.canReviewMcpReconnection.call(this, ...args);
  }

  reviewMcpReconnection(...args: Parameters<typeof mcpConnectionsOps.reviewMcpReconnection>) {
    return mcpConnectionsOps.reviewMcpReconnection.call(this, ...args);
  }

  currentReconnectionObservation(
    ...args: Parameters<typeof mcpConnectionsOps.currentReconnectionObservation>
  ) {
    return mcpConnectionsOps.currentReconnectionObservation.call(this, ...args);
  }

  confirmMcpReconnection(...args: Parameters<typeof mcpConnectionsOps.confirmMcpReconnection>) {
    return mcpConnectionsOps.confirmMcpReconnection.call(this, ...args);
  }

  lookupMcpReconnection() {
    return mcpConnectionsOps.lookupMcpReconnection.call(this);
  }

  openMcpSourceMutations() {
    return mcpConnectionsOps.openMcpSourceMutations.call(this);
  }

  closeMcpSourceMutations() {
    return mcpConnectionsOps.closeMcpSourceMutations.call(this);
  }

  selectMcpSourceMutation(...args: Parameters<typeof mcpConnectionsOps.selectMcpSourceMutation>) {
    return mcpConnectionsOps.selectMcpSourceMutation.call(this, ...args);
  }

  previewMcpSourceRemoval(...args: Parameters<typeof mcpConnectionsOps.previewMcpSourceRemoval>) {
    return mcpConnectionsOps.previewMcpSourceRemoval.call(this, ...args);
  }

  submitMcpSourceMutation(...args: Parameters<typeof mcpConnectionsOps.submitMcpSourceMutation>) {
    return mcpConnectionsOps.submitMcpSourceMutation.call(this, ...args);
  }

  lookupMcpSourceMutation() {
    return mcpConnectionsOps.lookupMcpSourceMutation.call(this);
  }

  restoreMcpSources() {
    return mcpConnectionsOps.restoreMcpSources.call(this);
  }

  openMcpSources() {
    return mcpConnectionsOps.openMcpSources.call(this);
  }

  get hasMcpAuth() {
    return Boolean(this.port.mcpAuth && this.port.callers);
  }
  openMcpAuth(...args: Parameters<typeof mcpSourcesOps.openMcpAuth>) {
    return mcpSourcesOps.openMcpAuth.call(this, ...args);
  }

  closeMcpAuth() {
    return mcpSourcesOps.closeMcpAuth.call(this);
  }

  selectMcpAuthOriginal(...args: Parameters<typeof mcpSourcesOps.selectMcpAuthOriginal>) {
    return mcpSourcesOps.selectMcpAuthOriginal.call(this, ...args);
  }

  requestMcpAuth(...args: Parameters<typeof mcpSourcesOps.requestMcpAuth>) {
    return mcpSourcesOps.requestMcpAuth.call(this, ...args);
  }

  lookupMcpAuth() {
    return mcpSourcesOps.lookupMcpAuth.call(this);
  }

  cancelMcpAuth() {
    return mcpSourcesOps.cancelMcpAuth.call(this);
  }

  closeMcpSources() {
    return mcpSourcesOps.closeMcpSources.call(this);
  }

  selectMcpSourceOriginal(...args: Parameters<typeof mcpSourcesOps.selectMcpSourceOriginal>) {
    return mcpSourcesOps.selectMcpSourceOriginal.call(this, ...args);
  }

  requestMcpSourceApprovalFromDirectory(
    ...args: Parameters<typeof mcpSourcesOps.requestMcpSourceApprovalFromDirectory>
  ) {
    return mcpSourcesOps.requestMcpSourceApprovalFromDirectory.call(this, ...args);
  }

  requestMcpSourceApproval(...args: Parameters<typeof mcpSourcesOps.requestMcpSourceApproval>) {
    return mcpSourcesOps.requestMcpSourceApproval.call(this, ...args);
  }

  lookupMcpSourceApproval() {
    return mcpSourcesOps.lookupMcpSourceApproval.call(this);
  }

  finishMcpDirectorySource(...args: Parameters<typeof mcpSourcesOps.finishMcpDirectorySource>) {
    return mcpSourcesOps.finishMcpDirectorySource.call(this, ...args);
  }

  openMcpTools(...args: Parameters<typeof mcpSourcesOps.openMcpTools>) {
    return mcpSourcesOps.openMcpTools.call(this, ...args);
  }

  selectMcpToolsSnapshot(...args: Parameters<typeof mcpSourcesOps.selectMcpToolsSnapshot>) {
    return mcpSourcesOps.selectMcpToolsSnapshot.call(this, ...args);
  }

  previousMcpToolsPage() {
    return mcpSourcesOps.previousMcpToolsPage.call(this);
  }

  selectMcpTool(...args: Parameters<typeof mcpSourcesOps.selectMcpTool>) {
    return mcpSourcesOps.selectMcpTool.call(this, ...args);
  }

  backMcpTools() {
    return mcpSourcesOps.backMcpTools.call(this);
  }

  selectMcpServerDetail(...args: Parameters<typeof mcpSourcesOps.selectMcpServerDetail>) {
    return mcpSourcesOps.selectMcpServerDetail.call(this, ...args);
  }

  openMcp() {
    return mcpSourcesOps.openMcp.call(this);
  }

  chooseMcp(...args: Parameters<typeof mcpSourcesOps.chooseMcp>) {
    return mcpSourcesOps.chooseMcp.call(this, ...args);
  }

  lookupMcp() {
    return mcpSourcesOps.lookupMcp.call(this);
  }

  savedSettingsOutcome<T extends TuiModelOutcome | TuiPermissionOutcome>(outcomes: T[]) {
    return (
      outcomes.find((outcome) => ['pending', 'outcome_unknown'].includes(outcome.status)) ??
      outcomes.at(-1)
    );
  }
  modelMatches(...args: Parameters<typeof preferencesOps.modelMatches>) {
    return preferencesOps.modelMatches.call(this, ...args);
  }

  modelOutcome() {
    return preferencesOps.modelOutcome.call(this);
  }

  ownsModelView(...args: Parameters<typeof preferencesOps.ownsModelView>) {
    return preferencesOps.ownsModelView.call(this, ...args);
  }

  readCheckpointModel(...args: Parameters<typeof preferencesOps.readCheckpointModel>) {
    return preferencesOps.readCheckpointModel.call(this, ...args);
  }

  openModels(...args: Parameters<typeof preferencesOps.openModels>) {
    return preferencesOps.openModels.call(this, ...args);
  }

  chooseModel(...args: Parameters<typeof preferencesOps.chooseModel>) {
    return preferencesOps.chooseModel.call(this, ...args);
  }

  lookupModel() {
    return preferencesOps.lookupModel.call(this);
  }

  permissionMatches(...args: Parameters<typeof preferencesOps.permissionMatches>) {
    return preferencesOps.permissionMatches.call(this, ...args);
  }

  permissionOutcome() {
    return preferencesOps.permissionOutcome.call(this);
  }

  ownsPermissionView(...args: Parameters<typeof preferencesOps.ownsPermissionView>) {
    return preferencesOps.ownsPermissionView.call(this, ...args);
  }

  openPermissions() {
    return preferencesOps.openPermissions.call(this);
  }

  /** Background facts do not replace the open panel's ownership of an in-flight save. */
  refreshPermissions(...args: Parameters<typeof preferencesOps.refreshPermissions>) {
    return preferencesOps.refreshPermissions.call(this, ...args);
  }

  readPermissionFacts(...args: Parameters<typeof preferencesOps.readPermissionFacts>) {
    return preferencesOps.readPermissionFacts.call(this, ...args);
  }

  choosePermission(...args: Parameters<typeof preferencesOps.choosePermission>) {
    return preferencesOps.choosePermission.call(this, ...args);
  }

  lookupPermission() {
    return preferencesOps.lookupPermission.call(this);
  }

  routeCommand(...args: Parameters<typeof commandsOps.routeCommand>) {
    return commandsOps.routeCommand.call(this, ...args);
  }

  loadOutput(...args: Parameters<typeof commandsOps.loadOutput>) {
    return commandsOps.loadOutput.call(this, ...args);
  }

  exportLoadedText() {
    return commandsOps.exportLoadedText.call(this);
  }

  loadAttachment(...args: Parameters<typeof commandsOps.loadAttachment>) {
    return commandsOps.loadAttachment.call(this, ...args);
  }

  recordRejectedInput(...args: Parameters<typeof commandsOps.recordRejectedInput>) {
    return commandsOps.recordRejectedInput.call(this, ...args);
  }

  recordInputRejection(...args: Parameters<typeof commandsOps.recordInputRejection>) {
    return commandsOps.recordInputRejection.call(this, ...args);
  }

  write(...args: Parameters<typeof commandsOps.write>) {
    return commandsOps.write.call(this, ...args);
  }

  send() {
    return commandsOps.send.call(this);
  }

  sendTask(...args: Parameters<typeof commandsOps.sendTask>) {
    return commandsOps.sendTask.call(this, ...args);
  }

  answer(...args: Parameters<typeof commandsOps.answer>) {
    return commandsOps.answer.call(this, ...args);
  }

  /** Escape from a question cancels that original execution, including a presented child. */
  cancelInteraction(...args: Parameters<typeof commandsOps.cancelInteraction>) {
    return commandsOps.cancelInteraction.call(this, ...args);
  }

  cancel() {
    return commandsOps.cancel.call(this);
  }

  lookup() {
    return commandsOps.lookup.call(this);
  }

  openExecutions(...args: Parameters<typeof commandsOps.openExecutions>) {
    return commandsOps.openExecutions.call(this, ...args);
  }

  jobTarget(...args: Parameters<typeof commandsOps.jobTarget>) {
    return commandsOps.jobTarget.call(this, ...args);
  }

  readExecution(...args: Parameters<typeof commandsOps.readExecution>) {
    return commandsOps.readExecution.call(this, ...args);
  }

  stopJob(...args: Parameters<typeof commandsOps.stopJob>) {
    return commandsOps.stopJob.call(this, ...args);
  }

  lookupJobStop(...args: Parameters<typeof commandsOps.lookupJobStop>) {
    return commandsOps.lookupJobStop.call(this, ...args);
  }

  dispose() {
    return commandsOps.dispose.call(this);
  }
}
