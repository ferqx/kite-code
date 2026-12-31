import { ClientError } from '@kite-ai/client';
import { displayText } from '@kite-ai/ui/desktop/messages';

import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import type { NativeConversationResult } from '../native-bridge';
import { useNativeCacheMetrics } from '../native-cache-metrics';
import { useNativeContextUsage } from '../native-context-usage';
import { NativeDisplayCache } from '../native-display-cache';
import { isNativeAskUserQuestion } from '../native-input';
import { afterNativePresentation } from '../native-presentation-frame';
import { NativeSessionRecovery } from '../native-session-recovery';
import {
  nativeWorktreeChangeError,
  useNativeWorkspaceChangeObservation,
  useNativeWorkspaceChangePair,
  workspaceChangeSummary,
} from '../native-workspace-changes';
import { findWorktreePreparation, worktreePreparationEnded } from '../native-worktree-preparation';
import { promptTextForSend } from '../prompt-text';
import type { NativeWorkspaceChangeSide } from '../workspace-changes-bridge';
import { matchesApprovalCancellation } from './native-approval-cancellation';
import { sessionShellEnvironment } from './session-execution-environment';
import { imageScope, summaryWorkspacePath } from './shared';
import type { useDesktopState } from './use-desktop-state';
import type { useDesktopWorkspace } from './use-desktop-workspace';
import type { useFirstSubmission } from './use-first-submission';
import type { useSessionSelection } from './use-session-selection';

export function useConversationSummary(
  desktopState: ReturnType<typeof useDesktopState>,
  sessionSelection: ReturnType<typeof useSessionSelection>,
  workspaceView: ReturnType<typeof useDesktopWorkspace>,
  getFirstSubmissionFlow: () => Pick<ReturnType<typeof useFirstSubmission>, 'acceptFirstResult'>,
) {
  const {
    generation,
    readLifecycle,
    viewIntent,
    selected,
    sessionRecovery,
    failedReads,
    directory,
    state,
    historyState,
    bridge,
    inputDeliveries,
    firstSubmission,
    firstInputAwaitingApplication,
    utilityView,
    preparing,
    newWorkspace,
    firstOpenPage,
    firstRef,
    parkedFirstSubmissions,
    pageIntent,
    reopenWorktree,
    primaryUtility,
    newDraftRevision,
    latestInputCommands,
    setNewWorktree,
    setTargetWorktreeBranch,
    firstWorktreeCreation,
    worktreeStopFocus,
    firstWorktreeStatus,
    firstWorktreeOwnsPreparation,
    recoveryVisibilityChanged,
    history,
    settingsOpen,
    messages,
    resolvedChoice,
    modelChoices,
    historyObservation,
    cachedComposer,
    workspaceSnapshots,
    reasoningBodies,
  } = desktopState;
  const { isCurrentRead, refresh, readDirectory, readSelection, select, report } = sessionSelection;
  const {
    selection,
    readingParent,
    executionUnconfirmed,
    fileTargets,
    toolMessages,
    runMessages,
    inputQueue,
    usagePresentationScope,
    setUsagePresentation,
    pauseParentHistoryMetadata,
    deferOpeningMetadata,
    displayedSelection,
    choiceIdentity,
    choiceKey,
    nextModelReady,
    executionObservation,
    pendingSession,
    environmentVisible,
  } = workspaceView;

  // Held lookups for detached first inputs must not use the current conversation's read budget.
  const [parkedRecovery] = useState(() => new NativeSessionRecovery());
  // Retry only observations and original-ID lookups; never replay a submitted mutation.
  // Scope keys revoke pending callbacks on navigation, Store/generation change or shutdown.
  useEffect(() => {
    const work = new Map<string, () => unknown | Promise<unknown>>();
    const parkedWork = new Map<string, () => Promise<void>>();
    const current = generation.current,
      epoch = readLifecycle.current.epoch,
      nonce = viewIntent.current,
      sessionId = selected.current;
    const scope = JSON.stringify([current, selection?.storeId, sessionId, epoch, nonce]);
    const active = () => isCurrentRead(current, epoch, nonce);
    const retrying = (key: string) => sessionRecovery.current.has(`${scope}:${key}`);
    const add = (key: string, action: () => unknown | Promise<unknown>) =>
      work.set(`${scope}:${key}`, async () => {
        if (active()) await action();
      });
    if (!readLifecycle.current.quitting && current > 0 && document.visibilityState !== 'hidden') {
      const readKey = JSON.stringify([current, epoch, nonce]);
      if (failedReads.state === readKey) add('state-read', refresh);
      if (directory?.unavailable || failedReads.directory === JSON.stringify([current, epoch]))
        add('directory-read', async () => {
          const value = await readDirectory();
          if (active() && value && !value.unavailable && value.storeId === selection?.storeId)
            for (const key of work.keys())
              if (key !== `${scope}:directory-read`) sessionRecovery.current.wake(key);
        });
      const failedSelection =
        failedReads.selection?.key === readKey ? failedReads.selection : undefined;
      if (failedSelection) {
        const target = failedSelection.sessionId;
        add(`selection-read:${target}`, () =>
          readSelection(target, current, nonce, epoch, failedSelection),
        );
      }
      if (readingParent && selection && selection.session.id === sessionId) {
        // An admitted history read gates writes without invalidating Main's permission facts.
        // Main already owns an in-flight refresh for this selection.
        if (
          !state?.selection?.viewLoading &&
          (historyState.phase === 'unavailable' ||
            historyState.error === 'history_high_water_unavailable' ||
            state?.selection?.permissionUnavailable ||
            state?.callerUnavailable ||
            state?.backgroundUnavailable ||
            executionUnconfirmed ||
            (retrying(`selection-read:${sessionId}`) &&
              (historyState.phase === 'loading' || selection.viewLoading)))
        )
          // Both reasons own the same original selection read and recovery slot.
          add(`selection-read:${selection.session.id}`, () =>
            readSelection(selection.session.id, current, nonce, epoch, {
              restored:
                failedSelection?.sessionId === selection.session.id
                  ? failedSelection.restored
                  : undefined,
              freshPresentation:
                failedSelection?.sessionId === selection.session.id
                  ? failedSelection.freshPresentation
                  : false,
              preserveHistory:
                failedSelection?.sessionId === selection.session.id
                  ? failedSelection.preserveHistory
                  : true,
            }),
          );
        if (fileTargets.error || (retrying('files') && fileTargets.loading))
          add('files', () => {
            if (!fileTargets.loading) fileTargets.retry();
          });
        if (toolMessages.error || (retrying('tools') && toolMessages.loading))
          add('tools', () => {
            if (!toolMessages.loading) toolMessages.retry();
          });
        if (runMessages.error || (retrying('runs') && runMessages.loading))
          add('runs', () => {
            if (!runMessages.loading) runMessages.retry();
          });
        if (inputQueue.error || (retrying('queue') && inputQueue.loading))
          add('queue', () => {
            if (!inputQueue.loading) inputQueue.retry();
          });
        for (const row of inputQueue.submissions)
          add(`queue:${row.commandId}`, () => inputQueue.lookup(row.commandId));
      }
      const lookup = (
        method: 'lookupInput' | 'caller.lookup' | 'lookupPermission' | 'lookupInteraction',
        commandId: string,
      ) =>
        add(`${method}:${commandId}`, async () => {
          await bridge.request({ method, generation: current, commandId });
          if (active()) {
            // This lookup resolves only after verifying the original answer receipt.
            if (method === 'lookupInteraction')
              sessionRecovery.current.wake(`${scope}:directory-read`);
            await refresh();
          }
        });
      // Holding target presentation revokes actions, not exact original receipt lookups.
      const receiptStoreId =
        selection?.storeId ??
        (directory &&
        !directory.unavailable &&
        directory.sessions.some((session) => session.id === sessionId && !session.deletedAt)
          ? directory.storeId
          : undefined);
      for (const [id, input] of inputDeliveries)
        if (
          input.sessionId === sessionId &&
          input.storeId === receiptStoreId &&
          input.phase === 'unknown' &&
          !state?.inputSubmissions.some(
            (row) => row.intent.commandId === id && row.phase !== 'unknown',
          )
        )
          lookup('lookupInput', id);
      for (const row of state?.inputSubmissions ?? [])
        if (
          row.sessionId === sessionId &&
          row.intent.expectedStoreId === receiptStoreId &&
          (row.phase === 'unknown' ||
            (row.phase === 'accepted' && firstSubmission?.commandId !== row.intent.commandId))
        )
          lookup('lookupInput', row.intent.commandId);
      for (const row of state?.callerSubmissions ?? [])
        if (
          row.scope.storeId === receiptStoreId &&
          (row.scope.sessionId === sessionId ||
            (row.request.kind === 'execution.cancel' &&
              selection?.interactions.some(
                (card) =>
                  card.presentationSessionId === sessionId &&
                  matchesApprovalCancellation(row, card),
              ))) &&
          (row.phase === 'unknown' ||
            (row.phase === 'accepted' && row.request.kind === 'execution.cancel') ||
            (row.phase === 'rejected' &&
              row.withdrawn === undefined &&
              ['input.follow_up', 'input.steer'].includes(row.request.kind)) ||
            (row.phase === 'accepted' &&
              ['run.start', 'input.follow_up'].includes(row.request.kind) &&
              !state?.inputSubmissions.some(
                (input) => input.intent.commandId === row.request.commandId,
              )))
        )
          lookup('caller.lookup', row.request.commandId);
      for (const row of state?.permissionSubmissions ?? [])
        if (
          row.sessionId === sessionId &&
          row.intent.expectedStoreId === receiptStoreId &&
          row.phase === 'unknown'
        )
          lookup('lookupPermission', row.intent.commandId);
      for (const row of state?.interactionSubmissions ?? [])
        if (
          (row.interaction.sessionId === sessionId || isNativeAskUserQuestion(row.interaction)) &&
          row.intent.expectedStoreId === receiptStoreId &&
          row.phase === 'unknown'
        )
          lookup('lookupInteraction', row.intent.commandId);
      for (const row of state?.answerSubmissions ?? [])
        if (
          row.scope.sessionId === sessionId &&
          row.scope.storeId === receiptStoreId &&
          row.phase === 'unknown'
        )
          lookup('lookupInteraction', row.request.commandId);
      for (const parked of parkedFirstSubmissions.current.values()) {
        const { original, generation: parkedGeneration } = parked;
        if (original.result?.phase !== 'unknown') {
          if (parkedGeneration !== current || parked.page !== pageIntent.current)
            parkedFirstSubmissions.current.delete(original.commandId);
          continue;
        }
        if (
          !bridge ||
          current !== parkedGeneration ||
          directory?.unavailable ||
          directory?.storeId !== original.creation.expectedStoreId
        )
          continue;
        const key = JSON.stringify([
          current,
          original.creation.expectedStoreId,
          original.commandId,
        ]);
        parkedWork.set(key, async () => {
          if (
            current !== generation.current ||
            readLifecycle.current.quitting ||
            document.visibilityState === 'hidden' ||
            parkedFirstSubmissions.current.get(original.commandId) !== parked
          )
            return;
          const result = await bridge.request({
            method: 'conversation.lookup',
            generation: current,
            commandId: original.commandId,
          });
          if (
            parkedRecovery.has(key) &&
            !readLifecycle.current.quitting &&
            result &&
            'kind' in result &&
            result.kind === 'conversation' &&
            'stage' in result
          )
            await getFirstSubmissionFlow().acceptFirstResult(result, original, current, undefined);
        });
      }
      const original = firstSubmission;
      if (
        original &&
        (original.result?.phase === 'unknown' ||
          (!!original.worktree && original.result?.phase === 'sending') ||
          (original.result?.phase === 'accepted' &&
            (firstInputAwaitingApplication ||
              state?.inputSubmissions.some(
                (input) =>
                  input.intent.commandId === original.commandId && input.phase === 'accepted',
              )))) &&
        !utilityView &&
        original.creation.expectedStoreId === directory?.storeId &&
        ((preparing && (!original.worktree || original.creation.workspaceId === newWorkspace)) ||
          sessionId === original.creation.sessionId)
      ) {
        const page = firstOpenPage.current;
        add(`conversation:${original.commandId}`, async () => {
          const result = await bridge
            .request({
              method: 'conversation.lookup',
              generation: current,
              commandId: original.commandId,
            })
            .catch((cause: unknown) => {
              const code = cause instanceof ClientError ? cause.code : (cause as Error)?.message;
              if (
                original.worktree &&
                original.result?.phase === 'unknown' &&
                !original.result.worktree &&
                code === 'caller_intent_missing'
              )
                return {
                  kind: 'conversation',
                  commandId: original.commandId,
                  stage: 'create',
                  phase: 'failed',
                  code,
                } satisfies NativeConversationResult;
              throw cause;
            });
          if (
            active() &&
            result &&
            'kind' in result &&
            result.kind === 'conversation' &&
            'stage' in result
          ) {
            await getFirstSubmissionFlow().acceptFirstResult(result, original, current, page);
            if (active()) await refresh();
          }
        });
      }
    }
    sessionRecovery.current.reconcile(work);
    parkedRecovery.reconcile(parkedWork);
  });
  // biome-ignore lint/correctness/useExhaustiveDependencies: Match the latest page and exact command before consuming this Main snapshot.
  useLayoutEffect(() => {
    const current = firstRef.current;
    const requested = firstOpenPage.current === pageIntent.current ? reopenWorktree : undefined;
    const preparation = findWorktreePreparation(
      state,
      ({ result }) => result.commandId === (requested ?? current?.commandId),
    );
    if (!preparation || !state || state.generation !== generation.current) return;
    const {
      result,
      creation,
      draft: savedDraft,
      worktree,
      attachmentRevision,
      attachmentSessionId,
      hasAttachments,
      draftIdentity,
    } = preparation;
    if (creation.expectedStoreId !== directory?.storeId) return;
    if (current?.commandId === result.commandId) {
      void getFirstSubmissionFlow().acceptFirstResult(
        result,
        current,
        state.generation,
        firstOpenPage.current,
      );
      return;
    }
    if (
      !preparing ||
      !newWorkspace ||
      creation.workspaceId !== newWorkspace ||
      primaryUtility ||
      requested !== result.commandId
    )
      return;
    const handoffPage = pageIntent.current;
    firstOpenPage.current = handoffPage;
    const recovered = {
      creation,
      commandId: result.commandId,
      text: promptTextForSend(savedDraft?.content ?? ''),
      draft: { content: savedDraft?.content ?? '' },
      preparationRevision: newDraftRevision.current,
      // Private draft reads own the editable text after a reload.
      choice: {},
      permissionMode: 'accept_edits' as const,
      imageScope: attachmentSessionId
        ? imageScope(creation.expectedStoreId, attachmentSessionId)
        : JSON.stringify([creation.expectedStoreId, 'new-conversation', creation.workspaceId]),
      attachmentRevision,
      hasAttachments,
      worktree,
      worktreeDraftIdentity: draftIdentity,
    };
    firstRef.current = recovered;
    latestInputCommands.current.set(
      imageScope(creation.expectedStoreId, creation.sessionId),
      result.commandId,
    );
    setNewWorktree(true);
    setTargetWorktreeBranch(worktree.branch);
    void getFirstSubmissionFlow().acceptFirstResult(
      result,
      recovered,
      state.generation,
      handoffPage,
    );
  }, [
    state?.worktreePreparation,
    state?.worktreePreparations,
    state?.generation,
    directory?.storeId,
    reopenWorktree,
    preparing,
    newWorkspace,
    primaryUtility,
  ]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: Only the acknowledged session and its active page may initiate this first selection.
  useLayoutEffect(() => {
    if (
      !preparing ||
      primaryUtility ||
      !firstWorktreeCreation ||
      firstOpenPage.current !== pageIntent.current ||
      selected.current === firstWorktreeCreation.sessionId
    )
      return;
    void select(firstWorktreeCreation.sessionId, false).catch(() => {});
  }, [preparing, primaryUtility, firstWorktreeCreation]);
  useLayoutEffect(() => {
    const receipt = worktreeStopFocus.current;
    if (!receipt || !worktreePreparationEnded(firstWorktreeStatus)) return;
    worktreeStopFocus.current = undefined;
    if (
      preparing &&
      !primaryUtility &&
      firstWorktreeOwnsPreparation &&
      firstSubmission?.commandId === receipt.commandId &&
      pageIntent.current === receipt.page &&
      (document.activeElement === receipt.button || document.activeElement === document.body)
    )
      document
        .querySelector<HTMLElement>('.composer [role="textbox"]')
        ?.focus({ preventScroll: true });
  }, [
    worktreeStopFocus,
    pageIntent,
    firstWorktreeStatus,
    firstWorktreeOwnsPreparation,
    firstSubmission?.commandId,
    preparing,
    primaryUtility,
  ]);
  useEffect(() => {
    const changed = () => recoveryVisibilityChanged((value) => value + 1);
    document.addEventListener('visibilitychange', changed);
    return () => {
      document.removeEventListener('visibilitychange', changed);
      sessionRecovery.current.close();
      parkedRecovery.close();
    };
  }, [parkedRecovery, recoveryVisibilityChanged, sessionRecovery]);
  const onOpeningNeedsHistory = useCallback(
    (needed: boolean) => {
      if (usagePresentationScope)
        history.current?.setOpeningNeedsHistory(usagePresentationScope, needed);
    },
    [history, usagePresentationScope],
  );
  const onConversationPresented = useCallback(() => {
    if (!usagePresentationScope) return;
    let current = true;
    void afterNativePresentation(window).then(() => {
      if (current) setUsagePresentation(usagePresentationScope);
    });
    return () => {
      current = false;
    };
  }, [setUsagePresentation, usagePresentationScope]);
  const pauseUsageReads = pauseParentHistoryMetadata || deferOpeningMetadata;
  const cacheMetrics = useNativeCacheMetrics({
    generation: state?.generation ?? generation.current,
    selection: displayedSelection ? state?.selection : undefined,
    executionObservation,
    historyEpoch: state?.historyEpoch ?? 0,
    suspended: settingsOpen || !!state?.callerUnavailable || !!state?.backgroundUnavailable,
    retry: refresh,
  });
  const currentModel = resolvedChoice?.identity === choiceIdentity ? resolvedChoice : undefined;
  const selectedModelId =
    modelChoices.current.get(choiceKey)?.modelId ?? currentModel?.choice?.modelId;
  const confirmedNextModel =
    nextModelReady && currentModel?.choice?.modelId === selectedModelId
      ? currentModel?.choice
      : undefined;
  const contextUsage = useNativeContextUsage({
    bridge,
    generation: state?.generation ?? generation.current,
    // History loading also gates actions in the projected selection. Use Main's flags for read access.
    selection: displayedSelection ? state?.selection : undefined,
    executionObservation,
    historyEpoch: state?.historyEpoch ?? 0,
    messages,
    historyComplete: historyState.phase === 'complete',
    pauseReads:
      pauseUsageReads || (historyState.phase === 'loading' && historyObservation === 'pending'),
    suspended: settingsOpen || !!state?.callerUnavailable || !!state?.backgroundUnavailable,
  });
  const updateContextEstimate = useEffectEvent(contextUsage.estimateReady);
  const usageLoadingAvailable =
    !state?.callerUnavailable &&
    !state?.backgroundUnavailable &&
    !(state?.selection?.permissionUnavailable && !state.selection.viewLoading) &&
    historyState.phase !== 'unavailable';
  const displayedContextUsage = cachedComposer ? cachedComposer.contextUsage : contextUsage.metrics;
  const contextUsageLoading = cachedComposer
    ? !cachedComposer.cacheMetrics && !cachedComposer.contextUsage
    : usageLoadingAvailable &&
      (contextUsage.pending || (!contextUsage.metrics && historyState.phase === 'loading'));
  const summaryContextUsage = cachedComposer
    ? cachedComposer.summaryContextUsage
    : contextUsage.summaryMetrics;
  const summarySession = pendingSession ?? displayedSelection?.session;
  // An empty session already has a displayed zero. Keep it through the first send.
  const contextDisplayKey = JSON.stringify([
    directory?.storeId,
    summarySession?.id,
    summarySession?.contextSelectionId,
  ]);
  const presentedSummary = useRef<string>(undefined);
  const summaryContextPending =
    presentedSummary.current !== contextDisplayKey &&
    !summaryContextUsage &&
    !!summarySession &&
    BigInt(summarySession.nextSeq) > 1n &&
    (!!pendingSession || contextUsageLoading);
  useLayoutEffect(() => {
    if (!summaryContextPending) presentedSummary.current = contextDisplayKey;
  }, [summaryContextPending, contextDisplayKey]);
  const [workspaceChangesVisible, setWorkspaceChangesVisible] = useState(false);
  const summaryScope = displayedSelection
    ? {
        storeId: displayedSelection.storeId,
        sessionId: displayedSelection.session.id,
        workspaceId: displayedSelection.session.workspaceId,
      }
    : (cachedComposer ??
      (pendingSession &&
        directory && {
          storeId: directory.storeId,
          sessionId: pendingSession.id,
          workspaceId: pendingSession.workspaceId,
        }));
  const summaryWorkspace =
    summaryScope && directory?.storeId === summaryScope.storeId && !directory.unavailable
      ? directory.workspaces.find(({ id }) => id === summaryScope.workspaceId)
      : undefined;
  const summaryKey =
    summaryScope &&
    summaryWorkspace &&
    JSON.stringify([
      summaryScope.storeId,
      summaryScope.sessionId,
      summaryWorkspace.id,
      summaryWorkspace.rootUri,
    ]);
  const currentWorkspaceGit = summaryWorkspace && displayedSelection?.workspaceGit;
  const previousWorkspaceGit = summaryKey ? workspaceSnapshots.current.get(summaryKey) : undefined;
  const confirmingExecutionRoot =
    previousWorkspaceGit?.executionRootEpoch !== undefined &&
    !!displayedSelection &&
    !displayedSelection.workspaceUnavailable &&
    !currentWorkspaceGit;
  // An incomplete refresh of the same checkout can keep its display facts.
  // Opening the folder and reading changes still require the current observation.
  const workspaceGit =
    previousWorkspaceGit &&
    ((!currentWorkspaceGit && !confirmingExecutionRoot) ||
      (currentWorkspaceGit &&
        (currentWorkspaceGit.branchPending || currentWorkspaceGit.stale) &&
        !currentWorkspaceGit.branch &&
        !currentWorkspaceGit.detached &&
        currentWorkspaceGit.executionRootUri === previousWorkspaceGit.executionRootUri &&
        currentWorkspaceGit.executionRootRevision === previousWorkspaceGit.executionRootRevision))
      ? previousWorkspaceGit
      : currentWorkspaceGit;
  useLayoutEffect(() => {
    if (summaryKey && currentWorkspaceGit && workspaceGit)
      workspaceSnapshots.current.set(summaryKey, workspaceGit);
  }, [workspaceSnapshots, summaryKey, currentWorkspaceGit, workspaceGit]);
  const changesGeneration = state?.generation ?? generation.current;
  const changesVisible = workspaceChangesVisible && !settingsOpen;
  const worktreeChangesVisible = changesVisible || (environmentVisible && !settingsOpen);
  const relatedChanges = useNativeWorkspaceChangePair({
    bridge,
    generation: changesGeneration,
    selection: displayedSelection,
    watching: worktreeChangesVisible,
    refreshKey: JSON.stringify([
      currentWorkspaceGit?.executionRootUri,
      currentWorkspaceGit?.executionRootRevision,
      currentWorkspaceGit?.stale,
      state?.conversationWorktrees?.find(
        ({ sessionId }) => sessionId === displayedSelection?.session.id,
      )?.status,
    ]),
  });
  const candidatePair = relatedChanges.pair;
  const worktreePair =
    confirmingExecutionRoot ||
    (currentWorkspaceGit?.executionRootEpoch !== undefined &&
      candidatePair &&
      candidatePair[candidatePair.current].executionRootUri !==
        currentWorkspaceGit.executionRootUri)
      ? undefined
      : candidatePair;
  const executionCheckout = worktreePair?.[worktreePair.current];
  const [worktreeChoice, setWorktreeChoice] = useState<{
    scope: string;
    side: NativeWorkspaceChangeSide;
  }>();
  const worktreeChoiceScope = JSON.stringify([
    changesGeneration,
    displayedSelection?.storeId,
    displayedSelection?.viewSelection,
    displayedSelection?.session.id,
    worktreePair?.current,
  ]);
  const activeWorktreeSide =
    worktreePair &&
    (worktreeChoice?.scope === worktreeChoiceScope ? worktreeChoice.side : worktreePair.current);
  // The registered project alone cannot identify the selected local checkout.
  const boundDirectoryPath = summaryWorkspacePath(
    executionCheckout?.executionRootUri ??
      workspaceGit?.executionRootUri ??
      (!state?.localFileReferences ? summaryWorkspace?.rootUri : undefined),
  );
  const shellEnvironment =
    state?.localFileReferences &&
    displayedSelection &&
    !displayedSelection.permissionUnavailable &&
    !displayedSelection.workspaceUnavailable &&
    currentWorkspaceGit
      ? sessionShellEnvironment(
          displayedSelection.session.id,
          messages,
          toolMessages.entries,
          currentWorkspaceGit.executionRootEpoch,
        )
      : undefined;
  const activity =
    !worktreePair &&
    boundDirectoryPath &&
    shellEnvironment?.checkout &&
    shellEnvironment.rootUri &&
    shellEnvironment.cwd !== boundDirectoryPath
      ? shellEnvironment
      : undefined;
  // Remember presentation only. A reopened view needs a fresh Main binding
  // before it can open a folder or read a diff.
  const activitySnapshots = useRef(
    new NativeDisplayCache<{
      directory: string;
      summary: ReturnType<typeof workspaceChangeSummary>;
    }>(),
  );
  const activityKey =
    summaryKey &&
    JSON.stringify([changesGeneration, summaryKey, workspaceGit?.executionRootRevision]);
  const previousActivity = activityKey ? activitySnapshots.current.get(activityKey) : undefined;
  const resolvingActivity =
    !worktreePair &&
    !activity &&
    state?.localFileReferences &&
    (!displayedSelection ||
      displayedSelection.viewLoading ||
      historyObservation === 'pending' ||
      toolMessages.loading);
  const previewActivity = resolvingActivity ? previousActivity : undefined;
  // On a cold start the project snapshot can precede the very first tool page.
  // Don't publish an actionable source directory in that gap.
  const presentedGeneration = useRef<number>(undefined);
  const coldPending =
    resolvingActivity &&
    !previewActivity &&
    displayedSelection &&
    presentedGeneration.current !== changesGeneration &&
    historyState.phase !== 'unavailable' &&
    !toolMessages.error;
  useLayoutEffect(() => {
    if (displayedSelection && !resolvingActivity) presentedGeneration.current = changesGeneration;
  }, [displayedSelection, resolvingActivity, changesGeneration]);
  const summaryDirectoryPath = coldPending
    ? undefined
    : (activity?.cwd ?? previewActivity?.directory ?? boundDirectoryPath);
  const summaryView = displayedSelection?.viewSelection;
  const openSummaryFolder =
    bridge &&
    state?.localFileReferences &&
    !state.backgroundUnavailable &&
    !state.callerUnavailable &&
    summaryDirectoryPath &&
    !previewActivity &&
    currentWorkspaceGit &&
    (!executionCheckout ||
      (executionCheckout.state === 'ready' &&
        executionCheckout.executionRootUri === currentWorkspaceGit.executionRootUri)) &&
    displayedSelection &&
    displayedSelection.session.deletedAt === null &&
    (!displayedSelection.permissionUnavailable || displayedSelection.viewLoading) &&
    !displayedSelection.workspaceUnavailable &&
    summaryView !== undefined
      ? () =>
          void report(
            () =>
              bridge.request({
                method: 'workspace.openFolder',
                generation: state.generation,
                viewSelection: summaryView,
                executionRootRevision:
                  activity?.checkout ?? currentWorkspaceGit.executionRootRevision,
              }),
            true,
            displayText('activity', 'openFolder'),
          )
      : undefined;
  const retainedChangesPreview = !displayedSelection && !utilityView ? cachedComposer : undefined;
  const activityRoot =
    activity?.rootUri && activity.checkout
      ? {
          executionRootUri: activity.rootUri,
          executionRootRevision: activity.checkout,
          repository: true,
          truncated: false,
          branch: activity.branch ?? undefined,
          ...(activity.branch === null ? { detached: true as const } : {}),
        }
      : undefined;
  const observeChanges = activityRoot ? worktreeChangesVisible : changesVisible;
  const observation = useNativeWorkspaceChangeObservation({
    bridge,
    generation: changesGeneration,
    selection: displayedSelection,
    enabled:
      observeChanges &&
      !coldPending &&
      !confirmingExecutionRoot &&
      !previewActivity &&
      !worktreePair &&
      !relatedChanges.pending,
    side: activity?.checkout,
    summaryOnly: !!activityRoot && !changesVisible,
    verifiedRoot:
      activityRoot ??
      displayedSelection?.workspaceGit ??
      (retainedChangesPreview ? workspaceGit : undefined),
    refreshKey: JSON.stringify([
      displayedSelection?.workspaceGit?.executionRootUri,
      displayedSelection?.workspaceGit?.executionRootRevision,
      activity?.checkout,
      activity && messages.at(-1)?.id,
    ]),
  });
  const workspaceChanges =
    previewActivity || coldPending || confirmingExecutionRoot
      ? { bridge, loading: true }
      : activity
        ? { ...observation, target: activity.checkout }
        : observation;
  const sourceChanges = useNativeWorkspaceChangeObservation({
    bridge,
    generation: changesGeneration,
    selection: worktreePair ? displayedSelection : undefined,
    enabled: worktreeChangesVisible,
    side: 'source',
    verifiedRoot: worktreePair?.source,
    summaryOnly: !changesVisible,
  });
  const createdWorktreeChanges = useNativeWorkspaceChangeObservation({
    bridge,
    generation: changesGeneration,
    selection: worktreePair ? displayedSelection : undefined,
    enabled: worktreeChangesVisible,
    side: 'worktree',
    verifiedRoot: worktreePair?.worktree,
    summaryOnly: !changesVisible,
  });
  const changesByWorktree = { source: sourceChanges, worktree: createdWorktreeChanges };
  const liveSummary = workspaceChangeSummary(
    workspaceChanges,
    activityRoot ? (observation.page ? undefined : activityRoot) : workspaceGit,
    activityRoot ? observeChanges : workspaceChangesVisible,
  );
  const cachedSummary =
    previousActivity &&
    previousActivity.directory === activity?.cwd &&
    !observation.page &&
    !observation.error &&
    previousActivity.summary.changes?.branch === liveSummary.changes?.branch
      ? previousActivity.summary
      : undefined;
  const summaryChanges =
    coldPending || confirmingExecutionRoot
      ? { changes: undefined }
      : (previewActivity?.summary ?? cachedSummary ?? liveSummary);
  const summaryEnvironmentBranch =
    activityRoot || previewActivity ? summaryChanges.changes?.branch : undefined;
  useLayoutEffect(() => {
    if (!activityKey) return;
    if (activity && observation.page)
      activitySnapshots.current.set(activityKey, { directory: activity.cwd, summary: liveSummary });
    else if (!resolvingActivity && !activity) activitySnapshots.current.delete(activityKey);
  }, [activityKey, activity, observation.page, liveSummary, resolvingActivity]);
  const summaryWorktrees =
    worktreePair &&
    (['worktree', 'source'] as const).map((side) => {
      const checkout = worktreePair[side];
      const observation = changesByWorktree[side];
      const git =
        side === worktreePair.current &&
        workspaceGit?.executionRootUri === checkout.executionRootUri
          ? workspaceGit
          : undefined;
      const facts = workspaceChangeSummary(observation, git, worktreeChangesVisible);
      const problem = nativeWorktreeChangeError(checkout);
      return {
        ...facts,
        id: side,
        label:
          side === 'worktree'
            ? displayText('activity', 'chatWorktree')
            : displayText('activity', 'sourceWorktree'),
        active: workspaceChangesVisible && activeWorktreeSide === side,
        changes: (!problem && facts.changes) || { repository: true, truncated: false },
        changesStatus:
          problem ??
          (observation.page?.headUnavailable || git?.headUnavailable
            ? displayText('activity', 'noCommitsOnThisBranch')
            : undefined),
      };
    });
  // File targets gate reads only. Run/Tool facts also determine the first history layout.
  const historyMetadataLoading = runMessages.loading || toolMessages.loading || fileTargets.loading;
  const conversationDomScope = JSON.stringify([
    state?.generation ?? generation.current,
    directory?.storeId,
  ]);
  const domMembership = useRef({
    scope: '',
    sessions: new Set<string>(),
    revision: 0,
    directory,
  });
  if (directory && !directory.unavailable) {
    const previous = domMembership.current;
    if (previous.scope !== conversationDomScope || previous.directory !== directory) {
      const sessions = new Set(directory.sessions.map((session) => session.id));
      domMembership.current = {
        scope: conversationDomScope,
        sessions,
        revision:
          previous.scope !== conversationDomScope
            ? 0
            : previous.revision +
              (!directory.paging && [...previous.sessions].some((id) => !sessions.has(id)) ? 1 : 0),
        directory,
      };
    }
  }
  // Once presented, metadata continues to enrich the reading without hiding it.
  // Writes still require current history EOF and fresh selection authority.
  const replyDisplayScope = JSON.stringify([
    state?.generation ?? generation.current,
    selection?.storeId,
    selection?.session.id,
  ]);
  // An explicit capability removal must also retire folded and inactive retained trees.
  // Ordinary transport/read suspension does not change this display boundary.
  const reasoningAccessEpoch = reasoningBodies.current.observe(
    conversationDomScope,
    state?.selection?.canReadModelOutput ??
      (preparing && firstWorktreeOwnsPreparation ? false : undefined),
  );
  return {
    updateContextEstimate,
    selectedModelId,
    confirmedNextModel,
    cacheMetrics,
    contextUsage,
    replyDisplayScope,
    historyMetadataLoading,
    reasoningAccessEpoch,
    retainedChangesPreview,
    conversationDomScope,
    domMembership,
    onOpeningNeedsHistory,
    onConversationPresented,
    workspaceChanges,
    worktreePair,
    activeWorktreeSide,
    changesByWorktree,
    relatedChanges,
    summaryWorkspace,
    summaryDirectoryPath,
    summaryEnvironmentBranch,
    openSummaryFolder,
    displayedContextUsage,
    summaryContextUsage,
    summaryContextPending,
    contextUsageLoading,
    summaryChanges,
    summaryWorktrees,
    setWorktreeChoice,
    worktreeChoiceScope,
    setWorkspaceChangesVisible,
    usageLoadingAvailable,
  };
}
