import { fileURLToPath } from 'node:url';
import { ClientError, type SessionView } from '@kite-ai/client';
import type { DesktopSnapshot } from '../../src/controller';
import type {
  NativeDirectory,
  NativeExecutionObservation,
  NativeRequest,
} from '../../src/native-bridge';
import { recentHistoryAfterSeq } from '../../src/native-bridge';
import { isProjectlessWorkspace, projectlessWorkspaceLabel } from '../../src/native-projectless';
import { nativeReadDeadline } from '../../src/native-read-deadline';
import { type NativeToolExecution, nativeShellExitCode } from '../../src/tool-messages-bridge';
import type { NativeWorkspaceChangeScope } from '../../src/workspace-changes-bridge';
import type { NativeAnswerJournal } from '../answer-journal';
import { nativeConversationOpening, verifyNativeConversationWindow } from '../conversation-window';
import {
  mergeNativeModelRetryHistory,
  modelRetryHistoryFloor,
  readNativeModelRetryHistory,
} from '../model-retry-history';
import { readSessionMarkdown } from '../session-markdown';
import { observeProjectRoot } from './contracts';
import type { NativeCaller } from './core';
import { sidebarPages } from './sidebar-pages';

export function requireCaller(this: NativeCaller) {
  if (!this.callerJournal) throw new ClientError('caller_storage_unavailable');
  return this.callerJournal;
}

export function requireAnswers(this: NativeCaller) {
  if (!this.answerJournal) throw new ClientError('answer_storage_unavailable');
  return this.answerJournal;
}

export function requirePrivateData(this: NativeCaller) {
  if (!this.privateData) throw new ClientError('draft_storage_unavailable');
  return this.privateData;
}

export function changed(this: NativeCaller) {
  if (!this.closed) this.emit({ generation: this.generation, kind: 'changed' });
}

export function resetEditedHistory(this: NativeCaller) {
  this.historyEpoch++;
  this.historyResume.clear();
  this.closeRecentHistory();
  this.historyHead = undefined;
  this.previewRead?.abort.abort();
  this.messageRead?.abort.abort();
}

export function refreshAcceptedEdit(this: NativeCaller, sessionId: string) {
  if (this.selected !== sessionId) return;
  this.admissionView = undefined;
  if (this.observer) this.scheduleSelectionRefresh(this.observer.signal);
}

export function refreshSelectedPermissionMode(this: NativeCaller) {
  const reading = this.controller.refreshSelectedPermissionMode();
  this.changed();
  void reading.catch(() => {}).finally(() => this.changed());
}

export function assertGeneration(this: NativeCaller, generation: number) {
  if (this.closed || generation !== this.generation)
    throw new ClientError('native_generation_changed');
}

export function sessionDirectoryScope(this: NativeCaller, sessionId: string) {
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

export async function copySessionMarkdown(
  this: NativeCaller,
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

export function requireSidebarDirectory(
  this: NativeCaller,
  scope: {
    generation: number;
    expectedStoreId: string;
  },
): NativeDirectory {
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

export function requireSidebarSession(
  this: NativeCaller,
  scope: {
    generation: number;
    expectedStoreId: string;
    sessionId: string;
  },
): NativeDirectory['sessions'][number] {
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

export function sidebarChanged(this: NativeCaller, storeId: string) {
  if (this.directory?.storeId !== storeId) return;
  if (
    this.directory.paging &&
    this.directoryState()?.sessionSidebar?.entries.some(
      (entry) =>
        !entry.archived &&
        (entry.pinned || entry.sectionId) &&
        !this.directorySessionIndexes.has(entry.sessionId),
    )
  )
    this.scheduleDirectoryRefresh();
  this.changed();
}

export function workspaceFolderPath(
  this: NativeCaller,
  request: Extract<
    NativeRequest,
    { method: 'workspace.openFolder' | 'workspace.openProjectFolder' }
  >,
): string {
  this.assertGeneration(request.generation);
  const observed = this.workspaceObservation;
  if (request.method === 'workspace.openProjectFolder') {
    const { workspaceId, expectedStoreId } = request;
    if (
      !this.localFileReferences ||
      this.directoryUnavailable ||
      this.observationUnavailable ||
      observed?.generation !== request.generation ||
      observed.storeId !== expectedStoreId ||
      this.client.serverInfo?.storeId !== expectedStoreId ||
      this.directory?.storeId !== expectedStoreId ||
      isProjectlessWorkspace(workspaceId)
    )
      throw new ClientError('workspace_folder_unavailable');
    const project = this.directory.workspaces.find(({ id }) => id === workspaceId);
    const uri = project?.rootUri;
    if (project?.rootUnavailable || !uri?.startsWith('file:'))
      throw new ClientError('workspace_folder_unavailable');
    return fileURLToPath(uri);
  }
  const snapshot = this.messageReadSnapshot();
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
  const workspace = observed.workspaces.find(({ id }) => id === snapshot.view.session.workspaceId);
  if (workspace && request.executionRootRevision?.startsWith('activity-')) {
    const root = this.activityCheckouts.resolve(
      {
        generation: request.generation,
        viewSelection: request.viewSelection,
        storeId: observed.storeId,
        sessionId: snapshot.view.session.id,
        workspaceId: workspace.id,
      },
      workspace.rootUri,
      request.executionRootRevision,
      this.workspaceChanges.selectedOverview()?.executionRootEpoch,
    );
    return fileURLToPath(root.rootUri);
  }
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

export function selectScope(this: NativeCaller, sessionId: string) {
  const snapshot = this.controller.snapshot;
  if (!snapshot || this.selected !== sessionId || snapshot.sessionId !== sessionId)
    throw new ClientError('native_selection_changed');
  return snapshot;
}

// Only the currently active project needs a prewarm request. Cancelling
// this observation does not cancel any Service-owned connection.
export async function warmWorkspaceMcp(caller: NativeCaller, storeId: string, workspaceId: string) {
  if (caller.closed || caller.client.serverInfo?.storeId !== storeId) return;
  const previous = caller.mcpWarmup;
  if (
    previous?.storeId === storeId &&
    previous.workspaceId === workspaceId &&
    previous.historyEpoch === caller.historyEpoch
  )
    return;
  previous?.abort.abort();
  caller.mcpWarmup = undefined;
  if (isProjectlessWorkspace(workspaceId)) return;
  const abort = new AbortController();
  caller.mcpWarmup = { storeId, workspaceId, historyEpoch: caller.historyEpoch, abort };
  try {
    await caller.client.getPluginReadiness(workspaceId, storeId, {
      warmOnly: true,
      signal: AbortSignal.any([abort.signal, AbortSignal.timeout(3200)]),
    });
  } catch {
    if (caller.mcpWarmup?.abort === abort) caller.mcpWarmup = undefined;
  }
}

export function activateSelectedSession(
  this: NativeCaller,
  sessionId: string,
): Promise<DesktopSnapshot | undefined> {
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
  void reading.then(
    (snapshot) => {
      if (
        this.selectionActivation?.key === key &&
        !this.observationUnavailable &&
        snapshot &&
        !snapshot.workspaceUnavailable
      )
        void warmWorkspaceMcp(this, snapshot.view.storeId, snapshot.view.session.workspaceId);
    },
    () => {},
  );
  return reading;
}

export function closeRecentHistory(this: NativeCaller) {
  this.recentHistory?.abort.abort();
  this.recentHistory = undefined;
}

export function prepareRecentHistory(
  this: NativeCaller,
  view: SessionView,
  originalGeneration?: number,
) {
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
  const activation = this.activation;
  const cursor = view.snapshotCursor;
  if (
    canResume &&
    originalGeneration !== undefined &&
    activation?.selection === read.selection &&
    activation.sessionId === session.id &&
    view.storeId === this.client.serverInfo?.storeId &&
    !this.observationUnavailable &&
    !session.parentSessionId
  ) {
    // Reuse the original selection view before permissions, Git and draft
    // preparation finish. This confirmation never installs an observed row.
    void this.historyResume
      .unchangedCursor(
        this.client,
        key,
        view.storeId,
        session.id,
        session.nextSeq,
        cursor,
        AbortSignal.any([read.abort.signal, AbortSignal.timeout(8000)]),
      )
      .then((saved) => {
        if (
          !saved ||
          this.recentHistory !== read ||
          read.abort.signal.aborted ||
          this.activation !== activation ||
          this.observationUnavailable ||
          this.selection !== read.selection ||
          this.historyEpoch !== read.epoch ||
          this.selected !== session.id ||
          (this.historyHead?.selection === read.selection &&
            BigInt(this.historyHead.cursor) > BigInt(cursor))
        )
          return;
        this.emit({
          kind: 'history.checked',
          generation: this.generation,
          storeId: view.storeId,
          sessionId: session.id,
          viewSelection: read.selection,
          historyEpoch: read.epoch,
          activationId: activation.id,
          contextSelectionId: session.contextSelectionId,
          upperSeq: session.nextSeq,
          cursor: saved,
        });
      })
      .catch(() => {}); // Ordinary selection and history verification remain authoritative.
  }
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
            (message.role === 'assistant' || message.role === 'user') && message.content.length > 0,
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

export function openingSnapshot(this: NativeCaller) {
  const opening = this.openingHistory;
  return !this.observationUnavailable &&
    opening?.selection === this.selection &&
    opening.epoch === this.historyEpoch &&
    opening.snapshot.sessionId === this.selected
    ? opening.snapshot
    : undefined;
}

export function prepareWorkspaceBranch(
  this: NativeCaller,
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
      if (this.generation === generation && this.selection === view && this.selected === sessionId)
        await this.workspaceChanges.prepareSelectedBranch();
    })(),
    milliseconds,
  ).catch(() => {});
}

export async function worktreeChanges(
  this: NativeCaller,
  scope: NativeWorkspaceChangeScope,
  signal?: AbortSignal,
) {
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

export function writableScope(this: NativeCaller, sessionId: string) {
  const snapshot = this.selectScope(sessionId);
  if (snapshot.view.session.parentSessionId !== null)
    throw new ClientError('child_session_readonly');
  return snapshot;
}

export async function finishQueueSelectionRefresh(
  this: NativeCaller,
  stillSelected: () => boolean,
) {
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

export function assertDraftAssociationLive(this: NativeCaller, sessionId: string) {
  if (this.wasSelectionDeleted(sessionId)) throw new ClientError('draft_association_unavailable');
}

export function wasSelectionDeleted(this: NativeCaller, sessionId: string) {
  return (
    this.removedSelection?.sessionId === sessionId &&
    this.removedSelection.storeId === this.client.serverInfo?.storeId
  );
}

export function retainedLocalDraftView(this: NativeCaller, sessionId: string) {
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

export function availableWorkspaceScope(this: NativeCaller, sessionId: string) {
  const snapshot = this.writableScope(sessionId);
  if (snapshot.workspaceUnavailable) throw new ClientError('workspace_identity_unavailable');
  return snapshot;
}

export function messageReadSnapshot(this: NativeCaller) {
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

export function releaseReads(
  this: NativeCaller,
  includeGlobalSettings = true,
  switchingSession = false,
) {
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
    this.mcpWarmup?.abort.abort();
    this.mcpWarmup = undefined;
    this.pluginDraftWorkspaceId = undefined;
    this.pluginDraftWorkspaceCheck = undefined;
    this.pluginDraftSelection++;
  }
  this.extensions.release();
  this.jobOutput.release();
  this.fileChanges.release();
  this.workspaceChanges.releaseSelection(switchingSession);
  this.toolMessages.release(switchingSession);
  this.imageReads.release();
  this.interactionHistory.release();
  this.closeRecentHistory();
  this.previewRead?.abort.abort();
  this.messageRead?.abort.abort();
  this.messageRead = undefined;
  this.outputReads.release();
  this.trajectory.release();
  this.inputReads.release();
  this.attachmentReads.release();
  this.inputDirectory?.abort.abort();
  this.context.release();
  this.recovery.release();
  this.fileRecovery.release();
  this.sessions.release();
  if (switchingSession) {
    if (this.selected) this.historyWatch?.depart(this.selected);
    this.historyResume.hold(this.observedMessages);
  }
  this.observedMessages.clear();
  if (!switchingSession) this.historyResume.clear();
}

export function invalidateDirectory(this: NativeCaller, clear = false) {
  this.projectPageAbort?.abort();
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

export function applyDirectoryMessageActivity(
  this: NativeCaller,
  sessions: NativeDirectory['sessions'],
) {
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

export function scheduleMessageActivity(this: NativeCaller) {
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

export function directoryState(this: NativeCaller): NativeDirectory | undefined {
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

function checkWorkspaceIdentities(workspaces: readonly { id: string }[]) {
  if (
    workspaces.some(({ id }) =>
      /^projectless-(?:[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}|st_s_[a-f0-9]{64})$/.test(
        id,
      ),
    )
  )
    throw new ClientError('projectless_workspace_unavailable');
}

async function allDirectorySessions(
  client: NativeCaller['client'],
  signal: AbortSignal,
  onSnapshot?: (cursor: string) => void,
): Promise<NativeDirectory['sessions']> {
  if (!client.serverInfo!.capabilities.includes('session_directory_activity'))
    return client.listAllSessions({ signal });
  return (await client.listAllSessionDirectory({ signal, onSnapshot })).map((item) => ({
    ...item.session,
    activity: item.activity,
    ...(item.worktreeSource ? { worktreeSource: item.worktreeSource } : {}),
  }));
}

export async function readSidebarSearchDirectory(this: NativeCaller): Promise<NativeDirectory> {
  const generation = this.generation;
  const storeId = this.client.serverInfo!.storeId!;
  const signal = AbortSignal.timeout(15_000);
  const [registered, sessions] = await Promise.all([
    this.client.listAllWorkspaces({ signal }),
    allDirectorySessions(this.client, signal),
  ]);
  this.assertGeneration(generation);
  if (storeId !== this.client.serverInfo?.storeId || this.observationUnavailable)
    throw new ClientError('directory_identity_conflict');
  const directory = this.directoryState();
  checkWorkspaceIdentities(registered);
  const display = new Map(directory?.workspaces.map(({ id, name }) => [id, name]));
  const workspaces = registered.map((workspace) => ({
    ...workspace,
    name: isProjectlessWorkspace(workspace.id)
      ? projectlessWorkspaceLabel
      : (display.get(workspace.id) ?? workspace.name),
  }));
  return { ...directory, storeId, workspaces, sessions, paging: undefined };
}

export async function readDirectory(
  this: NativeCaller,
  incremental = false,
): Promise<NativeDirectory> {
  const generation = this.generation,
    epoch = this.directoryEpoch;
  const storeId = this.client.serverInfo!.storeId!;
  const pager = sidebarPages(this);
  if (incremental && pager && this.directory?.storeId === storeId && !this.directoryUnavailable) {
    const abort = new AbortController();
    this.projectPageAbort = abort;
    try {
      const update = await pager.readProjectPage(this.client, this.directory, abort.signal);
      this.assertGeneration(generation);
      abort.signal.throwIfAborted();
      if (
        epoch !== this.directoryEpoch ||
        this.client.serverInfo?.storeId !== storeId ||
        sidebarPages(this) !== pager ||
        this.directory?.storeId !== storeId
      )
        throw new ClientError('directory_identity_conflict');
      if (update) {
        const updated = update.apply(this.directory);
        const selected = this.controller.snapshot?.view.session;
        if (selected?.deletedAt === null && !updated.sessions.some((row) => row.id === selected.id))
          updated.sessions.push(selected);
        this.directorySessionIndexes = new Map(
          updated.sessions.map((row, index) => [row.id, index]),
        );
        updated.paging.revision = ++this.directoryRevision;
        this.directory = {
          ...updated,
          sessions: this.applyDirectoryMessageActivity(updated.sessions),
        };
        return this.directory;
      }
    } finally {
      if (this.projectPageAbort === abort) this.projectPageAbort = undefined;
    }
  }
  if (this.directoryRead?.generation === generation && this.directoryRead.epoch === epoch) {
    const reading = this.directoryRead;
    if (!incremental) return reading.promise;
    await reading.promise;
    this.assertGeneration(generation);
    if (epoch !== this.directoryEpoch) throw new ClientError('directory_observation_changed');
    return this.readDirectory();
  }
  const abort = new AbortController();
  const snapshot = async (): Promise<NativeDirectory> => {
    const revision = this.directoryRevision;
    const selected = this.controller.snapshot?.view.session;
    const namedIds = pager
      ? this.directoryState()
          ?.sessionSidebar?.entries.filter(
            (entry) => !entry.archived && (entry.pinned || entry.sectionId),
          )
          .map((entry) => entry.sessionId)
      : undefined;
    // A confirmed archive deletion uses the normal directory observation, even off page.
    const target = this.archiveDeletion;
    if (
      target?.generation === generation &&
      target.expectedStoreId === storeId &&
      namedIds &&
      !namedIds.includes(target.sessionId)
    )
      namedIds.push(target.sessionId);
    const page = pager
      ? await pager.read(this.client, storeId, selected, abort.signal, namedIds)
      : undefined;
    const registeredWorkspaces =
      page?.workspaces ??
      (await this.client.listAllWorkspaces({
        signal: abort.signal,
      }));
    checkWorkspaceIdentities(registeredWorkspaces);
    const projectRoots = this.localFileReferences
      ? Promise.all(registeredWorkspaces.map(observeProjectRoot))
      : registeredWorkspaces;
    let snapshotCursor = page?.snapshotCursor;
    let sessions =
      page?.sessions ??
      (await allDirectorySessions(this.client, abort.signal, (cursor) => {
        snapshotCursor = cursor;
      }));
    if (
      page &&
      selected?.deletedAt === null &&
      registeredWorkspaces.some(({ id }) => id === selected.workspaceId) &&
      !sessions.some(({ id }) => id === selected.id)
    )
      sessions = [...sessions, selected];
    const workspaces: NativeDirectory['workspaces'] = await projectRoots;
    this.assertGeneration(generation);
    abort.signal.throwIfAborted();
    if (epoch !== this.directoryEpoch || this.client.serverInfo?.storeId !== storeId)
      throw new ClientError('directory_identity_conflict');
    // A continuation published while this snapshot was being assembled. Never
    // replace its rows with an older directory or discard unrelated changes.
    if (pager && revision !== this.directoryRevision) return snapshot();
    const observed = snapshotCursor === undefined ? undefined : BigInt(snapshotCursor);
    this.directorySnapshotCursor = observed;
    this.directorySessionIndexes = new Map(sessions.map((session, index) => [session.id, index]));
    for (const [id, cursor] of this.directoryNewSessions)
      if (
        (!page || this.directorySessionIndexes.has(id)) &&
        (observed === undefined || cursor <= observed)
      )
        this.directoryNewSessions.delete(id);
    for (const [id, activity] of this.directoryMessageActivity)
      if (
        (!page && observed === undefined) ||
        (observed !== undefined &&
          activity.cursor <= observed &&
          (!page || this.directorySessionIndexes.has(id))) ||
        (!page && !this.directorySessionIndexes.has(id) && !this.directoryNewSessions.has(id))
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
      ...(page ? { paging: { ...page.paging, revision: ++this.directoryRevision } } : {}),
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
          const name = this.workspaceNamePreferences.read(JSON.stringify([storeId, workspace.id]));
          if (name) this.workspaceDisplayNames.set(workspace.id, name);
        } catch {
          // A failed preference read leaves the registered name available.
        }
      }
    }
    this.directoryUnavailable = false;
    this.conversation.refreshFirstRun(this.directory);
    this.workspaceObservation = { generation, storeId, workspaces };
    this.workspaceChanges.initializeProjects(workspaces, this.localFileReferences);
    if (this.localFileReferences) this.workspaceChanges.selectedOverview();
    if (rootAvailabilityChanged && this.observer)
      this.scheduleSelectionRefresh(this.observer.signal);
    return this.directory;
  };
  const promise = snapshot().catch((error) => {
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

export function scheduleDirectoryRefresh(this: NativeCaller) {
  if (!this.directoryEnabled || this.closed) return;
  this.directoryRefreshRequested = true;
  if (this.directoryRefreshing || this.directoryRefreshTimer) return;
  // A direct read may have started before the new selection or layout. Join it
  // first and ensure one successor observes the newly named rows.
  this.directoryRefreshRequested = !!this.directoryRead;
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

export function scheduleRefresh(this: NativeCaller, signal: AbortSignal) {
  this.scheduleDirectoryRefresh();
  this.scheduleSelectionRefresh(signal);
}

export function reconcilePlanModeExit(this: NativeCaller, executionId: string, terminal = false) {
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

export function resetModelRetryHistory(this: NativeCaller) {
  this.modelRetryHistory?.abort.abort();
  this.modelRetryHistory = undefined;
}

export function usesRecentHistory(this: NativeCaller, view: SessionView) {
  return (
    this.client.serverInfo?.capabilities.includes('session_state') &&
    this.client.serverInfo.capabilities.includes('message_changes') &&
    recentHistoryAfterSeq(view.session.nextSeq)
  );
}

export function startModelRetryHistoryAfterPage(this: NativeCaller, view: SessionView) {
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
    const current =
      this.modelRetryHistory?.epoch === ready.epoch
        ? this.modelRetryHistory.view
        : this.messageReadSnapshot()?.view;
    if (current?.session.id === view.session.id && current.storeId === view.storeId)
      this.observedModelRetryHistory(current);
  });
}

export function observedModelRetryHistory(
  this: NativeCaller,
  view: SessionView,
): readonly NativeToolExecution[] {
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
  if (!this.client.serverInfo?.capabilities.includes('trajectory')) {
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
  const floor = modelRetryHistoryFloor(view.executions, this.observedMessages);
  const historyCanStart =
    !this.usesRecentHistory(view) ||
    (this.modelRetryHistoryReady?.selection === selection &&
      this.modelRetryHistoryReady.epoch === epoch);
  if (floor && historyCanStart && !owner.reading && owner.floor !== floor) {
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

export function observeExecution(this: NativeCaller, view: SessionView) {
  if (view.session.id !== this.selected || view.storeId !== this.client.serverInfo?.storeId) return;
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
      ...(execution.kind === 'model' && {
        rootWorkCommandId: execution.rootWorkCommandId,
        rootWorkSeq: execution.rootWorkSeq,
      }),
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
    sessionUsage: view.sessionUsage,
  };
  this.executionObservation = history.length
    ? {
        ...observation,
        executions: mergeNativeModelRetryHistory(history, observation.executions),
      }
    : observation;
  // The selected observation now owns this session's Run facts.
  this.conversation.resetFirstRun(observation.sessionId);
  this.changed();
}

export function scheduleExecutionRefresh(this: NativeCaller, signal: AbortSignal, cursor: string) {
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

export function environmentChildScope(this: NativeCaller) {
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

export function resumingSelection(this: NativeCaller) {
  return (
    !this.observationUnavailable &&
    this.resumedSelection?.selection === this.selection &&
    this.resumedSelection.historyEpoch === this.historyEpoch
  );
}

export function environmentSnapshot(
  this: NativeCaller,
  retainDuringRefresh = true,
): DesktopSnapshot | undefined {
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

export function environmentStopAuthorization(this: NativeCaller) {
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

export function scheduleSelectionRefresh(this: NativeCaller, signal: AbortSignal) {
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

export async function drainRefresh(this: NativeCaller, followSuccessors = false) {
  do {
    const pending = this.refreshing;
    await pending;
    if (this.refreshing === pending) this.refreshing = undefined;
  } while (followSuccessors && this.refreshing);
}
