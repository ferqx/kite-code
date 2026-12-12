import type { SessionPageProps } from '@kite-ai/ui/desktop';
import { SessionSummaryOverview } from '@kite-ai/ui/desktop';
import { startTransition } from 'react';
import { AgentBrowserPanel } from '../agent-browser-panel';
import { NativeBrowserLeaseControls } from '../native-browser-lease-controls';
import { NativeBrowserPane } from '../native-browser-pane';
import {
  nativeBrowserDisplayHint,
  restoreNativeBrowserDraft,
  restoreNativeBrowserTab,
} from '../native-browser-session';
import { NativeChildDetail } from '../native-child-detail';
import { nativeChildReadingAvailable } from '../native-environment';
import { NativeMessageText } from '../native-message-text';
import { NativeRecentFiles } from '../native-output-files';
import { NativeExecutionResultRead } from '../native-result';
import { NativeTrajectory } from '../native-trajectory';
import { NativeWorkspaceChanges, NativeWorkspaceChangesPreview } from '../native-workspace-changes';
import { imageScope, planReadDocument } from './shared';
import type { useConversationSummary } from './use-conversation-summary';
import type { useDesktopState } from './use-desktop-state';
import type { useDesktopWorkspace } from './use-desktop-workspace';
import type { useMessagePresentation } from './use-message-presentation';
import type { useTranscript } from './use-transcript';
export function sessionPanelProps(
  desktopState: ReturnType<typeof useDesktopState>,
  workspaceView: ReturnType<typeof useDesktopWorkspace>,
  conversationSummary: ReturnType<typeof useConversationSummary>,
  transcriptView: ReturnType<typeof useTranscript>,
  messagePresentation: ReturnType<typeof useMessagePresentation>,
) {
  const {
    directory,
    utilityView,
    selected,
    preparing,
    state,
    settingsOpen,
    cachedComposer,
    bridge,
    generation,
    draftOwner,
    noteDraftStates,
    browserNotes,
    agentBrowserRequest,
    browserLeaseRestore,
    childTabRequest,
    requestedChildTab,
    setActiveChildTab,
    shellTabRequest,
    trajectoryReadings,
    trajectoryProjections,
    imageDrafts,
    completeChildReportFocus,
    childReadings,
    workspaceChangeSelection,
  } = desktopState;
  const {
    selection,
    pendingReading,
    displayedSelection,
    executionUnconfirmed,
    outputFiles,
    browserRestoreScope,
    browserDraft,
    browserHandlers,
    freshBrowserRestore,
    verifiedBrowserRestore,
    childParent,
    environment,
    childRootGeneration,
    childDisplay,
    childReadAvailable,
    childReading,
    onEnvironmentVisibilityChange,
  } = workspaceView;
  const {
    retainedChangesPreview,
    reasoningAccessEpoch,
    domMembership,
    replyDisplayScope,
    workspaceChanges,
    worktreePair,
    activeWorktreeSide,
    changesByWorktree,
    relatedChanges,
    summaryWorkspace,
    summaryDirectoryPath,
    openSummaryFolder,
    displayedContextUsage,
    contextUsageLoading,
    summaryChanges,
    summaryWorktrees,
    setWorktreeChoice,
    worktreeChoiceScope,
    setWorkspaceChangesVisible,
  } = conversationSummary;
  const { messagesById } = transcriptView;
  const { recentUploads, toolFileReadAvailable } = messagePresentation;
  return {
    renderBrowser: (props) => (
      <NativeBrowserPane
        {...props}
        newTabFiles={
          <NativeRecentFiles
            active={props.visible && !settingsOpen && !utilityView}
            uploads={recentUploads}
            order={outputFiles.recentOrder}
            onOpenUpload={(file) => void outputFiles.openUpload(file)}
          />
        }
        scope={browserRestoreScope}
        draft={browserDraft}
        initialHint={nativeBrowserDisplayHint(props.id, browserRestoreScope, browserDraft)}
        annotate={
          !browserDraft && state && selection
            ? (page, noteVisible, annotationToolbarHost) => (
                <AgentBrowserPanel
                  key={JSON.stringify([
                    state.generation,
                    selection.storeId,
                    selection.session.id,
                    page.id,
                  ])}
                  annotationOnly
                  annotationToolbarHost={annotationToolbarHost}
                  expectedBrowserId={page.control?.browserId}
                  bridge={bridge}
                  scope={{
                    generation: state.generation,
                    viewSelection: selection.viewSelection ?? selection.viewGeneration,
                    historyEpoch: state.historyEpoch ?? 0,
                    storeId: selection.storeId,
                    sessionId: selection.session.id,
                    workspaceId: selection.session.workspaceId,
                    contextSelectionId: selection.session.contextSelectionId,
                  }}
                  visible={noteVisible}
                  canRead={selection.canReadExtensions === true}
                  canInvoke={selection.canInvokeExtensions === true}
                  submissions={state.callerSubmissions}
                  onAnnotate={(capture) => {
                    if (
                      generation.current !== state.generation ||
                      selected.current !== selection.session.id ||
                      capture.source.browserId !== page.control?.browserId
                    )
                      return;
                    const key = imageScope(selection.storeId, selection.session.id);
                    if (draftOwner.current !== key) return;
                    if (!noteDraftStates.current.has(key)) throw Error('browser_draft_not_loaded');
                    browserNotes.add(key, capture);
                  }}
                />
              )
            : undefined
        }
        controlTools={(page) =>
          !browserDraft && state && selection ? (
            <NativeBrowserLeaseControls
              bridge={bridge}
              scope={{
                generation: state.generation,
                viewSelection: selection.viewSelection ?? selection.viewGeneration,
                historyEpoch: state.historyEpoch ?? 0,
                storeId: selection.storeId,
                sessionId: selection.session.id,
                workspaceId: selection.session.workspaceId,
                contextSelectionId: selection.session.contextSelectionId,
              }}
              page={page}
              visible={props.visible}
              canRead={selection.canReadExtensions === true}
              canInvoke={selection.canInvokeExtensions === true}
              submissions={state.callerSubmissions}
            />
          ) : null
        }
      />
    ),
    closeBrowser: browserHandlers.close,
    restoreBrowser:
      browserDraft && window.kiteNative?.restoreBrowserDraft
        ? () => restoreNativeBrowserDraft(browserDraft)
        : browserRestoreScope && window.kiteNative?.restoreBrowser
          ? async () => {
              const key = JSON.stringify([
                browserRestoreScope,
                agentBrowserRequest,
                browserLeaseRestore,
              ]);
              try {
                const page = await restoreNativeBrowserTab(browserRestoreScope);
                if (freshBrowserRestore.current === key) verifiedBrowserRestore.current = key;
                return page;
              } catch (error) {
                if (verifiedBrowserRestore.current === key) verifiedBrowserRestore.current = '';
                throw error;
              }
            }
          : undefined,
    browserRestoreKey: browserDraft
      ? JSON.stringify(['draft', browserDraft])
      : browserRestoreScope
        ? JSON.stringify([browserRestoreScope, agentBrowserRequest, browserLeaseRestore])
        : undefined,
    browserPending:
      !!pendingReading ||
      (!!selected.current &&
        !selection?.session.parentSessionId &&
        !browserRestoreScope &&
        !preparing &&
        !utilityView),
    childTabRequest:
      !preparing && !utilityView && childTabRequest?.parent === childParent
        ? childTabRequest
        : undefined,
    onChildSessionChange: (target) => {
      const previous = requestedChildTab.current;
      if (!target && !previous) return;
      if (
        target &&
        previous?.parent === childParent &&
        previous.sessionId === target.sessionId &&
        previous.executionId === target.executionId
      )
        return;
      const next = target
        ? {
            ...target,
            parent: childParent,
            cached: !!environment.childForTab(target.sessionId, target.executionId)?.facts,
          }
        : undefined;
      requestedChildTab.current = next;
      if (next?.cached) startTransition(() => setActiveChildTab(next));
      else setActiveChildTab(next);
    },
    shellTabRequest:
      !preparing && !utilityView && shellTabRequest?.parent === childParent
        ? shellTabRequest
        : undefined,
    renderShell: !preparing && !utilityView ? environment.renderShell : undefined,
    renderTrajectory: retainedChangesPreview?.canReadTrajectory
      ? ({ closeButton }) => (
          <NativeTrajectory
            preview
            visible={false}
            closeButton={closeButton}
            bridge={bridge}
            generation={state?.generation ?? generation.current}
            storeId={retainedChangesPreview.storeId}
            sessionId={retainedChangesPreview.sessionId}
            stateCache={trajectoryReadings.current}
            projectionCache={trajectoryProjections.current}
          />
        )
      : !preparing && !utilityView && selection?.canReadTrajectory === true
        ? ({ visible, closeButton }) => (
            <NativeTrajectory
              visible={visible && !settingsOpen}
              closeButton={closeButton}
              bridge={bridge}
              generation={state?.generation ?? generation.current}
              storeId={selection.storeId}
              sessionId={selection.session.id}
              selection={selection.viewSelection}
              stateCache={trajectoryReadings.current}
              projectionCache={trajectoryProjections.current}
            />
          )
        : undefined,
    trajectoryPreview: !!retainedChangesPreview?.canReadTrajectory,
    childConversationCache: {
      parent: childParent,
      scope: JSON.stringify([childRootGeneration, childDisplay?.storeId, reasoningAccessEpoch]),
      revision: JSON.stringify([state?.historyEpoch ?? 0, domMembership.current.revision]),
      restoreInteractive: !settingsOpen && environment.childDisplayAvailable,
      interactive: !settingsOpen && childReadAvailable,
      readActive: ({ sessionId, executionId }) => {
        const detail = environment.childForTab(sessionId, executionId);
        if (!detail?.facts) return undefined;
        return (
          !settingsOpen &&
          childReadAvailable &&
          nativeChildReadingAvailable(detail) &&
          (!!childReading ||
            (!!selection && selected.current === selection.session.id && !directory?.unavailable))
        );
      },
    },
    renderChildSession: ({ sessionId, executionId, onTitleChange }) => {
      const requested =
        childTabRequest?.parent === childParent &&
        childTabRequest.sessionId === sessionId &&
        childTabRequest.executionId === executionId
          ? childTabRequest
          : undefined;
      const reportFocus = requested?.reportFocus;
      return (
        <NativeChildDetail
          bridge={bridge}
          imagePreviews={imageDrafts.previews}
          child={environment.childForTab(sessionId, executionId)}
          generation={state?.generation ?? generation.current}
          storeId={childDisplay?.storeId ?? ''}
          sessionId={sessionId}
          executionId={executionId}
          reportFocus={reportFocus}
          onReportFocused={completeChildReportFocus}
          onOpeningNeedsHistory={environment.setChildOpeningNeedsHistory}
          executionUnconfirmed={executionUnconfirmed}
          readActive={
            !settingsOpen &&
            childReadAvailable &&
            (!!childReading ||
              (!!selection && selected.current === selection.session.id && !directory?.unavailable))
          }
          onTitleChange={onTitleChange}
          readingCache={childReadings.current}
          renderTurnOutputs={(turn, opening) =>
            outputFiles.renderChildTurnOutputs(sessionId, turn, opening)
          }
          turnOutputFacts={(turnId, opening) =>
            outputFiles.turnOutputFacts(sessionId, turnId, opening)
          }
          writeClipboardText={window.kiteNative?.writeClipboardText}
        />
      );
    },
    fileChangesContent: retainedChangesPreview
      ? (closeButton) => (
          <NativeWorkspaceChangesPreview
            bridge={bridge}
            generation={state?.generation ?? generation.current}
            observation={workspaceChanges}
            closeButton={closeButton}
          />
        )
      : !preparing && !utilityView && selection
        ? (closeButton) => (
            <NativeWorkspaceChanges
              bridge={bridge}
              closeButton={closeButton}
              generation={state?.generation ?? generation.current}
              selection={selection}
              fileSelection={workspaceChangeSelection}
              observation={workspaceChanges}
              related={
                worktreePair &&
                activeWorktreeSide && {
                  pair: worktreePair,
                  side: activeWorktreeSide,
                  views: changesByWorktree,
                  refresh: relatedChanges.refresh,
                }
              }
            />
          )
        : undefined,
    fileChangesPreview: !!retainedChangesPreview,
    fileTabRequest: outputFiles.request,
    renderFile: ({ target, visible }) => {
      if (!('messageId' in target)) return outputFiles.renderFile({ target });
      if (!state || !selection || !visible || selection.permissionUnavailable) return null;
      const message = messagesById.get(target.messageId);
      if (target.storeId !== selection.storeId || target.sessionId !== selection.session.id)
        return null;
      const body = message && !message.deferredText ? planReadDocument(message.content) : undefined;
      return (
        <section className="native-file-preview" aria-label={`预览 ${target.name}`}>
          <div className="native-file-preview-viewport native-plan-read-document">
            {target.writeExecution && toolFileReadAvailable ? (
              <NativeExecutionResultRead
                key={JSON.stringify([replyDisplayScope, target.writeExecution])}
                bridge={bridge}
                generation={state.generation}
                viewSelection={selection.viewSelection ?? selection.viewGeneration}
                historyEpoch={state.historyEpoch ?? 0}
                executionId={target.writeExecution.id}
                resultRevision={target.writeExecution.resultRevision}
                model={false}
                planMessageId={target.messageId}
              />
            ) : message?.deferredText && !target.writeExecution ? (
              <NativeMessageText
                key={JSON.stringify([replyDisplayScope, message.id, message.deferredText.sha256])}
                bridge={bridge}
                generation={state.generation}
                viewSelection={selection.viewSelection ?? selection.viewGeneration}
                historyEpoch={state.historyEpoch ?? 0}
                storeId={selection.storeId}
                message={message}
                available={toolFileReadAvailable}
                projectText={planReadDocument}
                readOnOpen
              />
            ) : body !== undefined ? (
              <pre className="tool-detail">{body}</pre>
            ) : (
              <p role="status">无法读取已保存的计划。</p>
            )}
          </div>
        </section>
      );
    },
    closeFile: outputFiles.closeFile,
    renderTurnOutputs: outputFiles.renderTurnOutputs,
    environmentInformation: environment.hasCard
      ? (openChanges, closeButton) =>
          environment.card(
            <SessionSummaryOverview
              environment={
                summaryWorkspace
                  ? {
                      location: state?.localFileReferences ? '本机' : undefined,
                      project: summaryWorkspace.name,
                      path: summaryDirectoryPath,
                    }
                  : undefined
              }
              onOpenFolder={openSummaryFolder}
              context={displayedContextUsage}
              contextPending={contextUsageLoading || (!displayedSelection && !cachedComposer)}
              {...summaryChanges}
              changeRows={summaryWorktrees?.map((row) => ({
                ...row,
                onOpenChanges:
                  displayedSelection && openChanges
                    ? () => {
                        if (row.active) return;
                        setWorktreeChoice({ scope: worktreeChoiceScope, side: row.id });
                        openChanges();
                      }
                    : undefined,
              }))}
              onOpenChanges={displayedSelection ? openChanges : undefined}
            />,
            closeButton,
          )
      : undefined,
    onEnvironmentVisibilityChange: onEnvironmentVisibilityChange,
    onWorkspaceChangesVisibilityChange: setWorkspaceChangesVisible,
  } satisfies Partial<SessionPageProps>;
}
