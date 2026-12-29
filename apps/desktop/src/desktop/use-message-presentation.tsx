import type { Message } from '@kite-ai/client';
import { InteractionCard, modelOutputTerminalObserved } from '@kite-ai/ui';
import {
  type Message as DesktopMessage,
  PromptMarkdown,
  type SessionPageProps,
  WorktreePreparationActivity,
} from '@kite-ai/ui/desktop';
import { displayText } from '@kite-ai/ui/desktop/messages';
import { type ReactNode, useLayoutEffect, useMemo, useRef } from 'react';
import type { DesktopEditor, NativeFileChange } from '../file-changes-bridge';
import { editableUserMessage, messageEditWorkBlock, messageSpan } from '../message-edit';
import { forkReplySource } from '../message-fork';
import {
  nativeAgentActivityForSpawn,
  nativeAgentActivityForTool,
  nativeAgentFollowUpName,
} from '../native-agent-activity';
import type { NativeBridge, NativeSessionSubmission } from '../native-bridge';
import { NativeConversationShellOutput } from '../native-conversation-shell-output';
import { NativeInteractionHistory } from '../native-interaction-history';
import { NativeMessageText } from '../native-message-text';
import { readNativeModelOutput } from '../native-model-output';
import { NativeModelOutputMessage } from '../native-model-output-message';
import { useNativePageHistory } from '../native-page-history';
import { nativeReasoningIdentity, rememberNativeReasoningSnapshot } from '../native-reasoning';
import { nativeToolPresentationKey, readNativeAgentMessageBody } from '../native-tool-messages';
import { type NativeToolRenderer, renderNativeToolGroup } from '../native-tool-renderer';
import { nativeReplyKey } from '../native-transcript';
import { NativePendingAttachments, NativeUserImages } from '../native-user-images';
import { type NativeSearchReader, NativeWebSearchToolDetails } from '../native-web-search-evidence';
import { NativeWindowFrame } from '../native-window-frame';
import { worktreePreparationEnded } from '../native-worktree-preparation';
import { ReferenceHistory, readReferenceHistory, referenceComments } from '../reference-history';
import { directorySessionError, NativePlanReviewMessage } from './shared';
import type { useConversationInput } from './use-conversation-input';
import type { useConversationSummary } from './use-conversation-summary';
import type { useDesktopNavigation } from './use-desktop-navigation';
import type { useDesktopState } from './use-desktop-state';
import type { useDesktopWorkspace } from './use-desktop-workspace';
import type { useFirstSubmission } from './use-first-submission';
import type { useSessionSelection } from './use-session-selection';
import type { useTranscript } from './use-transcript';

export function useMessagePresentation(
  desktopState: ReturnType<typeof useDesktopState>,
  sessionSelection: ReturnType<typeof useSessionSelection>,
  workspaceView: ReturnType<typeof useDesktopWorkspace>,
  conversationSummary: ReturnType<typeof useConversationSummary>,
  navigationActions: ReturnType<typeof useDesktopNavigation>,
  firstSubmissionFlow: ReturnType<typeof useFirstSubmission>,
  conversationInput: ReturnType<typeof useConversationInput>,
  transcriptView: ReturnType<typeof useTranscript>,
) {
  const {
    primaryUtility,
    scheduledDetail,
    scheduledOpenPage,
    setScheduledDetail,
    nativeWindow,
    startup,
    searchStore,
    preparationPage,
    utilityView,
    newWorkspace,
    worktreeInSession,
    frame,
    pageIntent,
    firstSubmission,
    imageDrafts,
    inputDeliveries,
    state,
    bridge,
    historyState,
    directory,
    messageForkFlights,
    pendingSessionMutationIds,
    showOperationMessage,
    readLifecycle,
    viewIntent,
    selected,
    modelChoices,
    updateMessageForks,
    editor,
    setWebLinkRequest,
    webLinkSequence,
    preparing,
    messages,
    generation,
    historyEpoch,
    settingsOpen,
    historyObservation,
    verifiedReplyBodies,
    renderVerifiedReply,
    draftCache,
    dispatchingInputDraft,
    boundDraftScope,
    firstWorktreeOwnsPreparation,
    firstInputAwaitingApplication,
    ordinaryFirstHandoff,
    ordinaryFirstUnresolved,
    newDraftOwner,
    newTextScope,
    worktreeInputLocked,
    newDraft,
    newImageScope,
    preparationHandoff,
    preparationReadsReady,
    newDraftReady,
    newModelReady,
    boundWorktreeDraft,
    loadedPlanModes,
    preparationAttachmentsBlocked,
    preparationWorkspaceRegistered,
    firstWorktreePending,
    newWorktree,
    firstWorktreeStatus,
    pending,
    sending,
    worktreeCancelCommands,
    worktreeSendBlocked,
    diagnostics,
    plainHistory,
    history,
    setSidebarHost,
    setSearchHost,
    reasoningBodies,
    setSessionHeaderHost,
    removingWorkspace,
    startupPhase,
    writing,
  } = desktopState;
  const { isCurrentRead, report, select } = sessionSelection;
  const {
    selection,
    outputFiles,
    executionUnconfirmed,
    executionRuns,
    executionRecords,
    choiceKey,
    fileTargets,
    displayMessages,
    runMessages,
    childNavigationAvailable,
    openChildTab,
    savedHistorySelection,
    inputQueue,
    pendingReading,
    registerPlanDocument,
    lastPlanDocument,
    planDocumentScope,
    liveTools,
    toolMessages,
    environment,
    childReadAvailable,
  } = workspaceView;
  const { confirmedNextModel, replyDisplayScope, reasoningAccessEpoch } = conversationSummary;
  const {
    isSubmittedWorktreeDraft,
    pageHistoryAction,
    openSettings,
    prepareConversation,
    requestAddWorkspace,
  } = navigationActions;
  const { cancelWorktree } = firstSubmissionFlow;
  const {
    messageEditor,
    firstVisible: inputVisible,
    firstSaved,
    firstWorktreeMessage,
    preparationWorktrees,
    editorScope,
    transcript,
    acceptedEditMessageId,
    inputIssue,
    inputScopeKey,
    rejectedInputs,
    displayedFirstWorktreeStatus,
    firstPublished,
    worktreeStopCommand,
    toolPresentation,
  } = conversationInput;
  const firstVisible = firstSubmission && inputVisible;
  const {
    scheduledDetailId,
    messagesById,
    retainedFirstMessage,
    toolFactsById,
    planReviewRows,
    agentGroups,
    childActivityForTool,
    messageModels,
  } = transcriptView;

  useLayoutEffect(() => {
    if (primaryUtility === 'scheduled' && scheduledDetail && scheduledDetailId === undefined) {
      scheduledOpenPage.current = undefined;
      setScheduledDetail(undefined);
    }
  }, [scheduledOpenPage, setScheduledDetail, primaryUtility, scheduledDetail, scheduledDetailId]);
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
  // Share the verified parse between the attachment row and the message body.
  const parsed = new WeakMap<DesktopMessage, ReturnType<typeof readReferenceHistory>>();
  function historyFor(model: DesktopMessage, message?: Message) {
    if (
      !model.text ||
      model.role !== 'user' ||
      message?.agentMessage ||
      message?.agentResult ||
      message?.outputBody ||
      message?.contentFormat === 'unsupported'
    )
      return;
    if (!parsed.has(model)) {
      const span =
        messageSpan(message) ??
        inputDeliveries.get(model.id)?.referenceSpan ??
        inputQueue.guidance.get(model.id)?.referenceSpan ??
        (model.id === firstSubmission?.commandId ? firstSubmission.referenceSpan : undefined) ??
        state?.callerSubmissions?.find(
          (row) =>
            row.referenceSpan &&
            row.scope.sessionId === message?.sessionId &&
            row.request.commandId ===
              (message?.humanInput?.publicCommandId ?? message?.originCommandId),
        )?.referenceSpan;
      parsed.set(model, readReferenceHistory(model.text, span));
    }
    return parsed.get(model);
  }
  const messageReadAvailable =
    !!selection &&
    !selection.viewLoading &&
    historyState.phase === 'complete' &&
    !directory?.unavailable;
  // ConversationActivity independently gates all reads while retaining the open image.
  const imageSourceAvailable = messageReadAvailable || workspaceView.refreshingPreview;
  const renderNativeAttachments: NonNullable<SessionPageProps['renderMessageAttachments']> = (
    model,
  ) => {
    const currentMessage = messagesById.get(model.id);
    const message =
      currentMessage ?? (retainedFirstMessage?.id === model.id ? retainedFirstMessage : undefined);
    const history = historyFor(model, message);
    const references = history && <ReferenceHistory items={history.items} />;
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
            references={references}
            failed
            files={firstPending ? firstSubmission.files : undefined}
            images={failedWorktree.failedImages}
          />
        );
      if (firstPending)
        return (
          <NativePendingAttachments
            previews={imageDrafts.previews}
            references={references}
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
      return (
        <NativePendingAttachments
          previews={imageDrafts.previews}
          references={references}
          files={delivery.files}
          images={delivery.images}
        />
      );
    if (!message || !selection || !state)
      return references ? <NativePendingAttachments references={references} /> : null;
    return (
      <NativeUserImages
        submissionId={
          message.originMessage
            ? undefined
            : (model.presentationKey ??
              message.humanInput?.publicCommandId ??
              message.originCommandId)
        }
        references={references}
        bridge={bridge}
        previews={imageDrafts.previews}
        generation={state.generation}
        viewSelection={selection.viewSelection ?? selection.viewGeneration}
        historyEpoch={state.historyEpoch ?? 0}
        message={message}
        openFile={outputFiles.openUpload}
        localFileReferences={state.localFileReferences}
        readAvailable={!!currentMessage && imageSourceAvailable}
      />
    );
  };
  const messageFileRootUri =
    selection && directory?.storeId === selection.storeId && !directory.unavailable
      ? directory.workspaces.find(({ id }) => id === selection.session.workspaceId)?.rootUri
      : undefined;
  const editBlockReason = useMemo(() => {
    if (!messageReadAvailable) return displayText('activity', 'chatHistoryUnavailableWaitForItTo');
    if (executionUnconfirmed)
      return displayText('activity', 'chatExecutionStatusUnconfirmedTryAgainLater');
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
      showOperationMessage(
        displayText('activity', 'branchCreationUnconfirmedCheckTheOriginalMessage'),
      );
    else if (submission.phase === 'failed') {
      showOperationMessage(
        submission.error === 'context_boundary_invalid' ||
          submission.error === 'context_boundary_unpaired'
          ? displayText('activity', 'cannotBranchFromThisMessageRightNow')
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
        await report(
          () => select(submission.newSessionId!),
          true,
          displayText('activity', 'openNewBranch'),
        );
      else showMessageForkResult(submission);
    } catch (error) {
      if (current())
        showOperationMessage(
          previous
            ? displayText('activity', 'branchCreationStillUnconfirmedCheckAgainLater')
            : directorySessionError((error as { code?: string })?.code),
        );
    } finally {
      messageForkFlights.current.delete(forkScope);
      updateMessageForks((revision) => revision + 1);
    }
  }
  const liveToolsById = useMemo(
    () => new Map(liveTools.map((tool) => [tool.message.id, tool.execution])),
    [liveTools],
  );
  const fileTargetsById = useMemo(
    () => new Map(fileTargets.entries.map((target) => [target.messageId, target])),
    [fileTargets.entries],
  );
  const displayedFileTargetsById = useMemo(
    () =>
      fileTargets.displayEntries === fileTargets.entries
        ? fileTargetsById
        : new Map(fileTargets.displayEntries.map((target) => [target.messageId, target])),
    [fileTargets.displayEntries, fileTargets.entries, fileTargetsById],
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
  // During a history refresh the workspace closes read admission by setting
  // both flags. Only a confirmed loss withdraws already displayed evidence.
  const evidenceUnavailable = !!(
    state?.callerUnavailable ||
    state?.backgroundUnavailable ||
    directory?.unavailable ||
    historyState.phase === 'unavailable' ||
    (selection?.permissionUnavailable && !selection.viewLoading) ||
    (state?.selection?.permissionUnavailable && !state.selection.viewLoading)
  );
  function searchReader(id: string | undefined, live: boolean): NativeSearchReader | undefined {
    if (!id || !state || !selection?.canReadWebSearchEvidence || evidenceUnavailable) return;
    const scope = {
      generation: state.generation,
      expectedStoreId: selection.storeId,
      sessionId: selection.session.id,
      executionId: id,
      viewSelection: selection.viewSelection ?? selection.viewGeneration,
    };
    return {
      scope: JSON.stringify(scope),
      displayScope: JSON.stringify([state.generation, selection.storeId, selection.session.id, id]),
      paused: selection.viewLoading || preparing,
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
    { runId, focus }: { runId?: string | null; focus?: 'on-open' } = {},
  ) => {
    if (!childNavigationAvailable || !selection || selected.current !== selection.session.id)
      return;
    openChildTab(sessionId, executionId, title, JSON.stringify([selection.storeId, sessionId]), {
      ...(runId ? { runId } : {}),
      ...(focus ? { focus } : {}),
    });
  };
  const openResultChild = (messageId: string, executionId: string) => {
    const row = transcript.messages.find((entry) => entry.id === messageId);
    const batchMember = row?.childBatchSummary?.members.find(
      (entry) => entry.executionId === executionId,
    );
    if (batchMember) {
      openChildReport(batchMember.childSessionId, executionId, batchMember.name);
      return;
    }
    const result = row?.agentResultOpening ? row.agentResult : undefined;
    if (!result) return;
    if (result.executionId === executionId) {
      openChildReport(result.childSessionId, executionId, result.name, {
        runId: result.childRunId,
      });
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
    const currentMessage = messagesById.get(model.id);
    const message =
      currentMessage ?? (retainedFirstMessage?.id === model.id ? retainedFirstMessage : undefined);
    const firstPending = firstVisible && !firstSaved && model.id === firstSubmission.commandId;
    const openable = !!currentMessage && messageReadAvailable;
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
          if (!result || !('kind' in result)) return;
          if (result.kind === 'messageFile.delivery' && 'file' in result) {
            if (
              current() &&
              result.file.storeId === selection.storeId &&
              result.file.sessionId === selection.session.id &&
              result.file.ownerRunId === message.runId
            )
              await outputFiles.openDelivery(result.file);
            return;
          }
          if (result.kind !== 'messageFile.preview' || !('handleId' in result)) return;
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
          outputFiles.openPreview({
            ...result,
            kind: 'local-preview',
            ...(result.sourceIdentity && line === undefined
              ? {
                  source: {
                    kind: 'message' as const,
                    messageId: message.id,
                    path,
                    identity: result.sourceIdentity,
                    lease: {
                      generation: state.generation,
                      viewSelection: selection.viewSelection ?? selection.viewGeneration,
                      historyEpoch: sourceEpoch,
                    },
                  },
                }
              : {}),
          });
        },
        false,
        displayText('activity', 'openFile'),
      );
    };
    if (model.askReply)
      return (
        <div className="grid gap-3">
          {model.askReply.map(({ question, answer }, index) => (
            <div key={`${index}:${question}`} className="min-w-0 whitespace-pre-wrap break-words">
              <div className="text-muted-foreground">{question}</div>
              <div>{answer}</div>
            </div>
          ))}
        </div>
      );
    if (
      model.role === 'user' &&
      (firstPending ||
        (!message && (inputDeliveries.has(model.id) || inputQueue.guidance.has(model.id))) ||
        (message &&
          !message.agentMessage &&
          !message.agentResult &&
          !message.outputBody &&
          message.contentFormat !== 'unsupported'))
    ) {
      const history = historyFor(model, message);
      const text = history?.body ?? model.text;
      const comments = history && referenceComments(history.items);
      return text || comments ? (
        <PromptMarkdown
          comments={comments}
          text={text}
          openFile={message ? openFile : undefined}
          fileRootUri={messageFileRootUri}
          files={
            message?.files ??
            (firstPending ? firstSubmission.files : inputDeliveries.get(model.id)?.files)
          }
        />
      ) : null;
    }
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
    const assistantInView =
      !settingsOpen &&
      !state.backgroundUnavailable &&
      !directory?.unavailable &&
      !message.originMessage &&
      message.role === 'assistant';
    const readableAssistant =
      assistantInView && !selection.viewLoading && !selection.permissionUnavailable;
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
        {interruptedReply && (
          <p className="message-label">{displayText('activity', 'interruptedReplyFragment')}</p>
        )}
        <NativeModelOutputMessage
          key={JSON.stringify([
            state.generation,
            selection.storeId,
            selection.session.id,
            message.id,
          ])}
          message={message}
          storeId={selection.storeId}
          replyDisplay={desktopState.historyDisplay.reader(message)}
          replyPreview={
            bridge &&
            selection.viewSelection &&
            selection.canReadModelOutput &&
            (readableAssistant || (assistantInView && selection.viewLoading)) &&
            !executionUnconfirmed &&
            !observedTerminal &&
            !message.compression &&
            !message.agentResult &&
            ((message.status === 'incomplete' && !interruptedReply) ||
              (message.status === 'complete' && message.outputBody?.complete)) &&
            message.runId &&
            message.sessionId === selection.session.id &&
            message.sourceIds?.length === 1 &&
            message.outputBody?.readAvailability !== 'unsupported'
              ? {
                  bridge,
                  paused: selection.viewLoading,
                  scope: {
                    generation: state.generation,
                    viewSelection: selection.viewSelection,
                    historyEpoch: state.historyEpoch ?? 0,
                    expectedStoreId: selection.storeId,
                    sessionId: message.sessionId,
                    messageId: message.id,
                    executionId: message.sourceIds[0]!,
                    runId: message.runId,
                  },
                }
              : undefined
          }
          readVerifiedLiveWindow={
            readableAssistant &&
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
                  const snapshot = await readNativeModelOutput({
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
                  rememberNativeReasoningSnapshot({
                    scope: JSON.stringify([replyDisplayScope, reasoningAccessEpoch]),
                    original: message,
                    snapshot,
                    revision: history.current?.inlineReasoningRevision(message),
                    readEpoch: state.historyEpoch,
                    cache: reasoningBodies.current,
                  });
                  return snapshot;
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
    ordinaryFirstUnresolved ||
    ordinaryFirstHandoff() ||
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
      const live = liveToolsById.get(plan.id);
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
      childDirectoryPending: environment.childDirectoryPending,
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
      renderShellOutput: (model, fact, active) => {
        const executionId = fact?.shellJobExecutionId;
        const message = messagesById.get(model.id);
        if (
          !bridge ||
          !state ||
          !selection?.viewSelection ||
          !executionId ||
          !fact.shellResultVerified ||
          !fact.shellSession ||
          !model.shell ||
          model.shell.jobExecutionId !== executionId ||
          (model.executionUnconfirmed && !model.retainedVerifiedReceipt) ||
          evidenceUnavailable ||
          !message ||
          message.originMessage ||
          message.sessionId !== selection.session.id
        )
          return null;
        return (
          <NativeConversationShellOutput
            key={JSON.stringify([
              state.generation,
              selection.storeId,
              selection.session.id,
              executionId,
              fact.resultRevision,
            ])}
            paused={
              !active ||
              !!(model.executionUnconfirmed || executionUnconfirmed || selection.viewLoading)
            }
            bridge={bridge}
            scope={{
              generation: state.generation,
              viewSelection: selection.viewSelection,
              historyEpoch: state.historyEpoch ?? 0,
              storeId: selection.storeId,
              originStoreId: selection.storeId,
              sessionId: selection.session.id,
              workspaceId: selection.session.workspaceId,
              executionId,
            }}
            fallback={model.shell.output}
          />
        );
      },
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
      renderSearch: (model, executionId, live, active) => {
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
            key={executionId}
            active={active}
            headingQuery={model.target}
            reader={reader}
            unsupported={!selection?.canReadWebSearchEvidence}
          />
        );
      },
      hasDeferredText: (model) => !!messagesById.get(model.id)?.deferredText,
      followUpName: (target) => nativeAgentFollowUpName(environment.agentActivities, target),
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
                      { focus: 'on-open' },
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
              imageSourceAvailable &&
              toolFactsById.has(model.id) &&
              !toolMessages.pendingMessageIds.has(model.id)
            }
          />
        ) : null;
      },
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

  const sharedHistoryFacts = [
    bridge,
    replyDisplayScope,
    imageDrafts.previews,
    state?.historyEpoch,
    selection?.viewSelection ?? selection?.viewGeneration,
    selection?.session.workspaceId,
    selection?.permissionUnavailable,
    evidenceUnavailable,
    selection?.viewLoading,
    workspaceView.refreshingPreview,
    directory?.unavailable,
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
      ? [...sharedHistoryFacts, canForkMessage, plainPrefix, ...outputFiles.plainTurnFacts]
      : undefined;
  const historyEntryFacts: NonNullable<SessionPageProps['historyEntryFacts']> = (rows, turnId) => {
    return [
      ...sharedHistoryFacts,
      ...rows.flatMap((row) => {
        const original = messagesById.get(row.reasoningSource ?? row.id);
        // Prose and public reasoning share a source message, but only a change
        // to the reasoning reader's own identity or revision invalidates its row.
        if (original && row.reasoningSource) {
          const { key, revision } = nativeReasoningIdentity(
            replyDisplayScope,
            original,
            history.current?.inlineReasoningRevision(original),
          );
          return [key, revision, original.sessionId, original.outputBody?.readAvailability];
        }
        const facts: unknown[] = [original];
        if (canForkReply(row, original))
          facts.push(
            canForkMessage,
            sessionMutationUnsettled,
            messageForkPending,
            forkToQuery(row.id)?.intent.commandId,
          );
        if (row.role === 'user' && editableUserMessage(original)) {
          facts.push(editorScope?.sessionId, !!messageEditor.draft);
          if (isEditingMessage(row.id))
            facts.push(
              editBlockReason,
              messageEditor.draft,
              messageEditor.busy,
              confirmedNextModel?.modelId,
              confirmedNextModel?.reasoningEffort,
            );
        }
        if (original && row.role === 'assistant') facts.push(terminalObserved(original));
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
            (!!live || !!row.shell) && executionUnconfirmed,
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
  return {
    pageHistory,
    showMessageForkResult,
    visibleComposerAttachments,
    worktreeRetryCommand,
    windowFrame,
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
    toolFileReadAvailable,
    visibleComposerDraft,
    preparationComposerDraft,
    worktreeRetryFormId,
    worktreeContinueSubmit,
    worktreeActionDisabled,
    preparationComposerAttachments,
    preparationComposerReadOnly,
    preparationSendReadGated,
    preparationSendDisabled,
  };
}
