import { Button } from '@kite-ai/ui/desktop';
import { displayText, useTranslation } from '@kite-ai/ui/desktop/messages';
import { NativeStartupFrame } from './native-startup-frame';

function startupMessage(error: string | undefined): string | undefined {
  switch (error) {
    case 'owner_busy':
    case 'startup_file_busy':
      return displayText('native', 'startupFileBusy');
    case 'startup_access_denied':
      return displayText('native', 'startupAccessDenied');
    case 'windows_path_security_denied':
      return displayText('native', 'startupSecurityCheckFailed');
    case 'windows_access_unavailable':
      return displayText('activity', 'cannotAccessStartupFilesCloseProgramsThat');
    case 'startup_timeout':
    case 'connection_timeout':
      return displayText('activity', 'localServiceNotReadyYet');
    case 'bootstrap_channel_closed':
    case 'service_process_failed':
      return displayText('activity', 'localServiceFailedToStart');
    default:
      return error;
  }
}

/** Retained kite-desktop startup presentation; readiness belongs to the current Native caller. */
export function NativeStartup({
  phase,
  error,
  diagnosticSaveError,
  onSaveDiagnostic,
  onRetry,
}: {
  phase: 'loading' | 'failed';
  error?: string;
  diagnosticSaveError?: string;
  onSaveDiagnostic?: () => void;
  onRetry?: () => void;
}) {
  const uiText = useTranslation('activity');

  return (
    <NativeStartupFrame loading={phase === 'loading'}>
      {phase === 'failed' && (
        <>
          <p role="alert">
            {uiText('startupIncomplete')}
            {startupMessage(error)}
          </p>
          {onSaveDiagnostic && (
            <Button onClick={onSaveDiagnostic}>{uiText('saveDiagnostics')}</Button>
          )}
          {diagnosticSaveError && <p role="alert">{diagnosticSaveError}</p>}
          {onRetry && <Button onClick={onRetry}>{uiText('tryAgain')}</Button>}
        </>
      )}
    </NativeStartupFrame>
  );
}
