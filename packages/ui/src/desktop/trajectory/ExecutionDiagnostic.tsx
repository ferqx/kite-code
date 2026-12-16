import type { TrajectoryDiagnostic, TrajectoryEvent } from '@kite-ai/trajectory';
import { displayText, useTranslation } from '../i18n';

const stages: Record<TrajectoryDiagnostic['stage'], string> = {
  get authorization() {
    return displayText('content', 'authorization');
  },
  get dispatch() {
    return displayText('content', 'dispatch');
  },
  get target() {
    return displayText('content', 'locateWindowOrControl');
  },
  get observe() {
    return displayText('content', 'readInterface');
  },
  get validate() {
    return displayText('content', 'checkTarget');
  },
  get input() {
    return displayText('content', 'enterText');
  },
  get save() {
    return displayText('content', 'requestSave');
  },
  get verify() {
    return displayText('content', 'verifyResult');
  },
  get execute() {
    return displayText('content', 'execute');
  },
};
const reasons: Partial<Record<NonNullable<TrajectoryDiagnostic['reason']>, string>> = {
  get interface_changed() {
    return displayText('content', 'interfaceChangedActorUnknown');
  },
  get user_active() {
    return displayText('content', 'appInForegroundBackgroundEditingStopped');
  },
  get snapshot_required() {
    return displayText('content', 'invalidWindowStateObserveAgain');
  },
  get file_identity_changed() {
    return displayText('content', 'fileIdentityAttributesOrContentChanged');
  },
  get file_metadata_changed() {
    return displayText('content', 'metadataChangeUnverified');
  },
  get editor_content_changed() {
    return displayText('content', 'editorTextDiffersFromExpected');
  },
  get document_changed() {
    return displayText('content', 'documentStateChanged');
  },
  get document_mismatch() {
    return displayText('content', 'windowDocumentPathDiffersFromTarget');
  },
  get permission_denied() {
    return displayText('content', 'permissionDeniedCommandNotSent');
  },
  get policy_denied() {
    return displayText('content', 'backgroundPolicyDeniedAction');
  },
  get window_close_denied() {
    return displayText('content', 'regularClicksCannotCloseAppWindows');
  },
  get window_not_found() {
    return displayText('content', 'windowNotFound');
  },
  get ambiguous_target() {
    return displayText('content', 'multipleMatchingTargets');
  },
  get control_not_found() {
    return displayText('content', 'controlNotFound');
  },
  get stale_reference() {
    return displayText('content', 'controlReferenceExpired');
  },
  get not_running() {
    return displayText('content', 'appNotRunning');
  },
  get unsupported_operation() {
    return displayText('content', 'unsupportedPlatformAction');
  },
  get action_failed() {
    return displayText('content', 'accessibilityActionIncomplete');
  },
  get timeout() {
    return displayText('content', 'desktopTimeoutOutcomeUncertain');
  },
  get invalid_receipt() {
    return displayText('content', 'invalidDesktopReceipt');
  },
  get saved_content_mismatch() {
    return displayText('content', 'diskDiffersFromEditorSaveUnconfirmed');
  },
  get invalid_arguments() {
    return displayText('content', 'commandArgumentsRejected');
  },
  get native_save_unconfirmed() {
    return displayText('content', 'nativeSaveUnconfirmed');
  },
  get save_menu_unavailable() {
    return displayText('content', 'saveMenuUnavailable');
  },
  get missing_output() {
    return displayText('content', 'incompleteReceipt');
  },
};
export function ExecutionDiagnostic({ event }: { event?: TrajectoryEvent }) {
  const localize = useTranslation('content');

  if (event?.kind !== 'job' || !event.attributes.diagnostic) return null;
  const d = event.attributes.diagnostic;
  const authorization = {
    reused: localize('reuseAuthorization'),
    reviewed: localize('reviewed'),
    direct: localize('authorized'),
    unknown: localize('notRecorded'),
  }[d.authorization];
  return (
    <details key={event.eventId}>
      <summary>
        {localize('diagnostics')} {stages[d.stage]}
        {d.reason ? ' · ' + d.reason : ''}
      </summary>
      {d.reason && reasons[d.reason] && <p>{reasons[d.reason]}</p>}
      <dl className="trajectory-metadata">
        <dt>{localize('action')}</dt>
        <dd>
          {d.adapter === 'desktop' ? localize('desktopApp') : 'Shell'} {d.action}
        </dd>
        <dt>{localize('authorization')}</dt>
        <dd>
          {authorization} {d.mode}
        </dd>
        {d.accessibility && (
          <>
            <dt>{localize('accessibility')}</dt>
            <dd>
              {
                {
                  granted: localize('allowed'),
                  denied: localize('notAllowed'),
                  unknown: localize('unknown'),
                }[d.accessibility]
              }
            </dd>
          </>
        )}
        {d.windows !== undefined && (
          <>
            <dt>{localize('candidateWindows')}</dt>
            <dd>{d.windows}</dd>
          </>
        )}
        {d.buttons !== undefined && (
          <>
            <dt>{localize('returnedButtons')}</dt>
            <dd>{d.buttons}</dd>
          </>
        )}
        {d.fields !== undefined && (
          <>
            <dt>{localize('inputField')}</dt>
            <dd>{d.fields}</dd>
          </>
        )}
        {d.attempted !== undefined && (
          <>
            <dt>{localize('executionDiagnosticAction')}</dt>
            <dd>{d.attempted ? localize('attemptedEffectsPossible') : localize('notExecuted')}</dd>
          </>
        )}
        {d.operation && (
          <>
            <dt>{localize('underlyingAction')}</dt>
            <dd>{d.operation}</dd>
          </>
        )}
        {d.retry && (
          <>
            <dt>{localize('retryGuidance')}</dt>
            <dd>
              {
                {
                  safe: localize('retryAfterObservingAgain'),
                  unsafe: localize('cannotRetry'),
                  unknown: localize('unconfirmed'),
                }[d.retry]
              }
            </dd>
          </>
        )}
        {d.delivery && (
          <>
            <dt>{localize('delivery')}</dt>
            <dd>{d.delivery}</dd>
          </>
        )}
        {d.verification && (
          <>
            <dt>{localize('validation')}</dt>
            <dd>
              {
                {
                  disk_verified: localize('diskAndEditorMatch'),
                  editor_readback: localize('editorVerifiedReadFileSeparately'),
                  save_requested: localize('saveRequestedFileUnchecked'),
                  unconfirmed: localize('unconfirmed'),
                }[d.verification]
              }
            </dd>
          </>
        )}
        {d.exitCode !== undefined && (
          <>
            <dt>{localize('exitCode')}</dt>
            <dd>{d.exitCode}</dd>
          </>
        )}
        <dt>{localize('environment')}</dt>
        <dd>
          {d.platform} {d.arch}
          {d.kernelMajor !== undefined ? localize('kernel') + d.kernelMajor : ''}
        </dd>
      </dl>
    </details>
  );
}
