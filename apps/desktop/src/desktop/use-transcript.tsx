import { ClientError, type Interaction, type Message } from '@kite-ai/client';
import {
  InteractionCard,
  isMcpSourceReview,
  ModelInputs,
  PermissionPanel,
  PermissionSubmissionStatus,
  questionDraftKey,
} from '@kite-ai/ui';
import {
  type ApprovalHeaderProps,
  type Message as DesktopMessage,
  NativeButton,
  type SessionPageProps,
  useTranslation,
} from '@kite-ai/ui/desktop';
import { displayText } from '@kite-ai/ui/desktop/messages';
import { useLayoutEffect, useMemo, useRef } from 'react';
import { messageSpan } from '../message-edit';
import {
  type NativeAgentActivity,
  nativeAgentActivityForSpawn,
  nativeAgentActivityForTool,
  nativeAgentWaitRemaining,
  nativeLiveAgentWaitDispatchIds,
} from '../native-agent-activity';
import { projectNativeAgentGroups } from '../native-agent-groups';
import { NativeApproval, nativeApplicationApprovalPurpose } from '../native-approval';
import { NativeApprovalGroup } from '../native-approval-group';
import { isNativeReceiptManagedInteraction } from '../native-approval-presentation';
import { isOrdinaryNativeApproval, nativeApprovalPriority } from '../native-approval-priority';
import { nativeAskReplyRows, nativeAskReplyText, savedAskReply } from '../native-ask-reply-display';
import { NativeBackgroundPanel } from '../native-background-panel';
import type { NativeResult } from '../native-bridge';
import { NativeCallerView } from '../native-caller';
import { NativeContextView } from '../native-context';
import { NativeDiagnostic } from '../native-diagnostics';
import { NativeFileRecoveryPanel } from '../native-file-recovery';
import {
  canAnswerWithoutWorkspace,
  isNativeAskUserQuestion,
  isNativeAsyncAskUserQuestion,
} from '../native-input';
import { NativeInteractionHistory } from '../native-interaction-history';
import { NativeJobOutputPanel } from '../native-job-output-panel';
import { nativeMcpLoginQuestionCopy } from '../native-mcp-auth-status';
import { nativeMcpRegistrationQuestionCopy } from '../native-mcp-registration-question';
import { desktopMessages } from '../native-presentation';
import {
  isProjectlessWorkspace,
  preparationWorkspaceId,
  projectlessDraftWorkspace,
} from '../native-projectless';
import { NativeRecoveryView } from '../native-recovery';
import { NativeExecutionResult, NativeExecutionResultRead } from '../native-result';
import { useNativeScheduledTasks } from '../native-scheduled-tasks';
import { NativeSessionPanel } from '../native-sessions';
import { groupNativeToolMessages, nativeToolPresentationKey } from '../native-tool-messages';
import { insertNativePlanReviewHistory, nativePendingInputMessage } from '../native-transcript';
import { visibleCompressionMessages, visibleEditPrefix } from '../native-transcript-display';
import { useNativeTurnNotifications } from '../native-turn-notifications';
import { insertWorktreePreparation } from '../native-worktree-preparation';
import { referenceCopyText } from '../reference-history';
import type { NativeToolMessageFact } from '../tool-messages-bridge';
import { nativeApprovalCancellation } from './native-approval-cancellation';
import { type InteractionDraft, savedNativeInput } from './shared';
import type { useConversationInput } from './use-conversation-input';
import type { useConversationSummary } from './use-conversation-summary';
import type { useDesktopNavigation } from './use-desktop-navigation';
import type { useDesktopState } from './use-desktop-state';
import type { useDesktopWorkspace } from './use-desktop-workspace';
import type { useSessionSelection } from './use-session-selection';

// Keep the memoized lookup outside the full transcript closure. Otherwise
// alternating directory and message updates retain preceding render contexts.
function lookupChildActivity(
  activities: readonly NativeAgentActivity[],
  messagesById: ReadonlyMap<string, Message>,
  row: DesktopMessage,
  fact: NativeToolMessageFact | undefined,
) {
  const message = messagesById.get(row.id);
  return (
    (row.toolName === 'spawn_agent' && !message?.originMessage
      ? nativeAgentActivityForSpawn(activities, row.presentationKey)
      : undefined) ?? nativeAgentActivityForTool(activities, message, fact)
  );
}

export function useTranscript(
  desktopState: ReturnType<typeof useDesktopState>,
  sessionSelection: ReturnType<typeof useSessionSelection>,
  workspaceView: ReturnType<typeof useDesktopWorkspace>,
  conversationSummary: ReturnType<typeof useConversationSummary>,
  navigationActions: ReturnType<typeof useDesktopNavigation>,
  conversationInput: ReturnType<typeof useConversationInput>,
) {
  const modelInputText = useTranslation('modelInput');
  const {
    preparing,
    worktreeInSession,
    bridge,
    state,
    directory,
    inputDeliveries,
    firstSubmission,
    firstOpenPage,
    pageIntent,
    firstSendRows,
    historyState,
    selected,
    historyObservation,
    viewIntent,
    interactionDrafts,
    cachedComposer,
    approvalPresentation,
    generation,
    showOperationMessage,
    diagnostics,
    setInteractionHistoryOpen,
    interactionHistoryOpen,
    setSavedDrafts,
    savedDrafts,
    setOriginalDraft,
    originalDraft,
    pending,
    setExpandedExecutions,
    expandedExecutions,
    directoryProjection,
    utilityView,
    settingsOpen,
    primaryUtility,
    scheduledDetail,
    settingsRevision,
    searchStore,
  } = desktopState;
  const { report, refresh, readDirectory, apply, select } = sessionSelection;
  const {
    executionObservation,
    compressionActive,
    selection,
    executionRecords,
    displayMessages,
    toolMessages,
    liveTools,
    savedToolSelection,
    inputQueue,
    environment,
    executionUnconfirmed,
    scopedActiveRun,
    planDocuments,
    lastPlanDocument,
    planDocumentScope,
    attachmentReader,
    modelInputPort,
    modelInputTarget,
    setModelInputTarget,
    selectedModelForCheckpoint,
    manualCompressionStarting,
    manualCompressionObserved,
  } = workspaceView;
  const { replyDisplayScope, confirmedNextModel, selectedModelId } = conversationSummary;
  const { enterConversation, write, setPermissionMode } = navigationActions;
  const {
    toolPresentation,
    transcript,
    awaitingOpeningTurn,
    creationKeys,
    firstHasAttachments,
    firstWorktreeMessage,
    pendingInputModels,
    rejectedInputs,
    firstVisible: inputVisible,
    firstSaved,
    displayedFirstWorktreeStatus,
    firstWorktreeInputWithdrawn,
    firstInputConfirmed,
    firstReply,
    preparingReplyId,
    pendingContinuationRunId,
    preparationWorktrees,
    pendingEdit,
    editCommandId,
    savedEdit,
    editedTailIds,
    creationBatches,
    acceptedEditMessageId,
    transcriptComplete,
    transcriptUnavailable,
    pendingPlanReviews,
    footerInteractions,
    hasPendingInteraction,
    firstTitleScope,
    localFirstSort,
    firstSortFor,
    initialFirstTitle,
    firstSidebarSelection,
  } = conversationInput;
  const firstVisible = firstSubmission && inputVisible;
  const firstInputScope =
    firstVisible &&
    !firstSubmission.worktree &&
    firstOpenPage.current === pageIntent.current &&
    !utilityView &&
    !transcriptUnavailable &&
    historyState.phase !== 'unavailable' &&
    !directory?.unavailable &&
    !state?.callerUnavailable &&
    !state?.backgroundUnavailable
      ? JSON.stringify([state?.generation, pageIntent.current, firstSubmission.commandId])
      : undefined;
  // A same-page history refresh can omit the saved input while its Run stays visible.
  // Retain only this presented row, separately from the sources used for actions.
  const firstInputRow = useRef<
    { scope: string; row: DesktopMessage; message: Message } | undefined
  >(undefined);
  const retainedFirstInput =
    firstInputScope &&
    firstInputRow.current?.scope === firstInputScope &&
    firstInputRow.current.row.turnId &&
    firstInputRow.current.row.turnId === transcript.turnActivity?.turnId
      ? firstInputRow.current
      : undefined;

  const { pendingReplies, retireReplies } = approvalPresentation;
  const visibleReplies = useMemo(
    () =>
      pendingReplies.filter(
        (reply) =>
          reply.storeId === selection?.storeId &&
          reply.sessionId === selection.session.id &&
          !savedAskReply(reply, displayMessages),
      ),
    [pendingReplies, selection?.storeId, selection?.session.id, displayMessages],
  );
  useLayoutEffect(() => {
    if (visibleReplies.length === pendingReplies.length) return;
    retireReplies(
      new Set(pendingReplies.filter((r) => !visibleReplies.includes(r)).map((r) => r.message.id)),
    );
  }, [pendingReplies, visibleReplies, retireReplies]);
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
    // Hide the live, tool-free tail with the optimistic bubble. If admission
    // fails or is uncertain, the retained history is still authoritative.
    const tail = displayMessages.at(-1);
    const interruptedPreview =
      tail?.role === 'assistant' &&
      tail.status === 'incomplete' &&
      !tail.originMessage &&
      !tail.compression &&
      !tail.toolCalls?.length &&
      !tail.outputBody?.toolCallCount &&
      tail.runId === scopedActiveRun?.id &&
      (visibleReplies.some(
        ({ message }) =>
          message.inputKind === 'input.steer' &&
          message.turnId ===
            JSON.stringify(['native-run', selection?.storeId, tail.sessionId, tail.runId]),
      ) ||
        [...inputQueue.guidance.values()].some(
          (guide) =>
            guide.phase !== 'unknown' && !guide.continuing && guide.targetRunId === tail.runId,
        )) &&
      executionRecords?.some(
        (execution) =>
          execution.id === tail.sourceIds?.[0] &&
          execution.kind === 'model' &&
          !execution.cancelRequestedAt &&
          execution.runId === tail.runId &&
          execution.sessionId === tail.sessionId &&
          execution.originStoreId === selection?.storeId &&
          (execution.status === 'running' ||
            execution.status === 'dispatching' ||
            execution.status === 'cancelled'),
      )
        ? tail.id
        : undefined;
    const models =
      preparing &&
      (!worktreeInSession ||
        worktreeInSession.sessionId !== selection?.session.id ||
        worktreeInSession.expectedStoreId !== selection.storeId)
        ? []
        : toolPresentation.current.project(
            replyDisplayScope,
            transcript.messages.filter(
              (message) =>
                message.id !== interruptedPreview &&
                (message.toolName !== 'spawn_agent' || !earlyCreations.has(message.id)),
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
      const answer = models[answerIndex];
      const askReply =
        answer && nativeAskReplyRows(message, selection.interactions, displayMessages);
      if (answer && askReply) {
        const text = nativeAskReplyText(askReply);
        if (answer.text !== text) models[answerIndex] = { ...answer, askReply, text };
      }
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
      (!firstSaved ||
        (retainedFirstInput &&
          !models.some(
            (row) => row.role === 'user' && row.presentationKey === firstSubmission.commandId,
          ))) &&
      (firstSubmission.result?.phase !== 'failed' ||
        (firstSubmission.worktreeSessionCreated &&
          displayedFirstWorktreeStatus === 'failed' &&
          historyState.phase === 'loading')) &&
      !firstWorktreeInputWithdrawn &&
      !rejectedInputs.has(firstSubmission.commandId)
    ) {
      const pending =
        retainedFirstInput?.row ??
        nativePendingInputMessage(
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
    if (firstReply) models.push(...firstReply.messages);
    for (const reply of visibleReplies) models.push(reply.message);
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
    toolPresentation,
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
    visibleReplies,
    scopedActiveRun?.id,
    rejectedInputs,
    replyDisplayScope,
    displayMessages,
    firstVisible,
    firstSaved,
    retainedFirstInput,
    firstInputConfirmed,
    firstReply,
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
  useLayoutEffect(() => {
    if (firstInputRow.current?.scope !== firstInputScope) firstInputRow.current = undefined;
    if (!firstInputScope || !firstSubmission) return;
    const row = messageModels.find(
      (row) =>
        row.role === 'user' &&
        !row.pendingSave &&
        row.presentationKey === firstSubmission.commandId,
    );
    const message = row && messagesById.get(row.id);
    if (row && message) firstInputRow.current = { scope: firstInputScope, row, message };
  }, [firstInputScope, firstSubmission, messageModels, messagesById]);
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
  }, [toolPresentation, liveTools, messageModels]);
  const childActivityForTool = useMemo(
    () => lookupChildActivity.bind(null, environment.agentActivities, messagesById),
    [environment.agentActivities, messagesById],
  );
  const agentGroups = useMemo(() => {
    const factFor = (row: DesktopMessage) =>
      toolFactsById.get(row.id) ?? toolPresentation.current.retainedFact(row);
    const rows = messageModels.map((row) => {
      if (row.role !== 'user' || row.copyText === null || !row.text.includes('<reference '))
        return row;
      const message = messagesById.get(row.id);
      const span =
        messageSpan(message) ??
        state?.callerSubmissions?.find(
          (c) =>
            c.referenceSpan &&
            c.scope.sessionId === message?.sessionId &&
            c.request.commandId === message?.originCommandId,
        )?.referenceSpan;
      const copyText = referenceCopyText(row.text, span);
      return copyText === undefined ? row : { ...row, copyText };
    });
    return projectNativeAgentGroups(rows, {
      factFor,
      activityFor: (row) => childActivityForTool(row, factFor(row)),
      messageFor: (row) => messagesById.get(row.id),
      liveWaitTargets: liveAgentWaits,
      batches: creationBatches,
      activeTurn: executionUnconfirmed ? undefined : transcript.turnActivity?.turnId,
    });
  }, [
    toolPresentation,
    creationBatches,
    childActivityForTool,
    executionUnconfirmed,
    liveAgentWaits,
    state?.callerSubmissions,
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
  function visibleTurnActivity(): SessionPageProps['turnActivity'] {
    if (acceptedEditMessageId) return;
    if (firstReply) return firstReply.turnActivity;
    if (pendingContinuationRunId && selection && !transcript.turnActivity)
      return {
        turnId: JSON.stringify([
          'native-run',
          selection.storeId,
          selection.session.id,
          pendingContinuationRunId,
        ]),
        status: 'preparing',
        responsePhase: 'resuming',
      };
    if (preparingReplyId && !pendingContinuationRunId)
      return {
        turnId: transcript.turnActivity?.turnId ?? preparingReplyId,
        presentationKey: preparingReplyId,
        status: 'preparing',
      };
    if (preparing || !transcript.turnActivity) return;
    return {
      ...transcript.turnActivity,
      executionUnconfirmed,
      hideRunningStatus: compressionActive,
      waitingForAgents: standaloneAgentWait ?? waitingForAgents,
      agentWaitInGroup: !!waitingForAgents && !standaloneAgentWait,
      // A routine metadata scan only suspends reads, not the confirmed Run.
      unavailable: executionObservation
        ? executionObservation.phase === 'unavailable'
        : historyState.phase === 'unavailable' ||
          !!(state?.selection?.permissionUnavailable && !state.selection.viewLoading),
    };
  }
  let latestFinalReply: (typeof messageModels)[number] | undefined;
  for (let index = messageModels.length - 1; index >= 0; index--) {
    const message = messageModels[index]!;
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
    const expansion = initialDraft?.planExpansion;
    const saveDraft = (
      entry: InteractionDraft,
      planExpansion = interactionDrafts.current.get(draftKey)?.planExpansion,
    ) =>
      interactionDrafts.current.set(draftKey, {
        ...entry,
        planExpansion,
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
    const approvalCancellation = nativeApprovalCancellation({
      callerSubmissions: state.callerSubmissions,
      interaction,
      storeId: selection.storeId,
      sessionId: selection.session.id,
      generation: answerGeneration,
      current: () =>
        generation.current === answerGeneration &&
        viewIntent.current === answerView &&
        selected.current === selection.session.id,
      bridge,
      showOperationMessage,
      refresh,
    });
    const currentSubmission = state?.interactionSubmissions.find(
      (row) => questionDraftKey(row.interaction) === draftKey,
    );
    return (
      <InteractionCard
        immediateQuestionChoice={isNativeAsyncAskUserQuestion(interaction)}
        pendingQuestion={approvalPresentation.pendingQuestion(interaction)}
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
            : expansion && expansion.scope === planDocumentScope
              ? expansion
              : undefined
        }
        onPlanDocumentChange={
          planReview && planDocumentScope
            ? (change) => {
                if (change.expanded !== undefined) {
                  const saved = interactionDrafts.current.get(draftKey);
                  saveDraft(
                    {
                      kind: 'plan_review',
                      draft: saved?.kind === 'plan_review' ? saved.draft : { feedback: '' },
                    },
                    { scope: planDocumentScope, expanded: change.expanded },
                  );
                }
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
        key={
          isNativeReceiptManagedInteraction(interaction)
            ? JSON.stringify([draftKey, approvalPresentation.retryEpoch(interaction)])
            : draftKey
        }
        interaction={nativeMcpRegistrationQuestionCopy(
          nativeMcpLoginQuestionCopy(interaction, selection.storeId, selection.session.id),
          selection.storeId,
          selection.session.id,
        )}
        renderApproval={(props) => (
          <NativeApproval
            {...props}
            embedded={embedded}
            presentationPhase={approvalPresentation.presentationPhase(interaction)}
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
            {...approvalCancellation}
            onAnswer={
              props.onAnswer
                ? async (card, answer) => {
                    if (isOrdinaryNativeApproval(card))
                      await approvalPresentation.submit(card, answer, (frozen) =>
                        props.onAnswer!(card, frozen),
                      );
                    else await report(() => Promise.resolve(props.onAnswer!(card, answer)));
                  }
                : undefined
            }
          />
        )}
        onReadAttachment={attachmentReader}
        submission={
          isNativeReceiptManagedInteraction(interaction)
            ? approvalPresentation.projectedSubmission(interaction)
            : saved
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
                const dispatch = async (frozen: NonNullable<Interaction['answer']>) => {
                  const managed = isNativeReceiptManagedInteraction(interaction);
                  const commandId = managed
                    ? approvalPresentation.commandId(interaction)
                    : undefined;
                  if (managed && !commandId)
                    throw new ClientError('interaction_observation_changed');
                  const request = {
                    method: 'interaction.answer',
                    generation: generation.current,
                    interactionId: interaction.id,
                    revision: interaction.revision,
                    answer: frozen,
                    ...(managed
                      ? {
                          commandId: commandId!,
                          expectedStoreId: interaction.originStoreId,
                          sessionId: interaction.presentationSessionId,
                        }
                      : {}),
                  } as const;
                  try {
                    await bridge.request(request);
                  } finally {
                    // Observation failure cannot turn a saved answer into a retryable failure.
                    if (planReview || sourceReview) await refresh().catch(() => {});
                    else if (managed) void refresh().catch(() => {});
                  }
                  if (!planReview && !sourceReview && !managed) await refresh();
                };
                if (backgroundQuestion)
                  await approvalPresentation.submit(interaction, answer, dispatch);
                else await dispatch(answer);
              }
        }
      />
    );
  };
  // A returning conversation can paint its exact question and local draft before
  // selection completes. Never reconnect answer callbacks from a cached view.
  const previewQuestions = cachedComposer?.pendingQuestions?.filter(
    (card) => !approvalPresentation.hidden(card) && !approvalPresentation.presentationPhase(card),
  );
  const questionPreview =
    cachedComposer &&
    previewQuestions?.length &&
    cachedComposer.sessionId === selected.current &&
    cachedComposer.storeId === directory?.storeId &&
    (!cachedComposer.historyVersion ||
      cachedComposer.historyVersion.epoch === (state?.historyEpoch ?? 0)) ? (
      <NativeApprovalGroup
        previewOnly
        storeId={cachedComposer.storeId}
        rootSessionId={cachedComposer.sessionId}
        interactions={previewQuestions}
        renderInteraction={(card) => {
          const key = questionDraftKey(card);
          const initial = interactionDrafts.current.get(key);
          return (
            <InteractionCard
              key={JSON.stringify([key, approvalPresentation.retryEpoch(card)])}
              interaction={card}
              immediateQuestionChoice={isNativeAsyncAskUserQuestion(card)}
              initialQuestionDraft={initial?.kind === 'question' ? initial.draft : undefined}
              onAnswer={() => {}}
            />
          );
        }}
      />
    ) : undefined;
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
        locked={(card) => !!approvalPresentation.presentationPhase(card)}
        priority={
          footerInteractions?.some(isOrdinaryNativeApproval)
            ? nativeApprovalPriority(selection)
            : undefined
        }
        renderInteraction={renderInteraction}
      />
    ) : undefined;
  const renderSessionTools = () => (
    <section id="native-session-tools" aria-label={displayText('activity', 'chatsAndTasks')}>
      <header>
        <h2>{displayText('activity', 'chatsAndTasks')}</h2>
      </header>
      {selection && state && (
        <details
          data-interaction-history
          onToggle={(event) => setInteractionHistoryOpen(event.currentTarget.open)}
        >
          <summary>{displayText('activity', 'interactionHistory')}</summary>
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
        <summary>{displayText('activity', 'directoryAndSavedDrafts')}</summary>
        <section aria-label={displayText('activity', 'workspacesAndChats')}>
          <h2>{displayText('activity', 'loadedWorkspacesAndChats')}</h2>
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
            {displayText('activity', 'chooseLocalProject')}
          </NativeButton>
          <NativeButton type="button" onClick={() => void report(readDirectory)}>
            {displayText('activity', 'reloadDirectory')}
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
            {displayText('activity', 'readSavedDraft')}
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
                ? displayText('activity', 'draftRevision', [saved.rootSessionId, saved.revision])
                : displayText('activity', 'readSavedDraft')}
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
              {displayText('activity', 'nextPageOfDrafts')}
            </NativeButton>
          )}
          {originalDraft && (
            <section aria-label={displayText('activity', 'originallyLinkedDraft')}>
              <p>
                {originalDraft.association === 'current'
                  ? displayText('activity', 'originalLinkStillValidSavedTextIs')
                  : displayText('activity', 'originalLinkUnavailableTextWasRetainedWithout')}
              </p>
              <p>
                {diagnostics
                  ? displayText('activity', 'originalChatRevision', [
                      originalDraft.rootSessionId,
                      originalDraft.revision,
                    ])
                  : displayText('activity', 'savedOriginallyLinkedDraft')}
              </p>
              <textarea
                aria-label={displayText('activity', 'retainedOriginallyLinkedDraft')}
                value={originalDraft.content}
                readOnly
              />
              <NativeButton type="button" onClick={() => setOriginalDraft(undefined)}>
                {displayText('activity', 'closeDraftViewer')}
              </NativeButton>
            </section>
          )}
          {state?.creationSubmissions
            .filter((submission) => diagnostics || submission.phase !== 'created')
            .map((submission) => (
              <section
                key={submission.input.commandId}
                aria-label={displayText('activity', 'chatCreationIntent')}
              >
                <p>
                  {diagnostics
                    ? displayText('activity', 'originalChatCreate', [submission.input.sessionId])
                    : displayText('activity', 'createChat')}
                  {submission.phase === 'pending'
                    ? displayText('activity', 'submitting')
                    : submission.phase === 'unknown'
                      ? displayText('activity', 'resultUnverified')
                      : submission.phase === 'created'
                        ? displayText('activity', 'confirmed')
                        : displayText('activity', 'rejected')}
                </p>
                <NativeDiagnostic>
                  <p>
                    {displayText('activity', 'originalCreationCommand')}
                    {submission.input.commandId} {displayText('activity', 'originalWorkspace')}{' '}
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
                    {displayText('activity', 'verifyOriginalCreationCommand')}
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
        <section aria-label={displayText('activity', 'currentChatDetails')}>
          {modelInputPort && (
            <ModelInputs
              text={modelInputText}
              key={`${state.generation}/${selection.storeId}/${selection.session.id}/${modelInputTarget?.revision ?? 0}`}
              client={modelInputPort}
              storeId={selection.storeId}
              sessionId={selection.session.id}
              window={window}
              initialExecutionId={modelInputTarget?.executionId}
            />
          )}
          <section
            aria-label={diagnostics ? 'Runtime logs' : displayText('activity', 'runHistory')}
          >
            <h2>
              {diagnostics
                ? displayText('activity', 'runtimeLogsSavedExecutions')
                : displayText('activity', 'runHistory')}
            </h2>
            <p>
              {diagnostics
                ? displayText('activity', 'thisViewShowsSelectedSavedExecutionDetails')
                : displayText('activity', 'viewSavedExecutionStatusAndResults')}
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
                    {displayText('activity', 'originalRun')}
                    {execution.id} · kind {execution.kind}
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
                    {displayText('activity', 'inspectOriginalModelInput')}
                    {diagnostics ? ` · ${execution.id}` : ''}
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
                      {displayText('activity', 'stopOriginalJob')}
                      {diagnostics ? ` · ${execution.id}` : ''}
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
              {displayText('activity', 'nextPendingRequestsReplacesCurrentView')}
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
            {displayText('activity', 'stopLoadingMorePendingRequests')}
          </NativeButton>
          {selection.permissionUnavailable && (
            <p role="status">
              {displayText('activity', 'permissionsCannotBeVerifiedActionsAreRead')}
            </p>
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
              {displayText('activity', 'recheckPermissions')}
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
                ? displayText('activity', 'transcriptOriginalCommand', [
                    submission.intent.commandId,
                    submission.phase,
                  ])
                : displayText('activity', 'transcriptSubmissionStatus', [submission.phase])}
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
                {displayText('activity', 'checkOriginalCommand')}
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
                  {displayText('activity', 'stopOriginalCommand')}
                </NativeButton>
              )}
          </div>
        ))}
      {state?.answerUnavailable && (
        <p role="status">
          {displayText('activity', 'privateRecordOfTheOriginalResponseUnavailable')}
        </p>
      )}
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
                  {displayText('activity', 'persistedOriginalResponse')}
                  {submission.request.commandId}：{submission.phase} · Store{' '}
                  {submission.scope.storeId} · Session {submission.scope.sessionId} · Interaction{' '}
                  {submission.interaction.id} · revision {submission.request.expectedRevision} ·{' '}
                  {submission.association}
                </>
              ) : (
                <>
                  {displayText('activity', 'responseStatus')}
                  {submission.phase}
                </>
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
              {displayText('activity', 'checkOriginalResponseOnly')}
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
                ? displayText('activity', 'originalResponseCommand', [
                    submission.intent.commandId,
                    submission.phase,
                  ])
                : displayText('activity', 'transcriptResponseStatus', [submission.phase])}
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
                {displayText('activity', 'checkOriginalResponse')}
              </NativeButton>
            )}
          </div>
        ))}
      {(state?.permissionSubmissions ?? []).map((submission) => (
        <div key={submission.intent.commandId}>
          <NativeDiagnostic>
            <p>
              {displayText('activity', 'originalPermissionChat')}
              {submission.sessionId} {displayText('activity', 'rootScope')}
              {submission.rootSessionId} {displayText('activity', 'workspace')}{' '}
              {submission.workspaceId} · Store {submission.intent.expectedStoreId}
            </p>
          </NativeDiagnostic>
          <PermissionSubmissionStatus
            submission={{
              commandId: diagnostics
                ? submission.intent.commandId
                : displayText('activity', 'currentAction'),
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
              {displayText('activity', 'checkOriginalPermissionChoice')}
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
        onDeleteResult={desktopState.directoryRemovalFeedback.report}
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
  const pendingWorkspaces = useMemo<typeof workspaceModels>(() => {
    if (
      !firstSendRows.length ||
      !directory ||
      directory.unavailable ||
      state?.backgroundUnavailable
    )
      return workspaceModels;
    const published = new Map(directory.sessions.map((session) => [session.id, session]));
    const rows = firstSendRows.filter(
      ({ creation }) => creation.expectedStoreId === directory.storeId,
    );
    // The first projectless send can precede the projectless directory itself.
    const workspaces = [...workspaceModels];
    for (const { creation, pendingTitle } of rows) {
      const id = creation.workspaceId;
      if (
        isProjectlessWorkspace(id) &&
        pendingTitle &&
        !published.has(creation.sessionId) &&
        !workspaces.some((workspace) => workspace.id === id)
      )
        workspaces.push({ id, label: '', sessions: [], sessionCount: 0, state: 'idle' });
    }
    return workspaces.map((workspace) => {
      const sends = rows.filter(({ creation }) => creation.workspaceId === workspace.id);
      if (!sends.length) return workspace;
      const sessions = [...workspace.sessions];
      for (const { creation, order, pendingTitle, runId } of sends) {
        const id = creation.sessionId;
        const saved = published.get(id);
        if (!saved) {
          if (pendingTitle && !sessions.some((row) => row.sessionId === id))
            sessions.unshift({
              sessionId: id,
              displayName: pendingTitle,
              status: 'idle',
              pendingFirstSend: true,
              localFirstSort: firstSortFor(order),
            });
          continue;
        }
        const run = saved.activity?.run;
        if (!run?.isActive || (runId && run.id !== runId)) continue;
        const index = sessions.findIndex((row) => row.sessionId === id);
        if (index !== -1)
          sessions[index] = { ...sessions[index]!, localFirstSort: firstSortFor(order) };
      }
      return { ...workspace, sessions };
    });
  }, [workspaceModels, firstSortFor, firstSendRows, directory, state?.backgroundUnavailable]);
  const rawSidebarWorkspaces = useMemo(() => {
    if (!firstTitleScope || !initialFirstTitle) return pendingWorkspaces;
    const saved = directory?.sessions.find(
      (session) =>
        session.id === firstTitleScope.sessionId &&
        session.workspaceId === firstTitleScope.workspaceId,
    );
    if (saved?.deletedAt) return pendingWorkspaces;
    const sending =
      firstSubmission?.result?.phase !== 'failed' && firstSubmission?.result?.phase !== 'unknown';
    return pendingWorkspaces.map((workspace) => {
      if (workspace.id !== firstTitleScope.workspaceId) return workspace;
      const published = workspace.sessions.some(
        (session) => session.sessionId === firstTitleScope.sessionId,
      );
      if (published)
        return {
          ...workspace,
          sessions: workspace.sessions.map((session) =>
            session.sessionId === firstTitleScope.sessionId
              ? {
                  ...session,
                  displayName: saved?.title || initialFirstTitle,
                  localFirstSort: sending
                    ? (session.localFirstSort ?? (!session.updatedAt ? localFirstSort : undefined))
                    : undefined,
                }
              : session,
          ),
        };
      return workspace;
    });
  }, [
    pendingWorkspaces,
    firstTitleScope,
    initialFirstTitle,
    directory?.sessions,
    localFirstSort,
    firstSubmission?.result?.phase,
  ]);
  const noProjectLabel = displayText('activity', 'noProject');
  const sidebarWorkspaces = useMemo(() => {
    const projects = rawSidebarWorkspaces.filter(({ id }) => !isProjectlessWorkspace(id));
    const projectlessGroups = rawSidebarWorkspaces.filter(({ id }) => isProjectlessWorkspace(id));
    const sessions = projectlessGroups.flatMap((workspace) => workspace.sessions);
    return sessions.length || (directory?.paging && projectlessGroups.length)
      ? [
          ...projects,
          {
            id: projectlessDraftWorkspace,
            label: noProjectLabel,
            projectless: true,
            sessions,
            sessionCount: sessions.length,
            ...(directory?.paging
              ? {
                  pagingWorkspaceIds: projectlessGroups.map((workspace) => workspace.id),
                  hasMoreSessions: projectlessGroups.some((workspace) => workspace.hasMoreSessions),
                }
              : {}),
            state: (sessions.length ||
            projectlessGroups.some((workspace) => workspace.state === 'loaded')
              ? 'loaded'
              : 'idle') as 'loaded' | 'idle',
          },
        ]
      : projects;
  }, [rawSidebarWorkspaces, noProjectLabel, directory?.paging]);
  const firstHeaderTitle =
    firstTitleScope && (firstVisible || firstSidebarSelection === firstTitleScope.sessionId)
      ? (sidebarWorkspaces
          .find((workspace) => workspace.id === preparationWorkspaceId(firstTitleScope.workspaceId))
          ?.sessions.find((session) => session.sessionId === firstTitleScope.sessionId)
          ?.displayName ?? initialFirstTitle)
      : undefined;
  const scheduledTaskProps = useNativeScheduledTasks({
    onDeleted: () => showOperationMessage(displayText('activity', 'scheduledTaskDeleted')),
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
  return {
    scheduledTaskProps,
    scheduledDetailId,
    messagesById,
    retainedFirstMessage: retainedFirstInput?.message,
    toolFactsById,
    planReviewRows,
    agentGroups,
    childActivityForTool,
    messageModels,
    sidebarWorkspaces,
    firstHeaderTitle,
    forkDivider,
    historyIncludesPlanReview,
    waitingForFirstReplyBody,
    waitingForFirstToolRows,
    pendingTraceToolTurns,
    turnActivity: visibleTurnActivity(),
    interactionCards,
    questionPreview,
    anchoredPlanReviews,
    renderInteraction,
    renderSessionTools,
  };
}
