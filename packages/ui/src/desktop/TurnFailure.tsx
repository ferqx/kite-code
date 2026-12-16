import {
  ArrowDown01Icon,
  InformationCircleIcon,
  TriangleAlertIcon,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { Alert, AlertDescription } from './components/ui/alert';
import {
  AnimatedCollapsibleContent,
  Collapsible,
  CollapsibleTrigger,
} from './components/ui/collapsible';
import { Marker, MarkerContent, MarkerIcon } from './components/ui/marker';
import { useDesktopDiagnostics } from './diagnostics';
import { displayText, useTranslation } from './i18n';
import type { Message } from './types';
import { Button } from './ui';

const OUTCOME_LABELS = {
  get completed() {
    return displayText('activity', 'completed');
  },
  get aborted() {
    return displayText('activity', 'aborted');
  },
  get blocked() {
    return displayText('activity', 'executionBlocked');
  },
  get unknown() {
    return displayText('activity', 'resultUnverified');
  },
  get budget_exhausted() {
    return displayText('activity', 'executionQuotaExhausted');
  },
  get resource_saturated() {
    return displayText('activity', 'executionResourcesUnavailable');
  },
};
const RECOVERY_LABELS = {
  get none() {
    return displayText('activity', 'noNextStepsProvided');
  },
  get retry() {
    return displayText('activity', 'retryAvailable');
  },
  get reconcile() {
    return displayText('activity', 'verifyStatusAndResultFirst');
  },
  get new_run() {
    return displayText('activity', 'checkTheCauseBeforeStartingANew');
  },
  get operator_action() {
    return displayText('activity', 'resolveConfigurationOrServiceIssuesFirst');
  },
};

/** Exceptions are alerts, independent of chat messages and Tool execution records. */
export function TurnFailure({
  message,
  expanded = false,
  onToggle,
  restoredExpanded,
}: {
  message: Message;
  expanded?: boolean;
  onToggle: (open: boolean) => void;
  restoredExpanded?: boolean;
}) {
  const uiText = useTranslation('activity');

  const summary = message.failure?.summary || uiText('turnEndedUnexpectedly');
  const diagnostics = useDesktopDiagnostics();
  const detail = message.text || uiText('noVerifiedErrorCauseCheckTheModel');
  const outcome = message.failure?.outcome;
  if (!diagnostics)
    return (
      <Alert className="turn-failure" aria-label={summary}>
        <HugeiconsIcon icon={InformationCircleIcon} aria-hidden="true" />
        <AlertDescription>{detail}</AlertDescription>
      </Alert>
    );
  return (
    <Collapsible asChild open={expanded} onOpenChange={onToggle}>
      <article
        className="message tool-activity turn-failure"
        data-restored-expanded={restoredExpanded || undefined}
        aria-label={uiText('replyFailed')}
      >
        <CollapsibleTrigger asChild>
          <Marker asChild className="tool-activity-summary">
            <Button
              variant="ghost"
              aria-label={uiText('replyFailure', [
                expanded ? uiText('collapse') : uiText('expand'),
                summary,
              ])}
            >
              <MarkerIcon className="tool-activity-marker-icon">
                <HugeiconsIcon className="tool-activity-kind-icon" icon={TriangleAlertIcon} />
              </MarkerIcon>
              <MarkerContent className="tool-activity-marker-content">
                <span className="tool-activity-title tool-label">{uiText('replyFailed')}</span>
                <span className="tool-step-preview" title={summary}>
                  {summary}
                </span>
              </MarkerContent>
              <HugeiconsIcon
                className="tool-activity-chevron"
                icon={ArrowDown01Icon}
                data-icon="inline-end"
                aria-hidden="true"
              />
            </Button>
          </Marker>
        </CollapsibleTrigger>
        <AnimatedCollapsibleContent className="tool-activity-content">
          <section className="turn-failure-details" aria-label={uiText('replyFailureDetails')}>
            <p>{diagnostics ? detail : detail.replace(/\s*\n+\s*/g, ' ')}</p>
            {diagnostics && (message.failure?.reasonCode || outcome) && (
              <dl>
                {message.failure?.reasonCode && (
                  <>
                    <dt>{uiText('reasonCode')}</dt>
                    <dd>
                      <code>{message.failure.reasonCode}</code>
                    </dd>
                  </>
                )}
                {outcome && (
                  <>
                    <dt>{uiText('result')}</dt>
                    <dd>{OUTCOME_LABELS[outcome.status]}</dd>
                    <dt>{uiText('retryDirectly')}</dt>
                    <dd>
                      {outcome.safeRetry
                        ? uiText('allow')
                        : uiText('safetyUnconfirmedCheckCauseFirst')}
                    </dd>
                    <dt>{uiText('nextSteps')}</dt>
                    <dd>{RECOVERY_LABELS[outcome.recoveryEntry]}</dd>
                  </>
                )}
              </dl>
            )}
          </section>
        </AnimatedCollapsibleContent>
      </article>
    </Collapsible>
  );
}
