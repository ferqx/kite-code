import {
  ArrowDown01Icon,
  ArrowDown02Icon,
  Mail01Icon,
  ReduceParagraphIcon,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { useMessageScroller } from '@shadcn/react/message-scroller';
import {
  type ComponentProps,
  createContext,
  memo,
  type ReactNode,
  type RefObject,
  useContext,
  useEffect,
  useId,
  useImperativeHandle,
  useRef,
  useState,
} from 'react';
import { ConversationTimerContext, useConversationReadActive } from '../../conversation-activity';
import { ChildAgentIcon } from '../ApprovalHeader';
import {
  ChildAgentIconStrip,
  ChildAgentStatusButton,
  formatChildAgentNames,
} from '../ChildAgentCreationLine';
import { CodeCopyEligibilityContext } from '../clipboard';
import { NativeButton } from '../components/ui/button';
import { Collapsible, CollapsibleTrigger } from '../components/ui/collapsible';
import { ScrollArea } from '../components/ui/scroll-area';
import {
  Trace,
  TraceCollapsible,
  TraceCollapsibleTrigger,
  TraceDescription,
  TraceIcon,
  TraceLine,
  TraceTitle,
} from '../components/ui/trace';
import type { ConversationRowLayout, ConversationScrollAnchor } from '../conversation-window';
import { DeferredProcessContent } from '../DeferredProcessContent';
import { displayText, useLanguage, useTranslation } from '../i18n';

import { cn } from '../lib/utils';
import { MessageContent } from '../MessageContent';
import { MessageCopyButton, type MessageCopyRole } from '../MessageCopyButton';
import { ModelConnection } from '../ModelConnection';
import { formatMessageTime } from '../message-time';
import { PromptMarkdown } from '../PromptMarkdown';
import { statusLabel } from '../status';
import { childAgentStatusLabels, ToolActivity } from '../ToolActivity';
import { TurnFailure } from '../TurnFailure';
import { formatTokenQuantity } from '../token-quantity';
import type { Message, TurnActivity } from '../types';
import { Button } from '../ui';

export interface ReadingState {
  top: number;
  follow: boolean;
  expanded: Record<string, boolean>;
  anchor?: ConversationScrollAnchor;
  rowLayout?: ConversationRowLayout;
}

export interface ToolActivityState {
  aggregate?: boolean;
  inTrace?: boolean;
  directTraceDetails?: boolean;
  traceSummaryTitle?: string;
  parentDisclosureOpen?: boolean;
  expanded?: boolean;
  defaultImageOpen?: boolean;
  activityId: string;
  restoredExpanded: ReadonlySet<string>;
  expandedItems: Readonly<Record<string, boolean>>;
  onToggle: (open: boolean) => void;
  onToggleItem: (id: string, open: boolean) => void;
}

export type TraceProcessPresentation = {
  open: boolean;
  liveProcess?: boolean;
  liveReply?: { key: string; headerVisible: boolean; runningLabel?: string };
};

export type RetainedEntry = {
  facts: readonly unknown[];
  content: ReactNode;
  turnStatus?: string;
  openTurns: string[];
  traceProcesses: Map<string, TraceProcessPresentation>;
};

export type SharedTurnSummary =
  | { kind: 'running'; startedAtMs?: number; timerUntilMs?: number; label: string }
  | { kind: 'elapsed'; duration?: number }
  | { kind: 'notice'; key: 'waiting' | 'stopping' | 'pending' | 'recoveryRequired' };

export function sameEntryFacts(before: readonly unknown[], after: readonly unknown[]) {
  return before.length === after.length && before.every((fact, i) => Object.is(fact, after[i]));
}
export function savedMessageSignature(cache: WeakMap<Message, string>, row: Message) {
  let signature = cache.get(row);
  if (signature === undefined) {
    signature = JSON.stringify(row);
    cache.set(row, signature);
  }
  return signature;
}

/** Only confirmed guidance shares its original Turn's process, including local sending. */
export function processTurnId(message: Message): string | undefined {
  if (
    message.role === 'user' &&
    (message.inputKind !== 'input.steer' ||
      message.delivery === 'failed' ||
      message.delivery === 'unknown')
  )
    return undefined;
  return message.turnId;
}

export function isNavigationMessage(message: Message) {
  return (
    message.role === 'user' && !message.inputKind && !message.agentMessage && !message.agentResult
  );
}

export function isTurnFailure(message: Message): boolean {
  return (
    message.role === 'system' &&
    (message.systemKind === 'turn_failure' ||
      (message.status === 'failed' && message.id === `failure:${message.turnId}`))
  );
}

export function isOngoingTurn(activity?: TurnActivity): boolean {
  return (
    !!activity &&
    [
      'creating_session',
      'preparing',
      'queued',
      'running',
      'waiting',
      'cancelling',
      'recovery_required',
    ].includes(activity.status)
  );
}

export function isLiveTurn(activity?: TurnActivity): boolean {
  return isOngoingTurn(activity) && !activity?.executionUnconfirmed;
}

export function isVisibleTool(message: Message): boolean {
  if (message.role !== 'tool') return false;
  if (message.presentationOwner) return false;
  if (message.presentation !== 'hidden') return true;
  return (
    message.status === 'failed' ||
    message.status === 'rejected' ||
    message.status === 'cancelled' ||
    message.status === 'unknown'
  );
}

function turnSeconds(milliseconds: number) {
  return Math.max(1, Math.ceil(milliseconds / 1000));
}

export function formatTurnElapsed(milliseconds: number): string {
  const totalSeconds = turnSeconds(milliseconds);
  const days = Math.floor(totalSeconds / 86_400);
  const hours = Math.floor((totalSeconds % 86_400) / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (days) return displayText('activity', 'dHMS', [days, hours, minutes, seconds]);
  if (hours) return displayText('activity', 'hMS', [hours, minutes, seconds]);
  if (minutes) return displayText('activity', 'mS', [minutes, seconds]);
  return displayText('activity', 's', [seconds]);
}

export function turnElapsedMilliseconds(
  startedAtMs?: number,
  endedAtMs?: number,
): number | undefined {
  if (
    startedAtMs === undefined ||
    endedAtMs === undefined ||
    !Number.isFinite(startedAtMs) ||
    !Number.isFinite(endedAtMs) ||
    endedAtMs < startedAtMs
  )
    return undefined;
  return endedAtMs - startedAtMs;
}

export const runningTurnLabel = () => displayText('activity', 'inProgress');
export const agentSummaryTurnLabel = () => displayText('activity', 'collectingSubagentResults');

// Allow a finish already in transit to settle before advancing the live label.
const TURN_TICK_GRACE_MS = 450;

export function RunningTurnStatus({
  startedAtMs,
  timerUntilMs,
  label = runningTurnLabel(),
  pendingLabel,
}: {
  startedAtMs?: number;
  timerUntilMs?: number;
  label?: string;
  pendingLabel?: string;
}) {
  const active = useConversationReadActive();
  const timerActive = useContext(ConversationTimerContext) ?? active;
  const [now, setNow] = useState(Date.now);
  const [expired, setExpired] = useState(false);
  const displayedAt = Math.max(startedAtMs ?? now, Math.min(now, timerUntilMs ?? Infinity));
  const elapsed = turnElapsedMilliseconds(startedAtMs, displayedAt);
  const hasClock = elapsed !== undefined;
  useEffect(() => {
    if (pendingLabel) {
      // The final text can precede its Run receipt by one store update.
      // Only a clock reading can be frozen. A bare running label would imply live activity.
      if (!hasClock) return;
      const timeout = setTimeout(() => setExpired(true), 120);
      return () => clearTimeout(timeout);
    }
    setExpired(false);
    if (!timerActive || startedAtMs === undefined || !Number.isFinite(startedAtMs)) return;
    let timeout: ReturnType<typeof setTimeout>;
    const deadline = timerUntilMs ?? Infinity;
    const tick = (initial = false) => {
      const current = Date.now();
      const sample = initial || current >= deadline ? current : current - TURN_TICK_GRACE_MS;
      setNow(sample);
      if (current >= deadline) return;
      const next = startedAtMs + turnSeconds(sample - startedAtMs) * 1000 + 1 + TURN_TICK_GRACE_MS;
      timeout = setTimeout(tick, Math.min(next, deadline) - current);
    };
    tick(true);
    return () => clearTimeout(timeout);
  }, [timerActive, startedAtMs, timerUntilMs, pendingLabel, hasClock]);
  if (pendingLabel && (expired || !hasClock))
    return <span className="agent-turn-status-label">{pendingLabel}</span>;
  return (
    <span
      className={
        pendingLabel ? 'agent-turn-status-label' : 'agent-turn-status-label agent-turn-running'
      }
    >
      <span role={pendingLabel ? undefined : 'status'}>{label}</span>
      {elapsed !== undefined && ` ${formatTurnElapsed(elapsed)}`}
    </span>
  );
}

export function TurnElapsed({
  startedAtMs,
  finishedAtMs,
  prefix,
}: {
  startedAtMs?: number;
  finishedAtMs?: number;
  prefix: string;
}) {
  const elapsed = turnElapsedMilliseconds(startedAtMs, finishedAtMs);
  if (elapsed === undefined) return null;
  return (
    <span>
      {prefix}
      {formatTurnElapsed(elapsed)}
    </span>
  );
}

export function TurnSummary({
  label,
  open,
  contentIds,
  children,
}: {
  label: string;
  open: boolean;
  contentIds?: string;
  children: ReactNode;
}) {
  const uiText = useTranslation('activity');

  return (
    <div className="agent-turn-summary-row">
      <CollapsibleTrigger asChild>
        <Button
          className="agent-turn-summary"
          variant="ghost"
          aria-label={uiText(open ? 'collapseTurnActivity' : 'expandTurnActivity', [label])}
          {...(contentIds ? { 'aria-controls': contentIds } : {})}
        >
          {children}
          <TraceIcon className="agent-turn-chevron" data-icon="inline-end">
            <HugeiconsIcon icon={ArrowDown01Icon} />
          </TraceIcon>
        </Button>
      </CollapsibleTrigger>
    </div>
  );
}

function AgentNoticeDisclosure({
  title,
  heading = title,
  description,
  ariaLabel,
  expanded,
  renderDetails,
}: {
  title: string;
  heading?: string;
  description?: string;
  ariaLabel?: string;
  expanded: boolean;
  renderDetails: () => ReactNode;
}) {
  const panelId = useId();
  return (
    <>
      <TraceCollapsibleTrigger asChild aria-controls={panelId}>
        <TraceLine asChild className="tool-activity-summary">
          <Button variant="ghost" aria-label={ariaLabel} title={title}>
            <TraceIcon className="tool-activity-marker-icon">
              <HugeiconsIcon icon={Mail01Icon} />
            </TraceIcon>
            <TraceTitle className="tool-label">{heading}</TraceTitle>
            {description && <TraceDescription>· {description}</TraceDescription>}
            <TraceIcon className="tool-activity-chevron">
              <HugeiconsIcon icon={ArrowDown01Icon} />
            </TraceIcon>
          </Button>
        </TraceLine>
      </TraceCollapsibleTrigger>
      <DeferredProcessContent
        trace
        id={panelId}
        className="tool-activity-content"
        open={expanded}
        render={renderDetails}
      />
    </>
  );
}

function childBatchReasonKey(
  outcome: 'succeeded' | 'failed' | 'cancelled' | 'outcome_unknown',
  reason?: string,
) {
  switch (outcome) {
    case 'failed':
      switch (reason) {
        case 'provider_request_failed':
          return 'childBatchProviderRequestFailed';
        case 'stream_incomplete':
        case 'model_response_incomplete':
          return 'childBatchModelResponseIncomplete';
        case 'model_context_limit':
          return 'childBatchModelContextLimit';
        case 'child_deadline_exceeded':
          return 'childBatchDeadlineExceeded';
        case 'step_limit':
          return 'childBatchStepLimit';
        case 'run_start_failed':
          return 'childBatchRunStartFailed';
        default:
          return 'childBatchFailureReasonUnrecorded';
      }
    case 'cancelled':
      switch (reason) {
        case 'execution_cancel':
        case 'cancel_requested':
          return 'childBatchExecutionCancelled';
        case 'child_deadline_exceeded':
          return 'childBatchDeadlineExceeded';
        default:
          return 'childBatchCancelReasonUnrecorded';
      }
    default:
      return undefined;
  }
}

export function ChildBatchSummaryNotice({
  messageId,
  summary,
  onOpenChild,
}: {
  messageId: string;
  summary: NonNullable<Message['childBatchSummary']>;
  onOpenChild?: (messageId: string, executionId: string) => void;
}) {
  const uiText = useTranslation('activity');
  const heading = uiText('childBatchTerminalSummary');
  const language = useLanguage();
  const number = new Intl.NumberFormat(language);
  const counts = Object.entries({
    succeeded: summary.counts.succeeded,
    failed: summary.counts.failed,
    cancelled: summary.counts.cancelled,
    outcome_unknown: summary.counts.outcome_unknown,
  })
    .filter(([, count]) => count > 0)
    .map(
      ([outcome, count]) =>
        `${childAgentStatusLabels[outcome as keyof typeof summary.counts]} ${number.format(count)}`,
    )
    .join(' · ');
  return (
    <article
      className="message tool-activity agent-result-group conversation-trace"
      aria-label={heading}
      data-message-id={messageId}
      data-child-batch-summary="true"
    >
      <Trace className="conversation-trace-steps">
        <TraceTitle>{heading}</TraceTitle>
        <TraceDescription>{counts}</TraceDescription>
        {summary.members.map(
          ({
            executionId,
            childSessionId,
            identity,
            name,
            outcome,
            content,
            contentTruncated,
            reason,
          }) => {
            const reasonKey = childBatchReasonKey(outcome, reason);
            return (
              <div key={executionId} data-child-batch-outcome={outcome}>
                <ChildAgentStatusButton
                  child={{
                    name: name || uiText('subagent'),
                    identity: identity ?? childSessionId,
                    status: outcome,
                    onOpen: onOpenChild ? () => onOpenChild(messageId, executionId) : undefined,
                  }}
                />
                {reasonKey && <TraceDescription>{uiText(reasonKey)}</TraceDescription>}
                {outcome === 'succeeded' && content && (
                  <div className="whitespace-pre-wrap break-words">
                    {contentTruncated && (
                      <TraceDescription>{uiText('childBatchResultExcerpt')}</TraceDescription>
                    )}
                    {content}
                  </div>
                )}
              </div>
            );
          },
        )}
      </Trace>
    </article>
  );
}

export function AgentResultNotice({
  messageId,
  result,
  opening,
  expanded,
  restoredExpanded,
  onToggle,
  onOpenChild,
}: {
  messageId: string;
  result: NonNullable<Message['agentResult']>;
  opening?: true;
  expanded: boolean;
  restoredExpanded: boolean;
  onToggle: (open: boolean) => void;
  onOpenChild?: (messageId: string, executionId: string) => void;
}) {
  const uiText = useTranslation('activity');

  const panelId = useId();
  const language = useLanguage();
  const members =
    result.members &&
    result.members.length > 1 &&
    new Set(result.members.map(({ executionId }) => executionId)).size === result.members.length &&
    result.members.some(
      (member) =>
        member.executionId === result.executionId &&
        member.childSessionId === result.childSessionId &&
        member.outcome === result.outcome,
    )
      ? result.members
      : undefined;
  const counts = new Map<string, number>();
  const positions = new Map<string, number>();
  for (const { name } of members ?? []) counts.set(name, (counts.get(name) ?? 0) + 1);
  const children = members?.map((member) => {
    const { name } = member;
    if (counts.get(name) === 1) return member;
    const position = (positions.get(name) ?? 0) + 1;
    positions.set(name, position);
    return { ...member, name: `${name || uiText('subagent')} #${position}` };
  });
  const received = result.outcome !== 'outcome_unknown';
  const outcomeLabel = childAgentStatusLabels[result.outcome];
  const heading = children
    ? formatChildAgentNames(
        children.map(({ name }) => name || uiText('subagent')),
        language,
      )
    : result.name || uiText('subagent');
  const child = { ...result, identity: result.identity ?? result.childSessionId };
  const unconfirmed =
    children?.filter((member) => member.outcome === 'outcome_unknown').length ?? 0;
  const receiptLabel =
    children && unconfirmed > 0 ? uiText('someAgentResultsUnconfirmed') : uiText('reportReceived');
  const openingLabel = children
    ? unconfirmed
      ? receiptLabel
      : uiText('allSubagentResultsReceived', [children.length])
    : result.outcome === 'succeeded'
      ? uiText('subagentReportReceived')
      : outcomeLabel;
  const title = opening
    ? `${heading} · ${openingLabel}`
    : children
      ? `${heading} · ${receiptLabel}`
      : [
          heading,
          ...(result.outcome === 'succeeded' ? [] : [outcomeLabel]),
          ...(received ? [receiptLabel] : []),
        ].join(' · ');
  const row = (
    child: {
      executionId: string;
      name: string;
      identity: string;
      outcome: NonNullable<Message['agentResult']>['outcome'];
      reason?: string;
    },
    receivedLabel?: string,
  ) => {
    const reason = children ? childBatchReasonKey(child.outcome, child.reason) : undefined;
    return (
      <div key={child.executionId}>
        <ChildAgentStatusButton
          receiptLabel={receivedLabel}
          child={{
            name: child.name || uiText('subagent'),
            identity: child.identity,
            status: child.outcome,
            onOpen: onOpenChild ? () => onOpenChild(messageId, child.executionId) : undefined,
          }}
        />
        {reason && <TraceDescription>{uiText(reason)}</TraceDescription>}
      </div>
    );
  };
  const article = (
    <article
      className={cn(
        'message tool-activity agent-result',
        opening ? 'agent-result-opening' : children && 'agent-result-group conversation-trace',
      )}
      aria-label={title}
      data-agent-result-source={result.sourceId}
      data-agent-result-group={children ? true : undefined}
      data-agent-result-outcome={children ? undefined : result.outcome}
      data-message-id={messageId}
      data-restored-expanded={(opening || children) && restoredExpanded ? true : undefined}
    >
      {opening ? (
        <AgentNoticeDisclosure
          title={title}
          heading={heading}
          description={openingLabel}
          ariaLabel={title}
          expanded={expanded}
          renderDetails={() => (
            <Trace className="conversation-trace-steps">
              {(children ?? [child]).map((member) => row(member))}
            </Trace>
          )}
        />
      ) : children ? (
        <>
          <TraceCollapsibleTrigger asChild aria-controls={panelId}>
            <NativeButton
              type="button"
              className="conversation-trace-trigger"
              aria-label={title}
              title={title}
            >
              <TraceLine className="conversation-trace-line child-agent-creation-line">
                <ChildAgentIconStrip>
                  {children.map(({ executionId, identity }) => (
                    <ChildAgentIcon key={executionId} identity={identity} />
                  ))}
                </ChildAgentIconStrip>
                <TraceTitle>{heading}</TraceTitle>
                <TraceDescription>· {receiptLabel}</TraceDescription>
                <TraceIcon className="conversation-trace-chevron">
                  <HugeiconsIcon icon={ArrowDown01Icon} />
                </TraceIcon>
              </TraceLine>
            </NativeButton>
          </TraceCollapsibleTrigger>
          <DeferredProcessContent
            trace
            id={panelId}
            open={expanded}
            render={() => (
              <Trace className="conversation-trace-steps" data-grouped>
                {children.map((child) => row(child))}
              </Trace>
            )}
          />
        </>
      ) : (
        row(child, received ? receiptLabel : undefined)
      )}
    </article>
  );
  return opening || children ? (
    <TraceCollapsible asChild open={expanded} onOpenChange={onToggle}>
      {article}
    </TraceCollapsible>
  ) : (
    article
  );
}

export function AgentMailNotice({
  message,
  mail,
  expanded,
  restoredExpanded,
  onToggle,
  openFile,
  renderContent,
}: {
  message: Message;
  mail: NonNullable<Message['agentMessage']>;
  expanded: boolean;
  restoredExpanded: boolean;
  onToggle: (open: boolean) => void;
  openFile?: (path: string) => void;
  renderContent?: (message: Message, open?: boolean) => ReactNode;
}) {
  const uiText = useTranslation('activity');

  const sender = mail.name?.trim()
    ? uiText('agentMail', [mail.name])
    : uiText('anonymousAgentMail');
  const title = mail.contentComplete ? sender : uiText('incompleteAgentMail', [sender]);
  return (
    <TraceCollapsible asChild open={expanded} onOpenChange={onToggle}>
      <article
        className="message tool-activity agent-message"
        aria-label={title}
        data-agent-message-id={mail.messageId}
        data-message-id={message.id}
        data-restored-expanded={restoredExpanded || undefined}
      >
        <AgentNoticeDisclosure
          title={title}
          expanded={expanded}
          renderDetails={() => (
            <section className="agent-message-details" aria-label={uiText('messageBody')}>
              <CodeCopyEligibilityContext.Provider value={false}>
                {renderContent
                  ? renderContent(message, expanded)
                  : message.text && <MessageContent text={message.text} openFile={openFile} />}
              </CodeCopyEligibilityContext.Provider>
            </section>
          )}
        />
      </article>
    </TraceCollapsible>
  );
}

export const MessageItem = memo(function MessageItem({
  message,
  userContentRef,
  expanded,
  onToggle,
  openFile,
  copyText,
  copyRole,
  writeClipboardText,
  showProcess = true,
  inlineProcess = false,
  childTools = [],
  expandedItems = {},
  restoredExpanded,
  childDetail,
  renderContent,
  renderAttachments,
  renderActions,
  showMetadata = true,
  turnDiff,
  turnOutputs,
}: {
  message: Message;
  userContentRef?: (node: HTMLDivElement | null) => void;
  expanded?: boolean;
  showProcess?: boolean;
  inlineProcess?: boolean;
  childTools?: readonly Message[];
  expandedItems?: Record<string, boolean>;
  restoredExpanded?: ReadonlySet<string>;
  onToggle: (id: string, open: boolean) => void;
  openFile?: (path: string) => void;
  copyText?: string;
  copyRole?: MessageCopyRole;
  writeClipboardText?: (text: string) => Promise<void>;
  childDetail?: { readonly label: string; readonly onOpen: () => void };
  renderContent?: (message: Message) => ReactNode;
  renderAttachments?: (message: Message) => ReactNode;
  renderActions?: (message: Message) => ReactNode;
  showMetadata?: boolean;
  turnDiff?: ReactNode;
  turnOutputs?: ReactNode;
}) {
  const uiText = useTranslation('activity');

  const [metadataNow, setMetadataNow] = useState(() => Date.now());
  // Raw model reasoning is never part of the readable transcript.
  if (message.role === 'thinking') return null;
  if (message.role === 'tool') return null;
  if (message.role === 'subagent') {
    if (!showProcess) return null;
    const taskId = message.id.startsWith('subagent:')
      ? message.id.slice('subagent:'.length)
      : message.id;
    const childEnded =
      message.settled &&
      ['completed', 'failed', 'interrupted', 'cancelled'].includes(message.status ?? '');
    const steps = (message.steps ?? []).map((step) => {
      const id = `subagent-step:${step.id}`;
      const unresolved = childEnded && step.status === 'started';
      return (
        <ToolActivity
          key={id}
          childProcess
          messages={[
            {
              id,
              role: 'tool',
              toolName: step.toolName,
              title: step.text,
              arguments: step.arguments,
              text: step.summary ?? '',
              settled: unresolved || step.status !== 'started',
              status: unresolved ? 'unknown' : step.status === 'started' ? 'running' : step.status,
            },
          ]}
          expanded={expandedItems[id]}
          activityId={id}
          restoredExpanded={restoredExpanded}
          onToggle={(open) => onToggle(id, open)}
          openFile={openFile}
          renderChildren={() => null}
        />
      );
    });
    const tools = childTools.map((tool) => (
      <ToolActivity
        key={tool.id}
        childProcess
        messages={[
          childEnded &&
          !tool.settled &&
          ['creating', 'queued', 'running', 'waiting', 'auto_checking', 'auto_reviewing'].includes(
            tool.status ?? '',
          )
            ? { ...tool, settled: true, status: 'unknown' }
            : tool,
        ]}
        expanded={expandedItems[tool.id]}
        activityId={tool.id}
        restoredExpanded={restoredExpanded}
        onToggle={(open) => onToggle(tool.id, open)}
        openFile={openFile}
        renderChildren={() => null}
      />
    ));
    const process = (
      <ScrollArea
        key={message.id}
        className="subagent-process"
        fade="y"
        chainScroll
        viewportClassName="subagent-process-viewport"
        viewportProps={{
          role: 'region',
          tabIndex: 0,
          'aria-label': uiText('toolStepsFor', [message.title || uiText('subagent')]),
        }}
      >
        {steps}
        {tools}
      </ScrollArea>
    );
    // Child prose/results belong to the task result; the parent transcript shows tool activity only.
    if (inlineProcess) return process;
    return (
      <ToolActivity
        messages={[
          {
            ...message,
            role: 'tool',
            toolName: 'task',
            title: uiText('runSubagent'),
            arguments: { name: message.title, task_id: taskId },
            text: '',
          },
        ]}
        expanded={expanded}
        activityId={message.id}
        restoredExpanded={restoredExpanded}
        onToggle={(open) => onToggle(message.id, open)}
        openFile={openFile}
        childDetail={childDetail}
        renderChildren={() => process}
      />
    );
  }
  if (message.systemKind === 'model_connection')
    return (
      <ModelConnection
        message={message}
        expanded={expanded}
        onToggle={(open) => onToggle(message.id, open)}
        restoredExpanded={restoredExpanded?.has(message.id)}
      />
    );
  if (message.systemKind === 'compaction') {
    const accounting = message.status === 'completed' ? message.compressionAccounting : undefined;
    const reductionPercent =
      accounting && accounting.beforeTokens > accounting.afterTokens
        ? Math.floor(
            ((accounting.beforeTokens - accounting.afterTokens) / accounting.beforeTokens) * 100,
          )
        : 0;
    const accountingLabel = accounting
      ? uiText('estimatedContextChangedFromToTokens', [
          accounting.beforeTokens,
          accounting.afterTokens,
          reductionPercent > 0 ? uiText('aboutLess', [reductionPercent]) : '',
        ])
      : undefined;
    return (
      <article className={`message context-compacted ${message.status ?? ''}`}>
        <TraceLine
          className="conversation-trace-line"
          status={
            message.status === 'running'
              ? 'running'
              : message.status === 'failed'
                ? 'error'
                : undefined
          }
          role="status"
        >
          <TraceIcon>
            <HugeiconsIcon icon={ReduceParagraphIcon} />
          </TraceIcon>
          <TraceTitle
            className={message.status === 'waiting' ? 'motion-safe:shimmer' : undefined}
            title={accountingLabel}
          >
            {accounting ? (
              <>
                <span className="sr-only">
                  {uiText(message.contextOptimized ? 'optimizationSummary' : 'contextCompacted')}{' '}
                  {accountingLabel}
                </span>
                <span className="context-compression-result" aria-hidden="true">
                  <span>
                    {uiText(message.contextOptimized ? 'optimizationSummary' : 'compactionSummary')}
                  </span>
                  <strong>
                    {uiText('compactionQuantities', {
                      before: formatTokenQuantity(accounting.beforeTokens),
                      after: formatTokenQuantity(accounting.afterTokens),
                    })}
                  </strong>
                </span>
              </>
            ) : (
              message.title
            )}
          </TraceTitle>
        </TraceLine>
        {message.status === 'failed' && message.text && <p>{message.text}</p>}
      </article>
    );
  }
  if (message.systemKind === 'ask')
    return (
      <ToolActivity
        messages={[
          {
            ...message,
            role: 'tool',
            toolName: 'ask_user',
            status: message.status ?? (message.settled ? 'completed' : 'waiting'),
          },
        ]}
        expanded={expanded}
        activityId={message.id}
        restoredExpanded={restoredExpanded}
        onToggle={(open) => onToggle(message.id, open)}
        renderChildren={() => null}
      />
    );
  if (isTurnFailure(message))
    return (
      <TurnFailure
        message={message}
        expanded={expanded}
        onToggle={(open) => onToggle(message.id, open)}
        restoredExpanded={restoredExpanded?.has(message.id)}
      />
    );
  if (message.role === 'system')
    return (
      <article className={`message system ${message.status ?? ''}`}>
        <p>
          {message.title}
          {message.status && <span className="message-status">{statusLabel(message.status)}</span>}
        </p>
        {message.text && <pre>{message.text}</pre>}
      </article>
    );
  const hasMetadata = showMetadata && (message.role !== 'assistant' || message.settled);
  const actions = hasMetadata ? renderActions?.(message) : null;
  const timestamp = hasMetadata ? formatMessageTime(message.createdAtMs, metadataNow) : undefined;
  return (
    <article
      className={cn('message', message.role, message.delivery, {
        responding: message.role === 'assistant' && !message.settled,
      })}
      data-final-reply={message.role === 'assistant' ? Boolean(message.finalReply) : undefined}
      onPointerEnter={hasMetadata ? () => setMetadataNow(Date.now()) : undefined}
      onFocus={hasMetadata ? () => setMetadataNow(Date.now()) : undefined}
      data-input-kind={message.inputKind}
      data-message-id={message.id}
      aria-label={message.role === 'user' ? uiText('userMessage') : uiText('assistantMessage')}
      tabIndex={-1}
    >
      <CodeCopyEligibilityContext.Provider value={Boolean(copyText)}>
        {message.role === 'user' ? (
          <div className="user-message-content" ref={userContentRef}>
            {renderAttachments?.(message)}
            <div className="user-message-body">
              {renderContent ? (
                renderContent(message)
              ) : (
                <>
                  {message.text && <PromptMarkdown text={message.text} openFile={openFile} />}
                  {message.delivery && (
                    <small
                      className="delivery-status"
                      role={message.delivery === 'sending' ? 'status' : 'alert'}
                    >
                      {message.delivery === 'sending'
                        ? uiText('sending')
                        : message.delivery === 'failed'
                          ? uiText('sendFailedRetryInTheInputBox')
                          : uiText('deliveryUnconfirmedCheckChatStatus')}
                    </small>
                  )}
                </>
              )}
            </div>
          </div>
        ) : renderContent ? (
          renderContent(message)
        ) : message.role === 'assistant' ? (
          message.text && (
            <MessageContent text={message.text} openFile={openFile} streaming={!message.settled} />
          )
        ) : (
          <>
            <p className="user-text">{message.text}</p>
            {message.delivery && (
              <small
                className="delivery-status"
                role={message.delivery === 'sending' ? 'status' : 'alert'}
              >
                {message.delivery === 'sending'
                  ? uiText('sending')
                  : message.delivery === 'failed'
                    ? uiText('sendFailedRetryInTheInputBox')
                    : uiText('deliveryUnconfirmedCheckChatStatus')}
              </small>
            )}
          </>
        )}
      </CodeCopyEligibilityContext.Provider>
      {turnOutputs}
      {hasMetadata && (
        <footer
          className="message-meta"
          data-default-visible={(message.role === 'assistant' && message.finalReply) || undefined}
        >
          {message.role !== 'assistant' && actions}
          {copyText !== undefined && (
            <MessageCopyButton
              text={copyText}
              copyRole={copyRole}
              writeClipboardText={writeClipboardText}
            />
          )}
          {message.role === 'assistant' && actions}
          {timestamp ? (
            <time className="message-time" dateTime={timestamp.dateTime} title={timestamp.full}>
              <span aria-hidden="true">{timestamp.label}</span>
              <span className="sr-only">{timestamp.full}</span>
            </time>
          ) : message.pendingSave ? null : (
            <span className="message-time" title={uiText('noVerifiedMessageTimestamp')}>
              {uiText('unknownTime')}
            </span>
          )}
        </footer>
      )}
      {turnDiff}
    </article>
  );
});

export const ConversationTurnElementContext = createContext<
  RefObject<HTMLElement | null> | undefined
>(undefined);

export const ConversationTurnEntry = memo(function ConversationTurnEntry({
  children,
  ref: measure,
  ...props
}: ComponentProps<'div'>) {
  const ref = useRef<HTMLDivElement>(null);
  useImperativeHandle(measure, () => ref.current!, []);
  return (
    <div {...props} ref={ref}>
      <ConversationTurnElementContext value={ref}>{children}</ConversationTurnElementContext>
    </div>
  );
});

export function ConversationTraceSegment({
  children,
  open,
  onOpenChange,
  ...sectionProps
}: ComponentProps<'section'> & Pick<ComponentProps<typeof Collapsible>, 'open' | 'onOpenChange'>) {
  const ref = useRef<HTMLElement>(null);
  return (
    <Collapsible asChild open={open} onOpenChange={onOpenChange}>
      <section {...sectionProps} ref={ref}>
        <ConversationTurnElementContext value={ref}>{children}</ConversationTurnElementContext>
      </section>
    </Collapsible>
  );
}

export function ConversationJump({
  busy,
  onJump,
}: {
  busy: boolean;
  onJump: (scrollToEnd: ReturnType<typeof useMessageScroller>['scrollToEnd']) => void;
}) {
  const copy = useTranslation('common');

  const { scrollToEnd } = useMessageScroller();
  return (
    <div className="conversation-jump">
      <Button
        className="jump-latest"
        size="icon"
        aria-label={copy('latest')}
        title={copy('latest')}
        onClick={() => onJump(scrollToEnd)}
      >
        {busy ? (
          <span className="jump-latest-dots" aria-hidden="true">
            <span />
            <span />
            <span />
          </span>
        ) : (
          <HugeiconsIcon icon={ArrowDown02Icon} aria-hidden="true" />
        )}
      </Button>
    </div>
  );
}

export const initialHistoryRows = 12;
export const olderHistoryRowsPerCommit = 32;
