import {
  ArrowDown01Icon,
  ArrowDown02Icon,
  GitForkIcon,
  Link01Icon,
  Mail01Icon,
  ReduceParagraphIcon,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { MessageScroller, useMessageScroller } from '@shadcn/react/message-scroller';
import {
  type ComponentProps,
  createContext,
  createElement,
  Fragment,
  memo,
  type ReactNode,
  type RefObject,
  startTransition,
  useCallback,
  useContext,
  useDeferredValue,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { flushSync } from 'react-dom';
import { useConversationActivity } from '../conversation-activity';
import { ChildAgentIcon } from './ApprovalHeader';
import { ChildAgentStatusButton } from './ChildAgentCreationLine';
import {
  type ConversationMessageMarker,
  ConversationMessageNavigation,
  conversationMessageNavigationTop,
  currentConversationMessage,
} from './ConversationMessageNavigation';
import {
  ConversationTrace,
  isConversationTraceStep,
  isImageViewTool,
  isPlanReviewDocument,
  isStandaloneTraceTool,
  latestRunningTraceTool,
  traceInteractionTitle,
  traceKey,
} from './ConversationTrace';
import { ClipboardWriteContext, CodeCopyEligibilityContext } from './clipboard';
import { NativeButton, Button as UiButton } from './components/ui/button';
import { Collapsible, CollapsibleTrigger } from './components/ui/collapsible';
import { ScrollArea } from './components/ui/scroll-area';
import { Spinner } from './components/ui/spinner';
import {
  Trace,
  TraceCollapsible,
  TraceCollapsibleTrigger,
  TraceDescription,
  TraceIcon,
  TraceLine,
  TraceTitle,
} from './components/ui/trace';
import {
  type ConversationHistoryStart,
  type ConversationRowLayout,
  type ConversationScrollAnchor,
  captureConversationScrollAnchor,
  conversationRowRange,
  estimateConversationRowLayout,
  measureConversationRowLayout,
  restoreConversationScrollAnchor,
} from './conversation-window';
import { DeferredProcessContent } from './DeferredProcessContent';
import { useDesktopDiagnostics } from './diagnostics';
import { cn } from './lib/utils';
import { MessageContent } from './MessageContent';
import { MessageCopyButton, type MessageCopyRole } from './MessageCopyButton';
import { ModelConnection } from './ModelConnection';
import { mcpLoginTraceOutcome } from './mcp-login-presentation';
import { formatMessageTime } from './message-time';
import { ConversationOutputLayoutContext } from './OutputFiles';
import { PromptMarkdown } from './PromptMarkdown';
import { pruneReadingState } from './reading-state';
import { statusLabel } from './status';
import {
  childAgentStatusLabels,
  completedToolActions,
  ToolActivity,
  toolTraceTitle,
} from './ToolActivity';
import { TurnFailure } from './TurnFailure';
import { formatTokenQuantity } from './token-quantity';
import type { Message, TurnActivity } from './types';
import { Button } from './ui';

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

type RetainedEntry = {
  facts: readonly unknown[];
  content: ReactNode;
  turnStatus?: string;
  openTurns: string[];
  traceProcesses: Map<string, boolean>;
};

type SharedTurnSummary =
  | { kind: 'running'; startedAtMs?: number; timerUntilMs?: number; label: string }
  | { kind: 'elapsed'; duration?: number }
  | { kind: 'notice'; label: string };

function sameEntryFacts(before: readonly unknown[], after: readonly unknown[]) {
  return before.length === after.length && before.every((fact, i) => Object.is(fact, after[i]));
}
function savedMessageSignature(cache: WeakMap<Message, string>, row: Message) {
  let signature = cache.get(row);
  if (signature === undefined) {
    signature = JSON.stringify(row);
    cache.set(row, signature);
  }
  return signature;
}

/** Only confirmed guidance shares its original Turn's process, including local sending. */
function processTurnId(message: Message): string | undefined {
  if (
    message.role === 'user' &&
    (message.inputKind !== 'input.steer' ||
      message.delivery === 'failed' ||
      message.delivery === 'unknown')
  )
    return undefined;
  return message.turnId;
}

function isNavigationMessage(message: Message) {
  return (
    message.role === 'user' && !message.inputKind && !message.agentMessage && !message.agentResult
  );
}

function isTurnFailure(message: Message): boolean {
  return (
    message.role === 'system' &&
    (message.systemKind === 'turn_failure' ||
      (message.status === 'failed' && message.id === `failure:${message.turnId}`))
  );
}

function isOngoingTurn(activity?: TurnActivity): boolean {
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

function isLiveTurn(activity?: TurnActivity): boolean {
  return isOngoingTurn(activity) && !activity?.executionUnconfirmed;
}

function isVisibleTool(message: Message): boolean {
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

function formatTurnElapsed(milliseconds: number): string {
  const totalSeconds = Math.floor(milliseconds / 1000);
  const days = Math.floor(totalSeconds / 86_400);
  const hours = Math.floor((totalSeconds % 86_400) / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (days) return `${days} 天 ${hours} 小时 ${minutes} 分 ${seconds} 秒`;
  if (hours) return `${hours} 小时 ${minutes} 分 ${seconds} 秒`;
  if (minutes) return `${minutes} 分 ${seconds} 秒`;
  return `${seconds} 秒`;
}

function turnElapsedMilliseconds(startedAtMs?: number, endedAtMs?: number): number | undefined {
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

const runningTurnLabel = '进行中';
const agentSummaryTurnLabel = '正在汇总子 Agent 结果';

function RunningTurnStatus({
  startedAtMs,
  timerUntilMs,
  label = runningTurnLabel,
}: {
  startedAtMs?: number;
  timerUntilMs?: number;
  label?: string;
}) {
  const { readActive } = useConversationActivity();
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!readActive || startedAtMs === undefined || !Number.isFinite(startedAtMs)) return;
    let timeout: ReturnType<typeof setTimeout>;
    const tick = () => {
      const current = Date.now();
      setNow(current);
      const elapsed = Math.max(0, current - startedAtMs);
      if (timerUntilMs === undefined || current < timerUntilMs)
        timeout = setTimeout(
          tick,
          Math.min(1000 - (elapsed % 1000), (timerUntilMs ?? Infinity) - current),
        );
    };
    tick();
    return () => clearTimeout(timeout);
  }, [readActive, startedAtMs, timerUntilMs]);
  const displayedAt = Math.max(
    startedAtMs ?? now,
    Math.min(Math.max(now, startedAtMs ?? now) + 1000, timerUntilMs ?? Infinity),
  );
  const elapsed = turnElapsedMilliseconds(startedAtMs, displayedAt);
  return (
    <span className="agent-turn-status-label agent-turn-running">
      <span role="status">{label}</span>
      {elapsed !== undefined && ` ${formatTurnElapsed(elapsed)}`}
    </span>
  );
}

function TurnElapsed({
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

function TurnSummary({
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
  return (
    <div className="agent-turn-summary-row">
      <CollapsibleTrigger asChild>
        <Button
          className="agent-turn-summary"
          variant="ghost"
          aria-label={`${label}，${open ? '收起' : '展开'}本轮处理过程`}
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

function latestReplyStore() {
  let current: string | undefined;
  const listeners = new Set<() => void>();
  return {
    get: () => current,
    set(next: string | undefined) {
      if (next === current) return;
      current = next;
      for (const notify of listeners) notify();
    },
    subscribe(notify: () => void) {
      listeners.add(notify);
      return () => {
        listeners.delete(notify);
      };
    },
  };
}

const LatestReplyContext = createContext<ReturnType<typeof latestReplyStore> | undefined>(
  undefined,
);
const noReplySubscription = () => () => {};

function MessageMetadata({ replyId, children }: { replyId?: string; children: ReactNode }) {
  const latestReply = useContext(LatestReplyContext);
  const defaultVisible = () => !!replyId && replyId === latestReply?.get();
  const visible = useSyncExternalStore(
    replyId && latestReply ? latestReply.subscribe : noReplySubscription,
    defaultVisible,
    defaultVisible,
  );
  return (
    <footer className="message-meta" data-default-visible={visible || undefined}>
      {children}
    </footer>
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

function AgentResultNotice({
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
  const panelId = useId();
  const receiptLabel = '报告已接收';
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
    return { ...member, name: `${name || '子 Agent'} #${position}` };
  });
  const received = result.outcome !== 'outcome_unknown';
  const outcomeLabel = childAgentStatusLabels[result.outcome];
  const heading = children
    ? children.map(({ name }) => name || '子 Agent').join('、')
    : result.name || '子 Agent';
  const child = { ...result, identity: result.identity ?? result.childSessionId };
  const openingLabel = children
    ? `${children.length} 项子 Agent 结果已到齐`
    : result.outcome === 'succeeded'
      ? '子 Agent 报告已到'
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
    },
    receivedLabel?: string,
  ) => (
    <ChildAgentStatusButton
      key={child.executionId}
      receiptLabel={receivedLabel}
      child={{
        name: child.name || '子 Agent',
        identity: child.identity,
        status: child.outcome,
        onOpen: onOpenChild ? () => onOpenChild(messageId, child.executionId) : undefined,
      }}
    />
  );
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
                <span className="child-agent-creation-icons" aria-hidden="true">
                  {children.map(({ executionId, identity }) => (
                    <ChildAgentIcon key={executionId} identity={identity} />
                  ))}
                </span>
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

function AgentMailNotice({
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
  const title = `${mail.name || '子'} Agent 来信${mail.contentComplete ? '' : ' · 正文未完整读取'}`;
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
            <section className="agent-message-details" aria-label="来信正文">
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

const MessageItem = memo(function MessageItem({
  message,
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
  latestReplyCandidate = false,
  turnOutputs,
}: {
  message: Message;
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
  latestReplyCandidate?: boolean;
  turnOutputs?: ReactNode;
}) {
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
          'aria-label': `${message.title || '子 Agent'}的工具步骤`,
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
            title: '运行子 Agent',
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
      ? `估算的上下文 token 数从 ${accounting.beforeTokens} 变为 ${accounting.afterTokens}${
          reductionPercent > 0 ? `，减少约 ${reductionPercent}%` : ''
        }`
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
                <span className="sr-only">已压缩上下文。{accountingLabel}</span>
                <span className="context-compression-result" aria-hidden="true">
                  <span>
                    上下文已压缩至约{' '}
                    <span className="whitespace-nowrap">
                      <strong>{formatTokenQuantity(accounting.afterTokens)}</strong> tokens
                    </span>
                  </span>
                  <span className="whitespace-nowrap">
                    压缩前约 {formatTokenQuantity(accounting.beforeTokens)}
                  </span>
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
      aria-label={message.role === 'user' ? '用户消息' : '助手消息'}
      tabIndex={-1}
    >
      {message.role === 'user' && renderAttachments?.(message)}
      <CodeCopyEligibilityContext.Provider value={Boolean(copyText)}>
        {message.role === 'user' ? (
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
                      ? '正在发送…'
                      : message.delivery === 'failed'
                        ? '发送失败，可在输入框中重试'
                        : '发送结果待确认，请检查会话状态'}
                  </small>
                )}
              </>
            )}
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
                  ? '正在发送…'
                  : message.delivery === 'failed'
                    ? '发送失败，可在输入框中重试'
                    : '发送结果待确认，请检查会话状态'}
              </small>
            )}
          </>
        )}
      </CodeCopyEligibilityContext.Provider>
      {turnOutputs}
      {hasMetadata && (
        <MessageMetadata replyId={latestReplyCandidate ? message.id : undefined}>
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
            <span className="message-time" title="没有可核实的消息记录时间">
              时间未知
            </span>
          )}
        </MessageMetadata>
      )}
    </article>
  );
});

export const ConversationTurnElementContext = createContext<
  RefObject<HTMLElement | null> | undefined
>(undefined);

const ConversationTurnEntry = memo(function ConversationTurnEntry({
  children,
  ...props
}: ComponentProps<'div'>) {
  const ref = useRef<HTMLDivElement>(null);
  return (
    <div {...props} ref={ref}>
      <ConversationTurnElementContext value={ref}>{children}</ConversationTurnElementContext>
    </div>
  );
});

function ConversationTraceSegment({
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

function ConversationJump({
  busy,
  onJump,
}: {
  busy: boolean;
  onJump: (scrollToEnd: ReturnType<typeof useMessageScroller>['scrollToEnd']) => void;
}) {
  const { scrollToEnd } = useMessageScroller();
  return (
    <div className="conversation-jump">
      <Button
        className="jump-latest"
        size="icon"
        aria-label="回到最新消息"
        title="回到最新消息"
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

const initialHistoryRows = 12;
const olderHistoryRowsPerCommit = 32;

export function Conversation({
  messages: incomingMessages,
  loading: historyLoading,
  historyStart,
  openingInputIds,
  earlierHistoryPending = false,
  onOpeningNeedsHistory,
  initialPresentationPending = false,
  retainedPresentation = false,
  onPresentationReady,
  preserveReadingAnchor = false,
  windowHistory = false,
  restoreViewport = false,
  messageNavigation = false,
  turnActivity: incomingTurnActivity,

  selected,
  connected,
  initialReading,
  resumeVersion,
  saveReading,
  openFile,
  writeClipboardText,
  emptyState,
  childSessionIdsByTaskId,
  onOpenChildSession,
  onOpenAgentResultChild,
  renderMessage,
  renderMessageContent,
  renderMessageAttachments,
  renderMessageActions,
  renderTurnOutputs,
  renderTurnDetails,
  focusMessage,
  renderToolActivity,
  traceTurns = false,
  pendingTraceToolTurns,
  renderReasoning,
  forkDivider,
  historyEntryFacts,
  plainHistoryFacts,
}: {
  messages: readonly Message[];
  loading: boolean;
  /** Coverage of the displayed history, independent of any in-flight read. */
  historyStart?: ConversationHistoryStart;
  /** Original inputs whose preceding history is still being filled. */
  openingInputIds?: ReadonlySet<string>;
  /** Earlier rows are still being read for the displayed window. */
  earlierHistoryPending?: boolean;
  onOpeningNeedsHistory?: (needed: boolean) => void;
  /** First mount waits for host-owned grouping; an already readable tree stays live. */
  initialPresentationPending?: boolean;
  /** Already presented history can resume before its background reader returns. */
  retainedPresentation?: boolean;
  /** The initial readable message tree has committed; this never grants read or write authority. */
  onPresentationReady?: () => void;
  /** Retain the visible message identity when the transcript changes size or resumes. */
  preserveReadingAnchor?: boolean;
  /** Keep older history out of the DOM until the reader approaches it. */
  windowHistory?: boolean;
  /** A saved viewport stays visible until its reading rows have been restored. */
  restoreViewport?: boolean;
  messageNavigation?: boolean;
  turnActivity?: TurnActivity;
  /** A branch boundary follows a complete history entry, or precedes the first entry. */
  forkDivider?: {
    afterMessageId: string | null;
    onOpenSource?: () => void;
    sourceUnavailable?: boolean;
  };

  selected: boolean;
  connected: boolean;
  initialReading?: ReadingState;
  resumeVersion?: number;
  saveReading: (state: ReadingState) => void;
  openFile?: (path: string) => void;
  writeClipboardText?: (text: string) => Promise<void>;
  emptyState?: { title: string; detail: string } | null;
  childSessionIdsByTaskId?: ReadonlyMap<string, string>;
  onOpenChildSession?: (childSessionId: string) => void;
  onOpenAgentResultChild?: (messageId: string, executionId: string) => void;
  /** Public-body hosts supply their verified content reader without fabricating legacy tool facts. */
  renderMessage?: (message: Message) => ReactNode;
  /** Verified body reader within the original message and copy controls. */
  renderMessageContent?: (message: Message, open?: boolean) => ReactNode;
  /** Attachment presentation outside the user text bubble, sharing the same message identity. */
  renderMessageAttachments?: (message: Message) => ReactNode;
  renderMessageActions?: (message: Message) => ReactNode;
  renderTurnOutputs?: (target: {
    turnId: string;
    finalMessageId?: string;
    terminalStatus?: Message['turnTerminalStatus'];
  }) => ReactNode;
  renderTurnDetails?: (target: {
    turnId: string;
    terminalStatus: NonNullable<Message['turnTerminalStatus']>;
  }) => ReactNode;
  focusMessage?: (
    | { presentationKey: string; messageId?: never }
    | {
        messageId: string;
        presentationKey?: never;
      }
  ) & {
    /** Return false while the host's original message body is still being read. */
    reveal: (element: HTMLElement) => boolean;
    /** A preview can anchor reading without taking focus from the selected tab. */
    moveFocus?: false;
    onFocused?: () => void;
  };
  /** Host-adapted tool facts within the original grouping and reading state. */
  renderToolActivity?: (messages: readonly Message[], state: ToolActivityState) => ReactNode;
  /** Native conversation: group consecutive reasoning and tools around public prose. */
  traceTurns?: boolean;
  /** Saved Turns with receipts whose first presentation is still being verified. */
  pendingTraceToolTurns?: ReadonlySet<string>;
  renderReasoning?: (message: Message, open: boolean) => ReactNode;
  /** Exact host facts read by a saved entry's renderers, including read authority and output revisions. */
  historyEntryFacts?: (messages: readonly Message[], turnId?: string) => readonly unknown[];
  /** Whole-history host facts for ordinary saved prose, including original rows and output readers. */
  plainHistoryFacts?: readonly unknown[];
}) {
  const traceContentId = useId();
  const [latestReply] = useState(latestReplyStore);
  const presented = useRef(false);
  const [openingViewportReady, setOpeningViewportReady] = useState(false);
  const missingEarlierHistory = historyStart === 'unconfirmed';
  const [restoreRows, setRestoreRows] = useState(() => {
    const layout = preserveReadingAnchor ? initialReading?.rowLayout : undefined;
    if (!layout) return;
    const top = initialReading!.follow ? layout.rowEnd : initialReading!.top;
    return { layout, ...conversationRowRange(layout, top) };
  });
  const restoringRows =
    !!restoreRows && (restoreRows.from > 0 || restoreRows.to < restoreRows.layout.keys.length);
  // With no measured layout, reveal the tail first and add preceding rows in
  // small commits. Existing reading anchors keep their original restoration path.
  const [firstRowKey, setFirstRowKey] = useState<string | null | undefined>(() =>
    preserveReadingAnchor &&
    !windowHistory &&
    !restoreViewport &&
    !initialReading?.rowLayout &&
    initialReading?.follow !== false
      ? undefined
      : null,
  );
  const savedRowLayout = useRef<ConversationRowLayout | undefined>(initialReading?.rowLayout);
  const measuringCompleteHistory = useRef(true);
  const [showAllHistory, setShowAllHistory] = useState(false);
  const [windowPosition, setWindowPosition] = useState(initialReading?.top ?? 0);
  const restoreAllRows = useCallback(() => {
    flushSync(() => {
      setShowAllHistory(true);
      setFirstRowKey(null);
      setRestoreRows((current) =>
        current ? { ...current, from: 0, to: current.layout.keys.length } : undefined,
      );
    });
  }, []);
  // Keep the first large tree interruptible by a later navigation. Once shown,
  // history and streaming changes always reconcile against the current reading.
  const largeHistory = incomingMessages.length > 100;
  // Medium transcripts already have enough offscreen rows to make reattaching
  // the original DOM expensive. They can still present their first tree immediately.
  const measureOffscreenRows = incomingMessages.length >= 32;
  const largeTreeReady = useDeferredValue(
    largeHistory && !initialPresentationPending && !historyLoading,
    false,
  );
  const preparing =
    !presented.current &&
    !retainedPresentation &&
    (initialPresentationPending || (largeHistory && !largeTreeReady && !restoringRows));
  const openingLayoutPending =
    windowHistory &&
    !presented.current &&
    !openingViewportReady &&
    !initialReading &&
    !focusMessage &&
    !restoreViewport &&
    earlierHistoryPending &&
    missingEarlierHistory;
  const messages = preparing ? [] : incomingMessages;
  const loading = historyLoading || preparing;
  const turnActivity = preparing ? undefined : incomingTurnActivity;
  const activity = useConversationActivity();
  const readingResume = resumeVersion ?? activity.resume;
  // The retained DOM still carries the measured row heights. Reconnect the
  // per-row observers once its current reader is admitted to receive changes.
  const observeRowSizes =
    measureOffscreenRows && !restoringRows && (readingResume === 0 || activity.readActive);
  const diagnostics = useDesktopDiagnostics();
  const previousResume = useRef(readingResume);
  const viewport = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const previewTail = useRef<HTMLDivElement>(null);
  const shortOpeningAnchor = useRef<ConversationScrollAnchor | undefined>(undefined);
  const waitingForOpeningInput = useRef<string | undefined>(undefined);
  const measureOpening = useCallback(
    (element: HTMLElement) => {
      if (element.clientHeight <= 0) {
        onOpeningNeedsHistory?.(true);
        return;
      }
      const fits = element.scrollHeight <= element.clientHeight + 1;
      if (fits && openingInputIds?.size) {
        // A short view exposes the beginning of the turn. Keep its tools
        // together until the pages reach that exact input.
        const toolTurns = new Set(
          incomingMessages.filter(({ role }) => role === 'tool').map(({ turnId }) => turnId),
        );
        const opening = incomingMessages.find(
          ({ id, turnId }) => turnId && openingInputIds.has(id) && toolTurns.has(turnId),
        );
        if (opening) {
          waitingForOpeningInput.current = opening.id;
          onOpeningNeedsHistory?.(true);
          return;
        }
      }
      const openingId = waitingForOpeningInput.current;
      const connectedOpening = openingId && incomingMessages.some(({ id }) => id === openingId);
      if (!fits || openingInputIds?.size || connectedOpening) {
        if (fits)
          shortOpeningAnchor.current = captureConversationScrollAnchor(element) ?? undefined;
        waitingForOpeningInput.current = undefined;
        setOpeningViewportReady(true);
      } else {
        onOpeningNeedsHistory?.(true);
      }
    },
    [incomingMessages, onOpeningNeedsHistory, openingInputIds],
  );
  useLayoutEffect(() => {
    if (loading || initialPresentationPending) return;
    // Measure the natural document. A full viewport can show the latest messages
    // immediately; a shorter suffix needs earlier rows to establish its scroll range.
    if (openingLayoutPending) {
      if (viewport.current) measureOpening(viewport.current);
      return;
    }
    if (!presented.current && (incomingMessages.length || emptyState !== null)) {
      presented.current = true;
      onOpeningNeedsHistory?.(false);
    }
    onPresentationReady?.();
  });
  // biome-ignore lint/correctness/useExhaustiveDependencies: Loading can replace the column even when message count stays above the threshold.
  useLayoutEffect(() => {
    const column = content.current;
    const element = viewport.current;
    if (!observeRowSizes || !column || !element || typeof ResizeObserver === 'undefined') return;
    const view = column.ownerDocument.defaultView!;
    const RowElement = view.Element;
    let frame: number | undefined;
    const saveMeasuredRows = () => {
      if (!preserveReadingAnchor || !measuringCompleteHistory.current || frame !== undefined)
        return;
      frame = view.requestAnimationFrame(() => {
        frame = undefined;
        if (measuringCompleteHistory.current)
          savedRowLayout.current = measureConversationRowLayout(element, column);
      });
    };
    // A guessed height above a manual reader can move their scroll position by
    // several screens. Skip offscreen layout only after its actual height is known.
    const measure = new ResizeObserver((entries) => {
      let changed = false;
      for (const entry of entries) {
        const row = entry.target as HTMLElement;
        const height = entry.borderBoxSize?.[0]?.blockSize ?? entry.contentRect.height;
        if (!height) continue;
        const value = `auto ${height}px`;
        if (row.style.containIntrinsicBlockSize !== value) {
          row.style.containIntrinsicBlockSize = value;
          changed = true;
        }
      }
      if (changed || !savedRowLayout.current) saveMeasuredRows();
    });
    const observe = (node: Node) => {
      if (node instanceof RowElement && node.classList.contains('conversation-entry'))
        measure.observe(node);
    };
    for (const node of column.children) observe(node);
    const changes = new view.MutationObserver((records) => {
      savedRowLayout.current = undefined;
      for (const record of records) {
        for (const node of record.removedNodes)
          if (node instanceof RowElement) measure.unobserve(node);
        for (const node of record.addedNodes) observe(node);
      }
      saveMeasuredRows();
    });
    changes.observe(column, { childList: true });
    return () => {
      if (frame !== undefined) view.cancelAnimationFrame(frame);
      changes.disconnect();
      measure.disconnect();
    };
  }, [observeRowSizes, loading, preserveReadingAnchor]);
  const reading = useRef<ReadingState>(
    initialReading ? { ...initialReading } : { top: 0, follow: true, expanded: {} },
  );
  // A manual disclosure may grow later when its body reader finishes.
  const traceDisclosure = useRef<ConversationScrollAnchor | boolean>(false);
  const writtenScrollTop = useRef<number | undefined>(undefined);
  const markerTargets = useRef<HTMLElement[]>([]);
  const jumpedMarker = useRef<string | undefined>(undefined);
  const [activeMarker, setActiveMarker] = useState<string>();
  const [navigationOverflow, setNavigationOverflow] = useState(false);
  const syncMessageNavigation = useCallback((element: HTMLElement) => {
    if (!markerTargets.current.length) return;
    const overflowing = element.clientHeight > 0 && element.scrollHeight > element.clientHeight;
    setNavigationOverflow(overflowing);
    if (!overflowing) return;
    setActiveMarker(
      jumpedMarker.current ??
        currentConversationMessage(markerTargets.current, element, reading.current.follow),
    );
  }, []);
  const writeScroll = useCallback(
    (element: HTMLElement, top: number) => {
      let settled = element.scrollTop;
      if (settled !== top) {
        element.scrollTop = top;
        settled = element.scrollTop;
      }
      // Use the browser's clamped value, not scrollHeight. The scroll event may
      // arrive after another chunk has changed that height.
      writtenScrollTop.current = settled;
      reading.current.top = settled;
      syncMessageNavigation(element);
    },
    [syncMessageNavigation],
  );
  const jumpToTurnEntry = useCallback(
    (key: string) => {
      const element = viewport.current;
      const findTarget = () =>
        element &&
        [...element.querySelectorAll<HTMLElement>('[data-conversation-turn-entry]')].find(
          (entry) => entry.dataset.conversationTurnEntry === key,
        );
      let target = findTarget();
      if (!target && (restoringRows || windowHistory)) {
        restoreAllRows();
        target = findTarget();
      }
      if (!element || !target) return;
      reading.current.follow = false;
      jumpedMarker.current = undefined;
      traceDisclosure.current = false;
      writeScroll(
        element,
        element.scrollTop +
          target.getBoundingClientRect().top -
          conversationMessageNavigationTop(element),
      );
      if (preserveReadingAnchor) reading.current.anchor = captureConversationScrollAnchor(element);
      setFollowing(false);
      target.focus({ preventScroll: true });
    },
    [preserveReadingAnchor, restoreAllRows, restoringRows, windowHistory, writeScroll],
  );
  const restoredExpanded = useRef(
    new Set(
      Object.entries(initialReading?.expanded ?? {})
        .filter(([, open]) => open)
        .map(([id]) => id),
    ),
  );
  const restore = useRef(true);
  const [following, setFollowing] = useState(reading.current.follow);
  const [expanded, setExpanded] = useState(reading.current.expanded);
  const committedOpenTurns = useRef<readonly string[]>([]);
  const committedTraceProcesses = useRef<ReadonlyMap<string, boolean>>(new Map());
  const committedEntries = useRef<ReadonlyMap<string, RetainedEntry>>(new Map());
  const messageSignatures = useRef(new WeakMap<Message, string>());
  const committedPlainHistory = useRef<
    { facts: readonly unknown[]; messages: readonly Message[] } | undefined
  >(undefined);
  if (previousResume.current !== readingResume) {
    previousResume.current = readingResume;
    traceDisclosure.current = false;
    restore.current = true;
    for (const [id, open] of Object.entries(expanded)) if (open) restoredExpanded.current.add(id);
    // Default-open live processes have no explicit expanded entry. Restore their
    // markers too, invalidating the projection only when a marker was missing.
    for (const id of committedOpenTurns.current) restoredExpanded.current.add(id);
  }
  useEffect(() => {
    const element = viewport.current;
    if (!element) return;
    const document = element.ownerDocument;
    const selectMessages = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        !(event.ctrlKey || event.metaKey) ||
        event.altKey ||
        event.shiftKey ||
        event.key.toLowerCase() !== 'a'
      )
        return;
      const target = event.target instanceof document.defaultView!.Element ? event.target : null;
      if (target?.closest('input, textarea, [contenteditable]:not([contenteditable="false"])'))
        return;
      const hidden = '[hidden], [inert], [aria-hidden="true"]';
      if (element.closest(hidden) || document.querySelector('dialog[open]')) return;
      // Parent history and a child tab can both be visible. Resolve one owner before
      // changing the selection, including when the key event originates on document.
      const visibleConversation = (node: Node | null | undefined) => {
        const parent = node?.nodeType === 1 ? (node as Element) : node?.parentElement;
        const conversation = parent?.closest('.conversation-viewport');
        return conversation && !conversation.closest(hidden) ? conversation : undefined;
      };
      const selection = document.getSelection();
      const terminal = [target, document.activeElement, selection?.anchorNode]
        .map((node) => {
          const parent = node?.nodeType === 1 ? (node as Element) : node?.parentElement;
          return parent?.closest('.shell-output, .native-shell-detail, .native-job-output-records');
        })
        .find((node) => node && !node.closest(hidden));
      if (terminal && selection) {
        event.preventDefault();
        selection.selectAllChildren(terminal);
        return;
      }
      const owner =
        visibleConversation(target) ??
        visibleConversation(document.activeElement) ??
        visibleConversation(selection?.anchorNode) ??
        [...document.querySelectorAll('.conversation-viewport')].find(
          (conversation) => !conversation.closest(hidden),
        );
      if (owner !== element) return;
      restoreAllRows();
      const column = element.querySelector('.reading-column');
      if (!column || !selection) return;
      event.preventDefault();
      const walker = document.createTreeWalker(column, 4 /* SHOW_TEXT */);
      let first: Text | undefined;
      let last: Text | undefined;
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const parent = node.parentElement;
        if (
          !node.textContent?.trim() ||
          !parent?.closest('.message') ||
          parent.closest(
            'button, summary, .message-label, .message-status, .message-meta, .message-attachments-navigation, [hidden], details:not([open])',
          )
        )
          continue;
        first ??= node as Text;
        last = node as Text;
      }
      selection.removeAllRanges();
      if (!first || !last) return;
      const range = document.createRange();
      range.setStart(first, 0);
      range.setEnd(last, last.length);
      selection.addRange(range);
    };
    document.addEventListener('keydown', selectMessages);
    return () => document.removeEventListener('keydown', selectMessages);
  }, [restoreAllRows]);
  const save = useRef(saveReading);
  save.current = saveReading;
  reading.current.expanded = expanded;
  const currentMessages = useRef<readonly Message[] | undefined>(loading ? undefined : messages);
  if (!loading) currentMessages.current = messages;
  const currentTurn = useRef(turnActivity?.turnId);
  currentTurn.current = turnActivity?.turnId;
  const settledTail = useRef<string | undefined>(undefined);
  settledTail.current = undefined;
  if (preserveReadingAnchor && !windowHistory && !turnActivity) {
    for (let index = messages.length - 1; index >= 0; index--) {
      const message = messages[index]!;
      if (message.role !== 'assistant' && message.role !== 'user') continue;
      if (message.settled) settledTail.current = message.id;
      break;
    }
  }
  const followingAnchor = useRef<
    { messageId: string; anchor: ConversationScrollAnchor } | undefined
  >(undefined);
  const writeFollowing = useCallback(
    (element: HTMLElement) => {
      const messageId = settledTail.current;
      const saved = followingAnchor.current;
      const tail = previewTail.current ?? undefined;
      const opening = shortOpeningAnchor.current;
      if (opening && restoreConversationScrollAnchor(element, opening, tail)) {
        if (element.scrollHeight - element.clientHeight - element.scrollTop > 1) {
          shortOpeningAnchor.current = undefined;
          reading.current.follow = false;
          reading.current.anchor = opening;
          setFollowing(false);
        }
        writeScroll(element, element.scrollTop);
        return;
      }
      shortOpeningAnchor.current = undefined;
      if (windowHistory && tail?.style.blockSize) tail.style.blockSize = '';
      if (windowHistory && element.scrollHeight <= element.clientHeight) {
        followingAnchor.current = undefined;
        writeScroll(element, 0);
        return;
      }
      if (
        saved &&
        saved.messageId === messageId &&
        restoreConversationScrollAnchor(element, saved.anchor, tail)
      ) {
        writeScroll(element, element.scrollTop);
        return;
      }
      if (saved && tail) tail.style.blockSize = '';
      followingAnchor.current = undefined;
      writeScroll(element, element.scrollHeight);
      if (messageId) {
        // Calibrating saved tool cards and reply bodies must not move text that
        // has already painted. A newly published tail resumes normal following.
        const anchor = captureConversationScrollAnchor(element, true);
        if (anchor?.message)
          followingAnchor.current = { messageId, anchor: { ...anchor, keepTailSpace: true } };
      }
    },
    [windowHistory, writeScroll],
  );
  const preserveOpenDisclosure = useCallback(
    (element: HTMLElement) => {
      const disclosure = traceDisclosure.current;
      if (
        !disclosure ||
        !reading.current.follow ||
        element.scrollHeight - element.clientHeight - element.scrollTop <= 1
      )
        return;
      traceDisclosure.current = false;
      reading.current.follow = false;
      reading.current.top = element.scrollTop;
      if (preserveReadingAnchor)
        reading.current.anchor =
          disclosure === true ? captureConversationScrollAnchor(element) : disclosure;
      setFollowing(false);
    },
    [preserveReadingAnchor],
  );
  useLayoutEffect(
    () => () => {
      restore.current = true;
      // A loading or hidden opening may have attached and detached its DOM.
      // Only a presented transcript can grant a later warm reading position.
      if (!presented.current || !currentMessages.current?.length) return;
      save.current(
        pruneReadingState(
          { ...reading.current, rowLayout: savedRowLayout.current },
          currentMessages.current,
          currentTurn.current,
        ),
      );
    },
    [],
  );
  const synchronizeScroll = useCallback(() => {
    const element = viewport.current;
    if (!element?.isConnected || loading) return;
    if (openingLayoutPending) {
      measureOpening(element);
      return;
    }
    if (restore.current) return;
    preserveOpenDisclosure(element);
    if (reading.current.follow) writeFollowing(element);
    else if (
      preserveReadingAnchor &&
      reading.current.anchor &&
      restoreConversationScrollAnchor(
        element,
        reading.current.anchor,
        previewTail.current ?? undefined,
      )
    )
      writeScroll(element, element.scrollTop);
    else syncMessageNavigation(element);
  }, [
    loading,
    measureOpening,
    openingLayoutPending,
    preserveOpenDisclosure,
    writeFollowing,
    writeScroll,
    preserveReadingAnchor,
    syncMessageNavigation,
  ]);
  const scrollAfterResize = useRef(synchronizeScroll);
  useLayoutEffect(() => {
    scrollAfterResize.current = synchronizeScroll;
  }, [synchronizeScroll]);
  const activeTurnId = turnActivity?.turnId;
  const streamingTail = useMemo(() => {
    if (!activeTurnId) return undefined;
    for (let index = messages.length - 1; index >= 0; index--) {
      const row = messages[index]!;
      if (row.turnId === activeTurnId && row.role === 'assistant' && !row.settled && row.text)
        return row;
    }
    return undefined;
  }, [activeTurnId, messages]);
  const followedText = useRef<string | undefined>(undefined);
  const laidOutHistory = useRef<{ count: number; first?: string; last?: string } | undefined>(
    undefined,
  );
  const streamingText = streamingTail?.text;
  // The viewport observer handles size changes from child-local content and the panel.
  // biome-ignore lint/correctness/useExhaustiveDependencies: Visible content, disclosure and reopening can move an anchor before ResizeObserver runs.
  useLayoutEffect(() => {
    const element = viewport.current;
    const appendedText = streamingText !== undefined && streamingText !== followedText.current;
    followedText.current = streamingText;
    if (!element || loading || openingLayoutPending) {
      restore.current = true;
      return;
    }
    const previous = laidOutHistory.current;
    const first = messages[0]?.id;
    const last = messages.at(-1)?.id;
    if (appendedText || (previous && previous.last !== last) || !reading.current.follow)
      shortOpeningAnchor.current = undefined;
    const historyChanged =
      windowHistory &&
      (previous?.count !== messages.length || previous.first !== first || previous.last !== last);
    if (historyChanged) laidOutHistory.current = { count: messages.length, first, last };
    // The previous top puts the saved message near the active viewport before
    // reading its rect, even when the offscreen rows are still represented by space.
    if (restore.current && restoreRows && !reading.current.follow)
      element.scrollTop = reading.current.top;
    let anchorVisible = false;
    preserveOpenDisclosure(element);
    if (reading.current.follow) {
      // A streamed paragraph can commit between the last observer delivery and paint.
      // Settle the new tail in this commit while a manual reader retains its own anchor.
      if (
        restore.current ||
        appendedText ||
        historyChanged ||
        followingAnchor.current ||
        typeof ResizeObserver === 'undefined'
      )
        writeFollowing(element);
    } else {
      const restored =
        preserveReadingAnchor &&
        reading.current.anchor &&
        restoreConversationScrollAnchor(
          element,
          reading.current.anchor,
          previewTail.current ?? undefined,
        );
      if (restored) {
        anchorVisible = restored === 'visible';
        writeScroll(element, element.scrollTop);
      } else if (restore.current) writeScroll(element, reading.current.top);
    }
    restore.current = false;
    if (
      preserveReadingAnchor &&
      !reading.current.follow &&
      !jumpedMarker.current &&
      !anchorVisible &&
      !reading.current.anchor?.keepTailSpace
    )
      reading.current.anchor = captureConversationScrollAnchor(element) ?? reading.current.anchor;
  }, [
    expanded,
    loading,
    messages,
    openingLayoutPending,
    preserveOpenDisclosure,
    preserveReadingAnchor,
    readingResume,
    restoreRows,
    streamingText,
    windowHistory,
    writeFollowing,
    writeScroll,
  ]);
  const onToggle = useRef((id: string, open: boolean) => {
    restoredExpanded.current.delete(id);
    setExpanded((values) => (values[id] === open ? values : { ...values, [id]: open }));
  }).current;
  const onTraceToggle = useCallback(
    (id: string, open: boolean) => {
      const element = viewport.current;
      traceDisclosure.current =
        open &&
        reading.current.follow &&
        ((preserveReadingAnchor && element && captureConversationScrollAnchor(element)) || true);
      onToggle(id, open);
    },
    [onToggle, preserveReadingAnchor],
  );
  const restoredMarkerSignature = JSON.stringify([...restoredExpanded.current].sort());
  // biome-ignore lint/correctness/useExhaustiveDependencies: Marker ref contents and the loading-driven restore lifecycle both invalidate the retained projection.
  const projection = useMemo(() => {
    const visibleToolIds = new Set(
      messages.filter(isVisibleTool).map((message) => message.id.slice(5)),
    );
    const allToolIds = new Set(
      messages.filter((message) => message.role === 'tool').map((message) => message.id.slice(5)),
    );
    const children = new Map<string, Message[]>();
    const childTools = new Map<string, Message[]>();
    const groupedTools = new Map<string, Message[]>();
    for (const message of messages) {
      if (message.role !== 'tool' || !message.presentationOwner) continue;
      const owner = message.presentationOwner;
      const [index, key] =
        'subagentId' in owner ? [childTools, owner.subagentId] : [groupedTools, owner.toolGroupId];
      const group = index.get(key);
      if (group) group.push(message);
      else index.set(key, [message]);
    }
    const childWithUniqueSteps = (child: Message): Message => {
      if (child.role !== 'subagent') return child;
      const toolIds = new Set(childTools.get(child.id.slice(9))?.map((tool) => tool.id));
      return {
        ...child,
        steps: child.steps?.filter(
          (step) => !step.toolCallId || !toolIds.has(`tool:${step.toolCallId}`),
        ),
      };
    };
    for (const message of messages) {
      if (
        message.role !== 'subagent' ||
        !message.parentToolCallId ||
        !allToolIds.has(message.parentToolCallId)
      )
        continue;
      const group = children.get(message.parentToolCallId) ?? [];
      group.push(message);
      children.set(message.parentToolCallId, group);
    }
    const childDetail = (child: Message) => {
      if (child.role !== 'subagent' || !child.id.startsWith('subagent:')) return undefined;
      const childSessionId = childSessionIdsByTaskId?.get(child.id.slice('subagent:'.length));
      if (!childSessionId || !onOpenChildSession) return undefined;
      return {
        label: child.title || '子 Agent',
        onOpen: () => onOpenChildSession(childSessionId),
      };
    };
    const parentTaskDetail = (message: Message, groupSize: number) => {
      if (message.toolName !== 'task' || groupSize !== 1) return undefined;
      const candidates = children.get(message.id.slice(5));
      return candidates?.length === 1 ? childDetail(candidates[0]!) : undefined;
    };
    const askToolIds = new Set(
      messages
        .filter((message) => message.systemKind === 'ask')
        .map((message) => message.ask?.toolCallId)
        .filter(Boolean),
    );
    const structural = (message: Message) =>
      (message.role === 'thinking' && !traceTurns) ||
      message.systemKind === 'turn_timing' ||
      message.systemKind === 'turn_terminal';
    const visible = new Set(
      messages.filter((message) => {
        if (structural(message)) return false;
        if (message.role !== 'tool' && message.presentation === 'hidden') return false;
        if (message.role === 'thinking') return !!message.turnId;
        if (renderMessage) return true;
        if (message.role === 'tool' && askToolIds.has(message.id.slice(5))) return false;
        if (message.role === 'system')
          return message.systemKind === 'ask' || message.settled || !!message.status;
        if (message.role === 'tool') return isVisibleTool(message);
        if (message.role === 'subagent')
          return !message.parentToolCallId || !visibleToolIds.has(message.parentToolCallId);
        return (
          !message.settled ||
          !!message.text ||
          (message.role === 'user' && !!message.hasAttachments)
        );
      }),
    );
    const visibleTurns = new Set([...visible].map(processTurnId).filter(Boolean));
    // Wait for the persisted notice before showing a live automatic summary.
    const resultOpeningTurns = new Set(
      [...visible]
        .filter((message) => message.systemKind === 'agent_result' && message.agentResultOpening)
        .map((message) => message.turnId)
        .filter(Boolean),
    );
    const summariesBeforeOpening = messages.filter(
      (message) =>
        traceTurns &&
        message.systemKind === 'turn_timing' &&
        message.agentReportContinuation &&
        message.conversationTurnId &&
        message.turnId &&
        !visibleTurns.has(message.turnId),
    );
    const hiddenSummaryTurns = new Set(summariesBeforeOpening.map((message) => message.turnId));
    const awaitingOpeningTurn =
      traceTurns &&
      turnActivity?.awaitingAgentResultOpening &&
      !resultOpeningTurns.has(turnActivity.turnId)
        ? turnActivity.turnId
        : undefined;
    const anchors = new Map<string, Message>();
    const turnBySubmission = new Map<string, string>();
    if (turnActivity?.presentationKey)
      turnBySubmission.set(turnActivity.presentationKey, turnActivity.turnId);
    for (const message of messages) {
      if (message.systemKind === 'turn_timing' && message.turnId && message.presentationKey)
        turnBySubmission.set(message.presentationKey, message.turnId);
      if (structural(message) && message.turnId && !anchors.has(message.turnId))
        anchors.set(message.turnId, message);
    }
    if (turnActivity && !anchors.has(turnActivity.turnId))
      anchors.set(turnActivity.turnId, {
        id: `activity-anchor:${turnActivity.turnId}`,
        turnId: turnActivity.turnId,
        role: 'system',
        systemKind: 'turn_timing',
        text: '',
        settled: ['completed', 'failed', 'cancelled'].includes(turnActivity.status),
      });
    // A pending original may have only its submission ID when the Run timing
    // arrives. Reserve the structural row for that exact input, not a neighbor.
    const inputTurn = (message: Message) =>
      message.role === 'user' && !message.inputKind
        ? (message.turnId ?? turnBySubmission.get(message.presentationKey ?? message.id))
        : undefined;
    const inputTurns = new Set([...visible].map(inputTurn).filter(Boolean));
    const contiguousInputTurns = openingInputIds?.size
      ? new Set(
          [...visible]
            .filter((message) => !openingInputIds.has(message.id))
            .map(inputTurn)
            .filter(Boolean),
        )
      : inputTurns;
    const anchoredTurns = new Set<string>();
    const preparationFor = (row: Message | undefined, input: Message | undefined) =>
      input?.role === 'user' &&
      row?.preparationWorktree?.commandId === (input.presentationKey ?? input.id);
    // A hidden-only Turn still needs its status in chronological position. Keep
    // one structural anchor only when no readable message already owns that Turn;
    // hidden reasoning must not split otherwise contiguous exploration tools.
    const shown: Message[] = [];
    for (const [index, message] of messages.entries()) {
      if (visible.has(message)) {
        shown.push(message);
        const previous = messages[index - 1];
        const turn = preparationFor(messages[index + 1], message)
          ? undefined
          : inputTurn(previous && preparationFor(message, previous) ? previous : message);
        const anchor = turn && anchors.get(turn);
        if (
          turn &&
          turn !== awaitingOpeningTurn &&
          anchor &&
          !visibleTurns.has(turn) &&
          !anchoredTurns.has(turn)
        ) {
          anchoredTurns.add(turn);
          shown.push(anchor);
        }
      } else if (
        structural(message) &&
        message.turnId &&
        (!missingEarlierHistory || message.role === 'thinking') &&
        message.turnId !== awaitingOpeningTurn &&
        !hiddenSummaryTurns.has(message.turnId) &&
        !inputTurns.has(message.turnId) &&
        !visibleTurns.has(message.turnId) &&
        !anchoredTurns.has(message.turnId)
      ) {
        anchoredTurns.add(message.turnId);
        shown.push(message);
      }
    }
    const runningToolTurns = new Set<string>();
    const thinkingTurns = new Set<string>();
    const continuationParents = new Map<string, { parent: string; agentReport?: true }>();
    const conversationTurnsBySummaryRun = new Map<string, string | null>();
    for (const message of messages) {
      if (!message.turnId) continue;
      if (
        traceTurns &&
        message.conversationTurnId !== undefined &&
        (message.agentResultOpening || message.agentReportContinuation)
      )
        conversationTurnsBySummaryRun.set(message.turnId, message.conversationTurnId);
      if (traceTurns && message.turnContinuationOf && !resultOpeningTurns.has(message.turnId))
        continuationParents.set(message.turnId, {
          parent: message.turnContinuationOf,
          agentReport: message.agentReportContinuation,
        });
      // An earlier interrupted Model prefix does not own the current attempt's
      // phase. Ordered model messages supersede that Turn's older thought marker.
      if (message.role === 'assistant' || message.role === 'thinking') {
        if (message.role === 'thinking' && !message.settled) thinkingTurns.add(message.turnId);
        else thinkingTurns.delete(message.turnId);
      }
      if (message.settled) continue;
      if (message.role === 'tool') runningToolTurns.add(message.turnId);
    }
    const finalReplyByTurn = new Map<string, Message>();
    let latestFinalReply: Message | undefined;
    const timingByTurn = new Map(
      messages
        .filter((message) => message.systemKind === 'turn_timing' && message.turnId)
        .map((message) => [message.turnId!, message]),
    );
    const turnEntryKey = (turnId: string) => {
      const submission =
        timingByTurn.get(turnId)?.presentationKey ??
        (turnActivity?.turnId === turnId ? turnActivity.presentationKey : undefined);
      return submission ? `turn:submission:${JSON.stringify(submission)}` : `turn:${turnId}`;
    };
    const terminalByTurn = new Map(
      messages
        .filter((message) => message.systemKind === 'turn_terminal' && message.turnId)
        .map((message) => [message.turnId!, message]),
    );
    const detailedFailureTurns = new Set<string>();
    for (const message of shown) {
      if (message.turnId && (isTurnFailure(message) || message.modelConnectionFailure))
        detailedFailureTurns.add(message.turnId);
      if (
        message.role === 'assistant' &&
        message.turnId &&
        message.settled &&
        message.finalReply &&
        (message.text || message.copyText)
      ) {
        finalReplyByTurn.set(message.turnId, message);
        latestFinalReply = message;
      }
    }
    const assistantTurnCopies = new Map(
      [...finalReplyByTurn.values()].map((message) => [
        message.id,
        message.copyText === null ? '' : (message.copyText ?? message.text),
      ]),
    );
    // Contiguous tools share one activity regardless of definition or result
    // metadata. A readable message or different Turn starts another activity.
    const groups: Message[][] = [];
    for (const message of shown) {
      const previous = groups.at(-1);
      const first = previous?.[0];
      if (
        !renderMessage &&
        message.role === 'tool' &&
        first?.role === 'tool' &&
        first.turnId === message.turnId &&
        (!traceTurns ||
          (renderToolActivity &&
            message.turnId &&
            !first.tracePending &&
            !message.tracePending &&
            first.toolName === 'spawn_agent' &&
            message.toolName === 'spawn_agent' &&
            first.presentationGroupId === message.presentationGroupId))
      )
        previous!.push(message);
      else groups.push([message]);
    }
    // Exact Turn identities bound a process. Unscoped non-user messages between
    // two parts of that same Turn stay in their original order inside it.
    const entries: {
      key: string;
      turnId?: string;
      conversationTurnId?: string;
      groups: Message[][];
      continuation?: { kind: 'agent_summary' } | { kind: 'linked'; previousEntryKey?: string };
      chainId?: string;
      intermediateReply?: boolean;
      anchorWithinTurn?: boolean;
    }[] = [];
    const seenTurnIds = new Set<string>();
    const conversationTurnsByUserRun = new Map<string, string>();
    const unscoped: Message[][] = [];
    const flushUnscoped = () => {
      for (const group of unscoped)
        entries.push({ key: group[0]!.presentationKey ?? group[0]!.id, groups: [group] });
      unscoped.length = 0;
    };
    for (const group of groups) {
      const message = group[0]!;
      // Keep preparation activities, unlinked receipts and documents separate from Run traces.
      if (
        message.preparationWorktree ||
        (message.systemKind === 'agent_result' &&
          !(
            traceTurns &&
            message.turnId &&
            (message.turnContinuationOf || message.agentResultOpening)
          )) ||
        (traceTurns && isPlanReviewDocument(message))
      ) {
        flushUnscoped();
        entries.push({ key: message.presentationKey ?? message.id, groups: [group] });
        continue;
      }
      const turnId = processTurnId(message);
      if (!turnId && message.role !== 'user') {
        unscoped.push(group);
        continue;
      }
      const previous = entries.at(-1);
      if (turnId && previous?.turnId === turnId) {
        previous.groups.push(...unscoped, group);
        unscoped.length = 0;
        continue;
      }
      flushUnscoped();
      const conversationTurnId = turnId
        ? (conversationTurnsBySummaryRun.get(turnId) ?? conversationTurnsByUserRun.get(turnId))
        : isNavigationMessage(message) &&
            message.settled &&
            !message.delivery &&
            !message.pendingSave
          ? message.conversationTurnId
          : undefined;
      const userRun = !turnId && conversationTurnId ? inputTurn(message) : undefined;
      if (userRun && conversationTurnId)
        conversationTurnsByUserRun.set(userRun, conversationTurnId);
      entries.push({
        key: turnId
          ? seenTurnIds.has(turnId)
            ? `${turnEntryKey(turnId)}:after:${message.presentationKey ?? message.id}`
            : turnEntryKey(turnId)
          : (message.presentationKey ?? message.id),
        turnId,
        conversationTurnId: conversationTurnId ?? undefined,
        groups: [group],
      });
      if (turnId) seenTurnIds.add(turnId);
    }
    flushUnscoped();
    if (
      turnActivity &&
      turnActivity.turnId !== awaitingOpeningTurn &&
      !hiddenSummaryTurns.has(turnActivity.turnId) &&
      (isOngoingTurn(turnActivity) || turnActivity.status === 'cancelled') &&
      !seenTurnIds.has(turnActivity.turnId)
    ) {
      entries.push({
        key: turnEntryKey(turnActivity.turnId),
        turnId: turnActivity.turnId,
        conversationTurnId:
          conversationTurnsBySummaryRun.get(turnActivity.turnId) ??
          conversationTurnsByUserRun.get(turnActivity.turnId),
        groups: [],
      });
    }
    const lastEntryByTurn = new Map(
      entries.filter((entry) => entry.turnId).map((entry) => [entry.turnId, entry]),
    );
    const chainLinkTargets = new Set<string>();
    const visibleEntries: (typeof entries)[] = [];
    if (continuationParents.size || resultOpeningTurns.size || conversationTurnsBySummaryRun.size) {
      const chainByTurn = new Map<string, string>();
      const lastEntryByChain = new Map<string, (typeof entries)[number]>();
      let previousTurnEntry: (typeof entries)[number] | undefined;
      let latestUserInput: number | undefined;
      let latestUserTurnId: string | undefined;
      let latestUserReply: number | undefined;
      for (const [index, entry] of entries.entries()) {
        if (!entry.turnId) {
          const message = entry.groups[0]?.[0];
          if (message && isNavigationMessage(message)) {
            previousTurnEntry = undefined;
            if (message.settled && !message.delivery && !message.pendingSave) {
              latestUserInput = visibleEntries.length;
              latestUserTurnId = inputTurn(message);
              latestUserReply = undefined;
            }
          }
          visibleEntries.push([entry]);
          continue;
        }
        const continuation = continuationParents.get(entry.turnId);
        const parent = continuation?.parent;
        const chainId = parent ? (chainByTurn.get(parent) ?? parent) : entry.turnId;
        chainByTurn.set(entry.turnId, chainId);
        let appended = false;
        if (
          resultOpeningTurns.has(entry.turnId) ||
          continuation?.agentReport ||
          conversationTurnsBySummaryRun.has(entry.turnId)
        ) {
          entry.continuation = { kind: 'agent_summary' };
          const tailIndex = visibleEntries.length - 1;
          const tail = visibleEntries[tailIndex];
          // An intervening row keeps its chronological position and focus.
          // Only old histories without a saved owner use visual adjacency.
          const joinsTail = conversationTurnsBySummaryRun.has(entry.turnId)
            ? !!entry.conversationTurnId &&
              tail?.[0]?.conversationTurnId === entry.conversationTurnId
            : (latestUserReply ?? latestUserInput) === tailIndex;
          if (tail && joinsTail) {
            const sections = tail;
            const first = sections[0]!;
            if (first.turnId) first.anchorWithinTurn = entry.anchorWithinTurn = true;
            sections.push(entry);
            appended = true;
          }
        } else if (parent) {
          const last = lastEntryByChain.get(chainId);
          const previousEntryKey = last !== previousTurnEntry ? last?.key : undefined;
          entry.chainId = chainId;
          entry.continuation = { kind: 'linked', previousEntryKey };
          if (previousEntryKey) chainLinkTargets.add(previousEntryKey);
          if (last && last.turnId !== entry.turnId && last === entries[index - 1]) {
            const visibleEntry = visibleEntries.at(-1)!;
            visibleEntry.push(entry);
            last.intermediateReply = true;
            last.anchorWithinTurn = entry.anchorWithinTurn = true;
            appended = true;
          }
        }
        if (!appended) {
          if (entry.continuation?.kind !== 'agent_summary' && latestUserTurnId === entry.turnId)
            latestUserReply ??= visibleEntries.length;
          visibleEntries.push([entry]);
        }
        lastEntryByChain.set(chainId, entry);
        previousTurnEntry = entry;
      }
    } else for (const entry of entries) visibleEntries.push([entry]);
    const summaryReplacesReply = (runId: string) => {
      const terminal = terminalByTurn.get(runId)?.turnTerminalStatus;
      return terminal === undefined || terminal === 'completed';
    };
    const lastFinalEntryByConversationTurn = new Map<string, (typeof entries)[number]>();
    for (const entry of entries) {
      if (!entry.turnId || !entry.conversationTurnId) continue;
      if (entry.continuation?.kind === 'agent_summary') {
        if (!summaryReplacesReply(entry.turnId)) continue;
        const previous = lastFinalEntryByConversationTurn.get(entry.conversationTurnId);
        if (previous && previous.turnId !== entry.turnId) previous.intermediateReply = true;
      }
      const reply = finalReplyByTurn.get(entry.turnId);
      if (reply && entry.groups.some(([message]) => message?.id === reply.id))
        lastFinalEntryByConversationTurn.set(entry.conversationTurnId, entry);
    }
    // The accepted Run can be observed before the result notice and its reply.
    // Retire the previous footer without creating a visible empty segment.
    for (const summary of summariesBeforeOpening) {
      if (!summaryReplacesReply(summary.turnId!)) continue;
      const previous = lastFinalEntryByConversationTurn.get(summary.conversationTurnId!);
      if (!previous?.turnId) continue;
      const previousStart = timingByTurn.get(previous.turnId)?.turnStartedAtMs;
      if (previousStart === undefined || (summary.turnStartedAtMs ?? 0) >= previousStart)
        previous.intermediateReply = true;
    }
    // A visible Turn can contain several sequential Runtime Runs. Its header
    // describes their current owner, while each Run keeps its own disclosure.
    const sharedTurnSummaries = new Map<
      string,
      { showHeader: boolean; summary?: SharedTurnSummary }
    >();
    for (const visibleEntry of visibleEntries) {
      // An automatic summary keeps its own process and timer.
      const sections = visibleEntry.filter(
        (section) => section.turnId && section.continuation?.kind !== 'agent_summary',
      );
      if (sections.length <= 1) continue;
      const last = sections.at(-1)!;
      const runId = last.turnId!;
      const current =
        lastEntryByTurn.get(runId) === last && turnActivity?.turnId === runId
          ? turnActivity
          : undefined;
      const timing = timingByTurn.get(runId);
      const terminal = terminalByTurn.get(runId)?.turnTerminalStatus;
      let summary: SharedTurnSummary | undefined;
      if (!terminal && current && !current.executionUnconfirmed) {
        if (
          current.status === 'running' &&
          !current.hideRunningStatus &&
          !current.waitingForAgents &&
          (!current.unavailable || timing?.turnStartedAtMs !== undefined)
        )
          summary = {
            kind: 'running',
            startedAtMs:
              current.responsePhase === 'reconnecting' ? undefined : timing?.turnStartedAtMs,
            timerUntilMs: current.timerUntilMs,
            label: current.automaticAgentSummary ? agentSummaryTurnLabel : runningTurnLabel,
          };
        else if (current.status === 'waiting' && !runningToolTurns.has(runId))
          summary = { kind: 'notice', label: '正在等待' };
        else if (current.status === 'cancelling') summary = { kind: 'notice', label: '正在停止' };
        else if (current.status === 'queued') summary = { kind: 'notice', label: '等待处理' };
        else if (current.status === 'recovery_required')
          summary = { kind: 'notice', label: '需要恢复' };
      }
      if (!summary && (terminal || (!isOngoingTurn(current) && finalReplyByTurn.has(runId)))) {
        const completedRuns = new Set(sections.map((section) => section.turnId!));
        let duration: number | undefined = 0;
        for (const id of completedRuns) {
          const times = timingByTurn.get(id);
          const interval = turnElapsedMilliseconds(times?.turnStartedAtMs, times?.turnFinishedAtMs);
          if (interval === undefined) {
            duration = undefined;
            break;
          }
          duration += interval;
        }
        summary = { kind: 'elapsed', duration };
      }
      // Keep live summary progress with the new reply; elapsed history keeps
      // one header for the whole visible chain.
      const header =
        current?.automaticAgentSummary && summary?.kind !== 'elapsed' ? last : sections[0];
      for (const section of sections)
        sharedTurnSummaries.set(section.key, { showHeader: section === header, summary });
    }
    const renderGroup = (
      group: Message[],
      placement: 'standalone' | 'process' | 'result' | 'trace' = 'standalone',
      {
        traceSummaryTitle,
        parentDisclosureOpen = true,
        defaultImageOpen,
        showReplyMetadata = true,
        turnOutputs,
      }: {
        traceSummaryTitle?: string;
        parentDisclosureOpen?: boolean;
        defaultImageOpen?: boolean;
        showReplyMetadata?: boolean;
        turnOutputs?: ReactNode;
      } = {},
    ) => {
      const message = group[0]!;
      if (structural(message)) return null;
      if (renderMessage)
        return (
          <div key={message.presentationKey ?? message.id} className="message-group">
            <article className={`message ${message.role}`} aria-label={`${message.role} 消息`}>
              {renderMessage(message)}
              {turnOutputs}
            </article>
          </div>
        );
      if (message.systemKind === 'agent_result' && message.agentResult)
        return (
          <AgentResultNotice
            key={message.presentationKey ?? message.id}
            messageId={message.id}
            result={message.agentResult}
            opening={traceTurns ? message.agentResultOpening : undefined}
            expanded={!!expanded[message.id]}
            restoredExpanded={restoredExpanded.current.has(message.id)}
            onToggle={(open) => onTraceToggle(message.id, open)}
            onOpenChild={onOpenAgentResultChild}
          />
        );
      if (message.systemKind === 'agent_message' && message.agentMessage)
        return (
          <AgentMailNotice
            key={message.presentationKey ?? message.id}
            message={message}
            mail={message.agentMessage}
            expanded={!!expanded[message.id]}
            restoredExpanded={restoredExpanded.current.has(message.id)}
            onToggle={(open) => onTraceToggle(message.id, open)}
            openFile={openFile}
            renderContent={renderMessageContent}
          />
        );
      // A host-provided group starts with its first tool, before metadata arrives.
      // Its disclosure and DOM survive subsequent receipts and additional tools.
      const inTrace = placement === 'trace';
      const aggregate =
        !inTrace &&
        !(traceTurns && isStandaloneTraceTool(message)) &&
        (group.length > 1 || !!message.presentationGroupId);
      const activityKey = aggregate
        ? `activity-group:${message.presentationGroupId ?? message.presentationKey ?? message.id}`
        : `activity:${message.presentationKey ?? message.id}`;
      const toggle = (open: boolean) => (inTrace ? onTraceToggle : onToggle)(activityKey, open);
      if (message.role === 'tool' && renderToolActivity)
        return (
          <Fragment key={activityKey}>
            {renderToolActivity(group, {
              aggregate,
              expanded: expanded[activityKey],
              inTrace,
              directTraceDetails: false,
              traceSummaryTitle,
              parentDisclosureOpen,
              defaultImageOpen,
              activityId: activityKey,
              restoredExpanded: restoredExpanded.current,
              expandedItems: expanded,
              onToggle: toggle,
              onToggleItem: inTrace ? onTraceToggle : onToggle,
            })}
          </Fragment>
        );
      return message.role === 'tool' ? (
        <ToolActivity
          key={activityKey}
          messages={group}
          aggregate={aggregate}
          inTrace={inTrace}
          traceSummaryTitle={traceSummaryTitle}
          parentDisclosureOpen={parentDisclosureOpen}
          defaultImageOpen={defaultImageOpen}
          suppressGenericFailure={
            message.toolName === 'task' &&
            (children.get(message.id.slice(5)) ?? []).some(
              (child) =>
                child.role === 'subagent' &&
                ['failed', 'interrupted', 'cancelled'].includes(child.status ?? '') &&
                !!child.text?.trim(),
            )
          }
          expanded={expanded[activityKey]}
          activityId={activityKey}
          restoredExpanded={restoredExpanded.current}
          expandedItems={expanded}
          onToggleItem={onToggle}
          onToggle={toggle}
          openFile={openFile}
          childDetail={parentTaskDetail(message, group.length)}
          childDetailForMessage={(item) => parentTaskDetail(item, 1)}
          hasChildren={(item) =>
            children.get(item.id.slice(5))?.some((child) => child.role === 'subagent') ?? false
          }
          renderChildren={(toolCallId, taskExpanded) =>
            children
              .get(toolCallId)
              ?.map((child) =>
                child.role === 'subagent' ? (
                  <MessageItem
                    key={child.id}
                    message={childWithUniqueSteps(child)}
                    inlineProcess
                    childTools={childTools.get(child.id.slice(9))}
                    expandedItems={expanded}
                    restoredExpanded={restoredExpanded.current}
                    expanded={expanded[child.id]}
                    showProcess={taskExpanded}
                    onToggle={onToggle}
                    openFile={openFile}
                  />
                ) : null,
              )
          }
        />
      ) : (
        <div key={message.presentationKey ?? message.id} className="message-group">
          <MessageItem
            turnOutputs={turnOutputs}
            message={childWithUniqueSteps(message)}
            childDetail={childDetail(message)}
            childTools={
              message.role === 'subagent' ? childTools.get(message.id.slice(9)) : undefined
            }
            expandedItems={expanded}
            restoredExpanded={restoredExpanded.current}
            expanded={expanded[message.id]}
            onToggle={onToggle}
            openFile={openFile}
            writeClipboardText={writeClipboardText}
            renderContent={renderMessageContent}
            renderAttachments={renderMessageAttachments}
            renderActions={renderMessageActions}
            showMetadata={
              message.role === 'user' ||
              (placement !== 'process' && (message.role !== 'assistant' || showReplyMetadata))
            }
            latestReplyCandidate={placement === 'result' && message.finalReply === true}
            copyText={
              message.role === 'user' && message.settled && !message.delivery && message.text
                ? message.copyText === null
                  ? undefined
                  : (message.copyText ?? message.text)
                : assistantTurnCopies.get(message.id)
            }
            copyRole={message.role === 'user' ? 'user' : 'assistant'}
          />
        </div>
      );
    };
    const renderEntry = (
      entry: (typeof entries)[number],
      openTurns: string[],
      traceProcesses: Map<string, boolean>,
    ): Pick<RetainedEntry, 'content' | 'turnStatus'> => {
      if (!entry.turnId)
        return {
          content: (
            <Fragment key={entry.key}>{entry.groups.map((group) => renderGroup(group))}</Fragment>
          ),
        };
      const finalGroup = entry.groups.find(
        ([message]) => message?.id === finalReplyByTurn.get(entry.turnId!)?.id,
      );
      const agentSummaryContinuation = entry.continuation?.kind === 'agent_summary';
      const previousEntryKey =
        entry.continuation?.kind === 'linked' ? entry.continuation.previousEntryKey : undefined;
      const resultNotices = entry.groups.filter(
        ([message]) => message?.systemKind === 'agent_result',
      );
      const failureGroups = entry.groups.filter(([message]) => !!message && isTurnFailure(message));
      const processGroups = entry.groups.filter(
        (group) =>
          group !== finalGroup && group[0]?.systemKind !== 'agent_result' && !structural(group[0]!),
      );
      const sealed =
        finalGroup?.[0]?.sealedTurn ||
        processGroups.some((group) => group.some((message) => message.sealedTurn));
      const activity = turnActivity?.turnId === entry.turnId ? turnActivity : undefined;
      const timing = timingByTurn.get(entry.turnId);
      const terminal = terminalByTurn.get(entry.turnId);
      const terminalStatus = terminal?.turnTerminalStatus;
      const active =
        !sealed &&
        !terminalStatus &&
        (activity && !activity.unavailable
          ? isLiveTurn(activity)
          : !turnActivity &&
            entry.groups.some((group) => group.some((message) => !message.settled)));
      // A model/tool receipt does not end its owning Turn. A temporarily
      // unavailable activity still retains its last known unfinished lifecycle.
      const ongoing =
        !terminalStatus && failureGroups.length === 0 && (isOngoingTurn(activity) || active);
      const failed = terminalStatus
        ? terminalStatus === 'failed'
        : activity?.status === 'failed' || failureGroups.length > 0;
      const cancelled = terminalStatus
        ? terminalStatus === 'cancelled'
        : activity?.status === 'cancelled' ||
          processGroups.some((group) =>
            group.some((message) => message.role === 'assistant' && message.status === 'cancelled'),
          );
      const aborted = terminalStatus === 'aborted';
      const unsuccessful = failed || cancelled || aborted;
      const runningTool = runningToolTurns.has(entry.turnId);
      const waitingForContent = processGroups.length === 0;
      const preparationLabel =
        activity?.status === 'creating_session'
          ? '正在创建会话…'
          : activity?.status === 'preparing'
            ? '正在准备回复…'
            : undefined;
      const thinking =
        thinkingTurns.has(entry.turnId) ||
        (waitingForContent && activity?.responsePhase === 'thinking');
      const completed =
        !unsuccessful &&
        ((!!finalGroup && !ongoing) ||
          terminalStatus === 'completed' ||
          activity?.status === 'completed');
      // The Run owns response activity across model/tool/approval phases. A
      // temporary observation failure is not a terminal fact. Only the last
      // entry for an exact Turn carries its indicator, outside process collapse.
      const lastTurnEntry = entry === lastEntryByTurn.get(entry.turnId);
      const responding =
        lastTurnEntry &&
        !terminalStatus &&
        !processGroups.some((group) =>
          group.some((message) => message.systemKind === 'model_connection' && !message.settled),
        ) &&
        (activity ? isLiveTurn(activity) : active && !completed && !unsuccessful);
      const waitingForAgents =
        responding && !activity?.executionUnconfirmed && activity?.status !== 'cancelling'
          ? activity?.waitingForAgents
          : undefined;
      const agentWaitLabel =
        typeof waitingForAgents === 'number'
          ? `正在等待 ${waitingForAgents} 个子 Agent`
          : waitingForAgents
            ? '正在等待子 Agent 结果'
            : undefined;
      const ended = completed || unsuccessful;
      const finishedDuration =
        lastTurnEntry && ended
          ? turnElapsedMilliseconds(timing?.turnStartedAtMs, timing?.turnFinishedAtMs)
          : undefined;
      const finishedLabel =
        finishedDuration === undefined ? '用时未知' : `用时 ${formatTurnElapsed(finishedDuration)}`;
      // The Run can end before its final saved reply replaces the live body.
      const lastProcessMessage = processGroups.at(-1)?.[0];
      const retainingReply =
        completed &&
        !finalReplyByTurn.has(entry.turnId) &&
        lastProcessMessage?.role === 'assistant' &&
        !lastProcessMessage.settled;
      const trackOpen = (id: string) => {
        openTurns.push(id);
        if (restore.current) restoredExpanded.current.add(id);
      };
      const turnOutputs =
        ((finalGroup && finalGroup[0]?.id === finalReplyByTurn.get(entry.turnId)?.id) ||
          (!finalReplyByTurn.has(entry.turnId) &&
            lastTurnEntry &&
            (ended || failureGroups.length > 0))) &&
        renderTurnOutputs?.({
          turnId: entry.turnId,
          finalMessageId: finalGroup?.[0]?.id,
          terminalStatus,
        });
      if (traceTurns) {
        // Completion facts can reach the end of the projection before the owning
        // history. Keep its file reader available while the turn header waits.
        if (
          completed &&
          !finalGroup &&
          processGroups.length === 0 &&
          resultNotices.length === 0 &&
          !inputTurns.has(entry.turnId)
        )
          return { content: turnOutputs, turnStatus: 'completed' };
        const turnKey = `turn:${entry.turnId}:complete`;
        const traceLayoutPending =
          windowHistory &&
          sealed &&
          !committedOpenTurns.current.includes(turnKey) &&
          ((missingEarlierHistory && !contiguousInputTurns.has(entry.turnId)) ||
            pendingTraceToolTurns?.has(entry.turnId));
        const messages = processGroups.flat();
        const lastMessage = messages.at(-1);
        const showElapsed = lastTurnEntry && ended && (!sealed || finishedDuration !== undefined);
        const shared = sharedTurnSummaries.get(entry.key);
        const sharedHeader = shared?.showHeader ? shared.summary : undefined;
        const showOwnElapsed = !shared && showElapsed && !entry.continuation;
        const showRunning =
          sharedHeader?.kind === 'running' ||
          (!shared &&
            lastTurnEntry &&
            !ended &&
            !agentWaitLabel &&
            activity?.status === 'running' &&
            !activity.hideRunningStatus &&
            !activity.executionUnconfirmed &&
            (!activity.unavailable || timing?.turnStartedAtMs !== undefined));
        // Keep the trailing live body and its saved final reply under the same
        // keyed parent, outside the process disclosure.
        const reply =
          finalGroup?.[0] ??
          ((!showElapsed || completed) && lastMessage?.role === 'assistant'
            ? lastMessage
            : undefined);
        const blocks: Message[][] = [];
        for (const group of processGroups) {
          const message = group[0]!;
          const previous = blocks.at(-1);
          if (
            isConversationTraceStep(message) &&
            previous?.[0] &&
            isConversationTraceStep(previous[0])
          )
            previous.push(...group);
          else if (!message.tracePending) blocks.push([...group]);
        }
        const segments: { start: number; blocks: Message[][]; collapsible: boolean }[] = [];
        for (const [index, block] of blocks.entries()) {
          const message = block[0]!;
          const collapsible =
            message.role !== 'assistant' && message.systemKind !== 'model_connection';
          const previous = segments.at(-1);
          if (collapsible && previous?.collapsible) previous.blocks.push(block);
          else segments.push({ start: index, blocks: [block], collapsible });
        }
        const showFailureFallback =
          !terminal?.suppressFailureNotice && !detailedFailureTurns.has(entry.turnId);
        const waitingLabel = lastTurnEntry
          ? failed && showFailureFallback
            ? '本轮异常结束'
            : aborted && showFailureFallback
              ? '本轮执行已中断'
              : cancelled
                ? terminal?.suppressStopNotice
                  ? undefined
                  : '你已停止'
                : activity?.status === 'recovery_required'
                  ? '需要恢复'
                  : activity?.status === 'cancelling'
                    ? '正在停止'
                    : activity?.status === 'queued'
                      ? '等待处理'
                      : activity?.status === 'waiting' &&
                          !activity.executionUnconfirmed &&
                          !runningTool
                        ? '正在等待'
                        : !reply &&
                            blocks.length === 0 &&
                            !activity?.executionUnconfirmed &&
                            !activity?.unavailable
                          ? preparationLabel
                          : undefined
          : undefined;
        const separateWaitingLabel =
          shared?.summary?.kind === 'notice' && shared.summary.label === waitingLabel
            ? undefined
            : waitingLabel;
        const hasProcess =
          !agentSummaryContinuation &&
          lastTurnEntry &&
          (sealed || showElapsed || ongoing) &&
          segments.some((segment) => segment.collapsible);
        const canToggleProcess = hasProcess && !unsuccessful;
        const pendingChildren = blocks.some((block) => block[0]?.agentWorkPending);
        const open =
          unsuccessful ||
          (expanded[turnKey] ??
            (pendingChildren || (committedTraceProcesses.current.get(turnKey) ?? ongoing)));
        if (!agentSummaryContinuation && lastTurnEntry) {
          if (ongoing || showElapsed) traceProcesses.set(turnKey, open);
          if (open && (hasProcess || ongoing) && !traceLayoutPending) trackOpen(turnKey);
        }
        const processLabel = showRunning
          ? sharedHeader?.kind === 'running'
            ? sharedHeader.label
            : activity?.automaticAgentSummary
              ? agentSummaryTurnLabel
              : runningTurnLabel
          : sharedHeader?.kind === 'elapsed'
            ? sharedHeader.duration === undefined
              ? '用时未知'
              : `用时 ${formatTurnElapsed(sharedHeader.duration)}`
            : showOwnElapsed
              ? finishedLabel
              : sharedHeader?.kind === 'notice'
                ? sharedHeader.label
                : (separateWaitingLabel ?? '处理过程');
        const waitingInSummary =
          hasProcess && !showElapsed && !!separateWaitingLabel && !showRunning;
        const statusContent = showRunning ? (
          <RunningTurnStatus
            startedAtMs={
              sharedHeader?.kind === 'running'
                ? sharedHeader.startedAtMs
                : activity?.responsePhase === 'reconnecting'
                  ? undefined
                  : timing?.turnStartedAtMs
            }
            timerUntilMs={
              sharedHeader?.kind === 'running' ? sharedHeader.timerUntilMs : activity?.timerUntilMs
            }
            label={processLabel}
          />
        ) : (
          <span
            className="agent-turn-status-label"
            role={waitingInSummary || sharedHeader?.kind === 'notice' ? 'status' : undefined}
          >
            {processLabel}
          </span>
        );
        const turnActive =
          !sealed &&
          !ended &&
          !activity?.executionUnconfirmed &&
          (!activity || activity.status === 'running' || activity.status === 'waiting');
        const renderBody = (group: Message[], showReply = false) => {
          const message = group[0]!;
          const imageTool = isImageViewTool(message);
          // The live tail and its saved reply use the same action space.
          const reserveReplyActions =
            showReply &&
            lastTurnEntry &&
            !renderMessage &&
            !unsuccessful &&
            (ongoing || completed) &&
            message.role === 'assistant' &&
            !message.finalReply &&
            !entry.intermediateReply &&
            !agentSummaryContinuation;
          return (
            <div
              key={message.presentationKey ?? message.id}
              className={cn('agent-turn-body', message.finalReply && 'agent-turn-final')}
              data-reply-actions-pending={reserveReplyActions || undefined}
            >
              {renderGroup(group, showReply || message.finalReply ? 'result' : 'process', {
                defaultImageOpen: imageTool && ongoing && turnActive,
                parentDisclosureOpen: !imageTool || !hasProcess || open,
                showReplyMetadata:
                  message.finalReply === true &&
                  !entry.intermediateReply &&
                  (!agentSummaryContinuation ||
                    (message === finalGroup?.[0] && !!assistantTurnCopies.get(message.id))),
                turnOutputs: message.id === finalGroup?.[0]?.id ? turnOutputs : undefined,
              })}
            </div>
          );
        };
        const renderBlock = (block: Message[], index: number) => {
          const first = block[0]!;
          if (!isConversationTraceStep(first)) return renderBody(block, first === reply);
          const steps = block.filter((item) => !item.tracePending);
          const tools = steps.filter((item) => item.role === 'tool');
          const currentTrace =
            ongoing && !ended && lastTurnEntry && !reply && index === blocks.length - 1;
          const interaction = turnActive ? traceInteractionTitle(tools) : undefined;
          const runningTool = turnActive ? latestRunningTraceTool(tools) : undefined;
          const trailing = block.at(-1);
          const activeReasoning =
            turnActive && currentTrace && (!activity || activity.status === 'running')
              ? steps.find(
                  (step) =>
                    step.role === 'thinking' &&
                    !step.settled &&
                    !step.executionUnconfirmed &&
                    (step.reasoningActive ??
                      (step === trailing && (!!step.text.trim() || !!step.reasoningSource))),
                )
              : undefined;
          const latestTool = currentTrace ? tools.at(-1) : undefined;
          // A settled plan result belongs in the ordered steps, not in the heading above them.
          const repeatPlanTool =
            steps.length > 1 && latestTool?.settled && latestTool.toolName?.startsWith('planning.');
          const completedSummary =
            !interaction && !runningTool && !activeReasoning && !currentTrace;
          const summary =
            mcpLoginTraceOutcome(tools, interaction) ??
            (runningTool
              ? toolTraceTitle(runningTool)
              : activeReasoning
                ? '思考中'
                : latestTool && !repeatPlanTool
                  ? toolTraceTitle(latestTool)
                  : tools.length
                    ? completedToolActions(tools) || '工具执行'
                    : '已思考');
          const boundary = blocks[index - 1]?.[0];
          const id = boundary ? traceKey(boundary) : `trace-turn:${entry.key}`;
          const running = !interaction && (!!runningTool || !!activeReasoning);
          const showProgress =
            !agentWaitLabel &&
            (running ||
              (!interaction && currentTrace && turnActive && activity?.status === 'running'));
          if ((!hasProcess || open) && expanded[id] === true) trackOpen(id);
          return (
            <ConversationTrace
              key={id}
              id={id}
              steps={steps}
              label={summary}
              running={running}
              showProgress={showProgress}
              activeReasoning={activeReasoning}
              interactionTitle={interaction}
              summarizeTools={completedSummary}
              processOpen={!hasProcess || open}
              notice={
                turnActive &&
                block.some((item) => item.toolStopping && !item.executionUnconfirmed) && (
                  <p className="conversation-turn-notice" role="status">
                    已请求停止，等待执行结果。
                  </p>
                )
              }
              expanded={expanded}
              restoredExpanded={restoredExpanded.current}
              onToggle={onTraceToggle}
              renderTool={(item, parentDisclosureOpen, traceSummaryTitle) =>
                renderGroup(
                  [
                    steps.length === 1 && !item.settled && activity?.executionUnconfirmed
                      ? { ...item, executionUnconfirmed: true }
                      : item,
                  ],
                  'trace',
                  { parentDisclosureOpen, traceSummaryTitle },
                )
              }
              renderReasoning={renderReasoning}
            />
          );
        };
        const processId = (start: number) =>
          `${traceContentId}-${encodeURIComponent(JSON.stringify(entry.key))}-${start}`;
        const process = canToggleProcess ? (
          <TurnSummary
            label={processLabel}
            open={open}
            contentIds={segments
              .filter((segment) => segment.collapsible)
              .map(({ start }) => processId(start))
              .join(' ')}
          >
            {statusContent}
          </TurnSummary>
        ) : hasProcess || sharedHeader || showOwnElapsed || showRunning ? (
          <div key={turnKey} className="agent-turn-summary agent-turn-summary-static">
            {statusContent}
          </div>
        ) : null;
        const content = segments.flatMap(({ start, blocks: section, collapsible }) => {
          // Historical tools in the first page can belong to a block whose
          // beginning or classification is still being read. Keep prose readable.
          const renderSection = () =>
            collapsible && traceLayoutPending
              ? null
              : section.map((block, index) => renderBlock(block, start + index));
          if (!hasProcess || !collapsible) return renderSection();
          const boundary = blocks[start - 1]?.[0];
          return [
            <DeferredProcessContent
              key={boundary ? `process:${traceKey(boundary)}` : turnKey}
              id={processId(start)}
              open={open}
              aria-busy={
                traceLayoutPending || pendingTraceToolTurns?.has(entry.turnId!) || undefined
              }
              className="agent-turn-content"
              render={() => <div className="conversation-trace-process">{renderSection()}</div>}
            />,
          ];
        });
        if (lastTurnEntry && terminalStatus && (terminalStatus !== 'completed' || finalGroup))
          content.push(
            <Fragment key="turn-details">
              {renderTurnDetails?.({ turnId: entry.turnId, terminalStatus })}
            </Fragment>,
          );
        if (finalGroup) content.push(renderBody(finalGroup, true));
        const chainLinkTarget = chainLinkTargets.has(entry.key);
        return {
          turnStatus: terminalStatus ?? activity?.status ?? (completed ? 'completed' : 'unknown'),
          content: (
            <ConversationTraceSegment
              key={entry.key}
              open={hasProcess && open}
              onOpenChange={canToggleProcess ? (next) => onTraceToggle(turnKey, next) : undefined}
              className={cn('conversation-trace-turn', hasProcess && 'agent-turn-process')}
              data-conversation-entry-key={
                preserveReadingAnchor && entry.anchorWithinTurn ? entry.key : undefined
              }
              data-conversation-turn-entry={chainLinkTarget ? entry.key : undefined}
              data-conversation-turn-id={entry.conversationTurnId}
              data-conversation-turn-continuation={entry.continuation ? true : undefined}
              data-intermediate-reply={entry.intermediateReply || undefined}
              tabIndex={chainLinkTarget ? -1 : undefined}
              data-instant-open={
                (hasProcess &&
                  (unsuccessful ||
                    ((ongoing || pendingChildren) && expanded[turnKey] === undefined))) ||
                undefined
              }
              data-restored-expanded={
                (hasProcess && restoredExpanded.current.has(turnKey)) || undefined
              }
            >
              {previousEntryKey && (
                <NativeButton
                  type="button"
                  className="conversation-turn-chain-link"
                  onClick={() => jumpToTurnEntry(previousEntryKey)}
                >
                  <HugeiconsIcon icon={Link01Icon} aria-hidden="true" />
                  查看上一段任务回复
                </NativeButton>
              )}
              {resultNotices.map((group) => renderBody(group))}
              {process}
              {content}
              {!finalGroup && turnOutputs}
              {separateWaitingLabel && !waitingInSummary && (
                <small className="conversation-turn-notice" role="status">
                  {separateWaitingLabel}
                </small>
              )}
              {agentWaitLabel && !activity?.agentWaitInGroup && (
                <small className="conversation-turn-notice" role="status">
                  {agentWaitLabel}
                </small>
              )}
            </ConversationTraceSegment>
          ),
        };
      }
      const liveNote = responding
        ? ((activity?.agentWaitInGroup ? undefined : agentWaitLabel) ??
          (active && thinking && !runningTool && (!activity || activity.status === 'running')
            ? '正在思考…'
            : waitingForContent
              ? (preparationLabel ??
                (activity?.responsePhase === 'preparing' ? '正在准备回复…' : undefined))
              : undefined))
        : undefined;
      const label = !lastTurnEntry
        ? '处理过程'
        : diagnostics &&
            !terminalStatus &&
            activity?.executionUnconfirmed &&
            isOngoingTurn(activity)
          ? '执行状态待核实'
          : diagnostics && !terminalStatus && activity?.unavailable
            ? '上次确认状态'
            : ended
              ? finishedDuration === undefined
                ? '用时未知'
                : '用时'
              : activity?.status === 'recovery_required'
                ? '需要恢复'
                : activity?.status === 'cancelling'
                  ? '正在停止'
                  : activity?.status === 'waiting'
                    ? '正在等待'
                    : activity?.status === 'queued'
                      ? '等待处理'
                      : responding && !liveNote
                        ? runningTurnLabel
                        : '处理过程';
      const showProcess = processGroups.length > 0;
      const settled =
        !!terminalStatus ||
        failureGroups.length > 0 ||
        ['completed', 'failed', 'cancelled'].includes(activity?.status ?? '') ||
        (!!finalGroup && !ongoing);
      // Settlement regroups the final reply outside the process. Start a new
      // container so the old process cannot repaint during its exit animation.
      const turnKey = `turn:${entry.turnId}:${settled && !retainingReply ? 'complete' : 'process'}`;
      const canToggleProcess = settled && !unsuccessful;
      const open = !canToggleProcess || (expanded[turnKey] ?? retainingReply);
      // Cold history and restored readings start at their full height. Replaying
      // the default-open process moves the transcript for the entire animation.
      // A later user toggle removes this marker and keeps the normal animation.
      if (showProcess && open) trackOpen(turnKey);
      const statusContent = (
        <span
          className="agent-turn-status-label"
          role={active && label !== '处理过程' ? 'status' : undefined}
        >
          {label}
          {lastTurnEntry &&
            (activity?.status !== 'running' || activity.responsePhase !== 'reconnecting') &&
            (!ended || finishedDuration !== undefined) && (
              <TurnElapsed
                startedAtMs={timing?.turnStartedAtMs}
                finishedAtMs={timing?.turnFinishedAtMs}
                prefix={finishedDuration !== undefined ? ' ' : ' · 用时 '}
              />
            )}
        </span>
      );
      return {
        content: (
          <section
            key={entry.key}
            className="agent-turn"
            data-turn-status={
              failed
                ? 'failed'
                : cancelled
                  ? 'cancelled'
                  : aborted
                    ? 'aborted'
                    : (terminalStatus ?? activity?.status ?? (active ? 'running' : 'unknown'))
            }
          >
            {showProcess && (
              <Collapsible
                key={turnKey}
                asChild
                open={open}
                disabled={!canToggleProcess}
                onOpenChange={canToggleProcess ? (next) => onToggle(turnKey, next) : undefined}
              >
                <div
                  className="agent-turn-process"
                  data-instant-open={!canToggleProcess || undefined}
                  data-restored-expanded={restoredExpanded.current.has(turnKey) || undefined}
                >
                  {canToggleProcess ? (
                    <TurnSummary
                      label={finishedDuration === undefined ? label : finishedLabel}
                      open={open}
                      contentIds={`${traceContentId}-${encodeURIComponent(entry.key)}`}
                    >
                      {statusContent}
                    </TurnSummary>
                  ) : (
                    <div className="agent-turn-summary-row">
                      <div
                        className="agent-turn-summary agent-turn-summary-static"
                        role={settled ? undefined : 'status'}
                      >
                        {statusContent}
                      </div>
                    </div>
                  )}
                  <DeferredProcessContent
                    id={`${traceContentId}-${encodeURIComponent(entry.key)}`}
                    open={open}
                    className="agent-turn-content"
                    render={() => (
                      <section className="agent-turn-process-messages" aria-label="本轮处理过程">
                        {processGroups.map((group) =>
                          renderGroup(group, 'process', { parentDisclosureOpen: open }),
                        )}
                      </section>
                    )}
                  />
                </div>
              </Collapsible>
            )}
            {!showProcess &&
              (finalGroup || failureGroups.length === 0) &&
              (!liveNote || label !== '处理过程') && (
                <div className="agent-turn-summary agent-turn-summary-static" role="status">
                  {statusContent}
                </div>
              )}
            {finalGroup && (
              <div className="agent-turn-final">
                {renderGroup(finalGroup, 'result', { turnOutputs })}
              </div>
            )}
            {!finalGroup && turnOutputs}
            {liveNote && (
              <small className="response-status" role="status">
                <span className="inline-block motion-safe:shimmer shimmer-duration-1500">
                  {liveNote}
                </span>
              </small>
            )}
          </section>
        ),
      };
    };
    const busy =
      isLiveTurn(turnActivity) ||
      messages.some(
        (message) =>
          !message.executionUnconfirmed &&
          !(message.turnId === turnActivity?.turnId && turnActivity?.executionUnconfirmed) &&
          message.systemKind !== 'turn_timing' &&
          (!message.turnId || !terminalByTurn.get(message.turnId)?.turnTerminalStatus) &&
          (message.delivery === 'sending' ||
            ((message.role === 'assistant' ||
              message.role === 'tool' ||
              message.role === 'subagent' ||
              message.role === 'thinking' ||
              message.role === 'system') &&
              !message.settled)),
      );
    const entryFacts = (entry: (typeof entries)[number]) => {
      if (!historyEntryFacts || !traceTurns || loading) return;
      const { turnId } = entry;
      if (turnId && turnId === turnActivity?.turnId) return;
      const rows = entry.groups.flat();
      const terminal = turnId ? terminalByTurn.get(turnId)?.turnTerminalStatus : undefined;
      const final = turnId ? finalReplyByTurn.get(turnId) : undefined;
      if (turnId && !terminal && !final) return;
      if (
        !rows.length ||
        rows.some((row) => row.delivery || (!terminal && (!row.settled || row.tracePending)))
      )
        return;

      const timing = turnId ? timingByTurn.get(turnId) : undefined;
      const keys = new Set<string>([`trace-turn:${entry.key}`]);
      if (turnId) keys.add(`turn:${turnId}:complete`);
      const related = rows.flatMap((row) =>
        row.role === 'tool' ? (children.get(row.id.slice(5)) ?? []) : [],
      );
      const groupMembers = rows.flatMap(
        (row) => groupedTools.get(row.presentationKey ?? row.id) ?? [],
      );
      for (const row of [...rows, ...related, ...groupMembers]) {
        const key = row.presentationKey ?? row.id;
        for (const id of [
          row.id,
          key,
          traceKey(row),
          `activity:${key}`,
          `activity-group:${row.presentationGroupId ?? key}`,
        ])
          keys.add(id);
        for (const step of row.steps ?? []) keys.add(`subagent-step:${step.id}`);
        if (row.role === 'subagent')
          for (const tool of childTools.get(row.id.slice(9)) ?? []) keys.add(tool.id);
      }
      const messageSignature = (row: Message) =>
        savedMessageSignature(messageSignatures.current, row);
      const hostFacts = historyEntryFacts([...rows, ...groupMembers], turnId);
      const childRows = [...rows, ...related].filter((row) => row.role === 'subagent');
      return [
        diagnostics,
        openFile,
        writeClipboardText,
        onOpenChildSession,
        rows.some((row) => row.agentResult) ? onOpenAgentResultChild : undefined,
        turnId,
        entry.conversationTurnId,
        entry.chainId,
        entry.continuation?.kind,
        entry.continuation?.kind === 'linked' ? entry.continuation.previousEntryKey : undefined,
        entry.intermediateReply,
        entry.anchorWithinTurn,
        JSON.stringify(sharedTurnSummaries.get(entry.key)),
        chainLinkTargets.has(entry.key),
        terminal,
        final?.id,
        timing?.turnStartedAtMs,
        timing?.turnFinishedAtMs,
        lastEntryByTurn.get(turnId ?? '') === entry,
        turnId && pendingTraceToolTurns?.has(turnId),
        !!turnId && inputTurns.has(turnId),
        missingEarlierHistory && !!turnId && !contiguousInputTurns.has(turnId),
        runningToolTurns.has(turnId ?? ''),
        thinkingTurns.has(turnId ?? ''),
        entry.groups.length,
        ...entry.groups.flatMap((group) => [group.length, ...group.map(messageSignature)]),
        related.length,
        ...related.map(messageSignature),
        groupMembers.length,
        ...groupMembers.map(messageSignature),
        childRows.length,
        ...childRows.flatMap((row) => {
          const id = row.id.slice(9);
          const tools = childTools.get(id) ?? [];
          return [childSessionIdsByTaskId?.get(id), tools.length, ...tools.map(messageSignature)];
        }),
        keys.size,
        ...[...keys].flatMap((key) => [key, expanded[key], restoredExpanded.current.has(key)]),
        ...hostFacts,
      ];
    };
    return {
      visibleEntries,
      entryFacts,
      renderEntry,
      latestReplyId: latestFinalReply?.id,
      empty: entries.length === 0 && awaitingOpeningTurn === undefined,
      busy,
    };
  }, [
    messages,
    turnActivity,
    expanded,
    diagnostics,
    renderMessage,
    renderMessageContent,
    renderMessageAttachments,
    renderMessageActions,
    renderTurnOutputs,
    renderTurnDetails,
    renderToolActivity,
    traceTurns,
    pendingTraceToolTurns,
    renderReasoning,
    historyEntryFacts,
    childSessionIdsByTaskId,
    onOpenChildSession,
    onOpenAgentResultChild,
    openFile,
    writeClipboardText,
    onToggle,
    jumpToTurnEntry,
    restoredMarkerSignature,
    loading,
    missingEarlierHistory,
    openingInputIds,
    windowHistory,
    preserveReadingAnchor,
    traceContentId,
  ]);
  const { empty, busy } = projection;
  const visibleEntries = projection.visibleEntries;
  const forkAfter = forkDivider?.afterMessageId;
  const forkIndex = useMemo(() => {
    if (forkAfter === null) return 0;
    if (forkAfter === undefined) return -1;
    const index = visibleEntries.findIndex((segments) =>
      segments.some(({ groups }) =>
        groups.some((group) => group.some(({ id }) => id === forkAfter)),
      ),
    );
    return index < 0 ? -1 : index + 1;
  }, [forkAfter, visibleEntries]);
  const forkLayoutKey = forkIndex < 0 ? undefined : JSON.stringify(['fork-divider', forkAfter]);
  const [tallHistory, setTallHistory] = useState(() => {
    const layout = initialReading?.rowLayout;
    return !!layout && layout.viewportHeight > 0 && layout.rowEnd >= layout.viewportHeight * 6;
  });
  const canWindow = windowHistory && !loading && !showAllHistory && !focusMessage;
  const windowed = canWindow && (tallHistory || visibleEntries.length >= 96);
  const measureLongTurns =
    canWindow && preserveReadingAnchor && !openingLayoutPending && !restoringRows;
  const measuredWindow = useRef<{
    geometry: Pick<ConversationRowLayout, 'width' | 'viewportHeight' | 'columnTop' | 'pixelRatio'>;
    heights: Map<string, number>;
  }>({
    geometry: initialReading?.rowLayout ?? {
      width: 0,
      viewportHeight: 720,
      columnTop: 0,
      pixelRatio: 1,
    },
    heights: new Map(
      initialReading?.rowLayout?.keys.map(
        (key, index) => [key, initialReading.rowLayout!.heights[index]!] as const,
      ),
    ),
  });
  const [measurementRevision, setMeasurementRevision] = useState(0);
  const [scrollAhead, setScrollAhead] = useState<-1 | 0 | 1>(0);
  const [pinnedHistoryRows, setPinnedHistoryRows] = useState<readonly string[]>([]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: The observer owns the mutable measurements.
  const virtualLayout = useMemo(() => {
    if (!windowed) return undefined;
    const keys = visibleEntries.map(([entry]) => entry!.key);
    if (forkLayoutKey !== undefined) keys.splice(forkIndex, 0, forkLayoutKey);
    return estimateConversationRowLayout(
      keys,
      measuredWindow.current.geometry,
      measuredWindow.current.heights,
    );
  }, [windowed, visibleEntries, forkIndex, forkLayoutKey, measurementRevision]);
  const virtualRows = useMemo(() => {
    if (!virtualLayout) return undefined;
    const anchor = reading.current.anchor;
    const anchorIndex = anchor ? virtualLayout.keys.indexOf(anchor.entryKey) : -1;
    const top = following
      ? virtualLayout.columnTop + Math.max(0, virtualLayout.rowEnd - virtualLayout.viewportHeight)
      : anchor && anchorIndex >= 0
        ? virtualLayout.columnTop + virtualLayout.offsets[anchorIndex]! - anchor.offset
        : windowPosition;
    const range = conversationRowRange(virtualLayout, top, scrollAhead);
    for (const key of pinnedHistoryRows) {
      const index = virtualLayout.keys.indexOf(key);
      if (index < 0) continue;
      range.from = Math.min(range.from, index);
      range.to = Math.max(range.to, index + 1);
    }
    return { layout: virtualLayout, ...range };
  }, [virtualLayout, following, windowPosition, pinnedHistoryRows, scrollAhead]);
  useLayoutEffect(() => {
    const element = viewport.current;
    const column = content.current;
    if (!element || loading || typeof ResizeObserver === 'undefined') return;
    const view = element.ownerDocument.defaultView!;
    const measure = () => {
      if (!column || (!windowed && !measureLongTurns) || !element.isConnected) return;
      const width = column.clientWidth;
      const viewportHeight = element.clientHeight;
      if (!width || !viewportHeight) return;
      if (!windowed) {
        // Grouped transcripts can occupy many screens with only a few turns.
        if (column.childElementCount < 2 || column.clientHeight < viewportHeight * 6) return;
        const document = element.ownerDocument;
        const selection = document.getSelection();
        if (
          element.contains(document.activeElement) ||
          (selection && !selection.isCollapsed && selection.containsNode(column, true))
        )
          return;
      }
      const saved = measuredWindow.current;
      const pixelRatio = view.devicePixelRatio;
      const columnTop =
        column.getBoundingClientRect().top -
        element.getBoundingClientRect().top +
        element.scrollTop;
      const resized = saved.geometry.width !== width || saved.geometry.pixelRatio !== pixelRatio;
      let changed =
        resized ||
        saved.geometry.viewportHeight !== viewportHeight ||
        Math.abs(saved.geometry.columnTop - columnTop) > 1;
      // Until an offscreen row can be measured at the new width, its previous
      // footprint is a better placeholder than resetting the whole scroll range.
      saved.geometry = { width, pixelRatio, viewportHeight, columnTop };
      for (const child of column.children) {
        if (!(child instanceof view.HTMLElement)) continue;
        const key = child.dataset.conversationLayoutRow;
        if (!key) continue;
        const adjacent = child.nextElementSibling;
        const bounds = child.getBoundingClientRect();
        const height =
          adjacent instanceof view.HTMLElement && adjacent.dataset.conversationLayoutRow
            ? adjacent.getBoundingClientRect().top - bounds.top
            : bounds.height;
        const previous = saved.heights.get(key);
        if (height > 0 && (previous === undefined || Math.abs(previous - height) > 0.05)) {
          saved.heights.set(key, height);
          changed = true;
        }
      }
      if (!windowed) {
        // Seed the window with the natural row heights before replacing offscreen DOM.
        if (!reading.current.follow && !reading.current.anchor)
          reading.current.anchor = captureConversationScrollAnchor(element);
        setTallHistory(true);
        return;
      }
      if (!changed) return;
      // A late attachment can already have moved the DOM when ResizeObserver runs.
      // Keep the anchor recorded before the change while recalculating the spacers.
      if (!reading.current.follow && !reading.current.anchor)
        reading.current.anchor = captureConversationScrollAnchor(element);
      setMeasurementRevision((revision) => revision + 1);
    };
    const observer = new ResizeObserver(() => {
      // Read the viewport and row sizes before restoring the scroll position.
      measure();
      scrollAfterResize.current();
    });
    const observeViewport = () => {
      observer.observe(element);
      if (column) observer.observe(column);
    };
    if (!windowed || !column) {
      observeViewport();
      return () => observer.disconnect();
    }
    const sync = () => {
      observer.disconnect();
      observeViewport();
      for (const row of column.children)
        if (row.hasAttribute('data-conversation-layout-row')) observer.observe(row);
      measure();
    };
    const children = new view.MutationObserver(sync);
    children.observe(column, { childList: true });
    sync();
    return () => {
      children.disconnect();
      observer.disconnect();
    };
  }, [loading, measureLongTurns, windowed]);
  useLayoutEffect(() => {
    const element = viewport.current;
    if (!virtualRows || !element || openingLayoutPending) return;
    savedRowLayout.current = virtualRows.layout;
    if (reading.current.follow) writeFollowing(element);
    else if (
      reading.current.anchor &&
      restoreConversationScrollAnchor(
        element,
        reading.current.anchor,
        previewTail.current ?? undefined,
      )
    )
      writeScroll(element, element.scrollTop);
  }, [openingLayoutPending, virtualRows, writeFollowing, writeScroll]);
  useEffect(() => {
    const element = viewport.current;
    if (!windowed || !element) return;
    const document = element.ownerDocument;
    const pin = () => {
      const selection = document.getSelection();
      const rowKeyFor = (node: Node | null | undefined) => {
        if (!node || !element.contains(node)) return undefined;
        const member = node.nodeType === 1 ? (node as Element) : node.parentElement;
        return member?.closest<HTMLElement>('[data-conversation-layout-row]')?.dataset
          .conversationLayoutRow;
      };
      const keys = [rowKeyFor(document.activeElement)];
      if (selection && !selection.isCollapsed)
        keys.push(rowKeyFor(selection.anchorNode), rowKeyFor(selection.focusNode));
      const visible = [...new Set(keys.filter((key) => key !== undefined))];
      setPinnedHistoryRows((current) =>
        current.length === visible.length && current.every((key, index) => key === visible[index])
          ? current
          : visible,
      );
    };
    document.addEventListener('focusin', pin);
    document.addEventListener('selectionchange', pin);
    pin();
    return () => {
      document.removeEventListener('focusin', pin);
      document.removeEventListener('selectionchange', pin);
    };
  }, [windowed]);
  // Desktop uses normal document flow below the windowing threshold. All
  // received rows contribute their height before the first wheel or thumb drag.
  const firstMountedRow =
    !windowHistory && !loading && !focusMessage && firstRowKey !== null
      ? firstRowKey === undefined
        ? visibleEntries.length > initialHistoryRows * 2
          ? visibleEntries.length - initialHistoryRows
          : 0
        : Math.max(
            0,
            visibleEntries.findIndex(([entry]) => entry?.key === firstRowKey),
          )
      : 0;
  measuringCompleteHistory.current = !windowed && firstMountedRow === 0;
  const mountedKey = visibleEntries[firstMountedRow]?.[0]?.key;
  const previousMountedKey = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    const element = viewport.current;
    const previous = previousMountedKey.current;
    previousMountedKey.current = mountedKey;
    // Windowed rows already restore their position after a range or height change.
    if (
      windowed ||
      loading ||
      openingLayoutPending ||
      !previous ||
      previous === mountedKey ||
      !element
    )
      return;
    if (reading.current.follow) writeFollowing(element);
    else if (
      preserveReadingAnchor &&
      reading.current.anchor &&
      restoreConversationScrollAnchor(
        element,
        reading.current.anchor,
        previewTail.current ?? undefined,
      )
    )
      writeScroll(element, element.scrollTop);
  }, [
    windowed,
    loading,
    openingLayoutPending,
    mountedKey,
    preserveReadingAnchor,
    writeFollowing,
    writeScroll,
  ]);
  const nextMountedKey =
    visibleEntries[Math.max(0, firstMountedRow - olderHistoryRowsPerCommit)]?.[0]?.key;
  useLayoutEffect(() => {
    if (!loading && firstRowKey !== null && mountedKey && firstRowKey !== mountedKey)
      setFirstRowKey(mountedKey);
  }, [firstRowKey, loading, mountedKey]);
  useEffect(() => {
    const view = viewport.current?.ownerDocument.defaultView;
    if (!firstMountedRow || !nextMountedKey || !view) return;
    let frame = view.requestAnimationFrame(() => {
      // Let the latest messages paint before giving React more history to build.
      frame = view.requestAnimationFrame(() => {
        startTransition(() => {
          setFirstRowKey((current) => (current === mountedKey ? nextMountedKey : current));
        });
      });
    });
    return () => view.cancelAnimationFrame(frame);
  }, [firstMountedRow, mountedKey, nextMountedKey]);
  // Rows appended while away do not invalidate the measured prefix. Mount the
  // new tail at its actual height and use saved geometry only for the prefix.
  const stagedRows =
    virtualRows ??
    (restoreRows &&
    !loading &&
    !focusMessage &&
    !forkDivider &&
    restoreRows.layout.keys.every(
      (key, index) => projection.visibleEntries[index]?.[0]?.key === key,
    )
      ? restoreRows
      : undefined);
  useLayoutEffect(() => {
    if (!restoreRows || loading || windowed) return;
    const column = content.current;
    if (
      !stagedRows ||
      !column ||
      column.clientWidth !== stagedRows.layout.width ||
      column.ownerDocument.defaultView?.devicePixelRatio !== stagedRows.layout.pixelRatio
    ) {
      savedRowLayout.current = undefined;
      restore.current = true;
      setRestoreRows(undefined);
    }
  }, [loading, restoreRows, stagedRows, windowed]);
  useEffect(() => {
    const view = viewport.current?.ownerDocument.defaultView;
    if (!stagedRows || !restoringRows || !view || windowHistory) return;
    let frame = view.requestAnimationFrame(() => {
      // Allow the restored viewport to paint before extending the ordinary DOM.
      frame = view.requestAnimationFrame(() => {
        startTransition(() => {
          setRestoreRows((current) => {
            if (current !== stagedRows) return current;
            const from = Math.max(0, current.from - 16);
            const to = Math.min(current.layout.keys.length, current.to + 16);
            return { ...current, from, to };
          });
        });
      });
    });
    return () => view.cancelAnimationFrame(frame);
  }, [restoringRows, stagedRows, windowHistory]);
  const showStagedPosition = useCallback(
    (top: number) => {
      if (windowed) {
        setWindowPosition(top);
        return;
      }
      setRestoreRows((current) => {
        if (!current) return current;
        const visible = conversationRowRange(current.layout, top);
        if (visible.from >= current.from && visible.to <= current.to) return current;
        return { layout: current.layout, ...visible };
      });
    },
    [windowed],
  );
  useLayoutEffect(
    () => latestReply.set(projection.latestReplyId),
    [latestReply, projection.latestReplyId],
  );
  const markers = useMemo(() => {
    const values: ConversationMessageMarker[] = [];
    if (!messageNavigation || loading) return values;
    for (const [entry] of projection.visibleEntries) {
      const message = entry?.groups[0]?.[0];
      if (entry && message && isNavigationMessage(message))
        values.push({
          key: entry.key,
          preview:
            message.text.slice(0, 80).replace(/\s+/g, ' ').trim() ||
            (message.hasAttachments ? '附件' : ''),
        });
    }
    return values;
  }, [loading, messageNavigation, projection.visibleEntries]);
  const { entryContent, openTurns, traceProcesses, retainedEntries, plainHistory } = useMemo(() => {
    const openTurns: string[] = [];
    const traceProcesses = new Map<string, boolean>();
    const retainedEntries = new Map<string, RetainedEntry>();
    const plainHistory =
      plainHistoryFacts && traceTurns && !loading && !pendingTraceToolTurns?.size
        ? {
            facts: [
              ...plainHistoryFacts,
              diagnostics,
              openFile,
              writeClipboardText,
              onOpenChildSession,
              expanded,
              restoredMarkerSignature,
              activeTurnId,
              missingEarlierHistory,
            ],
            messages,
          }
        : undefined;
    const prior = committedPlainHistory.current;
    // An unchanged immutable prefix can reuse its committed elements and disclosure state
    // together. Check the cheap identities once, before deriving per-turn host facts.
    const reusePlain = !!(
      plainHistory &&
      prior &&
      sameEntryFacts(prior.facts, plainHistory.facts) &&
      prior.messages.length === messages.length &&
      messages.every((row, index) => {
        const old = prior.messages[index]!;
        if (row === old) return true;
        if (
          row.role === 'assistant' &&
          row.turnId === activeTurnId &&
          row.id === old.id &&
          old.role === row.role &&
          old.text &&
          row.text &&
          !old.settled &&
          !row.settled
        ) {
          const { text: _before, ...before } = old;
          const { text: _after, ...after } = row;
          return JSON.stringify(before) === JSON.stringify(after);
        }
        return (
          savedMessageSignature(messageSignatures.current, old) ===
          savedMessageSignature(messageSignatures.current, row)
        );
      })
    );
    const appendReading = (turns: string[], processes: Map<string, boolean>) => {
      openTurns.push(...turns);
      for (const [id, open] of processes) traceProcesses.set(id, open);
    };
    const renderSegment = (entry: (typeof projection.visibleEntries)[number][number]) => {
      const before = committedEntries.current.get(entry.key);
      const plain = reusePlain && before && (!activeTurnId || entry.turnId !== activeTurnId);
      const facts = plain ? before.facts : projection.entryFacts(entry);
      if (plain || (facts && before && sameEntryFacts(before.facts, facts))) {
        retainedEntries.set(entry.key, before);
        appendReading(before.openTurns, before.traceProcesses);
        return before;
      }
      if (facts) {
        const turns: string[] = [];
        const processes = new Map<string, boolean>();
        const rendered = projection.renderEntry(entry, turns, processes);
        retainedEntries.set(entry.key, {
          facts,
          ...rendered,
          openTurns: turns,
          traceProcesses: processes,
        });
        appendReading(turns, processes);
        return rendered;
      }
      return projection.renderEntry(entry, openTurns, traceProcesses);
    };
    const entryContent = projection.visibleEntries.map((visibleEntry, index) => {
      if (index < firstMountedRow) return null;
      const entry = visibleEntry[0]!;
      const message = entry.groups[0]?.[0];
      const isMarker = messageNavigation && !loading && message && isNavigationMessage(message);
      const layoutIndex = virtualRows && forkIndex >= 0 && index >= forkIndex ? index + 1 : index;
      const measuredRow = stagedRows && layoutIndex < stagedRows.layout.keys.length;
      if (measuredRow && (layoutIndex < stagedRows.from || layoutIndex >= stagedRows.to))
        return null;
      const segments = visibleEntry.map(renderSegment);
      const traceTurn =
        traceTurns &&
        ((!!entry.turnId && entry.continuation?.kind !== 'agent_summary') ||
          (visibleEntry.length > 1 && !!message && isNavigationMessage(message)));
      const nextMessage = projection.visibleEntries[index + 1]?.[0]?.groups[0]?.[0];
      const beforePlanReview =
        traceTurn &&
        !!nextMessage?.turnId &&
        nextMessage.turnId === visibleEntry.at(-1)?.turnId &&
        isPlanReviewDocument(nextMessage);
      if (!traceTurn && !preserveReadingAnchor && !isMarker && segments.length === 1)
        return segments[0]!.content;
      const Entry = entry.turnId && !traceTurn ? ConversationTurnEntry : 'div';
      return (
        <Entry
          key={entry.key}
          className={cn(
            (preserveReadingAnchor || isMarker) && 'conversation-entry',
            traceTurn && 'agent-turn',
          )}
          data-conversation-entry-key={
            preserveReadingAnchor && !entry.anchorWithinTurn ? entry.key : undefined
          }
          data-conversation-layout-row={preserveReadingAnchor ? entry.key : undefined}
          style={
            measuredRow
              ? { containIntrinsicBlockSize: `auto ${stagedRows.layout.heights[layoutIndex]!}px` }
              : undefined
          }
          data-entry-kind={
            traceTurn
              ? 'turn'
              : preserveReadingAnchor
                ? entry.turnId
                  ? 'turn'
                  : (message?.role ?? 'other')
                : undefined
          }
          data-conversation-turn-chain={traceTurn ? (entry.chainId ?? entry.turnId) : undefined}
          data-conversation-turn-id={entry.conversationTurnId}
          data-turn-status={traceTurn ? segments.at(-1)?.turnStatus : undefined}
          data-before-plan-review={beforePlanReview || undefined}
          data-conversation-message-marker={isMarker ? entry.key : undefined}
        >
          {segments.map(({ content }) => content)}
        </Entry>
      );
    });
    if (stagedRows && !virtualRows && stagedRows.to < stagedRows.layout.keys.length) {
      // New rows have real heights and follow the measured prefix.
      entryContent.splice(
        stagedRows.layout.keys.length,
        0,
        <div
          key="staged-history-after"
          aria-hidden="true"
          style={{ height: stagedRows.layout.rowEnd - stagedRows.layout.offsets[stagedRows.to]! }}
        />,
      );
    }
    return { entryContent, openTurns, traceProcesses, retainedEntries, plainHistory };
  }, [
    projection,
    preserveReadingAnchor,
    messageNavigation,
    loading,
    plainHistoryFacts,
    messages,
    traceTurns,
    pendingTraceToolTurns,
    diagnostics,
    openFile,
    writeClipboardText,
    onOpenChildSession,
    expanded,
    restoredMarkerSignature,
    activeTurnId,
    missingEarlierHistory,
    stagedRows,
    virtualRows,
    forkIndex,
    firstMountedRow,
  ]);
  const forkVisible =
    forkDivider &&
    forkIndex >= firstMountedRow &&
    (!virtualRows || (forkIndex >= virtualRows.from && forkIndex < virtualRows.to));
  useLayoutEffect(() => {
    committedOpenTurns.current = openTurns;
    committedTraceProcesses.current = traceProcesses;
    committedEntries.current = retainedEntries;
    committedPlainHistory.current = plainHistory;
  }, [openTurns, traceProcesses, retainedEntries, plainHistory]);
  const markerKeys = JSON.stringify(markers.map((marker) => marker.key));
  // Refresh the targets when the mounted input identities change or the cached DOM reconnects.
  // biome-ignore lint/correctness/useExhaustiveDependencies: The staged range determines which of the same message markers are attached.
  useLayoutEffect(() => {
    const element = viewport.current;
    if (!element || markerKeys === '[]') {
      jumpedMarker.current = undefined;
      return;
    }
    markerTargets.current = [
      ...element.querySelectorAll<HTMLElement>('[data-conversation-message-marker]'),
    ];
    if (
      jumpedMarker.current &&
      !markerTargets.current.some(
        (target) => target.dataset.conversationMessageMarker === jumpedMarker.current,
      )
    )
      jumpedMarker.current = undefined;
    syncMessageNavigation(element);
    return () => {
      markerTargets.current = [];
    };
  }, [markerKeys, stagedRows, firstMountedRow, syncMessageNavigation]);
  const jumpToMessage = useCallback(
    (key: string) => {
      const element = viewport.current;
      let target = markerTargets.current.find(
        (candidate) => candidate.dataset.conversationMessageMarker === key,
      );
      if (!element) return;
      if (!target && firstMountedRow) {
        restoreAllRows();
        target = markerTargets.current.find(
          (candidate) => candidate.dataset.conversationMessageMarker === key,
        );
      }
      if (!target && stagedRows) {
        const index = stagedRows.layout.keys.indexOf(key);
        if (index < 0) return;
        const top = stagedRows.layout.columnTop + stagedRows.layout.offsets[index]! - 12;
        reading.current.follow = false;
        jumpedMarker.current = key;
        traceDisclosure.current = false;
        reading.current.anchor = { entryKey: key, offset: 12 };
        writeScroll(element, top);
        showStagedPosition(top);
        setFollowing(false);
        return;
      }
      if (!target) return;
      const top =
        element.scrollTop +
        target.getBoundingClientRect().top -
        conversationMessageNavigationTop(element);
      if (
        reading.current.follow &&
        !firstMountedRow &&
        (top >= element.scrollTop - 1 || element.scrollTop <= 1)
      ) {
        setActiveMarker(key);
        return;
      }
      reading.current.follow = false;
      jumpedMarker.current = key;
      traceDisclosure.current = false;
      writeScroll(element, top);
      reading.current.anchor = preserveReadingAnchor
        ? {
            entryKey: key,
            offset: target.getBoundingClientRect().top - element.getBoundingClientRect().top,
          }
        : undefined;
      setFollowing(false);
    },
    [
      firstMountedRow,
      preserveReadingAnchor,
      restoreAllRows,
      showStagedPosition,
      stagedRows,
      writeScroll,
    ],
  );
  const focusedMessage = useRef<typeof focusMessage>(undefined);
  const focusTurn =
    focusMessage &&
    (focusMessage.messageId === undefined
      ? messages.find((message) => message.presentationKey === focusMessage.presentationKey)
      : messages.find((message) => message.id === focusMessage.messageId)
    )?.turnId;
  useLayoutEffect(() => {
    const element = viewport.current;
    if (
      !element ||
      loading ||
      !selected ||
      !focusMessage ||
      focusedMessage.current === focusMessage
    )
      return;
    const findTarget = () => {
      if (focusMessage.messageId !== undefined)
        return Array.from(
          element.querySelectorAll<HTMLElement>('article.message[data-message-id]'),
        ).find((candidate) => candidate.dataset.messageId === focusMessage.messageId);
      return Array.from(element.querySelectorAll<HTMLElement>('[data-conversation-focus]')).find(
        (candidate) => candidate.dataset.conversationFocus === focusMessage.presentationKey,
      );
    };
    const focus = (target: HTMLElement | undefined) => {
      if (!target || !focusMessage.reveal(target)) return false;
      focusedMessage.current = focusMessage;
      reading.current.follow = false;
      jumpedMarker.current = undefined;
      traceDisclosure.current = false;
      writeScroll(
        element,
        element.scrollTop +
          target.getBoundingClientRect().top -
          conversationMessageNavigationTop(element),
      );
      if (preserveReadingAnchor) {
        const anchor = captureConversationScrollAnchor(element, focusMessage.moveFocus === false);
        reading.current.anchor =
          anchor?.message && focusMessage.moveFocus === false
            ? { ...anchor, keepTailSpace: true }
            : anchor;
      }
      setFollowing(false);
      if (focusMessage.moveFocus !== false) target.focus({ preventScroll: true });
      focusMessage.onFocused?.();
      return true;
    };
    const target = findTarget();
    if (focus(target) || typeof MutationObserver === 'undefined') return;
    if (!target && focusTurn) onToggle(`turn:${focusTurn}:complete`, true);
    const observer = new MutationObserver(() => {
      if (focus(findTarget())) observer.disconnect();
    });
    observer.observe(element, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['aria-busy'],
    });
    return () => observer.disconnect();
  }, [focusMessage, focusTurn, loading, selected, onToggle, writeScroll, preserveReadingAnchor]);
  const releasePreviewAnchor = () => {
    followingAnchor.current = undefined;
    if (reading.current.anchor?.keepTailSpace)
      reading.current.anchor = { ...reading.current.anchor, keepTailSpace: undefined };
  };
  // The windowed history already owns its row measurements and tail spacing.
  // Keep the scroller viewport while avoiding an extra spacer measurement on cache resume.
  const ScrollContent = windowHistory ? 'div' : MessageScroller.Content;
  return createElement(
    ConversationOutputLayoutContext.Provider,
    { value: synchronizeScroll },
    <ClipboardWriteContext.Provider value={writeClipboardText}>
      <MessageScroller.Provider defaultScrollPosition="start" scrollEdgeThreshold={1}>
        <div className="conversation-container">
          <MessageScroller.Root className="conversation">
            <MessageScroller.Viewport
              ref={viewport}
              className="conversation-viewport"
              role="region"
              preserveScrollOnPrepend={false}
              data-opening-layout-pending={openingLayoutPending || undefined}
              data-warm-preview={(preserveReadingAnchor && !loading) || undefined}
              aria-label="会话消息"
              aria-busy={loading || openingLayoutPending || busy}
              inert={openingLayoutPending || undefined}
              tabIndex={0}
              onWheelCapture={releasePreviewAnchor}
              onTouchMoveCapture={releasePreviewAnchor}
              onPointerDownCapture={(event) => {
                if (event.target === viewport.current) releasePreviewAnchor();
              }}
              onKeyDownCapture={(event) => {
                if (restoringRows || firstMountedRow) {
                  if (
                    ['Home', 'Tab'].includes(event.key) ||
                    ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'a')
                  )
                    restoreAllRows();
                }
                if (
                  ['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '].includes(
                    event.key,
                  )
                )
                  releasePreviewAnchor();
              }}
              onScroll={() => {
                const element = viewport.current;
                if (!element || loading || restore.current) return;
                if (
                  writtenScrollTop.current !== undefined &&
                  Math.abs(element.scrollTop - writtenScrollTop.current) < 1
                )
                  return;
                if (
                  reading.current.anchor?.keepTailSpace &&
                  restoreConversationScrollAnchor(
                    element,
                    reading.current.anchor,
                    previewTail.current ?? undefined,
                  )
                ) {
                  writeScroll(element, element.scrollTop);
                  return;
                }
                writtenScrollTop.current = undefined;
                followingAnchor.current = undefined;
                jumpedMarker.current = undefined;
                traceDisclosure.current = false;
                // Resume only at the actual bottom. A wider near-bottom zone
                // makes the following-state commit snap a manual scroll to the tail.
                // scrollTop is fractional while the two heights are rounded.
                const remaining = element.scrollHeight - element.clientHeight - element.scrollTop;
                const follow = remaining <= 1;
                const top = element.scrollTop;
                const delta = top - reading.current.top;
                const scrollPastWindow =
                  virtualRows &&
                  ((virtualRows.from > 0 &&
                    top <
                      virtualRows.layout.columnTop +
                        virtualRows.layout.offsets[virtualRows.from]!) ||
                    (virtualRows.to < virtualRows.layout.keys.length &&
                      top + element.clientHeight >
                        virtualRows.layout.columnTop +
                          virtualRows.layout.offsets[virtualRows.to]!));
                const tail = previewTail.current;
                if (
                  tail?.style.blockSize &&
                  (follow ||
                    element.scrollTop <=
                      element.scrollHeight - tail.offsetHeight - element.clientHeight)
                )
                  tail.style.blockSize = '';
                reading.current = {
                  ...reading.current,
                  top,
                  follow,
                  expanded: reading.current.expanded,
                  anchor:
                    preserveReadingAnchor && !follow
                      ? captureConversationScrollAnchor(element)
                      : undefined,
                };
                const selection = element.ownerDocument.getSelection();
                if (windowHistory && showAllHistory && (!selection || selection.isCollapsed)) {
                  setWindowPosition(element.scrollTop);
                  const activeElement = element.ownerDocument.activeElement;
                  const row = activeElement?.closest<HTMLElement>('[data-conversation-layout-row]');
                  const key = row && element.contains(row) && row.dataset.conversationLayoutRow;
                  setPinnedHistoryRows(key ? [key] : []);
                  setShowAllHistory(false);
                }
                const moveWindow = () => {
                  if (virtualRows)
                    setScrollAhead(
                      Math.abs(delta) >= element.clientHeight / 2 ? (delta > 0 ? 1 : -1) : 0,
                    );
                  if (stagedRows) showStagedPosition(top);
                  setFollowing(follow);
                };
                // A native thumb can cross the overscan in one scroll event.
                // Fill its new viewport before the browser paints the exposed spacer.
                if (scrollPastWindow) flushSync(moveWindow);
                else moveWindow();
                syncMessageNavigation(element);
              }}
            >
              <ScrollContent role="presentation">
                <div
                  ref={content}
                  className="reading-column"
                  data-measure-rows={measureOffscreenRows || undefined}
                  data-windowed-history={windowHistory || undefined}
                >
                  {!loading &&
                    (empty && !entryContent.length && !forkDivider && emptyState !== null ? (
                      <div className="welcome">
                        <h1>
                          {emptyState?.title ?? (selected ? '从一个想法开始' : '继续你的工作')}
                        </h1>
                        <p>
                          {emptyState?.detail ??
                            (selected
                              ? '描述你的目标，或写下需要一起解决的问题。'
                              : connected
                                ? '选择已有会话，或为新的工作创建一个会话。'
                                : '选择本地项目，连接你的模型与工具。')}
                        </p>
                      </div>
                    ) : (
                      <LatestReplyContext.Provider value={latestReply}>
                        {!!stagedRows?.from && (
                          <div
                            aria-hidden="true"
                            style={{ height: stagedRows.layout.offsets[stagedRows.from] }}
                          />
                        )}
                        {forkVisible
                          ? [
                              ...entryContent.slice(0, forkIndex),
                              <div
                                key="fork-divider"
                                className="conversation-fork-divider my-5 flex items-center gap-4"
                                data-fork-divider=""
                                data-conversation-layout-row={
                                  windowHistory ? forkLayoutKey : undefined
                                }
                              >
                                <span aria-hidden="true" className="h-px flex-1 bg-border" />
                                <UiButton
                                  variant="link"
                                  size="sm"
                                  disabled={!forkDivider.onOpenSource}
                                  onClick={forkDivider.onOpenSource}
                                >
                                  <HugeiconsIcon icon={GitForkIcon} aria-hidden="true" />
                                  {forkDivider.sourceUnavailable
                                    ? '来源会话不可用'
                                    : '从聊天中继续'}
                                </UiButton>
                                <span aria-hidden="true" className="h-px flex-1 bg-border" />
                              </div>,
                              ...entryContent.slice(forkIndex),
                            ]
                          : entryContent}
                        {virtualRows && virtualRows.to < virtualRows.layout.keys.length && (
                          <div
                            aria-hidden="true"
                            style={{
                              height:
                                virtualRows.layout.rowEnd -
                                virtualRows.layout.offsets[virtualRows.to]!,
                            }}
                          />
                        )}
                      </LatestReplyContext.Provider>
                    ))}
                </div>
                <div ref={previewTail} aria-hidden="true" />
              </ScrollContent>
            </MessageScroller.Viewport>
            {navigationOverflow && markers.length > 0 && (
              <ConversationMessageNavigation
                markers={markers}
                activeKey={activeMarker}
                onJump={jumpToMessage}
              />
            )}
          </MessageScroller.Root>
          {(loading || openingLayoutPending) && (
            <div className="conversation-loading" role="status" aria-label="正在加载聊天">
              <Spinner aria-hidden="true" size={16} />
            </div>
          )}
          {!following && !loading && !openingLayoutPending && (
            <ConversationJump
              busy={busy}
              onJump={(scrollToEnd) => {
                const element = viewport.current;
                if (!element) return;
                reading.current.follow = true;
                followingAnchor.current = undefined;
                if (previewTail.current) previewTail.current.style.blockSize = '';
                traceDisclosure.current = false;
                reading.current.anchor = undefined;
                jumpedMarker.current = undefined;
                if (typeof element.scrollTo === 'function' && scrollToEnd({ behavior: 'instant' }))
                  writeScroll(element, element.scrollTop);
                else writeScroll(element, element.scrollHeight);
                if (stagedRows) showStagedPosition(element.scrollTop);
                reading.current = { ...reading.current, follow: true, top: element.scrollTop };
                setFollowing(true);
              }}
            />
          )}
        </div>
      </MessageScroller.Provider>
    </ClipboardWriteContext.Provider>,
  );
}
