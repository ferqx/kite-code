import { SidebarContextMenuHost } from '@kite-ai/ui/desktop';
import { DesktopLabels, useTranslation } from '@kite-ai/ui/desktop/messages';
import { createPageOptions } from './desktop/create-page-options';
import { renderDesktopWindow } from './desktop/render-desktop-window';
import { renderSessionPage } from './desktop/render-session-page';
import { useConversationInput } from './desktop/use-conversation-input';
import { useConversationSummary } from './desktop/use-conversation-summary';
import { useDesktopNavigation } from './desktop/use-desktop-navigation';
import { useDesktopState } from './desktop/use-desktop-state';
import { useDesktopWorkspace } from './desktop/use-desktop-workspace';
import { useFirstSubmission } from './desktop/use-first-submission';
import { useMessagePresentation } from './desktop/use-message-presentation';
import { useSessionSelection } from './desktop/use-session-selection';
import { useTranscript } from './desktop/use-transcript';
import type { NativeBridge } from './native-bridge';
import type { NativeBrowserBridge } from './native-browser-bridge';
import { NativeDiagnosticsProvider } from './native-diagnostics';
import { NativeImageGalleryProvider } from './native-image-gallery';
import { NativeStartup } from './native-startup';
import { NativeWindowFrame } from './native-window-frame';

export function NativeDesktop({
  testDiagnostics = false,
  nativeWindow = false,
}: {
  testDiagnostics?: boolean;
  nativeWindow?: boolean;
} = {}) {
  const uiText = useTranslation('activity');

  const bridge = window.kiteNative;
  return bridge ? (
    <NativeDiagnosticsProvider enabled={testDiagnostics}>
      <NativeImageGalleryProvider nativeWindow={nativeWindow}>
        <SidebarContextMenuHost value={bridge.showSidebarContextMenu}>
          <DesktopLabels>
            <NativeDesktopContent bridge={bridge} nativeWindow={nativeWindow} />
          </DesktopLabels>
        </SidebarContextMenuHost>
      </NativeImageGalleryProvider>
    </NativeDiagnosticsProvider>
  ) : nativeWindow ? (
    <NativeWindowFrame showHeader={false}>
      <NativeStartup phase="failed" error={uiText('nativeBridgeUnavailableCheckClientResources')} />
    </NativeWindowFrame>
  ) : (
    <NativeStartup phase="failed" error={uiText('nativeBridgeUnavailableCheckClientResources')} />
  );
}

function NativeDesktopContent({
  bridge,
  nativeWindow,
}: {
  bridge: NativeBridge &
    Partial<import('./native-bridge').NativeStartupBridge> &
    Partial<import('./native-bridge').NativeWindowBridge> &
    Partial<NativeBrowserBridge>;
  nativeWindow: boolean;
}) {
  const uiText = useTranslation('activity');

  const copy = useTranslation('common');
  const desktopState = useDesktopState(
    {
      bridge,
      nativeWindow,
    },
    () => sessionSelection,
    () => navigationActions,
  );
  const sessionSelection = useSessionSelection(
    desktopState,
    () => workspaceView,
    () => navigationActions,
    () => firstSubmissionFlow,
  );
  const workspaceView = useDesktopWorkspace(
    desktopState,
    sessionSelection,
    () => conversationSummary,
    () => navigationActions,
    () => firstSubmissionFlow,
  );
  const conversationSummary = useConversationSummary(
    desktopState,
    sessionSelection,
    workspaceView,
    () => firstSubmissionFlow,
  );
  const navigationActions = useDesktopNavigation(
    desktopState,
    sessionSelection,
    workspaceView,
    () => firstSubmissionFlow,
    () => transcriptView,
    () => messagePresentation,
    () => pageOptions,
  );
  const firstSubmissionFlow = useFirstSubmission(
    desktopState,
    sessionSelection,
    workspaceView,
    conversationSummary,
    navigationActions,
    () => messagePresentation,
  );
  const conversationInput = useConversationInput(
    desktopState,
    sessionSelection,
    workspaceView,
    conversationSummary,
    navigationActions,
    firstSubmissionFlow,
    () => pageOptions,
  );
  const transcriptView = useTranscript(
    desktopState,
    sessionSelection,
    workspaceView,
    conversationSummary,
    navigationActions,
    conversationInput,
  );
  const messagePresentation = useMessagePresentation(
    desktopState,
    sessionSelection,
    workspaceView,
    conversationSummary,
    navigationActions,
    firstSubmissionFlow,
    conversationInput,
    transcriptView,
  );
  const {
    startup,
    startupError,
    diagnosticSaveError,
    diagnosticAvailable,
    setDiagnosticSaveError,
    startupAttempt,
    startupPhase,
    startupAttemptRef,
    startupDirectoryUnavailable,
    setError,
    setStartupError,
    setDiagnosticAvailable,
    setStartup,
    setStartupAttempt,
  } = desktopState;
  if (startup !== 'ready')
    return messagePresentation.windowFrame(
      <NativeStartup
        phase={startup}
        error={startupError}
        diagnosticSaveError={diagnosticSaveError}
        onSaveDiagnostic={
          diagnosticAvailable
            ? () => {
                setDiagnosticSaveError('');
                const attempt = startupAttempt;
                void bridge.saveStartupDiagnostic?.().catch(() => {
                  if (startupPhase.current === 'failed' && attempt === startupAttemptRef.current)
                    setDiagnosticSaveError(uiText('cannotSaveStartupDiagnosticsRetryWithAnother'));
                });
              }
            : undefined
        }
        onRetry={
          bridge
            ? () => {
                if (startupPhase.current !== 'failed') return;
                startupDirectoryUnavailable.current = false;
                startupPhase.current = 'loading';
                startupAttemptRef.current++;
                setError('');
                setStartupError('');
                setDiagnosticAvailable(false);
                setDiagnosticSaveError('');
                setStartup('loading');
                setStartupAttempt((attempt) => attempt + 1);
              }
            : undefined
        }
      />,
    );

  const pageOptions = createPageOptions(desktopState, workspaceView, conversationInput);
  const sessionElement = renderSessionPage(
    copy,
    desktopState,
    sessionSelection,
    workspaceView,
    conversationSummary,
    navigationActions,
    firstSubmissionFlow,
    conversationInput,
    transcriptView,
    messagePresentation,
    pageOptions,
  );
  return renderDesktopWindow(
    desktopState,
    sessionSelection,
    workspaceView,
    navigationActions,
    messagePresentation,
    pageOptions,
    sessionElement,
  );
}

export { nativeRootInteractionBlocksComposer } from './desktop/shared';
