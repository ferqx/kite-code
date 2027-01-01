import {
  joinPromptReferences,
  type OutputLibraryItem,
  outputLibraryFileKey,
  type PromptReferenceCache,
  type PromptReferenceSearchResult,
  splitPromptReferences,
} from '@kite-ai/ui/desktop';
import { displayText } from '@kite-ai/ui/desktop/messages';
import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react';
import type {
  NativeCallerMetadata,
  NativeDraft,
  NativeRequest,
  NativeResult,
  NativeSessionSubmission,
} from '../native-bridge';
import type { DirectorySessionDialog } from '../native-directory-session-dialog';
import { useNativeSessionPermissionChoice } from '../native-full-permission-confirmation';
import { nativeInputErrorText } from '../native-input';
import { nativeInputFileIntent } from '../native-input-file-intent';
import { confirmSlideLeave } from '../native-office-frame';
import { rememberPlanMode } from '../native-plan-mode';
import { isProjectlessWorkspace, projectlessDraftWorkspace } from '../native-projectless';
import { nativeReadDeadline } from '../native-read-deadline';
import type {
  NativeSessionSectionChange,
  NativeSessionSidebarChange,
} from '../native-session-sidebar-bridge';
import { isNativeWorktreeExitCommand } from '../native-worktree-navigation';
import { findWorktreePreparation } from '../native-worktree-preparation';
import { isCommittedPlainDraftClear } from '../note-draft-revision';
import type { createPageOptions } from './create-page-options';
import {
  type DirectorySessionTarget,
  directorySessionError,
  firstConversationPublished,
  hasGitContext,
  imageScope,
  type PermissionMode,
  type SidebarDirectoryTarget,
} from './shared';
import type { useDesktopState } from './use-desktop-state';
import type { useDesktopWorkspace } from './use-desktop-workspace';
import type { useFirstSubmission } from './use-first-submission';
import type { useMessagePresentation } from './use-message-presentation';
import type { useSessionSelection } from './use-session-selection';
import type { useTranscript } from './use-transcript';

export function useDesktopNavigation(
  desktopState: ReturnType<typeof useDesktopState>,
  sessionSelection: ReturnType<typeof useSessionSelection>,
  workspaceView: ReturnType<typeof useDesktopWorkspace>,
  getFirstSubmissionFlow: () => Pick<
    ReturnType<typeof useFirstSubmission>,
    'scheduleNoteSave' | 'persistPreparationDraft' | 'persistNoteDraft'
  >,
  getTranscriptView: () => Pick<ReturnType<typeof useTranscript>, 'scheduledTaskProps'>,
  getMessagePresentation: () => Pick<
    ReturnType<typeof useMessagePresentation>,
    'pageHistory' | 'showMessageForkResult'
  >,
  getPageOptions: () => Pick<ReturnType<typeof createPageOptions>, 'settingsSnapshot'>,
) {
  const {
    writing,
    state,
    historyState,
    setPending,
    showOperationMessage,
    showInputError,
    setSending,
    bridge,
    setFirstSubmission,
    historyObservation,
    selected,
    confirmFullPermission,
    settingsOpen,
    viewIntent,
    pending,
    permissionWriting,
    generation,
    setPermissionChoice,
    newTextScope,
    draftOwner,
    submittedWorktreeDrafts,
    submittedDrafts,
    clearedInputDrafts,
    firstRef,
    parkedFirstSubmissions,
    noteDraftStates,
    draftCache,
    dirtyDrafts,
    draftFeedback,
    preparationBaselines,
    composerSnapshots,
    setDraft,
    newDraftOwner,
    setNewDraft,
    browserNotesRef,
    draftRevision,
    consumedDraft,
    readLifecycle,
    settingsRevision,
    directory,
    preparing,
    projectless,
    newWorkspace,
    newDraft,
    draft,
    primaryUtility,
    editorDraft,
    editorListeners,
    planModes,
    planModeChanged,
    loadedPlanModes,
    preparationReadsReady,
    newDraftReady,
    preparationDraftStore,
    newDraftRevision,
    firstOpenPage,
    pageIntent,
    contextIntent,
    setWorkspaceChoice,
    setNewBranch,
    setTargetBranch,
    setNewWorktree,
    setTargetWorktreeBranch,
    setContextBusy,
    boundWorktreeDraft,
    pluginTrial,
    requestPluginTrial,
    utilityView,
    setPrimaryUtility,
    setNewDraftReadAttempt,
    setNewChoice,
    setNewModelReady,
    setNewModelRevision,
    rememberDraft,
    setToolsOpen,
    setPreparing,
    newPermission,
    setNewPermission,
    setReopenWorktree,
    projectlessCreation,
    firstInputAwaitingApplication,
    imageDrafts,
    setPreparedModels,
    setScheduledDetail,
    searchStore,
    selectionRead,
    setLibraryOpen,
    pluginNavigation,
    pluginBackLink,
    setSettingsOpen,
    frame,
    searchAvailable,
    history,
    removingWorkspace,
    setRemovingWorkspace,
    sessionDialogTarget,
    directoryObservation,
    sidebarFlights,
    setSidebarPending,
    sectionFlight,
    setSectionPending,
    setSessionSection,
    sessionMutationFlight,
    pendingSessionMutationIds,
    setSessionMutationPending,
    sessionDialogFeedback,
    setSessionDialog,
    sessionDialogTrigger,
    directoryRemovalFeedback,
    sessionDialog,
    firstSubmission,
  } = desktopState;
  const { report, refresh, isCurrentRead, readDirectory, select, acceptDirectory } =
    sessionSelection;
  const {
    selection,
    permissionFacts,
    readableHistoryWindow,
    permissionChanging,
    hasUnresolvedPermission,
    sessionUnavailable,
    permissionScope,
    displayedSelection,
    composerPermission,
    scopedActiveRun,
    executionUnconfirmed,
    libraryPreview,
    readingParent,
  } = workspaceView;

  // A utility page suspends the preparation it actually departed from. A
  // retained first-send receipt alone is not authority to resume that editor.
  const suspendedFirstOwner = useRef<
    | {
        generation: number;
        storeId: string;
        context: number;
        commandId: string;
        sessionId: string;
      }
    | undefined
  >(undefined);
  function departForUtility() {
    if (!utilityView) {
      const original = firstRef.current;
      suspendedFirstOwner.current =
        preparing &&
        original &&
        firstOpenPage.current === pageIntent.current &&
        original.creation.expectedStoreId === directory?.storeId
          ? {
              generation: generation.current,
              storeId: original.creation.expectedStoreId,
              context: contextIntent.current,
              commandId: original.commandId,
              sessionId: original.creation.sessionId,
            }
          : undefined;
    }
    pageIntent.current++;
  }

  async function write(
    action: () => Promise<unknown>,
    requiresHistory = true,
    business: boolean | string = false,
  ) {
    if (
      writing.current ||
      (requiresHistory && state?.selection && historyState.phase !== 'complete')
    )
      return;
    writing.current = true;
    setPending(true);
    try {
      await report(action, true, business);
    } finally {
      writing.current = false;
      setPending(false);
      await refresh().catch(() => {});
    }
  }
  async function writeInput(action: () => Promise<unknown>, requiresHistory = true) {
    await write(async () => {
      showOperationMessage();
      showInputError();
      setSending(true);
      try {
        await action();
      } catch (error) {
        const code = (error as { code?: string })?.code ?? (error as Error)?.message;
        if (code !== 'native_selection_changed')
          showInputError(nativeInputErrorText('failed', code));
      } finally {
        setSending(false);
      }
    }, requiresHistory);
  }
  async function setPermissionMode(mode: PermissionMode, makeDefault: boolean) {
    if (!bridge || !selection || !permissionFacts || !state)
      throw Error('permission_facts_unavailable');
    const sessionId = selection.session.id;
    const receipt = await bridge.request({
      method: 'permission.mode',
      generation: state.generation,
      observationId: permissionFacts.observationId,
      mode,
      makeDefault,
    });
    if (
      !receipt ||
      !('kind' in receipt) ||
      receipt.kind !== 'permission.mode' ||
      !('state' in receipt)
    )
      throw Error('permission_outcome_unknown');
    if (receipt.state === 'applied')
      setFirstSubmission((previous) =>
        previous?.creation.sessionId === sessionId
          ? { ...previous, permissionMode: mode }
          : previous,
      );
    return receipt;
  }
  // A background refresh can temporarily withdraw the writable observation.
  // The selector can capture a choice once the original history is readable.
  const permissionHistoryReady =
    historyState.phase === 'complete' ||
    (historyState.phase === 'loading' &&
      (historyObservation === 'baseline' || readableHistoryWindow));
  const permissionReadReady =
    permissionHistoryReady &&
    state?.selection?.session.id === selected.current &&
    !state?.selection?.viewLoading;
  const permissionSwitchReady =
    !!selection &&
    permissionReadReady &&
    !permissionChanging &&
    !hasUnresolvedPermission &&
    !sessionUnavailable;
  const permissionRequest = useNativeSessionPermissionChoice({
    confirm: confirmFullPermission,
    scope:
      permissionScope &&
      displayedSelection &&
      displayedSelection.session.id === selected.current &&
      !displayedSelection.session.parentSessionId &&
      displayedSelection.session.deletedAt === null &&
      !settingsOpen
        ? JSON.stringify([permissionScope, viewIntent.current])
        : undefined,
    revision: permissionFacts
      ? JSON.stringify([
          permissionFacts.mode.scopeSessionId,
          permissionFacts.mode.mode,
          permissionFacts.mode.revision,
          permissionFacts.mode.defaultRevision,
          selection?.permissions?.trust.revision,
        ])
      : undefined,
    eligible: permissionHistoryReady && !pending && !permissionChanging && !hasUnresolvedPermission,
    ready:
      permissionSwitchReady &&
      !pending &&
      !writing.current &&
      !!permissionScope &&
      !permissionWriting.current.has(permissionScope),
    unavailable:
      !!sessionUnavailable ||
      (!selection?.viewLoading && !permissionFacts) ||
      hasUnresolvedPermission ||
      historyState.phase === 'unavailable',
    apply: (mode) => void switchPermissionMode(mode),
    onError: (reason) =>
      showOperationMessage(
        reason === 'dialog'
          ? displayText('activity', 'permissionConfirmationIncompleteTryAgain')
          : displayText('activity', 'permissionsChangedSelectAgainUsingTheLatest'),
      ),
  });
  async function switchPermissionMode(mode: PermissionMode) {
    if (
      !permissionScope ||
      !permissionFacts ||
      !selection ||
      !permissionSwitchReady ||
      writing.current ||
      permissionWriting.current.has(permissionScope) ||
      selected.current !== selection.session.id ||
      mode === composerPermission
    )
      return;
    const choice = { scope: permissionScope, mode };
    const nonce = viewIntent.current;
    const ownsChoice = () =>
      nonce === viewIntent.current &&
      selection.session.id === selected.current &&
      state?.generation === generation.current;
    permissionWriting.current.add(permissionScope);
    setPermissionChoice(choice);
    showOperationMessage();
    try {
      const result = await setPermissionMode(mode, false);
      if (result.state === 'applied') {
        setPermissionChoice((current) =>
          current === choice ? { ...choice, revision: result.receipt.revision } : current,
        );
        if (ownsChoice()) await refresh().catch(() => {});
        return;
      }
      throw Error(
        result.state === 'failed'
          ? (result.receipt.code ?? 'permission_change_failed')
          : 'permission_outcome_unknown',
      );
    } catch (error) {
      setPermissionChoice((current) => (current === choice ? undefined : current));
      if (!ownsChoice()) return;
      const code = (error as Error)?.message;
      showOperationMessage(
        [
          'permission_outcome_unknown',
          'network_outcome_unknown',
          'mutation_outcome_unknown',
          'mutation_incomplete',
          'connection_superseded',
          'permission_scope_mismatch',
        ].includes(code)
          ? displayText('activity', 'permissionChangeUnconfirmed')
          : code === 'host_control_conflict'
            ? displayText('activity', 'permissionsUpdatedElsewhereCheckTheLatestMode')
            : displayText('activity', 'couldNotChangePermissionsTryAgain'),
      );
      // Read Main's failure if the normal notification has not arrived yet.
      await refresh().catch(() => {});
    } finally {
      permissionWriting.current.delete(permissionScope);
    }
  }
  async function stopCurrentRun() {
    if (!bridge || !selection || !state || !scopedActiveRun?.isActive || executionUnconfirmed)
      throw Error('native_run_unavailable');
    const commandId = crypto.randomUUID();
    await bridge.request({
      method: 'caller.prepare',
      generation: state.generation,
      sessionId: selection.session.id,
      intent: {
        kind: 'command.cancel',
        expectedStoreId: selection.storeId,
        commandId,
        targetCommandId: scopedActiveRun.originCommandId,
      },
    });
    const result = (await bridge.request({
      method: 'caller.submit',
      generation: state.generation,
      commandId,
    })) as NativeCallerMetadata;
    if (result?.phase === 'unknown')
      showOperationMessage(
        displayText('activity', 'stopUnconfirmedCheckOriginalRequestWithoutResubmitting', [
          commandId,
        ]),
      );
    if (result?.phase === 'rejected')
      showOperationMessage(displayText('activity', 'stopNotSubmittedStateOrPermissionsChanged'));
  }
  function trimSavedDrafts(target: string) {
    const pinned = new Set([
      target,
      newTextScope,
      draftOwner.current,
      ...submittedWorktreeDrafts.current.keys(),
    ]);
    for (const rows of [submittedDrafts.current, clearedInputDrafts.current])
      for (const row of rows.values()) pinned.add(imageScope(row.storeId, row.sessionId));
    const first = firstRef.current?.creation;
    if (first) pinned.add(imageScope(first.expectedStoreId, first.sessionId));
    let count = 0,
      bytes = 0;
    for (const [key, owner] of [...noteDraftStates.current].reverse()) {
      const draft = draftCache.current.get(key);
      if (
        pinned.has(key) ||
        dirtyDrafts.current.has(key) ||
        owner.uncertain ||
        owner.consumedCommand ||
        owner.restoredPlain?.reading ||
        draftFeedback.failures.has(key) ||
        owner.savedContent === undefined ||
        (draft && draft.content !== owner.savedContent)
      )
        continue;
      const cost = 2 * (key.length + owner.savedContent.length + (owner.signature?.length ?? 0));
      if (count < 8 && bytes + cost <= 4 * 1024 * 1024) {
        count++;
        bytes += cost;
      } else {
        draftCache.current.delete(key);
        noteDraftStates.current.delete(key);
        browserNotesRef.current.forgetReferences(key);
        preparationBaselines.current.delete(key);
        composerSnapshots.current.delete(key);
      }
    }
  }

  function isSubmittedWorktreeDraft(key: string) {
    const submitted = submittedWorktreeDrafts.current.get(key);
    return !!submitted && draftCache.current.get(key) === submitted.draft;
  }
  function rememberRestoredWorktreeDraft(key: string, saved: NativeDraft) {
    const first = firstRef.current;
    const identity = first?.worktreeDraftIdentity;
    if (
      !first ||
      first.result?.phase !== 'sending' ||
      !identity ||
      identity.id !== saved.id ||
      identity.revision !== saved.revision ||
      first.creation.expectedStoreId !== saved.storeId ||
      first.creation.sessionId !== saved.rootSessionId ||
      first.creation.workspaceId !== saved.workspaceId ||
      dirtyDrafts.current.has(key) ||
      submittedWorktreeDrafts.current.has(key)
    )
      return;
    const draft = draftCache.current.get(key) ?? { content: saved.content };
    if (draft.content !== saved.content) return;
    draftCache.current.set(key, draft);
    submittedWorktreeDrafts.current.set(key, { ...identity, draft, commandId: first.commandId });
  }
  function settleWorktreeDraft(
    key: string,
    sessionId: string,
    commandId: string,
    accepted: boolean,
  ) {
    const submitted = submittedWorktreeDrafts.current.get(key);
    if (submitted?.commandId !== commandId) return;
    submittedWorktreeDrafts.current.delete(key);
    if (!accepted) return;
    submitted.accepted = true;
    const owner = noteDraftStates.current.get(key);
    if (owner?.id === submitted.id && owner.revision === submitted.revision) {
      owner.consumedCommand = commandId;
      owner.signature = undefined;
    }
    if (draftCache.current.get(key) !== submitted.draft) return;
    draftCache.current.set(key, { content: '' });
    dirtyDrafts.current.delete(key);
    if (selected.current === sessionId) {
      if (draftOwner.current === key) setDraft('');
      if (newDraftOwner.current === key) setNewDraft('');
    }
  }
  function consumeInputDraft(commandId: string, storeId: string, sessionId: string) {
    const submitted = submittedDrafts.current.get(commandId);
    if (!submitted || submitted.storeId !== storeId || submitted.sessionId !== sessionId) return;
    submittedDrafts.current.delete(commandId);
    const key = imageScope(storeId, sessionId);
    browserNotesRef.current.settle(commandId, 'accepted', key);
    const savedState = noteDraftStates.current.get(key);
    if (savedState?.signature) {
      savedState.consumedCommand = commandId;
      savedState.signature = undefined;
    }
    if (draftCache.current.get(key) !== submitted.draft) return;
    const empty = { content: '' };
    draftCache.current.set(key, empty);
    dirtyDrafts.current.delete(key);
    clearedInputDrafts.current.set(commandId, { ...submitted, empty });
    if (clearedInputDrafts.current.size > 256)
      clearedInputDrafts.current.delete(clearedInputDrafts.current.keys().next().value!);
    if (draftOwner.current === key && selected.current === sessionId) setDraft('');
  }
  function rememberConsumedDraft(
    commandId: string,
    scope: NativeCallerMetadata['scope'],
    proof: NativeCallerMetadata['draft'],
  ) {
    if (
      !proof ||
      proof.revision !== String(draftRevision.current) ||
      draftOwner.current !== imageScope(scope.storeId, scope.sessionId) ||
      selected.current !== scope.sessionId
    )
      return;
    // A receipt proves the submitted version, not that storage actually consumed it.
    // Reconcile lazily on Save without changing newer editor content or Plan state.
    consumedDraft.current = {
      ...scope,
      commandId,
      generation: generation.current,
      view: viewIntent.current,
      proof,
    };
  }
  function reconcileRestoredPlainDraft(caller: NativeCallerMetadata) {
    if (!caller.withdrawn && !['accepted', 'applied'].includes(caller.phase)) return;
    const { storeId, workspaceId, sessionId } = caller.scope;
    const key = imageScope(storeId, sessionId);
    const owner = noteDraftStates.current.get(key);
    const restored = owner?.restoredPlain;
    const revision = owner?.revision;
    const current = generation.current;
    const epoch = readLifecycle.current.epoch;
    const nonce = viewIntent.current;
    const isCurrent = () =>
      isCurrentRead(current, epoch, nonce) &&
      selected.current === sessionId &&
      draftOwner.current === key &&
      noteDraftStates.current.get(key) === owner &&
      draftCache.current.get(key) === restored?.snapshot &&
      owner?.revision === revision;
    if (
      !bridge ||
      !owner ||
      !restored ||
      restored.reading ||
      !isCurrent() ||
      owner.workspaceId !== workspaceId ||
      caller.draft?.id !== owner.id ||
      caller.draft.revision !== String(revision)
    )
      return;
    restored.reading = true;
    void nativeReadDeadline(
      bridge.request({ method: 'draft.read', generation: current, sessionId }),
    )
      .then((saved) => {
        if (!isCurrent()) return;
        owner.restoredPlain = undefined;
        if (
          !saved ||
          !('revision' in saved) ||
          !('content' in saved) ||
          saved.id !== owner.id ||
          saved.storeId !== storeId ||
          saved.workspaceId !== workspaceId ||
          saved.rootSessionId !== sessionId ||
          !isCommittedPlainDraftClear(saved, owner.revision, caller.request.commandId)
        )
          return;
        owner.revision = saved.revision;
        owner.consumedCommand = undefined;
        owner.signature = JSON.stringify({
          content: '',
          browserAnnotations: [],
          annotationImageOffset: saved.annotationImageOffset ?? 0,
          outputFiles: [],
        });
        draftRevision.current = saved.revision;
        draftCache.current.set(key, { content: '' });
        setDraft('');
      })
      .catch(() => {
        // Keep the original draft if its committed clear cannot be read back.
      })
      .finally(() => {
        restored.reading = false;
      });
  }
  const promptReferenceCache = useRef<PromptReferenceCache>(new Map());
  const [referenceFocusRevision, setReferenceFocusRevision] = useState(0);
  // Focus invalidates file suggestions. Project registration and selection
  // are observed separately and must not be reloaded for a focus change.
  useEffect(() => {
    const invalidate = () => {
      setReferenceFocusRevision((value) => value + 1);
    };
    window.addEventListener('focus', invalidate);
    return () => window.removeEventListener('focus', invalidate);
  }, []);
  const referenceRevision = [
    state?.promptReferenceRevision,
    settingsRevision,
    referenceFocusRevision,
  ];
  async function searchPromptReferences(
    workspaceId: string | undefined,
    sessionId: string,
    query: string,
  ): Promise<PromptReferenceSearchResult> {
    if (!bridge || !directory || !state || query.length > 192)
      return { entries: [], cacheable: false };
    const value = await bridge.request({
      method: 'input.references.search',
      generation: state.generation,
      expectedStoreId: directory.storeId,
      ...(workspaceId ? { workspaceId } : {}),
      sessionId,
      query,
    });
    return value &&
      'kind' in value &&
      value.kind === 'input.references.search' &&
      'entries' in value
      ? value
      : { entries: [], cacheable: false };
  }
  const promptReferenceStoreId = directory?.storeId;
  const promptReferenceGeneration = state?.generation;
  const unavailablePromptReferences = useCallback(
    async (workspaceId: string | undefined, sessionId: string, ids: readonly string[]) => {
      if (!ids.length) return [];
      if (!bridge || !promptReferenceStoreId || !promptReferenceGeneration)
        throw Error('prompt_references_unavailable');
      try {
        const value = await bridge.request({
          method: 'input.references.resolve',
          generation: promptReferenceGeneration,
          expectedStoreId: promptReferenceStoreId,
          workspaceId,
          sessionId,
          ids,
        });
        if (
          value &&
          'kind' in value &&
          value.kind === 'input.references.resolve' &&
          'unavailableIds' in value
        )
          return value.unavailableIds;
      } catch (cause) {
        if ((cause as { code?: string })?.code === 'native_selection_changed') throw cause;
      }
      throw Error('prompt_references_unavailable');
    },
    [bridge, promptReferenceStoreId, promptReferenceGeneration],
  );
  function draftReferenceKeys(content: string) {
    return [
      ...new Set(splitPromptReferences(content).references.map((ref) => `${ref.kind}:${ref.id}`)),
    ];
  }
  async function validateDraftReferences(
    content: string,
    workspaceId: string | undefined,
    sessionId: string,
  ) {
    const ids = draftReferenceKeys(content);
    if (!ids.length) return content;
    const unavailable = await unavailablePromptReferences(workspaceId, sessionId, ids);
    if (!unavailable.length) return content;
    const { text, references } = splitPromptReferences(content);
    // Draft references identify capabilities without recording their positions in the body.
    const available = references.filter((ref) => !unavailable.includes(`${ref.kind}:${ref.id}`));
    return joinPromptReferences(text, available);
  }
  const referenceDraftWorkspace = preparing
    ? projectless
      ? undefined
      : newWorkspace
    : selection?.session.workspaceId;
  const referenceDraftSession = preparing ? 'new-conversation' : selection?.session.id;
  const referenceDraftKeys = JSON.stringify(draftReferenceKeys(preparing ? newDraft : draft));
  const referenceDraftScope = JSON.stringify([
    promptReferenceStoreId,
    promptReferenceGeneration,
    referenceDraftWorkspace,
    referenceDraftSession,
    referenceDraftKeys,
  ]);
  const [draftReferenceObservation, setDraftSkillObservation] = useState<{
    scope: string;
    unavailable: readonly string[];
  }>();
  useEffect(() => {
    const ids: string[] = JSON.parse(referenceDraftKeys);
    if (
      !ids.length ||
      !referenceDraftWorkspace ||
      !referenceDraftSession ||
      settingsOpen ||
      primaryUtility !== undefined
    )
      return;
    let active = true;
    let request = 0;
    const check = () => {
      const nonce = ++request;
      void unavailablePromptReferences(referenceDraftWorkspace, referenceDraftSession, ids)
        .then((unavailable) => {
          if (active && nonce === request)
            setDraftSkillObservation({ scope: referenceDraftScope, unavailable });
        })
        .catch(() => {});
    };
    check();
    window.addEventListener('focus', check);
    return () => {
      active = false;
      window.removeEventListener('focus', check);
    };
  }, [
    referenceDraftKeys,
    referenceDraftScope,
    referenceDraftWorkspace,
    referenceDraftSession,
    settingsOpen,
    primaryUtility,
    unavailablePromptReferences,
  ]);
  const unavailableDraftReferences =
    draftReferenceObservation?.scope === referenceDraftScope
      ? draftReferenceObservation.unavailable
      : undefined;

  function changeDraft(content: string) {
    if (!selection || selected.current !== selection.session.id) return;
    const key = imageScope(selection.storeId, selection.session.id);
    if (draftOwner.current !== key) return;
    // Publish edits synchronously so late saved reads cannot replace them.
    const previous = draftCache.current.get(key)?.content ?? draft;
    draftCache.current.set(key, { content });
    dirtyDrafts.current.add(key);
    // The editor consumes plain text directly. Changes to host-owned reference admission or
    // the worktree action still publish a new session frame immediately.
    if (
      JSON.stringify(draftReferenceKeys(previous)) !==
        JSON.stringify(draftReferenceKeys(content)) ||
      isNativeWorktreeExitCommand(previous) !== isNativeWorktreeExitCommand(content)
    ) {
      setDraft(content);
      return;
    }
    editorDraft.current = { scope: key, content };
    for (const listener of editorListeners.current) listener();
    getFirstSubmissionFlow().scheduleNoteSave();
  }
  function changePlanMode(scope: string, active: boolean) {
    if (active === planModes.current.has(scope)) return;
    if (active) planModes.current.set(scope, Symbol());
    else planModes.current.delete(scope);
    planModeChanged((revision) => revision + 1);
  }
  function changeSessionPlanMode(storeId: string, sessionId: string, active: boolean) {
    const key = imageScope(storeId, sessionId);
    if (loadedPlanModes.current.has(key) && active === planModes.current.has(key)) return;
    if (!loadedPlanModes.current.has(key)) {
      loadedPlanModes.current.add(key);
      planModeChanged((revision) => revision + 1);
    }
    changePlanMode(key, active);
    void rememberPlanMode(storeId, sessionId, active).catch(() => {
      if (planModes.current.has(key) === active)
        showOperationMessage(displayText('activity', 'cannotSavePlanModeForThisChat'));
    });
  }
  function changeNewDraft(content: string) {
    if (
      !preparationReadsReady ||
      newDraftOwner.current !== newTextScope ||
      newDraftReady !== newTextScope
    )
      return;
    preparationDraftStore.current.set(newTextScope, { content });
    dirtyDrafts.current.add(newTextScope);
    newDraftRevision.current++;
    setNewDraft(content);
    const original = firstRef.current;
    if (
      preparing &&
      original &&
      firstOpenPage.current === pageIntent.current &&
      original.creation.expectedStoreId === directory?.storeId &&
      (!original.result ||
        original.result.phase === 'sending' ||
        original.result.phase === 'unknown' ||
        original.result.phase === 'accepted')
    )
      // Edits belong to the first Session until its selection takes over,
      // even when creation and input receipts arrive before the target reads.
      draftCache.current.set(
        imageScope(original.creation.expectedStoreId, original.creation.sessionId),
        { content },
      );
  }
  function parkUnresolvedFirst(storeId: string, workspaceId: string) {
    const original = firstRef.current;
    const scope = JSON.stringify([storeId, 'new-conversation', workspaceId]);
    if (
      !original ||
      original.worktree ||
      original.result?.phase !== 'unknown' ||
      original.creation.expectedStoreId !== storeId ||
      original.imageScope === scope
    )
      return;
    parkedFirstSubmissions.current.set(original.commandId, {
      generation: generation.current,
      page: firstOpenPage.current,
      original,
    });
    firstRef.current = undefined;
    firstOpenPage.current = undefined;
    setFirstSubmission(undefined);
  }
  const parkUnresolvedFirstHere = useEffectEvent(() => {
    if (preparing && directory?.storeId && newWorkspace)
      parkUnresolvedFirst(directory.storeId, newWorkspace);
  });
  // A request can become unknown after the user already picked a different workspace.
  useEffect(() => {
    if (preparing && firstSubmission?.result?.phase === 'unknown' && newWorkspace)
      parkUnresolvedFirstHere();
  }, [preparing, firstSubmission?.result?.phase, newWorkspace]);
  function chooseProjectless() {
    if (!directory?.canStartProjectless) return;
    if (!projectless)
      void getFirstSubmissionFlow()
        .persistPreparationDraft.current()
        .catch(() => {});
    parkUnresolvedFirst(directory.storeId, projectlessDraftWorkspace);
    contextIntent.current++;
    setWorkspaceChoice({ storeId: directory.storeId, id: projectlessDraftWorkspace });
    setNewBranch(undefined);
    setTargetBranch(undefined);
    setNewWorktree(false);
    setTargetWorktreeBranch(undefined);
    setContextBusy(false);
  }
  function selectPreparationWorkspace(workspaceId: string, storeId: string) {
    const nonce = ++contextIntent.current;
    if (workspaceId !== newWorkspace) {
      void getFirstSubmissionFlow()
        .persistPreparationDraft.current()
        .catch(() => {});
      const preparation = firstRef.current;
      if (
        !preparation?.worktree ||
        preparation.creation.workspaceId !== workspaceId ||
        preparation.creation.expectedStoreId !== storeId
      )
        setTargetWorktreeBranch(undefined);
    }
    parkUnresolvedFirst(storeId, workspaceId);
    setWorkspaceChoice({ id: workspaceId, storeId });
    setNewBranch((previous) =>
      previous?.storeId === storeId && previous.workspaceId === workspaceId ? previous : undefined,
    );
    setTargetBranch(undefined);
    setContextBusy(true);
    return nonce;
  }
  async function observePreparationBranch(
    workspaceId: string,
    storeId: string,
    current: number,
    nonce: number,
  ) {
    if (!bridge) return;
    try {
      const value = await bridge.request({
        method: 'conversation.branch',
        generation: current,
        workspaceId,
      });
      if (nonce !== contextIntent.current || generation.current !== current) return;
      if (
        !value ||
        !('kind' in value) ||
        value.kind !== 'conversation.branch' ||
        !('repository' in value) ||
        value.storeId !== storeId ||
        value.workspaceId !== workspaceId
      )
        throw Error('workspace_observation_unavailable');
      if (!hasGitContext(value) && !boundWorktreeDraft) {
        setNewWorktree(false);
        setTargetWorktreeBranch(undefined);
      }
      setNewBranch(value);
    } catch (cause) {
      if (nonce === contextIntent.current && generation.current === current)
        setNewBranch(undefined);
      throw cause;
    } finally {
      if (nonce === contextIntent.current) setContextBusy(false);
    }
  }
  async function chooseBranch(target: string) {
    const branch = desktopState.preparationBranch;
    if (!bridge || !branch || desktopState.contextBusy) return;
    showOperationMessage();
    if (target === branch.current) return;
    const nonce = ++contextIntent.current;
    const current = generation.current;
    const page = pageIntent.current;
    const relevant = () =>
      nonce === contextIntent.current &&
      current === generation.current &&
      page === pageIntent.current;
    setContextBusy('selection');
    try {
      const value = await bridge.request({
        method: 'conversation.switchBranch',
        target,
        expectedStoreId: branch.storeId,
        generation: current,
        workspaceId: branch.workspaceId,
      });
      if (!relevant()) return;
      if (
        !value ||
        !('kind' in value) ||
        value.kind !== 'conversation.branch' ||
        !('repository' in value) ||
        value.storeId !== branch.storeId ||
        value.workspaceId !== branch.workspaceId ||
        !value.repository
      )
        throw Error('workspace_observation_unavailable');
      setNewBranch(value);
      if (value.current === target) setTargetBranch(target);
      if (value.switchIssue) {
        const messages = {
          cleanup: 'branchCleanupIncomplete',
          busy: 'branchTasksBusy',
          changed: 'theProjectOrBranchChangedRefreshAndSelect',
          root: 'openTheGitRepositoryRootToSwitchBranches',
          missing: 'localBranchMissing',
          protected: 'branchProtected',
          failed: 'gitCouldNotSwitchBranchesAnotherWorkingFolder',
          unknown: 'branchSwitchUnconfirmed',
        } as const;
        showOperationMessage(displayText('native', messages[value.switchIssue]));
      }
    } catch {
      if (relevant()) showOperationMessage(displayText('native', 'branchSwitchUnconfirmed'));
    } finally {
      if (nonce === contextIntent.current) setContextBusy(false);
    }
  }
  async function chooseWorkspace(workspaceId: string, observedDirectory = directory) {
    if (!bridge || !observedDirectory?.workspaces.some((workspace) => workspace.id === workspaceId))
      return;
    const current = generation.current;
    const storeId = observedDirectory.storeId;
    const nonce = selectPreparationWorkspace(workspaceId, storeId);
    return observePreparationBranch(workspaceId, storeId, current, nonce);
  }
  function guardPluginNavigation(proceed: () => void) {
    if (primaryUtility === 'plugins' && pluginNavigation.current)
      pluginNavigation.current.guard(proceed);
    else proceed();
  }
  function prepareConversation(workspaceId?: string) {
    guardPluginNavigation(() => beginConversation(workspaceId));
  }
  function tryPluginExample(text: string) {
    if (!directory?.storeId || !state?.generation || !preparationReadsReady) return;
    guardPluginNavigation(() => {
      beginConversation(preparing ? undefined : getPageOptions().settingsSnapshot.workspaceId);
      pluginTrial.current = {
        page: pageIntent.current,
        storeId: directory.storeId,
        generation: state.generation,
        text,
      };
      requestPluginTrial((revision) => revision + 1);
    });
  }
  function beginConversation(workspaceId?: string) {
    const suspended = suspendedFirstOwner.current;
    suspendedFirstOwner.current = undefined;
    if (utilityView && preparing && workspaceId === undefined && !firstRef.current?.worktree) {
      pageIntent.current++;
      const original = firstRef.current;
      if (
        original &&
        suspended?.generation === generation.current &&
        suspended.storeId === directory?.storeId &&
        suspended.storeId === original.creation.expectedStoreId &&
        suspended.context === contextIntent.current &&
        suspended.commandId === original.commandId &&
        suspended.sessionId === original.creation.sessionId
      ) {
        firstOpenPage.current = pageIntent.current;
        const result = original.result;
        const creation = result?.creation;
        if (
          creation?.phase === 'created' &&
          result &&
          firstConversationPublished(result) &&
          creation.input.expectedStoreId === directory?.storeId
        )
          void report(() => select(creation.input.sessionId, false));
      }
      setPrimaryUtility(undefined);
      return;
    }
    if (preparing) {
      if (newDraftReady !== newTextScope && draftFeedback.failures.has(newTextScope))
        setNewDraftReadAttempt((attempt) => attempt + 1);
      void getFirstSubmissionFlow()
        .persistPreparationDraft.current()
        .catch(() => {});
    }
    setNewChoice({});
    setNewModelReady({ ready: false });
    setNewModelRevision((value) => value + 1);
    rememberDraft();
    void getFirstSubmissionFlow()
      .persistNoteDraft.current()
      .catch(() => {});
    pageIntent.current++;
    // The new preparation owns the composer before any older selection read settles.
    viewIntent.current++;
    setPrimaryUtility(undefined);
    setToolsOpen(false);
    setPreparing(true);
    if (newPermission === undefined && selection?.permissions)
      setNewPermission(selection.permissions.mode.mode);
    const previousWorktree = firstRef.current?.worktree && firstRef.current;
    setReopenWorktree(undefined);
    const target =
      workspaceId ??
      directory?.workspaces.find(({ id }) => !isProjectlessWorkspace(id))?.id ??
      (directory?.canStartProjectless ? projectlessDraftWorkspace : undefined);
    projectlessCreation.current = undefined;
    if (
      firstRef.current?.result?.phase !== 'unknown' &&
      !pending &&
      !firstInputAwaitingApplication &&
      !previousWorktree
    ) {
      firstRef.current = undefined;
      setFirstSubmission(undefined);
    }
    setNewWorktree(false);
    setTargetWorktreeBranch(undefined);
    if (target && preparationReadsReady && state?.pendingAttachmentDrafts) {
      const targetScope = JSON.stringify([directory?.storeId, 'new-conversation', target]);
      if (imageDrafts.restoreError(targetScope))
        void imageDrafts.restore(targetScope, 'new-conversation', target);
    }
    // Selection comes from the directory. The optional branch read only updates its picker.
    if (target === projectlessDraftWorkspace) chooseProjectless();
    else if (target) void chooseWorkspace(target).catch(() => {});
    else {
      contextIntent.current++;
      setWorkspaceChoice(undefined);
      setNewBranch(undefined);
      setTargetBranch(undefined);
      setContextBusy(false);
    }
  }
  function openScheduledTasks() {
    guardPluginNavigation(() => showScheduledTasks());
  }
  function changeScheduledDetail(taskId: string | undefined) {
    if (taskId === undefined) {
      const list = getMessagePresentation().pageHistory.destination(
        -1,
        (route) => route.kind === 'scheduled' && route.id === undefined,
      );
      if (list) getMessagePresentation().pageHistory.move(list.index);
    }
    showScheduledTasks(taskId);
  }
  function showScheduledTasks(taskId?: string) {
    departForUtility();
    setPreparedModels(undefined);
    setToolsOpen(false);
    setScheduledDetail(
      taskId !== undefined && searchStore ? { storeId: searchStore, taskId } : undefined,
    );
    setPrimaryUtility('scheduled');
  }
  function openPlugins() {
    if (primaryUtility === 'plugins') {
      pluginNavigation.current?.back();
      return;
    }
    departForUtility();
    setToolsOpen(false);
    setPrimaryUtility('plugins');
  }
  function openOutputLibrary() {
    if (primaryUtility === 'outputLibrary') return;
    guardPluginNavigation(() => {
      departForUtility();
      setToolsOpen(false);
      setPrimaryUtility('outputLibrary');
    });
  }
  function openLibraryFile(file: OutputLibraryItem, retry = false) {
    const alreadySelected =
      !retry &&
      !preparing &&
      selected.current === file.rootSessionId &&
      state?.selection?.session.id === file.rootSessionId &&
      state.selection.storeId === file.storeId &&
      !state.selection.viewLoading &&
      !state.selection.permissionUnavailable &&
      !selectionRead.current &&
      libraryPreview?.phase !== 'selecting';
    const open = {
      page: pageIntent.current,
      generation: generation.current,
      file,
      phase: alreadySelected ? ('selected' as const) : ('selecting' as const),
    };
    setLibraryOpen(open);
    if (alreadySelected) return;
    if (directory?.storeId !== file.storeId || directory.unavailable) {
      setLibraryOpen({ ...open, phase: 'failed' });
      return;
    }
    void select(file.rootSessionId, true, 'outputLibrary').then(
      () => setLibraryOpen((value) => (value === open ? { ...open, phase: 'selected' } : value)),
      () => setLibraryOpen((value) => (value === open ? { ...open, phase: 'failed' } : value)),
    );
  }
  function closeLibraryPreview() {
    const file = libraryPreview?.file;
    setLibraryOpen(undefined);
    if (!file) return;
    const key = outputLibraryFileKey(file);
    requestAnimationFrame(() => {
      const library = document.querySelector('.output-library');
      const scrollport = library?.querySelector('.output-library-scroll');
      if (!scrollport) return;
      const bounds = scrollport.getBoundingClientRect();
      const visible = Array.from(
        scrollport.querySelectorAll<HTMLButtonElement>('.output-library-file'),
      ).filter((button) => {
        const row = button.getBoundingClientRect();
        return row.bottom > bounds.top && row.top < bounds.bottom;
      });
      const focus =
        visible.find((button) => button.parentElement?.dataset.outputLibraryFile === key) ??
        visible[0] ??
        library?.querySelector<HTMLInputElement>('.output-library-search input');
      focus?.focus({ preventScroll: true });
    });
  }
  function openSettings() {
    setSettingsOpen(true);
  }
  function openConversation(sessionId: string) {
    guardPluginNavigation(() => enterConversation(sessionId));
  }
  function showConversationPage() {
    suspendedFirstOwner.current = undefined;
    pageIntent.current++;
    setPrimaryUtility(undefined);
    setPreparing(false);
  }
  function enterConversation(sessionId: string) {
    const sameTarget =
      selected.current === sessionId &&
      (!!selectionRead.current ||
        (selection?.storeId === directory?.storeId && selection?.session.id === sessionId));
    if (sameTarget && readingParent && !utilityView) {
      if (
        !selectionRead.current &&
        selection &&
        !selection.viewLoading &&
        !selection.permissionUnavailable
      )
        clearOpenedSidebarUnread(sessionId);
      return;
    }
    if (!confirmSlideLeave()) return;
    const currentWorktree =
      firstRef.current?.worktree &&
      firstRef.current.creation.sessionId === sessionId &&
      firstRef.current;
    const pendingWorktree =
      currentWorktree ||
      findWorktreePreparation(
        state,
        ({ creation }) =>
          creation.sessionId === sessionId && creation.expectedStoreId === directory?.storeId,
      );
    if (
      pendingWorktree?.worktree &&
      pendingWorktree.result &&
      !firstConversationPublished(pendingWorktree.result) &&
      pendingWorktree.creation.sessionId === sessionId &&
      pendingWorktree.creation.expectedStoreId === directory?.storeId
    ) {
      // The session can be read while the original worktree attempt still owns
      // cancellation and the draft used for a retry.
      void getFirstSubmissionFlow()
        .persistPreparationDraft.current()
        .catch(() => {});
      suspendedFirstOwner.current = undefined;
      pageIntent.current++;
      firstOpenPage.current = pageIntent.current;
      setReopenWorktree(pendingWorktree.result.commandId);
      setPrimaryUtility(undefined);
      setPreparing(true);
      setNewWorktree(true);
      void chooseWorkspace(pendingWorktree.creation.workspaceId).catch(() => {});
      setTargetWorktreeBranch(pendingWorktree.worktree.branch);
      return;
    }
    showConversationPage();
    if (!sameTarget || frame.preparation || utilityView)
      void report(async () => {
        const request = select(sessionId);
        const nonce = viewIntent.current;
        await request;
        if (nonce === viewIntent.current && selected.current === sessionId)
          clearOpenedSidebarUnread(sessionId);
      });
  }
  function pageHistoryAction(direction: -1 | 1) {
    if (
      !searchAvailable ||
      !directory ||
      state?.callerUnavailable ||
      state?.backgroundUnavailable ||
      settingsOpen ||
      readLifecycle.current.quitting
    )
      return;
    if (direction === -1 && primaryUtility === 'plugins' && pluginBackLink)
      return () => pluginNavigation.current?.back();
    const destination = getMessagePresentation().pageHistory.destination(direction, (route) => {
      if (route.kind === 'conversation')
        return directory.sessions.some(
          (row) => row.id === route.id && !row.deletedAt && !row.parentSessionId,
        );
      if (route.kind === 'new')
        return (
          !route.id ||
          (route.id === projectlessDraftWorkspace && !!directory.canStartProjectless) ||
          directory.workspaces.some((workspace) => workspace.id === route.id)
        );
      if (route.kind === 'scheduled' && route.id !== undefined)
        return getTranscriptView().scheduledTaskProps.tasks.some((task) => task.id === route.id);
      return true;
    });
    if (!destination) return;
    return () =>
      guardPluginNavigation(() => {
        const { index, route } = destination;
        getMessagePresentation().pageHistory.move(index);
        if (route.kind === 'conversation') enterConversation(route.id);
        else if (route.kind === 'new') beginConversation(route.id || undefined);
        else if (route.kind === 'plugins') openPlugins();
        else if (route.kind === 'outputLibrary') openOutputLibrary();
        else showScheduledTasks(route.id);
      });
  }
  async function acceptWorkspaceRemoval(value: NativeResult) {
    if (
      !value ||
      !('kind' in value) ||
      value.kind !== 'workspace.removal' ||
      !('phase' in value) ||
      !('storeId' in value) ||
      value.storeId !== directory?.storeId
    )
      return;
    if (value.phase === 'failed') {
      showOperationMessage(
        value.error === 'permission_denied'
          ? displayText('activity', 'youDoNotHavePermissionToRemove')
          : displayText('activity', 'localServiceRejectedRemoval'),
      );
      return;
    }
    if (value.phase === 'unknown') {
      directoryRemovalFeedback.report(displayText('activity', 'removalUnconfirmed'));
      return;
    }
    if (value.phase !== 'applied') return;
    directoryRemovalFeedback.report(displayText('activity', 'projectRemoved'));
    history.current?.evictStore(value.storeId);
    if (
      selection?.session.workspaceId === value.workspaceId ||
      newWorkspace === value.workspaceId
    ) {
      pageIntent.current++;
      viewIntent.current++;
      contextIntent.current++;
      selected.current = undefined;
      history.current?.clearReading();
      setDraft('');
      setPreparing(true);
      setPrimaryUtility(undefined);
      setToolsOpen(false);
      setWorkspaceChoice(undefined);
      setNewBranch(undefined);
      setTargetBranch(undefined);
      setNewWorktree(false);
      setTargetWorktreeBranch(undefined);
      setContextBusy(false);
      if (firstRef.current?.creation.workspaceId === value.workspaceId)
        setFirstSubmission(undefined);
    }
    await readDirectory();
    await refresh();
  }
  async function removeWorkspace(workspaceId: string) {
    if (!bridge || removingWorkspace) return;
    const current = generation.current,
      label = directory?.workspaces.find((w) => w.id === workspaceId)?.name ?? workspaceId;
    directoryRemovalFeedback.report();
    setRemovingWorkspace(label);
    try {
      const value = await bridge.request({
        method: 'workspace.remove',
        generation: current,
        workspaceId,
      });
      if (generation.current === current) await acceptWorkspaceRemoval(value).catch(() => {});
    } finally {
      setRemovingWorkspace(undefined);
      await refresh().catch(() => {});
    }
  }
  async function lookupWorkspaceRemoval(commandId: string) {
    if (!bridge) return;
    directoryRemovalFeedback.report();
    const current = generation.current;
    const value = await bridge.request({
      method: 'workspace.removal.lookup',
      generation: current,
      commandId,
    });
    if (generation.current !== current) return;
    await acceptWorkspaceRemoval(value).catch(() => {});
    await refresh().catch(() => {});
  }
  const isCurrentSessionDialog = (target: DirectorySessionTarget) =>
    sessionDialogTarget.current === target && isCurrentRead(target.generation, target.epoch);

  function sidebarDirectoryTarget(): SidebarDirectoryTarget | undefined {
    if (
      !directory ||
      directory.unavailable ||
      directoryObservation?.generation !== generation.current
    )
      return;
    return {
      generation: generation.current,
      epoch: readLifecycle.current.epoch,
      storeId: directory.storeId,
    };
  }

  function sidebarSessionTarget(sessionId: string): DirectorySessionTarget | undefined {
    const target = sidebarDirectoryTarget();
    if (!target || !directory) return;
    const session = directory.sessions.find(
      (row) => row.id === sessionId && row.deletedAt === null && row.parentSessionId === null,
    );
    if (!session) return;
    return {
      ...target,
      sessionId,
      workspaceId: session.workspaceId,
    };
  }

  async function runSidebarOperation(target: DirectorySessionTarget, task: () => Promise<void>) {
    if (!isCurrentRead(target.generation, target.epoch)) throw Error('session_scope_unavailable');
    const { sessionId } = target;
    if (sidebarFlights.current.has(sessionId)) throw Error('session_mutation_pending');
    sidebarFlights.current.add(sessionId);
    setSidebarPending(new Set(sidebarFlights.current));
    try {
      await task();
    } finally {
      sidebarFlights.current.delete(sessionId);
      setSidebarPending(new Set(sidebarFlights.current));
    }
  }

  async function saveSidebarLayout(
    target: SidebarDirectoryTarget,
    request: Extract<
      NativeRequest,
      { method: 'session.sidebar.change' | 'session.sidebar.section.change' }
    >,
  ) {
    const value = await bridge.request(request).catch(async (cause) => {
      await readDirectory().catch(() => {});
      throw cause;
    });
    if (!isCurrentRead(target.generation, target.epoch)) return;
    if (
      !value ||
      !('workspaces' in value) ||
      value.storeId !== target.storeId ||
      !value.sessionSidebar
    )
      throw Error('session_sidebar_unavailable');
    acceptDirectory(value);
  }

  function changeSidebarSession(
    target: DirectorySessionTarget,
    change: NativeSessionSidebarChange,
  ) {
    return runSidebarOperation(target, () =>
      saveSidebarLayout(target, {
        method: 'session.sidebar.change',
        generation: target.generation,
        expectedStoreId: target.storeId,
        sessionId: target.sessionId,
        change,
      }),
    );
  }

  async function changeSidebarSection(
    target: SidebarDirectoryTarget,
    change: NativeSessionSectionChange,
  ) {
    if (!isCurrentRead(target.generation, target.epoch)) throw Error('session_scope_unavailable');
    if (sectionFlight.current) throw Error('session_mutation_pending');
    sectionFlight.current = true;
    setSectionPending(true);
    try {
      await saveSidebarLayout(target, {
        method: 'session.sidebar.section.change',
        generation: target.generation,
        expectedStoreId: target.storeId,
        change,
      });
    } finally {
      sectionFlight.current = false;
      setSectionPending(false);
    }
  }

  function manageSidebarSection(
    sectionId: string,
    action: 'rename' | 'read' | 'create' | 'remove',
    trigger: HTMLButtonElement,
  ) {
    const target = sidebarDirectoryTarget();
    const section = directory?.sessionSidebar?.sections.find(({ id }) => id === sectionId);
    if (!target || !section || sectionFlight.current) return;
    if (action === 'rename') {
      setSessionSection({ ...target, kind: 'rename', sectionId, name: section.name, trigger });
    } else if (action === 'create') {
      setSessionSection({ ...target, kind: 'create', trigger });
    } else {
      void report(
        () => changeSidebarSection(target, { kind: action, sectionId }),
        true,
        action === 'read'
          ? displayText('activity', 'markSectionChatsAsRead')
          : displayText('activity', 'removeSection'),
      );
    }
  }

  function clearOpenedSidebarUnread(sessionId: string) {
    if (
      !directory?.sessionSidebar?.entries.some(
        (entry) => entry.sessionId === sessionId && entry.unread,
      )
    )
      return;
    const target = sidebarSessionTarget(sessionId);
    if (target && !sidebarFlights.current.has(sessionId))
      void report(
        () => changeSidebarSession(target, { kind: 'unread', unread: false }),
        true,
        displayText('activity', 'updateUnreadStatus'),
      );
  }

  function updateSessionSidebar(sessionId: string, change: NativeSessionSidebarChange) {
    const target = sidebarSessionTarget(sessionId);
    if (target && !sidebarFlights.current.has(sessionId))
      void report(
        () => changeSidebarSession(target, change),
        true,
        displayText('activity', 'updateChatList'),
      );
  }

  function copySidebarSessionMarkdown(sessionId: string) {
    const target = sidebarSessionTarget(sessionId);
    if (!target || sidebarFlights.current.has(sessionId)) return;
    showOperationMessage();
    void runSidebarOperation(target, async () => {
      await bridge.request({
        method: 'session.directory.copyMarkdown',
        generation: target.generation,
        sessionId,
      });
    }).catch((cause) => {
      if (!isCurrentRead(target.generation, target.epoch)) return;
      const code = (cause as { code?: string })?.code ?? (cause as Error)?.message;
      showOperationMessage(
        code === 'session_markdown_history_changed'
          ? displayText('activity', 'chatChangedClipboardUnchangedTryAgain')
          : displayText('activity', 'cannotCopyChatClipboardUnchangedTryAgain'),
      );
    });
  }

  async function forkSidebarSession(sessionId: string) {
    const target = sidebarSessionTarget(sessionId);
    if (!target || sessionMutationFlight.current || pendingSessionMutationIds.has(sessionId))
      return;
    const page = pageIntent.current;
    const nonce = viewIntent.current;
    sessionMutationFlight.current = true;
    setSessionMutationPending(true);
    showOperationMessage();
    try {
      const facts = await bridge.request({
        method: 'session.directory.observe',
        generation: target.generation,
        sessionId,
      });
      if (!isCurrentRead(target.generation, target.epoch)) return;
      if (
        !facts ||
        !('observationId' in facts) ||
        !('session' in facts) ||
        facts.session.id !== sessionId ||
        facts.session.workspaceId !== target.workspaceId ||
        facts.session.parentSessionId !== null ||
        facts.session.deletedAt !== null
      )
        throw Error('session_scope_mismatch');
      const result = await bridge.request({
        method: 'session.directory.submit',
        generation: target.generation,
        observationId: facts.observationId,
        mutation: { kind: 'fork' },
      });
      if (!isCurrentRead(target.generation, target.epoch)) return;
      if (
        !result ||
        !('submission' in result) ||
        result.kind !== 'session.directory.result' ||
        result.submission.kind !== 'fork' ||
        result.submission.sessionId !== sessionId ||
        result.submission.workspaceId !== target.workspaceId ||
        result.submission.intent.expectedStoreId !== target.storeId
      )
        throw Error('session_result_unavailable');
      const { submission } = result;
      if (submission.phase === 'applied' && submission.newSessionId) {
        await readDirectory().catch(() => {});
        if (page === pageIntent.current && isCurrentRead(target.generation, target.epoch, nonce))
          await report(
            () => select(submission.newSessionId!),
            true,
            displayText('activity', 'openNewBranch'),
          );
      } else {
        showSessionMutationResult(submission);
      }
    } catch (cause) {
      if (isCurrentRead(target.generation, target.epoch))
        showOperationMessage(directorySessionError((cause as { code?: string })?.code));
    } finally {
      await refresh().catch(() => {});
      sessionMutationFlight.current = false;
      setSessionMutationPending(false);
    }
  }

  function closeSessionDialog() {
    sessionDialogTarget.current = undefined;
    sessionDialogFeedback.report();
    setSessionDialog(undefined);
  }
  useEffect(() => {
    const target = sessionDialogTarget.current;
    if (
      target &&
      (state?.generation !== target.generation || directory?.storeId !== target.storeId)
    ) {
      sessionDialogTarget.current = undefined;
      setSessionDialog(undefined);
    } else if (target && directory?.unavailable && !sessionMutationFlight.current) {
      sessionDialogTarget.current = { ...target };
      setSessionDialog(
        (dialog) => dialog && { ...dialog, facts: undefined, needsObservation: true },
      );
    }
  }, [
    sessionDialogTarget,
    sessionMutationFlight,
    setSessionDialog,
    state?.generation,
    directory?.storeId,
    directory?.unavailable,
  ]);

  async function observeDirectorySession(target: DirectorySessionTarget) {
    sessionDialogFeedback.report();
    setSessionDialog(
      (dialog) => dialog && { ...dialog, facts: undefined, needsObservation: false },
    );
    try {
      const facts = await bridge.request({
        method: 'session.directory.observe',
        generation: target.generation,
        sessionId: target.sessionId,
      });
      if (!isCurrentSessionDialog(target)) return;
      if (
        !facts ||
        !('observationId' in facts) ||
        !('session' in facts) ||
        facts.session.id !== target.sessionId ||
        facts.session.workspaceId !== target.workspaceId ||
        facts.session.parentSessionId !== null ||
        facts.session.deletedAt !== null
      )
        throw Error('session_scope_mismatch');
      setSessionDialog((dialog) => dialog && { ...dialog, label: facts.session.title, facts });
    } catch (cause) {
      if (isCurrentSessionDialog(target)) {
        setSessionDialog((dialog) => dialog && { ...dialog, needsObservation: true });
        sessionDialogFeedback.report(
          directorySessionError((cause as { code?: string })?.code ?? (cause as Error)?.message),
        );
      }
    }
  }

  function openSessionDialog(
    sessionId: string,
    kind: DirectorySessionDialog['kind'],
    trigger: HTMLButtonElement,
  ) {
    if (
      sessionDialogTarget.current ||
      sessionMutationFlight.current ||
      pendingSessionMutationIds.has(sessionId) ||
      !directory ||
      directory.unavailable
    )
      return;
    const row = directory.sessions.find((entry) => entry.id === sessionId);
    if (!row || row.parentSessionId !== null || row.deletedAt !== null) return;
    const target = {
      generation: generation.current,
      epoch: readLifecycle.current.epoch,
      storeId: directory.storeId,
      sessionId,
      workspaceId: row.workspaceId,
    };
    sessionDialogTarget.current = target;
    sessionDialogTrigger.current = trigger;
    showOperationMessage();
    directoryRemovalFeedback.report();
    setSessionDialog({ kind, label: row.title });
    void observeDirectorySession(target);
  }

  function showSessionMutationResult(submission: NativeSessionSubmission) {
    if (submission.phase === 'unknown')
      showOperationMessage(displayText('activity', 'chatActionUnconfirmedCheckTheProjectSidebar'));
    else if (submission.phase === 'failed')
      showOperationMessage(directorySessionError(submission.error));
    else if (submission.phase === 'applied' && submission.kind === 'delete')
      directoryRemovalFeedback.report(displayText('activity', 'chatDeleted'));
  }

  async function submitDirectorySession(title: string) {
    const target = sessionDialogTarget.current;
    if (
      !target ||
      !isCurrentSessionDialog(target) ||
      directory?.storeId !== target.storeId ||
      !sessionDialog?.facts ||
      sessionMutationFlight.current
    )
      return;
    sessionMutationFlight.current = true;
    setSessionMutationPending(true);
    try {
      const result = await bridge.request({
        method: 'session.directory.submit',
        generation: target.generation,
        observationId: sessionDialog.facts.observationId,
        mutation: sessionDialog.kind === 'rename' ? { kind: 'rename', title } : { kind: 'delete' },
      });
      if (!isCurrentSessionDialog(target)) return;
      if (
        !result ||
        !('submission' in result) ||
        result.kind !== 'session.directory.result' ||
        result.submission.kind !== sessionDialog.kind ||
        result.submission.sessionId !== target.sessionId ||
        result.submission.workspaceId !== target.workspaceId ||
        result.submission.intent.expectedStoreId !== target.storeId
      )
        throw Error('session_result_unavailable');
      const { submission } = result;
      if (submission.phase === 'failed') {
        setSessionDialog((dialog) => dialog && { ...dialog, needsObservation: true });
        sessionDialogFeedback.report(directorySessionError(submission.error));
      } else {
        closeSessionDialog();
        showSessionMutationResult(submission);
      }
    } catch (cause) {
      if (!isCurrentSessionDialog(target)) return;
      const code = (cause as { code?: string })?.code ?? (cause as Error)?.message;
      setSessionDialog((dialog) => dialog && { ...dialog, needsObservation: true });
      sessionDialogFeedback.report(directorySessionError(code));
    } finally {
      await refresh().catch(() => {});
      sessionMutationFlight.current = false;
      setSessionMutationPending(false);
    }
  }

  async function lookupDirectorySessionMutation(commandId: string) {
    if (sessionMutationFlight.current) return;
    const current = generation.current,
      epoch = readLifecycle.current.epoch;
    sessionMutationFlight.current = true;
    setSessionMutationPending(true);
    showOperationMessage();
    directoryRemovalFeedback.report();
    try {
      const result = await bridge.request({
        method: 'lookupSessionMutation',
        generation: current,
        commandId,
      });
      if (!isCurrentRead(current, epoch)) return;
      if (
        result &&
        'submission' in result &&
        result.kind === 'session.directory.result' &&
        result.submission.intent.commandId === commandId &&
        result.submission.intent.expectedStoreId === directory?.storeId
      ) {
        showSessionMutationResult(result.submission);
      } else if (
        result &&
        'submission' in result &&
        result.kind === 'session.message.fork.result'
      ) {
        getMessagePresentation().showMessageForkResult(result.submission);
      }
    } catch {
      if (isCurrentRead(current, epoch))
        showOperationMessage(displayText('activity', 'chatActionStillUnconfirmedCheckAgainLater'));
    } finally {
      await refresh().catch(() => {});
      sessionMutationFlight.current = false;
      setSessionMutationPending(false);
    }
  }
  function requestAddWorkspace() {
    guardPluginNavigation(() => void addWorkspace());
  }
  async function addWorkspace() {
    if (!bridge || !directory) return;
    await write(
      async () => {
        const current = generation.current,
          page = pageIntent.current,
          context = contextIntent.current,
          storeId = directory.storeId;
        const picked = await bridge.request({
          method: 'workspace.pick',
          generation: current,
        });
        if (
          current !== generation.current ||
          page !== pageIntent.current ||
          context !== contextIntent.current ||
          !picked ||
          !('kind' in picked) ||
          picked.kind !== 'workspace.picked' ||
          !('workspaceId' in picked)
        )
          return;
        rememberDraft();
        // The registration receipt owns this preparation, not the possibly stale
        // shared directory read. Never leave the previous project as its target.
        suspendedFirstOwner.current = undefined;
        const pickedPage = ++pageIntent.current;
        viewIntent.current++;
        setPreparing(true);
        setPrimaryUtility(undefined);
        setToolsOpen(false);
        const nonce = selectPreparationWorkspace(picked.workspaceId, storeId);
        const stillOwnsPreparation = () =>
          current === generation.current &&
          pickedPage === pageIntent.current &&
          nonce === contextIntent.current;
        // A coalesced read may have started before registration, or its first
        // request may fail. One fresh observation can establish the exact target.
        for (let attempt = 0; attempt < 2; attempt++) {
          const observedDirectory = await readDirectory().catch(() => undefined);
          if (!stillOwnsPreparation()) return;
          if (
            observedDirectory?.storeId === storeId &&
            observedDirectory.workspaces.some(({ id }) => id === picked.workspaceId)
          ) {
            // Branch discovery remains optional and must not delay a first send.
            void observePreparationBranch(picked.workspaceId, storeId, current, nonce).catch(
              () => {},
            );
            return;
          }
        }
        // Keep the registered ID pinned; a later directory refresh may admit it.
        // Until then the ordinary preparation readiness check prevents sending.
        setContextBusy(false);
        showOperationMessage(displayText('activity', 'tryPreparingTheProjectAgain'));
      },
      false,
      displayText('activity', 'addProject'),
    );
  }
  function firstIntent(
    original: NonNullable<typeof firstSubmission>,
  ): Extract<NativeRequest, { method: 'conversation.send' }>['intent'] {
    return {
      kind: 'run.start',
      expectedStoreId: original.creation.expectedStoreId,
      commandId: original.commandId,
      content: original.text,
      ...nativeInputFileIntent(original.files ?? []),
      ...original.choice,
      ...(original.plan?.token
        ? {
            extensionInputs: [
              {
                extensionId: 'builtin.planning',
                definitionVersion: '1',
                input: { mode: 'plan' },
              },
            ],
          }
        : {}),
    };
  }
  return {
    permissionRequest,
    prepareConversation,
    settleWorktreeDraft,
    consumeInputDraft,
    rememberConsumedDraft,
    reconcileRestoredPlainDraft,
    rememberRestoredWorktreeDraft,
    trimSavedDrafts,
    changePlanMode,
    chooseWorkspace,
    chooseBranch,
    enterConversation,
    changeDraft,
    changeSessionPlanMode,
    isSubmittedWorktreeDraft,
    writeInput,
    draftReferenceKeys,
    validateDraftReferences,
    changeNewDraft,
    firstIntent,
    permissionHistoryReady,
    write,
    setPermissionMode,
    pageHistoryAction,
    openSettings,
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
    openScheduledTasks,
    openPlugins,
    openOutputLibrary,
    openConversation,
    addWorkspace,
    chooseProjectless,
    changeScheduledDetail,
    openLibraryFile,
    tryPluginExample,
    stopCurrentRun,
    promptReferenceCache,
    referenceRevision,
    unavailableDraftReferences,
    searchPromptReferences,
    closeLibraryPreview,
    showConversationPage,
    changeSidebarSession,
    changeSidebarSection,
    closeSessionDialog,
    observeDirectorySession,
    submitDirectorySession,
  };
}
