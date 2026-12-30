import { ClientError } from '@kite-ai/client';
import { questionDraftKey } from '@kite-ai/ui';
import { displayText } from '@kite-ai/ui/desktop/messages';
import { annotationReceiptRefs } from '../browser-annotation-content';
import type {
  NativeAnswerMetadata,
  NativeDirectory,
  NativeResult,
  NativeState,
} from '../native-bridge';
import { nativeExecutionObservation } from '../native-execution-observation';
import { type NativePreparedModels, nativeModelScope } from '../native-model-picker';
import { afterNativePresentation } from '../native-presentation-frame';
import { nativeReadDeadline } from '../native-read-deadline';
import { resolveNativeWorktreeExit } from '../native-worktree-navigation';
import {
  draftSignature,
  isCommittedPlainDraftClear,
  opportunisticSave,
} from '../note-draft-revision';
import { outputDraftLabel, outputDraftUri } from '../output-files-bridge';
import {
  firstConversationPublished,
  idleDraftQueue,
  imageScope,
  nativeHistoryScope,
  type StateReadIntent,
} from './shared';
import type { useDesktopNavigation } from './use-desktop-navigation';
import type { useDesktopState } from './use-desktop-state';
import type { useDesktopWorkspace } from './use-desktop-workspace';
import type { useFirstSubmission } from './use-first-submission';

// A state notification can overtake select(). After reconnect, only the new
// epoch can supply the view and its permissions. Compare cursors within it.
function selectionReceipt(receipt: NativeState, latest?: NativeState): NativeState {
  const target = receipt.selection;
  if (!target || !latest || latest.generation !== receipt.generation) return receipt;
  const epoch = receipt.historyEpoch ?? 0;
  const latestEpoch = latest.historyEpoch ?? 0;
  if (latestEpoch < epoch) return receipt;
  const selection = latest.selection;
  if (
    !selection ||
    selection.storeId !== target.storeId ||
    selection.session.id !== target.session.id ||
    selection.session.workspaceId !== target.session.workspaceId ||
    selection.viewSelection !== target.viewSelection
  ) {
    if (latestEpoch > epoch) throw Error('native_selection_unavailable');
    return receipt;
  }
  if (latestEpoch > epoch) return latest;
  const cursor = nativeExecutionObservation(receipt)?.observedCursor ?? target.historyCursor;
  const pending = nativeExecutionObservation(latest);
  return pending && cursor !== undefined && BigInt(pending.observedCursor) > BigInt(cursor)
    ? latest
    : receipt;
}

/** A durable accepted answer can clear only its own immutable question draft. */
export function acceptedAnswerDraftKey(saved: NativeAnswerMetadata): string | undefined {
  const card = saved.interaction;
  if (
    saved.phase !== 'accepted' ||
    card.kind !== 'question' ||
    !card.sessionId ||
    !card.inputDigest ||
    saved.scope.storeId !== saved.request.expectedStoreId ||
    card.revision !== saved.request.expectedRevision
  )
    return undefined;
  return JSON.stringify([
    saved.scope.storeId,
    card.sessionId,
    saved.scope.sessionId,
    card.id,
    card.revision,
    card.inputDigest,
  ]);
}

export function useSessionSelection(
  desktopState: ReturnType<typeof useDesktopState>,
  getWorkspaceView: () => Pick<
    ReturnType<typeof useDesktopWorkspace>,
    'setModelInputTarget' | 'selection'
  >,
  getNavigationActions: () => Pick<
    ReturnType<typeof useDesktopNavigation>,
    | 'prepareConversation'
    | 'settleWorktreeDraft'
    | 'consumeInputDraft'
    | 'rememberConsumedDraft'
    | 'reconcileRestoredPlainDraft'
    | 'rememberRestoredWorktreeDraft'
    | 'trimSavedDrafts'
  >,
  getFirstSubmissionFlow: () => Pick<
    ReturnType<typeof useFirstSubmission>,
    | 'persistPreparationDraft'
    | 'persistNoteDraft'
    | 'isPendingFirstDraft'
    | 'saveBrowserDraft'
    | 'clearTransferredDraft'
  >,
) {
  const {
    generation,
    setDirectoryObservation,
    startupPhase,
    startupDirectoryUnavailable,
    setStartupError,
    setStartup,
    selected,
    rememberDraft,
    viewIntent,
    selectionRead,
    history,
    setFrame,
    setDraft,
    preparationPage,
    utilityView,
    acceptRemovedSelection,
    noteReceipts,
    submittedWorktreeDrafts,
    browserNotesRef,
    imageDraftsRef,
    historyEpoch,
    interactionDrafts,
    draftCache,
    editorDraft,
    setError,
    readLifecycle,
    bridge,
    stateRefresh,
    setFailedReads,
    parentHistoryVisible,
    state,
    preparing,
    noteSaveQueue,
    directory,
    composerSnapshots,
    composerSource,
    firstRef,
    frame,
    firstOpenPage,
    pageIntent,
    failureNoticeWindow,
    setPreparing,
    setPrimaryUtility,
    scheduledOpenPage,
    coveredHistoryNotice,
    worktreeExitRead,
    setWorktreeExitPending,
    setWorktreeExitNotice,
    settingsRevision,
    modelSnapshots,
    draftOwner,
    noteDraftStates,
    imageDrafts,
    submittedDrafts,
    draftRevision,
    firstSubmission,
    setPreparationHandoff,
    preparationDrafts,
    dirtyDrafts,
    setNewDraft,
  } = desktopState;

  function acceptDirectory(value: NativeDirectory) {
    const currentGeneration = generation.current;
    setDirectoryObservation((previous) => {
      // Selection can finish preparing its draft after a newer sidebar page was published.
      const sameScope =
        previous?.generation === currentGeneration && previous.value.storeId === value.storeId;
      const revision = previous?.value.paging?.revision;
      if (
        sameScope &&
        revision !== undefined &&
        value.paging?.revision !== undefined &&
        revision > value.paging.revision
      )
        return previous;
      const oldLayout = previous?.value.sessionSidebar;
      const layout = value.sessionSidebar;
      return {
        generation: currentGeneration,
        value:
          sameScope &&
          oldLayout?.revision !== undefined &&
          layout?.revision !== undefined &&
          oldLayout.revision > layout.revision
            ? { ...value, sessionSidebar: oldLayout }
            : value,
      };
    });
    if (startupPhase.current === 'loading' && value.unavailable) {
      startupDirectoryUnavailable.current = true;
      startupPhase.current = 'failed';
      setStartupError('native_directory_unavailable');
      setStartup('failed');
    } else if (
      !value.unavailable &&
      (startupPhase.current === 'loading' || startupDirectoryUnavailable.current)
    ) {
      // A complete observation from this generation may recover while the user
      // is still on the retry page. Explicit retries revoke the old generation.
      startupDirectoryUnavailable.current = false;
      startupPhase.current = 'ready';
      setStartupError('');
      setStartup('ready');
    }
  }
  function finishRemovedSelection(value: NativeState) {
    const removed = value.removedSelection;
    if (
      !removed ||
      selected.current !== removed.sessionId ||
      (value.directory && value.directory.storeId !== removed.storeId)
    )
      return;
    rememberDraft();
    selected.current = undefined;
    viewIntent.current++;
    selectionRead.current = undefined;
    history.current?.clearReading();
    setFrame((previous) => ({
      ...previous,
      models: undefined,
      pendingSessionId: undefined,
      preview: undefined,
    }));
    setDraft('');
    if (!preparationPage && !utilityView)
      getNavigationActions().prepareConversation(removed.workspaceId);
  }
  function apply(
    result: NativeResult,
    preparedView?: { draft: string; models?: NativePreparedModels },
  ) {
    if (result && 'generation' in result && result.generation === generation.current) {
      acceptRemovedSelection.current(result);
      const reading = selectionRead.current;
      const hold = reading?.holdPresentation && result.selection?.session.id === reading.sessionId;
      if (reading?.holdPresentation) reading.latest = result;
      const first = firstRef.current;
      const opening =
        reading &&
        first &&
        !first.worktree &&
        first.creation.sessionId === result.selection?.session.id
          ? nativeExecutionObservation(result)
          : undefined;
      // Publish the same Run before and during the prepared frame. The footer
      // and all actions still wait for the actual selection to be released.
      const value: NativeState =
        hold || opening
          ? {
              ...result,
              selection: hold ? undefined : result.selection,
              firstRun: opening
                ? opening.runs.find((run) => run.originCommandId === first?.commandId)
                : result.firstRun,
            }
          : result;
      noteReceipts.current = value.callerSubmissions ?? [];
      for (const caller of value.callerSubmissions ?? []) {
        const key = imageScope(caller.scope.storeId, caller.scope.sessionId);
        const phase = caller.withdrawn ? 'accepted' : caller.phase;
        const submitted = submittedWorktreeDrafts.current.get(key);
        if (
          submitted?.commandId === caller.request.commandId &&
          caller.draft?.id === submitted.id &&
          caller.draft.revision === String(submitted.revision) &&
          (phase === 'accepted' || phase === 'applied' || phase === 'rejected')
        )
          getNavigationActions().settleWorktreeDraft(
            key,
            caller.scope.sessionId,
            submitted.commandId,
            phase !== 'rejected',
          );
        if (caller.draft?.browserAnnotations)
          browserNotesRef.current.restoreBinding(
            caller.request.commandId,
            key,
            caller.draft.browserAnnotations,
            phase,
          );
        // Main can publish its unresolved journal entry while submit is still in flight.
        // Only the local request can report an unknown result for that active handoff.
        if (phase !== 'unknown' || browserNotesRef.current.pending(key) !== 'sending')
          browserNotesRef.current.settle(caller.request.commandId, phase, key);
        if (caller.attachmentDraft && ['accepted', 'applied'].includes(phase)) {
          const proof = caller.attachmentDraft;
          const attachmentKey =
            proof.sessionId === 'new-conversation'
              ? JSON.stringify([caller.scope.storeId, 'new-conversation', proof.workspaceId])
              : imageScope(caller.scope.storeId, proof.sessionId);
          // The connection watcher outlives render closures. Receipt reconciliation
          // must use the current attachment owner, not its pre-attach generation.
          imageDraftsRef.current.accepted(attachmentKey, proof.revision, proof.ids);
        }
      }
      if (value.directory)
        for (const attempt of value.conversationWorktrees ?? [])
          if (attempt.status === 'cancelled' || attempt.status === 'failed')
            getNavigationActions().settleWorktreeDraft(
              imageScope(value.directory.storeId, attempt.sessionId),
              attempt.sessionId,
              attempt.commandId,
              false,
            );
      for (const input of value.inputSubmissions)
        if (input.withdrawn || ['accepted', 'applied', 'terminal'].includes(input.phase))
          getNavigationActions().consumeInputDraft(
            input.intent.commandId,
            input.intent.expectedStoreId,
            input.sessionId,
          );
      for (const caller of value.callerSubmissions ?? [])
        if (caller.withdrawn || ['accepted', 'applied'].includes(caller.phase)) {
          getNavigationActions().rememberConsumedDraft(
            caller.request.commandId,
            caller.scope,
            caller.draft,
          );
          getNavigationActions().consumeInputDraft(
            caller.request.commandId,
            caller.scope.storeId,
            caller.scope.sessionId,
          );
          getNavigationActions().reconcileRestoredPlainDraft(caller);
        }
      if (value.directory) acceptDirectory(value.directory);
      historyEpoch.current = value.historyEpoch;
      // Main has verified the exact answer_saved receipt. Promise resolution and
      // omission from a bounded pending page are not confirmation of an answer.
      for (const submission of value.interactionSubmissions)
        if (submission.phase === 'accepted' && submission.receipt)
          interactionDrafts.current.delete(questionDraftKey(submission.interaction));
      // A compact durable journal row is enough to consume this exact old question
      // draft even after the full accepted interaction has left the current page.
      for (const saved of value.answerSubmissions ?? []) {
        const key = acceptedAnswerDraftKey(saved);
        if (key !== undefined) interactionDrafts.current.delete(key);
      }
      for (const card of value.selection?.interactions ?? []) {
        const currentKey = questionDraftKey(card);
        for (const [key, saved] of interactionDrafts.current)
          if (
            saved.storeId === card.originStoreId &&
            saved.sourceSessionId === card.sessionId &&
            saved.presentationSessionId === card.presentationSessionId &&
            saved.cardId === card.id &&
            (key !== currentKey || card.state !== 'pending')
          )
            interactionDrafts.current.delete(key);
      }
      const selecting = !!selectionRead.current;
      // A receipt in this selection can consume its cached draft before the prepared frame is published.
      const preparedDraft =
        preparedView && value.selection
          ? draftCache.current.get(imageScope(value.selection.storeId, value.selection.session.id))
          : undefined;
      if (preparedView) editorDraft.current = undefined;
      setFrame((previousFrame) => {
        const previous = previousFrame.state;
        // Main notifications cannot publish a pending navigation's business
        // selection before its complete prepared frame, including after failure.
        if (previousFrame.pendingSessionId && !preparedView) {
          const retained =
            previous?.generation === value.generation &&
            (!value.directory || value.directory.storeId === previous.selection?.storeId)
              ? previous.selection
              : undefined;
          return {
            ...previousFrame,
            selectionForDisplayOnly: true,
            state: {
              ...value,
              selection: retained ? { ...retained, viewLoading: true } : undefined,
            },
          };
        }
        const retainedSelection = previous?.selection;
        if (
          !value.selection &&
          retainedSelection &&
          previous.generation === value.generation &&
          (!value.directory || value.directory.storeId === retainedSelection.storeId) &&
          (selecting ||
            (selected.current === retainedSelection.session.id &&
              !value.backgroundUnavailable &&
              !value.callerUnavailable &&
              (!value.directory ||
                (!value.directory.unavailable &&
                  value.directory.sessions.some(
                    (session) => session.id === retainedSelection.session.id && !session.deletedAt,
                  )))))
        )
          // Main can return a directory-only state while the selected view is being
          // refreshed. Preserve its display and wait for a current observation to write.
          return {
            ...previousFrame,
            selectionForDisplayOnly: true,
            state: {
              ...value,
              selection: {
                ...retainedSelection,
                viewLoading: true,
                permissionUnavailable: true,
                permissions: undefined,
                permissionModeFacts: undefined,
              },
            },
          };
        const sameReading =
          previous?.generation === value.generation &&
          previous?.selection?.storeId === value.selection?.storeId &&
          previous?.selection?.session.id === value.selection?.session.id;
        const observedSelection =
          sameReading &&
          value.selection?.viewLoading &&
          !value.backgroundUnavailable &&
          !value.callerUnavailable
            ? {
                ...value.selection,
                permissions: value.selection.permissions ?? previous?.selection?.permissions,
              }
            : value.selection;
        return {
          ...previousFrame,
          selectionForDisplayOnly: false,
          state: { ...value, selection: observedSelection },
          ...(preparedView && {
            ...preparedView,
            draft: preparedDraft?.content ?? preparedView.draft,
            preparation: false,
            pendingSessionId: undefined,
            preview: undefined,
          }),
        };
      });
    }
  }
  async function report(
    action: () => Promise<unknown>,
    clearError = true,
    business: boolean | string = false,
  ) {
    try {
      if (clearError && business) {
        setError('');
      }
      return await action();
    } catch (cause) {
      if (!business) return undefined;
      const code =
        cause && typeof cause === 'object'
          ? ((cause as { code?: unknown }).code ?? (cause as { message?: unknown }).message)
          : undefined;
      setError(
        typeof code === 'string' && /^[a-z][a-z0-9_]{0,80}$/.test(code) ? code : undefined,
        typeof business === 'string' ? business : undefined,
      );
      return undefined;
    }
  }
  function isCurrentRead(current: number, epoch: number, nonce?: number) {
    return (
      !readLifecycle.current.quitting &&
      current === generation.current &&
      epoch === readLifecycle.current.epoch &&
      (nonce === undefined || nonce === viewIntent.current)
    );
  }
  function refresh(): Promise<void> {
    if (!bridge || !generation.current || readLifecycle.current.quitting) return Promise.resolve();
    const intent = {
      nonce: viewIntent.current,
      current: generation.current,
      epoch: readLifecycle.current.epoch,
    };
    const owned = (promise: Promise<void>) =>
      promise.catch((cause) => {
        if (isCurrentRead(intent.current, intent.epoch, intent.nonce)) throw cause;
      });
    if (!stateRefresh.current.active) return owned(startStateRead(intent));
    const queued = stateRefresh.current.queued;
    if (queued) {
      queued.intent = intent;
      return owned(queued.promise);
    }
    let resolve!: () => void;
    let reject!: (cause: unknown) => void;
    const promise = new Promise<void>((success, failure) => {
      resolve = success;
      reject = failure;
    });
    stateRefresh.current.queued = { intent, promise, resolve, reject };
    return owned(promise);
  }
  function startStateRead({ current, nonce, epoch }: StateReadIntent): Promise<void> {
    const promise = (async () => {
      if (!bridge || !isCurrentRead(current, epoch, nonce)) return;
      let value: NativeResult;
      try {
        value = await nativeReadDeadline(bridge.request({ method: 'state', generation: current }));
      } catch (cause) {
        if (!isCurrentRead(current, epoch, nonce)) return;
        setFailedReads((previous) => ({
          ...previous,
          state: JSON.stringify([current, epoch, nonce]),
        }));
        throw cause;
      }
      if (!isCurrentRead(current, epoch, nonce)) return;
      setFailedReads((previous) => (previous.state ? { ...previous, state: undefined } : previous));
      apply(value);
      if (
        value &&
        'generation' in value &&
        value.selection &&
        !value.backgroundUnavailable &&
        selected.current === value.selection.session.id &&
        !selectionRead.current?.holdPresentation &&
        parentHistoryVisible.current
      )
        history.current?.select(current, value.selection, value.historyEpoch);
    })();
    const active = { promise };
    stateRefresh.current.active = active;
    const finish = () => {
      if (stateRefresh.current.active !== active) return;
      const queued = stateRefresh.current.queued;
      stateRefresh.current = {};
      if (queued) {
        const { current, epoch, nonce } = queued.intent;
        if (!isCurrentRead(current, epoch, nonce)) queued.resolve();
        else void startStateRead(queued.intent).then(queued.resolve, queued.reject);
      }
    };
    // Settling a forced refresh does not wait forever for notifications arriving later.
    void promise.then(finish, finish);
    return promise;
  }
  async function readDirectory(
    action?: import('../native-bridge').NativeDirectoryPageAction,
  ): Promise<NativeDirectory | undefined> {
    if (!bridge || readLifecycle.current.quitting) return;
    const current = generation.current,
      epoch = readLifecycle.current.epoch;
    try {
      const value = await bridge.request(
        action
          ? { method: 'directory.page', generation: current, action }
          : { method: 'directory', generation: current },
      );

      if (!isCurrentRead(current, epoch)) return;
      if (!value || !('workspaces' in value)) throw Error('native_directory_unavailable');
      acceptDirectory(value);
      setFailedReads((previous) => ({
        ...previous,
        directory: value.unavailable ? JSON.stringify([current, epoch]) : undefined,
      }));
      return value;
    } catch (cause) {
      if (!isCurrentRead(current, epoch)) return;
      // Main's observer reset replaces this GET; the next directory state owns the display.
      const code = (cause as { code?: string; message?: string }).code ?? (cause as Error).message;
      if (code === 'directory_observation_changed') return;
      if (!action)
        setFailedReads((previous) => ({
          ...previous,
          directory: JSON.stringify([current, epoch]),
        }));
      throw cause;
    }
  }
  async function select(
    sessionId: string,
    keepCurrentDraft = true,
    keepPage?: 'scheduled' | 'outputLibrary',
    admitted?: NativeState,
  ) {
    if (!bridge || readLifecycle.current.quitting) return;
    if (preparing)
      void getFirstSubmissionFlow()
        .persistPreparationDraft.current()
        .catch(() => {});
    if (keepCurrentDraft) rememberDraft();
    const savedDraft = keepCurrentDraft
      ? getFirstSubmissionFlow().persistNoteDraft.current()
      : noteSaveQueue.current;
    const target = directory?.sessions.find(
      (session) => session.id === sessionId && !session.deletedAt && !session.parentSessionId,
    );
    const retained =
      directory && composerSnapshots.current.get(imageScope(directory.storeId, sessionId));
    const preview =
      retained?.sourceId === composerSource.current?.id &&
      retained?.workspaceId === target?.workspaceId
        ? retained
        : undefined;
    // The Store watch revokes the fast path on the first background change.
    // Selection, permissions and readers still reopen through the normal path.
    const version = preview?.historyVersion;
    const nonce = ++viewIntent.current,
      current = generation.current,
      epoch = readLifecycle.current.epoch;
    const baseline = preview?.completeBaseline;
    const resumeBaseline =
      !version &&
      baseline &&
      target &&
      BigInt(target.nextSeq) <= BigInt(baseline.upperSeq) &&
      baseline.epoch === (state?.historyEpoch ?? 0) &&
      !target.activity?.run?.isActive &&
      !target.activity?.queued &&
      !target.activity?.pendingInteractions;
    const resumeTracked =
      preview?.trackedHistory &&
      version &&
      target &&
      target.contextSelectionId === version.contextSelectionId &&
      BigInt(target.nextSeq) <= BigInt(version.upperSeq) &&
      version.epoch === (state?.historyEpoch ?? 0) &&
      !target.activity?.run?.isActive &&
      !target.activity?.queued &&
      !target.activity?.pendingInteractions;
    const firstHandoff =
      preparing && !keepCurrentDraft && firstRef.current?.creation.sessionId === sessionId;
    const freshPresentation =
      utilityView ||
      (preparing && !firstHandoff && state?.selection?.session.id !== sessionId) ||
      (!frame.preparation && frame.pendingSessionId !== undefined) ||
      !!preview;
    if (!keepPage)
      setFrame((previous) =>
        freshPresentation || (!previous.preparation && previous.pendingSessionId !== undefined)
          ? {
              ...previous,
              state: previous.state ? { ...previous.state, selection: undefined } : undefined,
              draft: '',
              models: undefined,
              preparation: false,
              pendingSessionId: sessionId,
              preview:
                resumeTracked || resumeBaseline
                  ? { ...preview, checkedActivation: nonce }
                  : preview,
            }
          : { ...previous, pendingSessionId: sessionId, preview: undefined },
      );
    // Keep the submitted preparation visible until its own selected facts arrive.
    if (firstHandoff) firstOpenPage.current = pageIntent.current;
    else failureNoticeWindow.current = Date.now();
    if (keepPage !== 'scheduled') {
      if (!firstHandoff) setPreparing(false);
      if (!keepPage) setPrimaryUtility(undefined);
    }
    if (keepPage === 'scheduled') scheduledOpenPage.current = { page: pageIntent.current, nonce };
    selected.current = sessionId;
    coveredHistoryNotice.current = undefined;
    // Revoke actions now; any retained target display remains presentation only.
    history.current?.pause();
    getWorkspaceView().setModelInputTarget(undefined);
    // Keep the target presentation immediate, but finish the old owner's local
    // save before Main changes its selected authority. Never write it into the target.
    if (savedDraft !== idleDraftQueue) await savedDraft.catch(() => {});
    if (!isCurrentRead(current, epoch, nonce)) return;
    try {
      await readSelection(sessionId, current, nonce, epoch, { freshPresentation, admitted });
    } catch (error) {
      // A restored or scheduled conversation can recover this read in place.
      // Keep the current page visible while verifying the original selection.
      const code = error instanceof ClientError ? error.code : (error as Error)?.message;
      if (
        (admitted?.selection?.viewSelection === undefined && keepPage !== 'scheduled') ||
        code !== 'native_selection_changed'
      )
        throw error;
    }
  }
  async function exitWorktree() {
    const original = getWorkspaceView().selection;
    if (
      !original ||
      selected.current !== original.session.id ||
      preparing ||
      utilityView ||
      worktreeExitRead.current ||
      readLifecycle.current.quitting
    )
      return;
    const current = generation.current,
      nonce = viewIntent.current,
      epoch = readLifecycle.current.epoch,
      operation = {};
    worktreeExitRead.current = operation;
    setWorktreeExitPending(true);
    setWorktreeExitNotice(undefined);
    try {
      const fresh = await readDirectory();
      if (!isCurrentRead(current, epoch, nonce) || selected.current !== original.session.id) return;
      const target = resolveNativeWorktreeExit(fresh, original);
      if (target.kind !== 'source') {
        setWorktreeExitNotice({
          key: imageScope(original.storeId, original.session.id),
          nonce,
          text:
            target.kind === 'already_source'
              ? displayText('activity', 'alreadyInTheWorktreeSSourceChat')
              : displayText('activity', 'cannotIdentifyAUniqueSourceChatChoose'),
        });
        return;
      }
      pageIntent.current++;
      await select(target.sessionId);
      if (isCurrentRead(current, epoch, nonce + 1) && selected.current === target.sessionId)
        setWorktreeExitNotice({
          key: imageScope(original.storeId, target.sessionId),
          nonce: nonce + 1,
          text: displayText('activity', 'returnedToTheSourceChatTheWorktree'),
        });
    } finally {
      if (worktreeExitRead.current === operation) {
        worktreeExitRead.current = undefined;
        setWorktreeExitPending(false);
      }
    }
  }
  async function readSelection(
    sessionId: string,
    current: number,
    nonce: number,
    epoch: number,
    {
      freshPresentation = false,
      preserveHistory = false,
      admitted,
      restored,
    }: {
      freshPresentation?: boolean;
      preserveHistory?: boolean;
      admitted?: NativeState;
      restored?: { storeId: string; viewSelection: number; workspaceId: string };
    } = {},
  ) {
    if (!isCurrentRead(current, epoch, nonce)) return;
    const original: NonNullable<typeof selectionRead.current> = {
      sessionId,
      holdPresentation: true,
      preservedHistoryScope: preserveHistory ? nativeHistoryScope(state) : undefined,
    };
    selectionRead.current = original;
    const retainedPresentation =
      !preparing &&
      state?.selection?.session.id !== sessionId &&
      directory &&
      !directory.unavailable &&
      composerSnapshots.current.get(imageScope(directory.storeId, sessionId)) &&
      directory.sessions.some(
        (session) => session.id === sessionId && !session.deletedAt && !session.parentSessionId,
      )
        ? afterNativePresentation(window)
        : undefined;
    let preparedDraft: { value: NativeResult } | { error: unknown } | undefined;
    let preparedView: { draft: string; models?: NativePreparedModels } | undefined;
    try {
      // Attach already activates a restored selection in this new generation.
      // Rebuild its readers without creating a second selection/reconciliation.
      if (restored) {
        const snapshot = await nativeReadDeadline(
          bridge.request({ method: 'state', generation: current }),
        );
        if (!isCurrentRead(current, epoch, nonce)) return;
        if (
          !snapshot ||
          !('generation' in snapshot) ||
          snapshot.generation !== current ||
          snapshot.selection?.storeId !== restored.storeId ||
          snapshot.selection.viewSelection !== restored.viewSelection ||
          snapshot.selection.session.workspaceId !== restored.workspaceId ||
          snapshot.selection.session.id !== sessionId ||
          snapshot.selection.session.deletedAt !== null
        )
          throw Error('native_selection_changed');
        admitted = snapshot;
      }
      let value: NativeResult =
        admitted ??
        (await nativeReadDeadline(
          bridge.request({
            method: 'select',
            generation: current,
            sessionId,
            activationId: nonce,
          }),
        ));
      // Verify the target while its retained tree resumes, then adopt the fresh view.
      if (retainedPresentation) await retainedPresentation;
      if (!isCurrentRead(current, epoch, nonce)) return;
      if (value && 'generation' in value) value = selectionReceipt(value, original.latest);
      original.latest = undefined;
      if (value && 'generation' in value && value.selection?.session.id === sessionId) {
        const targetSelection = value.selection;
        let targetModels: NativePreparedModels | undefined;
        const draftRead =
          !targetSelection.session.parentSessionId &&
          !draftCache.current.has(imageScope(targetSelection.storeId, sessionId))
            ? nativeReadDeadline(
                bridge.request({ method: 'draft.read', generation: current, sessionId }),
              ).then(
                (value) => ({ value }),
                (error: unknown) => ({ error }),
              )
            : undefined;
        const scope = nativeModelScope(
          current,
          targetSelection,
          undefined,
          String(settingsRevision),
        );
        if (
          !targetSelection.canReadHistoryPreviews &&
          (freshPresentation || !state?.selection || !modelSnapshots.current.get(scope))
        ) {
          const prepared = await modelSnapshots.current.prepare(
            bridge,
            current,
            targetSelection,
            undefined,
            String(settingsRevision),
          );
          if (!isCurrentRead(current, epoch, nonce)) return;
          const latestStore = selectionRead.current?.latest?.directory?.storeId;
          if (latestStore && latestStore !== targetSelection.storeId) return;
          if (prepared.facts) modelSnapshots.current.set(scope, prepared.facts);
          targetModels = prepared;
        }
        if (draftRead) {
          preparedDraft = await draftRead;
          if (!isCurrentRead(current, epoch, nonce)) return;
          const latestStore = selectionRead.current?.latest?.directory?.storeId;
          if (latestStore && latestStore !== targetSelection.storeId) return;
        }
        if (preparedDraft && 'error' in preparedDraft) throw preparedDraft.error;
        const latest = selectionRead.current?.latest;
        if (latest && (latest.historyEpoch ?? 0) >= (value.historyEpoch ?? 0)) {
          const matching =
            latest.selection?.session.id === sessionId &&
            latest.selection.storeId === targetSelection.storeId &&
            latest.selection.session.workspaceId === targetSelection.session.workspaceId &&
            latest.selection.viewSelection === targetSelection.viewSelection;
          if (!matching && (latest.historyEpoch ?? 0) > (value.historyEpoch ?? 0))
            throw Error('native_selection_unavailable');
          value = matching
            ? latest
            : {
                ...latest,
                // The acknowledged identity remains readable, but a later withdrawal
                // must revoke its facts rather than resurrect the earlier permissions.
                selection: {
                  ...targetSelection,
                  permissions: undefined,
                  permissionUnavailable: true,
                  viewLoading: !latest.backgroundUnavailable && !latest.callerUnavailable,
                },
              };
        }
        original.holdPresentation = false;
        if (!preserveHistory) history.current?.preview(sessionId);
        draftOwner.current = imageScope(targetSelection.storeId, sessionId);
        const saved = preparedDraft && 'value' in preparedDraft ? preparedDraft.value : undefined;
        preparedView = {
          draft:
            draftCache.current.get(draftOwner.current)?.content ??
            (saved &&
            'content' in saved &&
            'storeId' in saved &&
            saved.storeId === targetSelection.storeId
              ? saved.content
              : ''),
          models: targetModels,
        };
      }
      if (!preparedView) throw Error('native_selection_unavailable');
      apply(value, preparedView);
      if (!isCurrentRead(current, epoch, nonce)) return;
      if (
        value &&
        'generation' in value &&
        value.selection &&
        !value.backgroundUnavailable &&
        parentHistoryVisible.current
      )
        history.current?.select(current, value.selection, value.historyEpoch);
      if (value && 'generation' in value && !value.selection?.session.parentSessionId) {
        if (preparedDraft && 'error' in preparedDraft) throw preparedDraft.error;
        const saved = preparedDraft
          ? preparedDraft.value
          : await nativeReadDeadline(
              bridge.request({ method: 'draft.read', generation: current, sessionId }),
            );
        if (!isCurrentRead(current, epoch, nonce)) return;
        if (saved && 'content' in saved && 'revision' in saved) {
          const key = imageScope(saved.storeId, sessionId);
          // Preserve the persisted signature and revision for normal conflict
          // checks. Only the editable copy drops retired preview metadata.
          const content = saved.content;
          const known = noteDraftStates.current.get(key);
          // A reselect must not turn a conflicting revision into write authority.
          // Keep the local copy and its original CAS until an explicit save verifies it.
          if (
            known?.uncertain &&
            dirtyDrafts.current.has(key) &&
            (known.id !== saved.id ||
              known.workspaceId !== saved.workspaceId ||
              (known.revision !== saved.revision &&
                !(
                  saved.revision === known.revision + 1 && draftSignature(saved) === known.uncertain
                ) &&
                !isCommittedPlainDraftClear(saved, known.revision, known.consumedCommand)))
          ) {
            draftRevision.current = known.revision;
            setDraft(draftCache.current.get(key)?.content ?? known.savedContent ?? '');
            return;
          }
          const submitted = submittedWorktreeDrafts.current.get(key);
          if (
            submitted?.id === saved.id &&
            isCommittedPlainDraftClear(
              saved,
              submitted.revision,
              firstRef.current?.commandId === submitted.commandId
                ? (firstRef.current.result?.worktree?.continuation?.commandId ??
                    submitted.commandId)
                : submitted.commandId,
            )
          )
            getNavigationActions().settleWorktreeDraft(key, sessionId, submitted.commandId, true);
          const cached = draftCache.current.get(key);
          let restoredPlain: NonNullable<typeof known>['restoredPlain'];
          if (
            cached &&
            known?.restoredPlain?.snapshot === cached &&
            known.id === saved.id &&
            known.workspaceId === saved.workspaceId &&
            saved.rootSessionId === sessionId &&
            isCommittedPlainDraftClear(saved, known.revision)
          ) {
            draftCache.current.set(key, { content: '' });
          } else if (
            saved.content &&
            saved.storeId === value.selection?.storeId &&
            saved.workspaceId === value.selection.session.workspaceId &&
            saved.rootSessionId === sessionId &&
            !saved.references?.length &&
            !saved.browserAnnotations?.length &&
            !saved.outputFiles?.length &&
            !saved.annotationImageOffset &&
            (!cached ||
              (known?.restoredPlain?.snapshot === cached && known.revision === saved.revision))
          ) {
            const snapshot = cached ?? { content };
            draftCache.current.set(key, snapshot);
            restoredPlain = { snapshot, reading: false };
          }
          getNavigationActions().rememberRestoredWorktreeDraft(key, saved);
          setDraft(draftCache.current.get(key)?.content ?? content);
          browserNotesRef.current.restore(key, saved.browserAnnotations, saved.references);
          imageDrafts.addFiles(
            key,
            (saved.outputFiles ?? []).map((output) => ({
              id: output.id,
              name: outputDraftLabel(output),
              uri: outputDraftUri(output),
              ...(saved.unavailableReferenceIds?.includes(output.id)
                ? { error: displayText('activity', 'referenceInvalid') }
                : {}),
              prepared: true,
              output,
            })),
          );
          for (const caller of noteReceipts.current)
            if (
              imageScope(caller.scope.storeId, caller.scope.sessionId) === key &&
              caller.draft?.browserAnnotations
            )
              browserNotesRef.current.restoreBinding(
                caller.request.commandId,
                key,
                caller.draft.browserAnnotations,
                caller.phase,
              );
          if (saved.references?.length)
            for (const caller of noteReceipts.current) {
              if (
                caller.scope.storeId !== saved.storeId ||
                caller.scope.sessionId !== sessionId ||
                caller.draft?.id !== saved.id ||
                caller.draft.revision !== String(saved.revision) ||
                !caller.referenceSpan
              )
                continue;
              browserNotesRef.current.restoreReferenceBinding(
                caller.request.commandId,
                key,
                caller.phase,
              );
            }
          const signature = draftSignature(saved);
          for (const caller of noteReceipts.current)
            if (
              caller.scope.storeId === saved.storeId &&
              caller.scope.sessionId === sessionId &&
              caller.draft?.id === saved.id &&
              caller.draft.revision === String(saved.revision) &&
              (caller.draft.browserAnnotations ||
                (saved.references?.length && caller.referenceSpan)) &&
              JSON.stringify(caller.draft.browserAnnotations ?? []) ===
                JSON.stringify(annotationReceiptRefs(saved))
            ) {
              const restored = draftCache.current.get(key) ?? { content };
              if (!draftCache.current.has(key)) draftCache.current.set(key, restored);
              submittedDrafts.current.set(caller.request.commandId, {
                storeId: saved.storeId,
                sessionId,
                draft: restored.content === content ? restored : { content },
              });
            }
          noteDraftStates.current.delete(key);
          noteDraftStates.current.set(key, {
            id: saved.id,
            workspaceId: saved.workspaceId,
            revision: saved.revision,
            savedContent: saved.content,
            signature,
            restoredPlain,
            managed:
              !!saved.content ||
              !!saved.browserAnnotations?.length ||
              !!saved.references?.length ||
              !!saved.outputFiles?.length ||
              known?.managed,
          });
          draftRevision.current = saved.revision;
          for (const caller of noteReceipts.current)
            getNavigationActions().reconcileRestoredPlainDraft(caller);
          getNavigationActions().trimSavedDrafts(key);
        }
      }
      if (isCurrentRead(current, epoch, nonce)) {
        setFailedReads((previous) =>
          previous.selection ? { ...previous, selection: undefined } : previous,
        );
        if (
          scheduledOpenPage.current?.page === pageIntent.current &&
          scheduledOpenPage.current.nonce === nonce
        ) {
          scheduledOpenPage.current = undefined;
          pageIntent.current++;
          setPrimaryUtility(undefined);
          setPreparing(false);
        }
        // A recovered first selection completes the same handoff as its initial
        // read. Keep this here so an automatic retry cannot leave preparing set.
        if (
          !original.holdPresentation &&
          selected.current === sessionId &&
          firstOpenPage.current === pageIntent.current &&
          firstRef.current?.creation.sessionId === sessionId &&
          value &&
          'generation' in value &&
          value.selection?.storeId === firstRef.current.creation.expectedStoreId &&
          (!firstRef.current.worktree ||
            (firstRef.current.result && firstConversationPublished(firstRef.current.result)))
        )
          await completeFirstSelection(firstRef.current, current, epoch, nonce);
      }
    } catch (cause) {
      if (retainedPresentation) await retainedPresentation;
      if (!isCurrentRead(current, epoch, nonce)) return;
      setFailedReads((previous) => ({
        ...previous,
        selection: {
          key: JSON.stringify([current, epoch, nonce]),
          sessionId,
          freshPresentation,
          preserveHistory,
          restored:
            restored ??
            (admitted?.selection?.viewSelection !== undefined
              ? {
                  storeId: admitted.selection.storeId,
                  viewSelection: admitted.selection.viewSelection,
                  workspaceId: admitted.selection.session.workspaceId,
                }
              : undefined),
        },
      }));
      throw cause;
    } finally {
      if (selectionRead.current === original && epoch === readLifecycle.current.epoch)
        selectionRead.current = undefined;
    }
  }
  async function completeFirstSelection(
    first: NonNullable<typeof firstSubmission>,
    current: number,
    epoch: number,
    nonce: number,
  ) {
    const sourceKey = first.preparationScope;
    const sessionId = first.creation.sessionId;
    // Commit edits made during first-send handoff before retiring their
    // preparation copy. Exact object/CAS ownership preserves later edits.
    if (!first.worktree && sourceKey) {
      setPreparationHandoff(true);
      try {
        while (isCurrentRead(current, epoch, nonce)) {
          const source = preparationDrafts.current.get(sourceKey);
          const targetKey = imageScope(first.creation.expectedStoreId, sessionId);
          const target = draftCache.current.get(targetKey);
          const owns = () =>
            preparationDrafts.current.get(sourceKey) === source &&
            draftCache.current.get(targetKey) === target &&
            isCurrentRead(current, epoch, nonce);
          if (!getFirstSubmissionFlow().isPendingFirstDraft(targetKey))
            await opportunisticSave(
              getFirstSubmissionFlow().saveBrowserDraft(targetKey, sessionId, {
                content: target?.content ?? '',
                ...browserNotesRef.current.referenceFields(targetKey),
                browserAnnotations: browserNotesRef.current.document(targetKey),
                annotationImageOffset: imageDrafts.get(targetKey).length,
                outputFiles: imageDrafts
                  .files(targetKey)
                  .flatMap((file) => (file.output ? [file.output] : [])),
              }),
            );
          if (!owns()) continue;
          // Queue the clear against the new empty snapshot. Capturing the old
          // draft would invalidate the clear as soon as this handoff returns.
          preparationDrafts.current.set(sourceKey, {
            content: '',
            transfer: { targetKey, workspaceId: first.creation.workspaceId },
          });
          setDraft(target?.content ?? '');
          await opportunisticSave(getFirstSubmissionFlow().clearTransferredDraft(targetKey));
          break;
        }
      } finally {
        setPreparationHandoff(false);
      }
    }
    if (!isCurrentRead(current, epoch, nonce)) return;
    setNewDraft('');
    setPreparing(false);
  }
  return {
    finishRemovedSelection,
    report,
    refresh,
    isCurrentRead,
    readSelection,
    readDirectory,
    apply,
    select,
    acceptDirectory,
    exitWorktree,
  };
}
