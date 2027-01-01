import { displayText } from './i18n';
import { computerTargetLabel } from './tool-activity-labels';
import { canDisplayToolOutcome } from './tool-receipt-display';
import type { Message } from './types';

export function isComputerStep(message: Message | undefined) {
  return (
    !!message &&
    message.role === 'tool' &&
    message.toolName === 'computer_execute' &&
    !!message.computerScript &&
    !!message.target &&
    (!message.approval ||
      message.approval.state === 'approved' ||
      (message.approval.source === 'auto' &&
        !message.settled &&
        (message.approval.state === 'checking' || message.approval.state === 'reviewing'))) &&
    !message.toolStopping &&
    !message.decisionRefresh &&
    // The host keeps the verified request during live-to-receipt handoff.
    // An actual unknown outcome has its own recovery row.
    ((message.executionUnconfirmed && message.status === undefined) ||
      message.status === 'queued' ||
      message.status === 'running' ||
      (message.status === 'completed' && message.dispatchCommitted !== false))
  );
}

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

export function computerDeliveryLabel(step: Message) {
  if (
    step.status !== 'completed' ||
    !step.settled ||
    !canDisplayToolOutcome(step) ||
    step.dispatchCommitted === false ||
    step.computerAction?.kind !== 'click' ||
    step.computerAction.windowReceipt?.kind !== 'delivered'
  )
    return;
  const label = displayText('activity', 'computerEffectUnconfirmed');
  return step.computerRechecked
    ? [label, displayText('activity', 'computerWindowRechecked')].join(' · ')
    : label;
}

export function computerToolPresentation(step: Message) {
  if (!isComputerStep(step)) return;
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
        return displayText('activity', 'computerNone');
      case 'doubleClick':
        return displayText('activity', 'computerDoubleClick', [target]);
      case 'rightClick':
        return displayText('activity', 'computerRightClick', [target]);
      case 'scroll':
        return displayText('activity', 'computerScroll', [target]);
      case 'press':
        return displayText('activity', 'computerPress', [target]);
      case 'wait':
        return displayText('activity', 'computerWait', [target]);
      case 'drag':
        return displayText('activity', 'computerDrag', [target]);
      case 'point':
        return displayText('activity', 'computerPoint', [target]);
      case 'click':
        return displayText('activity', 'computerClick', [target]);
      case 'setValue':
        return displayText('activity', 'computerSet', [target]);
      case 'launch':
        return displayText('activity', 'computerLaunch', [target]);
      case 'status':
        return displayText('activity', 'computerAccess');
      case 'save':
        return displayText('activity', 'computerSave', [target]);
      case 'open':
        return displayText('activity', 'computerOpen', [target]);
      case 'snapshot':
        return displayText('activity', 'computerSnapshot', [target]);
      default:
        return undefined;
    }
  }
  const fact = observed();
  const intent = step.computerDescription?.trim();
  const description =
    action?.kind === 'none' ? fact : intent || fact || computerTargetLabel(step.target);
  return {
    title: (
      <>
        {displayText('activity', 'computerOperation')}{' '}
        <bdi
          title={
            intent && description === intent
              ? displayText('activity', 'computerIntent', [intent])
              : undefined
          }
        >
          {description}
        </bdi>
      </>
    ),
    observed: action?.kind === 'save' && intent ? fact : undefined,
    renderResult: result
      ? () => (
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
      : undefined,
  };
}
