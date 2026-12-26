import type { Translator } from '@kite-ai/i18n';
import { questionDraftKey } from '@kite-ai/ui';
import {
  Button as DesktopButton,
  MessageEditButton,
  MessageForkButton,
  NativeButton,
  outputLibraryFileKey,
  SessionPage,
} from '@kite-ai/ui/desktop';
import { displayText } from '@kite-ai/ui/desktop/messages';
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
import { draftSignature } from '../note-draft-revision';
import { ReferenceChips } from '../reference-chips';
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
const hideEdit = Symbol('hideEdit');
const EditAction = createContext<typeof hideEdit | string | undefined>(undefined);

export function renderSessionPage(
  copy: Translator<'common'>,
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
    historyTools,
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
    messagesById,
    pendingTraceToolTurns,
    standaloneAgentWait,
    waitingForAgents,
    scheduledTaskProps,
    scheduledDetailId,
    interactionCards,
    questionPreview,
    anchoredPlanReviews,
    renderInteraction,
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

  const selectedDirectoryRun =
    selection && directory?.storeId === selection.storeId && !directory.unavailable
      ? directory.sessions.find(({ id }) => id === selection.session.id)?.activity?.run
      : undefined;
  // A matching directory Run can arrive before the writable selected-Run proof.
  // It may keep the Stop presentation, but must never become the cancellation target.
  const stopUnconfirmed =
    !!selection &&
    selected.current === selection.session.id &&
    (scopedActiveRun
      ? executionUnconfirmed &&
        !(selectedDirectoryRun?.id === scopedActiveRun.id && !selectedDirectoryRun.isActive)
      : !!pendingReplyId && !!selectedDirectoryRun?.isActive);

  const sessionPage = (
    <SessionPage
      key={directory?.storeId ?? 'connecting'}
      renderTurnDiff={(turnId, owner, snapshotOnly) => (
        <NativeTurnDiff turnId={turnId} owner={owner} snapshotOnly={snapshotOnly} />
      )}
      writeClipboardText={window.kiteNative?.writeClipboardText}
      onHeaderMouseDown={(clickCount) => {
        if (clickCount === 2)
          void window.kiteNative?.toggleWindowMaximize?.().catch((cause) =>
            report(
              async () => {
                throw cause;
              },
              false,
              displayText('activity', 'resizeWindow'),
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
      reserveSummaryDock={
        hideSessionPanels &&
        !!firstVisible &&
        !firstSubmission.worktree &&
        firstSubmission.result?.phase !== 'failed'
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
          ? copy('newChat')
          : pendingReading
            ? pendingSession?.title || copy('newChat')
            : selection && selection.session.id === selected.current
              ? selection.session.title || copy('newChat')
              : worktreeInSession
                ? copy('newChat')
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
        retainGallery:
          !settingsOpen &&
          workspaceView.previewScopeAvailable &&
          (workspaceView.refreshingPreview || historyMetadataLoading),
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
            ? historyObservation === 'pending' && historyState.cacheValidation !== 'matched'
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
      followInputId={
        displayedSelection &&
        desktopState.dispatchingInputDraft?.key ===
          imageScope(displayedSelection.storeId, displayedSelection.session.id) &&
        desktopState.inputDeliveries.get(desktopState.dispatchingInputDraft.commandId)
          ?.referenceSpan
          ? desktopState.dispatchingInputDraft.commandId
          : undefined
      }
      openingInputIds={displayedSelection ? historyState.window?.openingInputIds : undefined}
      earlierHistoryPending={
        !!displayedSelection && historyState.phase === 'loading' && historyObservation === 'recent'
      }
      onOpeningNeedsHistory={onOpeningNeedsHistory}
      synchronizePresentation={!preparing && !frame.preparation && !(firstVisible && !firstSaved)}
      onConversationPresented={onConversationPresented}
      initialPresentationHold={
        !historyState.window && (waitingForFirstReplyBody || waitingForFirstToolRows)
          ? 'frame'
          : undefined
      }
      waitForCachedHistory={
        restoreInteractiveConversation &&
        desktopState.failedReads.selection?.sessionId !== selected.current &&
        (pendingReading
          ? !!cachedComposer && !(pageOptions.canPreviewComposer && cachedComposer.legacyHistory)
          : !!displayedSelection &&
            historyState.cacheValidation === 'pending' &&
            historyState.messages.length > 0)
      }
      retainedPresentation={
        restoreInteractiveConversation &&
        (pendingReading
          ? pageOptions.canPreviewComposer &&
            (cachedComposer?.checkedActivation === viewIntent.current ||
              !!cachedComposer?.legacyHistory)
          : historyState.cacheValidation === 'matched')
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
              <EditAction.Consumer>
                {(reason) =>
                  reason !== hideEdit && (
                    <MessageEditButton
                      blocked={!!messageEditor.draft || !!reason}
                      onClick={(event) => {
                        if (messageEditor.draft)
                          showOperationMessage(
                            displayText('activity', 'sendOrCancelTheMessageYouAre'),
                          );
                        else if (reason) showOperationMessage(reason);
                        else messageEditor.open(message, editorScope, event.currentTarget);
                      }}
                    />
                  )
                }
              </EditAction.Consumer>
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
      deferredTools={historyTools.disclosure}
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
            <NativeWebSearchActivity key={reader.displayScope ?? reader.scope} reader={reader} />
          ))}
          {diagnostics && fileTargets.error && (
            <p role="alert">
              {fileTargets.error}{' '}
              <DesktopButton onClick={fileTargets.retry}>
                {displayText('activity', 'reloadFilePath')}
              </DesktopButton>
            </p>
          )}
          {diagnostics && runMessages.error && (
            <p role="alert">
              {runMessages.error}{' '}
              <DesktopButton onClick={runMessages.retry}>
                {displayText('activity', 'recheckTurnStatus')}
              </DesktopButton>
            </p>
          )}
          {diagnostics && cacheMetrics.error && (
            <p role="status">
              {cacheMetrics.error}{' '}
              <DesktopButton onClick={cacheMetrics.retry}>
                {displayText('activity', 'reloadCacheMetrics')}
              </DesktopButton>
            </p>
          )}
          {diagnostics && toolMessages.error && (
            <p role="alert">
              {toolMessages.error}{' '}
              <DesktopButton onClick={toolMessages.retry}>
                {displayText('activity', 'recheckToolStatus')}
              </DesktopButton>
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
                if (notice.admission) {
                  const admission = notice.admission;
                  const result = await bridge.request({
                    method: 'interaction.admission',
                    generation: current,
                    ...admission,
                  });
                  if (
                    !isCurrentRead(current, approvalReadEpoch, approvalReadIntent) ||
                    sessionId !== selected.current
                  )
                    return;
                  approvalPresentation.reconcileAdmission(notice, result);
                } else if (notice.commandId) {
                  await bridge.request({
                    method: 'lookupInteraction',
                    generation: current,
                    commandId: notice.commandId,
                  });
                }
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
              ? displayText('activity', 'localAgentFolderStatusUnconfirmed')
              : displayText('activity', 'localAgent')
            : displayText('activity', 'localAgent')
          : ''
      }
      mutationBusy={pending || !!removingWorkspace}
      defaultExpanded={directory?.paging ? undefined : true}
      sidebarPaging={
        directory?.paging
          ? {
              moreWorkspaces: directory.paging.workspacesMore,
              page: async (action) => {
                await report(() => readDirectory(action), false, true);
              },
            }
          : undefined
      }
      actions={{
        newSession: () => prepareConversation(),
        resumeNewConversation: utilityView && preparing ? () => prepareConversation() : undefined,
        newWorkspaceSession: prepareConversation,
        openProjectlessFolder:
          summaryWorkspace && isProjectlessWorkspace(summaryWorkspace.id)
            ? openSummaryFolder
            : undefined,
        addWorkspace: requestAddWorkspace,
        openProjectFolder:
          bridge &&
          state?.localFileReferences &&
          !state.backgroundUnavailable &&
          !state.callerUnavailable &&
          directory &&
          !directory.unavailable &&
          directoryObservation?.generation === generation.current
            ? (workspaceId) =>
                void report(
                  () =>
                    bridge.request({
                      method: 'workspace.openProjectFolder',
                      generation: directoryObservation.generation,
                      expectedStoreId: directory.storeId,
                      workspaceId,
                    }),
                  true,
                  displayText('activity', 'openFolder'),
                )
            : undefined,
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
          : (id) => void report(() => removeWorkspace(id), true, copy('removeProject')),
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
          void report(
            () => lookupWorkspaceRemoval(commandId),
            true,
            displayText('activity', 'checkRemovalResult'),
          ),
        settings: () => openSettings(),
        scheduledTasks: openScheduledTasks,
        plugins: openPlugins,
        outputLibrary: openOutputLibrary,
        connection: diagnostics
          ? {
              label: displayText('activity', 'reloadDirectory'),
              run: () => void report(readDirectory),
            }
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
                        ? displayText('activity', 'thisProjectHasNoCommitToCreate')
                        : displayText('activity', 'cannotCreateAWorktreeInThisProject')
                      : newWorktree && worktreeBranchUnavailable
                        ? displayText('activity', 'baseBranchUnavailableSelectAnother')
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
            onRemoved={(file, fileGeneration) => {
              showOperationMessage(displayText('activity', 'libraryFileDeleted'));
              setLibraryOpen((value) =>
                value?.generation === fileGeneration &&
                outputLibraryFileKey(value.file) === outputLibraryFileKey(file)
                  ? undefined
                  : value,
              );
            }}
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
          {!preparing && state?.backgroundUnavailable && (
            <span
              role="status"
              className="min-w-0 truncate text-xs text-muted-foreground"
              title={displayText('activity', 'connectionUnavailableCurrentStatusUnverified')}
            >
              {displayText('activity', 'connectionUnavailableCurrentStatusUnverified')}
            </span>
          )}
          {!preparing && !utilityView && worktreeExitTarget.kind === 'source' && (
            <DesktopButton
              variant="ghost"
              title={displayText('activity', 'returnToSourceChat', [
                directory?.sessions.find((session) => session.id === worktreeExitTarget.sessionId)
                  ?.title || displayText('activity', 'renderSessionPageSourceChat'),
              ])}
              aria-label={displayText('activity', 'backToSourceChat')}
              disabled={
                worktreeExitPending || pending || selected.current !== selection?.session.id
              }
              onClick={() =>
                void report(exitWorktree, false, displayText('activity', 'backToSourceChat'))
              }
            >
              {displayText('activity', 'backToSourceChat')}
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
                {displayText('activity', 'chatTools')}
              </DesktopButton>
            </NativeDiagnostic>
          )}
          <NativeDiagnostic>
            <DesktopButton variant="ghost" onClick={() => openSettings()}>
              {copy('settings')}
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
                <p
                  className="hint"
                  role="status"
                  aria-label={displayText('activity', 'worktreeNavigation')}
                >
                  {worktreeExitNotice.text}
                </p>
              )}
            <NativeDiagnostic>
              {inputQueue.error && (
                <div className="queue-operation-notice" role="status">
                  {inputQueue.error}
                  <DesktopButton variant="ghost" onClick={inputQueue.retry}>
                    {displayText('activity', 'reloadQueue')}
                  </DesktopButton>
                </div>
              )}
              {inputQueue.submissions.map((submission) => (
                <div className="queue-operation-notice" key={submission.commandId} role="status">
                  {submission.phase === 'applied'
                    ? displayText('activity', 'messageRemovedFromTheQueueItsText')
                    : displayText('activity', 'queueActionUnconfirmed')}
                  <DesktopButton
                    variant="ghost"
                    disabled={inputQueue.busy}
                    onClick={() => void inputQueue.lookup(submission.commandId)}
                  >
                    {submission.operation === 'edit'
                      ? displayText('activity', 'verifyAndRestoreText')
                      : displayText('activity', 'checkOriginalQueueAction')}
                  </DesktopButton>
                </div>
              ))}
              {((diagnostics && historyState.phase === 'complete') ||
                selection.session.historyPurgedAt !== undefined) && (
                <p role="status">
                  {selection.session.historyPurgedAt !== undefined
                    ? displayText('activity', 'offlineMaintenanceClearedChatHistoryContentOriginal')
                    : displayText('activity', 'historyLoadedThroughTheFixedUpperLimit')}
                </p>
              )}
              {selection.runs
                .filter(() => diagnostics)
                .map((run) => (
                  <p key={run.id}>
                    {displayText('activity', 'renderSessionPageTurn')}
                    {run.status}
                  </p>
                ))}
              {executionUnconfirmed && (
                <p role="status" aria-label={displayText('activity', 'chatExecutionUnconfirmed')}>
                  {executionOwner === 'unheld'
                    ? displayText('activity', 'originalExecutorReleasedExecutionStatusUnconfirmed')
                    : displayText(
                        'activity',
                        'originalExecutorUnverifiableExecutionStatusUnconfirmed',
                      )}
                  {displayText('activity', 'historyRetainedUnconfirmedExecutionsWillNotRetry')}
                </p>
              )}
              {diagnostics && (
                <p
                  role="status"
                  aria-label={displayText('activity', 'backgroundStatusForThisChat')}
                >
                  {displayText('activity', 'renderSessionPageBackground')}
                  {unfinishedJobs} {displayText('activity', 'unfinished')}
                  {unknownJobs} {displayText('activity', 'renderSessionPageUnknown')}
                  {executionUnconfirmed ? displayText('activity', 'executionUnconfirmed') : ''}
                  {state?.selection?.viewLoading ||
                  state?.selection?.permissionUnavailable ||
                  state?.backgroundUnavailable
                    ? displayText('activity', 'lastConfirmedStatus')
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
                  aria-label={copy('stop')}
                  disabled={cancelCurrentRunDisabled || activeInputRun.status === 'cancelling'}
                  onClick={() => void write(stopCurrentRun)}
                >
                  {activeInputRun.status === 'cancelling' ? copy('stopping') : copy('stop')}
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
        ) : restoreInteractiveConversation && composerPreviewScope ? (
          questionPreview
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
              inputLabel: copy('draft'),
              inputPlaceholder: copy('idea'),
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
              referenceComments: browserNotes
                .visibleReferences(composerPreviewScope)
                .map((r) => r.comment),
              referenceChips: (
                <ReferenceChips
                  key={composerPreviewScope}
                  scope={composerPreviewScope}
                  owner={browserNotes}
                  disabled
                  files={imageDrafts
                    .files(composerPreviewScope)
                    .flatMap((file) => (file.output ? [file.output] : []))}
                  removeFile={() => {}}
                />
              ),
              contextHasInput:
                !!browserNotes.visibleReferences(composerPreviewScope).length ||
                browserNotes.get(composerPreviewScope).length > 0,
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
                <Fragment key={newModelRevision}>
                  <NativeModelPicker
                    bridge={bridge}
                    generation={state?.generation ?? 0}
                    preview={cachedComposer ?? pendingModelDisplay}
                    value={{}}
                    onChange={() => {}}
                    onReady={() => {}}
                    snapshots={modelSnapshots.current}
                  />
                </Fragment>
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
                inputLabel: worktreeInSession ? copy('draft') : copy('newDraft'),
                inputPlaceholder: worktreeInSession
                  ? copy('idea')
                  : projectless || !newWorkspace
                    ? copy('task')
                    : copy('taskRefs'),
                sendLabel: planModes.current.has(newImageScope) ? copy('sendPlan') : copy('first'),
                permission: preparedPermission,
                sandboxGuard: workspaceView.sandboxGuard,
                fullPermissionScope: JSON.stringify([directory.storeId, 'new-conversation']),
                confirmFullPermission,
                onPermissionChange: setNewPermission,
                permissionDisabled: pending,
                options: (
                  <Fragment key={newModelRevision}>
                    <NativeModelPicker
                      disabled={!preparing || !preparationReadsReady}
                      snapshots={modelSnapshots.current}
                      bridge={bridge}
                      generation={state.generation}
                      preparing={{ storeId: directory.storeId }}
                      revision={String(settingsRevision)}
                      value={newChoice}
                      onChange={setNewChoice}
                      onReady={(ready, choice, presentation) => {
                        const next = { ready, choice, display: presentation?.display };
                        setNewModelReady((previous) =>
                          JSON.stringify(previous) === JSON.stringify(next) ? previous : next,
                        );
                      }}
                    />
                  </Fragment>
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
                  messageForEstimate: conversationInput.messageForEstimate,
                  referenceComments: browserNotes
                    .visibleReferences(imageScope(selection.storeId, selection.session.id))
                    .map((r) => r.comment),
                  referenceChips: (
                    <ReferenceChips
                      key={imageScope(selection.storeId, selection.session.id)}
                      scope={imageScope(selection.storeId, selection.session.id)}
                      owner={browserNotes}
                      disabled={
                        pending ||
                        sending ||
                        historyState.phase !== 'complete' ||
                        !!selection.viewLoading ||
                        !!selection.session.parentSessionId ||
                        draftOwner.current !== imageScope(selection.storeId, selection.session.id)
                      }
                      files={imageDrafts
                        .files(imageScope(selection.storeId, selection.session.id))
                        .flatMap((f) => (f.output ? [f.output] : []))}
                      unavailable={
                        new Set(
                          imageDrafts
                            .files(imageScope(selection.storeId, selection.session.id))
                            .filter((f) => f.error)
                            .map((f) => f.id),
                        )
                      }
                      attachmentIds={[
                        ...imageDrafts.files(imageScope(selection.storeId, selection.session.id)),
                        ...imageDrafts.get(imageScope(selection.storeId, selection.session.id)),
                      ].map((f) => f.id)}
                      removeFile={(id) => imageDrafts.removeIds([id])}
                      onLocate={(item) =>
                        outputFiles.locateReference(
                          item.source,
                          imageDrafts
                            .files(imageScope(selection.storeId, selection.session.id))
                            .flatMap((f) => (f.output ? [f.output] : [])),
                        )
                      }
                    />
                  ),
                  attachmentOrder: (id) => {
                    const refs = browserNotes.visibleReferences(
                      imageScope(selection.storeId, selection.session.id),
                    );
                    const position = refs.findIndex((ref) => ref.after?.includes(id));
                    return (position < 0 ? refs.length : position) * 2;
                  },
                  referenceFileIds: new Set(
                    browserNotes
                      .visibleReferences(imageScope(selection.storeId, selection.session.id))
                      .flatMap((r) => (r.source.kind === 'output' ? [r.source.fileId] : [])),
                  ),
                  contextHasInput:
                    !!browserNotes.visibleReferences(
                      imageScope(selection.storeId, selection.session.id),
                    ).length ||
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
                          {displayText('activity', 'retryAttachmentRecovery')}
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
                  cancelUnconfirmed:
                    stopUnconfirmed &&
                    !(firstVisible && pendingReplyId === firstSubmission.commandId && draft.trim()),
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
                    cancel: historyState.phase !== 'complete',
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
                  sandboxGuard: workspaceView.sandboxGuard,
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
                  inputLabel: copy('draft'),
                  inputPlaceholder: copy('idea'),
                  sendLabel:
                    manualCompressionStarting && !draft.trim()
                      ? displayText('activity', 'compactingContext')
                      : currentSendLabel,
                  options: (
                    <Fragment key={newModelRevision}>
                      <NativeModelPicker
                        snapshots={modelSnapshots.current}
                        prepared={preparedModels}
                        handoffDisplay={conversationInput.firstModelDisplay}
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
                                references: browserNotes.references(key),
                                outputFiles: imageDrafts
                                  .files(key)
                                  .flatMap((file) => (file.output ? [file.output] : [])),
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
                                  current.signature = draftSignature(saved);
                                  current.managed = true;
                                  current.uncertain = undefined;
                                  current.consumedCommand = undefined;
                                }
                              }
                            }, false)
                          }
                        >
                          {displayText('activity', 'keepDraft')}
                        </NativeButton>
                      </NativeDiagnostic>
                    </Fragment>
                  ),
                }
              : undefined
      }
      readOnlyReason={
        selection?.session.parentSessionId
          ? displayText('activity', 'readOnlyChildChat')
          : undefined
      }
      browserResult={window.kiteNative?.browserResult}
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
              label: displayText('activity', 'libraryPreview'),
              title: libraryPreview.file.name,
              content: (
                <div className="output-library-preview">
                  {typeof libraryPreviewTarget === 'object' ? (
                    outputFiles.renderFile({ target: libraryPreviewTarget })
                  ) : (
                    <NativeFilePreviewStatus
                      state={
                        libraryPreviewTarget === 'unavailable'
                          ? {
                              key: 'cannotReadFileInformation',
                              retry: true,
                            }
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
                label: displayText('activity', 'chatsAndTasks'),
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
                refreshing: fileTargets.loading,
                viewSelection: selection.viewSelection ?? selection.viewGeneration,
                messages: transcript.messages,
                loading: !messagePresentation.toolFileReadAvailable,
              }
            : undefined
        }
      >
        <EditAction.Provider
          value={scopedActiveRun || stopUnconfirmed ? hideEdit : editBlockReason}
        >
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
        </EditAction.Provider>
      </TurnDiffSource>
    ),
  };
}
