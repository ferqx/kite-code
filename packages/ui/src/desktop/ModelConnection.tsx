import { AiCloud01Icon, ArrowDown01Icon } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import {
  AnimatedCollapsibleContent,
  Collapsible,
  CollapsibleTrigger,
} from './components/ui/collapsible';
import { TraceIcon, TraceLine, TraceTitle } from './components/ui/trace';
import { useTranslation } from './i18n';
import { cn } from './lib/utils';
import { ToolGlyphIcon } from './ToolMessageIcon';
import type { Message } from './types';
import { Button } from './ui';

export function ModelConnection({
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

  const failure = message.modelReconnectCause ?? message.modelConnectionFailure;
  const failureDetailsLabel = uiText('details', [message.title ?? uiText('reconnectionFailed')]);
  const running = !message.settled && message.status === 'running' && !message.executionUnconfirmed;
  const content = (
    <>
      <TraceIcon className="tool-activity-marker-icon">
        {message.modelReconnectTurnId ? (
          <ToolGlyphIcon className="tool-activity-kind-icon" kind="reconnect" moving={running} />
        ) : (
          <HugeiconsIcon className="tool-activity-kind-icon" icon={AiCloud01Icon} />
        )}
      </TraceIcon>
      <TraceTitle className="tool-label">
        {[message.title, message.text].filter(Boolean).join(' · ')}
      </TraceTitle>
      {failure && (
        <HugeiconsIcon
          className="tool-activity-chevron"
          icon={ArrowDown01Icon}
          data-icon="inline-end"
          aria-hidden="true"
        />
      )}
    </>
  );
  return (
    <Collapsible asChild open={!!failure && expanded} onOpenChange={onToggle}>
      <article
        className={cn('message tool-activity model-connection', { 'is-running': running })}
        data-status={message.status}
        data-restored-expanded={restoredExpanded || undefined}
      >
        {failure ? (
          <CollapsibleTrigger asChild>
            <TraceLine
              asChild
              className="tool-activity-summary"
              status={running ? 'running' : undefined}
            >
              <Button
                variant="ghost"
                aria-label={`${expanded ? uiText('collapse') : uiText('expand')}${failureDetailsLabel}`}
              >
                {content}
              </Button>
            </TraceLine>
          </CollapsibleTrigger>
        ) : (
          <TraceLine
            className="tool-activity-summary"
            role="status"
            status={running ? 'running' : undefined}
          >
            {content}
          </TraceLine>
        )}
        {failure && (
          <AnimatedCollapsibleContent className="tool-activity-content">
            <section className="turn-failure-details" aria-label={failureDetailsLabel}>
              <p>{failure.description}</p>
              {failure.suggestion && <p>{failure.suggestion}</p>}
            </section>
          </AnimatedCollapsibleContent>
        )}
      </article>
    </Collapsible>
  );
}
