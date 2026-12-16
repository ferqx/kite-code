import { ChildAgentIconSlotsContext, CommittedErrorFeedback } from '@kite-ai/ui/desktop';
import { displayText } from '@kite-ai/ui/desktop/messages';
import { NativeDirectorySessionDialog } from '../native-directory-session-dialog';
import { isProjectlessWorkspace } from '../native-projectless';
import { NativeSessionSectionDialog } from '../native-session-section-dialog';
import {
  matchesNativeSettingsPluginSession,
  type NativeSettingsPluginSession,
} from '../native-settings-bridge';
import { NativeSettingsRoot } from '../native-settings-root';
import { NativeSettingsWorkspace } from '../native-settings-workspace';
import { NativeWorkspaceNameDialog } from '../native-workspace-name';
import { ProjectSkillsProvider } from '../project-skills-provider';
import type { createPageOptions } from './create-page-options';
import type { renderSessionPage } from './render-session-page';
import type { useDesktopNavigation } from './use-desktop-navigation';
import type { useDesktopState } from './use-desktop-state';
import type { useDesktopWorkspace } from './use-desktop-workspace';
import type { useMessagePresentation } from './use-message-presentation';
import type { useSessionSelection } from './use-session-selection';

export function renderDesktopWindow(
  desktopState: ReturnType<typeof useDesktopState>,
  sessionSelection: ReturnType<typeof useSessionSelection>,
  workspaceView: ReturnType<typeof useDesktopWorkspace>,
  navigationActions: ReturnType<typeof useDesktopNavigation>,
  messagePresentation: ReturnType<typeof useMessagePresentation>,
  pageOptions: ReturnType<typeof createPageOptions>,
  sessionElement: ReturnType<typeof renderSessionPage>,
) {
  const {
    pluginSettingsRoute,
    pluginConnection,
    setPluginConnection,
    setSettingsOpen,
    setPluginSettingsRoute,
    pluginSettingsOrigin,
    bridge,
    readLifecycle,
    selected,
    primaryUtility,
    setEditor,
    theme,
    setSettingsRevision,
    showOperationMessage,
    settingsOpen,
    settingsPort,
    setError,
    workspaceNameEditor,
    setWorkspaceNameTarget,
    sessionSection,
    directory,
    directoryObservation,
    setSessionSection,
    sessionDialog,
    sessionMutationPending,
    sessionDialogFeedback,
    sessionDialogTrigger,
    sessionDialogTarget,
  } = desktopState;
  const { isCurrentRead, acceptDirectory } = sessionSelection;
  const { environment } = workspaceView;
  const {
    showConversationPage,
    sidebarSessionTarget,
    changeSidebarSession,
    changeSidebarSection,
    closeSessionDialog,
    observeDirectorySession,
    submitDirectorySession,
  } = navigationActions;
  const { windowFrame } = messagePresentation;
  const { settingsSnapshot } = pageOptions;
  const { sessionPage } = sessionElement;

  if (
    pluginSettingsRoute &&
    pluginSettingsRoute.generation === settingsSnapshot.generation &&
    pluginSettingsRoute.storeId === settingsSnapshot.storeId &&
    pluginSettingsRoute.workspaceId === settingsSnapshot.workspaceId
  )
    Object.assign(settingsSnapshot, { pluginRoute: pluginSettingsRoute });
  const closeSettings = () => {
    setSettingsOpen(false);
    setPluginSettingsRoute(undefined);
    setPluginConnection(undefined);
    const origin = pluginSettingsOrigin.current;
    pluginSettingsOrigin.current = null;
    if (origin)
      requestAnimationFrame(() => {
        const destination = origin.isConnected
          ? origin
          : document.querySelector<HTMLInputElement>('.kite-plugin-storefront input');
        destination?.focus({ preventScroll: true });
      });
  };
  const settingsActions = {
    bridge,
    onClose: closeSettings,
    onReturnToSession: (scope: NativeSettingsPluginSession) => {
      if (
        !matchesNativeSettingsPluginSession(scope, settingsSnapshot) ||
        scope.sessionId !== selected.current ||
        readLifecycle.current.quitting
      )
        return;
      if (primaryUtility) {
        pluginSettingsOrigin.current = null;
        showConversationPage();
      }
      closeSettings();
    },
    onUsePlugin: (scope: NativeSettingsPluginSession) => {
      const target = settingsSnapshot.pluginRoute?.target;
      if (
        target?.kind !== 'connect' ||
        target.id !== pluginConnection?.pluginId ||
        !matchesNativeSettingsPluginSession(scope, settingsSnapshot) ||
        !matchesNativeSettingsPluginSession(scope, {
          ...settingsSnapshot,
          ...pluginConnection.scope,
        }) ||
        scope.sessionId !== selected.current ||
        readLifecycle.current.quitting
      ) {
        closeSettings();
        return;
      }
      const inserted = pluginConnection.insert();
      closeSettings();
      if (!inserted) setError(displayText('activity', 'draftChangedSelectPluginAgainInComposer'));
    },
    onEditorChange: setEditor,
    onThemeChange: theme.onChange,
    onSaved: () => setSettingsRevision((value) => value + 1),
  };
  const roots =
    directory && !directory.unavailable
      ? directory.workspaces.filter((w) => !w.rootUnavailable && !isProjectlessWorkspace(w.id))
      : [];
  return windowFrame(
    <CommittedErrorFeedback report={showOperationMessage}>
      <ChildAgentIconSlotsContext.Provider value={environment.childAgentIconSlots}>
        <ProjectSkillsProvider
          bridge={bridge}
          generation={settingsSnapshot.generation}
          storeId={settingsSnapshot.storeId}
          revision={desktopState.settingsRevision}
          catalogueRevision={desktopState.state?.pluginCatalogueRevision}
          roots={roots}
          directoryKey={
            directory && !directory.unavailable
              ? JSON.stringify(roots.map((w) => [w.id, w.rootUri, w.name]))
              : undefined
          }
        >
          {sessionPage}
        </ProjectSkillsProvider>
      </ChildAgentIconSlotsContext.Provider>
      {settingsOpen &&
        (settingsPort ? (
          <NativeSettingsRoot
            {...settingsActions}
            port={settingsPort}
            state={settingsSnapshot}
            onUnavailable={() => setError(displayText('activity', 'cannotOpenSettingsRetry'))}
          />
        ) : (
          <NativeSettingsWorkspace
            {...settingsActions}
            state={{ ...settingsSnapshot, instanceId: 'local-settings' }}
          />
        ))}
      {workspaceNameEditor && (
        <NativeWorkspaceNameDialog
          name={workspaceNameEditor.name}
          trigger={workspaceNameEditor.trigger}
          onClose={() =>
            setWorkspaceNameTarget((target) =>
              target === workspaceNameEditor ? undefined : target,
            )
          }
          onSave={async (name) => {
            const { generation: observedGeneration, storeId, workspaceId } = workspaceNameEditor;
            const epoch = readLifecycle.current.epoch;
            if (!bridge || !isCurrentRead(observedGeneration, epoch))
              throw Error('workspace_name_scope_changed');
            const value = await bridge.request({
              method: 'workspace.rename',
              generation: observedGeneration,
              expectedStoreId: storeId,
              workspaceId,
              name,
            });
            if (!isCurrentRead(observedGeneration, epoch)) return;
            if (!value || !('workspaces' in value) || value.storeId !== storeId)
              throw Error('workspace_name_unavailable');
            acceptDirectory(value);
          }}
        />
      )}
      {sessionSection &&
        sessionSection.storeId === directory?.storeId &&
        sessionSection.generation === directoryObservation?.generation && (
          <NativeSessionSectionDialog
            initialName={sessionSection.kind === 'rename' ? sessionSection.name : undefined}
            moveSession={sessionSection.kind === 'create-and-move'}
            available={
              !!directory.sessionSidebar &&
              !directory.unavailable &&
              (sessionSection.kind === 'create-and-move'
                ? !!sidebarSessionTarget(sessionSection.sessionId)
                : sessionSection.kind === 'create' ||
                  directory.sessionSidebar.sections.some(
                    ({ id }) => id === sessionSection.sectionId,
                  ))
            }
            onClose={() => setSessionSection(undefined)}
            onSave={(name) =>
              sessionSection.kind === 'create-and-move'
                ? changeSidebarSession(sessionSection, { kind: 'create', name })
                : changeSidebarSection(
                    sessionSection,
                    sessionSection.kind === 'rename'
                      ? { kind: 'rename', sectionId: sessionSection.sectionId, name }
                      : { kind: 'create', name },
                  )
            }
            returnFocus={() => {
              const { trigger } = sessionSection;
              requestAnimationFrame(() => {
                const replacement =
                  sessionSection.kind === 'create-and-move'
                    ? document.querySelector<HTMLButtonElement>(
                        `.session-heading[data-session-id="${CSS.escape(sessionSection.sessionId)}"] .session-row`,
                      )
                    : undefined;
                const button = trigger.isConnected ? trigger : replacement;
                if (button && !button.disabled && !button.closest('[hidden],[inert]'))
                  button.focus({ preventScroll: true });
                else
                  document
                    .querySelector<HTMLButtonElement>('.primary-navigation .new-session')
                    ?.focus();
              });
            }}
          />
        )}
      {sessionDialog && (
        <NativeDirectorySessionDialog
          dialog={sessionDialog}
          pending={sessionMutationPending}
          toast={{
            message: sessionDialogFeedback.message,
            onDismiss: sessionDialogFeedback.dismiss,
          }}
          observeAvailable={!!directory && !directory.unavailable}
          onClose={closeSessionDialog}
          returnFocus={() => {
            const trigger = sessionDialogTrigger.current;
            if (trigger?.isConnected && !trigger.disabled) trigger.focus();
            else
              document
                .querySelector<HTMLButtonElement>('.primary-navigation .new-session')
                ?.focus();
          }}
          onObserve={() => {
            const target = sessionDialogTarget.current;
            if (target) void observeDirectorySession(target);
          }}
          onSubmit={(title) => void submitDirectorySession(title)}
        />
      )}
    </CommittedErrorFeedback>,
  );
}
