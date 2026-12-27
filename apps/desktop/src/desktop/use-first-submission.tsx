import { ClientError } from '@kite-ai/client';
import { fallbackSessionTitle } from '@kite-ai/trajectory';
import { displayText } from '@kite-ai/ui/desktop/messages';
import { useCallback, useEffect, useRef } from 'react';
import { type BrowserDraftDocument, composeBrowserDraft } from '../browser-annotation-content';
import type { NativeConversationResult, NativeResult } from '../native-bridge';
import { manualCompressionFailure } from '../native-compression-status';
import { nativeInputErrorText } from '../native-input';
import { preparationWorkspaceId, sharedProjectlessWorkspaceId } from '../native-projectless';
import { nativeReadDeadline } from '../native-read-deadline';
import { worktreePreparationEnded, worktreeProgress } from '../native-worktree-preparation';
import { draftSignature, opportunisticSave, reconciledNoteRevision } from '../note-draft-revision';
import { promptTextForSend } from '../prompt-text';
import {
  firstConversationPublished,
  idleDraftQueue,
  imageScope,
  rejectedFirstInput,
  worktreeConversationCreated,
} from './shared';
import type { useConversationSummary } from './use-conversation-summary';
import type { useDesktopNavigation } from './use-desktop-navigation';
import type { useDesktopState } from './use-desktop-state';
import type { useDesktopWorkspace } from './use-desktop-workspace';
import type { useMessagePresentation } from './use-message-presentation';
import type { useSessionSelection } from './use-session-selection';

export function useFirstSubmission(
  desktopState: ReturnType<typeof useDesktopState>,
  sessionSelection: ReturnType<typeof useSessionSelection>,
  workspaceView: ReturnType<typeof useDesktopWorkspace>,
  conversationSummary: ReturnType<typeof useConversationSummary>,
  navigationActions: ReturnType<typeof useDesktopNavigation>,
  getMessagePresentation: () => Pick<
    ReturnType<typeof useMessagePresentation>,
    'visibleComposerAttachments' | 'worktreeRetryCommand'
  >,
) {
  const {
    firstSubmission,
    firstRef,
    parkedFirstSubmissions,
    refreshParkedFirstSubmissions,
    ordinaryFirstUnresolved,
    generation,
    preparationTextScope,
    preparationDrafts,
    dirtyDrafts,
    setFirstSubmission,
    firstSendRows,
    setFirstSendRows,
    planModes,
    firstOpenPage,
    pageIntent,
    newDraftOwner,
    newWorkspace,
    setSending,
    noteDraftStates,
    imageDrafts,
    modelChoices,
    draftCache,
    firstClearedDraft,
    selected,
    setNewDraft,
    draftOwner,
    setDraft,
    selectionRead,
    viewIntent,
    readLifecycle,
    newDraftRevision,
    bridge,
    worktreeCancelRequests,
    worktreeStopFocus,
    setWorktreeCancelCommands,
    showOperationMessage,
    showInputError,
    setFirstSendProgress,
    newImageScope,
    preparationDraftStore,
    newTextScope,
    newDraft,
    writing,
    directory,
    preparationReadsReady,
    state,
    preparationWorkspaceRegistered,
    newDraftReady,
    boundWorktreeDraft,
    loadedPlanModes,
    newModelReady,
    composerSource,
    ordinaryFirstHandoff,
    preparationAttachmentsBlocked,
    worktreeSendBlocked,
    firstWorktreePending,
    firstInputAwaitingApplication,
    contextIntent,
    newWorktree,
    firstWorktreeOwnsPreparation,
    projectless,
    projectlessCreation,
    newChoice,
    targetWorktreeBranch,
    newDraftSessionId,
    setReopenWorktree,
    latestInputCommands,
    submittedWorktreeDrafts,
    targetBranch,
    reportDraftPersistenceError,
    quitFeedback,
    setFirstPreflightError,
    draftRevision,
    noteSaveQueue,
    browserNotes,
    draft,
    clearDraftPersistenceError,
    noteRevision,
    preparing,
    preparationDraftReadable,
    setNewDraftReady,
    preparationBaselines,
    newDraftReadAttempt,
    pluginTrial,
    utilityView,
    pending,
    sending,
    pluginTrialRevision,
    onDraftFlushState,
    compressionRequest,
    setCompressionNotice,
    lastReportedCompressionRefusal,
  } = desktopState;
  const { readDirectory, select, readSelection, refresh, isCurrentRead } = sessionSelection;
  const {
    preparedPermission,
    selection,
    executionUnconfirmed,
    waitingForAskUserRef,
    waitingForPlanReviewRef,
    activeExecutionRun,
    manualCompressionNotice,
    displayMessages,
  } = workspaceView;
  const { selectedModelId, confirmedNextModel } = conversationSummary;
  const {
    changeSessionPlanMode,
    changePlanMode,
    settleWorktreeDraft,
    isSubmittedWorktreeDraft,
    writeInput,
    draftReferenceKeys,
    validateDraftReferences,
    changeNewDraft,
    firstIntent,
    rememberRestoredWorktreeDraft,
    changeDraft,
  } = navigationActions;

  function retireFirstRow(original: NonNullable<typeof firstSubmission>) {
    if (original.worktree) return;
    setFirstSendRows((rows) => {
      const remaining = rows.filter(
        (row) => row.commandId !== original.commandId || row.order !== original.firstSendOrder,
      );
      return remaining.length === rows.length ? rows : remaining;
    });
  }

  async function acceptFirstResult(
    value: NativeConversationResult,
    original: NonNullable<typeof firstSubmission>,
    current: number,
    page: number | undefined,
    sendingReceipt = false,
  ) {
    if (current !== generation.current || value.commandId !== original.commandId) return;
    const parked = parkedFirstSubmissions.current.get(original.commandId);
    if (parked) {
      if (
        current !== parked.generation ||
        parked.original.firstSendOrder !== original.firstSendOrder ||
        directory?.storeId !== original.creation.expectedStoreId ||
        (value.creation &&
          (value.creation.input.expectedStoreId !== original.creation.expectedStoreId ||
            value.creation.input.workspaceId !== original.creation.workspaceId ||
            value.creation.input.sessionId !== original.creation.sessionId)) ||
        (value.input &&
          (value.input.intent.commandId !== original.commandId ||
            value.input.sessionId !== original.creation.sessionId))
      )
        return;
      const command = value.input?.command;
      const applied =
        command?.status === 'applied' &&
        command.id === original.commandId &&
        command.originStoreId === original.creation.expectedStoreId &&
        command.sessionId === original.creation.sessionId;
      if (!applied && value.phase !== 'failed') {
        if (value.phase === 'unknown') retireFirstRow(original);
        return;
      }
      if (
        !applied &&
        parked.page === pageIntent.current &&
        value.stage !== 'input' &&
        value.firstInputRetryToken &&
        value.creation?.phase === 'created' &&
        value.creation.input.commandId === original.creation.commandId &&
        value.creation.input.firstInputCommandId === original.commandId
      ) {
        // Keep Main's original pre-dispatch proof for an explicit same-preparation retry.
        // It is no longer pending and must not attach to the currently visible project.
        parkedFirstSubmissions.current.set(original.commandId, {
          ...parked,
          original: { ...parked.original, result: value },
        });
      } else {
        parkedFirstSubmissions.current.delete(original.commandId);
      }
      refreshParkedFirstSubmissions((revision) => revision + 1);
      retireFirstRow(original);
      const saved =
        original.preparationScope && noteDraftStates.current.get(original.preparationScope);
      if (saved && !applied && saved.consumedCommand === original.commandId)
        saved.consumedCommand = undefined;
      if (applied && original.preparationScope) {
        const scope = original.preparationScope;
        // The ordinary text editor is shared. Clear only the original, untouched
        // snapshot; any draft actually edited in B has a different object.
        if (preparationDrafts.current.get(scope) === original.draft) {
          preparationDrafts.current.set(scope, { content: '' });
          if (newDraftOwner.current === scope)
            setNewDraft((text) => (text === original.draft.content ? '' : text));
        }
        if (original.imageScope)
          imageDrafts.accepted(original.imageScope, original.attachmentRevision, [
            ...(original.imageIds ?? []),
            ...(original.files?.map((file) => file.id) ?? []),
          ]);
      }
      // Main owns the durable outcome. Refresh its directory without selecting or editing another scope.
      void readDirectory().catch(() => {});
      return;
    }
    if (value.phase === 'failed' || value.phase === 'unknown') retireFirstRow(original);
    const previous = firstRef.current;
    if (
      previous?.commandId !== original.commandId ||
      previous.firstSendOrder !== original.firstSendOrder ||
      (!original.worktree &&
        previous.result?.input?.phase === 'rejected' &&
        value.input?.phase !== 'rejected') ||
      (value.phase === 'sending' && previous.result && !original.worktree)
    )
      return;
    if (original.worktree && previous.result) {
      const prior = previous.result;
      const advance =
        worktreeProgress(value.worktree?.status) - worktreeProgress(prior.worktree?.status);
      if (
        advance < 0 ||
        (prior.phase === 'failed' && value.phase !== 'failed') ||
        (prior.phase === 'accepted' && value.phase === 'sending') ||
        (prior.input?.command?.status === 'applied' &&
          value.input?.command?.status !== 'applied') ||
        (prior.phase === value.phase &&
          prior.stage === value.stage &&
          prior.worktree?.status === value.worktree?.status &&
          prior.worktree?.branch === value.worktree?.branch &&
          prior.worktree?.continuation?.commandId === value.worktree?.continuation?.commandId &&
          prior.worktree?.continuation?.switched === value.worktree?.continuation?.switched &&
          prior.creation?.phase === value.creation?.phase &&
          prior.input?.phase === value.input?.phase &&
          prior.input?.command?.status === value.input?.command?.status &&
          prior.code === value.code)
      )
        return;
    }
    const worktreeCreation =
      !!original.worktree && worktreeConversationCreated(value, original.creation);
    if (
      worktreeCreation &&
      original.preparationScope === preparationTextScope &&
      preparationDrafts.current.get(preparationTextScope) === original.draft
    ) {
      preparationDrafts.current.delete(preparationTextScope);
      dirtyDrafts.current.delete(preparationTextScope);
    }
    const nextSubmission = {
      ...previous,
      result: value,
      worktreeSessionCreated: previous.worktreeSessionCreated || worktreeCreation,
    };
    firstRef.current = nextSubmission;
    setFirstSubmission(nextSubmission);
    const provisional =
      !!original.worktree || value.creation?.input.firstInputCommandId === original.commandId;
    const published = firstConversationPublished(value);
    if (original.plan) {
      const { scope, token } = original.plan;
      const target = imageScope(original.creation.expectedStoreId, original.creation.sessionId);
      const remaining = planModes.current.get(scope);
      // A newer marker follows the still-owned preparation draft into its new Session.
      const ownsPreparation =
        firstOpenPage.current === pageIntent.current &&
        original.preparationScope === newDraftOwner.current &&
        preparationWorkspaceId(original.creation.workspaceId) === newWorkspace;
      if (
        scope !== target &&
        value.creation?.phase === 'created' &&
        (worktreeCreation || published) &&
        remaining &&
        (remaining === token || ownsPreparation)
      ) {
        if (!planModes.current.has(target))
          changeSessionPlanMode(
            original.creation.expectedStoreId,
            original.creation.sessionId,
            true,
          );
        changePlanMode(scope, false);
      }
    }
    if (original.worktree && (published || value.phase === 'failed'))
      settleWorktreeDraft(
        imageScope(original.creation.expectedStoreId, original.creation.sessionId),
        original.creation.sessionId,
        original.commandId,
        value.phase === 'accepted',
      );
    if (value.creation?.phase === 'created' && (worktreeCreation || published))
      markFirstCreation(original.commandId);
    if (sendingReceipt && (value.phase === 'failed' || value.phase === 'unknown'))
      setSending(false);
    if (
      value.phase === 'unknown' &&
      previous.result?.phase === 'unknown' &&
      value.creation?.phase === previous.result.creation?.phase &&
      value.creation?.input.sessionId === previous.result.creation?.input.sessionId
    )
      return;
    // Directory observation is recoverable independently of the known receipt.
    // Do not turn an acknowledged submission back into unknown or stop handoff.
    if (value.phase !== 'sending' || (worktreeCreation && !previous.result?.creation))
      void readDirectory().catch(() => {});
    if (value.creation?.phase === 'created' && published) {
      if (original.preparationScope) {
        const saved = noteDraftStates.current.get(original.preparationScope);
        if (saved && original.savedPreparationRevision !== undefined)
          saved.consumedCommand = original.commandId;
        if (preparationDrafts.current.get(original.preparationScope) === original.draft)
          preparationDrafts.current.set(original.preparationScope, { content: '' });
      }
      const sessionId = value.creation.input.sessionId;
      if (value.phase === 'accepted')
        imageDrafts.accepted(
          original.worktree
            ? imageScope(original.creation.expectedStoreId, sessionId)
            : (original.imageScope ?? ''),
          original.attachmentRevision,
          [...(original.imageIds ?? []), ...(original.files?.map((file) => file.id) ?? [])],
        );
      else if (original.imageScope && value.phase === 'failed')
        await imageDrafts.move(
          original.imageScope,
          imageScope(value.creation.input.expectedStoreId, sessionId),
        );
      if (!original.worktree || original.choice.modelId)
        modelChoices.current.set(
          JSON.stringify([
            value.creation.input.expectedStoreId,
            value.creation.input.workspaceId,
            sessionId,
          ]),
          original.choice,
        );
      const key = imageScope(value.creation.input.expectedStoreId, sessionId);
      const cachedDraft = draftCache.current.get(key);
      const cleared = firstClearedDraft.current;
      if (
        cachedDraft &&
        (cachedDraft === original.draft ||
          (cleared?.commandId === original.commandId && cachedDraft === cleared.draft))
      ) {
        const clear = value.phase === 'sending' || value.phase === 'accepted';
        const next = clear
          ? cachedDraft === original.draft
            ? { content: '' }
            : cachedDraft
          : original.draft;
        firstClearedDraft.current = clear
          ? { commandId: original.commandId, draft: next }
          : undefined;
        if (next !== cachedDraft) {
          draftCache.current.set(key, next);
          if (original.worktree && clear) {
            dirtyDrafts.current.delete(key);
            if (newDraftOwner.current === key && selected.current === sessionId)
              setNewDraft(next.content);
          }
          if (draftOwner.current === key && selected.current === sessionId) setDraft(next.content);
        }
      }
      if (
        (page === pageIntent.current || firstOpenPage.current === pageIntent.current) &&
        selected.current !== sessionId
      ) {
        // The selection records its own read recovery. Its failure cannot
        // invalidate the already acknowledged first-submission receipt. Later
        // receipt lookups leave that activation and its read retries in place.
        await select(sessionId, false).catch(() => {});
      } else if (
        original.worktree &&
        firstOpenPage.current === pageIntent.current &&
        selected.current === sessionId &&
        !selectionRead.current
      ) {
        // A same-session retry can advance the selected draft revision while
        // its original view stays open. Refresh the draft owner before retiring
        // the preparation copy, preserving the current conversation reading.
        await readSelection(sessionId, current, viewIntent.current, readLifecycle.current.epoch, {
          preserveHistory: true,
        }).catch(() => {});
      }
    } else {
      const restorePreparation =
        value.phase === 'failed' || worktreePreparationEnded(value.worktree?.status);
      if (provisional && restorePreparation && original.preparationScope) {
        const draft = noteDraftStates.current.get(original.preparationScope);
        if (draft?.consumedCommand === original.commandId) draft.consumedCommand = undefined;
      }
      if (
        (provisional ? restorePreparation : value.phase !== 'accepted') &&
        newDraftRevision.current === original.preparationRevision &&
        (!original.worktree ||
          (firstOpenPage.current === pageIntent.current &&
            original.preparationScope === newDraftOwner.current &&
            original.creation.workspaceId === newWorkspace))
      )
        setNewDraft((draft) => draft || original.draft.content);
    }
  }

  async function cancelWorktree(commandId: string, continueInWorkspace?: true) {
    const original = firstRef.current;
    if (
      !bridge ||
      !original?.worktree ||
      original.commandId !== commandId ||
      worktreeCancelRequests.current.has(commandId)
    )
      return;
    const current = generation.current;
    const page = firstOpenPage.current;
    const button = document.activeElement;
    if (button?.matches('.worktree-preparation-actions button'))
      worktreeStopFocus.current = { commandId, page, button };
    worktreeCancelRequests.current.add(commandId);
    setWorktreeCancelCommands(new Set(worktreeCancelRequests.current));
    try {
      const result = await bridge.request({
        method: 'conversation.cancel',
        generation: current,
        commandId,
        ...(continueInWorkspace && { continueInWorkspace }),
      });
      if (result && 'kind' in result && result.kind === 'conversation' && 'stage' in result)
        await acceptFirstResult(result, original, current, page);
    } catch (cause) {
      const code = cause instanceof ClientError ? cause.code : (cause as Error)?.message;
      if (
        current === generation.current &&
        page === pageIntent.current &&
        (code === 'caller_storage_unavailable' || code === 'draft_storage_unavailable')
      )
        showOperationMessage(
          continueInWorkspace
            ? displayText('activity', 'couldNotSaveSwitchRequestTryAgain')
            : displayText('activity', 'couldNotSaveStopRequestTryAgain'),
        );
    } finally {
      if (current === generation.current) void refresh().catch(() => {});
      worktreeCancelRequests.current.delete(commandId);
      setWorktreeCancelCommands(new Set(worktreeCancelRequests.current));
    }
  }
  function markFirstCreation(commandId: string) {
    setFirstSendProgress((progress) =>
      progress?.commandId === commandId && !progress.created
        ? { ...progress, created: true }
        : progress,
    );
  }
  function isPendingFirstDraft(key: string) {
    // Main still owns the submitted draft until the input receipt. The empty editor is temporary.
    if (isSubmittedWorktreeDraft(key)) return true;
    const first = firstRef.current;
    if (!first || key !== imageScope(first.creation.expectedStoreId, first.creation.sessionId))
      return false;
    const cached = draftCache.current.get(key);
    if (
      first.worktree &&
      first.result?.phase !== 'failed' &&
      !worktreePreparationEnded(first.result?.worktree?.status) &&
      cached === first.draft
    )
      return true;
    const cleared = firstClearedDraft.current;
    return (
      first.result?.phase === 'sending' &&
      cleared?.commandId === first.commandId &&
      cached === cleared.draft
    );
  }
  // Keep each temporary row across navigation, but retire it on exact input
  // rejection as well as directory handoff. The input can settle after the
  // acceptance IPC and even after the composer has left its original page.
  useEffect(() => {
    if (!firstSendRows.length) return;
    const sessions =
      directory && !directory.unavailable
        ? new Map(directory.sessions.map((session) => [session.id, session]))
        : undefined;
    setFirstSendRows((previous) => {
      const keep = previous.flatMap((row) => {
        if (rejectedFirstInput(state, row.creation, row.commandId)) return [];
        const { expectedStoreId, sessionId } = row.creation;
        if (!sessions) return [row];
        if (expectedStoreId !== directory?.storeId) return [];
        const session = sessions.get(sessionId);
        if (!session) return row.pendingTitle ? [row] : [];
        const run = session.activity?.run;
        if (session.deletedAt || (row.runId && row.runId !== run?.id)) return [];
        if (run ? !run.isActive : session.activity?.updatedAt != null) return [];
        // After publication keep only the ordering hint. A later directory
        // eviction or deletion must not bring back the temporary row.
        return [
          row.pendingTitle || run?.id !== row.runId
            ? { ...row, pendingTitle: undefined, runId: run?.id }
            : row,
        ];
      });
      return keep.length !== previous.length || keep.some((row, i) => row !== previous[i])
        ? keep
        : previous;
    });
  }, [directory, firstSendRows.length, setFirstSendRows, state]);

  function sendFirst(continueFromWorktreeFailure?: string) {
    const { images, files } = getMessagePresentation().visibleComposerAttachments(newImageScope);
    const draft = preparationDraftStore.current.get(newTextScope) ?? { content: newDraft };
    const plan = planModes.current.get(newImageScope);
    if (
      writing.current ||
      !bridge ||
      !directory ||
      (continueFromWorktreeFailure !== undefined &&
        continueFromWorktreeFailure !== getMessagePresentation().worktreeRetryCommand) ||
      !preparationReadsReady ||
      state?.callerUnavailable ||
      !preparationWorkspaceRegistered ||
      newDraftReady !== newTextScope ||
      (boundWorktreeDraft && !loadedPlanModes.current.has(newImageScope)) ||
      !newModelReady.ready ||
      !newModelReady.choice?.modelId ||
      (!draft.content.trim() && !images.length && !files.length) ||
      images.some((image) => image.loading || image.error) ||
      files.some((file) => file.error) ||
      preparationAttachmentsBlocked ||
      (!continueFromWorktreeFailure && worktreeSendBlocked) ||
      firstWorktreePending ||
      ordinaryFirstUnresolved ||
      ordinaryFirstHandoff() ||
      firstInputAwaitingApplication
    )
      return;
    const current = generation.current,
      page = pageIntent.current;
    const preparationContext = contextIntent.current;
    const prior = firstRef.current;
    const reservedHere = (attempt: typeof prior) =>
      !newWorktree &&
      !projectless &&
      attempt?.result?.phase === 'failed' &&
      !attempt.worktree &&
      attempt.preparationScope === newTextScope &&
      attempt.creation.expectedStoreId === directory.storeId &&
      attempt.creation.workspaceId === newWorkspace &&
      attempt.result.creation?.phase === 'created' &&
      attempt.result.creation.input.firstInputCommandId === attempt.commandId;
    const parkedRetry = reservedHere(prior)
      ? undefined
      : [...parkedFirstSubmissions.current.values()].find(
          (item) =>
            item.generation === current && item.page === page && reservedHere(item.original),
        );
    const retryPrior = parkedRetry?.original ?? prior;
    const retryReserved = reservedHere(retryPrior);
    const firstInputRetryToken = retryReserved
      ? retryPrior?.result?.firstInputRetryToken
      : undefined;
    if (retryReserved && (!firstInputRetryToken || retryPrior?.targetBranch !== targetBranch)) {
      showInputError(nativeInputErrorText('failed', 'conversation_original_unresolved'));
      return;
    }
    firstOpenPage.current = page;
    const retry =
      newWorktree &&
      firstWorktreeOwnsPreparation &&
      (prior?.result?.worktree?.status === 'cancelled' ||
        prior?.result?.worktree?.status === 'failed');
    const sessionId = crypto.randomUUID();
    if (
      projectless &&
      projectlessCreation.current &&
      prior?.creation.commandId === projectlessCreation.current.commandId &&
      prior.result?.creation?.phase === 'rejected'
    )
      projectlessCreation.current = {
        ...projectlessCreation.current,
        commandId: crypto.randomUUID(),
      };
    if (projectless && projectlessCreation.current?.expectedStoreId !== directory.storeId)
      projectlessCreation.current = {
        expectedStoreId: directory.storeId,
        workspaceId: sharedProjectlessWorkspaceId,
        commandId: crypto.randomUUID(),
        sessionId,
        title: '',
      };
    const activeRuns = new Map<string, string>();
    for (const session of directory.sessions) {
      const run = session.activity?.run;
      if (run?.isActive && preparationWorkspaceId(session.workspaceId) === newWorkspace)
        activeRuns.set(session.id, run.id);
    }
    const original: NonNullable<typeof firstSubmission> & {
      imageScope: string;
      preparationScope: string;
    } = {
      firstSendOrder: {
        sentAt: Date.now(),
        activeRuns,
        unpublished: new Map(
          firstSendRows
            .filter(({ creation }) => !activeRuns.has(creation.sessionId))
            .map(({ creation, commandId }) => [creation.sessionId, commandId]),
        ),
      },
      targetBranch,
      firstInputRetryToken,
      creation: (projectless
        ? projectlessCreation.current
        : retry
          ? prior.creation
          : retryReserved
            ? retryPrior?.creation
            : undefined) ?? {
        expectedStoreId: directory.storeId,
        workspaceId: newWorkspace,
        commandId: crypto.randomUUID(),
        sessionId,
        title: '',
      },
      commandId: retryReserved ? retryPrior!.commandId : crypto.randomUUID(),
      text: promptTextForSend(draft.content),
      draft,
      preparationRevision: newDraftRevision.current,
      imageScope: newImageScope,
      preparationScope: newTextScope,
      attachmentRevision: undefined as number | undefined,
      imageIds: images.map((image) => image.id),
      images: images.map(({ name }) => ({ name })),
      files,
      choice: newModelReady.choice ?? newChoice,
      presentation: newWorktree
        ? undefined
        : { sourceId: composerSource.current!.id, model: newModelReady.display },
      plan: { scope: newImageScope, token: plan },
      permissionMode: preparedPermission,
      worktree: newWorktree
        ? continueFromWorktreeFailure
          ? {}
          : { branch: targetWorktreeBranch }
        : undefined,
      continueFromWorktreeFailure,
      worktreeSessionCreated: retry && prior.worktreeSessionCreated,
    };
    // Local preparation has not dispatched an input. Keep this same editable
    // draft visible until its exact snapshot can become a submitted intent.
    if (!retry && !retryReserved) {
      firstRef.current = undefined;
      setFirstSubmission(undefined);
    }
    void writeInput(async () => {
      setFirstSendProgress({
        firstSendOrder: original.firstSendOrder,
        commandId: original.commandId,
        generation: current,
        creation: original.worktree ? undefined : original.creation,
        text: original.worktree ? undefined : original.text,
      });
      let dispatched = false;
      try {
        if (draftReferenceKeys(original.draft.content).length) {
          const normalized = await validateDraftReferences(
            original.draft.content,
            projectless ? undefined : original.creation.workspaceId,
            'new-conversation',
          );
          if (
            generation.current !== current ||
            pageIntent.current !== page ||
            contextIntent.current !== preparationContext
          )
            throw Error('native_selection_changed');
          if (preparationDraftStore.current.get(original.preparationScope) !== original.draft)
            throw Error('draft_changed_before_send');
          if (normalized !== original.draft.content) {
            changeNewDraft(normalized);
            if (!normalized.trim() && !original.imageIds?.length && !original.files?.length) return;
            original.draft = preparationDrafts.current.get(original.preparationScope)!;
            original.preparationRevision = newDraftRevision.current;
            original.text = promptTextForSend(original.draft.content);
          }
        }
        const saving = saveBrowserDraft(
          original.preparationScope,
          newDraftSessionId,
          {
            content: original.draft.content,
            browserAnnotations: [],
            annotationImageOffset: 0,
            outputFiles: [],
          },
          projectless ? undefined : original.creation.workspaceId,
        );
        // A worktree launch needs its durable transfer record. Ordinary sends
        // can use the live editor snapshot while autosave runs independently.
        if (original.worktree) await saving;
        else await opportunisticSave(saving);
        const savedDraft = noteDraftStates.current.get(original.preparationScope)!;
        const savedDraftId = savedDraft.id;
        const prepared =
          original.worktree ||
          firstInputRetryToken ||
          savedDraft.signature ===
            draftSignature({
              content: original.draft.content,
              browserAnnotations: [],
              annotationImageOffset: 0,
              outputFiles: [],
            });
        original.savedPreparationRevision = prepared ? savedDraft.revision : undefined;
        original.attachmentRevision = original.worktree
          ? await imageDrafts.flush(original.imageScope)
          : imageDrafts.revisionForSend(original.imageScope);
        if (
          generation.current !== current ||
          pageIntent.current !== page ||
          contextIntent.current !== preparationContext
        )
          throw Error('native_selection_changed');
        if (preparationDraftStore.current.get(original.preparationScope) !== original.draft)
          throw Error('draft_changed_before_send');
        // Publish the delivery and clear the composer only at the actual dispatch
        // boundary. Later edits now belong to the first Session, as before.
        if (parkedRetry) {
          if (parkedFirstSubmissions.current.get(original.commandId) !== parkedRetry)
            throw Error('native_selection_changed');
          parkedFirstSubmissions.current.delete(original.commandId);
        }
        setReopenWorktree(undefined);
        original.images = imageDrafts.submittedImages(
          original.creation.sessionId,
          original.commandId,
          images,
        );
        firstRef.current = original;
        latestInputCommands.current.set(
          imageScope(original.creation.expectedStoreId, original.creation.sessionId),
          original.commandId,
        );
        setFirstSubmission(original);
        const sessionKey = imageScope(
          original.creation.expectedStoreId,
          original.creation.sessionId,
        );
        draftCache.current.set(sessionKey, original.draft);
        setNewDraft('');
        // Only an exact committed source revision may be consumed by this first send.
        const owner = noteDraftStates.current.get(original.preparationScope);
        if (owner?.id === savedDraftId && owner.revision === original.savedPreparationRevision)
          owner.consumedCommand = original.commandId;
        if (boundWorktreeDraft && original.savedPreparationRevision !== undefined)
          submittedWorktreeDrafts.current.set(sessionKey, {
            commandId: original.commandId,
            id: savedDraftId,
            revision: original.savedPreparationRevision,
            draft: original.draft,
          });
        dispatched = true;
        if (!original.worktree && original.firstSendOrder) {
          const row = {
            creation: original.creation,
            commandId: original.commandId,
            pendingTitle: fallbackSessionTitle(original.text),
            order: original.firstSendOrder,
          };
          setFirstSendRows((previous) => [...previous, row]);
        }
        const value = await bridge.request({
          method: 'conversation.send',
          ...(firstInputRetryToken && { firstInputRetryToken }),
          preparationRevision: original.savedPreparationRevision,
          attachmentRevision: original.attachmentRevision,
          generation: current,
          creation: original.creation,
          intent: firstIntent(original),
          ...(original.draft.content.length > original.text.length
            ? {
                draftLineEndings: original.draft.content.slice(original.text.length),
              }
            : {}),
          imageIds: original.imageIds,
          fileIds: original.files?.filter((file) => file.prepared).map((file) => file.id),
          permissionMode: original.permissionMode,
          ...(continueFromWorktreeFailure && { continueFromWorktreeFailure }),
          ...(original.worktree
            ? {
                worktree: original.worktree,
                ...(boundWorktreeDraft
                  ? { attachmentSessionId: boundWorktreeDraft.sessionId }
                  : {}),
              }
            : { targetBranch }),
        });
        if (!value || !('kind' in value) || value.kind !== 'conversation' || !('stage' in value))
          throw Error('conversation_response_unknown');
        await acceptFirstResult(value, original, current, page, true);
      } catch (cause) {
        retireFirstRow(original);
        // No command exists when the local durable draft barrier failed. Do not query or label it unknown.
        if (!dispatched) {
          // An explicit send that never left the local draft barrier still needs
          // immediate failure feedback, not a later autosave warning or lookup.
          if (noteDraftStates.current.get(original.preparationScope)?.uncertain)
            reportDraftPersistenceError(
              original.preparationScope,
              '',
              quitFeedback.current.epoch,
              false,
            );
          const code = (cause as { code?: string })?.code ?? (cause as Error)?.message;
          if (code !== 'native_selection_changed') {
            const message = nativeInputErrorText('failed', code);
            if (retryReserved) {
              if (generation.current === current && pageIntent.current === page)
                showInputError(message);
            } else {
              setFirstPreflightError({
                generation: current,
                page,
                scope: original.preparationScope,
                message,
              });
            }
          }
          return;
        }
        const code = (cause as { code?: string })?.code ?? (cause as Error)?.message;
        const progress =
          firstRef.current?.commandId === original.commandId ? firstRef.current.result : undefined;
        const value: NativeConversationResult = {
          kind: 'conversation',
          commandId: original.commandId,
          phase:
            [
              'invalid_native_request',
              'native_request_too_large',
              'native_sender_denied',
              'conversation_submission_pending',
              'conversation_original_unresolved',
            ].includes(code) ||
            (original.worktree &&
              [
                'draft_revision_conflict',
                'caller_storage_unavailable',
                'draft_storage_unavailable',
                'conversation_worktree_unavailable',
              ].includes(code))
              ? 'failed'
              : 'unknown',
          stage: progress?.stage ?? 'create',
          creation: progress?.creation ?? (retryReserved ? prior?.result?.creation : undefined),
          worktree: progress?.worktree,
          code:
            original.worktree ||
            code === 'native_request_too_large' ||
            code === 'conversation_submission_pending'
              ? code
              : 'conversation_response_unknown',
        };
        if (firstRef.current?.commandId === original.commandId) {
          await acceptFirstResult(value, original, current, page, true);
        }
      } finally {
        setFirstSendProgress(undefined);
      }
    }, false);
  }
  function saveBrowserDraft(
    key: string,
    sessionId: string,
    document: BrowserDraftDocument,
    workspaceId?: string,
    stillCurrent: () => boolean = () => true,
    passive = false,
  ): Promise<void> {
    const currentGeneration = generation.current,
      owner = noteDraftStates.current.get(key),
      snapshot =
        sessionId === 'new-conversation'
          ? preparationDrafts.current.get(key)
          : draftCache.current.get(key);
    const ownsSnapshot = () =>
      stillCurrent() &&
      (sessionId === 'new-conversation'
        ? preparationDrafts.current.get(key)
        : draftCache.current.get(key)) === snapshot;
    const task = async () => {
      if (
        !bridge ||
        generation.current !== currentGeneration ||
        noteDraftStates.current.get(key) !== owner
      )
        throw Error('native_selection_changed');
      if (!ownsSnapshot()) return;
      const saved = owner;
      if (!saved) throw Error('browser_draft_save_unconfirmed');
      // A send may proceed while this save is awaiting IPC. It owns the next
      // draft, not the revision this write is reconciling.
      let expectedConsumption = saved.consumedCommand;
      const finishConsumption = () => {
        if (saved.consumedCommand === expectedConsumption) saved.consumedCommand = undefined;
        expectedConsumption = undefined;
      };
      // A still-running Main from before optional comments rejects these drafts
      // during decoding. Only message snapshots are self-contained. Never flatten
      // Office sources, attachments requiring validation, or annotation bindings.
      const canUseText =
        !!document.references?.length &&
        document.references.every((r) => r.source.kind === 'message') &&
        !document.outputFiles?.length &&
        !document.browserAnnotations?.length;
      const asText = (): BrowserDraftDocument => ({
        content: composeBrowserDraft(document),
        outputFiles: [],
        annotationImageOffset: 0,
      });
      let payload = saved.messageQuotesAsText && canUseText ? asText() : document;
      let serialized = draftSignature(payload);
      const readDraft = async () => {
        const observed = await bridge.request({
          method: 'draft.read',
          generation: currentGeneration,
          sessionId,
          ...(workspaceId ? { workspaceId } : {}),
        });
        if (generation.current !== currentGeneration || noteDraftStates.current.get(key) !== saved)
          throw Error('native_selection_changed');
        if (
          !observed ||
          !('revision' in observed) ||
          !('content' in observed) ||
          observed.id !== saved.id ||
          observed.workspaceId !== saved.workspaceId ||
          (sessionId === 'new-conversation'
            ? JSON.stringify([observed.storeId, 'new-conversation'])
            : imageScope(observed.storeId, observed.rootSessionId)) !== key
        )
          throw Error('browser_draft_save_unconfirmed');
        return observed;
      };
      const reconcile = async (knownDraft?: Awaited<ReturnType<typeof readDraft>>) => {
        // After a cold open, Main may consume the exact saved revision before its
        // receipt reaches this renderer. The matching draft read proves that transition.
        const commandId = expectedConsumption ?? knownDraft?.consumedFrom?.commandId;
        if (!commandId) return false;
        const observed = knownDraft ?? (await readDraft());
        if (
          observed.revision !== saved.revision &&
          (observed.content !== '' ||
            observed.browserAnnotations?.length ||
            observed.references?.length ||
            observed.outputFiles?.length)
        )
          throw Error('browser_draft_save_unconfirmed');
        const previous = saved.revision;
        const revision = reconciledNoteRevision(previous, commandId, observed);
        if (revision === previous) return false;
        // The exact committed clear updates the durable baseline even if this
        // write has been superseded. A later edit may retype the consumed text.
        saved.revision = revision;
        saved.signature = draftSignature(observed);
        finishConsumption();
        return true;
      };
      const confirm = (revision: number, content: string, signature: string) => {
        finishConsumption();
        saved.revision = revision;
        saved.managed = true;
        saved.savedContent = content;
        saved.signature = signature;
        if (generation.current === currentGeneration && selected.current === sessionId)
          draftRevision.current = revision;
      };
      if (saved.uncertain) {
        // Navigation must not start a second stalled write for the same failed
        // autosave. Explicit send, a new edit or a fresh quit can retry it.
        if (passive && saved.uncertain === serialized)
          throw Error('browser_draft_save_unconfirmed');
        // A failed IPC reply can mean either side of the commit. Only adopt the
        // exact attempted write, never rebase an edit onto another writer's draft.
        const observed = await readDraft();
        if (
          observed.revision === saved.revision + 1 &&
          draftSignature(observed) === saved.uncertain
        )
          confirm(observed.revision, observed.content, saved.uncertain);
        else if (observed.revision === saved.revision) {
          if (saved.signature && draftSignature(observed) !== saved.signature)
            throw Error('browser_draft_save_unconfirmed');
        } else if (!(await reconcile(observed))) throw Error('browser_draft_save_unconfirmed');
        saved.uncertain = undefined;
        if (!ownsSnapshot()) return;
      }
      await reconcile();
      if (!ownsSnapshot()) return;
      if (saved.signature === serialized) {
        if (!snapshot || snapshot.content === document.content) dirtyDrafts.current.delete(key);
        clearDraftPersistenceError(key);
        return;
      }
      let expectedRevision = saved.revision;
      const persist = () =>
        bridge.request({
          method: 'draft.write',
          generation: currentGeneration,
          sessionId,
          ...(workspaceId ? { workspaceId } : {}),
          revision: expectedRevision,
          ...payload,
          browserAnnotations: payload.browserAnnotations ?? [],
          references: payload.references ?? [],
        });
      const write = async () => {
        try {
          return await persist();
        } catch (error) {
          const code = (error as { code?: string })?.code ?? (error as Error)?.message;
          if (code !== 'content_reference_invalid' || !canUseText || payload !== document)
            throw error;
          if (
            !ownsSnapshot() ||
            generation.current !== currentGeneration ||
            noteDraftStates.current.get(key) !== saved
          )
            throw Error('native_selection_changed');
          payload = asText();
          serialized = draftSignature(payload);
          saved.messageQuotesAsText = true;
          // Same revision and scope. This retries only a rejected local write,
          // never a submit or an ambiguous IPC failure.
          return persist();
        }
      };
      let result: NativeResult;
      try {
        try {
          result = await write();
        } catch (cause) {
          const code = (cause as { code?: string })?.code ?? (cause as Error)?.message;
          if (code === 'native_selection_changed' && selected.current === sessionId) {
            // Main rejected before touching the draft during a view refresh.
            await refresh().catch(() => {});
            if (
              selected.current !== sessionId ||
              generation.current !== currentGeneration ||
              noteDraftStates.current.get(key) !== saved
            )
              throw cause;
            if (!ownsSnapshot()) return;
            result = await write();
          } else {
            if (code !== 'draft_revision_conflict') throw cause;
            const observed = await readDraft();
            const observedDocument = draftSignature(observed);
            if (observed.revision === expectedRevision + 1 && observedDocument === serialized) {
              result = observed;
            } else {
              // Only an acknowledged input may advance a changed draft baseline.
              const advanced = await reconcile(observed);
              if (!ownsSnapshot()) return;
              if (!advanced) throw cause;
              expectedRevision = saved.revision;
              result = await write();
            }
          }
        }
      } catch (cause) {
        const code = (cause as { code?: string })?.code ?? (cause as Error)?.message;
        if (code !== 'native_selection_changed') saved.uncertain = serialized;
        throw cause;
      }
      if (
        !result ||
        !('revision' in result) ||
        !('content' in result) ||
        result.revision !== expectedRevision + 1 ||
        result.id !== saved.id ||
        result.workspaceId !== saved.workspaceId ||
        (sessionId === 'new-conversation'
          ? JSON.stringify([result.storeId, 'new-conversation'])
          : imageScope(result.storeId, result.rootSessionId)) !== key ||
        draftSignature(result) !== serialized
      ) {
        saved.uncertain = serialized;
        throw Error('browser_draft_save_unconfirmed');
      }
      confirm(result.revision, result.content, serialized);
      if (ownsSnapshot() && (!snapshot || snapshot.content === document.content))
        dirtyDrafts.current.delete(key);
      clearDraftPersistenceError(key);
    };
    const pendingSave = noteSaveQueue.current.then(task, task).catch((error) => {
      dirtyDrafts.current.add(key);
      throw error;
    });
    const queued = pendingSave.catch(() => {});
    noteSaveQueue.current = queued;
    void queued.then(() => {
      if (noteSaveQueue.current === queued) noteSaveQueue.current = idleDraftQueue;
    });
    return pendingSave;
  }
  // This write is serialized behind the target save. If it failed or the
  // user edited again, only a later successful save may retire the copy.
  async function clearTransferredDraft(targetKey: string) {
    const empty = preparationDrafts.current.get(preparationTextScope);
    if (empty?.transfer?.targetKey !== targetKey) return;
    await saveBrowserDraft(
      preparationTextScope,
      'new-conversation',
      { content: '', browserAnnotations: [], annotationImageOffset: 0, outputFiles: [] },
      empty.transfer.workspaceId,
      () => !dirtyDrafts.current.has(targetKey),
    );
    if (!dirtyDrafts.current.has(targetKey)) empty.transfer = undefined;
  }
  const persistNoteDraft = useRef<(notify?: boolean) => Promise<void>>(() => Promise.resolve());
  persistNoteDraft.current = (notify = true) => {
    if (!selection || !bridge || selection.session.parentSessionId) return noteSaveQueue.current;
    const key = imageScope(selection.storeId, selection.session.id);
    const feedbackEpoch = quitFeedback.current.epoch;
    if (
      selected.current !== selection.session.id ||
      draftOwner.current !== key ||
      isPendingFirstDraft(key) ||
      browserNotes.blocked(key) ||
      (!(draftCache.current.get(key)?.content ?? draft) &&
        !dirtyDrafts.current.has(key) &&
        !browserNotes.references(key).length &&
        !browserNotes.get(key).length &&
        !imageDrafts.files(key).some((file) => file.output) &&
        !noteDraftStates.current.get(key)?.managed)
    )
      return noteSaveQueue.current;
    try {
      const document = {
        content: draftCache.current.get(key)?.content ?? draft,
        ...browserNotes.referenceFields(key),
        browserAnnotations: browserNotes.document(key),
        annotationImageOffset: imageDrafts.get(key).length,
        outputFiles: imageDrafts.files(key).flatMap((file) => (file.output ? [file.output] : [])),
      };
      return saveBrowserDraft(
        key,
        selection.session.id,
        document,
        undefined,
        () => !isPendingFirstDraft(key),
        notify,
      ).then(
        () => {
          clearDraftPersistenceError(key);
          return clearTransferredDraft(key);
        },
        (error) => {
          const code = (error as { code?: string })?.code ?? (error as Error)?.message;
          if (code !== 'native_selection_changed')
            reportDraftPersistenceError(
              key,
              displayText('activity', 'draftSaveUnconfirmedTextRemainsInThis'),
              feedbackEpoch,
              notify,
            );
          throw error;
        },
      );
    } catch (error) {
      // Snapshot preparation has not completed; quit/send must not claim it is durable.
      return Promise.reject(error);
    }
  };
  const noteSaveSignal = selection
    ? JSON.stringify([
        imageScope(selection.storeId, selection.session.id),
        selection.viewLoading,
        state?.backgroundUnavailable,
        noteRevision,
        draft,
        imageDrafts.get(imageScope(selection.storeId, selection.session.id)).length,
        imageDrafts
          .files(imageScope(selection.storeId, selection.session.id))
          .flatMap((file) => (file.output ? [file.output] : [])),
      ])
    : '';
  const noteSaveTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const scheduleNoteSave = useCallback(() => {
    clearTimeout(noteSaveTimer.current);
    noteSaveTimer.current = setTimeout(() => void persistNoteDraft.current().catch(() => {}), 500);
  }, []);
  useEffect(() => {
    if (!noteSaveSignal) return;
    scheduleNoteSave();
    return () => clearTimeout(noteSaveTimer.current);
  }, [noteSaveSignal, scheduleNoteSave]);
  const persistPreparationDraft = useRef<(notify?: boolean) => Promise<void>>(() =>
    Promise.resolve(),
  );
  persistPreparationDraft.current = (notify = true) => {
    const feedbackEpoch = quitFeedback.current.epoch;
    const content = preparationDraftStore.current.get(newTextScope)?.content;
    if (
      !preparing ||
      !bridge ||
      newDraftOwner.current !== newTextScope ||
      content === undefined ||
      isPendingFirstDraft(newTextScope)
    )
      return noteSaveQueue.current;
    const saved = noteDraftStates.current.get(newTextScope);
    if (!dirtyDrafts.current.has(newTextScope) && !saved?.uncertain) return noteSaveQueue.current;
    if (!preparationReadsReady || newDraftReady !== newTextScope || !saved)
      return Promise.reject(Error('draft_not_loaded'));
    return saveBrowserDraft(
      newTextScope,
      newDraftSessionId,
      {
        content,
        browserAnnotations: [],
        annotationImageOffset: 0,
        outputFiles: [],
      },
      newWorkspace,
      () => !isPendingFirstDraft(newTextScope),
    ).then(
      () => clearDraftPersistenceError(newTextScope),
      (error) => {
        reportDraftPersistenceError(
          newTextScope,
          displayText('activity', 'newChatDraftSaveUnconfirmedTextRemains'),
          feedbackEpoch,
          notify,
        );
        throw error;
      },
    );
  };
  // A fresh preparation has a Store-private draft. A confirmed worktree Session owns its draft.
  // biome-ignore lint/correctness/useExhaustiveDependencies: The explicit same-page retry starts a new read even when the owner is unchanged.
  useEffect(() => {
    if (!preparing || !bridge || !directory?.storeId || !state?.generation) return;
    if (!preparationDraftReadable) {
      setNewDraftReady('');
      return;
    }
    let active = true;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let releaseRetry: (() => void) | undefined;
    const key = newTextScope,
      storeId = directory.storeId,
      current = state.generation,
      feedbackEpoch = quitFeedback.current.epoch;
    const submitted = boundWorktreeDraft && submittedWorktreeDrafts.current.get(key);
    newDraftOwner.current = key;
    setNewDraft(preparationDraftStore.current.get(key)?.content ?? '');
    setNewDraftReady('');
    const ownsRead = () =>
      active && generation.current === current && newDraftOwner.current === key;
    void (async () => {
      await noteSaveQueue.current;
      let saved: NativeResult = null;
      for (const delay of [100, 250, 500, 0]) {
        if (!ownsRead()) return;
        try {
          saved = await nativeReadDeadline(
            bridge.request({
              method: 'draft.read',
              generation: current,
              sessionId: newDraftSessionId,
            }),
          );
          break;
        } catch (error) {
          if (!ownsRead()) return;
          const code = (error as { code?: string })?.code ?? (error as Error)?.message;
          if (
            !delay ||
            ![
              'draft_association_unavailable',
              'directory_observation_changed',
              'native_generation_changed',
            ].includes(code ?? '')
          )
            throw error;
          await new Promise<void>((resolve) => {
            releaseRetry = resolve;
            retryTimer = setTimeout(resolve, delay);
          });
          if (!ownsRead()) return;
          if (
            code === 'draft_association_unavailable' ||
            code === 'directory_observation_changed'
          ) {
            // A retained directory is display-only while Main is replacing its
            // workspace observation. Refresh the same Store before retrying.
            const observed = await nativeReadDeadline(
              bridge.request({ method: 'directory', generation: current }),
            ).catch(() => undefined);
            if (!ownsRead()) return;
            if (observed && 'workspaces' in observed && observed.storeId !== storeId) return;
          }
        }
      }
      if (!ownsRead()) return;
      if (
        !saved ||
        !('content' in saved) ||
        !('revision' in saved) ||
        saved.storeId !== storeId ||
        saved.rootSessionId !== newDraftSessionId ||
        saved.workspaceId !== (boundWorktreeDraft?.workspaceId ?? 'new-conversation') ||
        typeof saved.id !== 'string' ||
        !saved.id ||
        typeof saved.content !== 'string' ||
        saved.browserAnnotations?.length ||
        saved.outputFiles?.length ||
        (saved.annotationImageOffset ?? 0) !== 0 ||
        !Number.isSafeInteger(saved.revision) ||
        saved.revision < 0
      )
        throw Error('draft_not_loaded');
      const submittedRevision =
        submitted && saved.id === submitted.id && saved.revision === submitted.revision;
      // A read begun before admission can still return the submitted revision.
      if (submittedRevision && submitted.accepted) return;
      const owner = {
        id: saved.id,
        workspaceId: saved.workspaceId,
        revision: saved.revision,
        managed: !!saved.content,
        consumedCommand: submittedRevision ? submitted.commandId : undefined,
        signature: JSON.stringify({
          content: saved.content,
          browserAnnotations: [],
          annotationImageOffset: 0,
          outputFiles: [],
        }),
      };
      const local = preparationDraftStore.current.get(key);
      if (local && dirtyDrafts.current.has(key)) {
        const prior = preparationBaselines.current.get(key);
        if (
          prior?.id !== owner.id ||
          (local.content !== saved.content &&
            (prior.revision !== owner.revision || prior.signature !== owner.signature))
        ) {
          // Never silently rebase an unsaved edit over a different durable revision.
          // Revoke direct save/first-send paths too; keep both copies intact.
          noteDraftStates.current.delete(key);
          reportDraftPersistenceError(
            key,
            displayText('activity', 'theSavedNewChatDraftConflictsWith'),
            feedbackEpoch,
          );
          return;
        }
        if (local.content === saved.content) dirtyDrafts.current.delete(key);
      } else if (local?.content !== saved.content)
        preparationDraftStore.current.set(key, { content: saved.content });
      preparationBaselines.current.set(key, owner);
      noteDraftStates.current.set(key, owner);
      if (boundWorktreeDraft) rememberRestoredWorktreeDraft(key, saved);
      setNewDraft(preparationDraftStore.current.get(key)!.content);
      setNewDraftReady(key);
      clearDraftPersistenceError(key);
    })().catch(() => {
      if (ownsRead())
        reportDraftPersistenceError(
          key,
          displayText('activity', 'newChatDraftLoadingUnconfirmedKeepThis'),
          feedbackEpoch,
        );
    });
    return () => {
      active = false;
      clearTimeout(retryTimer);
      releaseRetry?.();
    };
  }, [
    bridge,
    preparing,
    preparationDraftReadable,
    newDraftReadAttempt,
    directory?.storeId,
    state?.generation,
    newTextScope,
    clearDraftPersistenceError,
    reportDraftPersistenceError,
  ]);
  // The trial is scoped to this exact preparation visit and adopts only an observed empty draft.
  // biome-ignore lint/correctness/useExhaustiveDependencies: The listed ownership/readiness changes drive the one-shot handoff.
  useEffect(() => {
    const trial = pluginTrial.current;
    if (!trial) return;
    if (
      trial.page !== pageIntent.current ||
      trial.storeId !== directory?.storeId ||
      trial.generation !== state?.generation ||
      !preparing ||
      utilityView
    ) {
      pluginTrial.current = undefined;
      return;
    }
    if (!preparationReadsReady || newDraftReady !== newTextScope || preparationAttachmentsBlocked)
      return;
    pluginTrial.current = undefined;
    if (pending || sending || firstInputAwaitingApplication || ordinaryFirstUnresolved) return;
    if (preparationDrafts.current.get(newTextScope)?.content !== '') return;
    if (imageDrafts.get(newImageScope).length || imageDrafts.files(newImageScope).length) return;
    changeNewDraft(trial.text);
  }, [
    pluginTrialRevision,
    preparing,
    utilityView,
    directory?.storeId,
    state?.generation,
    preparationReadsReady,
    newDraftReady,
    newTextScope,
    newImageScope,
    preparationAttachmentsBlocked,
  ]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: Each edit restarts the debounce; the callback reads the latest synchronous snapshot.
  useEffect(() => {
    if (!preparing || newDraftReady !== newTextScope) return;
    const timer = setTimeout(() => void persistPreparationDraft.current().catch(() => {}), 500);
    return () => clearTimeout(timer);
  }, [preparing, newDraft, newTextScope, newDraftReady]);
  const flushDrafts = useRef<() => Promise<void>>(() => Promise.resolve());
  flushDrafts.current = async () => {
    const quitEpoch = quitFeedback.current.active ? quitFeedback.current.epoch : undefined;
    await persistPreparationDraft.current(false);
    if (
      quitEpoch !== undefined &&
      (!quitFeedback.current.active || quitEpoch !== quitFeedback.current.epoch)
    )
      throw Error('draft_save_unconfirmed');
    await persistNoteDraft.current(false);
    await imageDrafts.flushForQuit();
    // Existing asynchronous handoffs may have delivered a newer draft while
    // attachment preparation settled. Confirm the latest owner snapshot too.
    await persistPreparationDraft.current(false);
    await persistNoteDraft.current(false);
    await noteSaveQueue.current;
    if (
      dirtyDrafts.current.size ||
      [...noteDraftStates.current.values()].some((saved) => saved.uncertain)
    )
      throw Error('draft_save_unconfirmed');
  };
  useEffect(
    () =>
      bridge?.registerDraftFlush?.(
        () => flushDrafts.current(),
        (active) => onDraftFlushState.current(active),
      ),
    [onDraftFlushState, bridge],
  );
  async function compactCurrentSession(draftKey: string) {
    if (!bridge || !state || !selection || selected.current !== selection.session.id) return;
    if (compressionRequest.current) return;
    if (
      imageDrafts.get(draftKey).length ||
      imageDrafts.files(draftKey).length ||
      browserNotes.get(draftKey).length
    )
      return;
    const showCompressionRejection = (code: string) =>
      showOperationMessage(manualCompressionFailure(code, true).message);
    if (!selection.canReadContext) return showCompressionRejection('capability_unavailable');
    const viewSelection = selection.viewSelection;
    if (viewSelection === undefined || selection.viewLoading || draftOwner.current !== draftKey)
      return showCompressionRejection('context_view_unavailable');
    if (selection.permissionUnavailable)
      return showCompressionRejection('compression_permission_unverified');
    if (executionUnconfirmed) return showCompressionRejection('compression_execution_unverified');
    if (writing.current) return showCompressionRejection('compression_input_submitting');
    if (waitingForAskUserRef.current || waitingForPlanReviewRef.current)
      return showCompressionRejection('compression_waiting_for_answer');
    if (activeExecutionRun) return showCompressionRejection('compression_run_active');
    const current = state.generation;
    const epoch = readLifecycle.current.epoch;
    const nonce = viewIntent.current;
    const existing = state.compressionSubmissions?.find(
      (entry) =>
        entry.kind === 'compress' &&
        entry.sessionId === selection.session.id &&
        entry.intent.expectedStoreId === selection.storeId &&
        entry.intent.expectedContextSelectionId === selection.session.contextSelectionId &&
        entry.intent.expectedCompressionId === null &&
        entry.intent.focusBytes === 0 &&
        entry.phase === 'unknown',
    );
    const commandId = existing?.intent.commandId ?? crypto.randomUUID();
    if (!existing && selectedModelId && !confirmedNextModel)
      return showCompressionRejection('model_unavailable');
    const model = existing ? existing.intent : confirmedNextModel;
    const reportCompressionFailure = (
      cause?: unknown,
      rejected = false,
      originalId = commandId,
    ) => {
      const { outcomeUnknown, message } = manualCompressionFailure(cause, rejected);
      setCompressionNotice((notice) =>
        notice?.commandId !== commandId
          ? notice
          : outcomeUnknown
            ? { ...notice, outcomeUnknown: true }
            : undefined,
      );
      if (
        isCurrentRead(current, epoch, nonce) &&
        lastReportedCompressionRefusal.current !== originalId
      ) {
        if (rejected) lastReportedCompressionRefusal.current = originalId;
        showOperationMessage(message);
      }
    };
    compressionRequest.current = true;
    setCompressionNotice({
      generation: current,
      storeId: selection.storeId,
      sessionId: selection.session.id,
      commandId,
      afterMessageId:
        manualCompressionNotice?.commandId === commandId
          ? manualCompressionNotice.afterMessageId
          : displayMessages.at(-1)?.id,
    });
    changeDraft('');
    try {
      const result = await bridge.request({
        method: 'context.compressCurrent',
        generation: current,
        sessionId: selection.session.id,
        viewSelection,
        commandId,
        ...(model?.modelId === undefined ? {} : { modelId: model.modelId }),
        ...(model?.reasoningEffort === undefined ? {} : { reasoningEffort: model.reasoningEffort }),
      });
      if (
        !result ||
        !('kind' in result) ||
        result.kind !== 'context.compress' ||
        !('id' in result) ||
        !('originStoreId' in result) ||
        result.originStoreId !== selection.storeId ||
        !('sessionId' in result) ||
        result.sessionId !== selection.session.id ||
        !('status' in result)
      )
        throw Error('compression_receipt_mismatch');
      if (result.status === 'rejected') reportCompressionFailure(result.receipt, true, result.id);
      else if (result.status === 'needs_review') reportCompressionFailure();
      else
        setCompressionNotice((notice) =>
          notice?.commandId === commandId
            ? { ...notice, commandId: result.id, accepted: true }
            : notice,
        );
    } catch (cause) {
      reportCompressionFailure(cause);
    } finally {
      compressionRequest.current = false;
      await refresh().catch(() => {});
    }
  }
  return {
    persistPreparationDraft,
    persistNoteDraft,
    clearTransferredDraft,
    isPendingFirstDraft,
    saveBrowserDraft,
    acceptFirstResult,
    scheduleNoteSave,
    compactCurrentSession,
    markFirstCreation,
    cancelWorktree,
    sendFirst,
  };
}
