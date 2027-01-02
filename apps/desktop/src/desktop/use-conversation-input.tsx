import type { Message } from '@kite-ai/client';
import { fallbackSessionTitle } from '@kite-ai/trajectory';
import { isMcpCredentialBinding, questionDraftKey } from '@kite-ai/ui';
import { displayText, useLanguage } from '@kite-ai/ui/desktop/messages';
import { type RefObject, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  type BrowserDraftDocument,
  composeBrowserDraft,
  referenceSpan,
} from '../browser-annotation-content';
import type { BrowserAnnotationDrafts } from '../browser-annotation-drafts';
import { referenceImageCount } from '../content-references';
import { inputImageCount } from '../input-images-bridge';
import { NativeAgentCreationHistory, nativeAgentCreationBatches } from '../native-agent-groups';
import { hasPendingToolApproval } from '../native-approval-priority';
import type { NativeConversationResult, NativeDirectory, NativeResult } from '../native-bridge';
import { manualCompressionFailure } from '../native-compression-status';
import {
  isNativeAskUserQuestion,
  nativeAskUserInSelection,
  nativeContinuationAcceptedPhase,
  nativeContinuationIntent,
  nativeContinuationTarget,
  nativeInputErrorText,
  nativeTextIntent,
} from '../native-input';
import { nativeInputFileIntent } from '../native-input-file-intent';
import { useNativeMessageEditor } from '../native-message-editor';
import { desktopMessages } from '../native-presentation';
import { preparationWorkspaceId } from '../native-projectless';
import { NativeToolPresentation } from '../native-tool-messages';
import { nativePendingInputMessage, nativeReplyKey } from '../native-transcript';
import {
  isNativeWorktreeExitCommand,
  resolveNativeWorktreeExit,
} from '../native-worktree-navigation';
import {
  worktreePreparationEnded,
  worktreeProgress,
  worktreeWithdrawsInput,
} from '../native-worktree-preparation';
import { opportunisticSave } from '../note-draft-revision';
import type { createPageOptions } from './create-page-options';
import {
  imageScope,
  nativeRootInteractionBlocksComposer,
  rejectedFirstInput,
  savedNativeInput,
} from './shared';
import type { useConversationSummary } from './use-conversation-summary';
import type { useDesktopNavigation } from './use-desktop-navigation';
import type { FirstSendOrder, useDesktopState } from './use-desktop-state';
import type { useDesktopWorkspace } from './use-desktop-workspace';
import { useFirstReply } from './use-first-reply';
import type { useFirstSubmission } from './use-first-submission';
import type { useSessionSelection } from './use-session-selection';

// A memoized selector must retain only its inputs. Closing over the entire desktop
// render also keeps the previous render's memoized callbacks alive on each switch.
function sortFirstSubmission(
  directory: NativeDirectory | undefined,
  latestInputCommands: RefObject<ReadonlyMap<string, string>>,
  order: FirstSendOrder,
) {
  // A new turn in the same session must be free to move ahead.
  const earlierSessions = new Set<string>();
  for (const session of directory?.sessions ?? []) {
    const run = session.activity?.run;
    if (!run) continue;
    const pendingCommand = order.unpublished.get(session.id);
    if (
      order.activeRuns.get(session.id) === run.id ||
      (pendingCommand &&
        latestInputCommands.current.get(imageScope(directory!.storeId, session.id)) ===
          pendingCommand)
    )
      earlierSessions.add(session.id);
  }
  return { sentAt: order.sentAt, earlierSessions };
}

export function useConversationInput(
  desktopState: ReturnType<typeof useDesktopState>,
  sessionSelection: ReturnType<typeof useSessionSelection>,
  workspaceView: ReturnType<typeof useDesktopWorkspace>,
  conversationSummary: ReturnType<typeof useConversationSummary>,
  navigationActions: ReturnType<typeof useDesktopNavigation>,
  firstSubmissionFlow: ReturnType<typeof useFirstSubmission>,
  getPageOptions: () => Pick<ReturnType<typeof createPageOptions>, 'sendContentBlocked'>,
) {
  const {
    bridge,
    selected,
    worktreeExitRead,
    imageDrafts,
    planModes,
    draftCache,
    draft,
    browserNotes,
    loadedPlanModes,
    setNoteSaveError,
    state,
    viewIntent,
    setReplyPreparation,
    generation,
    latestInputCommands,
    noteDraftStates,
    draftRevision,
    interactionDrafts,
    resolvedChoice,
    modelSnapshots,
    settingsRevision,
    firstSubmission,
    submittedDrafts,
    firstRef,
    setFirstSubmission,
    setDraft,
    pageIntent,
    setDispatchingInputDraft,
    setInputDeliveries,
    clearedInputDrafts,
    draftOwner,
    dirtyDrafts,
    readLifecycle,
    approvalPresentation,
    preparing,
    frame,
    historyState,
    composerSnapshots,
    composerSource,
    directory,
    pending,
    firstOpenPage,
    reopenWorktree,
    firstWorktreeOwnsPreparation,
    utilityView,
    firstWorktreeCreation,
    firstSendProgress,
    firstSendRows,
    ordinaryFirstHandoff,
    newWorkspace,
    messages,
    firstClearedDraft,
    failureNoticeWindow,
    transcriptProjection,
    verifiedReplyRevision,
    verifiedReplyBodies,
    lastReportedCompressionRefusal,
    showOperationMessage,
    operationMessage,
    dismissOperationMessage,
    setCompressionNotice,
    transcriptDisplay,
    inputDeliveries,
    dispatchingInputDraft,
    sending,
    settingsOpen,
    showInputError,
    replyPreparation,
    firstWorktreeStatus,
    worktreeHeadLabel,
    firstWorktreePending,
  } = desktopState;
  const { report, exitWorktree } = sessionSelection;
  const {
    selection,
    manualCompressionSubmitting,
    waitingForPlanReviewRef,
    waitingForAskUserRef,
    choiceIdentity,
    nextModelReady,
    displayMessages,
    planDocumentScope,
    lastPlanDocument,
    planMode,
    activeInputRun,
    executionUnconfirmed,
    sessionUnavailable,
    sessionLoading,
    activeExecutionRun,
    composerPermission,
    waitingForAskUser,
    waitingForPlanReview,
    inputQueue,
    pendingPermissionChoice,
    readingParent,
    runMessages,
    compressionProgress,
    manualCompressionNotice,
    toolMessages,
    historyTools,
    executionRecords,
    manualCompressionCommands,
    rejectedManualCompression,
    fileTargets,
    executionObservation,
    executionOwner,
    scopedActiveRun,
  } = workspaceView;
  const { cacheMetrics, contextUsage, replyDisplayScope, historyMetadataLoading } =
    conversationSummary;
  const {
    writeInput,
    draftReferenceKeys,
    validateDraftReferences,
    changeDraft,
    consumeInputDraft,
    rememberConsumedDraft,
    permissionHistoryReady,
    permissionRequest,
  } = navigationActions;
  const { compactCurrentSession, saveBrowserDraft, acceptFirstResult, markFirstCreation } =
    firstSubmissionFlow;

  function inputDocument(key: string, content: string): BrowserDraftDocument {
    return {
      content,
      ...browserNotes.referenceFields(key),
      browserAnnotations: browserNotes.document(key),
      annotationImageOffset: imageDrafts.get(key).length,
      outputFiles: imageDrafts.files(key).flatMap((file) => (file.output ? [file.output] : [])),
    };
  }
  function messageForEstimate(text: string) {
    if (!selection) return text;
    try {
      return composeBrowserDraft(
        inputDocument(imageScope(selection.storeId, selection.session.id), text),
      );
    } catch {
      // The submit path owns source-specific errors.
      return text;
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
      !browserNotes.references(draftKey).length &&
      !browserNotes.get(draftKey).length
    ) {
      void compactCurrentSession(draftKey);
      return;
    }
    if (
      manualCompressionSubmitting ||
      waitingForPlanReviewRef.current ||
      waitingForAskUserRef.current ||
      getPageOptions().sendContentBlocked
    )
      return;
    if (
      !plan &&
      isNativeWorktreeExitCommand(submittedDraft.content) &&
      !images.length &&
      !files.length &&
      !browserNotes.references(draftKey).length &&
      !browserNotes.get(draftKey).length
    ) {
      void report(exitWorktree, false, displayText('activity', 'backToSourceChat'));
      return;
    }
    if (!loadedPlanModes.current.has(draftKey)) return;
    let noteBatch: ReturnType<BrowserAnnotationDrafts['capture']>,
      noteDocument: BrowserDraftDocument,
      submittedText: string;
    try {
      noteBatch = browserNotes.capture(draftKey);
      noteDocument = inputDocument(draftKey, submittedDraft.content);
      submittedText = composeBrowserDraft(noteDocument);
    } catch {
      setNoteSaveError(
        browserNotes.references(draftKey).length
          ? 'referenceInvalid'
          : 'annotationSnapshotNotReadyOrOriginalDelivery',
      );
      return;
    }
    if (!submittedText.trim() && !images.length && !files.length) {
      const continuation =
        !noteBatch.entries.length &&
        !noteBatch.references?.length &&
        !noteDocument.outputFiles?.length &&
        !noteDocument.references?.length
          ? nativeContinuationTarget(selection)
          : undefined;
      if (!continuation || !nextModelReady) return;
      void writeInput(async () => {
        const commandId = crypto.randomUUID();
        const sessionId = selection.session.id;
        setReplyPreparation({
          commandId,
          scope: draftKey,
          generation: state?.generation ?? 0,
          continuation,
        });
        const modelChoice =
          resolvedChoice?.identity === choiceIdentity ? resolvedChoice.choice : undefined;
        try {
          const value = await bridge.request({
            method: 'submit',
            generation: state?.generation ?? 0,
            sessionId,
            intent: nativeContinuationIntent(selection, commandId, continuation, modelChoice),
          });
          if (nativeContinuationAcceptedPhase(value) === 'terminal')
            setReplyPreparation((reply) => (reply?.commandId === commandId ? undefined : reply));
        } catch (error) {
          setReplyPreparation((reply) => (reply?.commandId === commandId ? undefined : reply));
          throw error;
        }
      });
      return;
    }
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
    if (imageIds.length + referenceImageCount(noteDocument.references) > inputImageCount) {
      setNoteSaveError('imagesAndAnnotationSnapshotsCannotExceed10');
      return;
    }
    void writeInput(async () => {
      messageEditor.discardUnsent();
      const current = state?.generation ?? 0,
        nonce = viewIntent.current,
        sessionId = selection.session.id,
        commandId = crypto.randomUUID();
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
      await opportunisticSave(saveBrowserDraft(draftKey, sessionId, noteDocument));
      const attachmentRevision = imageDrafts.revisionForSend(draftKey);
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
      const sentModel =
        resolvedChoice?.identity === choiceIdentity ? resolvedChoice.choice : undefined;
      const intent = {
        ...nativeTextIntent(selection, commandId, submittedText, !!plan, sentModel),
        ...nativeInputFileIntent(files),
      };
      if (intent.kind !== 'input.steer' && !nextModelReady)
        throw Error('model_selection_unavailable');
      const rememberSentModel = () =>
        modelSnapshots.current.rememberSentModel(
          current,
          selection.storeId,
          settingsRevision,
          sentModel,
          showOperationMessage,
        );
      const submittedImages = imageDrafts.submittedImages(sessionId, commandId, images);
      const span = referenceSpan(noteDocument);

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
          images: submittedImages,
          referenceSpan: span,
          choice: resolvedChoice?.choice ?? {},
          plan: plan ? { scope: draftKey, token: plan } : undefined,
          result: undefined,
        };
        browserNotes.bind(commandId, noteBatch);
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
          rememberSentModel();
          const value = await bridge.request({
            method: 'conversation.send',
            ...(attachmentRevision === undefined ? {} : { attachmentSessionId: sessionId }),
            attachmentRevision,
            generation: current,
            creation: original.creation,
            intent,
            ...(noteBatch.entries.length ||
            noteBatch.references?.length ||
            noteDocument.outputFiles?.length
              ? { draftDocument: noteDocument }
              : submittedDraft.content.length > submittedText.length
                ? { draftLineEndings: submittedDraft.content.slice(submittedText.length) }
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
      // Present the reply placeholder and its input together, after draft validation.
      if (intent.kind === 'run.start')
        setReplyPreparation({ commandId, scope: draftKey, generation: current });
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
          referenceSpan: span,
          phase: 'sending',
          files: files.map(({ name }) => ({ name })),
          images: submittedImages,
        });
      });
      const savedForSend = noteDraftStates.current.get(draftKey);
      if (savedForSend) savedForSend.consumedCommand = commandId;
      let value: NativeResult;
      try {
        rememberSentModel();
        value = await bridge.request({
          method: 'submit',
          draftDocument: noteDocument,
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
        !browserNotes.references(draftKey).length &&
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
  const visibleInteractions = selection?.interactions.filter(
    (card) =>
      (!isNativeAskUserQuestion(card) || nativeAskUserInSelection(card, selection)) &&
      !approvalPresentation.hidden(card),
  );
  const pendingPlanReviews = new Set(
    preparing
      ? []
      : visibleInteractions?.filter(
          (card) =>
            card.kind === 'plan_review' &&
            card.state === 'pending' &&
            !isMcpCredentialBinding(card),
        ),
  );
  const pendingPlan = pendingPlanReviews.values().next().value;
  useLayoutEffect(() => {
    if (!pendingPlan || !planDocumentScope) return;
    const draftKey = questionDraftKey(pendingPlan);
    const previous = lastPlanDocument.current;
    if (previous?.scope === planDocumentScope && previous.draftKey === draftKey) return;
    const expansion = interactionDrafts.current.get(draftKey)?.planExpansion;
    lastPlanDocument.current = {
      expanded: expansion?.scope === planDocumentScope ? expansion.expanded : undefined,
      scope: planDocumentScope,
      cardId: pendingPlan.id,
      draftKey,
      executionId: pendingPlan.executionId,
      request: pendingPlan.request,
      interaction: pendingPlan,
    };
  }, [interactionDrafts, lastPlanDocument, pendingPlan, planDocumentScope]);
  const footerInteractions = visibleInteractions?.filter((card) => !pendingPlanReviews.has(card));
  const showingToolApproval = hasPendingToolApproval(footerInteractions);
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
    !browserNotes.references(imageScope(selection.storeId, selection.session.id)).length &&
    !browserNotes.get(imageScope(selection.storeId, selection.session.id)).length;
  const currentSendLabel = localWorktreeExit
    ? displayText('activity', 'backToSourceChat')
    : activeInputRun
      ? planMode
        ? displayText('activity', 'queueANewPlanningTask')
        : executionUnconfirmed
          ? displayText('activity', 'queueFollowUp')
          : ['context.compress', 'context.compression.reset'].includes(
                selection?.activeCommand?.kind ?? '',
              )
            ? displayText('activity', 'queueInputAfterCompaction')
            : displayText('activity', 'queueFollowUp')
      : planMode
        ? displayText('activity', 'sendPlanningTask')
        : displayText('activity', 'explicitlyStartANewTurn');
  const lastSaved = historyState.messages.at(-1);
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
      trackedHistory:
        selection.historyTracked === true &&
        !selection.permissionUnavailable &&
        !activeInputRun &&
        !selection.runs.some((run) => run.isActive) &&
        lastSaved?.status === 'complete',
      historyVersion:
        historyState.phase === 'complete' &&
        historyState.cursor &&
        historyState.highWaterSeq &&
        selection.session.contextSelectionId
          ? {
              cursor: historyState.cursor,
              upperSeq: historyState.highWaterSeq,
              contextSelectionId: selection.session.contextSelectionId,
              epoch: state.historyEpoch ?? 0,
            }
          : undefined,
      completeBaseline:
        historyState.phase === 'complete' &&
        historyState.highWaterSeq &&
        lastSaved?.status !== 'incomplete' &&
        (!activeInputRun ||
          (lastSaved?.status === 'complete' && lastSaved.runId !== activeInputRun.id))
          ? { upperSeq: historyState.highWaterSeq, epoch: state.historyEpoch ?? 0 }
          : undefined,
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
      pendingQuestions: footerInteractions?.filter(
        (card) =>
          card.state === 'pending' &&
          isNativeAskUserQuestion(card) &&
          !approvalPresentation.presentationPhase(card),
      ),
      available: canCompose,
      promptHidden: waitingForPlanReview || hasPendingRootInteraction || showingToolApproval,
      sendLabel: currentSendLabel,
      queueItems: inputQueue.queue?.items,
      cacheMetrics: cacheMetrics.metrics,
      contextUsage: contextUsage.metrics,
      summaryContextUsage: contextUsage.summaryMetrics,
      canReadTrajectory: selection.canReadTrajectory,
    });
  }, [
    composerSnapshots,
    composerSource,
    footerInteractions,
    approvalPresentation,
    selected,
    state,
    selection,
    canCompose,
    hasPendingRootInteraction,
    showingToolApproval,
    composerPermission,
    sessionUnavailable,
    permissionHistoryReady,
    historyState.phase,
    historyState.cursor,
    historyState.highWaterSeq,
    lastSaved?.status,
    lastSaved?.runId,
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
    contextUsage.summaryMetrics,
  ]);
  const worktreeExitTarget = resolveNativeWorktreeExit(directory, selection);
  const retainedComposer =
    selection && composerSnapshots.current.get(imageScope(selection.storeId, selection.session.id));
  const hasPermissionDisplay = retainedComposer?.sourceId === composerSource.current!.id;
  // Only carry the labels of this exact submission through its initial read.
  // Selection facts and read gates still own every action.
  const firstComposer =
    !utilityView &&
    !sessionUnavailable &&
    firstSubmission?.presentation?.sourceId === composerSource.current!.id &&
    firstOpenPage.current === pageIntent.current &&
    selection?.storeId === firstSubmission.creation.expectedStoreId &&
    selection.session.id === firstSubmission.creation.sessionId &&
    selection.session.workspaceId === firstSubmission.creation.workspaceId &&
    selected.current === selection.session.id
      ? firstSubmission
      : undefined;
  const displayedPermission =
    (!sessionUnavailable
      ? (permissionRequest.pendingMode ?? pendingPermissionChoice?.mode)
      : undefined) ??
    composerPermission ??
    (!sessionUnavailable && selection?.viewLoading
      ? hasPermissionDisplay
        ? retainedComposer?.permission
        : firstComposer?.permissionMode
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
  const pendingFirstTitleScope =
    pendingFirstCreation && pendingFirstCreation.expectedStoreId === directory?.storeId
      ? pendingFirstCreation
      : undefined;
  const pendingFirstRow =
    firstVisible &&
    !utilityView &&
    ordinaryFirstHandoff() &&
    pendingFirstTitleScope?.sessionId === firstSubmission.creation.sessionId
      ? firstSendRows.find(
          (row) => row.order === firstSubmission.firstSendOrder && row.pendingTitle,
        )
      : undefined;
  const firstSidebarSelection =
    firstDirectorySession?.id ??
    pendingFirstRow?.creation.sessionId ??
    (directory?.unavailable &&
    firstPublished &&
    !firstSubmission.worktree &&
    firstOpenPage.current === pageIntent.current
      ? firstSubmission.creation.sessionId
      : undefined);
  const firstTitleScope =
    pendingFirstTitleScope ??
    (firstVisible && !firstSubmission.worktree ? firstSubmission.creation : undefined);
  const firstSendOrder =
    localFirstProgress?.creation && localFirstProgress.creation === firstTitleScope
      ? localFirstProgress.firstSendOrder
      : firstSubmission?.firstSendOrder;
  const firstSortFor = useMemo(
    () => sortFirstSubmission.bind(undefined, directory, latestInputCommands),
    [directory, latestInputCommands],
  );
  const localFirstSort = useMemo(
    () => (firstSendOrder && firstTitleScope ? firstSortFor(firstSendOrder) : undefined),
    [firstSendOrder, firstTitleScope, firstSortFor],
  );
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
  // biome-ignore lint/correctness/useExhaustiveDependencies: The exact current attempt and preparation scope own this settlement.
  useEffect(() => {
    const original = firstRef.current;
    if (!original || original.worktree || original.result?.phase === 'failed') return;
    const current = state?.generation;
    if (current === undefined || current !== generation.current) return;
    const rejected = rejectedFirstInput(state, original.creation, original.commandId);
    if (!rejected) return;
    const value: NativeConversationResult = {
      kind: 'conversation',
      commandId: original.commandId,
      stage: 'input',
      creation: original.result?.creation ?? (confirmedFirstCreation || undefined),
      input: rejected,
      phase: 'failed',
      code: rejected.error,
    };
    if (value.creation?.input.firstInputCommandId === original.commandId || !value.creation) {
      void acceptFirstResult(value, original, current, firstOpenPage.current, true);
      return;
    }
    // A creation without a reserved preparation can already be in the directory.
    // Keep its existing selection, and restore only its exact cleared draft.
    const next = { ...original, result: value };
    firstRef.current = next;
    setFirstSubmission(next);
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
  }, [firstSubmission, state]);
  useLayoutEffect(() => {
    // A later cold read must not revive a first-input placeholder already
    // replaced by verified history. Keep its receipt/retry owner intact.
    if (firstSaved) savedFirstInput.current = firstInputIdentity;
  }, [firstSaved, firstInputIdentity]);
  const failureNoticesSince = failureNoticeWindow.current;
  const openingCommandId =
    firstVisible &&
    !firstSubmission.worktree &&
    !firstSaved &&
    firstSubmission.result?.phase !== 'failed' &&
    firstOpenPage.current === pageIntent.current
      ? firstSubmission.commandId
      : undefined;
  const displayLanguage = useLanguage();
  const projectedMessages = useMemo(
    () =>
      historyTools.hasOmitted ? displayMessages.filter(historyTools.include) : displayMessages,
    [displayMessages, historyTools],
  );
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
      displayLanguage,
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
        ? projectedMessages.filter((message) => !waitingForCompressionView(message))
        : projectedMessages,
      openingCommandId,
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
    transcriptProjection,
    verifiedReplyBodies,
    bridge,
    readingParent,
    displayMessages,
    projectedMessages,
    openingCommandId,
    runMessages.runs,
    toolMessages.entries,
    toolMessages.pendingMessageIds,
    selection,
    executionRecords,
    compressionProgress,
    manualCompressionCommands,
    manualCompressionNotice,
    displayLanguage,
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
    lastReportedCompressionRefusal,
    setCompressionNotice,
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
        messages: projectedMessages,
        replies: verifiedReplyBodies.current.size
          ? projectedMessages.map((message) =>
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
      projectedMessages,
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
  }, [setInputDeliveries, displayMessages, selection, withdrawnInputs]);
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
              : input.phase === 'unknown' ||
                  (dispatchingInputDraft?.commandId !== id && observedPhases.includes('unknown'))
                ? 'unknown'
                : 'sending';
        return [
          {
            ...nativePendingInputMessage(id, input, phase, selection),
            hasAttachments: !!(input.referenceSpan || input.files?.length || input.images?.length),
          },
        ];
      }),
    [
      inputDeliveries,
      dispatchingInputDraft?.commandId,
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
  }, [
    clearedInputDrafts,
    draftCache,
    selected,
    draftOwner,
    selection,
    displayMessages,
    rejectedInputs,
    pendingInputModels,
    withdrawnInputs,
    setDraft,
  ]);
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
  const inputSending =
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
  // The *returned* token proves creation with no input journal entry. An earlier
  // attempt's outgoing retry token is not proof about the current submission.
  const verifiedFirstInputRetry = !!(
    preparing &&
    inputIssue?.phase === 'failed' &&
    firstResult?.phase === 'failed' &&
    firstResult.commandId === inputIssue.id &&
    firstResult.firstInputRetryToken &&
    firstResult.stage !== 'input' &&
    firstResult.creation?.phase === 'created' &&
    firstResult.creation.input.firstInputCommandId === inputIssue.id &&
    firstSubmission &&
    !firstSubmission.worktree &&
    !desktopState.newWorktree &&
    firstSubmission.creation.workspaceId === newWorkspace &&
    firstSubmission.preparationScope === desktopState.newTextScope &&
    firstSubmission.targetBranch === desktopState.targetBranch
  );
  const inputIssueKey =
    inputIssue &&
    JSON.stringify([
      inputScopeKey,
      inputIssue.id,
      inputIssue.phase,
      firstResult?.commandId === inputIssue.id ? firstSubmission?.firstInputRetryToken : undefined,
      verifiedFirstInputRetry,
    ]);
  const inputIssueText =
    inputIssue &&
    (firstSubmission?.worktree &&
    firstResult?.commandId === inputIssue.id &&
    !firstResult.worktree &&
    inputIssue.reason !== 'native_request_too_large'
      ? displayText('activity', 'couldNotStartWorktreeCreationDraftRetained')
      : nativeInputErrorText(inputIssue.phase, inputIssue.reason, verifiedFirstInputRetry));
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
  const displayedFirstReply = useRef<string | undefined>(undefined);
  const firstReply = useFirstReply({
    submission:
      openingCommandId &&
      !firstRun &&
      (preparing || !transcript.turnActivity) &&
      !rejectedInputs.has(openingCommandId)
        ? firstSubmission
        : undefined,
    generation: state?.generation,
    earlyRun: state?.firstRun,
    activity: firstDirectorySession?.activity,
    unavailable: !!(
      directory?.unavailable ||
      state?.backgroundUnavailable ||
      state?.callerUnavailable ||
      (state?.executionObservation?.sessionId === firstSubmission?.creation.sessionId &&
        state?.executionObservation?.phase === 'unavailable') ||
      historyState.phase === 'unavailable'
    ),
  });
  useLayoutEffect(() => {
    if (firstReply) displayedFirstReply.current = firstInputIdentity;
    if (firstRun && (!firstRun.isActive || !executionUnconfirmed))
      confirmedFirstReply.current = firstInputIdentity;
  }, [firstReply, firstRun, firstInputIdentity, executionUnconfirmed]);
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
  // The selected view can still be empty between acceptance and the first Run.
  // In that gap a second draft has no follow-up target and would start a new turn.
  const awaitingFirstRun =
    !!pendingFirstReply &&
    firstResult?.phase === 'accepted' &&
    firstResult.input?.intent.commandId === pendingFirstReply &&
    !sessionUnavailable &&
    !selection?.runs.length &&
    !runMessages.runs.length;
  const sendLoading =
    inputSending ||
    awaitingFirstRun ||
    (!sessionUnavailable &&
      !directory?.unavailable &&
      ((frame.preparation && ordinaryFirstHandoff()) ||
        (!!pendingFirstReply &&
          (!activeExecutionRun || executionUnconfirmed) &&
          (sessionLoading || !!selection?.viewLoading))));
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
  }, [setReplyPreparation, ordinaryReplyObserved, ordinaryReplyFailed, ordinaryReplyId]);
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
  const pendingReplyId = pendingFirstReply ?? pendingOrdinaryReply;
  const pendingContinuationRunId =
    pendingOrdinaryReply &&
    replyPreparation?.continuation?.contextSelectionId === selection?.session.contextSelectionId
      ? replyPreparation?.continuation?.runId
      : undefined;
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
    selected,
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
  const messageEditor = useNativeMessageEditor(
    bridge,
    editorScope,
    showOperationMessage,
    (text) => {
      if (operationMessage?.text === text) dismissOperationMessage(operationMessage.id);
    },
  );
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
  return {
    toolPresentation,
    transcript,
    awaitingOpeningTurn,
    creationKeys,
    firstHasAttachments,
    firstWorktreeMessage,
    pendingInputModels,
    rejectedInputs,
    firstVisible,
    firstSaved,
    displayedFirstWorktreeStatus,
    firstWorktreeInputWithdrawn,
    firstInputConfirmed,
    firstReply,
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
    messageEditor,
    editorScope,
    inputIssue,
    inputScopeKey,
    firstPublished,
    worktreeStopCommand,
    visibleFirstPreparation,
    firstWorktreeVisible,
    canCompose,
    pendingReplyId,
    pendingContinuationRunId,
    preparingReplyId:
      pendingFirstReply && displayedFirstReply.current === firstInputIdentity
        ? undefined
        : pendingReplyId,
    awaitingFirstRun,
    approvalReadEpoch,
    approvalReadIntent,
    worktreeExitTarget,
    hasPendingRootInteraction,
    showingToolApproval,
    cancelCurrentRunDisabled,
    sendLoading: sendLoading || !!pendingContinuationRunId,
    sendInput,
    messageForEstimate,
    cancelCurrentRunBusinessDisabled,
    localWorktreeExit,
    hasPendingRootBusinessInteraction,
    displayedPermission,
    firstModelDisplay: firstComposer?.presentation?.model,
    hasPermissionDisplay,
    currentSendLabel,
  };
}
