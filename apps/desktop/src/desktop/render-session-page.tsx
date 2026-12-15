import { questionDraftKey } from '@kite-ai/ui';
import {
  Button as DesktopButton,
  MessageEditButton,
  MessageForkButton,
  NativeButton,
  outputLibraryFileKey,
  SessionPage,
} from '@kite-ai/ui/desktop';
import { createContext, Fragment } from 'react';
import { BrowserAnnotationCards } from '../browser-annotation-cards';
import { inputImageCount } from '../input-images-bridge';
import { editableUserMessage } from '../message-edit';
import { NativeApprovalFeedback } from '../native-approval-feedback';
import type { NativeResult } from '../native-bridge';
import { NativeDiagnostic } from '../native-diagnostics';
import { NativeExtensions } from '../native-extensions';
import { NativeFilePreviewStatus } from '../native-file-preview-status';
import { NativeToast } from '../native-message';
import { readNativeReasoning } from '../native-model-output';
import { NativeModelPicker } from '../native-model-picker';
import { NativeOutputLibrary } from '../native-output-library';
import { NativePluginsPage } from '../native-plugins-page';
import { isProjectlessWorkspace } from '../native-projectless';
import { renderNativeReasoning } from '../native-reasoning';
import { NativeTurnDiff, TurnDiffSource } from '../native-turn-diff';
import { NativeWebSearchActivity } from '../native-web-search-evidence';
import { VisualSession } from '../visualize/session';
import type { createPageOptions } from './create-page-options';
import { sessionPanelProps } from './session-panel-props';
import { imageScope, NativePlanReviewMessage, pendingModelDisplay } from './shared';
import type { useConversationInput } from './use-conversation-input';
import type { useConversationSummary } from './use-conversation-summary';
import type { useDesktopNavigation } from './use-desktop-navigation';
import type { useDesktopState } from './use-desktop-state';
import type { useDesktopWorkspace } from './use-desktop-workspace';
import type { useFirstSubmission } from './use-first-submission';
import type { useMessagePresentation } from './use-message-presentation';
import type { useSessionSelection } from './use-session-selection';
import type { useTranscript } from './use-transcript';

// A live Run can block edits without invalidating saved message bodies and attachments.
const EditBlockReason = createContext<string | undefined>(undefined);

export function renderSessionPage(
  desktopState: ReturnType<typeof useDesktopState>,
  sessionSelection: ReturnType<typeof useSessionSelection>,
  workspaceView: ReturnType<typeof useDesktopWorkspace>,
  conversationSummary: ReturnType<typeof useConversationSummary>,
  navigationActions: ReturnType<typeof useDesktopNavigation>,
  firstSubmissionFlow: ReturnType<typeof useFirstSubmission>,
  conversationInput: ReturnType<typeof useConversationInput>,
  transcriptView: ReturnType<typeof useTranscript>,
  messagePresentation: ReturnType<typeof useMessagePresentation>,
  pageOptions: ReturnType<typeof createPageOptions>,
) {
  const {
    directory,
    sessionSearch,
    nativeWindow,
    sidebarHost,
    searchHost,
    sessionHeaderHost,
    hideSessionPanels,
    preparationPage,
    utilityView,
    firstSubmission,
    worktreeInSession,
    selected,
    preparing,
    firstWorktreeOwnsPreparation,
    state,
    settingsOpen,
    historyState,
    historyObservation,
    resolvedChoice,
    frame,
    cachedComposer,
    showOperationMessage,
    viewIntent,
    reasoningBodies,
    history,
    bridge,
    generation,
    diagnostics,
    inputErrorMessage,
    draftPersistenceMessage,
    operationMessage,
    currentToast,
    dismissInputError,
    dismissDraftPersistenceError,
    dismissOperationMessage,
    directoryRemovalFeedback,
    approvalPresentation,
    messages,
    draftOwner,
    noteDraftStates,
    browserNotes,
    imageDrafts,
    pending,
    removingWorkspace,
    directoryObservation,
    setWorkspaceNameTarget,
    workspaceRemovalResults,
    sessionMutationPending,
    sidebarPending,
    pendingSessionMutationIds,
    sectionPending,
    sidebarFlights,
    setSessionSection,
    sessionMutationResults,
    newWorkspace,
    boundWorktreeDraft,
    preparationBranch,
    targetBranch,
    newWorktree,
    worktreeAvailable,
    targetWorktreeBranch,
    worktreeBranchUnavailable,
    setNewWorktree,
    setTargetWorktreeBranch,
    firstWorktreePending,
    contextBusy,
    projectless,
    setTargetBranch,
    newBranch,
    primaryUtility,
    libraryView,
    setLibraryView,
    setLibraryOpen,
    marketplaceBrowse,
    pluginNavigation,
    pluginBackLink,
    setPluginBackLink,
    pluginSettingsOrigin,
    setPluginSettingsRoute,
    setSettingsOpen,
    worktreeExitPending,
    toolsOpen,
    setToolsOpen,
    worktreeExitNotice,
    draftCache,
    queueFocusKey,
    noteSaveError,
    planModes,
    modelSnapshots,
    newImageScope,
    newTextScope,
    preparationAttachmentReadError,
    newDraftSessionId,
    sending,
    worktreeSendBlocked,
    confirmFullPermission,
    setNewPermission,
    newModelRevision,
    preparationReadsReady,
    settingsRevision,
    newChoice,
    setNewChoice,
    setNewModelReady,
    subscribeEditor,
    editorDraft,
    draft,
    loadedPlanModes,
    changeCurrentPermission,
    preparedModels,
    modelChoices,
    choiceChanged,
    setResolvedChoice,
    readLifecycle,
    draftRevision,
    consumedDraft,
    webLinkRequest,
    setWebLinkRequest,
  } = desktopState;
  const { report, isCurrentRead, refresh, readDirectory, exitWorktree } = sessionSelection;
  const {
    pendingSession,
    selection,
    pendingReading,
    runMessages,
    toolMessages,
    fileTargets,
    waitingForPlanReview,
    choiceIdentity,
    displayedSelection,
    childNavigationAvailable,
    executionUnconfirmed,
    compressionActive,
    executionObservation,
    selectionHandoff,
    outputFiles,
    libraryPreview,
    inputQueue,
    executionOwner,
    unfinishedJobs,
    unknownJobs,
    activeInputRun,
    registerPlanDocument,
    preparedPermission,
    planMode,
    activeExecutionRun,
    manualCompressionObserved,
    waitingForAskUser,
    scopedActiveRun,
    manualCompressionSubmitting,
    planScope,
    permissionChanging,
    nextModelReady,
    draftViewReady,
    sessionLoading,
    manualCompressionStarting,
    sessionUnavailable,
    nextModelObserved,
    choiceKey,
    choiceViewIntent,
    libraryPreviewTarget,
  } = workspaceView;
  const {
    retainedChangesPreview,
    conversationDomScope,
    reasoningAccessEpoch,
    domMembership,
    historyMetadataLoading,
    onOpeningNeedsHistory,
    onConversationPresented,
    replyDisplayScope,
    cacheMetrics,
    summaryWorkspace,
    openSummaryFolder,
    displayedContextUsage,
    contextUsageLoading,
    usageLoadingAvailable,
  } = conversationSummary;
  const {
    prepareConversation,
    requestAddWorkspace,
    removeWorkspace,
    openSessionDialog,
    manageSidebarSection,
    updateSessionSidebar,
    sidebarSessionTarget,
    forkSidebarSession,
    copySidebarSessionMarkdown,
    lookupDirectorySessionMutation,
    lookupWorkspaceRemoval,
    openSettings,
    openScheduledTasks,
    openPlugins,
    openOutputLibrary,
    openConversation,
    chooseWorkspace,
    addWorkspace,
    chooseProjectless,
    changeScheduledDetail,
    openLibraryFile,
    tryPluginExample,
    showConversationPage,
    write,
    stopCurrentRun,
    promptReferenceCache,
    referenceRevision,
    unavailableDraftReferences,
    searchPromptReferences,
    changeNewDraft,
    changeSessionPlanMode,
    changePlanMode,
    changeDraft,
    permissionHistoryReady,
    permissionRequest,
    closeLibraryPreview,
  } = navigationActions;
  const { sendFirst, compactCurrentSession } = firstSubmissionFlow;
  const {
    firstSidebarSelection,
    firstVisible: inputVisible,
    visibleFirstPreparation,
    firstSaved,
    firstWorktreeVisible,
    rejectedInputs,
    pendingInputModels,
    canCompose,
    editorScope,
    acceptedEditMessageId,
    messageEditor,
    pendingReplyId,
    transcript,
    approvalReadEpoch,
    approvalReadIntent,
    worktreeExitTarget,
    hasPendingInteraction,
    pendingPlanReviews,
    hasPendingRootInteraction,
    showingToolApproval,
    cancelCurrentRunDisabled,
    worktreeStopCommand,
    sendLoading,
    sendInput,
    cancelCurrentRunBusinessDisabled,
    localWorktreeExit,
    hasPendingRootBusinessInteraction,
    displayedPermission,
    hasPermissionDisplay,
    currentSendLabel,
  } = conversationInput;
  const firstVisible = firstSubmission && inputVisible;
  const {
    sidebarWorkspaces,
    firstHeaderTitle,
    agentGroups,
    forkDivider,
    historyIncludesPlanReview,
    waitingForFirstReplyBody,
    waitingForFirstToolRows,
    waitingForRecentToolRows,
    messagesById,
    pendingTraceToolTurns,
    standaloneAgentWait,
    waitingForAgents,
    scheduledTaskProps,
    scheduledDetailId,
    interactionCards,
    anchoredPlanReviews,
    renderInteraction,
    grantDialog,
    manageGrants,
    renderSessionTools,
  } = transcriptView;
  const {
    windowsTitlebar,
    renderNativeMessage,
    openNativeWebLink,
    renderNativeAttachments,
    isEditingMessage,
    forkToQuery,
    messageForkPending,
    editBlockReason,
    canForkMessage,
    canForkReply,
    sessionMutationUnsettled,
    forkFromMessage,
    renderNativeTools,
    openResultChild,
    historyEntryFacts,
    plainHistoryFacts,
    pretextSearchReaders,
    visibleComposerDraft,
    visibleComposerAttachments,
    preparationComposerDraft,
    worktreeRetryFormId,
    worktreeRetryCommand,
    worktreeContinueSubmit,
    worktreeActionDisabled,
    preparationComposerAttachments,
    preparationComposerReadOnly,
    preparationSendReadGated,
    preparationSendDisabled,
  } = messagePresentation;
  const {
    restoreInteractiveConversation,
    settingsSnapshot,
    composerPreviewScope,
    sendContentBlocked,
  } = pageOptions;

  const connectPlugin = (pluginId: string, origin: HTMLElement, insert: () => boolean) => {
    const { generation, storeId, workspaceId, pluginMcpSessionId } = settingsSnapshot;
    if (!storeId || settingsOpen) return;
    pluginSettingsOrigin.current = origin;
    desktopState.setPluginConnection({
      pluginId,
      insert,
      scope: { generation, storeId, workspaceId, pluginMcpSessionId },
    });
    setPluginSettingsRoute({
      storeId,
      generation,
      workspaceId,
      target: { kind: 'connect', id: pluginId },
    });
    setSettingsOpen(true);
  };

  const sessionPage = (
    <SessionPage
      key={directory?.storeId ?? 'connecting'}
      renderTurnDiff={(turnId, owner) => <NativeTurnDiff turnId={turnId} owner={owner} />}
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
              <EditBlockReason.Consumer>
                {(reason) => (
                  <MessageEditButton
                    blocked={!!messageEditor.draft || !!reason}
                    onClick={(event) => {
                      if (messageEditor.draft)
                        showOperationMessage('请先发送或取消当前正在编辑的消息。');
                      else if (reason) showOperationMessage(reason);
                      else messageEditor.open(message, editorScope, event.currentTarget);
                    }}
                  />
                )}
              </EditBlockReason.Consumer>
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
          {!preparing && !selectionHandoff && grantDialog}
          <NativeToast
            key={
              inputErrorMessage
                ? 'input'
                : draftPersistenceMessage
                  ? 'draft'
                  : operationMessage
                    ? 'operation'
                    : 'directory-removal'
            }
            message={currentToast}
            onDismiss={
              inputErrorMessage
                ? dismissInputError
                : draftPersistenceMessage
                  ? dismissDraftPersistenceError
                  : operationMessage
                    ? dismissOperationMessage
                    : directoryRemovalFeedback.dismiss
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
      {...sessionPanelProps(
        desktopState,
        workspaceView,
        conversationSummary,
        transcriptView,
        messagePresentation,
      )}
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
              worktree: preparationBranch
                ? {
                    enabled: newWorktree,
                    available: worktreeAvailable,
                    branch: targetWorktreeBranch,
                    currentBranch: preparationBranch.current,
                    issue: !worktreeAvailable
                      ? !preparationBranch.hasHead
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
      pluginBackLink={
        pluginBackLink && { ...pluginBackLink, onBack: () => pluginNavigation.current?.back() }
      }
      pluginsPage={
        primaryUtility === 'plugins' ? (
          <NativePluginsPage
            key={JSON.stringify([settingsSnapshot.generation, settingsSnapshot.storeId])}
            bridge={bridge}
            state={settingsSnapshot}
            selectingSession={
              workspaceView.selectionHandoff &&
              !preparing &&
              !sessionUnavailable &&
              !directory?.unavailable
            }
            settingsOpen={settingsOpen}
            registrationRevision={state?.pluginCatalogueRevision}
            marketplaceBrowse={marketplaceBrowse}
            navigation={pluginNavigation}
            onDetailChange={setPluginBackLink}
            onReturnToSession={(scope) => {
              if (scope.sessionId === selected.current && !readLifecycle.current.quitting)
                showConversationPage();
            }}
            onTryExample={tryPluginExample}
          />
        ) : undefined
      }
      headerActions={
        <>
          {!preparing &&
            !selectionHandoff &&
            !utilityView &&
            selection?.session.parentSessionId &&
            manageGrants && (
              <DesktopButton variant="ghost" onClick={manageGrants}>
                管理授权
              </DesktopButton>
            )}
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
              !showingToolApproval &&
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
      interactionHidesPrompt={
        (hasPendingRootInteraction || showingToolApproval) && !selectionHandoff
      }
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
                inputPlaceholder: worktreeInSession
                  ? '输入新的想法'
                  : projectless || !newWorkspace
                    ? '描述你想完成的任务'
                    : '描述任务，@ 引用文件或技能',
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
                  onConnectPlugin: connectPlugin,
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
                    !waitingForPlanReview &&
                    (showingToolApproval ? 'confirmation-only' : hasPendingRootBusinessInteraction),
                  permission: displayedPermission,
                  fullPermissionRequest: permissionRequest,
                  permissionDisabled:
                    pending || !!sessionUnavailable || !permissionRequest.canChoose,
                  permissionPending: permissionChanging || !!permissionRequest.pendingMode,
                  onManageGrants: manageGrants,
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
  return {
    sessionPage: (
      <TurnDiffSource
        value={
          bridge &&
          state &&
          selection &&
          selection === displayedSelection &&
          !selection.permissionUnavailable
            ? {
                bridge,
                generation: state.generation,
                storeId: selection.storeId,
                sessionId: selection.session.id,
                entries: fileTargets.entries,
                pendingRuns: fileTargets.pendingRuns,
                viewSelection: selection.viewSelection ?? selection.viewGeneration,
                messages: transcript.messages,
                loading: !messagePresentation.toolFileReadAvailable,
              }
            : undefined
        }
      >
        <EditBlockReason.Provider value={editBlockReason}>
          <VisualSession
            bridge={bridge}
            selection={displayedSelection ? state?.selection : undefined}
            restoring={restoreInteractiveConversation ? pendingReading : undefined}
            generation={state?.generation ?? generation.current}
            historyEpoch={state?.historyEpoch ?? 0}
            facts={toolMessages.entries}
            messages={messagesById}
          >
            {sessionPage}
          </VisualSession>
        </EditBlockReason.Provider>
      </TurnDiffSource>
    ),
  };
}
