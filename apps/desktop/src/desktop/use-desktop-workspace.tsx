import type { Interaction } from '@kite-ai/client';
import { PlanExecutionProgress, type SessionChildTarget } from '@kite-ai/ui/desktop';
import { displayText } from '@kite-ai/ui/desktop/messages';
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { flushSync } from 'react-dom';
import { agentBrowserPresentationKeys } from '../agent-browser-presentation';
import {
  isNativeReceiptManagedInteraction,
  nativeApprovalSubmission,
} from '../native-approval-presentation';
import { isOrdinaryNativeApproval } from '../native-approval-priority';
import type { NativeBrowserRestoreScope } from '../native-browser-bridge';
import { closeNativeBrowserTab } from '../native-browser-session';
import { compressionInFlight } from '../native-compression-status';
import { useNativeEnvironment } from '../native-environment';
import { nativeExecutionObservation } from '../native-execution-observation';
import { useNativeFileTargets } from '../native-file-targets';
import { useHistoryToolDemand } from '../native-history-tool-demand';
import { nativeAskUserAwaitingAnswer, nativePlanReviewAwaitingAnswer } from '../native-input';
import { useNativeInputQueue } from '../native-input-queue';
import { readNativeInteractionAttachment } from '../native-interaction-attachment';
import { submitLocalOfficeRequest } from '../native-local-request-submit';
import { createNativeModelInputPort } from '../native-model-input';
import { resolveNativeModelChoice } from '../native-model-picker';
import { submitOfficeRequest } from '../native-office-request-submit';
import { useNativeOutputFiles } from '../native-output-files';
import { readPlanMode } from '../native-plan-mode';
import { useNativePlanProgress } from '../native-plan-progress';
import { desktopConversationMessages } from '../native-presentation';
import { afterNativePresentation } from '../native-presentation-frame';
import { isProjectlessWorkspace, projectlessDraftWorkspace } from '../native-projectless';
import { nativeBackgroundShellCommands } from '../native-shell-receipt';
import { liveToolMessages, useNativeToolMessages } from '../native-tool-messages';
import { useNativeRuns } from '../native-transcript';
import { findWorktreePreparation, worktreeWithdrawsInput } from '../native-worktree-preparation';
import { outputDraftLabel, outputDraftUri } from '../output-files-bridge';
import { imageScope, nativeHistoryScope, savedNativeInput } from './shared';
import type { useConversationSummary } from './use-conversation-summary';
import type { useDesktopNavigation } from './use-desktop-navigation';
import type { useDesktopState } from './use-desktop-state';
import type { useFirstSubmission } from './use-first-submission';
import { useSandboxGuard } from './use-sandbox-guard';
import type { useSessionSelection } from './use-session-selection';

// Keep the tab's ownership scope without retaining the whole desktop render.
function closeScopedBrowserTab(
  draft: string | undefined,
  scope: NativeBrowserRestoreScope | undefined,
  id: string,
) {
  return closeNativeBrowserTab(id, draft, scope);
}

export function useDesktopWorkspace(
  desktopState: ReturnType<typeof useDesktopState>,
  sessionSelection: ReturnType<typeof useSessionSelection>,
  getConversationSummary: () => Pick<
    ReturnType<typeof useConversationSummary>,
    'updateContextEstimate'
  >,
  getNavigationActions: () => Pick<
    ReturnType<typeof useDesktopNavigation>,
    'changePlanMode' | 'chooseWorkspace' | 'enterConversation' | 'changeDraft'
  >,
  getFirstSubmissionFlow: () => Pick<ReturnType<typeof useFirstSubmission>, 'saveBrowserDraft'>,
) {
  const {
    readLifecycle,
    bridge,
    sessionRecovery,
    selectionRead,
    rememberLatestDraft,
    viewIntent,
    generation,
    setStartupAttempt,
    selected,
    loadedPlanModes,
    planModeChanged,
    parentHistoryVisible,
    history,
    coveredHistoryNotice,
    pageIntent,
    startupPhase,
    preparing,
    state,
    firstOpenPage,
    setReopenWorktree,
    setPreparing,
    projectless,
    setWorkspaceChoice,
    workspaceChoice,
    newWorkspace,
    startupDirectoryUnavailable,
    setStartupError,
    setFrame,
    setStartup,
    setDiagnosticAvailable,
    startupAttempt,
    historyState,
    planModes,
    boundWorktreeDraft,
    showOperationMessage,
    utilityView,
    settingsOpen,
    agentBrowserPresentation,
    setAgentBrowserRequest,
    setBrowserLeaseRestore,
    frame,
    preparationPage,
    directory,
    composerSnapshots,
    cachedComposer,
    agentBrowserRequest,
    browserLeaseRestore,
    worktreeInSession,
    browserDrafts,
    permissionChoice,
    setPermissionChoice,
    settingsRevision,
    compressionNotice,
    resolvedChoice,
    newPermission,
    historyEpoch,
    historyObservation,
    requestedChildTab,
    pendingChildOpen,
    beginChildReading,
    executionTabSequence,
    setChildTabRequest,
    activeChildTab,
    childHistoryPresented,
    writing,
    worktreeExitRead,
    setPending,
    setSending,
    showingLibrary,
    modelSnapshots,
    modelChoices,
    imageDrafts,
    draftCache,
    draft,
    browserNotes,
    messages,
    setShellTabRequest,
    setChildHistoryPresented,
    firstSubmission,
    firstWorktreeStatus,
    libraryOpen,
    pending,
    sending,
    draftOwner,
    setQueueFocusKey,
    approvalPresentation,
  } = desktopState;
  const { report, refresh, isCurrentRead, readSelection, readDirectory, apply, select } =
    sessionSelection;
  const [environmentNotice, setEnvironmentNotice] = useState<{
    generation: number;
    revision: number;
  }>();

  const reportDeliveryRejection = useEffectEvent(
    (storeId: string, sessionId: string, answerCommandId?: string) => {
      if (answerCommandId) approvalPresentation.rejectReply(storeId, sessionId, answerCommandId);
      if (
        state?.selection?.storeId === storeId &&
        state.selection.session.id === sessionId &&
        selected.current === sessionId
      )
        showOperationMessage(displayText('interaction', 'answerDeliveryRejected'));
    },
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: Startup retries replace only this bridge observation; other facts are read through refs.
  useEffect(() => {
    let alive = true;
    const startupEpoch = readLifecycle.current.epoch;
    const unwatch = bridge.watch((event) => {
      if (event.kind === 'workspaceChanges.changed' || event.kind === 'settings.plugins.progress')
        return;
      if (!alive) return;
      if (event.kind === 'lifecycle') {
        const quitting = event.phase === 'quitting';
        if (quitting === readLifecycle.current.quitting) return;
        if (quitting) sessionRecovery.current.close();
        if (quitting && !selectionRead.current) rememberLatestDraft.current();
        readLifecycle.current = {
          epoch: readLifecycle.current.epoch + 1,
          quitting,
        };
        viewIntent.current++;
        if (!quitting) {
          if (!generation.current) setStartupAttempt((value) => value + 1);
          else {
            const current = generation.current,
              nonce = viewIntent.current,
              epoch = readLifecycle.current.epoch;
            void report(async () => {
              await refresh();
              if (!isCurrentRead(current, epoch, nonce)) return;
              if (selected.current) await readSelection(selected.current, current, nonce, epoch);
              if (!isCurrentRead(current, epoch, nonce)) return;
              await readDirectory();
            }, false);
          }
        }
        return;
      }
      if (
        !readLifecycle.current.quitting &&
        generation.current > 0 &&
        event.generation === generation.current
      ) {
        if (
          event.kind === 'history.invalidated' ||
          (event.kind === 'messages.changed' && event.sessionId !== selected.current)
        ) {
          const key = imageScope(event.storeId, event.sessionId);
          const cached = composerSnapshots.current.get(key);
          if (cached?.trackedHistory)
            composerSnapshots.current.set(key, { ...cached, trackedHistory: false });
          if (event.kind === 'history.invalidated') return;
        }
        if (event.kind === 'history.checked') {
          if (viewIntent.current !== event.activationId || selected.current !== event.sessionId)
            return;
          setFrame((previous) => {
            const preview = previous.preview;
            const version = preview?.historyVersion;
            if (
              preview?.checkedActivation === event.activationId ||
              previous.pendingSessionId !== event.sessionId ||
              preview?.sessionId !== event.sessionId ||
              preview.storeId !== event.storeId ||
              version?.cursor !== event.cursor ||
              version.upperSeq !== event.upperSeq ||
              version.contextSelectionId !== event.contextSelectionId ||
              version.epoch !== event.historyEpoch ||
              (previous.state?.historyEpoch ?? 0) !== event.historyEpoch
            )
              return previous;
            return { ...previous, preview: { ...preview, checkedActivation: event.activationId } };
          });
          return;
        }
        if (event.kind === 'environment.changed') {
          setEnvironmentNotice((previous) =>
            previous?.generation === event.generation && previous.revision >= event.revision
              ? previous
              : event,
          );
          return;
        }
        if (event.kind === 'question.deliveryRejected') {
          reportDeliveryRejection(event.storeId, event.sessionId, event.answerCommandId);
          return;
        }
        if (event.kind === 'planMode.closed') {
          const key = imageScope(event.storeId, event.sessionId);
          if (!loadedPlanModes.current.has(key)) {
            loadedPlanModes.current.add(key);
            planModeChanged((revision) => revision + 1);
          }
          getNavigationActions().changePlanMode(key, false);
          return;
        }
        if (event.kind === 'messages.changed') {
          if (parentHistoryVisible.current && selected.current === event.sessionId)
            history.current?.advance(event);
          else if (selected.current === event.sessionId) {
            const previous = coveredHistoryNotice.current;
            if (
              !previous ||
              previous.generation !== event.generation ||
              previous.storeId !== event.storeId ||
              event.viewSelection > previous.viewSelection ||
              (event.viewSelection === previous.viewSelection &&
                (event.historyEpoch > previous.historyEpoch ||
                  (event.historyEpoch === previous.historyEpoch &&
                    BigInt(event.cursor) > BigInt(previous.cursor))))
            )
              coveredHistoryNotice.current = event;
          } else childReader.current.advanceChild(event);
          return;
        }
        // The open Shell card owns this output-only invalidation.
        if (event.kind === 'shellOutput.changed') return;
        if (event.kind === 'context.estimateReady') {
          getConversationSummary().updateContextEstimate(event);
          return;
        }
        const nonce = viewIntent.current,
          epoch = readLifecycle.current.epoch;
        void refresh().catch((cause) => {
          if (alive && isCurrentRead(event.generation, epoch, nonce))
            void report(async () => {
              throw cause;
            }, false);
        });
      }
    });
    void (async () => {
      const page = pageIntent.current;
      const keepPreparation = startupPhase.current === 'ready' && preparing;
      const previousSelection =
        selected.current === state?.selection?.session.id ? state?.selection : undefined;
      let restoreSidebarSelection: { storeId: string; sessionId: string } | undefined;
      if (bridge.sidebarPaging) {
        try {
          const saved = JSON.parse(window.localStorage.getItem('kite.sidebarSelection') ?? 'null');
          if (
            saved &&
            [saved.storeId, saved.sessionId].every(
              (id) => typeof id === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(id),
            )
          )
            restoreSidebarSelection = { storeId: saved.storeId, sessionId: saved.sessionId };
        } catch {
          // An old or unavailable desktop preference does not block startup.
        }
      }
      const value = await bridge.request(
        bridge.sidebarPaging
          ? {
              method: 'attach',
              sidebarPaging: true,
              ...(restoreSidebarSelection ? { restoreSidebarSelection } : {}),
            }
          : { method: 'attach' },
      );
      if (!alive || startupEpoch !== readLifecycle.current.epoch) return;
      if (
        !value ||
        !('generation' in value) ||
        !Number.isSafeInteger(value.generation) ||
        value.generation < 1
      )
        throw Error('native_initialization_unavailable');
      generation.current = value.generation;
      // Install this generation's draft owners before a fast restored read can
      // put its references into the previous render's disposable owner.
      if (value.selection) flushSync(() => apply(value));
      else apply(value);
      let previousWorktree: ReturnType<typeof findWorktreePreparation>;
      let resumeWorktreePreparation = false;
      let rememberedNewWorkspace: string | undefined;
      try {
        const key = 'kite.visibleWorktreePreparation';
        const saved = window.sessionStorage.getItem(key);
        window.sessionStorage.removeItem(key);
        const route: unknown = saved && JSON.parse(saved);
        if (
          Array.isArray(route) &&
          route[0] === (value.directory?.storeId ?? value.selection?.storeId) &&
          route[1] === null &&
          typeof route[2] === 'string'
        )
          rememberedNewWorkspace = route[2];
        if (Array.isArray(route) && typeof route[1] === 'string')
          previousWorktree = findWorktreePreparation(
            value,
            ({ creation, result }) =>
              route[0] === creation.expectedStoreId && route[1] === result.commandId,
          );
      } catch {}
      if (!previousWorktree && rememberedNewWorkspace === undefined && value.selection)
        previousWorktree = findWorktreePreparation(
          value,
          ({ creation }) =>
            value.selection?.storeId === creation.expectedStoreId &&
            value.selection.session.id === creation.sessionId,
        );
      resumeWorktreePreparation = !!previousWorktree && pageIntent.current === page;
      if (resumeWorktreePreparation && previousWorktree) {
        firstOpenPage.current = page;
        setReopenWorktree(previousWorktree.result.commandId);
      }
      let restoredSelection =
        !keepPreparation &&
        !resumeWorktreePreparation &&
        rememberedNewWorkspace === undefined &&
        !!value.selection &&
        !value.selection.session.deletedAt;
      const preparingFirstDirectory =
        bridge.sidebarPaging && restoredSelection
          ? readDirectory().catch(() => undefined)
          : undefined;
      if (restoredSelection && value.selection) {
        // A new Root/Caller generation has no usable history or model facts.
        // Rebuild readers for Main's activated selection before enabling the
        // restored conversation and its retained browser presentation.
        await select(value.selection.session.id, false, undefined, value);
        if (!alive || startupEpoch !== readLifecycle.current.epoch) return;
      } else {
        setPreparing(true);
      }
      const initialDirectory = (await preparingFirstDirectory) ?? (await readDirectory());
      if (
        alive &&
        startupEpoch === readLifecycle.current.epoch &&
        pageIntent.current === page &&
        !keepPreparation &&
        !resumeWorktreePreparation &&
        rememberedNewWorkspace === undefined &&
        !value.selection &&
        previousSelection &&
        initialDirectory?.storeId === previousSelection.storeId &&
        !initialDirectory.unavailable &&
        initialDirectory.sessions.some(
          (session) =>
            session.id === previousSelection.session.id &&
            !session.deletedAt &&
            !session.parentSessionId,
        )
      ) {
        await select(previousSelection.session.id, false);
        restoredSelection = true;
      }
      if (
        alive &&
        startupEpoch === readLifecycle.current.epoch &&
        pageIntent.current === page &&
        !restoredSelection &&
        initialDirectory &&
        !initialDirectory.unavailable
      ) {
        const projects = initialDirectory.workspaces.filter(
          ({ id }) => !isProjectlessWorkspace(id),
        );
        if (
          initialDirectory.canStartProjectless &&
          (rememberedNewWorkspace === projectlessDraftWorkspace ||
            (keepPreparation && projectless) ||
            !projects.length)
        ) {
          setWorkspaceChoice({ storeId: initialDirectory.storeId, id: projectlessDraftWorkspace });
        } else if (projects[0]) {
          void getNavigationActions()
            .chooseWorkspace(
              keepPreparation &&
                workspaceChoice?.storeId === initialDirectory.storeId &&
                projects.some((row) => row.id === newWorkspace)
                ? newWorkspace
                : (
                    projects.find(
                      ({ id }) =>
                        id === rememberedNewWorkspace ||
                        (rememberedNewWorkspace === undefined &&
                          !resumeWorktreePreparation &&
                          value.removedSelection?.storeId === initialDirectory.storeId &&
                          id === value.removedSelection.workspaceId) ||
                        (resumeWorktreePreparation &&
                          initialDirectory.storeId === previousWorktree?.creation.expectedStoreId &&
                          id === previousWorktree.workspaceId),
                    ) ?? projects[0]
                  ).id,
              initialDirectory,
            )
            .catch(() => {});
        }
      }
    })().catch(async (cause) => {
      if (!alive || startupEpoch !== readLifecycle.current.epoch) return;
      const code = (cause as { code?: string })?.code ?? (cause as Error)?.message;
      if (startupPhase.current === 'ready') return;
      startupDirectoryUnavailable.current = false;
      startupPhase.current = 'failed';
      setStartupError(
        /^[a-z][a-z0-9_]{0,80}$/.test(code ?? '')
          ? code!
          : displayText('activity', 'tryPreparingTheProjectAgain'),
      );
      setStartup('failed');
      try {
        const status = await bridge.startupStatus?.();
        if (alive && startupPhase.current === 'failed')
          setDiagnosticAvailable(
            status?.diagnosticAvailable === true && !!bridge.saveStartupDiagnostic,
          );
      } catch {
        // Missing diagnostics do not turn a generic startup error into a report.
      }
    });
    return () => {
      alive = false;
      unwatch();
      history.current?.clear();
      const attached = generation.current;
      generation.current = 0;
      viewIntent.current++;
      if (attached) void bridge.request({ method: 'detach', generation: attached }).catch(() => {});
    };
  }, [bridge, startupAttempt]);
  const selection = useMemo(
    () =>
      state?.selection
        ? {
            ...state.selection,
            permissionUnavailable:
              state.selection.permissionUnavailable ||
              historyState.phase !== 'complete' ||
              selected.current !== state.selection.session.id,
            viewLoading:
              state.selection.viewLoading ||
              historyState.phase === 'loading' ||
              selected.current !== state.selection.session.id,
            permissions:
              historyState.phase === 'complete' ? state.selection.permissions : undefined,
          }
        : undefined,
    [selected, state?.selection, historyState.phase],
  );
  const planScope = selection ? imageScope(selection.storeId, selection.session.id) : '';
  const planMode = planModes.current.has(planScope);
  const rootPlanSession = !selection?.session.parentSessionId && !selection?.session.deletedAt;
  const planPreferenceStore =
    boundWorktreeDraft?.expectedStoreId ?? (rootPlanSession ? selection?.storeId : undefined);
  const planPreferenceSession =
    boundWorktreeDraft?.sessionId ?? (rootPlanSession ? selection?.session.id : undefined);
  useEffect(() => {
    if (!planPreferenceStore || !planPreferenceSession) return;
    const key = imageScope(planPreferenceStore, planPreferenceSession);
    if (loadedPlanModes.current.has(key)) return;
    let current = true;
    void readPlanMode(planPreferenceStore, planPreferenceSession).then(
      (active) => {
        if (!current || loadedPlanModes.current.has(key)) return;
        loadedPlanModes.current.add(key);
        if (active) planModes.current.set(key, Symbol());
        planModeChanged((revision) => revision + 1);
      },
      () => {
        if (current && !loadedPlanModes.current.has(key))
          showOperationMessage(displayText('activity', 'cannotReadPlanModeReopenTheChat'));
      },
    );
    return () => {
      current = false;
    };
  }, [
    loadedPlanModes,
    planModeChanged,
    planModes,
    planPreferenceStore,
    planPreferenceSession,
    showOperationMessage,
  ]);
  useEffect(() => {
    if (preparing || utilityView || settingsOpen) return;
    const keys = agentBrowserPresentationKeys(selection, selected.current);
    // Discover retained pages without taking over the user's dock or selection.
    if (agentBrowserPresentation.current.observe(keys))
      setAgentBrowserRequest((value) => value + 1);
  }, [
    agentBrowserPresentation,
    selected,
    setAgentBrowserRequest,
    selection,
    preparing,
    utilityView,
    settingsOpen,
  ]);
  useEffect(() => {
    let lastTask = 0;
    let lastLease: string | undefined;
    return bridge.watchBrowser?.((page) => {
      const control = page.control;
      if (!control || control.sessionId !== selected.current) return;
      // A short task may already have released the page when Main coalesces
      // the first notification. Its tab still belongs to that exact turn.
      if (control.task) {
        if (control.task.sequence <= lastTask) return;
        lastTask = control.task.sequence;
      } else {
        if (!control.browserId || !['acquiring', 'agent'].includes(control.phase)) return;
        const lease = JSON.stringify([page.id, control.incarnation, control.browserId]);
        if (lastLease === lease) return;
        lastLease = lease;
      }
      setBrowserLeaseRestore((value) => value + 1);
    });
  }, [selected, setBrowserLeaseRestore, bridge]);
  // Selection counters govern IO, not the identity of an already observed display label.
  const selectionHandoff =
    (!!selectionRead.current || !!frame.pendingSessionId) &&
    selected.current !== state?.selection?.session.id;
  // Select the retained tree on the click, before Main finishes activating its
  // fresh readers. This identity is presentation only; selection still owns IO.
  const pendingSession =
    selectionHandoff && !preparationPage && !directory?.unavailable
      ? directory?.sessions.find(
          (session) =>
            session.id === selected.current && !session.deletedAt && !session.parentSessionId,
        )
      : undefined;
  const pendingReading =
    pendingSession && directory
      ? { storeId: directory.storeId, sessionId: pendingSession.id }
      : undefined;
  const displayedSelection =
    !preparationPage && !utilityView && selection?.session.id === selected.current
      ? selection
      : undefined;
  // An acknowledged fork can open before the target appears in the directory.
  const environmentPreview =
    pendingReading ??
    cachedComposer ??
    (selectionHandoff &&
    !preparationPage &&
    !utilityView &&
    directory &&
    !directory.unavailable &&
    frame.pendingSessionId &&
    frame.pendingSessionId === selected.current
      ? { storeId: directory.storeId, sessionId: frame.pendingSessionId }
      : undefined);
  const verifiedBrowserRestore = useRef('');
  const freshBrowserRestore = useRef('');
  const browserRestoreCandidate =
    state &&
    !state.callerUnavailable &&
    !state.backgroundUnavailable &&
    !frame.selectionForDisplayOnly &&
    selection &&
    !selection.session.parentSessionId &&
    !selectionHandoff &&
    !preparing &&
    !utilityView
      ? {
          storeId: selection.storeId,
          sessionId: selection.session.id,
          generation: state.generation,
          viewSelection: selection.viewSelection ?? selection.viewGeneration,
        }
      : undefined;
  const browserRestoreCandidateKey = browserRestoreCandidate
    ? JSON.stringify([browserRestoreCandidate, agentBrowserRequest, browserLeaseRestore])
    : '';
  const browserRestoreFresh =
    !!browserRestoreCandidate && !selection?.viewLoading && !selection?.permissionUnavailable;
  freshBrowserRestore.current = browserRestoreFresh ? browserRestoreCandidateKey : '';
  if (
    verifiedBrowserRestore.current !== browserRestoreCandidateKey ||
    (!selection?.viewLoading && !browserRestoreFresh)
  )
    verifiedBrowserRestore.current = '';
  // Only retain the identity of an already verified read during a background
  // refresh. Fresh selection and permission checks still govern all writes.
  const browserRestoreScope =
    browserRestoreFresh ||
    (selection?.viewLoading && verifiedBrowserRestore.current === browserRestoreCandidateKey)
      ? browserRestoreCandidate
      : undefined;
  let browserDraft: string | undefined;
  if (worktreeInSession && !utilityView && directory?.storeId && !directory.unavailable) {
    browserDraft = browserDrafts.current.get(directory.storeId);
    if (!browserDraft) {
      const key = `kite.browserDraft:${JSON.stringify(directory.storeId)}`;
      try {
        const saved = window.sessionStorage.getItem(key);
        if (saved && /^[a-f0-9]{32}$/.test(saved)) browserDraft = saved;
      } catch {}
      browserDraft ??= crypto.randomUUID().replaceAll('-', '');
      browserDrafts.current.set(directory.storeId, browserDraft);
      try {
        window.sessionStorage.setItem(key, browserDraft);
      } catch {}
    }
  }
  const browserHandlers = useMemo(
    () => ({ close: closeScopedBrowserTab.bind(undefined, browserDraft, browserRestoreScope) }),
    [browserDraft, browserRestoreScope],
  );
  const draftViewReady =
    !!displayedSelection && !!historyState.window && historyState.phase !== 'unavailable';
  const sessionLoading =
    selectionHandoff ||
    (!state?.callerUnavailable &&
      !state?.backgroundUnavailable &&
      !(state?.selection?.permissionUnavailable && !state.selection.viewLoading) &&
      ((!!state?.selection?.viewLoading && !draftViewReady) ||
        (historyState.phase === 'loading' && !historyState.window)));
  const sessionUnavailable =
    (state?.selection?.permissionUnavailable && !state.selection.viewLoading) ||
    state?.backgroundUnavailable ||
    state?.callerUnavailable;
  const permissionFacts = !sessionUnavailable
    ? (state?.selection?.permissions ?? state?.selection?.permissionModeFacts)
    : undefined;
  const sandboxGuard = useSandboxGuard(
    bridge,
    state?.generation,
    desktopState.nativeWindow && document.documentElement.dataset.platform === 'windows',
    {
      onFailure: () => showOperationMessage(displayText('settings', 'sandboxGuardFailed')),
      async refreshPermission() {
        if (!state?.selection) return;
        const intent = viewIntent.current;
        const result = await bridge.request({
          method: 'permission.refresh',
          generation: state.generation,
        });
        if (intent === viewIntent.current && state.generation === generation.current) apply(result);
      },
    },
  );
  const preferred = permissionFacts?.mode.mode;
  const composerPermission = sandboxGuard && preferred === 'auto' ? 'accept_edits' : preferred;
  const permissionScope = nativeHistoryScope(state);
  const observedPermissionRevision = permissionFacts?.mode.revision;
  const permissionChoiceObserved =
    permissionChoice?.revision !== undefined &&
    observedPermissionRevision !== undefined &&
    BigInt(observedPermissionRevision) >= BigInt(permissionChoice.revision);
  const pendingPermissionChoice =
    permissionChoice?.scope === permissionScope && !permissionChoiceObserved
      ? permissionChoice
      : undefined;
  useEffect(() => {
    if (permissionChoice && !pendingPermissionChoice)
      setPermissionChoice((current) => (current === permissionChoice ? undefined : current));
  }, [setPermissionChoice, permissionChoice, pendingPermissionChoice]);
  const hasUnresolvedPermission = (state?.permissionSubmissions ?? []).some((submission) =>
    ['saved', 'submitting', 'unknown'].includes(submission.phase),
  );
  const waitingForPermissionReadback = state?.permissionSubmissions.some(
    (submission) =>
      submission.kind === 'permission.mode' &&
      submission.sessionId === permissionFacts?.mode.sessionId &&
      submission.intent.expectedStoreId === permissionFacts.mode.storeId &&
      ((submission.phase === 'failed' &&
        submission.observationId === permissionFacts.observationId) ||
        (submission.receipt?.kind === 'permission.mode' &&
          submission.receipt.state === 'applied' &&
          BigInt(submission.receipt.receipt.revision) > BigInt(permissionFacts.mode.revision))),
  );
  const permissionChanging =
    !!pendingPermissionChoice ||
    !!waitingForPermissionReadback ||
    !!selection?.permissionModeRefreshing ||
    (state?.permissionSubmissions ?? []).some(
      (value) =>
        value.kind === 'permission.mode' &&
        value.sessionId === selection?.session.id &&
        ['saved', 'submitting', 'unknown'].includes(value.phase),
    );
  const choiceKey = JSON.stringify([
    selection?.storeId,
    selection?.session.workspaceId,
    selection?.session.id,
  ]);
  const choiceIdentity = JSON.stringify([
    state?.generation,
    selection?.storeId,
    selection?.session.id,
    selection?.viewSelection,
    settingsRevision,
  ]);
  const choiceViewIntent = viewIntent.current;
  const activeInputRun = selection?.runs.find((run) => run.isActive);
  const waitingForAskUser = nativeAskUserAwaitingAnswer(selection);
  const waitingForPlanReview = nativePlanReviewAwaitingAnswer(selection);
  const [planDocuments, setPlanDocuments] = useState<ReadonlyMap<string, HTMLDivElement>>(
    () => new Map(),
  );
  const lastPlanDocument = useRef<
    | {
        scope: string;
        cardId: string;
        draftKey: string;
        executionId: string;
        request: Interaction['request'];
        interaction: Interaction;
        content?: string;
        expanded?: boolean;
      }
    | undefined
  >(undefined);
  const planDocumentScope =
    state && selection
      ? JSON.stringify([
          state.generation,
          selection.storeId,
          selection.session.id,
          state.historyEpoch ?? 0,
        ])
      : undefined;
  const registerPlanDocument = useCallback((identity: string, element: HTMLDivElement) => {
    setPlanDocuments((current) => new Map(current).set(identity, element));
    return () =>
      setPlanDocuments((current) => {
        if (current.get(identity) !== element) return current;
        const next = new Map(current);
        next.delete(identity);
        return next;
      });
  }, []);
  const waitingForAskUserRef = useRef(waitingForAskUser);
  const waitingForPlanReviewRef = useRef(waitingForPlanReview);
  useLayoutEffect(() => {
    waitingForAskUserRef.current = waitingForAskUser;
    waitingForPlanReviewRef.current = waitingForPlanReview;
  }, [waitingForAskUser, waitingForPlanReview]);
  const executionObservation = nativeExecutionObservation(state);
  const executionRuns = executionObservation?.runs ?? selection?.runs;
  const executionRecords = executionObservation?.executions ?? selection?.executions;
  const activeExecutionRun = executionRuns?.find((run) => run.isActive);
  const compressionProgress = executionObservation
    ? executionObservation.compressionProgress
    : selection?.compressionProgress;
  const manualCompressionNotice =
    compressionNotice &&
    compressionNotice.generation === state?.generation &&
    compressionNotice.storeId === selection?.storeId &&
    compressionNotice.sessionId === selection.session.id
      ? compressionNotice
      : undefined;
  const currentManualCompression = manualCompressionNotice
    ? state?.compressionSubmissions?.find(
        (entry) =>
          entry.intent.commandId === manualCompressionNotice.commandId &&
          entry.intent.expectedStoreId === manualCompressionNotice.storeId &&
          entry.sessionId === manualCompressionNotice.sessionId &&
          entry.kind === 'compress',
      )
    : undefined;
  const rejectedManualCompression =
    currentManualCompression?.command?.status === 'rejected' ? currentManualCompression : undefined;
  const manualCompressionStarting =
    !!manualCompressionNotice &&
    !manualCompressionNotice.outcomeUnknown &&
    !state?.backgroundUnavailable &&
    (!currentManualCompression ||
      (compressionInFlight(currentManualCompression) &&
        currentManualCompression.phase !== 'unknown')) &&
    !executionRuns?.some(
      (run) =>
        run.originCommandId === manualCompressionNotice.commandId &&
        run.originStoreId === manualCompressionNotice.storeId &&
        run.sessionId === manualCompressionNotice.sessionId,
    );
  const manualCompressionSubmitting =
    manualCompressionStarting && !manualCompressionNotice?.accepted;
  const manualCompressionCommands = useMemo(() => {
    if (!selection) return [];
    const commands = (state?.compressionSubmissions ?? [])
      .filter(
        ({ kind, sessionId, intent }) =>
          kind === 'compress' &&
          sessionId === selection.session.id &&
          intent.expectedStoreId === selection.storeId,
      )
      .map(({ intent }) => intent.commandId);
    // The fast Run observation can arrive before progress and the full command read.
    if (selection.activeCommand?.kind === 'context.compress')
      commands.push(selection.activeCommand.id);
    if (manualCompressionNotice) commands.push(manualCompressionNotice.commandId);
    return commands;
  }, [selection, state?.compressionSubmissions, manualCompressionNotice]);
  const scopedActiveRun =
    activeExecutionRun?.originStoreId === selection?.storeId &&
    activeExecutionRun?.sessionId === selection?.session.id
      ? activeExecutionRun
      : undefined;
  const manualCompressionRunning =
    !!scopedActiveRun && manualCompressionCommands.includes(scopedActiveRun.originCommandId);
  const liveCompressionProgress =
    !!scopedActiveRun &&
    compressionProgress?.runId === scopedActiveRun.id &&
    compressionProgress.originStoreId === scopedActiveRun.originStoreId;
  const compressionActive = manualCompressionRunning || liveCompressionProgress;
  const directoryActivity =
    directory?.storeId === selection?.storeId
      ? directory?.sessions.find((session) => session.id === selection?.session.id)?.activity
      : undefined;
  // 目录观察只属于其原活动 Run；已协调终态或后来的新轮次不继承旧 owner 提示。
  // A failed directory refresh cannot confirm ownership or revive cached activity.
  const executionOwner =
    activeExecutionRun &&
    directoryActivity?.run?.isActive &&
    directoryActivity.run.id === activeExecutionRun.id
      ? directory?.unavailable
        ? 'unknown'
        : directoryActivity.executionOwner
      : undefined;
  const manualCompressionObserved =
    manualCompressionRunning &&
    !state?.backgroundUnavailable &&
    executionObservation?.phase !== 'unavailable' &&
    executionOwner !== 'unheld' &&
    executionOwner !== 'unknown';
  // Matching live progress comes from the current Runtime. Generic sidebar data can arrive later.
  const currentRuntimeCompacting = manualCompressionObserved && liveCompressionProgress;
  const executionUnconfirmed =
    !!state?.backgroundUnavailable ||
    executionOwner === 'unheld' ||
    executionOwner === 'unknown' ||
    (!!executionObservation &&
      !!activeExecutionRun &&
      (executionObservation.phase === 'unavailable' ||
        (executionOwner !== 'held' && !currentRuntimeCompacting)));
  const jobs =
    selection?.executions.filter(
      (execution) =>
        execution.kind === 'job' &&
        execution.sessionId === selection.session.id &&
        execution.originStoreId === selection.storeId,
    ) ?? [];
  const unfinishedJobs = jobs.filter((job) =>
    ['planned', 'dispatching', 'running'].includes(job.status),
  ).length;
  const unknownJobs = jobs.filter((job) => job.status === 'outcome_unknown').length;
  const nextModelReady =
    resolvedChoice?.identity === choiceIdentity &&
    resolvedChoice.ready &&
    !!resolvedChoice.choice?.modelId;
  const nextModelObserved =
    resolvedChoice?.identity === choiceIdentity && !!resolvedChoice.choice?.modelId;
  const desired = newPermission ?? selection?.permissions?.mode.mode ?? 'auto';
  const preparedPermission = sandboxGuard && desired === 'auto' ? 'accept_edits' : desired;
  const attachmentGeneration = state?.generation,
    attachmentSessionId = selection?.session.id,
    attachmentView = selection?.viewSelection,
    attachmentEpoch = state?.historyEpoch;
  const attachmentReader = useMemo(() => {
    if (!bridge || !attachmentGeneration || !attachmentSessionId || !attachmentView)
      return undefined;
    const current = attachmentGeneration,
      nonce = viewIntent.current,
      sessionId = attachmentSessionId,
      epoch = attachmentEpoch;
    return (
      attachment: import('@kite-ai/client').InteractionAttachment,
      options: { signal: AbortSignal },
    ) =>
      readNativeInteractionAttachment({
        bridge,
        generation: current,
        viewSelection: attachmentView,
        attachment,
        signal: options.signal,
        isCurrent: () =>
          current === generation.current &&
          epoch === historyEpoch.current &&
          nonce === viewIntent.current &&
          selected.current === sessionId,
      });
  }, [
    generation,
    selected,
    historyEpoch,
    viewIntent,
    bridge,
    attachmentGeneration,
    attachmentSessionId,
    attachmentView,
    attachmentEpoch,
  ]);
  const [modelInputTarget, setModelInputTarget] = useState<{
    executionId: string;
    revision: number;
  }>();
  const inputStore = selection?.storeId,
    inputSession = selection?.session.id,
    inputEnabled = selection?.canReadModelInput === true,
    inputGeneration = state?.generation ?? 0,
    inputView = selection?.viewSelection ?? 0;
  const inputIntent = viewIntent.current;
  const modelInputPort = useMemo(() => {
    if (!bridge || !inputStore || !inputSession || !inputView) return undefined;
    return createNativeModelInputPort({
      bridge,
      generation: inputGeneration,
      storeId: inputStore,
      sessionId: inputSession,
      enabled: inputEnabled,
      isCurrent: () =>
        generation.current === inputGeneration &&
        viewIntent.current === inputIntent &&
        selected.current === inputSession,
    });
  }, [
    generation,
    selected,
    viewIntent,
    bridge,
    inputStore,
    inputSession,
    inputEnabled,
    inputGeneration,
    inputView,
    inputIntent,
  ]);
  const readableHistoryWindow = historyObservation === 'recent' && !!historyState.window;
  const savedHistorySelection =
    historyState.phase === 'loading' &&
    historyObservation !== 'pending' &&
    state?.selection?.canReadHistoryPreviews &&
    state.selection.session.id === selected.current &&
    !state.selection.viewLoading &&
    !state.selection.permissionUnavailable &&
    !directory?.unavailable &&
    !settingsOpen &&
    !utilityView
      ? state.selection
      : undefined;
  const canReadSavedOutputs =
    !!savedHistorySelection && (historyObservation === 'baseline' || readableHistoryWindow);
  const childReading =
    !preparationPage &&
    !utilityView &&
    state?.environmentChildReading &&
    state.environmentChildReading.rootSessionId === selected.current
      ? state.environmentChildReading
      : undefined;
  const childRootGeneration = state?.generation ?? generation.current;
  const childRoot = useRef<
    { generation: number; rootSessionId: string; storeId: string } | undefined
  >(undefined);
  if (childReading || displayedSelection?.session.parentSessionId === null) {
    childRoot.current = {
      generation: childRootGeneration,
      rootSessionId: childReading?.rootSessionId ?? displayedSelection!.session.id,
      storeId: childReading?.storeId ?? displayedSelection!.storeId,
    };
  } else if (
    preparationPage ||
    utilityView ||
    childRoot.current?.generation !== childRootGeneration ||
    childRoot.current?.rootSessionId !== selected.current ||
    (directory?.storeId && directory.storeId !== childRoot.current?.storeId) ||
    state?.removedSelection?.sessionId === selected.current
  ) {
    childRoot.current = undefined;
  }
  const childDisplay = childRoot.current;
  const childParent = JSON.stringify([childDisplay?.storeId, childDisplay?.rootSessionId]);
  const openChildTab = (
    sessionId: string,
    executionId: string,
    title: string,
    childAgentIdentity?: string,
    report?: { runId?: string; focus?: 'on-open' },
  ) => {
    const matches = (tab?: SessionChildTarget & { parent: string }) =>
      tab?.parent === childParent && tab.sessionId === sessionId && tab.executionId === executionId;
    const visible = matches(requestedChildTab.current);
    const key = JSON.stringify([childRootGeneration, childParent, sessionId, executionId]);
    // A status card opens its original work once. An explicit report link can
    // still re-anchor the reader even when the target tab is already visible.
    if (
      (!report || report.focus === 'on-open') &&
      (visible || pendingChildOpen.current?.key === key)
    )
      return;
    if (!visible) beginChildReading.current?.(sessionId, executionId);
    const requestId = ++executionTabSequence.current;
    pendingChildOpen.current = { key, requestId };
    const reportFocus = report && { requestId, ...(report.runId ? { runId: report.runId } : {}) };
    setChildTabRequest({
      parent: childParent,
      requestId,
      sessionId,
      executionId,
      title,
      childAgentIdentity,
      reportFocus,
    });
  };
  const pauseParentHistoryMetadata =
    !!selection?.canReadHistoryPreviews &&
    activeChildTab?.parent === childParent &&
    !activeChildTab.cached &&
    activeChildTab !== childHistoryPresented;
  const [environmentVisible, setEnvironmentVisible] = useState(false);
  const usagePresentationScope =
    displayedSelection?.canReadHistoryPreviews && !settingsOpen && !utilityView && !pendingReading
      ? JSON.stringify([
          state?.generation,
          displayedSelection.storeId,
          displayedSelection.session.id,
          displayedSelection.viewSelection ?? displayedSelection.viewGeneration,
          state?.historyEpoch ?? 0,
        ])
      : undefined;
  const [usagePresentation, setUsagePresentation] = useState<string>();
  const deferOpeningMetadata =
    !!usagePresentationScope && usagePresentationScope !== usagePresentation;
  async function addReference(
    source: import('../content-references').ReferenceSource,
    comment: string,
  ) {
    if (!selection || selected.current !== selection.session.id)
      throw Error('native_selection_changed');
    const key = imageScope(selection.storeId, selection.session.id);
    if (draftOwner.current !== key || selection.session.parentSessionId)
      throw Error('native_selection_changed');
    const previous = browserNotes.references(key);
    const match = previous.find((r) => JSON.stringify(r.source) === JSON.stringify(source));
    const next = match
      ? previous.map((r) => (r === match ? { ...r, comment } : r))
      : [
          ...previous,
          {
            id: crypto.randomUUID(),
            source,
            comment,
            after: [...imageDrafts.files(key), ...imageDrafts.get(key)].map((f) => f.id),
          },
        ];
    browserNotes.replaceReferences(key, next);
    void getFirstSubmissionFlow()
      .saveBrowserDraft(key, selection.session.id, {
        content: draftCache.current.get(key)?.content ?? draft,
        references: next,
        browserAnnotations: browserNotes.document(key),
        annotationImageOffset: imageDrafts.get(key).length,
        outputFiles: imageDrafts.files(key).flatMap((f) => (f.output ? [f.output] : [])),
      })
      .catch(() => {});
  }
  async function addOutput(
    file: import('@kite-ai/client').OutputFileSummary,
    context?: import('../output-files-bridge').OfficeEditContext,
    comment?: string,
  ) {
    if (!bridge || !selection) throw Error('output_scope_unavailable');
    const destination = selection.session.id;
    const storeId = selection.storeId;
    const current = state!.generation;
    const nonce = viewIntent.current;
    const page = pageIntent.current;
    const key = imageScope(storeId, destination);
    const existing =
      comment !== undefined && context?.selection
        ? imageDrafts
            .files(key)
            .find(
              (f) =>
                f.output?.context?.sourceHash === context.sourceHash &&
                JSON.stringify(f.output.target.locator) === JSON.stringify(file.locator) &&
                f.output.target.sessionId === file.sessionId &&
                f.output.target.fileId === file.fileId &&
                browserNotes
                  .references(key)
                  .some((r) => r.source.kind === 'output' && r.source.fileId === f.id),
            )
        : undefined;
    if (existing && comment !== undefined && context?.selection)
      return addReference(
        { kind: 'output', fileId: existing.id, selection: context.selection },
        comment,
      );
    const id = crypto.randomUUID();
    await bridge.request({
      method: 'input.files.fromOutput',
      generation: state!.generation,
      id,
      context,
      target: {
        storeId: file.storeId,
        sessionId: file.sessionId,
        fileId: file.fileId,
        locator: file.locator,
      },
    });
    if (
      current !== generation.current ||
      nonce !== viewIntent.current ||
      selected.current !== destination
    ) {
      await bridge
        .request({ method: 'input.files.release', generation: current, id })
        .catch(() => {});
      throw Error('output_scope_unavailable');
    }
    imageDrafts.addFiles(imageScope(storeId, destination), [
      {
        id,
        name: outputDraftLabel({
          name: file.name,
          ownerRunId: file.ownerRunId,
          context,
        }),
        uri: outputDraftUri({ id, target: file, context }),
        prepared: true,
        output: {
          id,
          name: file.name,
          ...(context ? { context } : {}),
          ownerRunId: file.ownerRunId,
          target: {
            storeId: file.storeId,
            sessionId: file.sessionId,
            fileId: file.fileId,
            locator: file.locator,
          },
        },
      },
    ]);
    if (comment !== undefined && context?.selection) {
      try {
        await addReference({ kind: 'output', fileId: id, selection: context.selection }, comment);
      } catch (error) {
        imageDrafts.removeIds([id]);
        throw error;
      }
      return;
    }
    void getFirstSubmissionFlow()
      .saveBrowserDraft(key, destination, {
        content: draftCache.current.get(key)?.content ?? draft,
        ...browserNotes.referenceFields(key),
        browserAnnotations: browserNotes.document(key),
        annotationImageOffset: imageDrafts.get(key).length,
        outputFiles: imageDrafts
          .files(key)
          .flatMap((entry) => (entry.output ? [entry.output] : [])),
      })
      .catch(() => {});
    if (showingLibrary && page === pageIntent.current && nonce === viewIntent.current)
      getNavigationActions().enterConversation(destination);
  }
  const referenceKey = selection ? imageScope(selection.storeId, selection.session.id) : undefined;
  const previewScopeAvailable =
    !!displayedSelection &&
    historyState.phase !== 'unavailable' &&
    !state?.backgroundUnavailable &&
    !state?.callerUnavailable &&
    !directory?.unavailable &&
    !(state?.selection?.permissionUnavailable && !state.selection.viewLoading);
  const refreshingPreview = previewScopeAvailable && !!displayedSelection.viewLoading;
  const outputFiles = useNativeOutputFiles({
    onEditReference: (id, anchor) => {
      if (referenceKey) browserNotes.editReference(referenceKey, id, anchor);
    },
    quotes: referenceKey ? browserNotes.visibleReferences(referenceKey) : [],
    quoteFiles: referenceKey
      ? imageDrafts.files(referenceKey).flatMap((f) => (f.output ? [f.output] : []))
      : [],
    bridge,
    generation: state?.generation ?? generation.current,
    storeId: selection?.storeId,
    sessionId: selection?.session.id,
    revision: state?.outputFilesRevision ?? state?.historyEpoch ?? 0,
    viewSelection: selection?.viewSelection ?? selection?.viewGeneration,
    historyEpoch: state?.historyEpoch ?? 0,
    pendingReading,
    localPreviewRefreshing: refreshingPreview,
    localPreviewAvailable: previewScopeAvailable,
    display: state?.outputFilesDisplay,
    openingOutputs: historyState.window?.openingOutputs,
    readBaselineOutputs: canReadSavedOutputs && !deferOpeningMetadata,
    referencesVisible: !!displayedSelection && environmentVisible && !settingsOpen,
    deferSourceRead: deferOpeningMetadata,
    available:
      !state?.backgroundUnavailable &&
      !(state?.selection?.permissionUnavailable && !state.selection.viewLoading),
    onError: showOperationMessage,
    turnLabel: (runId) => displayText('activity', 'sourceTurn', [runId.slice(0, 8)]),
    onRequestLocalEdit: async (file, request) => {
      if (
        !bridge ||
        !selection ||
        executionUnconfirmed ||
        writing.current ||
        worktreeExitRead.current ||
        historyState.phase !== 'complete' ||
        file.storeId !== selection.storeId ||
        file.sessionId !== selection.session.id
      )
        return {
          status: 'failed' as const,
          message: displayText('activity', 'chatNotReadyTryAgainLater'),
        };
      const current = state?.generation ?? generation.current;
      const nonce = viewIntent.current;
      const sessionId = selection.session.id;
      writing.current = true;
      setPending(true);
      setSending(true);
      try {
        if (request.draft) {
          try {
            const { draft: entry } = request;
            if (!file.source || !entry.context.selection) throw Error('local_preview_changed');
            const { lease: _, ...origin } = file.source;
            await addReference(
              {
                kind: 'local',
                origin,
                name: file.name,
                sourceHash: entry.context.sourceHash,
                selection: entry.context.selection,
                ...(entry.path ? { path: entry.path } : {}),
              },
              entry.prompt,
            );
            return { status: 'accepted' as const };
          } catch {
            return {
              status: 'failed' as const,
              message: displayText('activity', 'referenceInvalid'),
            };
          }
        }
        if (waitingForAskUserRef.current || waitingForPlanReviewRef.current)
          return {
            status: 'failed' as const,
            message: displayText('activity', 'chatNotReadyTryAgainLater'),
          };
        return await submitLocalOfficeRequest({
          plan: planMode,
          bridge,
          generation: current,
          selection,
          request,
          isCurrent: () =>
            current === generation.current &&
            nonce === viewIntent.current &&
            selected.current === sessionId,
          modelReady: nextModelReady,
          modelChoice:
            resolvedChoice?.identity === choiceIdentity ? resolvedChoice.choice : undefined,
        });
      } finally {
        writing.current = false;
        setPending(false);
        setSending(false);
        await refresh().catch(() => {});
      }
    },
    onRequestEdit: async (file, context, prompt, toDraft) => {
      if (
        !bridge ||
        !selection ||
        executionUnconfirmed ||
        writing.current ||
        worktreeExitRead.current ||
        historyState.phase !== 'complete'
      )
        return {
          status: 'failed' as const,
          message: displayText('activity', 'chatNotReadyTryAgainLater'),
        };
      const current = state?.generation ?? generation.current;
      const nonce = viewIntent.current;
      const page = pageIntent.current;
      const sessionId = selection.session.id;
      writing.current = true;
      setPending(true);
      setSending(true);
      try {
        if (toDraft) {
          try {
            await addOutput(file, context, prompt);
            return { status: 'accepted' as const };
          } catch {
            return {
              status: 'failed' as const,
              message: displayText('activity', 'referenceInvalid'),
            };
          }
        }
        if (waitingForAskUserRef.current || waitingForPlanReviewRef.current)
          return {
            status: 'failed' as const,
            message: displayText('activity', 'chatNotReadyTryAgainLater'),
          };
        const facts = showingLibrary
          ? await modelSnapshots.current.prepare(
              bridge,
              current,
              selection,
              undefined,
              String(settingsRevision),
            )
          : undefined;
        const modelChoice = facts
          ? resolveNativeModelChoice(
              facts.error ? undefined : facts.facts,
              selection,
              false,
              modelChoices.current.get(choiceKey) ?? {},
            ).choice
          : resolvedChoice?.identity === choiceIdentity
            ? resolvedChoice.choice
            : undefined;
        return await submitOfficeRequest({
          plan: planMode,
          bridge,
          generation: current,
          selection,
          file,
          context,
          prompt,
          isCurrent: () =>
            current === generation.current &&
            nonce === viewIntent.current &&
            page === pageIntent.current &&
            selected.current === sessionId,
          modelReady: facts ? !!modelChoice : nextModelReady,
          modelChoice,
        });
      } finally {
        writing.current = false;
        setPending(false);
        setSending(false);
        await refresh().catch(() => {});
      }
    },
    onEdit: addOutput,
  });
  const planSelection =
    !preparing &&
    !utilityView &&
    selection?.session.parentSessionId === null &&
    selection.session.deletedAt === null &&
    selected.current === selection.session.id &&
    !selection.workspaceUnavailable &&
    (!directory || directory.storeId === selection.storeId)
      ? selection
      : undefined;
  const planRun =
    planSelection &&
    activeExecutionRun?.sessionId === planSelection.session.id &&
    activeExecutionRun.originStoreId === planSelection.storeId
      ? activeExecutionRun
      : undefined;
  const planExecutions =
    planRun &&
    executionRecords?.filter(
      (entry) =>
        entry.runId === planRun.id &&
        entry.originStoreId === planRun.originStoreId &&
        entry.sessionId === planRun.sessionId &&
        entry.definitionId.startsWith('planning.') &&
        entry.definitionId !== 'planning.read',
    );
  const planHasReview =
    planRun &&
    planExecutions?.some(
      (entry) => entry.definitionId === 'planning.review' && entry.status === 'succeeded',
    );
  const finishedPlanRuns = useMemo(() => {
    if (!planSelection) return [];
    const reviewRuns = new Set(
      executionRecords
        ?.filter(
          (entry) =>
            entry.originStoreId === planSelection.storeId &&
            entry.sessionId === planSelection.session.id &&
            entry.definitionId === 'planning.review' &&
            entry.status === 'succeeded',
        )
        .map((entry) => entry.runId),
    );
    return (executionRuns ?? [])
      .filter(
        (run) =>
          !run.isActive &&
          run.sessionId === planSelection.session.id &&
          run.originStoreId === planSelection.storeId &&
          reviewRuns.has(run.id),
      )
      .sort((a, b) => (b.finishedAt ?? b.createdAt) - (a.finishedAt ?? a.createdAt))
      .map(({ id }) => id);
  }, [planSelection, executionRecords, executionRuns]);
  const planProgress = useNativePlanProgress({
    bridge,
    generation: state?.generation ?? generation.current,
    selection: planSelection,
    historyEpoch: state?.historyEpoch ?? 0,
    available:
      !!planSelection?.canReadExtensions &&
      !planSelection.viewLoading &&
      !planSelection.permissionUnavailable &&
      !selectionHandoff &&
      !executionUnconfirmed,
    unconfirmed:
      executionUnconfirmed ||
      !!directory?.unavailable ||
      !!(state?.selection?.permissionUnavailable && !state.selection.viewLoading),
    activeRun: planRun
      ? {
          id: planRun.id,
          revision: planHasReview
            ? JSON.stringify([
                planRun.status,
                planExecutions?.map(({ id, status, resultRevision }) => [
                  id,
                  status,
                  resultRevision,
                ]),
              ])
            : undefined,
        }
      : undefined,
    runs: executionRuns,
    finishedRunIds: finishedPlanRuns,
    waitingForReview: waitingForPlanReview,
  });
  // The recent page admits its own saved receipts before the older scan ends.
  const savedToolSelection =
    !preparing && !utilityView ? (savedHistorySelection ?? selection) : undefined;
  const readingParent = !preparationPage && !utilityView;
  const runMessages = useNativeRuns({
    executionRuns,
    windowRuns: historyState.window?.runs,
    bridge,
    generation: state?.generation ?? generation.current,
    selection: readingParent ? (savedHistorySelection ?? selection) : undefined,
    historyEpoch: state?.historyEpoch ?? 0,
    messages,
    observationRevision: selection?.viewGeneration ?? 0,
  });
  const historyTools = useHistoryToolDemand(
    JSON.stringify([
      state?.generation,
      savedToolSelection?.storeId,
      savedToolSelection?.session.id,
      // Disclosure demand survives a new read of this session. Tool facts and
      // control eligibility remain scoped to the current selection below.
      state?.historyEpoch,
    ]),
    {
      messages,
      runs: runMessages.runs,
      resolvingRuns: runMessages.loading,
      storeId: savedToolSelection?.storeId,
      sessionId: savedToolSelection?.session.id,
      window: historyState.window,
      executions: executionRecords,
      needsShellContext: !!state?.localFileReferences,
    },
  );
  const toolMessages = useNativeToolMessages({
    bridge,
    suspended: settingsOpen,
    generation: state?.generation ?? generation.current,
    selection: !preparing && !utilityView ? selection : undefined,
    savedSelection: savedToolSelection,
    historyEpoch: state?.historyEpoch ?? 0,
    messages: historyTools.messages,
    observationRevision: selection?.viewGeneration ?? 0,
    executions: executionRecords,
    finishedShellJobs: executionObservation?.finishedShellJobs,
    window: historyState.window,
  });
  const shellCommands = useMemo(
    () => nativeBackgroundShellCommands(toolMessages.entries),
    [toolMessages.entries],
  );
  const onPlanVisibility = planProgress.onEnvironmentVisibilityChange;
  const onEnvironmentVisibilityChange = useCallback(
    (visible: boolean) => {
      setEnvironmentVisible(visible);
      onPlanVisibility(visible);
    },
    [onPlanVisibility],
  );
  const environment = useNativeEnvironment({
    summaryVisible: environmentVisible && !settingsOpen,
    shellCommands: displayedSelection ? shellCommands : undefined,
    plan: planProgress.active && (
      <PlanExecutionProgress
        plan={planProgress.active.plan}
        stale={planProgress.active.stale}
        outcome={planProgress.active.outcome}
        open={planProgress.open}
        onOpenChange={planProgress.setOpen}
      />
    ),
    references: displayedSelection ? outputFiles.references : undefined,
    bridge,
    generation: state?.generation ?? generation.current,
    historyEpoch: state?.historyEpoch ?? 0,
    selection: displayedSelection ? state?.selection : undefined,
    childReading,
    childDisplay,
    childPaused: settingsOpen || (!childReading && selectionHandoff),
    preview: environmentPreview,
    // Main advances this counter across selections within one caller generation.
    revision: Math.max(
      state?.selectedEnvironmentRevision ?? state?.environmentRevision ?? 0,
      environmentNotice && environmentNotice.generation === state?.generation
        ? environmentNotice.revision
        : 0,
    ),
    holdDirectory: pauseParentHistoryMetadata || (!environmentVisible && deferOpeningMetadata),
    unavailable:
      state?.environmentReadUnavailable ??
      !!(
        state?.selection?.viewLoading ||
        state?.selection?.permissionUnavailable ||
        state?.backgroundUnavailable
      ),
    connectionInterrupted: !!state?.backgroundUnavailable,
    paused:
      selectionHandoff ||
      settingsOpen ||
      (!environmentVisible &&
        !!state?.selection?.canReadHistoryPreviews &&
        historyState.phase === 'loading' &&
        historyObservation === 'pending'),
    executionUnconfirmed,
    controlUnavailable: !!(
      executionUnconfirmed ||
      state?.callerUnavailable ||
      state?.selection?.viewLoading ||
      state?.selection?.permissionUnavailable
    ),
    submissions: state?.callerSubmissions,
    onChanged: async () => {
      await refresh().catch(() => {});
    },
    onOpenChild: openChildTab,
    onOpenShell: (executionId, title) => {
      setShellTabRequest({
        parent: childParent,
        requestId: ++executionTabSequence.current,
        executionId,
        title,
      });
    },
  });
  const visibleChildTab = activeChildTab?.parent === childParent ? activeChildTab : undefined;
  const firstChildReading = visibleChildTab
    ? environment.childForTab(visibleChildTab.sessionId, visibleChildTab.executionId)
    : undefined;
  const childHasFirstReading = !!(
    firstChildReading?.facts ||
    firstChildReading?.error ||
    environment.childObservationUnavailable
  );
  useEffect(() => {
    if (!pauseParentHistoryMetadata || !visibleChildTab || !childHasFirstReading) return;
    let current = true;
    void afterNativePresentation(window).then(() => {
      if (current) setChildHistoryPresented(visibleChildTab);
    });
    return () => {
      current = false;
    };
  }, [setChildHistoryPresented, pauseParentHistoryMetadata, visibleChildTab, childHasFirstReading]);
  const childReader = useRef(environment);
  childReader.current = environment;
  beginChildReading.current = environment.openChild;
  const childScope = environment.childScope;
  const childReadAvailable = environment.childReadAvailable;
  const childNavigationAvailable = environment.childNavigationAvailable;
  const childSessionId = visibleChildTab?.sessionId;
  const childExecutionId = visibleChildTab?.executionId;
  useEffect(() => {
    if (!childSessionId) return;
    return () =>
      childReader.current.closeChildIfOwned({
        scope: childScope,
        sessionId: childSessionId,
        executionId: childExecutionId,
      });
  }, [childScope, childSessionId, childExecutionId]);
  useEffect(() => {
    const reader = childReader.current;
    if (!childScope || !childSessionId || !childReadAvailable) return;
    const child = reader.child;
    if (
      child?.displayOnly ||
      child?.sessionId !== childSessionId ||
      child.executionId !== childExecutionId
    )
      reader.openChild(childSessionId, childExecutionId);
  }, [childScope, childReadAvailable, childSessionId, childExecutionId]);
  const displayMessages = useMemo(
    () =>
      desktopConversationMessages(
        firstSubmission?.worktree &&
          !firstSubmission.result?.worktree?.continuation &&
          worktreeWithdrawsInput(firstWorktreeStatus, firstSubmission.result?.code)
          ? messages.filter(
              (message) =>
                message.runId ||
                !savedNativeInput(
                  message,
                  firstSubmission.commandId,
                  {
                    storeId: firstSubmission.creation.expectedStoreId,
                    sessionId: firstSubmission.creation.sessionId,
                  },
                  selection,
                ),
            )
          : messages,
      ),
    [messages, firstSubmission, firstWorktreeStatus, selection],
  );
  const libraryPreview =
    showingLibrary && libraryOpen?.page === pageIntent.current ? libraryOpen : undefined;
  const libraryPreviewTarget = !libraryPreview
    ? undefined
    : libraryPreview.generation !== generation.current ||
        libraryPreview.file.storeId !== directory?.storeId ||
        directory.unavailable ||
        state?.backgroundUnavailable ||
        libraryPreview.phase === 'failed'
      ? 'unavailable'
      : libraryPreview.phase === 'selecting' ||
          state?.selection?.session.id !== libraryPreview.file.rootSessionId ||
          state.selection.viewLoading
        ? 'pending'
        : outputFiles.libraryFileTarget(libraryPreview.file);
  const selectedModelForCheckpoint =
    resolvedChoice?.identity === choiceIdentity && resolvedChoice.choice?.modelId
      ? { ...resolvedChoice.choice, modelId: resolvedChoice.choice.modelId }
      : undefined;
  const savedInputIds = useMemo(() => {
    const ids = new Set<string>();
    for (const message of displayMessages) {
      if (
        message.role !== 'user' ||
        message.originMessage ||
        message.sessionId !== selection?.session.id
      )
        continue;
      if (message.humanInput?.publicCommandId) ids.add(message.humanInput.publicCommandId);
      if (message.originCommandId) ids.add(message.originCommandId);
    }
    return ids;
  }, [displayMessages, selection?.session.id]);
  const inputQueue = useNativeInputQueue({
    onDeleteResult: showOperationMessage,
    bridge,
    generation: state?.generation ?? generation.current,
    selection,
    modelSelection: selectedModelForCheckpoint,
    afterMessageId: displayMessages.at(-1)?.id,
    callerSubmissions: state?.callerSubmissions,
    savedInputs: savedInputIds,
    steeringAvailable: !executionUnconfirmed && !state?.callerUnavailable,
    compressionActive,
    historyEpoch: state?.historyEpoch ?? 0,
    readOnly: pending,
    steeringReadOnly: pending && !sending,
    available:
      readingParent &&
      !waitingForPlanReview &&
      (!pending || sending) &&
      historyState.phase === 'complete' &&
      !selection?.viewLoading &&
      !selection?.permissionUnavailable &&
      !directory?.unavailable &&
      selected.current === selection?.session.id &&
      !selectionRead.current?.holdPresentation,
    onEditText: (text, references) => {
      if (
        !selection ||
        selected.current !== selection.session.id ||
        draftOwner.current !== imageScope(selection.storeId, selection.session.id) ||
        draftCache.current.get(imageScope(selection.storeId, selection.session.id))?.content
      )
        return false;
      const key = imageScope(selection.storeId, selection.session.id);
      if (browserNotes.blocked(key) || browserNotes.references(key).length) return false;
      if (references?.length) browserNotes.replaceReferences(key, references);
      getNavigationActions().changeDraft(text);
      setQueueFocusKey((value) => value + 1);
      return true;
    },
  });
  const readingPreviewSource = !!libraryPreview && libraryPreviewTarget !== 'unavailable';
  const observeParentHistory = !settingsOpen && (readingParent || readingPreviewSource);
  parentHistoryVisible.current = observeParentHistory;
  useLayoutEffect(() => {
    const reading = selectionRead.current;
    if (!observeParentHistory || state?.backgroundUnavailable) {
      history.current?.close();
      return;
    }
    if (reading?.holdPresentation) {
      // Recovery gates actions without canceling the same observation's scan.
      // A changed Store, Session, activation or history epoch still revokes it.
      if (
        !reading.preservedHistoryScope ||
        reading.preservedHistoryScope !== nativeHistoryScope(state)
      )
        history.current?.close();
      return;
    }
    if (state?.selection && selected.current === state.selection.session.id) {
      const notice = coveredHistoryNotice.current;
      coveredHistoryNotice.current = undefined;
      if (
        notice &&
        notice.generation === state.generation &&
        notice.storeId === state.selection.storeId &&
        notice.sessionId === selected.current &&
        notice.historyEpoch === (state.historyEpoch ?? 0) &&
        notice.viewSelection === (state.selection.viewSelection ?? state.selection.viewGeneration)
      )
        history.current?.advance(notice);
      history.current?.select(state.generation, state.selection, state.historyEpoch);
    }
  }, [history, coveredHistoryNotice, selected, selectionRead, observeParentHistory, state]);
  const fileTargets = useNativeFileTargets({
    bridge,
    suspended: settingsOpen || pauseParentHistoryMetadata,
    generation: state?.generation ?? generation.current,
    selection: readingParent ? selection : undefined,
    historyEpoch: state?.historyEpoch ?? 0,
    messages: historyTools.messages,
    includeRead: true,
    historyPending: historyState.phase !== 'complete' || !!selection?.viewLoading,
  });
  const submittedInteractionIds: string[] = [];
  const unconfirmedApprovalIds: string[] = [];
  for (const card of state?.selection?.interactions ?? []) {
    if (card.state !== 'pending') continue;
    if (isNativeReceiptManagedInteraction(card)) {
      if (approvalPresentation.received(card)) submittedInteractionIds.push(card.id);
      else if (isOrdinaryNativeApproval(card) && approvalPresentation.presentationPhase(card))
        unconfirmedApprovalIds.push(card.id);
    } else if (nativeApprovalSubmission(card, state)) submittedInteractionIds.push(card.id);
  }
  const submittedInteractionKey = JSON.stringify(submittedInteractionIds);
  const unconfirmedApprovalKey = JSON.stringify(unconfirmedApprovalIds);
  const liveTools = useMemo(
    () =>
      liveToolMessages(
        readingParent ? state?.selection : undefined,
        displayMessages,
        executionUnconfirmed,
        toolMessages.entries,
        new Set<string>(JSON.parse(submittedInteractionKey)),
        new Set<string>(JSON.parse(unconfirmedApprovalKey)),
        executionObservation?.executions,
      ),
    [
      readingParent,
      state?.selection,
      displayMessages,
      executionUnconfirmed,
      executionObservation?.executions,
      toolMessages.entries,
      submittedInteractionKey,
      unconfirmedApprovalKey,
    ],
  );
  return {
    setModelInputTarget,
    selection,
    readingParent,
    executionUnconfirmed,
    fileTargets,
    toolMessages,
    historyTools,
    runMessages,
    inputQueue,
    usagePresentationScope,
    setUsagePresentation,
    pauseParentHistoryMetadata,
    deferOpeningMetadata,
    displayedSelection,
    previewScopeAvailable,
    refreshingPreview,
    choiceIdentity,
    queueSendScope:
      selection &&
      scopedActiveRun &&
      activeInputRun?.id === scopedActiveRun.id &&
      !sessionUnavailable &&
      historyState.phase !== 'unavailable' &&
      nextModelReady &&
      !planMode
        ? JSON.stringify([
            choiceIdentity,
            choiceViewIntent,
            selection.session.contextSelectionId,
            scopedActiveRun.id,
            selectedModelForCheckpoint,
          ])
        : undefined,
    choiceKey,
    nextModelReady,
    executionObservation,
    pendingSession,
    environmentVisible,
    permissionFacts,
    readableHistoryWindow,
    permissionChanging,
    hasUnresolvedPermission,
    sessionUnavailable,
    permissionScope,
    sandboxGuard,
    composerPermission,
    scopedActiveRun,
    libraryPreview,
    preparedPermission,
    waitingForAskUserRef,
    waitingForPlanReviewRef,
    activeExecutionRun,
    manualCompressionNotice,
    displayMessages,
    manualCompressionSubmitting,
    planDocumentScope,
    lastPlanDocument,
    planMode,
    activeInputRun,
    waitingForAskUser,
    waitingForPlanReview,
    pendingPermissionChoice,
    compressionProgress,
    executionRecords,
    manualCompressionCommands,
    rejectedManualCompression,
    executionOwner,
    liveTools,
    savedToolSelection,
    environment,
    savedHistorySelection,
    planDocuments,
    attachmentReader,
    modelInputPort,
    modelInputTarget,
    selectedModelForCheckpoint,
    manualCompressionStarting,
    manualCompressionObserved,
    outputFiles,
    executionRuns,
    childNavigationAvailable,
    openChildTab,
    pendingReading,
    registerPlanDocument,
    childReadAvailable,
    compressionActive,
    selectionHandoff,
    browserRestoreScope,
    browserDraft,
    browserHandlers,
    freshBrowserRestore,
    verifiedBrowserRestore,
    childParent,
    childRootGeneration,
    childDisplay,
    childReading,
    onEnvironmentVisibilityChange,
    unfinishedJobs,
    unknownJobs,
    planScope,
    draftViewReady,
    sessionLoading,
    nextModelObserved,
    choiceViewIntent,
    libraryPreviewTarget,
  };
}
