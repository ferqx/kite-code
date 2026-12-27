import type { NativeSettingsState } from '../native-settings-bridge';
import { imageScope } from './shared';
import type { useConversationInput } from './use-conversation-input';
import type { useDesktopState } from './use-desktop-state';
import type { useDesktopWorkspace } from './use-desktop-workspace';

export function createPageOptions(
  desktopState: ReturnType<typeof useDesktopState>,
  workspaceView: ReturnType<typeof useDesktopWorkspace>,
  conversationInput: ReturnType<typeof useConversationInput>,
) {
  const {
    browserNotes,
    firstSubmission,
    preparing,
    newBranch,
    newWorkspace,
    directory,
    selected,
    generation,
    primaryUtility,
    nativeWindow,
    editor,
    theme,
    state,
    settingsOpen,
    worktreeInSession,
    historyState,
    cachedComposer,
  } = desktopState;
  const { selection, readingParent, sessionUnavailable, pendingReading, displayedSelection } =
    workspaceView;
  const { pendingInputModels } = conversationInput;

  const sendContentBlocked =
    !selection ||
    conversationInput.awaitingFirstRun ||
    pendingInputModels.some((input) => input.delivery === 'unknown') ||
    browserNotes.blocked(imageScope(selection.storeId, selection.session.id)) ||
    browserNotes
      .get(imageScope(selection.storeId, selection.session.id))
      .some((note) => note.status !== 'ready') ||
    (firstSubmission?.creation.sessionId === selection.session.id &&
      firstSubmission.result?.phase === 'unknown');

  const settingsWorkspace = preparing
    ? newBranch?.workspaceId === newWorkspace && newBranch?.storeId === directory?.storeId
      ? newWorkspace
      : undefined
    : selection?.storeId === directory?.storeId &&
        selection?.session.id === selected.current &&
        !selection?.workspaceUnavailable
      ? selection?.session.workspaceId
      : undefined;
  const settingsSnapshot: Omit<NativeSettingsState, 'instanceId'> = {
    generation: generation.current,
    storeId: directory?.storeId,
    archiveRevision: directory?.sessionSidebar?.revision,
    selection:
      selection?.storeId && selection.storeId === directory?.storeId
        ? {
            storeId: selection.storeId,
            session: { id: selection.session.id },
            viewSelection: selection.viewSelection,
          }
        : undefined,
    workspaceId:
      settingsWorkspace &&
      !directory?.unavailable &&
      directory?.workspaces.some((workspace) => workspace.id === settingsWorkspace)
        ? settingsWorkspace
        : undefined,
    pluginMcpSessionId:
      !preparing &&
      primaryUtility !== 'scheduled' &&
      !directory?.unavailable &&
      settingsWorkspace &&
      directory?.workspaces.some((workspace) => workspace.id === settingsWorkspace) &&
      selection?.session.workspaceId === settingsWorkspace
        ? selection.session.id
        : undefined,
    webSearchSessionId:
      !preparing && selection?.storeId === directory?.storeId ? selection?.session.id : undefined,
    canReadWebSearch: !!directory?.canReadWebSearchSettings && !directory.unavailable,
    windowsShell: nativeWindow && document.documentElement.dataset.platform === 'windows',
    canConfigureWorktrees: nativeWindow && !!directory?.canConfigureWorktrees,
    editor,
    appearance: theme.value,
    theme: document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light',
    userMcpSubmissions: state?.userMcpSubmissions?.filter(
      (entry) => entry.storeId === directory?.storeId,
    ),
    providerSubmissions: state?.providerSettingsSubmissions?.filter(
      (entry) => entry.storeId === directory?.storeId,
    ),
    modelSubmissions: state?.modelSettingsSubmissions?.filter(
      (entry) => entry.storeId === directory?.storeId,
    ),
  };
  // Reattach the exact conversation's controls while Main revalidates its selected view.
  const restoreInteractiveConversation =
    readingParent &&
    !settingsOpen &&
    !worktreeInSession &&
    !!directory &&
    !directory.unavailable &&
    !sessionUnavailable &&
    !state?.callerUnavailable &&
    !state?.backgroundUnavailable &&
    !(state?.selection?.permissionUnavailable && !state.selection.viewLoading) &&
    historyState.phase !== 'unavailable' &&
    (!!pendingReading ||
      (displayedSelection?.storeId === directory.storeId &&
        !displayedSelection.session.parentSessionId));
  const composerPreviewTarget =
    cachedComposer ?? (restoreInteractiveConversation ? pendingReading : undefined);
  const composerPreviewScope =
    composerPreviewTarget &&
    imageScope(composerPreviewTarget.storeId, composerPreviewTarget.sessionId);
  return {
    settingsSnapshot,
    // History confirmation alone cannot restore a pending review or approval.
    // Keep the committed page until the target can render its own controls.
    canPreviewComposer:
      !!cachedComposer?.available &&
      !cachedComposer.promptHidden &&
      !workspaceView.pendingSession?.activity?.pendingInteractions,
    sendContentBlocked,
    restoreInteractiveConversation,
    composerPreviewScope,
  };
}
