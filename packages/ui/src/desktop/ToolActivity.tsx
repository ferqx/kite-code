import { ArrowDown01Icon, Tick02Icon } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import {
  Fragment,
  memo,
  type ReactNode,
  useCallback,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { ChildAgentIcon, useChildAgentAppearance } from './ApprovalHeader';
import { computerToolPresentation } from './ComputerToolStep';
import {
  CodeBlock,
  CodeBlockActions,
  CodeBlockContent,
  CodeBlockCopyButton,
  CodeBlockFooter,
  CodeBlockHeader,
  CodeBlockTitle,
} from './components/ui/code-block';
import { ScrollArea } from './components/ui/scroll-area';
import {
  Trace,
  TraceCollapsible,
  TraceCollapsibleTrigger,
  TraceDescription,
  TraceIcon,
  TraceLine,
  TraceTitle,
} from './components/ui/trace';
import { DeferredProcessContent, deferredProcessPreheat } from './DeferredProcessContent';
import { useDesktopDiagnostics } from './diagnostics';
import { displayText, useLanguage, useTranslation } from './i18n';
import { imageGenerationIssue } from './image-generation-issue';
import { McpResultDetail } from './McpResultDetail';
import { McpSourceList } from './McpSourceList';
import { ToolMessageIcon } from './ToolMessageIcon';
import {
  activityLabel,
  approvalLabel,
  automaticChecking,
  browserActivityLabel,
  browserResultUnconfirmed,
  browserStartupFailureDetail,
  browserUnknownDetail,
  computerTargetLabel,
  confirmedToolSuccess,
  confirmedUserRejection,
  describeShellOutput,
  describeTextOutput,
  executionResult,
  executionUnconfirmed,
  isMultiPageFetch,
  isShellMessage,
  isToolMoving,
  latestRunningTraceTool,
  needsResultDetails,
  shellCommand,
  shellCommandFailureTitle,
  shellResult,
  shellTitle,
  ToolApproval,
  toolDetailText,
  toolFailureTitle,
  toolTarget,
  toolTextFailed,
  toolTitle,
  toolTraceLabel,
  toolTraceTitle,
  traceStatus,
} from './tool-activity-labels';
import type { Message } from './types';
import { Button } from './ui';
import { useTerminalText } from './use-terminal-text';
import { webFetchBatchDisplay, webFetchPageLabel } from './web-fetch-batch-display';

type PreparedToolOutput =
  | { shell: true; output: ReturnType<typeof describeShellOutput> }
  | { shell: false; output: ReturnType<typeof describeTextOutput> };

// Avoid retaining history records or an unbounded collection of derived output strings.
const PREPARED_TOOL_LIMIT = 8;
let preparedToolOutputs = new WeakMap<Message, PreparedToolOutput>();
let preparedToolCount = 0;

function canPreheatTool(message: Message) {
  return (
    message.role === 'tool' &&
    message.settled &&
    !executionUnconfirmed(message) &&
    !message.decisionRefresh &&
    ['completed', 'failed', 'rejected', 'cancelled', 'interrupted', 'not_executed'].includes(
      message.status ?? '',
    ) &&
    !['planned', 'dispatching', 'running', 'outcome_unknown'].includes(
      message.shell?.jobStatus ?? '',
    )
  );
}

function preheatTool(message: Message) {
  if (preparedToolOutputs.has(message)) return;
  if (preparedToolCount === PREPARED_TOOL_LIMIT) {
    preparedToolOutputs = new WeakMap();
    preparedToolCount = 0;
  }
  preparedToolOutputs.set(
    message,
    isShellMessage(message)
      ? { shell: true, output: describeShellOutput(message) }
      : { shell: false, output: describeTextOutput(message) },
  );
  preparedToolCount++;
}

/** Only already supplied terminal display data is prepared. Readers still mount on open. */
export function preheatToolDetails(messages: readonly Message[]) {
  for (const message of messages.slice(0, PREPARED_TOOL_LIMIT)) {
    if (canPreheatTool(message)) preheatTool(message);
  }
}

const ShellOutput = memo(function ShellOutput({
  message,
  originalContent,
  metadataPending,
}: {
  message: Message;
  originalContent?: ReactNode;
  metadataPending?: boolean;
}) {
  const uiText = useTranslation('activity');

  const diagnostics = useDesktopDiagnostics();
  const terminal = useRef<HTMLDivElement>(null);
  const stopObserving = useRef<(() => void) | undefined>(undefined);
  const follow = useRef(true);
  // Native and saved Job output share one scroll owner. The Job reader may
  // commit independently of this component, including after cache restoration.
  const bindOutput = useCallback((node: HTMLDivElement | null) => {
    stopObserving.current?.();
    stopObserving.current = undefined;
    if (!node) return;
    const align = () => {
      if (!follow.current || !node.isConnected || !node.clientHeight) return;
      const end = node.scrollHeight - node.clientHeight;
      if (Math.abs(node.scrollTop - end) > 1) node.scrollTop = end;
    };
    align();
    const view = node.ownerDocument.defaultView;
    if (!view) return;
    // Text commits precede animation-frame measurements. Resizes also cover
    // wrapping, font changes and an initially detached conversation.
    const text = new view.MutationObserver(align);
    text.observe(node, { childList: true, characterData: true, subtree: true });
    const size = view.ResizeObserver && new view.ResizeObserver(align);
    size?.observe(node);
    if (node.firstElementChild) size?.observe(node.firstElementChild);
    stopObserving.current = () => {
      text.disconnect();
      size?.disconnect();
    };
  }, []);
  const { command, preview, failure, outputText, partialOutput, compact } = useMemo(() => {
    const prepared = preparedToolOutputs.get(message);
    return prepared?.shell ? prepared.output : describeShellOutput(message);
  }, [message]);
  const outcome = metadataPending
    ? undefined
    : originalContent && !message.shell?.jobStatus
      ? executionResult(message, diagnostics)
      : shellResult(message, diagnostics);
  const exitCode = message.shell?.exitCode ?? message.toolResult?.exitCode;
  const label = outcome?.label ?? '';
  const success = outcome?.kind === 'success';
  const resultSummary = [
    label,
    exitCode !== undefined && !success ? uiText('exitCode', [exitCode]) : '',
    partialOutput ? uiText('partialOutput') : '',
  ]
    .filter(Boolean)
    .join(' · ');
  const displayStatus = success
    ? 'completed'
    : outcome &&
        [
          'failed',
          'ranNonzeroExit',
          'timedOut',
          'outcomeUnknown',
          'shellStopOutcomeUnknown',
          'unknown',
        ].includes(outcome.kind)
      ? 'failed'
      : executionUnconfirmed(message)
        ? undefined
        : message.status;
  const visible = useTerminalText(
    terminal,
    useMemo(
      () => ({
        command,
        preview,
        outputText,
        originalContent,
        metadataPending,
        failure,
        resultSummary,
        success,
      }),
      [
        command,
        preview,
        outputText,
        originalContent,
        metadataPending,
        failure,
        resultSummary,
        success,
      ],
    ),
  );
  if (
    compact &&
    !visible.command &&
    !visible.preview &&
    !visible.outputText &&
    !visible.originalContent &&
    !visible.metadataPending &&
    !visible.failure
  )
    return visible.resultSummary ? (
      <p className="tool-detail-status shell-result" role="status">
        {visible.resultSummary}
      </p>
    ) : null;
  return (
    <CodeBlock ref={terminal} className="shell-output" data-status={displayStatus}>
      <CodeBlockHeader className="shell-output-header">
        <CodeBlockTitle className="shell-output-title">
          {visible.command || visible.preview ? (
            <span
              className="shell-command-block"
              data-preview={visible.preview ? 'true' : undefined}
            >
              {visible.preview && (
                <span className="shell-command-preview-label">{uiText('commandSummary')}</span>
              )}
              <span className="shell-prompt" aria-hidden="true">
                ${' '}
              </span>
              <code className="shell-command-text">{visible.command ?? visible.preview}</code>
            </span>
          ) : (
            'Shell'
          )}
        </CodeBlockTitle>
        {visible.command && (
          <CodeBlockActions>
            <CodeBlockCopyButton value={visible.command} />
          </CodeBlockActions>
        )}
      </CodeBlockHeader>
      <ScrollArea
        hidden={!visible.outputText && !visible.originalContent && !visible.metadataPending}
        className="shell-output-scroll"
        orientation="both"
        fade="y"
        viewportRef={bindOutput}
        nativeScrollbars
        chainScroll
        viewportClassName="shell-output-viewport"
        viewportProps={{
          role: 'region',
          tabIndex: 0,
          'aria-label': uiText('shellOutput'),
          onScroll: ({ currentTarget: node }) => {
            follow.current = node.scrollHeight - node.clientHeight - node.scrollTop <= 1;
          },
        }}
      >
        <div>
          {visible.metadataPending || visible.originalContent ? (
            <div className="shell-original-record">
              {!visible.metadataPending && visible.originalContent}
            </div>
          ) : (
            <CodeBlockContent tabIndex={-1}>
              <span className="shell-console-output">{visible.outputText}</span>
            </CodeBlockContent>
          )}
        </div>
      </ScrollArea>
      {!visible.metadataPending &&
        visible.failure &&
        visible.failure !== 'Tool execution cancelled.' && (
          <p className="shell-failure-reason">{visible.failure}</p>
        )}
      {visible.resultSummary && (
        <CodeBlockFooter className="shell-output-footer">
          <span className="shell-result" role="status">
            {visible.success && (
              <HugeiconsIcon className="shell-result-icon" icon={Tick02Icon} aria-hidden="true" />
            )}
            {visible.resultSummary}
          </span>
        </CodeBlockFooter>
      )}
    </CodeBlock>
  );
});

const ToolTextDetail = memo(function ToolTextDetail({
  label,
  text,
}: {
  label: string;
  text: string;
}) {
  return (
    <ScrollArea
      className="tool-detail-scroll"
      fade="y"
      chainScroll
      viewportClassName="tool-detail-viewport"
      viewportProps={{ role: 'region', 'aria-label': label, tabIndex: 0 }}
    >
      <pre className="tool-detail">{text}</pre>
    </ScrollArea>
  );
});

export function ToolRow({
  message,
  openFile,
  fileOpenBlocked,
  hideTarget,
  label,
}: {
  message: Message;
  openFile?: (path: string) => void;
  fileOpenBlocked?: boolean;
  label?: string;
  hideTarget?: boolean;
  showReadFailure?: boolean;
}) {
  useLanguage();

  const diagnostics = useDesktopDiagnostics();
  const browser =
    message.toolName === 'browser_execute' &&
    !toolFailureTitle(message) &&
    !browserResultUnconfirmed(message);
  const target = hideTarget ? undefined : toolTarget(message);
  const file = ['read_file', 'edit_file', 'write_file', 'planning.read', 'planning.write'].includes(
    message.toolName ?? '',
  );
  const stableFile = message.toolName === 'read_file' || message.toolName === 'planning.write';
  const approval = approvalLabel(message);
  const status = executionResult(message, diagnostics);
  return (
    <TraceLine
      asChild
      status={traceStatus(message)}
      className={`tool-activity-step ${executionUnconfirmed(message) ? '' : !message.settled && automaticChecking(message) ? 'running' : (message.status ?? '')}`}
    >
      <article
        aria-label={status.kind !== 'success' ? status.label || undefined : undefined}
        data-stable-file-tool={stableFile || undefined}
        data-browser-operation={message.toolName === 'browser_execute' || undefined}
        data-agent-message-send={message.toolName === 'send_agent_message' || undefined}
      >
        <TraceIcon>
          <ToolMessageIcon className="tool-step-icon" message={message} />
        </TraceIcon>
        <TraceTitle className="tool-step-content" aria-live={label ? 'polite' : undefined}>
          <span className="tool-step-heading">
            <span className="tool-step-title tool-label">
              {browser
                ? target
                  ? displayText('activity', 'browserAction')
                  : browserActivityLabel(message)
                : (label ?? toolTitle(message))}
            </span>
            {browser && target && <span aria-hidden="true"> · </span>}
            {message.mcpLogin && status.label && (
              <span className="tool-step-target" aria-live="polite">
                {status.label}
              </span>
            )}
            {target && (
              <span className="tool-step-target" title={target}>
                {file && (stableFile || openFile) ? (
                  <Button
                    className="file-link"
                    readOnly={fileOpenBlocked || !openFile}
                    onClick={() => openFile?.(target)}
                  >
                    {target}
                  </Button>
                ) : (
                  target
                )}
              </span>
            )}
          </span>
        </TraceTitle>
        {approval && <ToolApproval message={message} label={approval} />}
      </article>
    </TraceLine>
  );
}

export interface ChildAgentActivity {
  readonly identity?: string;
  readonly name: string;
  readonly workStatus?:
    | 'planned'
    | 'dispatching'
    | 'running'
    | 'succeeded'
    | 'failed'
    | 'cancelled'
    | 'outcome_unknown';
}

export const childAgentCreatedLabel = () => displayText('activity', 'created');
const childAgentWorkingLabel = () => displayText('activity', 'toolActivityWorking');

export const childAgentStatusLabels = {
  get planned() {
    return displayText('activity', 'queued');
  },
  get dispatching() {
    return childAgentWorkingLabel();
  },
  get running() {
    return childAgentWorkingLabel();
  },
  get succeeded() {
    return displayText('activity', 'completed');
  },
  get failed() {
    return displayText('activity', 'failed');
  },
  get cancelled() {
    return displayText('activity', 'cancelled');
  },
  get outcome_unknown() {
    return displayText('activity', 'outcomeUnknown');
  },
} satisfies Record<NonNullable<ChildAgentActivity['workStatus']>, string>;

function askAnswerTitle(title: string): string {
  return title.replace(/(?:[：:]\s*)+$/u, '');
}

/** Some historical receipts have a saved summary and answers but no question metadata. */
// This receipt confirms publication, not the current questionnaire state.
function isAskPublicationReceipt(text: string | undefined): boolean {
  if (!text) return false;
  try {
    const value: unknown = JSON.parse(text);
    return (
      value !== null &&
      typeof value === 'object' &&
      Object.keys(value).length === 2 &&
      'status' in value &&
      value.status === 'pending' &&
      (('interactionId' in value &&
        typeof value.interactionId === 'string' &&
        value.interactionId.length > 0) ||
        ('questions' in value &&
          Array.isArray(value.questions) &&
          value.questions.length >= 1 &&
          value.questions.length <= 3 &&
          value.questions.every(
            (entry: unknown) =>
              !!entry &&
              typeof entry === 'object' &&
              Object.keys(entry).length === 2 &&
              'questionId' in entry &&
              typeof entry.questionId === 'string' &&
              entry.questionId.length > 0 &&
              'interactionId' in entry &&
              typeof entry.interactionId === 'string' &&
              entry.interactionId.length > 0,
          )))
    );
  } catch {
    return false;
  }
}

function displaySavedAskSummary(summary: string, answers: unknown): string {
  if (!answers || typeof answers !== 'object' || Array.isArray(answers)) return summary;
  const count = Object.keys(answers).length;
  if (count < 2 || count > 3) return summary;
  let start = 0;
  let display = '';
  for (let index = 1; index <= count; index++) {
    const key = `q${index}`;
    if (!Object.hasOwn(answers, key)) return summary;
    const value: unknown = Reflect.get(answers, key);
    const answer =
      typeof value === 'string'
        ? value
        : Array.isArray(value) && value.every((item) => typeof item === 'string')
          ? value.join(', ')
          : undefined;
    if (!answer) return summary;
    const last = index === count;
    const suffix = `: ${answer}${last ? '' : '\n'}`;
    const boundary = last ? summary.length - suffix.length : summary.indexOf(suffix, start);
    if (boundary <= start || !summary.startsWith(suffix, boundary)) return summary;
    const title = summary.slice(start, boundary);
    display += askAnswerTitle(title) + suffix;
    start = boundary + suffix.length;
  }
  return display;
}

export function ToolActivity({
  messages,
  expanded,
  defaultImageOpen = false,
  onToggle,
  openFile,
  openFileForMessage,
  fileOpenBlockedForMessage,
  renderChildren,
  hasChildren,
  receiptDetails,
  renderItem,
  renderImages,
  hasResultAttachments,
  expandedItems,
  onToggleItem,
  childProcess = false,
  activityId,
  restoredExpanded,
  childDetail,
  childDetailForMessage,
  childAgent,
  childIconIdentity,
  statusInTitle = false,
  unverified,
  metadataPending,
  aggregate = false,
  inTrace = false,
  directTraceDetails = false,
  traceSummaryTitle,
  parentDisclosureOpen = true,
}: {
  /** Stable outer activity, including its first tool before more calls arrive. */
  aggregate?: boolean;
  /** The conversation Trace owns grouping and disclosure defaults. */
  inTrace?: boolean;
  directTraceDetails?: boolean;
  /** Completed action copy for a single row that also owns the outer Trace summary. */
  traceSummaryTitle?: string;
  parentDisclosureOpen?: boolean;
  expandedItems?: Readonly<Record<string, boolean>>;
  onToggleItem?: (id: string, open: boolean) => void;
  messages: readonly Message[];
  expanded?: boolean;
  defaultImageOpen?: boolean;
  onToggle: (open: boolean) => void;
  openFile?: (path: string) => void;
  openFileForMessage?: (message: Message) => ((path: string) => void) | undefined;
  /** Temporary read admission does not change the verified file target's presentation. */
  fileOpenBlockedForMessage?: (message: Message) => boolean;
  /** Confirmed receipt replaces generic raw output; search can retain its inert content through collapse with reads disabled. */
  receiptDetails?: (message: Message) => ((readOpen: boolean) => ReactNode) | undefined;
  renderChildren: (toolCallId: string, expanded: boolean, messageId: string) => ReactNode;
  /** An authoritative capability lets the summary discover a detail without projecting it. */
  hasChildren?: (message: Message) => boolean | undefined;
  /** Keep a host's original per-item reader inside the aggregate's disclosure. */
  renderItem?: (message: Message) => ReactNode | undefined;
  /** Verified image receipts use the host's existing scoped image reader. */
  renderImages?: (message: Message, readOpen: boolean) => ReactNode;
  /** Verified ordinary result attachments belong to this item's disclosure, not the transcript. */
  hasResultAttachments?: (message: Message) => boolean;
  suppressGenericFailure?: boolean;
  childProcess?: boolean;
  activityId?: string;
  restoredExpanded?: ReadonlySet<string>;
  childDetail?: { readonly label: string; readonly onOpen: () => void };
  childDetailForMessage?: (
    message: Message,
  ) => { readonly label: string; readonly onOpen: () => void } | undefined;
  childAgent?: ChildAgentActivity;
  /** A verified child target decorates the tool's own caption and disclosure. */
  childIconIdentity?: string;
  /** A verified receipt caption already states the result. */
  statusInTitle?: boolean;
  /** The host has an original record but has not verified its execution status. */
  unverified?: boolean;
  /** Pending metadata for this item only; never gates verified siblings. */
  metadataPending?: boolean;
}) {
  const uiText = useTranslation('activity');

  const diagnostics = useDesktopDiagnostics();
  const panelId = useId();
  const [approvalFocused, setApprovalFocused] = useState(false);
  const message = messages[0]!;
  const messageOpenFile = openFileForMessage ? openFileForMessage(message) : openFile;
  const fileOpenBlocked = fileOpenBlockedForMessage?.(message);
  let ask = message.ask;
  if (!ask && message.toolName === 'ask_user' && message.toolResult?.stdout) {
    try {
      const result: unknown = JSON.parse(message.toolResult.stdout);
      if (
        result &&
        typeof result === 'object' &&
        'answer' in result &&
        typeof result.answer === 'string'
      )
        ask = {
          questions: [],
          summary: displaySavedAskSummary(
            result.answer,
            'answers' in result ? result.answers : undefined,
          ),
        };
    } catch {
      /* A tool failure is not an answered question. */
    }
  }
  const askPublication =
    message.toolName === 'ask_user' &&
    message.settled &&
    message.status === 'completed' &&
    !message.toolResult?.stderr &&
    (isAskPublicationReceipt(message.toolResult?.stdout) || isAskPublicationReceipt(message.text));
  const askMultiple = !!ask && ask.questions.length > 1;
  const grouped = aggregate || messages.length > 1;
  const computerRow = !grouped && message.toolName === 'computer_execute';
  const computer =
    inTrace && !grouped && !unverified ? computerToolPresentation(message) : undefined;
  const resultAttachments =
    !grouped && !unverified && !!renderImages && !!hasResultAttachments?.(message);
  const generationIssue = !grouped && !unverified ? imageGenerationIssue(message) : undefined;
  const imageOnly = !unverified && messages.every((item) => item.toolName === 'view_images');
  const [imageDefaultOpen, setImageDefaultOpen] = useState(imageOnly && defaultImageOpen);
  // Keep the live default while the displayed receipt settles or joins an activity.
  if (imageOnly && defaultImageOpen && !imageDefaultOpen) setImageDefaultOpen(true);
  const imageCount = messages.reduce(
    (count, item) =>
      count +
      (confirmedToolSuccess(item) &&
      Number.isSafeInteger(item.toolImageCount) &&
      item.toolImageCount! > 0
        ? item.toolImageCount!
        : 0),
    0,
  );
  if (grouped) ask = undefined;
  const shell = !grouped && isShellMessage(message);
  const failureTitle = !grouped ? toolFailureTitle(message) : undefined;
  const shellFailureTitle = shell ? shellCommandFailureTitle(message) : undefined;
  const read =
    !resultAttachments &&
    !grouped &&
    ['read_file', 'read_mcp_resource', 'planning.read'].includes(message.toolName ?? '');
  const planWrite = !grouped && message.toolName === 'planning.write';
  const fixedFileLabel = planWrite || (!grouped && message.toolName === 'read_file');
  const waitingForFileDecision =
    !message.settled &&
    (message.approval?.state === 'awaiting_user' || message.approval?.state === 'submitted');
  const followUp = !grouped && message.toolName === 'follow_up_agent';
  const missingFile =
    read &&
    message.toolName === 'read_file' &&
    confirmedToolSuccess(message) &&
    message.fileMissing;
  const edit = !grouped && ['edit_file', 'write_file'].includes(message.toolName ?? '');
  const running = messages.some(
    (item) => !executionUnconfirmed(item) && !item.settled && item.status === 'running',
  );
  const issues = messages.filter(
    (item) =>
      !confirmedUserRejection(item) &&
      ['failed', 'rejected', 'unknown'].includes(item.status ?? ''),
  );
  const originalDenied = !grouped && confirmedUserRejection(message);
  const childIssue = childProcess && issues.length > 0;
  const cancellationInTitle =
    statusInTitle &&
    message.status === 'cancelled' &&
    !message.text &&
    !message.toolResult &&
    !message.approval;
  const itemIssue =
    !grouped && (childIssue || (needsResultDetails(message) && !cancellationInTitle));
  const waitFailure = !grouped && message.agentWait && message.status === 'failed';
  const webFetchBatch = !grouped && !unverified ? webFetchBatchDisplay(message) : undefined;
  const browser = !grouped && message.toolName === 'browser_execute';
  const requestTarget = grouped ? undefined : toolTarget(message);
  const multiplePages =
    !grouped && !unverified && isMultiPageFetch(message, webFetchBatch?.pages.length);
  const mcpSearch = !grouped && !unverified ? message.mcpSearch : undefined;
  const summaryOnly =
    !grouped &&
    ((!unverified && message.toolName === 'visualize') ||
      (askPublication && !ask && !itemIssue) ||
      (!itemIssue &&
        !webFetchBatch &&
        ((message.toolName === 'web_fetch' && message.status === 'completed') ||
          (message.toolName === 'browser_execute' && !unverified))));
  const detailLabel = itemIssue ? uiText('toolErrorDetails') : uiText('toolDetails');
  // A failed original Tool receipt always keeps its own failure presentation.
  const agent = !grouped && !itemIssue && message.status !== 'cancelled' ? childAgent : undefined;
  const open = directTraceDetails || (expanded ?? (!inTrace && imageDefaultOpen));
  const imageThumbnails = () =>
    renderImages && (
      <div className="tool-image-thumbnails">
        {messages.map((item) => (
          <Fragment key={item.presentationKey ?? item.id}>
            {renderImages(item, open && parentDisclosureOpen)}
          </Fragment>
        ))}
      </div>
    );
  const receipt =
    !grouped && !webFetchBatch && !missingFile ? receiptDetails?.(message) : undefined;
  let projectedChildren: ReactNode;
  const getChildren = () => {
    if (projectedChildren === undefined)
      projectedChildren = receipt
        ? open && parentDisclosureOpen
          ? receipt(true)
          : message.webSearchReceipt && parentDisclosureOpen
            ? receipt(false)
            : null
        : agent ||
            grouped ||
            summaryOnly ||
            askPublication ||
            webFetchBatch ||
            mcpSearch ||
            missingFile
          ? null
          : (renderChildren(
              message.id.slice(5),
              !shell || (open && parentDisclosureOpen),
              message.id,
            ) ?? null);
    return projectedChildren;
  };
  const reviewing = messages.find(
    (item) => !executionUnconfirmed(item) && !item.settled && automaticChecking(item),
  );
  const pendingReview = !!reviewing;
  const approvalMessage = grouped ? reviewing : message;
  const approval = approvalMessage && approvalLabel(approvalMessage);
  const requestedApplication =
    !grouped && pendingReview ? message.shell?.guiApplicationName : undefined;
  const summaryTraceStatus =
    running || pendingReview
      ? 'running'
      : !grouped &&
          !computerRow &&
          !shellFailureTitle &&
          (inTrace ? toolTextFailed(message) : traceStatus(message) === 'error')
        ? 'error'
        : messages.some((item) => traceStatus(item) === 'pending')
          ? 'pending'
          : undefined;
  const canExpand = computer
    ? !!computer.renderResult && !originalDenied
    : !originalDenied &&
      !agent &&
      !summaryOnly &&
      (grouped || itemIssue || message.status !== 'not_executed') &&
      ((!read && !planWrite) || itemIssue) &&
      (!edit || itemIssue) &&
      (grouped || shell || itemIssue || !pendingReview) &&
      (grouped ||
        itemIssue ||
        shell ||
        !!ask ||
        message.toolName === 'task' ||
        !!webFetchBatch ||
        (followUp && !!childDetail) ||
        !!mcpSearch ||
        !!receipt ||
        !!message.text ||
        (imageOnly && !!renderImages) ||
        resultAttachments ||
        (hasChildren?.(message) ?? Boolean(getChildren())));
  // Closing must not mount a different receipt (or a new aggregate member)
  // just to animate it out. The next open uses the latest membership.
  const disclosed = useRef<readonly string[]>([]);
  const showDetail = Boolean(open && canExpand);
  useLayoutEffect(() => {
    if (showDetail) disclosed.current = messages.map((item) => item.presentationKey ?? item.id);
  }, [showDetail, messages]);
  const preheat = deferredProcessPreheat(
    canExpand && !open && parentDisclosureOpen && !unverified && !metadataPending
      ? () => preheatToolDetails(messages)
      : undefined,
  );
  const ownSummaryTitle =
    directTraceDetails ||
    (message.webSearchReceipt && requestTarget) ||
    (fixedFileLabel && !waitingForFileDecision) ||
    multiplePages ||
    (!grouped && message.toolName === 'web_fetch' && message.status === 'completed') ||
    (edit && message.status === 'completed')
      ? undefined
      : traceSummaryTitle;
  const showTarget =
    computerRow ||
    (browser && !message.approval) ||
    ask ||
    shell ||
    !ownSummaryTitle ||
    (!canExpand && message.settled);
  const shellOutcome = shell ? shellResult(message, diagnostics) : undefined;
  const shellStoppedInTitle =
    (message.shell?.operation === 'execute' || message.shell?.operation === 'launch') &&
    shellOutcome?.kind === 'stopped';
  const label = computerRow
    ? uiText('computerOperation')
    : ((browser && !message.approval && !failureTitle && !browserResultUnconfirmed(message)
        ? requestTarget
          ? uiText('browserAction')
          : browserActivityLabel(message)
        : undefined) ??
      generationIssue?.title ??
      (webFetchBatch?.succeeded && !multiplePages && !requestTarget
        ? uiText('webPagesChecked')
        : webFetchBatch?.label) ??
      failureTitle ??
      (shellStoppedInTitle ? shellTitle(message) : undefined) ??
      (multiplePages ? uiText('readWebPage') : undefined) ??
      ownSummaryTitle ??
      (imageOnly
        ? imageCount && messages.every(confirmedToolSuccess)
          ? uiText('imagesViewed', [imageCount])
          : uiText('viewImage')
        : grouped
          ? activityLabel(messages)
          : ask
            ? askMultiple
              ? uiText('askUserItems', [ask.questions.length])
              : uiText('askUser')
            : inTrace
              ? toolTraceLabel(message)
              : shell
                ? shellTitle(message)
                : toolTitle(message)));
  const target =
    (imageOnly && !failureTitle) || (multiplePages && webFetchBatch?.succeeded)
      ? undefined
      : multiplePages
        ? uiText('toolActivityMultiplePages')
        : ask
          ? !askMultiple
            ? ask.questions[0]?.question
            : undefined
          : requestTarget;
  const webFetchTitle = !grouped && message.toolName === 'web_fetch';
  const summaryLabel =
    browser && target && !message.approval
      ? browserActivityLabel(message)
      : webFetchTitle && target
        ? `${label} ${target}`
        : label;
  const outcome = grouped
    ? undefined
    : ask?.cancelled
      ? { kind: 'answer-cancelled', label: uiText('answerCancelled') }
      : unverified && message.status === undefined
        ? diagnostics
          ? { kind: 'unverified', label: uiText('statusNeedsVerification') }
          : undefined
        : executionResult(message, diagnostics);
  const status = outcome?.label;
  const showDetailStatus =
    !(directTraceDetails && browser) &&
    status &&
    !statusInTitle &&
    !(failureTitle && outcome?.kind === 'failed') &&
    !message.mcpLogin &&
    outcome?.kind !== 'success' &&
    outcome?.kind !== 'created' &&
    outcome?.kind !== 'waitingToRun' &&
    outcome?.kind !== 'running';
  const commandSummary = shell && target ? target.replace(/\s+/g, ' ').trim() : undefined;
  const shortCommand =
    commandSummary && commandSummary.length > 512
      ? `${commandSummary.slice(0, 512)}…`
      : commandSummary;
  const accessibleStatus = shell
    ? shellStoppedInTitle
      ? undefined
      : shellOutcome?.label
    : (webFetchBatch?.succeeded && webFetchBatch.succeeded < webFetchBatch.pages.length) ||
        (missingFile && !ownSummaryTitle)
      ? undefined
      : status;
  const shellStopStatus =
    (message.shell?.operation === 'execute' || message.shell?.operation === 'launch') &&
    (shellOutcome?.kind === 'stopRequestedWaitingForExit' ||
      shellOutcome?.kind === 'shellStopOutcomeUnknown')
      ? shellOutcome.label
      : undefined;
  const spawn = message.toolName === 'spawn_agent';
  const childCreated = spawn && message.status === 'completed';
  const createdChildIdentity = childCreated ? agent?.identity : undefined;
  const createdChildColor = useChildAgentAppearance(createdChildIdentity)?.color;
  const childOperationLabel = agent?.workStatus
    ? childAgentStatusLabels[agent.workStatus]
    : childCreated
      ? childAgentCreatedLabel()
      : label;
  const showDirectIdentity =
    directTraceDetails &&
    !!traceSummaryTitle &&
    traceSummaryTitle !== (webFetchBatch ? summaryLabel : undefined) &&
    (!shell || (!!target && target !== (shellCommand(message) ?? message.shell?.commandPreview)));
  const marker = grouped ? (latestRunningTraceTool(messages) ?? message) : message;
  const moving = !unverified && isToolMoving(marker);
  const heading = agent ? (
    <>
      <TraceIcon className="tool-activity-marker-icon">
        {spawn ? (
          <ChildAgentIcon
            identity={agent.identity}
            moving={moving}
            fallback={<ToolMessageIcon message={marker} moving={moving} />}
          />
        ) : moving ? (
          <ToolMessageIcon message={marker} />
        ) : (
          <ChildAgentIcon identity={agent.identity} neutral={!createdChildIdentity} />
        )}
      </TraceIcon>
      <TraceTitle className="tool-activity-marker-content">
        <span className="tool-agent-name tool-label" title={agent.name}>
          {agent.name}
        </span>
        {(childCreated || agent.workStatus) && <span aria-hidden="true">·</span>}
        <TraceDescription className="tool-agent-operation">{childOperationLabel}</TraceDescription>
      </TraceTitle>
    </>
  ) : (
    <>
      <TraceIcon className="tool-activity-marker-icon">
        {!moving && !grouped && !followUp && !unverified && childIconIdentity ? (
          <ChildAgentIcon identity={childIconIdentity} />
        ) : (
          <ToolMessageIcon className="tool-activity-kind-icon" message={marker} moving={moving} />
        )}
      </TraceIcon>
      {computer ? (
        <TraceTitle>{computer.title}</TraceTitle>
      ) : (
        <TraceTitle
          className="tool-activity-marker-content"
          data-web-fetch={(webFetchTitle && !!target) || undefined}
          title={
            grouped || followUp || message.toolName === 'send_agent_message'
              ? label
              : shell
                ? commandSummary?.slice(0, 2048)
                : undefined
          }
          aria-live={grouped || ownSummaryTitle ? 'polite' : undefined}
          aria-atomic={grouped || ownSummaryTitle ? 'true' : undefined}
        >
          <span className="tool-activity-title tool-label">{label}</span>
          {browser && showTarget && target && !message.approval && (
            <span aria-hidden="true"> · </span>
          )}
          {!grouped && message.mcpLogin && status && (
            <span className="tool-step-target" aria-live="polite">
              {status}
            </span>
          )}
          {showTarget &&
            target &&
            (shell ? (
              <code className="tool-command tool-label">{shortCommand}</code>
            ) : (
              <span className="tool-step-target" title={target}>
                {ask ? `· ${target}` : target}
              </span>
            ))}
          {shellStopStatus && <TraceDescription>· {shellStopStatus}</TraceDescription>}
          {browser && message.browserWaitExpired && (
            <TraceDescription> · {uiText('timedOutWaitingForTextOnThe')}</TraceDescription>
          )}
          {summaryOnly &&
            message.toolName === 'browser_execute' &&
            message.status === 'cancelled' && <TraceDescription>{status}</TraceDescription>}
        </TraceTitle>
      )}
      {computer?.observed && <span className="computer-tool-observed">{computer.observed}</span>}
      {requestedApplication && (
        <span
          className="tool-approval-application"
          title={uiText('requestedApp', [requestedApplication])}
        >
          {uiText('requestedApp', [requestedApplication])}
        </span>
      )}
      {approval && approvalMessage && (
        <ToolApproval
          message={approvalMessage}
          label={approval}
          insideSummary={canExpand || !!childDetail || followUp || multiplePages}
          summaryFocused={approvalFocused}
        />
      )}
      {canExpand && !showDirectIdentity && (
        <TraceIcon className="tool-activity-chevron">
          <HugeiconsIcon icon={ArrowDown01Icon} />
        </TraceIcon>
      )}
    </>
  );
  return (
    <TraceCollapsible asChild open={showDetail} onOpenChange={onToggle}>
      <article
        className={`message tool-activity${computer ? ' computer-tool-step' : ''}${imageOnly ? ' tool-image-activity' : ''}${grouped ? ' tool-activity-aggregate' : ''}${shell ? ' shell-activity' : ''}${agent ? ' child-agent-activity' : ''}${running || pendingReview ? ' is-running' : ''}`}
        data-browser-operation={(!grouped && message.toolName === 'browser_execute') || undefined}
        data-agent-message-send={
          (!grouped && message.toolName === 'send_agent_message') || undefined
        }
        data-child-color={createdChildColor}
        data-disclosure-id={activityId ?? message.id}
        data-restored-expanded={restoredExpanded?.has(activityId ?? message.id) || undefined}
        onFocusCapture={(event) =>
          setApprovalFocused(
            (event.target as HTMLElement).matches('button.tool-activity-summary:focus-visible'),
          )
        }
        onBlurCapture={() => setApprovalFocused(false)}
        onPointerDownCapture={() => setApprovalFocused(false)}
        onKeyDownCapture={(event) => {
          if (event.key === 'Escape') setApprovalFocused(false);
        }}
        aria-label={
          agent
            ? `${agent.name} · ${childOperationLabel}`
            : `${summaryLabel}${!grouped && !statusInTitle && !failureTitle && accessibleStatus ? ` · ${accessibleStatus}` : ''}`
        }
      >
        {directTraceDetails && canExpand ? (
          showDirectIdentity ? (
            <TraceLine status={summaryTraceStatus} className="tool-activity-summary">
              {heading}
            </TraceLine>
          ) : null
        ) : agent ? (
          <TraceLine asChild status={summaryTraceStatus} className="tool-activity-summary">
            <Button
              variant="ghost"
              disabled={!childDetail}
              aria-label={uiText('subagentDetails', [agent.name])}
              aria-description={childCreated || agent.workStatus ? childOperationLabel : undefined}
              onClick={childDetail?.onOpen}
            >
              {heading}
            </Button>
          </TraceLine>
        ) : childDetail && !followUp ? (
          <div className="tool-activity-heading-row">
            <TraceCollapsibleTrigger asChild aria-controls={panelId}>
              <TraceLine asChild status={summaryTraceStatus} className="tool-activity-summary">
                <Button variant="ghost" {...preheat}>
                  {heading}
                </Button>
              </TraceLine>
            </TraceCollapsibleTrigger>
            <Button
              className="tool-child-detail"
              variant="ghost"
              size="xs"
              aria-label={uiText('subagentDetails', [childDetail.label])}
              onClick={childDetail.onOpen}
            >
              {uiText('viewDetails')}
            </Button>
          </div>
        ) : (read || planWrite) && !itemIssue ? (
          <ToolRow
            message={message}
            openFile={messageOpenFile}
            fileOpenBlocked={fileOpenBlocked}
            label={ownSummaryTitle}
          />
        ) : edit && !itemIssue ? (
          <TraceLine
            asChild
            status={traceStatus(message)}
            className="tool-activity-summary tool-edit-heading"
          >
            <div>
              <TraceIcon className="tool-activity-marker-icon">
                <ToolMessageIcon className="tool-activity-kind-icon" message={message} />
              </TraceIcon>
              <TraceTitle className="tool-activity-marker-content">
                <span className="tool-label">{label}</span>
                {target && (
                  <Button
                    className="file-link"
                    title={target}
                    readOnly={fileOpenBlocked || !messageOpenFile}
                    onClick={() => messageOpenFile?.(target)}
                  >
                    {target}
                  </Button>
                )}
              </TraceTitle>
              {approval && approvalMessage && (
                <ToolApproval message={approvalMessage} label={approval} />
              )}
            </div>
          </TraceLine>
        ) : canExpand || ((multiplePages || followUp) && !directTraceDetails) ? (
          <TraceCollapsibleTrigger asChild aria-controls={panelId}>
            <TraceLine asChild status={summaryTraceStatus} className="tool-activity-summary">
              <Button
                variant="ghost"
                className={computer ? 'computer-tool-trigger' : undefined}
                readOnly={!canExpand}
                {...preheat}
              >
                {heading}
              </Button>
            </TraceLine>
          </TraceCollapsibleTrigger>
        ) : (
          <TraceLine asChild status={summaryTraceStatus} className="tool-activity-summary">
            <div>{heading}</div>
          </TraceLine>
        )}
        {generationIssue?.description && (
          <p role="status" className="tool-detail-status image-generation-notice">
            {generationIssue.description}
          </p>
        )}
        {!agent && !summaryOnly && (
          <DeferredProcessContent
            trace
            id={panelId}
            className={directTraceDetails && browser ? undefined : 'tool-activity-content'}
            open={showDetail}
            render={() => {
              if (
                !canExpand ||
                (!showDetail &&
                  (messages.length !== disclosed.current.length ||
                    messages.some(
                      (item, index) =>
                        (item.presentationKey ?? item.id) !== disclosed.current[index],
                    )))
              )
                return null;
              if (computer) return computer.renderResult?.();
              // Successful image receipts contain internal metadata, never a text result.
              if (imageOnly && messages.every((item) => item.status === 'completed'))
                return imageThumbnails();
              const children = getChildren();
              const prepared = preparedToolOutputs.get(message);
              const textOutput = prepared?.shell === false ? prepared.output : undefined;
              const resultText =
                !receipt &&
                !webFetchBatch &&
                !mcpSearch &&
                !grouped &&
                !waitFailure &&
                !askPublication &&
                (!ask || itemIssue) &&
                !shell &&
                (!edit || itemIssue) &&
                (!read || itemIssue) &&
                (message.toolName !== 'task' || itemIssue) &&
                !(message.status === 'cancelled' && message.text === 'Tool execution cancelled.')
                  ? itemIssue
                    ? missingFile
                      ? undefined
                      : ((diagnostics
                          ? undefined
                          : (browserUnknownDetail(message) ??
                            browserStartupFailureDetail(message))) ??
                        textOutput?.failure ??
                        toolDetailText(message))
                    : (textOutput?.text ?? describeTextOutput(message).text)
                  : undefined;
              return (
                <>
                  {!grouped &&
                    message.toolName === 'computer_execute' &&
                    message.computerScript && (
                      <div className="computer-tool-step">
                        {uiText('computerOperation')}{' '}
                        {message.computerDescription ?? computerTargetLabel(message.target)}
                      </div>
                    )}
                  {ownSummaryTitle && !ask && !edit && !shell && !webFetchBatch && (
                    <p className="tool-detail-status">{toolTraceTitle(message)}</p>
                  )}
                  {followUp && childDetail && parentDisclosureOpen && (
                    <Button
                      className="tool-child-detail"
                      variant="ghost"
                      size="xs"
                      aria-label={uiText('subagentDetails', [childDetail.label])}
                      onClick={childDetail.onOpen}
                    >
                      {uiText('viewDetails')}
                    </Button>
                  )}
                  {grouped && (
                    <ScrollArea
                      className="tool-activity-scroll"
                      nativeScrollbars
                      fade="y"
                      chainScroll
                      viewportClassName="tool-activity-viewport"
                      viewportProps={{
                        role: 'region',
                        'aria-label': uiText('toolExecutionDetails'),
                        tabIndex: 0,
                      }}
                    >
                      <Trace className="tool-activity-steps">
                        {messages.map((item) => (
                          <Fragment key={item.presentationKey ?? item.id}>
                            {renderItem?.(item) ??
                              (!needsResultDetails(item) &&
                              !hasResultAttachments?.(item) &&
                              ['read_file', 'read_mcp_resource'].includes(item.toolName ?? '') ? (
                                <ToolRow
                                  message={item}
                                  openFile={
                                    openFileForMessage ? openFileForMessage(item) : openFile
                                  }
                                  fileOpenBlocked={fileOpenBlockedForMessage?.(item)}
                                />
                              ) : (
                                <ToolActivity
                                  inTrace={hasResultAttachments?.(item) ? inTrace : undefined}
                                  messages={[item]}
                                  expanded={expandedItems?.[item.presentationKey ?? item.id]}
                                  defaultImageOpen={imageDefaultOpen}
                                  onToggle={(next) =>
                                    onToggleItem?.(item.presentationKey ?? item.id, next)
                                  }
                                  activityId={item.presentationKey ?? item.id}
                                  restoredExpanded={restoredExpanded}
                                  parentDisclosureOpen={open && parentDisclosureOpen}
                                  openFile={openFile}
                                  openFileForMessage={openFileForMessage}
                                  fileOpenBlockedForMessage={fileOpenBlockedForMessage}
                                  childDetail={childDetailForMessage?.(item)}
                                  receiptDetails={receiptDetails}
                                  renderChildren={renderChildren}
                                  hasChildren={hasChildren}
                                  renderImages={imageOnly ? undefined : renderImages}
                                  hasResultAttachments={hasResultAttachments}
                                />
                              ))}
                          </Fragment>
                        ))}
                      </Trace>
                    </ScrollArea>
                  )}
                  {shell && (
                    <ShellOutput
                      message={message}
                      metadataPending={metadataPending}
                      originalContent={children || undefined}
                    />
                  )}
                  {!shell && !ask && showDetailStatus && (
                    <p className="tool-detail-status" role="status">
                      {waitFailure ? message.text : status}
                    </p>
                  )}
                  {ask && (
                    <div className="tool-ask-answers">
                      {ask.cancelled || message.status === 'cancelled' ? (
                        <span>
                          {ask.cancelled ? uiText('answerCancelled') : uiText('cancelled')}
                        </span>
                      ) : askMultiple ? (
                        ask.questions.map((question, index) => (
                          <div className="tool-ask-answer" key={question.id}>
                            <span className="tool-ask-prefix">{index + 1}. </span>
                            <span className="tool-ask-text">
                              {askAnswerTitle(question.question)}：
                              {ask.answers?.[question.id] ?? uiText('unanswered')}
                            </span>
                          </div>
                        ))
                      ) : (
                        <div className="tool-ask-answer">
                          <span className="tool-ask-prefix">{uiText('toolActivityAnswer')}</span>
                          <span className="tool-ask-text">
                            {ask.answers?.[ask.questions[0]?.id ?? ''] ??
                              (ask.summary && displaySavedAskSummary(ask.summary, ask.answers)) ??
                              uiText('unanswered')}
                          </span>
                        </div>
                      )}
                    </div>
                  )}
                  {webFetchBatch && parentDisclosureOpen && (
                    <ul className="tool-web-fetch-pages" aria-label={uiText('resultsByPage')}>
                      {webFetchBatch.pages.map((page) => (
                        <li key={page.index}>
                          <span>{uiText('webFetchPageNumber', [page.index + 1])}</span>
                          <span>{webFetchPageLabel(page)}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                  {mcpSearch && parentDisclosureOpen && (
                    <>
                      {mcpSearch.items.length > 0 && (
                        <ul
                          className="tool-mcp-search-results"
                          aria-label={uiText('mcpToolSearchResults')}
                        >
                          {mcpSearch.items.map((item, index) => (
                            <li key={index}>
                              <span
                                title={item.server ? `${item.name} · ${item.server}` : item.name}
                              >
                                {item.name}
                                {item.server && <span> · {item.server}</span>}
                              </span>
                              {item.description && (
                                <span title={item.description}>{item.description}</span>
                              )}
                            </li>
                          ))}
                        </ul>
                      )}
                      {mcpSearch.incomplete ? (
                        <p className="tool-detail-status">{uiText('someResultsMissing')}</p>
                      ) : mcpSearch.items.length === 0 ? (
                        <p className="tool-detail-status">
                          {uiText(
                            mcpSearch.missingSource ? 'toolSourceNotFound' : 'noMatchingMcpTools',
                          )}
                        </p>
                      ) : null}
                    </>
                  )}
                  {resultText &&
                    (message.toolName === 'mcp.sources.list' &&
                    message.status === 'completed' &&
                    !itemIssue &&
                    !unverified ? (
                      <McpSourceList
                        text={resultText}
                        fallback={<ToolTextDetail label={detailLabel} text={resultText} />}
                      />
                    ) : message.toolSummaryCategory === 'mcp' &&
                      message.status === 'completed' &&
                      !itemIssue ? (
                      <McpResultDetail label={detailLabel} text={resultText} />
                    ) : (
                      <ToolTextDetail label={detailLabel} text={resultText} />
                    ))}
                  {!shell && Boolean(children) && (
                    <div className="tool-activity-children">
                      {unverified || !message.toolName ? (
                        <ScrollArea
                          className="tool-detail-scroll"
                          fade="y"
                          chainScroll
                          viewportClassName="tool-detail-viewport"
                          viewportProps={{
                            role: 'region',
                            'aria-label': uiText('originalToolRecord'),
                            tabIndex: 0,
                          }}
                        >
                          {children}
                        </ScrollArea>
                      ) : (
                        children
                      )}
                    </div>
                  )}
                  {imageOnly && imageThumbnails()}
                  {resultAttachments && (
                    <div className="tool-result-attachments">
                      {renderImages?.(message, open && parentDisclosureOpen)}
                    </div>
                  )}
                </>
              );
            }}
          />
        )}
      </article>
    </TraceCollapsible>
  );
}
export {
  completedToolActions,
  completedToolSummary,
  toolIcon,
  toolTextFailed,
  toolTraceTitle,
} from './tool-activity-labels';
