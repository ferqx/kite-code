import { ArrowDown01Icon } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { useId } from 'react';
import { Button } from './components/ui/button';
import {
  TraceCollapsible,
  TraceCollapsibleTrigger,
  TraceIcon,
  TraceLine,
  TraceTitle,
} from './components/ui/trace';
import { DeferredProcessContent } from './DeferredProcessContent';
import { useTranslation } from './i18n';
import { ToolMessageIcon } from './ToolMessageIcon';
import { approvalLabel, computerTargetLabel, ToolApproval } from './tool-activity-labels';
import { canDisplayToolOutcome } from './tool-receipt-display';
import type { Message } from './types';

function completedResult(step: Message) {
  if (step.status !== 'completed' || !canDisplayToolOutcome(step)) return;
  try {
    const result = JSON.parse(step.text);
    if (typeof result?.output === 'string' && 'value' in result && Number.isInteger(result.actions))
      return result as { output: string; value: unknown };
  } catch {
    // Partial or unavailable receipts cannot be displayed as script results.
  }
  return undefined;
}

function scriptValue(value: unknown) {
  return typeof value === 'string' && value.length ? value : JSON.stringify(value, null, 2);
}

export function ComputerToolStep({
  step,
  open,
  onToggle,
}: {
  step: Message;
  open: boolean;
  onToggle: (open: boolean) => void;
}) {
  const t = useTranslation('activity');
  const result = completedResult(step);
  const action = result && step.computerAction;
  function observed() {
    if (!action) return undefined;
    const { kind } = action;
    const target =
      kind === 'launch' || kind === 'snapshot'
        ? computerTargetLabel(action.target)!
        : action.target;
    switch (kind) {
      case 'none':
        return t('computerNone');
      case 'doubleClick':
        return t('computerDoubleClick', [target]);
      case 'rightClick':
        return t('computerRightClick', [target]);
      case 'scroll':
        return t('computerScroll', [target]);
      case 'press':
        return t('computerPress', [target]);
      case 'wait':
        return t('computerWait', [target]);
      case 'drag':
        return t('computerDrag', [target]);
      case 'point':
        return t('computerPoint', [target]);
      case 'click':
        return t('computerClick', [target]);
      case 'setValue':
        return t('computerSet', [target]);
      case 'launch':
        return t('computerLaunch', [target]);
      case 'status':
        return t('computerAccess');
      case 'save':
        return t('computerSave', [target]);
      case 'open':
        return t('computerOpen', [target]);
      case 'snapshot':
        return t('computerSnapshot', [target]);
      default:
        return undefined;
    }
  }
  const fact = observed();
  const intent = step.computerDescription?.trim();
  const approval = approvalLabel(step);
  const description =
    action?.kind === 'none' ? fact : intent || fact || computerTargetLabel(step.target);
  const panelId = useId();
  const expanded = !!result && open;
  const heading = (
    <>
      <TraceIcon>
        <ToolMessageIcon message={step} />
      </TraceIcon>
      <TraceTitle>
        {t('computerOperation')}{' '}
        <bdi title={intent && description === intent ? t('computerIntent', [intent]) : undefined}>
          {description}
        </bdi>
      </TraceTitle>
      {approval && <ToolApproval message={step} label={approval} insideSummary={!!result} />}
      {action?.kind === 'save' && intent && <span className="computer-tool-observed">{fact}</span>}
      {result && (
        <TraceIcon className="tool-activity-chevron">
          <HugeiconsIcon icon={ArrowDown01Icon} />
        </TraceIcon>
      )}
    </>
  );
  return (
    <TraceCollapsible
      className="computer-tool-step tool-activity"
      open={expanded}
      onOpenChange={onToggle}
    >
      {result ? (
        <TraceCollapsibleTrigger asChild aria-controls={panelId}>
          <TraceLine asChild className="tool-activity-summary">
            <Button variant="ghost" className="computer-tool-trigger">
              {heading}
            </Button>
          </TraceLine>
        </TraceCollapsibleTrigger>
      ) : (
        <TraceLine
          className="tool-activity-summary"
          status={!step.settled && !step.executionUnconfirmed ? 'running' : undefined}
        >
          {heading}
        </TraceLine>
      )}
      <DeferredProcessContent
        trace
        id={panelId}
        className="tool-activity-content"
        open={expanded}
        render={() =>
          result && (
            <>
              {result.output && result.value !== null && (
                <pre className="computer-tool-log" dir="auto">
                  {result.output}
                </pre>
              )}
              <pre className="computer-tool-result" dir="auto">
                {result.value === null && result.output ? result.output : scriptValue(result.value)}
              </pre>
            </>
          )
        }
      />
    </TraceCollapsible>
  );
}
